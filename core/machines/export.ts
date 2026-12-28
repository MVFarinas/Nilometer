/**
 * @file Writing this machine's records to the synced folder (D-103, step G7.1).
 *
 * Each of this machine's stored lines is scrubbed (core/machines/scrub.ts) and written to a gzip file
 * for its kind and the month it was first read. Only months that gained lines since the last export
 * change, and they gain only those lines: a gzip file may hold several compressed pieces, read as one,
 * so new lines are one more piece at the end (D-110). Each file is written to a temporary name and
 * renamed, so another machine reads the old file or the new one, never half of one. Lines read from
 * other machines are never exported again.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { type Db, blobBytes } from "../db/database.js";
import type { SourceKind } from "../ingest/store.js";
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "../install/private-files.js";
import {
  EXPORT_FORMAT,
  FOLDER_DIR,
  MACHINE_FILE,
  type MachineInfo,
  exportFileName,
} from "./folder.js";
import { lineOrigin, scrubLine } from "./scrub.js";

/** What an export needs. */
export interface ExportOptions {
  /** The synced folder. */
  readonly folder: string;
  /** This machine's ID. */
  readonly machineId: string;
  /** This machine's label. */
  readonly label: string;
  /** This machine's account, hashed. */
  readonly accountHash: string;
  /** The Nilometer version writing it. */
  readonly nilometerVersion: string;
  /** The clock. */
  readonly now: () => Date;
  /** Rewrite every month, not only those with new lines (the folder was new, or its files are missing). */
  readonly everything: boolean;
}

/** What an export did. */
export interface ExportSummary {
  /** Files changed, by name. */
  readonly files: readonly string[];
  /** Lines written to those files: the new ones, or a whole file's when it was written again. */
  readonly lines: number;
  /** Lines not sent on because they're malformed; they stay reported on this machine. */
  readonly notSent: number;
}

/** SQL for this machine's own lines: not from another machine's folder. */
const LOCAL_LINES = `FROM raw_lines l
  JOIN source_files f ON f.id = l.source_file_id
  JOIN ingest_runs r ON r.id = l.first_run_id
  WHERE NOT EXISTS (SELECT 1 FROM machine_files mf WHERE mf.source_file_id = l.source_file_id)`;

/**
 * Writes a file through a temporary name, owner-only.
 * @param path - The final path.
 * @param data - Its contents.
 */
export function writeAtomically(path: string, data: Buffer | string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, data, { mode: PRIVATE_FILE_MODE });
  renameSync(temporary, path);
}

/**
 * How many pieces a file may hold before they are joined. Each piece is compressed on its own, so many
 * small ones take more room than one; joining reads no stored line, only the file itself.
 */
export const MAX_PARTS = 50;

/** One `export_files` row: a file as this machine last wrote it. */
interface WrittenFile {
  /** Its SHA-256. */
  readonly sha: string;
  /** The highest local line it covers. */
  readonly lastLineId: number;
  /** Its compressed pieces. */
  readonly parts: number;
}

/**
 * Hashes a file's contents.
 * @param data - The contents.
 * @returns SHA-256, lowercase hex.
 */
function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Reads a file this machine wrote, if it's still exactly what was written.
 *
 * A sync provider can delete a file, restore an old version, or leave a damaged one. Adding to any of
 * those would lose the missing lines for good, so only a file with the recorded hash is added to.
 * @param db - Open, migrated database.
 * @param path - The file.
 * @param name - Its name, the row's key.
 * @returns Its contents and row, or null when it must be written whole.
 */
function readUnchanged(
  db: Db,
  path: string,
  name: string,
): { data: Buffer; written: WrittenFile } | null {
  const written = db
    .prepare(
      "SELECT file_sha256 AS sha, last_line_id AS lastLineId, parts FROM export_files WHERE name = ?",
    )
    .get(name) as unknown as WrittenFile | undefined;
  if (written === undefined) {
    return null;
  }
  let data: Buffer;
  try {
    data = readFileSync(path);
  } catch {
    return null;
  }
  return sha256(data) === written.sha ? { data, written } : null;
}

/**
 * Exports this machine's lines to the folder.
 * @param db - Open, migrated database, with this run's lines stored.
 * @param options - Folder, identity, account, clock, and whether to rewrite every month.
 * @returns The files written and line counts.
 */
export function exportThisMachine(db: Db, options: ExportOptions): ExportSummary {
  const dir = join(options.folder, FOLDER_DIR, options.machineId);
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const since = options.everything
    ? 0
    : (db.prepare("SELECT last_exported_line_id AS id FROM this_machine").get() as { id: number })
        .id;
  const top = (
    db.prepare(`SELECT COALESCE(MAX(l.id), 0) AS id ${LOCAL_LINES}`).get() as {
      id: number;
    }
  ).id;
  // A month is the UTC month of the run that first read the line: fixed once read, so a month's file
  // only ever gains lines.
  const months = db
    .prepare(
      `SELECT DISTINCT f.kind AS kind, substr(r.started_at, 1, 7) AS month ${LOCAL_LINES} AND l.id > ? ORDER BY 1, 2`,
    )
    .all(since) as { kind: SourceKind; month: string }[];
  const lines = db.prepare(
    `SELECT l.content_hash AS hash, f.relative_path AS path, l.bytes AS bytes ${LOCAL_LINES}
     AND l.id > ? AND f.kind = ? AND substr(r.started_at, 1, 7) = ? ORDER BY l.id`,
  );
  const remember = db.prepare(
    `INSERT INTO export_files (name, file_sha256, last_line_id, parts) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET file_sha256 = excluded.file_sha256,
       last_line_id = excluded.last_line_id, parts = excluded.parts`,
  );
  const files: string[] = [];
  let written = 0;
  let notSent = 0;
  for (const { kind, month } of months) {
    const name = exportFileName(kind, month);
    const path = join(dir, name);
    // since is 0 for a folder that is new to this machine, whose old rows describe another folder.
    const current = since === 0 ? null : readUnchanged(db, path, name);
    const out: string[] = [];
    // The file's own position, not since: after a run that stopped between two files, they differ.
    for (const row of lines.iterate(current?.written.lastLineId ?? 0, kind, month) as Iterable<{
      hash: string;
      path: string;
      bytes: Uint8Array;
    }>) {
      const scrubbed = scrubLine(kind, blobBytes(row.bytes), lineOrigin(row.path, row.hash));
      if (scrubbed === null) {
        notSent += 1;
      } else {
        out.push(scrubbed);
      }
    }
    const added = Buffer.from(out.map((line) => `${line}\n`).join(""), "utf8");
    let data: Buffer;
    let parts = 1;
    if (current === null) {
      data = gzipSync(added);
    } else if (current.written.parts >= MAX_PARTS) {
      // No size limit: the hash says this is the file this machine wrote, not untrusted input.
      const whole = gunzipSync(current.data);
      data = gzipSync(Buffer.concat([whole, added]));
    } else {
      data = Buffer.concat([current.data, gzipSync(added)]);
      parts = current.written.parts + 1;
    }
    writeAtomically(path, data);
    // After the file: if this never runs, the hash won't match and the file is written whole.
    remember.run(name, sha256(data), top, parts);
    files.push(name);
    written += out.length;
  }
  const info: MachineInfo = {
    format: EXPORT_FORMAT,
    machineId: options.machineId,
    label: options.label,
    accountHash: options.accountHash,
    exportedAt: options.now().toISOString(),
    nilometerVersion: options.nilometerVersion,
  };
  // Last, so another machine never sees a description newer than the files it describes.
  writeAtomically(join(dir, MACHINE_FILE), `${JSON.stringify(info, null, 2)}\n`);
  db.prepare("UPDATE this_machine SET last_exported_line_id = ?").run(top);
  return { files, lines: written, notSent };
}
