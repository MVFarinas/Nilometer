/**
 * @file Tests for core/pricing/update.ts: downloading, choosing and scheduling price tables (D-107).
 *
 * No test uses the network: downloads are injected, and the real one is given `data:` addresses.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { type Db, openDatabase } from "../../../../core/db/database.js";
import { readPriceTable } from "../../../../core/pricing/prices.js";
import {
  CHECK_INTERVAL_MS,
  DOWNLOADED_PRICES_FILE,
  PRICES_URL,
  PriceDownloadError,
  type UpdateOptions,
  currentPrices,
  downloadPrices,
  readUpdateSetting,
  runPricesStep,
  setAutomatic,
  unpricedModels,
  updatePrices,
} from "../../../../core/pricing/update.js";
import { hasPosixModes } from "../../../../core/install/private-files.js";
import { ROOT } from "../metrics/helpers.js";

/** The package's own price file. */
const SHIPPED_PATH = join(ROOT, "core/pricing/prices.json");

/** The package's own table. */
const SHIPPED = readPriceTable(SHIPPED_PATH);

/** A synthetic row for a model the package doesn't price. */
const NEW_ROW = {
  model_id: "claude-test-9",
  effective_from: "0000-01-01",
  input: 1,
  output: 2,
  cache_write_5m: 3,
  cache_write_1h: 4,
  cache_read: 5,
  fast: null,
  standard_rate_max_input_tokens: null,
  source_url: "https://example.test",
  verified_on: "2026-12-01",
};

/**
 * Builds a published file: the package's rows plus one new model.
 * @param revision - Its revision.
 * @param format - Its format.
 * @returns The file's text.
 */
function published(revision: number, format = 1): string {
  return JSON.stringify({ format, revision, rows: [NEW_ROW, ...SHIPPED.rows] });
}

/** A fresh database and data directory, with a settable clock and counted downloads. */
interface Setup {
  /** Database. */
  readonly db: Db;
  /** Options for the functions under test. */
  readonly options: UpdateOptions;
  /** Clock, in epoch milliseconds. */
  readonly clock: { ms: number };
  /** Downloads made. */
  readonly calls: { count: number };
}

/**
 * Makes a setup.
 * @param download - What the published address answers.
 * @returns The setup.
 */
function setup(download: () => string = () => published(SHIPPED.revision + 1)): Setup {
  const clock = { ms: Date.parse("2026-12-27T12:00:00Z") };
  const calls = { count: 0 };
  return {
    db: openDatabase(":memory:", join(ROOT, "core/schema")),
    clock,
    calls,
    options: {
      packageRoot: ROOT,
      dataDir: mkdtempSync(join(tmpdir(), "aua-price-update-")),
      now: () => new Date(clock.ms),
      download: () => {
        calls.count += 1;
        return download();
      },
    },
  };
}

/**
 * Counts stored price rows for the new model.
 * @param db - Database.
 * @returns 1 when its price is in use, else 0.
 */
function newModelRows(db: Db): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM prices WHERE model_id = ?")
    .get(NEW_ROW.model_id) as { n: number };
  return row.n;
}

describe("downloadPrices", () => {
  it("returns what the address answers", () => {
    expect(downloadPrices("data:application/json,%7B%22a%22%3A1%7D")).toBe('{"a":1}');
  });

  it("reports an address that can't be reached in one printable line", () => {
    expect(() => downloadPrices("http://127.0.0.1:1/")).toThrow(PriceDownloadError);
    expect(() => downloadPrices("nonsense:\u001b[2J")).toThrow(/^[\x20-\x7e]+$/);
  });

  it("refuses a file over its size limit", () => {
    // 20 bytes against a 10-byte limit: a real 1 MB address wouldn't fit on a command line.
    expect(() => downloadPrices(`data:text/plain,${"x".repeat(20)}`, 10)).toThrow(
      PriceDownloadError,
    );
  });

  it("names the public repository's prices branch over HTTPS", () => {
    expect(PRICES_URL).toBe(
      "https://raw.githubusercontent.com/MVFarinas/Nilometer/prices/prices.json",
    );
  });
});

describe("currentPrices", () => {
  it("uses the package's table with nothing downloaded", () => {
    const { options } = setup();
    expect(currentPrices(options)).toEqual({ table: SHIPPED, source: "package", problem: null });
  });

  it("uses a downloaded table only while its revision is higher", () => {
    const { options } = setup();
    const path = join(options.dataDir, DOWNLOADED_PRICES_FILE);
    writeFileSync(path, published(SHIPPED.revision + 1));
    expect(currentPrices(options)).toMatchObject({ source: "download", problem: null });
    // As after a Nilometer upgrade that ships the same prices or newer ones.
    writeFileSync(path, published(SHIPPED.revision));
    expect(currentPrices(options)).toMatchObject({ source: "package", problem: null });
  });

  it("falls back to the package's table and says why when the download is damaged", () => {
    const { options } = setup();
    writeFileSync(join(options.dataDir, DOWNLOADED_PRICES_FILE), "{ nope");
    const current = currentPrices(options);
    expect(current).toMatchObject({ table: SHIPPED, source: "package" });
    expect(current.problem).toContain("is not valid JSON");
  });

  it("falls back when the download can't be read at all", () => {
    const { options } = setup();
    mkdirSync(join(options.dataDir, DOWNLOADED_PRICES_FILE));
    expect(currentPrices(options).problem).toContain("couldn't be read");
  });
});

describe("updatePrices", () => {
  it("stores a newer table owner-only and prices the new model at once", () => {
    const { db, options } = setup();
    expect(updatePrices(db, options)).toEqual({
      kind: "updated",
      revision: SHIPPED.revision + 1,
      added: ["claude-test-9"],
    });
    const path = join(options.dataDir, DOWNLOADED_PRICES_FILE);
    expect(readFileSync(path, "utf8")).toBe(published(SHIPPED.revision + 1));
    // Windows has no modes to check (D-049); 0o600 stands in there.
    const mode = hasPosixModes(process.platform) ? statSync(path).mode & 0o777 : 0o600;
    expect(mode).toBe(0o600);
    expect(newModelRows(db)).toBe(1);
    expect(readUpdateSetting(db)).toEqual({
      automatic: false,
      lastCheckUtc: "2026-12-27T12:00:00.000Z",
    });
    // A second one finds nothing newer than what was just downloaded.
    expect(updatePrices(db, options)).toEqual({ kind: "current", revision: SHIPPED.revision + 1 });
  });

  it.each([
    [
      "the network fails",
      () => {
        throw new PriceDownloadError("ENOTFOUND");
      },
      "ENOTFOUND",
    ],
    ["the answer isn't a price table", () => "<html>", "is not valid JSON"],
    ["the format is newer", () => published(99, 2), "needs a newer Nilometer"],
  ])("changes nothing when %s", (_name, download, reason) => {
    const { db, options } = setup(download);
    const outcome = updatePrices(db, options);
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.reason).toContain(reason);
    expect(existsSync(join(options.dataDir, DOWNLOADED_PRICES_FILE))).toBe(false);
    expect(newModelRows(db)).toBe(0);
  });

  it("rethrows an unexpected error, and one from writing the file", () => {
    const bug = setup(() => {
      throw new RangeError("bug");
    });
    expect(() => updatePrices(bug.db, bug.options)).toThrow(RangeError);
    const { db, options } = setup();
    const missing = join(options.dataDir, "gone");
    expect(() => updatePrices(db, { ...options, dataDir: missing })).toThrow(/ENOENT/);
    expect(newModelRows(db)).toBe(0);
  });
});

describe("runPricesStep", () => {
  it("never downloads unless automatic updates are on", () => {
    const { db, options, calls } = setup();
    expect(readUpdateSetting(db)).toEqual({ automatic: false, lastCheckUtc: null });
    expect(runPricesStep(db, options)).toEqual({ update: null, problem: null });
    setAutomatic(db, true);
    setAutomatic(db, false);
    runPricesStep(db, options);
    expect(calls.count).toBe(0);
    expect(newModelRows(db)).toBe(0);
  });

  it("downloads at most once a day, and keeps using the table in between", () => {
    const { db, options, clock, calls } = setup();
    setAutomatic(db, true);
    expect(runPricesStep(db, options).update).toMatchObject({ kind: "updated" });
    clock.ms += CHECK_INTERVAL_MS - 1;
    expect(runPricesStep(db, options).update).toBeNull();
    expect(newModelRows(db)).toBe(1);
    clock.ms += 1;
    expect(runPricesStep(db, options).update).toMatchObject({ kind: "current" });
    expect(calls.count).toBe(2);
  });

  it("waits a day after a failed check too, and checks when the clock was set back", () => {
    const { db, options, clock, calls } = setup(() => {
      throw new PriceDownloadError("ENOTFOUND");
    });
    setAutomatic(db, true);
    expect(runPricesStep(db, options).update).toEqual({ kind: "failed", reason: "ENOTFOUND" });
    runPricesStep(db, options);
    expect(calls.count).toBe(1);
    clock.ms -= CHECK_INTERVAL_MS;
    runPricesStep(db, options);
    expect(calls.count).toBe(2);
  });
});

describe("unpricedModels", () => {
  it("is empty with nothing stored", () => {
    expect(unpricedModels(setup().db)).toEqual([]);
  });
});
