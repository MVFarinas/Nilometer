/**
 * @file Repository aliases: a renamed or moved project's old path counts under its new one (D-092,
 * step G4.5).
 *
 * Worked out by hand. Requests and how their working directories resolve (resolver injected):
 *
 * | Request | cwd | Resolves to | Output tokens |
 * |---|---|---|---|
 * | n1 | /work/new | /work/new, a repository | 40 |
 * | n2 | /work/new/sub | /work/new | 10 |
 * | d1 | /old/name | /old/name, last known, no longer on disk | 30 |
 * | o1 | /other | /other, a repository | 5 |
 *
 * Without an alias: /work/new (repository) 2 requests, 50; /old/name (no longer exists) 1, 30;
 * /other 1, 5. With /old/name counting under /work/new: /work/new (repository) 3 requests, 80;
 * /other 1, 5. d1 keeps /old/name as the path it had before the alias.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../../../../core/db/database.js";
import { type RepoResolution, resolveRepositories } from "../../../../core/ingest/attribution.js";
import {
  RepositoryAliasError,
  listAliases,
  normalizeRepositoryPath,
  removeAlias,
  setAlias,
  validateAlias,
} from "../../../../core/plans/repository-aliases.js";
import { explain } from "../../../../viewer/explain.js";
import { escapeHtml } from "../../../../viewer/html-parts.js";
import { loadHtmlData } from "../../../../viewer/html-data.js";
import { renderHtmlReport } from "../../../../viewer/html.js";
import { loadObserved, loadProjected } from "../../../../viewer/queries.js";
import { LABELS, renderReport } from "../../../../viewer/render.js";
import { ingest, now, request } from "../metrics/helpers.js";

/** How each synthetic working directory resolves. */
const RESOLUTIONS: Record<string, RepoResolution> = {
  "/work/new": { kind: "repo", repoRoot: "/work/new" },
  "/work/new/sub": { kind: "repo", repoRoot: "/work/new" },
  "/old/name": { kind: "missing", repoRoot: "/old/name", via: "last_known" },
  "/other": { kind: "repo", repoRoot: "/other" },
};

/**
 * One request in its own session.
 * @param id - Request and session suffix.
 * @param cwd - Working directory.
 * @param output - Output tokens.
 * @param time - `HH:MM` UTC on 2026-09-03.
 * @returns The line.
 */
const at = (id: string, cwd: string, output: number, time: string) =>
  request(`s-${id}`, id, null, `2026-09-03T${time}:00Z`, { cwd, usage: { output_tokens: output } });

/**
 * Builds the scenario's database, with repositories resolved as the table above says.
 * @returns The database.
 */
function scenario(): Db {
  const db = ingest({
    "-work-new/a.jsonl": [
      at("n1", "/work/new", 40, "10:00"),
      at("n2", "/work/new/sub", 10, "11:00"),
    ],
    "-old-name/b.jsonl": [at("d1", "/old/name", 30, "09:00")],
    "-other/c.jsonl": [at("o1", "/other", 5, "12:00")],
  });
  resolveRepositories(
    db,
    now,
    (cwd) => RESOLUTIONS[cwd] ?? { kind: "not_git" },
    (path) => path !== "/old/name",
  );
  return db;
}

/**
 * Reads the repository totals.
 * @param db - The database.
 * @returns `[repository, kind, requests, output tokens]` per row, most output first.
 */
const byRepo = (db: Db) =>
  (
    db
      .prepare(
        "SELECT repository, repo_kind, requests, output_tokens FROM obs_usage_by_repo ORDER BY output_tokens DESC",
      )
      .all() as { repository: string; repo_kind: string; requests: number; output_tokens: number }[]
  ).map((r) => [r.repository, r.repo_kind, r.requests, r.output_tokens]);

/**
 * A fixed clock for entered_at.
 * @returns 2026-10-22 12:00 UTC.
 */
const clock = () => new Date("2026-10-22T12:00:00Z");

describe("validating an alias (D-092)", () => {
  it("expands ~/, drops a trailing separator, and keeps an absolute path as typed", () => {
    expect(normalizeRepositoryPath("~/Projects/app/", "/home/example")).toBe(
      "/home/example/Projects/app",
    );
    expect(normalizeRepositoryPath("  /old/name  ", "/home/example")).toBe("/old/name");
    expect(normalizeRepositoryPath("/", "/home/example")).toBe("/");
    expect(normalizeRepositoryPath("C:/Users/example/app\\", "/home/example")).toBe(
      "C:/Users/example/app",
    );
  });

  it("refuses a relative path and an alias from a path to itself", () => {
    expect(() => validateAlias("old", "/work/new", "/home/example")).toThrow(RepositoryAliasError);
    expect(() => validateAlias("/work/new/", "/work/new", "/home/example")).toThrow(
      /two different paths/,
    );
  });
});

describe("an alias in the repository totals (D-092)", () => {
  let db: Db;
  beforeEach(() => {
    db = scenario();
  });

  it("counts each path apart until an alias is entered", () => {
    expect(byRepo(db)).toEqual([
      ["/work/new", "repo", 2, 50],
      ["/old/name", "missing", 1, 30],
      ["/other", "repo", 1, 5],
    ]);
  });

  it("counts the old path's requests under the new one, as one repository", () => {
    expect(setAlias(db, { from: "/old/name", to: "/work/new" }, clock)).toBeNull();
    expect(byRepo(db)).toEqual([
      ["/work/new", "repo", 3, 80],
      ["/other", "repo", 1, 5],
    ]);
    // d1 keeps the path it had before the alias, so the number traces back (principle 4).
    expect(
      db
        .prepare("SELECT repository, aliased_from FROM obs_usage_events WHERE output_tokens = 30")
        .get(),
    ).toEqual({ repository: "/work/new", aliased_from: "/old/name" });
    expect(listAliases(db)).toEqual([
      { from: "/old/name", to: "/work/new", enteredAt: "2026-10-22T12:00:00.000Z", by: "entered" },
    ]);
  });

  it("looks each alias up once and never reads a line's full text to place a request (D-109)", () => {
    setAlias(db, { from: "/old/name", to: "/work/new" }, clock);
    const plan = db
      .prepare("EXPLAIN QUERY PLAN SELECT * FROM obs_usage_by_repo")
      .all()
      .map((row) => String(row["detail"]));
    // Results are the same either way, so only the plan shows it: homes has a row per working
    // directory. Without it, every aliased request rescanned every request, 4 s per read on real data.
    expect(plan).toContain("MATERIALIZE homes");
    // Aliased l wherever it is joined: raw_lines rows hold gigabytes, and were read once a request.
    expect(plan.filter((detail) => /^(SCAN|SEARCH) l\b/.test(detail))).toEqual([]);
  });

  it("lists the moved request in explain by-repo with its old path, and re-sums", () => {
    setAlias(db, { from: "/old/name", to: "/work/new" }, clock);
    const group = explain(db, "by-repo").groups.find((g) => g.title.startsWith("/work/new"));
    expect(group?.events).toHaveLength(3);
    expect(group?.events.filter((e) => e.description.includes("alias"))).toHaveLength(1);
    expect(group?.events.find((e) => e.description.includes("alias"))?.description).toContain(
      "counted here by the alias from /old/name",
    );
    // Output tokens are the third measure: 40 + 10 + 30 = 80.
    const output = (group?.events ?? []).reduce((sum, e) => sum + (e.contributions[2] ?? 0), 0);
    expect(output).toBe(80);
  });

  it("names the alias under the repository table and the chart, as the user's link", () => {
    setAlias(db, { from: "/old/name", to: "/work/new" }, clock);
    const text = renderReport({
      observed: loadObserved(db),
      projected: loadProjected(db),
      timeZone: "UTC",
      lastIngestAt: null,
      databasePath: "/home/example/.local/share/nilometer/usage.db",
      home: "/home/example",
    });
    expect(text).toContain(`  ${LABELS.alias}: /old/name counts under /work/new`);
    const html = renderHtmlReport(
      loadHtmlData(db, { timeZone: "UTC", generatedAt: new Date("2026-09-04T00:00:00Z") }),
    );
    expect(html).toContain(`<p class="sub">${LABELS.alias}: /old/name counts under /work/new</p>`);
  });

  it("replaces an old path's target, and goes back to counting apart when removed", () => {
    setAlias(db, { from: "/old/name", to: "/work/new" }, clock);
    const previous = setAlias(db, { from: "/old/name", to: "/other" }, clock);
    expect(previous?.to).toBe("/work/new");
    expect(byRepo(db)).toEqual([
      ["/work/new", "repo", 2, 50],
      ["/other", "repo", 2, 35],
    ]);
    expect(removeAlias(db, "/old/name", clock).to).toBe("/other");
    expect(byRepo(db)).toEqual([
      ["/work/new", "repo", 2, 50],
      ["/old/name", "missing", 1, 30],
      ["/other", "repo", 1, 5],
    ]);
    expect(() => removeAlias(db, "/old/name", clock)).toThrow(/no alias for \/old\/name/);
  });

  it("covers the old folder's subfolders, but not a longer name or a repository of its own (D-115)", () => {
    // Every folder is gone. Only /old/name/lib was seen by git, as a repository of its own.
    const gone = ["/old/name/src", "/old/name/src/deep", "/old/name-two", "/old/name/lib"];
    const own = ingest({
      "-work-new/a.jsonl": [at("n1", "/work/new", 40, "10:00")],
      "-old/b.jsonl": gone.map((cwd, i) => at(`g${String(i)}`, cwd, i + 1, `11:0${String(i)}`)),
    });
    resolveRepositories(
      own,
      now,
      (cwd) =>
        cwd === "/work/new"
          ? { kind: "repo", repoRoot: cwd }
          : cwd === "/old/name/lib"
            ? { kind: "missing", repoRoot: cwd, via: "last_known" }
            : { kind: "missing", repoRoot: null, via: "none" },
      (path) => path === "/work/new",
    );
    // No request ran in /old/name itself, only below it.
    setAlias(own, { from: "/old/name", to: "/work/new" }, clock);
    // 40 + 1 + 2 = 43.
    expect(byRepo(own)).toEqual([
      ["/work/new", "repo", 3, 43],
      ["/old/name/lib", "missing", 1, 4],
      ["/old/name-two", "missing", 1, 3],
    ]);
    // Each keeps its own path, and the page names their log folders by the project they count under.
    const html = loadHtmlData(own, { timeZone: "UTC", generatedAt: clock() });
    expect(html.movedFolders).toEqual([
      { from: "/old/name/src", to: "/work/new" },
      { from: "/old/name/src/deep", to: "/work/new" },
    ]);
    // A subfolder's own alias is the more specific one.
    setAlias(own, { from: "/old/name/src/deep", to: "/old/name-two" }, clock);
    expect(byRepo(own)).toEqual([
      ["/work/new", "repo", 2, 41],
      ["/old/name-two", "missing", 2, 5],
      ["/old/name/lib", "missing", 1, 4],
    ]);
    own.close();
  });

  it("leaves a project moved into a folder of its old place where it is (D-115)", () => {
    const own = ingest({
      "-a/a.jsonl": [
        at("m1", "/a", 1, "10:00"),
        at("m2", "/a/new", 2, "10:01"),
        at("m3", "/a/new/src", 4, "10:02"),
      ],
    });
    resolveRepositories(own, now, () => ({ kind: "missing", repoRoot: null, via: "none" }));
    setAlias(own, { from: "/a", to: "/a/new" }, clock);
    // 1 + 2 = 3 at the new place, whose own subfolder stays as it was.
    expect(byRepo(own)).toEqual([
      ["/a/new/src", "missing", 1, 4],
      ["/a/new", "missing", 2, 3],
    ]);
    own.close();
  });

  it("says in explain and in both reports when ingest made the link, not the user (D-115)", () => {
    db.exec(`INSERT INTO repository_renames (from_repository, to_repository, first_commit, found_at)
      VALUES ('/old/name', '/work/new', 'aaa', '2026-10-22T12:00:00Z')`);
    const group = explain(db, "by-repo").groups.find((g) => g.title.startsWith("/work/new"));
    expect(group?.events.map((e) => e.description).join("\n")).toContain(
      "counted here since /old/name had the same first Git commit",
    );
    const line = `${LABELS.renamed}: /old/name counts under /work/new`;
    expect(
      renderReport({
        observed: loadObserved(db),
        projected: loadProjected(db),
        timeZone: "UTC",
        lastIngestAt: null,
        databasePath: "/d/usage.db",
        home: "/home/example",
      }),
    ).toContain(line);
    expect(renderHtmlReport(loadHtmlData(db, { timeZone: "UTC", generatedAt: clock() }))).toContain(
      escapeHtml(line),
    );
  });

  it("refuses a path with no recorded request, and a chain of aliases", () => {
    expect(() => setAlias(db, { from: "/never/used", to: "/work/new" }, clock)).toThrow(
      /no Claude Code request is recorded under \/never\/used/,
    );
    setAlias(db, { from: "/old/name", to: "/work/new" }, clock);
    // /work/new already takes /old/name; moving /work/new too would chain.
    expect(() => setAlias(db, { from: "/work/new", to: "/other" }, clock)).toThrow(
      /aliases go one step: \/old\/name already counts under \/work\/new/,
    );
    // Pointing /other at /old/name, itself moved, would chain the other way.
    expect(() => setAlias(db, { from: "/other", to: "/old/name" }, clock)).toThrow(
      /aliases go one step/,
    );
    // The old path still counts as recorded after the alias moved it, so it can be re-pointed.
    expect(setAlias(db, { from: "/old/name", to: "/other" }, clock)?.to).toBe("/work/new");
  });
});
