/**
 * @file Keeping the price table current without a new release (D-107).
 *
 * Prices ship with the package and are also published as one file on the public repository's
 * `prices` branch. `nilometer prices update` downloads that file, and `nilometer prices auto on` lets
 * an ingest do it at most once a day. Without either, nothing here touches the network (README
 * § Privacy). The request names the file and sends nothing about the user or their usage.
 *
 * The downloaded copy is checked exactly as the committed one is (D-005: sourced rows, exact model
 * IDs, never a guess), and is used only while its revision is newer than the package's.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Db } from "../db/database.js";
import { PRIVATE_FILE_MODE, hasPosixModes } from "../install/private-files.js";
import {
  type PriceTable,
  PriceTableError,
  parsePriceTable,
  readPriceTable,
  syncPrices,
} from "./prices.js";

/** Where the reviewed price table is published. Fixed in code: no setting or file can point it elsewhere. */
export const PRICES_URL =
  "https://raw.githubusercontent.com/MVFarinas/Nilometer/prices/prices.json";

/** The downloaded table's file name in the data directory. */
export const DOWNLOADED_PRICES_FILE = "nilometer-prices.json";

/** Shortest time between two automatic checks. Prices change every few weeks, so a day is ample. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** How long a download may take. An ingest waits for it, so it is short. */
const TIMEOUT_MS = 5000;

/** Largest file accepted, in bytes. The table is about 15 KB. */
const MAX_BYTES = 1024 * 1024;

/**
 * The download, run by a child Node.js process because the commands are synchronous and `fetch`
 * isn't. A redirect is an error: the address is fixed, so being sent elsewhere is never expected.
 */
const DOWNLOAD_SCRIPT = `
fetch(process.argv[1], { redirect: "error", headers: { "user-agent": "nilometer" }, signal: AbortSignal.timeout(${TIMEOUT_MS}) })
  .then(async (response) => {
    if (!response.ok) { throw new Error("HTTP " + response.status); }
    process.stdout.write(await response.text());
  })
  .catch((error) => {
    process.stderr.write(String((error.cause && (error.cause.code || error.cause.message)) || error.message));
    process.exitCode = 1;
  });
`;

/** A download that didn't happen. Always safe to report: prices stay as they were. */
export class PriceDownloadError extends Error {
  /**
   * Creates the error.
   * @param message - Why, for the user.
   */
  constructor(message: string) {
    super(message);
    this.name = "PriceDownloadError";
  }
}

/**
 * Downloads the published price table. This is the only code here that uses the network.
 * @param url - Address of the file; only tests pass one.
 * @param maxBytes - Largest answer accepted; only tests pass one.
 * @returns The file's text, not yet validated.
 * @throws {PriceDownloadError} If it can't be fetched in time, is too large, or isn't found.
 */
export function downloadPrices(url: string = PRICES_URL, maxBytes: number = MAX_BYTES): string {
  const result = spawnSync(process.execPath, ["-e", DOWNLOAD_SCRIPT, url], {
    encoding: "utf8",
    maxBuffer: maxBytes,
    // A little longer than the request's own limit, so its message is the one that's normally seen.
    timeout: TIMEOUT_MS + 3000,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new PriceDownloadError(result.error.message);
  }
  if (result.status !== 0) {
    // One line, and no control characters: part of it can come from the other end (D-050).
    const reason = result.stderr.replace(/[^\x20-\x7e]+/g, " ").trim();
    throw new PriceDownloadError(reason === "" ? "no reason given" : reason.slice(0, 200));
  }
  return result.stdout;
}

/** The price table in use, and where it came from. */
export interface CurrentPrices {
  /** The table. */
  readonly table: PriceTable;
  /** `package` for the one Nilometer ships with, `download` for a newer published one. */
  readonly source: "package" | "download";
  /** Why a downloaded copy on disk was passed over, or null when it's fine or absent. */
  readonly problem: string | null;
}

/** Where the two copies are. */
export interface PriceLocations {
  /** Package root containing `core/pricing/prices.json`. */
  readonly packageRoot: string;
  /** The data directory. */
  readonly dataDir: string;
}

/**
 * Picks the price table to use: the package's, or a downloaded one with a higher revision.
 * @param where - Where the copies are.
 * @returns The table, its source, and any problem with the downloaded copy.
 * @throws {PriceTableError} If the package's own table is invalid. A damaged download never throws:
 *   the package's prices still work, so it is passed over and named.
 */
export function currentPrices(where: PriceLocations): CurrentPrices {
  const shipped = readPriceTable(join(where.packageRoot, "core", "pricing", "prices.json"));
  const path = join(where.dataDir, DOWNLOADED_PRICES_FILE);
  if (!existsSync(path)) {
    return { table: shipped, source: "package", problem: null };
  }
  try {
    const downloaded = readPriceTable(path);
    // Equal revisions hold the same rows; the package's needs no file that can be damaged.
    return downloaded.revision > shipped.revision
      ? { table: downloaded, source: "download", problem: null }
      : { table: shipped, source: "package", problem: null };
  } catch (error) {
    return {
      table: shipped,
      source: "package",
      problem: error instanceof PriceTableError ? error.message : `${path} couldn't be read`,
    };
  }
}

/** The automatic-update setting. */
export interface UpdateSetting {
  /** Whether an ingest may check for prices. */
  readonly automatic: boolean;
  /** Last attempt, ISO-8601 UTC, or null before the first. */
  readonly lastCheckUtc: string | null;
}

/**
 * Reads the automatic-update setting.
 * @param db - Open, migrated database.
 * @returns The setting; off when the user never set it.
 */
export function readUpdateSetting(db: Db): UpdateSetting {
  const row = db.prepare("SELECT automatic, last_check_utc FROM price_updates").get() as
    { automatic: number; last_check_utc: string | null } | undefined;
  return { automatic: row?.automatic === 1, lastCheckUtc: row?.last_check_utc ?? null };
}

/**
 * Turns automatic updates on or off.
 * @param db - Open, migrated database.
 * @param automatic - The new setting.
 */
export function setAutomatic(db: Db, automatic: boolean): void {
  db.prepare(
    `INSERT INTO price_updates (id, automatic) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET automatic = excluded.automatic`,
  ).run(automatic ? 1 : 0);
}

/** What one update did. */
export type PriceUpdate =
  | {
      /** A newer table was downloaded and is in use. */
      readonly kind: "updated";
      /** Its revision. */
      readonly revision: number;
      /** Model IDs priced now that weren't before, sorted. */
      readonly added: readonly string[];
    }
  | {
      /** The published table isn't newer than the one in use. */
      readonly kind: "current";
      /** The revision in use. */
      readonly revision: number;
    }
  | {
      /** Nothing was downloaded, or what was downloaded isn't valid; the prices in use stay. */
      readonly kind: "failed";
      /** Why. */
      readonly reason: string;
    };

/** What an update needs besides the database. */
export interface UpdateOptions extends PriceLocations {
  /** Clock. */
  readonly now: () => Date;
  /** Downloads the published table; replaced in tests so they never use the network. */
  readonly download?: (() => string) | undefined;
}

/**
 * Writes the downloaded table owner-only, through a rename so no reader sees half a file.
 * @param path - Destination.
 * @param text - The validated file's text.
 * @throws {Error} If the file can't be written; nothing is left behind.
 */
function store(path: string, text: string): void {
  const temporary = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(temporary, text, { mode: PRIVATE_FILE_MODE });
    if (hasPosixModes(process.platform)) {
      // writeFile's mode is filtered by the umask; chmod makes it exact (D-043).
      chmodSync(temporary, PRIVATE_FILE_MODE);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Downloads the published table and, when it's newer, starts using it.
 * @param db - Open, migrated database; its `prices` table is replaced on an update, so the next
 *   report uses the new rates without an ingest (D-006).
 * @param options - Locations, clock, and download.
 * @returns What happened. A failed download or an invalid file is an outcome, not an error.
 * @throws {PriceTableError} If the package's own table is invalid.
 * @throws {Error} If the file can't be written to the data directory.
 */
export function updatePrices(db: Db, options: UpdateOptions): PriceUpdate {
  const before = currentPrices(options).table;
  // Recorded before the attempt: an automatic check that fails waits a day too, so a machine with no
  // connection doesn't wait for the timeout on every ingest.
  db.prepare(
    `INSERT INTO price_updates (id, last_check_utc) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET last_check_utc = excluded.last_check_utc`,
  ).run(options.now().toISOString());
  let text: string;
  let published: PriceTable;
  try {
    text = (options.download ?? downloadPrices)();
    published = parsePriceTable(text, "the published price table");
  } catch (error) {
    if (error instanceof PriceDownloadError || error instanceof PriceTableError) {
      return { kind: "failed", reason: error.message };
    }
    throw error;
  }
  if (published.revision <= before.revision) {
    return { kind: "current", revision: before.revision };
  }
  store(join(options.dataDir, DOWNLOADED_PRICES_FILE), text);
  syncPrices(db, published.rows);
  const known = new Set(before.rows.map((row) => row.model_id));
  const added = new Set(published.rows.map((row) => row.model_id).filter((id) => !known.has(id)));
  return { kind: "updated", revision: published.revision, added: [...added].sort() };
}

/** What an ingest's price step did. */
export interface PricesStep {
  /** The automatic update, or null when it's off or was already done in the last day. */
  readonly update: PriceUpdate | null;
  /** Why a downloaded copy on disk was passed over, or null. */
  readonly problem: string | null;
}

/**
 * An ingest's price step: an automatic check when one is allowed and due, then the prices into the
 * database.
 * @param db - Open, migrated database.
 * @param options - Locations, clock, and download.
 * @returns What it did.
 * @throws {PriceTableError} If the package's own table is invalid.
 * @throws {Error} If a downloaded table can't be written to the data directory.
 */
export function runPricesStep(db: Db, options: UpdateOptions): PricesStep {
  const { automatic, lastCheckUtc } = readUpdateSetting(db);
  const elapsed =
    lastCheckUtc === null ? Infinity : options.now().getTime() - Date.parse(lastCheckUtc);
  // A negative gap means the clock was set back; checking then beats waiting for the old time to pass.
  const due = elapsed < 0 || elapsed >= CHECK_INTERVAL_MS;
  const update = automatic && due ? updatePrices(db, options) : null;
  const current = currentPrices(options);
  syncPrices(db, current.table.rows);
  return { update, problem: current.problem };
}

/** Requests of one model left out of the API list price amounts, and why. */
export interface UnpricedModel {
  /** The model ID as logged; null when the log had none. */
  readonly model: string | null;
  /** The cost view's reason, e.g. `no_price_row`. */
  readonly reason: string;
  /** How many requests. */
  readonly requests: number;
}

/**
 * Lists what the stored prices can't cover.
 * @param db - Open, migrated database.
 * @returns One row per model and reason, most requests first.
 */
export function unpricedModels(db: Db): UnpricedModel[] {
  return db
    .prepare(
      `SELECT model, unpriced_reason AS reason, COUNT(*) AS requests FROM unpriced_requests
       GROUP BY model, unpriced_reason ORDER BY requests DESC, model, reason`,
    )
    .all() as unknown as UnpricedModel[];
}
