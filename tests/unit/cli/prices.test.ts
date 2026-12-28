/**
 * @file Tests for `nilometer prices` and its output (cli/prices.ts, cli/program.ts; D-107).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  describePriceStatus,
  describePriceUpdate,
  describePricesStep,
} from "../../../cli/prices.js";
import { type CliDeps, runCli } from "../../../cli/program.js";
import { PriceDownloadError } from "../../../core/pricing/update.js";
import { readPriceTable } from "../../../core/pricing/prices.js";
import { ROOT } from "../core/metrics/helpers.js";

/** The package's own table. */
const SHIPPED = readPriceTable(join(ROOT, "core/pricing/prices.json"));

/** A published file one revision ahead, pricing one more model. */
const PUBLISHED = JSON.stringify({
  format: 1,
  revision: SHIPPED.revision + 1,
  rows: [{ ...SHIPPED.rows[0], model_id: "claude-test-9" }, ...SHIPPED.rows],
});

/**
 * CLI dependencies over a fresh home whose one session log uses a model the package doesn't price.
 * @param downloadPrices - What the published address answers.
 * @returns The dependencies and the output lines.
 */
function testDeps(downloadPrices: () => string = () => PUBLISHED): {
  deps: CliDeps;
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  const home = mkdtempSync(join(tmpdir(), "aua-cli-prices-"));
  const project = join(home, ".claude", "projects", "-synthetic");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "s.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      sessionId: "s",
      timestamp: "2026-12-27T12:00:00Z",
      message: {
        id: "m1",
        model: "claude-test-9",
        usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 0 },
      },
    })}\n`,
  );
  return {
    deps: {
      home,
      env: {},
      packageRoot: ROOT,
      now: () => new Date("2026-12-27T13:00:00Z"),
      print: (line) => out.push(line),
      printError: (line) => err.push(line),
      timeZone: "UTC",
      downloadPrices,
    },
    out,
    err,
  };
}

describe("nilometer prices", () => {
  it("prices a new model after an update, with no second ingest", () => {
    const { deps, out } = testDeps();
    expect(runCli(["ingest"], deps)).toBe(0);
    out.length = 0;
    expect(runCli(["prices", "status"], deps)).toBe(0);
    expect(out[0]).toContain(`revision ${SHIPPED.revision}, shipped with this version`);
    expect(out[1]).toBe(
      "Automatic updates: off (`nilometer prices auto on` turns them on). Last check: never.",
    );
    expect(out.slice(2)).toEqual([
      "Requests with no price, left out of the API list price amounts:",
      "  claude-test-9: 1 request, no price for this model",
    ]);
    out.length = 0;
    expect(runCli(["prices", "update"], deps)).toBe(0);
    expect(out).toEqual([
      `Prices: updated to revision ${SHIPPED.revision + 1}; now priced: claude-test-9.`,
    ]);
    out.length = 0;
    expect(runCli(["prices", "status"], deps)).toBe(0);
    expect(out[0]).toContain("downloaded");
    expect(out[1]).toContain("Last check: 2026-12-27 13:00.");
    expect(out.at(-1)).toBe("Every stored request has a price.");
  });

  it("exits 1 and keeps the prices when the download fails", () => {
    const { deps, out, err } = testDeps(() => {
      throw new PriceDownloadError("ENOTFOUND");
    });
    expect(runCli(["prices", "update"], deps)).toBe(1);
    expect(out).toEqual([]);
    expect(err).toEqual([
      "Prices: not updated (ENOTFOUND). The prices already here are still used.",
    ]);
  });

  it("lets an ingest update prices only after `auto on`, and still ingests when it can't", () => {
    let downloads = 0;
    const { deps, out } = testDeps(() => {
      downloads += 1;
      throw new PriceDownloadError("ENOTFOUND");
    });
    expect(runCli(["ingest"], deps)).toBe(0);
    expect(downloads).toBe(0);
    expect(runCli(["prices", "auto", "on"], deps)).toBe(0);
    expect(out.join("\n")).toContain("Automatic price updates are on");
    out.length = 0;
    expect(runCli(["ingest"], deps)).toBe(0);
    expect(downloads).toBe(1);
    expect(out).toContain(
      "Prices: not updated (ENOTFOUND). The prices already here are still used.",
    );
    expect(runCli(["prices", "auto", "off"], deps)).toBe(0);
    expect(out.at(-1)).toContain("Automatic price updates are off.");
  });

  it("refuses a setting other than on or off", () => {
    const { deps, err } = testDeps();
    expect(runCli(["prices", "auto", "maybe"], deps)).toBe(1);
    expect(err.join("\n")).toContain("Allowed choices are on, off");
  });
});

describe("price wording", () => {
  it("stays quiet in an ingest when nothing changed, and names a damaged download", () => {
    expect(describePricesStep({ update: null, problem: null })).toEqual([]);
    expect(describePricesStep({ update: { kind: "current", revision: 3 }, problem: "p" })).toEqual([
      "Prices: the downloaded table isn't used (p). Run `nilometer prices update` to replace it.",
    ]);
    expect(describePriceUpdate({ kind: "current", revision: 3 })).toEqual([
      "Prices: revision 3 is the latest published.",
    ]);
    expect(describePriceUpdate({ kind: "updated", revision: 4, added: [] })).toEqual([
      "Prices: updated to revision 4.",
    ]);
  });

  it("escapes a logged model name and passes on a reason it doesn't know", () => {
    const lines = describePriceStatus(
      { table: { revision: 1, rows: [] }, source: "package", problem: null },
      { automatic: true, lastCheckUtc: null },
      [
        { model: "a\u001b[2J", reason: "new_reason", requests: 2 },
        { model: null, reason: "no_price_row", requests: 1 },
      ],
      "UTC",
    );
    expect(lines.join("\n")).not.toContain("\u001b");
    expect(lines[0]).toContain("on never");
    expect(lines[1]).toBe("Automatic updates: on. Last check: never.");
    expect(lines.at(-2)).toContain("2 requests, new_reason");
    expect(lines.at(-1)).toBe("  unknown model: 1 request, no price for this model");
  });
});
