/**
 * @file Joining a renamed repository by its first commit (D-115, step M31).
 *
 * Git and the filesystem are injected, so each state is stated outright; the last test uses real
 * ones from end to end. Expected links are worked out by hand from which folders exist and which
 * share a first commit.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { type Db, openDatabase } from "../../../../core/db/database.js";
import type { GitRunner } from "../../../../core/ingest/attribution.js";
import { DATABASE_FILE, runIngestCommand } from "../../../../core/ingest/command.js";
import {
  firstCommit,
  linkRenamedRepositories,
  storedPath,
} from "../../../../core/ingest/renames.js";
import { listAliases, removeAlias, setAlias } from "../../../../core/plans/repository-aliases.js";
import { ROOT, ingest, now, request } from "../metrics/helpers.js";

/** The first commit of each repository that exists; a test moves folders by changing it. */
let disk: Record<string, string>;
/** The database. */
let db: Db;

/**
 * Answers the two git commands from `disk`.
 * @param args - `-C <root> <command> ...`.
 * @returns What git would.
 */
const git: GitRunner = (args) =>
  args[2] === "rev-parse"
    ? { exitCode: 0, stdout: "false" }
    : { exitCode: 0, stdout: disk[args[1] as string] ?? "" };

/**
 * Records the repositories on disk as an ingest that saw a session in each would, then links.
 * @returns The links made.
 */
function run(): { from: string; to: string }[] {
  db.exec("DELETE FROM repositories");
  for (const root of Object.keys(disk)) {
    db.prepare(
      `INSERT INTO repositories (cwd, kind, repo_root, root_exists, resolved_via, resolved_at)
       VALUES (?, 'repo', ?, 1, 'git', '2026-10-01T00:00:00Z')`,
    ).run(root, root);
  }
  return linkRenamedRepositories(db, now, git, (path) => path in disk);
}

/**
 * Lists the links in effect.
 * @returns `[from, to, who]`.
 */
const links = () => listAliases(db).map((a) => [a.from, a.to, a.by]);

describe("firstCommit (D-115)", () => {
  /**
   * Builds a git that gives fixed answers.
   * @param shallow - Its answer on being shallow; null when it fails.
   * @param commits - Its list of first commits; null when it fails.
   * @returns The runner.
   */
  const answering =
    (shallow: string | null, commits: string | null): GitRunner =>
    (args) => {
      const stdout = args.includes("--is-shallow-repository") ? shallow : commits;
      return stdout === null ? { exitCode: 128, stdout: "" } : { exitCode: 0, stdout };
    };

  it("reads one commit, or every one of a merged history in a fixed order", () => {
    expect(firstCommit("/r", answering("false", "aaa"))).toBe("aaa");
    expect(firstCommit("/r", answering("false", "ccc\naaa"))).toBe("aaa ccc");
  });

  it("gives none for a shallow clone, an empty repository, or a folder git can't read", () => {
    expect(firstCommit("/r", answering("true", "aaa"))).toBeNull();
    expect(firstCommit("/r", answering("false", null))).toBeNull();
    expect(firstCommit("/r", answering("false", ""))).toBeNull();
    expect(firstCommit("/r", answering(null, "aaa"))).toBeNull();
  });
});

describe("linkRenamedRepositories (D-115)", () => {
  beforeEach(() => {
    db = openDatabase(":memory:", join(ROOT, "core/schema"));
    disk = { "/w/old": "aaa", "/w/other": "bbb" };
    run();
  });

  it("links a repository that is gone to the one with its first commit, once", () => {
    disk = { "/w/new": "aaa", "/w/other": "bbb" };
    expect(run()).toEqual([{ from: "/w/old", to: "/w/new" }]);
    expect(links()).toEqual([["/w/old", "/w/new", "first_commit"]]);
    expect(run()).toEqual([]);
  });

  it("links nothing while the old folder exists, when none matches, or when two do", () => {
    disk = { "/w/old": "aaa", "/w/copy": "aaa" };
    expect(run()).toEqual([]);
    disk = { "/w/other": "bbb" };
    expect(run()).toEqual([]);
    disk = { "/w/copy": "aaa", "/w/copy-2": "aaa" };
    expect(run()).toEqual([]);
    expect(links()).toEqual([]);
  });

  it("doesn't trust a saved commit whose folder now holds another repository", () => {
    disk = { "/w/old": "aaa", "/w/new": "aaa" };
    run();
    disk = { "/w/new": "ccc" };
    expect(run()).toEqual([]);
  });

  it("drops the link when the old folder is back, and follows a second rename", () => {
    disk = { "/w/new": "aaa" };
    run();
    disk = { "/w/newer": "aaa" };
    expect(run()).toEqual([
      { from: "/w/new", to: "/w/newer" },
      { from: "/w/old", to: "/w/newer" },
    ]);
    disk = { "/w/old": "aaa", "/w/newer": "aaa" };
    run();
    expect(links()).toEqual([["/w/new", "/w/newer", "first_commit"]]);
  });

  it("keeps a link when a second copy appears, and never remakes one the user undid", () => {
    disk = { "/w/new": "aaa" };
    run();
    disk = { "/w/new": "aaa", "/w/copy": "aaa" };
    expect(run()).toEqual([]);
    expect(links()).toEqual([["/w/old", "/w/new", "first_commit"]]);
    expect(removeAlias(db, "/w/old", now)).toMatchObject({ to: "/w/new", by: "first_commit" });
    // The copy is gone too, so it joins the one left. The path the user separated doesn't.
    disk = { "/w/new": "aaa" };
    expect(run()).toEqual([{ from: "/w/copy", to: "/w/new" }]);
    // Not even to a folder it was never linked to.
    disk = { "/w/newer": "aaa" };
    expect(run().map((r) => r.from)).toEqual(["/w/copy", "/w/new"]);
    expect(links()).toEqual([
      ["/w/copy", "/w/newer", "first_commit"],
      ["/w/new", "/w/newer", "first_commit"],
    ]);
  });
});

describe("ingest's links and the user's own (D-115)", () => {
  beforeEach(() => {
    db = ingest({
      "-w-old/a.jsonl": [
        request("s1", "r1", null, "2026-09-03T09:00:00Z", {
          cwd: "/w/old",
          usage: { output_tokens: 30 },
        }),
      ],
      "-w-earliest/b.jsonl": [
        request("s2", "r2", null, "2026-09-03T08:00:00Z", {
          cwd: "/w/earliest",
          usage: { output_tokens: 4 },
        }),
      ],
    });
    disk = { "/w/old": "aaa", "/w/other": "bbb" };
    run();
  });

  /**
   * Reads where each request counts, and why.
   * @returns `[output tokens, repository, path before, who linked it]`.
   */
  const placed = () =>
    db
      .prepare(
        "SELECT output_tokens, repository, aliased_from, aliased_by FROM obs_usage_events ORDER BY output_tokens",
      )
      .all()
      .map((row) => Object.values(row));

  it("leaves a path the user has linked alone, and doesn't return when that is removed", () => {
    setAlias(db, { from: "/w/old", to: "/w/other" }, now);
    disk = { "/w/new": "aaa", "/w/other": "bbb" };
    expect(run()).toEqual([]);
    expect(links()).toEqual([["/w/old", "/w/other", "entered"]]);
    removeAlias(db, "/w/old", now);
    expect(run()).toEqual([]);
    expect(links()).toEqual([]);
  });

  it("gives way to an alias entered later, for good", () => {
    disk = { "/w/new": "aaa", "/w/other": "bbb" };
    run();
    expect(setAlias(db, { from: "/w/old", to: "/w/other" }, now)?.to).toBe("/w/new");
    removeAlias(db, "/w/old", now);
    run();
    expect(links()).toEqual([]);
  });

  it("carries an entered alias along when its new path is itself renamed", () => {
    setAlias(db, { from: "/w/earliest", to: "/w/old" }, now);
    disk = { "/w/new": "aaa", "/w/other": "bbb" };
    run();
    expect(placed()).toEqual([
      [4, "/w/new", "/w/earliest", "entered"],
      [30, "/w/new", "/w/old", "first_commit"],
    ]);
  });
});

describe("storedPath", () => {
  it("writes a Windows path one way and leaves any other alone (D-049)", () => {
    expect(storedPath("c:\\work\\app")).toBe("C:/work/app");
    expect(storedPath("C:/work/app")).toBe("C:/work/app");
    expect(storedPath("/work/a\\b")).toBe("/work/a\\b");
  });
});

describe("a renamed folder, end to end", () => {
  it("counts the old folder's requests under the new one after the next session there", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "aua-rename-")));
    const logs = join(base, ".claude", "projects", "p");
    mkdirSync(logs, { recursive: true });
    mkdirSync(join(base, "old"));
    /**
     * Runs git in the project.
     * @param args - Its arguments.
     */
    const real = (...args: string[]): void => {
      const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
      expect(spawnSync("git", [...identity, ...args], { cwd: join(base, "old") }).status).toBe(0);
    };
    real("init", "-q");
    real("commit", "-q", "--allow-empty", "-m", "init");
    /**
     * Logs one request and ingests.
     * @param name - The session.
     * @param folder - The folder it ran in.
     * @returns The ingest's outcome.
     */
    const session = (name: string, folder: string) => {
      const line = request(name, name, null, "2026-09-03T09:00:00Z", { cwd: join(base, folder) });
      writeFileSync(join(logs, `${name}.jsonl`), `${JSON.stringify(line)}\n`);
      return runIngestCommand({ home: base, env: {}, full: false, packageRoot: ROOT, now });
    };
    expect(session("one", "old").repositoriesRenamed).toEqual([]);
    renameSync(join(base, "old"), join(base, "new"));
    const [from, to] = [storedPath(join(base, "old")), storedPath(join(base, "new"))];
    expect(session("two", "new").repositoriesRenamed).toEqual([{ from, to }]);
    const stored = openDatabase(
      join(base, ".local", "share", "nilometer", DATABASE_FILE),
      join(ROOT, "core/schema"),
    );
    expect(stored.prepare("SELECT repository, requests FROM obs_usage_by_repo").all()).toEqual([
      { repository: to, requests: 2 },
    ]);
    stored.close();
  }, 60_000);
});
