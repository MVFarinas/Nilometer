/**
 * @file Command-line program: the `init`, `ingest`, `report`, `explain`, `plan-price`, and
 * `uninstall` commands and their messages.
 *
 * Implements docs/development.md P1.3, P4.8, P7.1, P7.2, the plan price entry D-027 needs, and
 * `report --save --html` (step G1.4, D-070). Logic lives in core/install/install.ts; this module only parses flags,
 * calls it, and turns outcomes into words. All wording here follows CLAUDE.md "Wording is part of
 * correctness": messages state what happened, never advice or judgment.
 */
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

import { Argument, Command, CommanderError } from "commander";

import { SchemaVersionError, transaction } from "../core/db/database.js";

import { type IngestCommandOutcome, runIngestCommand } from "../core/ingest/command.js";
import { MachinesError, leaveFolder, setFolder } from "../core/machines/machines.js";
import {
  describeFolderSet,
  describeLeave,
  describeMachineList,
  describeMachinesStep,
} from "./machines.js";
import {
  describeAutomatic,
  describePriceStatus,
  describePriceUpdate,
  describePricesStep,
} from "./prices.js";
import { DiscoveryError } from "../core/ingest/discover.js";
import {
  type DataDeletion,
  deleteDataFiles,
  describeTightened,
} from "../core/install/private-files.js";
import { packageVersion, resolveDataDir } from "../core/install/locations.js";
import { InstallRecordError } from "../core/install/record.js";
import {
  type PlanDatabaseOptions,
  type PlanPriceEntry,
  PlanPriceError,
  type PlanPriceRow,
  listPlanPrices,
  setPlanPrice,
  validatePlanPrice,
  withPlanDatabase,
} from "../core/plans/plan-prices.js";
import { PriceTableError } from "../core/pricing/prices.js";
import {
  currentPrices,
  readUpdateSetting,
  setAutomatic,
  unpricedModels,
  updatePrices,
} from "../core/pricing/update.js";
import {
  type InitOutcome,
  type InstallOptions,
  type UninstallOutcome,
  runInit,
  runUninstall,
} from "../core/install/install.js";
import { SettingsError, locateSettings } from "../core/settings/settings-file.js";
import {
  CCUSAGE_VERSION,
  type VerifyResult,
  runCcusage,
  runVerify,
} from "../core/verify/verify.js";
import { type OpenResult, openPage } from "../core/util/open-page.js";
import { type ListenOptions, listenView } from "../core/view/server.js";
import {
  type AliasEntry,
  type AliasRow,
  RepositoryAliasError,
  listAliases,
  normalizeRepositoryPath,
  removeAlias,
  setAlias,
  validateAlias,
} from "../core/plans/repository-aliases.js";
import { METRIC_NAMES, UnknownMetricError, explain, renderExplanation } from "../viewer/explain.js";
import { formatNumber } from "../viewer/format.js";
import {
  NoDatabaseError,
  readReport,
  type StoredDataSummary,
  summarizeStoredData,
  withReportDatabase,
} from "../viewer/report.js";
import { loadHtmlData } from "../viewer/html-data.js";
import type { PageServing } from "../viewer/html-contract.js";
import { renderHtmlReport } from "../viewer/html.js";
import { saveReport } from "../viewer/save.js";
import {
  type ReportInput,
  displayPath,
  plural,
  renderReport,
  reportJson,
} from "../viewer/render.js";

/** Everything the program needs from its environment, injected so tests never touch real homes. */
export interface CliDeps {
  /** The user's home directory. */
  readonly home: string;
  /** Process environment. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Package root containing `hooks/statusline.sh`. */
  readonly packageRoot: string;
  /** Current time. */
  readonly now: () => Date;
  /** Writes a line to stdout. */
  readonly print: (line: string) => void;
  /** Writes a line to stderr. */
  readonly printError: (line: string) => void;
  /**
   * Runs ccusage for `verify`; defaults to the real one, which uses the network. Overridden in
   * tests so the command can be exercised without npx (D-064).
   */
  readonly runCcusage?: () => string;
  /**
   * Downloads the published price table; defaults to the real one, which uses the network. Overridden
   * in tests so none of them does (D-107).
   */
  readonly downloadPrices?: () => string;
  /** IANA zone the report shows times in: the machine's zone (D-007). */
  readonly timeZone: string;
  /**
   * Opens a saved page for `report --open`; defaults to the platform's opener. Overridden in tests
   * so they never launch a browser (D-082).
   */
  readonly openPage?: (path: string) => OpenResult;
  /**
   * Starts `nilometer view`'s server; defaults to {@link listenView}. Overridden in tests so no port
   * is opened (D-097).
   */
  readonly serveView?: (options: ListenOptions) => void;
  /** A fresh token for `nilometer view`'s address; defaults to 24 random bytes. Fixed in tests. */
  readonly viewToken?: (() => string) | undefined;
}

/** Flags shared by `init` and `uninstall`. */
interface LocationFlags {
  /** `--settings <path>` */
  readonly settings?: string;
  /** `--data-dir <path>` */
  readonly dataDir?: string;
}

/** The ccusage release `verify` compares against; pinned so two runs compare the same way. */
const CCUSAGE_PIN = CCUSAGE_VERSION;

/** Flags of the `uninstall` command. */
interface UninstallFlags extends LocationFlags {
  /** `--delete-data` */
  readonly deleteData?: boolean;
}

/** Flags of the `ingest` command. */
interface IngestFlags {
  /** `--data-dir <path>` */
  readonly dataDir?: string | undefined;
  /** `--full`: reread every file from the start. */
  readonly full?: boolean;
  /** `--json`: print the outcome as JSON on stdout and nothing else. */
  readonly json?: boolean;
}

/** Readings need a terminal session (D-029); said at install so empty usage windows aren't a surprise. */
export const TERMINAL_ONLY_NOTE =
  "Readings are recorded only when Claude Code runs in a terminal; the VS Code extension doesn't run the status line.";

/** Flags of the `report` command. */
interface ReportFlags {
  /** `--data-dir <path>` */
  readonly dataDir?: string | undefined;
  /** `--json`: print unrounded rows and labels as JSON. */
  readonly json?: boolean;
  /** `--save`: also write a dated text and JSON copy to the data directory (D-030). */
  readonly save?: boolean;
  /** `--html`: with `--save`, also write the self-contained HTML page beside them (D-070). */
  readonly html?: boolean;
  /** `--open`: with `--save --html`, open the saved page (D-082). */
  readonly open?: boolean;
}

/** Flags of the `view` command (D-097). */
interface ViewFlags {
  /** `--data-dir <path>` */
  readonly dataDir?: string | undefined;
  /** `--port <number>`: the port on 127.0.0.1; any free one when omitted. */
  readonly port?: string;
  /** False with `--no-open`: print the address without opening a browser. */
  readonly open?: boolean;
}

/** Refusal for a `--port` that isn't a port number. */
export const BAD_PORT =
  "--port needs a whole number from 1 to 65535, or leave it out for any free port. Nothing was changed.";

/**
 * Reads `--port`.
 * @param value - The flag's text, if given.
 * @returns The port, 0 for any free one, or undefined when the text isn't a port.
 */
export function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) {
    return 0;
  }
  const port = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  return port >= 1 && port <= 65_535 ? port : undefined;
}

/**
 * Refusal for `--open` without both `--save` and `--html`: only a saved page exists to open (D-082).
 * Checked first, so it names everything `--open` needs.
 */
export const OPEN_NEEDS_HTML =
  "--open needs --save --html: only the saved HTML page can be opened. Nothing was changed.";

/**
 * Refusal for `--html` without `--save`. The page is only ever written as a saved copy, never to
 * stdout, so the flag alone has nowhere to go (D-070).
 */
export const HTML_NEEDS_SAVE =
  "--html needs --save: the HTML page is written only as a saved copy, beside the text and JSON. Nothing was changed.";

/** Flags of the `explain` command. */
interface ExplainFlags {
  /** `--data-dir <path>` */
  readonly dataDir?: string | undefined;
  /** `--all`: list every event instead of the first few per number. */
  readonly all?: boolean;
}

/** Events listed per number by `explain` without `--all`. */
export const EXPLAIN_EVENT_LIMIT = 20;

/** Flags of the `plan-price` commands. */
interface PlanPriceFlags {
  /** `--data-dir <path>` */
  readonly dataDir?: string | undefined;
  /** `--name <plan>` (`set` only). */
  readonly name?: string;
}

/**
 * Builds the options for opening the plan price database.
 * @param flags - Parsed `plan-price` flags.
 * @param deps - Program dependencies.
 * @returns Options for `withPlanDatabase`.
 */
export function toPlanDatabaseOptions(flags: PlanPriceFlags, deps: CliDeps): PlanDatabaseOptions {
  return {
    home: deps.home,
    env: {
      NILOMETER_HOME: deps.env["NILOMETER_HOME"],
      XDG_DATA_HOME: deps.env["XDG_DATA_HOME"],
    },
    dataDirOverride: flags.dataDir,
    packageRoot: deps.packageRoot,
  };
}

/**
 * Turns an optional message into zero or one output lines.
 * @param line - The message, or null.
 * @returns An array holding the message, or an empty array.
 */
function optionalLine(line: string | null): string[] {
  return line === null ? [] : [line];
}

/**
 * Tells the user, on stderr so stdout stays clean, that data paths were made owner-only (D-043).
 * @param deps - Program dependencies.
 * @param tightened - Paths that were tightened; nothing is printed when empty.
 */
export function noteTightened(deps: CliDeps, tightened: readonly string[]): void {
  const note = describeTightened(tightened);
  if (note !== null) {
    deps.printError(note);
  }
}

/**
 * Formats a USD amount for plan price messages.
 * @param usd - Dollars.
 * @returns E.g. `$200.00`.
 */
function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/**
 * Describes a stored plan price.
 * @param entry - What was stored.
 * @param previous - The row it replaced, if any.
 * @param databasePath - Where it was stored.
 * @returns Lines for stdout.
 */
export function describePlanPriceSet(
  entry: PlanPriceEntry,
  previous: PlanPriceRow | null,
  databasePath: string,
): string[] {
  return [
    `Plan price from ${entry.month}: ${entry.planName}, ${formatUsd(entry.usdPerMonth)} per month (USD list price).`,
    ...(previous === null
      ? []
      : [
          `Replaced the entry for ${previous.month}: ${previous.planName}, ${formatUsd(previous.usdPerMonth)} per month.`,
        ]),
    `Stored in ${databasePath}`,
  ];
}

/**
 * Describes a stored alias (D-092).
 * @param entry - The alias entered.
 * @param previous - The alias it replaced, if any.
 * @param databasePath - Where it's stored.
 * @param home - Home directory, so paths print as `~/...`.
 * @returns Lines for stdout.
 */
export function describeAliasSet(
  entry: AliasEntry,
  previous: AliasRow | null,
  databasePath: string,
  home: string,
): string[] {
  return [
    `${displayPath(entry.from, home)} now counts under ${displayPath(entry.to, home)}.`,
    ...(previous === null || previous.to === entry.to
      ? []
      : [`Before, it counted under ${displayPath(previous.to, home)}.`]),
    `Stored in ${displayPath(databasePath, home)}`,
  ];
}

/**
 * Describes the stored aliases.
 * @param rows - Rows from `listAliases`.
 * @param home - Home directory, so paths print as `~/...`.
 * @returns Lines for stdout.
 */
export function describeAliasList(rows: readonly AliasRow[], home: string): string[] {
  if (rows.length === 0) {
    return ["No aliases entered."];
  }
  return rows.map(
    (row) =>
      `${displayPath(row.from, home)} counts under ${displayPath(row.to, home)}${row.by === "entered" ? "" : " (joined automatically: same first Git commit)"}`,
  );
}

/**
 * Describes the stored plan prices.
 * @param rows - Rows from `listPlanPrices`.
 * @returns Lines for stdout.
 */
export function describePlanPriceList(rows: readonly PlanPriceRow[]): string[] {
  if (rows.length === 0) {
    return ["No plan prices entered."];
  }
  return rows.map(
    (row) => `From ${row.month}: ${row.planName}, ${formatUsd(row.usdPerMonth)} per month`,
  );
}

/**
 * Builds ingest options from flags and dependencies.
 * @param flags - Parsed `ingest` flags (or `init`'s location flags for the backfill).
 * @param deps - Program dependencies.
 * @returns Options for `runIngestCommand`.
 */
export function toIngestOptions(
  flags: IngestFlags,
  deps: CliDeps,
): Parameters<typeof runIngestCommand>[0] {
  return {
    home: deps.home,
    env: {
      CLAUDE_CONFIG_DIR: deps.env["CLAUDE_CONFIG_DIR"],
      XDG_CONFIG_HOME: deps.env["XDG_CONFIG_HOME"],
      NILOMETER_HOME: deps.env["NILOMETER_HOME"],
      XDG_DATA_HOME: deps.env["XDG_DATA_HOME"],
    },
    dataDirOverride: flags.dataDir,
    full: flags.full === true,
    packageRoot: deps.packageRoot,
    now: deps.now,
    downloadPrices: deps.downloadPrices,
  };
}

/**
 * Turns an ingest outcome into output lines. Counts only: what was read and what is stored.
 * @param outcome - Result of `runIngestCommand`.
 * @returns Lines for stdout.
 */
export function describeIngest(outcome: IngestCommandOutcome): string[] {
  const { run, totals } = outcome;
  const span =
    totals.firstRequestUtc === null || totals.lastRequestUtc === null
      ? "no requests stored yet"
      : `requests stored from ${totals.firstRequestUtc} to ${totals.lastRequestUtc} (UTC)`;
  return [
    `Log roots read: ${outcome.roots.length === 0 ? "none found" : outcome.roots.join(", ")}`,
    // Logs and the spool are named apart: one log plus the spool read as "2 files" and looked
    // like a miscount to someone who had a single session log.
    `This run: ${run.logFiles} session ${run.logFiles === 1 ? "log" : "logs"}${run.spoolRead ? " and the status line spool" : ""}, ${run.linesRead} complete lines read, ${run.linesStored} new, ${run.filesRewritten} rewritten files reread.`,
    `Stored: ${totals.requests} requests (${totals.unkeyedRequests} without IDs), ${totals.limitHits} limit hits, ${totals.otherEvents} other error or retry events, ${totals.modelFallbacks} ${totals.modelFallbacks === 1 ? "request" : "requests"} refused and retried with another model; ${span}.`,
    `Status line: ${totals.statusReadings} readings, ${totals.malformedReadings} undecodable spool lines, ${totals.invalidWindows} flagged window values, ${totals.hookErrors} hook append failures.`,
    // Shown only when it happened: a data folder moved or copied makes its spool a new file (D-104).
    ...optionalLine(
      run.spoolLinesFromOtherPath === 0
        ? null
        : `Status line: ${run.spoolLinesFromOtherPath} readings were already stored from the spool at its earlier path (the data folder was moved or copied), so they weren't stored twice.`,
    ),
    `Reported for review: ${totals.malformedLines} malformed log lines${run.unreadable === 0 ? "" : `, ${run.unreadable} files or folders that couldn't be read this run (skipped)`}.`,
    // Said when it happens, with the way back, since nobody asked for it (D-115).
    ...outcome.repositoriesRenamed.map(
      (r) =>
        `Repositories: ${r.from} is gone and ${r.to} has the same first Git commit, so it now counts there. To undo: nilometer alias remove "${r.from}"`,
    ),
    ...describeMachinesStep(outcome.machines),
    ...describePricesStep(outcome.prices),
    ...optionalLine(describeTightened(outcome.permissionsTightened)),
    `Database: ${outcome.databasePath}`,
  ];
}

/**
 * Builds install options from flags and dependencies.
 * @param flags - Parsed command flags.
 * @param deps - Program dependencies.
 * @returns Options for `runInit` or `runUninstall`.
 */
export function toInstallOptions(flags: LocationFlags, deps: CliDeps): InstallOptions {
  return {
    home: deps.home,
    env: {
      CLAUDE_CONFIG_DIR: deps.env["CLAUDE_CONFIG_DIR"],
      NILOMETER_HOME: deps.env["NILOMETER_HOME"],
      XDG_DATA_HOME: deps.env["XDG_DATA_HOME"],
    },
    settingsOverride: flags.settings,
    dataDirOverride: flags.dataDir,
    packageRoot: deps.packageRoot,
    now: deps.now(),
  };
}

/**
 * Turns an `init` outcome into output lines and an exit code.
 * @param outcome - Result of `runInit`.
 * @returns Lines for stdout and the process exit code.
 */
export function describeInit(outcome: InitOutcome): { lines: string[]; exitCode: number } {
  const { settingsPath, dataDir, backupPath, wrappedCommand } = outcome;
  switch (outcome.action) {
    case "installed":
      return {
        exitCode: 0,
        lines: [
          `Installed the status line hook in ${settingsPath}.`,
          backupPath === null
            ? "There was no settings file before; it was created."
            : `Backup of the previous settings: ${backupPath}`,
          wrappedCommand === null
            ? "There was no status line command before; the hook shows the model name."
            : `Your status line command still runs, unchanged: ${wrappedCommand}`,
          `Status line readings are recorded in ${dataDir}.`,
          TERMINAL_ONLY_NOTE,
        ],
      };
    case "updated":
      return {
        exitCode: 0,
        lines: [
          `Updated the hook command in ${settingsPath}: the hook's location had changed.`,
          `Backup of the previous settings: ${backupPath ?? "none"}`,
        ],
      };
    case "already-installed":
      return {
        exitCode: 0,
        lines: outcome.hookRefreshed
          ? [
              `The hook is already installed in ${settingsPath}.`,
              // Pulling a new version leaves the settings command right but the installed copy old.
              `The hook script in ${dataDir} was updated to this version's.`,
            ]
          : [`The hook is already installed in ${settingsPath}. Nothing was changed.`],
      };
    case "refused-unsupported":
      return {
        exitCode: 1,
        lines: [
          `statusLine in ${settingsPath} is not a command entry, so it was left unchanged.`,
          "Only command status lines can be wrapped.",
        ],
      };
    case "refused-other-install":
      return {
        exitCode: 1,
        lines: [
          `The hook in ${settingsPath} was installed with a different data directory than ${dataDir}.`,
          "Nothing was changed. Run uninstall with the original --data-dir first.",
        ],
      };
  }
}

/** What `uninstall --delete-data` removed, with what was there first. */
export interface DataDeleted {
  /** Result of {@link deleteDataFiles}. */
  readonly deletion: DataDeletion;
  /** What the database held, read before it was removed; null when there was none. */
  readonly summary: StoredDataSummary | null;
}

/**
 * Says what `--delete-data` removed, and what it left alone.
 *
 * The counts are printed because the deletion can't be undone: the database holds copies of session
 * logs Claude Code removes after 30 days, so this output is the only remaining record of what was
 * there (R2.5).
 * @param dataDir - The data directory.
 * @param deleted - What was removed, and what the database held first.
 * @returns Lines for stdout.
 */
export function describeDeletion(dataDir: string, deleted: DataDeleted): string[] {
  const { deletion, summary } = deleted;
  if (deletion.removed.length === 0 && deletion.failed.length === 0) {
    return [`No recorded data was found in ${dataDir}.`];
  }
  const lines =
    deletion.removed.length === 0
      ? [`Nothing in ${dataDir} could be deleted.`]
      : [`Deleted the recorded data in ${dataDir}: ${deletion.removed.join(", ")}.`];
  if (summary !== null) {
    const span =
      summary.firstRequestUtc === null || summary.lastRequestUtc === null
        ? "no requests were stored"
        : `requests ran from ${summary.firstRequestUtc} to ${summary.lastRequestUtc} (UTC)`;
    lines.push(
      `It held ${plural(summary.requests, "request", "requests")} and ${plural(summary.readings, "status line reading", "status line readings")}; ${span}.`,
      "Session logs older than Claude Code's own 30-day cleanup were only in there. This can't be undone.",
    );
  }
  if (deletion.failed.length > 0) {
    // The defect this exists for: files were reported as deleted while still on disk (D-061).
    lines.push(
      `Still there, though Nilometer wrote them and tried to remove them: ${deletion.failed.join(", ")}.`,
      "Remove those by hand, and please report it: nothing above claims they are gone.",
    );
  }
  if (deletion.directoryRemoved) {
    lines.push("The directory is gone: nothing else was in it.");
  } else if (deletion.kept.length > 0) {
    lines.push(`Left alone, because Nilometer didn't write them: ${deletion.kept.join(", ")}.`);
  }
  return lines;
}

/**
 * Turns a `verify` result into output lines and an exit code.
 *
 * Every line here is safe to send to someone else: days, model names, field names and token counts,
 * and nothing that a path, a repository name, a session id, or a prompt could be in (D-064).
 * @param result - What the comparison found.
 * @returns Lines for stdout and the process exit code.
 */
export function describeVerify(result: VerifyResult): { lines: string[]; exitCode: number } {
  const lines = [
    // Both sides count days in UTC (ccusage runs with -z UTC), which isn't the local date in the
    // evening west of Greenwich; saying so keeps "today" from reading as a wrong date (D-085).
    `Compared ${plural(result.comparedDays, "UTC day", "UTC days")} against ccusage ${CCUSAGE_PIN}, token counts only.`,
  ];
  if (result.comparedDays === 0) {
    lines.push(
      "No day could be compared: ccusage and this database have no day in common.",
      "Run `nilometer ingest` first, and check that Claude Code has written logs.",
    );
    return { lines, exitCode: 1 };
  }
  if (result.differences.length === 0) {
    lines.push(
      `Every one matched, across ${plural(result.comparedKeys, "day and model", "day-and-model pairs")}.`,
    );
  } else {
    lines.push(
      `${plural(result.differences.length, "difference", "differences")} found:`,
      ...result.differences.map(
        (d) =>
          `  ${d.key.replace("|", "  ")}  ${d.field}: this tool ${formatNumber(d.ours, "count")}, ccusage ${formatNumber(d.theirs, "count")}`,
      ),
    );
  }
  lines.push(
    `${result.skippedToday} (the current UTC day) was not compared: both sides are still being written to, so a difference there would be the clock.`,
  );
  if (result.fromDeletedLogs > 0) {
    lines.push(
      `${plural(result.fromDeletedLogs, "request", "requests")} were left out: the logs they came from are gone from disk, so ccusage cannot see them. Keeping them is the point of the database.`,
    );
  }
  if (result.fromOtherMachines > 0) {
    lines.push(
      `${plural(result.fromOtherMachines, "request", "requests")} from other machines were left out: ccusage reads only this machine's logs. Run \`nilometer verify\` on each machine to check its own.`,
    );
  }
  if (result.daysOnlyOurs > 0) {
    lines.push(
      `${plural(result.daysOnlyOurs, "day", "days")} only this tool has, and could not be compared: its logs are gone from disk, and the database keeps them on purpose.`,
    );
  }
  if (result.daysOnlyTheirs > 0) {
    lines.push(
      `${plural(result.daysOnlyTheirs, "day", "days")} only ccusage reported. That is worth reporting: it means log lines this tool did not read.`,
    );
  }
  if (result.unpricedModels.length > 0) {
    lines.push(
      `Models with no price row here, which a token comparison doesn't depend on: ${result.unpricedModels.join(", ")}.`,
    );
  }
  // A day ccusage sees and this tool doesn't is a reading fault; the rest is reported, not failed.
  return {
    lines,
    exitCode: result.differences.length === 0 && result.daysOnlyTheirs === 0 ? 0 : 1,
  };
}

/**
 * Turns an `uninstall` outcome into output lines and an exit code.
 * @param outcome - Result of `runUninstall`.
 * @param deleted - What `--delete-data` removed, or null when the data was kept.
 * @returns Lines for stdout and the process exit code.
 */
export function describeUninstall(
  outcome: UninstallOutcome,
  deleted: DataDeleted | null = null,
): {
  lines: string[];
  exitCode: number;
} {
  const { settingsPath, dataDir, backupPath, recordMissing, restoredCommand } = outcome;
  // Without --delete-data nothing is removed, and the flag is named so it can be found.
  const kept =
    deleted === null
      ? `Recorded data in ${dataDir} was kept. Run uninstall --delete-data to remove it.`
      : describeDeletion(dataDir, deleted).join("\n");
  // What `--delete-data` did, for the branches that change nothing in the settings file. Saying
  // "nothing was changed" while the data directory has gone is the same fault as D-061, pointing
  // the other way, and it loses the counts that were the only record of what was in there (D-062).
  const alsoDeleted = deleted === null ? [] : [kept];
  // The command comes from the install record on disk, so show what's going back in (D-050).
  const restored =
    restoredCommand === null ? [] : [`Status line command restored: ${restoredCommand}`];
  // A removal that didn't happen is reported and fails, never reported as done (D-061).
  const notRemoved =
    outcome.notRemoved.length === 0
      ? []
      : [
          `Could not remove ${outcome.notRemoved.join(", ")}: still there after trying.`,
          "The hook may still be registered there, and would keep recording. Remove it by hand.",
        ];
  switch (outcome.action) {
    case "restored":
      return {
        exitCode: 0,
        lines: [
          recordMissing
            ? `Removed the hook from ${settingsPath}. No install record was found, so no earlier status line could be restored.`
            : `Removed the hook from ${settingsPath} and restored the earlier status line setting.`,
          ...restored,
          `Backup of the settings before this change: ${backupPath ?? "none"}`,
          kept,
        ],
      };
    case "removed-settings-file":
      return {
        exitCode: outcome.notRemoved.length === 0 ? 0 : 1,
        lines: [
          outcome.notRemoved.length === 0
            ? `Removed ${settingsPath}: init had created it and it held nothing else.`
            : `${settingsPath} was created by init and holds nothing else, but could not be removed.`,
          ...notRemoved,
          `Backup of the removed file: ${backupPath ?? "none"}`,
          kept,
        ],
      };
    case "not-installed":
      return {
        exitCode: 0,
        lines: [
          deleted === null
            ? `The hook is not installed in ${settingsPath}. Nothing was changed.`
            : `The hook is not installed in ${settingsPath}, so the settings file was not changed.`,
          ...alsoDeleted,
        ],
      };
    case "replaced-by-user":
      return {
        exitCode: 0,
        lines: [
          `statusLine in ${settingsPath} is no longer the hook; it was changed after install.`,
          "It was left unchanged.",
          ...alsoDeleted,
        ],
      };
  }
}

/**
 * Tells a known, safe-to-report error (bad input or environment) from a bug.
 * @param error - Anything thrown.
 * @returns True for a `SettingsError`, `InstallRecordError`, `DiscoveryError`, `PriceTableError`,
 *   `PlanPriceError`, `NoDatabaseError`, `UnknownMetricError`, `SchemaVersionError`, or `MachinesError`.
 */
export function isReportedError(error: unknown): error is Error {
  return (
    error instanceof SettingsError ||
    error instanceof InstallRecordError ||
    error instanceof DiscoveryError ||
    error instanceof PriceTableError ||
    error instanceof PlanPriceError ||
    error instanceof RepositoryAliasError ||
    error instanceof NoDatabaseError ||
    error instanceof UnknownMetricError ||
    error instanceof SchemaVersionError ||
    error instanceof MachinesError
  );
}

/**
 * Describes a backfill that failed after `init` had already installed the hook.
 * @param error - The reported error from the ingest.
 * @returns Lines for stderr. They never say "Nothing was changed": the settings file was.
 */
export function describeBackfillFailure(error: Error): string[] {
  return [
    `Session logs weren't imported: ${error.message}.`,
    "The hook is installed. Fix that, then run `nilometer ingest`.",
  ];
}

/**
 * Runs an operation and converts known, safe-to-report errors into an exit code.
 * @param deps - Program dependencies, for error output.
 * @param operation - Returns stdout lines, an exit code, and optionally stderr lines printed after them.
 * @returns The exit code: the operation's, or 1 for a reported error.
 * @throws {unknown} Any error {@link isReportedError} doesn't recognize: those are bugs, and hiding
 *   their stack would hide the bug.
 */
export function report(
  deps: CliDeps,
  operation: () => { lines: string[]; exitCode: number; errors?: string[] },
): number {
  try {
    const { lines, exitCode, errors = [] } = operation();
    lines.forEach((line) => {
      deps.print(line);
    });
    errors.forEach((line) => {
      deps.printError(line);
    });
    return exitCode;
  } catch (error) {
    if (isReportedError(error)) {
      deps.printError(`${error.message}. Nothing was changed.`);
      return 1;
    }
    throw error;
  }
}

/**
 * Opens the page `report --save --html --open` saved (D-082).
 * @param deps - Program dependencies; `openPage` defaults to the platform's opener.
 * @param htmlPath - The saved page; always set when `--open` passed the flag check.
 * @returns Nothing when it opened; otherwise one line saying why and where the page is.
 */
function openSaved(deps: CliDeps, htmlPath: string | undefined): string[] {
  if (htmlPath === undefined) {
    return [];
  }
  const opened = (deps.openPage ?? openPage)(htmlPath);
  return opened.opened
    ? []
    : [
        `Couldn't open the page (${opened.reason}). It's saved at ${displayPath(htmlPath, deps.home)}`,
      ];
}

/**
 * Reads the report, and the page when asked, from one snapshot of the database: one read
 * transaction, so an ingest finishing between the two reads can't make them disagree (D-070: "the
 * same views, so the two can't disagree"). Shared by `report` and `view` (D-097).
 * @param deps - Program dependencies.
 * @param flags - The command's flags.
 * @param flags.dataDir - `--data-dir`, if given.
 * @param reportedAt - The report's time: a window is open only until its reset, as of now (D-083).
 * @param withPage - Whether to render the page too.
 * @param serving - How `view` serves the page; omitted for a saved page.
 * @returns The text report's input, and the page when asked.
 */
function readSnapshot(
  deps: CliDeps,
  flags: { readonly dataDir?: string | undefined },
  reportedAt: Date,
  withPage: boolean,
  serving?: PageServing,
): { input: ReportInput; html: string | undefined } {
  const reportOptions = {
    ...toPlanDatabaseOptions(flags, deps),
    timeZone: deps.timeZone,
    reportedAt,
    // Where init would look, so the warning checks the same file it would fix (D-081).
    settingsPath: locateSettings({
      home: deps.home,
      claudeConfigDir: deps.env["CLAUDE_CONFIG_DIR"],
    }),
  };
  return withReportDatabase(
    reportOptions,
    (db, databasePath) =>
      transaction(db, () => {
        const read = readReport(db, databasePath, reportOptions);
        return {
          input: read,
          html: withPage
            ? renderHtmlReport(
                // Reuses what readReport just read from this snapshot, so the costliest views are
                // computed once (D-070). The home directory shortens repository paths to ~/..., as
                // in the text report.
                loadHtmlData(
                  db,
                  {
                    timeZone: deps.timeZone,
                    generatedAt: reportedAt,
                    home: deps.home,
                    missingHookPath: read.missingHookPath,
                  },
                  read,
                ),
                serving,
              )
            : undefined,
        };
      }),
    /**
     * Says on stderr that data paths were made owner-only (D-043).
     * @param tightened - Paths that were tightened.
     */
    (tightened) => {
      noteTightened(deps, tightened);
    },
  );
}

/**
 * Builds the command-line program.
 * @param deps - Program dependencies.
 * @param setExitCode - Receives the exit code chosen by the command that ran.
 * @returns A commander program that never calls `process.exit` itself.
 */
export function buildProgram(deps: CliDeps, setExitCode: (code: number) => void): Command {
  const program = new Command("nilometer")
    .description("Reports the observed cost of a Claude subscription.")
    // Lower-case -v, as npm users expect; commander's default is -V.
    .version(packageVersion(deps.packageRoot), "-v, --version", "print the installed version")
    // Tests and embedding need errors as exceptions, not an exiting process.
    .exitOverride()
    .configureOutput({
      writeOut: (text) => {
        deps.print(text.replace(/\n$/, ""));
      },
      writeErr: (text) => {
        deps.printError(text.replace(/\n$/, ""));
      },
    });

  program
    .command("init")
    .description(
      "Register the status line hook in Claude Code's settings, keeping any existing status line, then backfill from session logs.",
    )
    .option("--settings <path>", "settings file to change (default: ~/.claude/settings.json)")
    .option("--data-dir <path>", "where readings are recorded (default: ~/.local/share/nilometer)")
    .action((flags: LocationFlags) => {
      setExitCode(
        report(deps, () => {
          const described = describeInit(runInit(toInstallOptions(flags, deps)));
          if (described.exitCode !== 0) {
            return described;
          }
          // Backfill right away: session logs are deleted after 30 days, so waiting loses history.
          try {
            const backfill = runIngestCommand(toIngestOptions({ dataDir: flags.dataDir }, deps));
            return {
              exitCode: 0,
              lines: [
                ...described.lines,
                "Backfill from session logs:",
                ...describeIngest(backfill),
              ],
            };
          } catch (error) {
            // The hook is already installed, so report()'s "Nothing was changed" would be false.
            // Show what init did, then why the backfill didn't run; exit 1 because it didn't finish.
            if (!isReportedError(error)) {
              throw error;
            }
            return { exitCode: 1, lines: described.lines, errors: describeBackfillFailure(error) };
          }
        }),
      );
    });

  program
    .command("ingest")
    .description("Read new session log lines and status line readings into the database.")
    .option("--data-dir <path>", "data directory holding the database and spool")
    .option("--full", "reread every file from the start instead of resuming")
    .option("--json", "print the outcome as JSON on stdout")
    .action((flags: IngestFlags) => {
      setExitCode(
        report(deps, () => {
          const outcome = runIngestCommand(toIngestOptions(flags, deps));
          return {
            exitCode: 0,
            lines:
              flags.json === true ? [JSON.stringify(outcome, null, 2)] : describeIngest(outcome),
          };
        }),
      );
    });

  program
    .command("report")
    .description(
      "Print what was observed, then projections in a separate section, from the database. Run ingest first for the latest data.",
    )
    .option("--data-dir <path>", "data directory holding the database")
    .option("--json", "print unrounded rows and the report's labels as JSON")
    .option(
      "--save",
      "also save a dated copy (text and JSON) in the data directory's reports folder",
    )
    .option("--html", "with --save, also write the report as a self-contained HTML page")
    .option("--open", "with --save --html, open the saved page in your browser")
    .action((flags: ReportFlags) => {
      setExitCode(
        report(deps, () => {
          // Refused before the database is opened, so the bad combination changes nothing: not even
          // the owner-only tightening a read would do (D-043). Same exit code and stderr as any
          // other rejected input.
          if (flags.open === true && (flags.html !== true || flags.save !== true)) {
            return { exitCode: 1, lines: [], errors: [OPEN_NEEDS_HTML] };
          }
          if (flags.html === true && flags.save !== true) {
            return { exitCode: 1, lines: [], errors: [HTML_NEEDS_SAVE] };
          }
          // One instant is the report's time (D-083: a window is open only until its reset, as
          // of now), names the saved files, and dates the page, so none of them can disagree.
          const reportedAt = deps.now();
          const at = flags.save === true ? reportedAt : undefined;
          const { input, html } = readSnapshot(
            deps,
            flags,
            reportedAt,
            at !== undefined && flags.html === true,
          );
          const printed =
            flags.json === true ? JSON.stringify(reportJson(input), null, 2) : renderReport(input);
          if (at === undefined) {
            return { exitCode: 0, lines: [printed] };
          }
          const saved = saveReport(dirname(input.databasePath), input, at, html);
          const textShown = displayPath(saved.textPath, deps.home);
          const jsonShown = displayPath(saved.jsonPath, deps.home);
          const note =
            saved.htmlPath === undefined
              ? `Saved: ${textShown} and ${jsonShown}`
              : `Saved: ${textShown}, ${jsonShown}, and ${displayPath(saved.htmlPath, deps.home)}`;
          // The page is saved either way; a machine with no browser (SSH, a script) isn't an error.
          // Printed last, on stderr, so it follows the Saved line and --json stdout stays pure (D-082).
          const notOpened = flags.open === true ? openSaved(deps, saved.htmlPath) : [];
          if (flags.json === true) {
            // stdout must stay pure JSON for tools reading it.
            deps.printError(note);
            return { exitCode: 0, lines: [printed], errors: notOpened };
          }
          return { exitCode: 0, lines: [printed, "", note], errors: notOpened };
        }),
      );
    });

  program
    .command("view")
    .description(
      "Show the report page in your browser from your own computer (127.0.0.1), with a Refresh button that reads new log lines and rebuilds it. Runs until you press Ctrl+C.",
    )
    .option("--data-dir <path>", "data directory holding the database and spool")
    .option("--port <number>", "port on 127.0.0.1 (default: any free port)")
    .option("--no-open", "print the address without opening a browser")
    .action((flags: ViewFlags) => {
      setExitCode(
        report(deps, () => {
          const port = parsePort(flags.port);
          if (port === undefined) {
            return { exitCode: 1, lines: [], errors: [BAD_PORT] };
          }
          const token = (deps.viewToken ?? (() => randomBytes(24).toString("base64url")))();
          const serving = { refreshPath: `/${token}/refresh` };
          /**
           * Ingests, then renders the page from what's stored now.
           * @returns The page, and how many new lines the ingest stored.
           */
          const build = (): { page: string; stored: number } => {
            const outcome = runIngestCommand(toIngestOptions(flags, deps));
            const { html } = readSnapshot(deps, flags, deps.now(), true, serving);
            return { page: html ?? "", stored: outcome.run.linesStored };
          };
          let current = build();
          (deps.serveView ?? listenView)({
            token,
            port,
            page: () => current.page,
            refresh: () => {
              current = build();
              return {
                ok: true,
                message: `${plural(current.stored, "new line", "new lines")} read`,
              };
            },
            onListening: (url) => {
              deps.print(`Showing the report at ${url}`);
              deps.print(
                "Refresh on the page reads new log lines and rebuilds it. Press Ctrl+C here to stop.",
              );
              if (flags.open !== false) {
                const opened = (deps.openPage ?? openPage)(url);
                if (!opened.opened) {
                  deps.printError(
                    `Couldn't open a browser (${opened.reason}). Open the address above.`,
                  );
                }
              }
            },
            onError: (message) => {
              deps.printError(`nilometer view stopped: ${message}`);
              process.exitCode = 1;
            },
          });
          return { exitCode: 0, lines: [] };
        }),
      );
    });

  program
    .command("explain <metric>")
    .description(
      `List the events behind a number in the report, with where each was read from, and re-add them. Metrics: ${METRIC_NAMES.join(", ")}.`,
    )
    .option("--data-dir <path>", "data directory holding the database")
    .option("--all", `list every event, not only the first ${EXPLAIN_EVENT_LIMIT} per number`)
    .action((metric: string, flags: ExplainFlags) => {
      setExitCode(
        report(deps, () => {
          const options = toPlanDatabaseOptions(flags, deps);
          // An unknown name fails before the database is opened.
          if (!(METRIC_NAMES as readonly string[]).includes(metric)) {
            throw new UnknownMetricError(metric);
          }
          const explanation = withReportDatabase(
            options,
            (db) => explain(db, metric),
            (tightened) => {
              noteTightened(deps, tightened);
            },
          );
          return {
            exitCode: 0,
            lines: renderExplanation(
              explanation,
              deps.timeZone,
              deps.home,
              flags.all === true ? Number.POSITIVE_INFINITY : EXPLAIN_EVENT_LIMIT,
            ),
          };
        }),
      );
    });

  const planPrice = program
    .command("plan-price")
    .description("Enter or list the plan's USD list price, shown beside API list price.");

  planPrice
    .command("set <month> <usd>")
    .description(
      "Record the plan's USD list price per month from <month> (YYYY-MM) on. Re-entering a month replaces it.",
    )
    .requiredOption("--name <plan>", "the plan's name")
    .option("--data-dir <path>", "data directory holding the database")
    .action((month: string, usd: string, flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          // Validate before opening the database, so a typo creates nothing.
          const entry = validatePlanPrice(month, usd, flags.name ?? "");
          const { databasePath, result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            (db) => setPlanPrice(db, entry, deps.now),
          );
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: describePlanPriceSet(entry, result, databasePath) };
        }),
      );
    });

  planPrice
    .command("list")
    .description("List the entered plan prices.")
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            listPlanPrices,
          );
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: describePlanPriceList(result) };
        }),
      );
    });

  // D-107: prices for new models without a new release.
  const prices = program
    .command("prices")
    .description("Show, update, or automatically update the API list prices the report uses.");

  /**
   * Finds the package's price table and the data directory a downloaded one is kept in.
   * @param flags - Parsed flags.
   * @returns Both locations.
   */
  const priceLocations = (flags: PlanPriceFlags) => {
    const { home, env, dataDirOverride } = toPlanDatabaseOptions(flags, deps);
    return {
      packageRoot: deps.packageRoot,
      dataDir: resolveDataDir({ home, env, override: dataDirOverride }),
    };
  };

  prices
    .command("status")
    .description("Show which prices are in use, and which stored requests have none.")
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            (db) => {
              return { setting: readUpdateSetting(db), unpriced: unpricedModels(db) };
            },
          );
          noteTightened(deps, tightened);
          return {
            exitCode: 0,
            lines: describePriceStatus(
              currentPrices(priceLocations(flags)),
              result.setting,
              result.unpriced,
              deps.timeZone,
            ),
          };
        }),
      );
    });

  prices
    .command("update")
    .description(
      "Download the latest reviewed price table from Nilometer's GitHub repository, so new models are priced without a new version. Uses the network, and sends nothing about you or your usage.",
    )
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(toPlanDatabaseOptions(flags, deps), (db) =>
            updatePrices(db, {
              ...priceLocations(flags),
              now: deps.now,
              download: deps.downloadPrices,
            }),
          );
          noteTightened(deps, tightened);
          const lines = describePriceUpdate(result);
          // The user asked for a download, so one that didn't happen is this command failing.
          return result.kind === "failed"
            ? { exitCode: 1, lines: [], errors: lines }
            : { exitCode: 0, lines };
        }),
      );
    });

  prices
    .command("auto")
    .description(
      "Let each ingest download the latest price table, at most once a day. Off unless you turn it on.",
    )
    .addArgument(new Argument("<setting>", "on or off").choices(["on", "off"]))
    .option("--data-dir <path>", "data directory holding the database")
    .action((setting: string, flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const automatic = setting === "on";
          const { tightened } = withPlanDatabase(toPlanDatabaseOptions(flags, deps), (db) => {
            setAutomatic(db, automatic);
          });
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: describeAutomatic(automatic) };
        }),
      );
    });

  // D-092: a renamed or moved project's old path counts under its new one.
  const alias = program
    .command("alias")
    .description("Count a renamed or moved project's old path under its new one.");

  alias
    .command("set <old-path> <new-path>")
    .description(
      "Count every request under <old-path> and its subfolders as <new-path>. Re-entering an old path replaces its target.",
    )
    .option("--data-dir <path>", "data directory holding the database")
    .action((from: string, to: string, flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          // Validate before opening the database, so a typo creates nothing.
          const entry = validateAlias(from, to, deps.home);
          const { databasePath, result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            (db) => setAlias(db, entry, deps.now),
          );
          noteTightened(deps, tightened);
          return {
            exitCode: 0,
            lines: describeAliasSet(entry, result, databasePath, deps.home),
          };
        }),
      );
    });

  alias
    .command("list")
    .description("List the aliases: those entered, and renames found by a shared first commit.")
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            listAliases,
          );
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: describeAliasList(result, deps.home) };
        }),
      );
    });

  alias
    .command("remove <old-path>")
    .description("Stop counting <old-path> under another path, for good.")
    .option("--data-dir <path>", "data directory holding the database")
    .action((from: string, flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const path = normalizeRepositoryPath(from, deps.home);
          const { result, tightened } = withPlanDatabase(toPlanDatabaseOptions(flags, deps), (db) =>
            removeAlias(db, path, deps.now),
          );
          noteTightened(deps, tightened);
          return {
            exitCode: 0,
            lines: [
              `${displayPath(result.from, deps.home)} no longer counts under ${displayPath(result.to, deps.home)}.`,
            ],
          };
        }),
      );
    });

  // D-101 to D-103: combining machines through a folder the user already syncs.
  const machines = program
    .command("machines")
    .description(
      "Combine this machine's records with your other machines' through a folder you already sync (iCloud Drive, Dropbox, OneDrive).",
    );

  machines
    .command("folder <path>")
    .description(
      "Write this machine's records to <path> and read every other machine's there, on each ingest. Run it on each machine.",
    )
    .option(
      "--name <name>",
      'what to call this machine on the page, e.g. "Desktop" (not its hostname)',
    )
    .option("--data-dir <path>", "data directory holding the database")
    .action((path: string, flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(toPlanDatabaseOptions(flags, deps), (db) =>
            setFolder(db, path, flags.name),
          );
          noteTightened(deps, tightened);
          // Straight away, so the folder holds this machine's records and the others are read now.
          const outcome = runIngestCommand(toIngestOptions({ dataDir: flags.dataDir }, deps));
          return {
            exitCode: 0,
            lines: [...describeFolderSet(result), ...describeMachinesStep(outcome.machines)],
          };
        }),
      );
    });

  machines
    .command("list")
    .description("List this machine and the other machines found in the folder.")
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(
            toPlanDatabaseOptions(flags, deps),
            describeMachineList,
          );
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: result };
        }),
      );
    });

  machines
    .command("leave")
    .description("Stop writing to and reading from the folder.")
    .option("--remove-export", "also delete this machine's records from the folder")
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: PlanPriceFlags & { readonly removeExport?: boolean }) => {
      setExitCode(
        report(deps, () => {
          const { result, tightened } = withPlanDatabase(toPlanDatabaseOptions(flags, deps), (db) =>
            leaveFolder(db, flags.removeExport === true),
          );
          noteTightened(deps, tightened);
          return { exitCode: 0, lines: describeLeave(result) };
        }),
      );
    });

  program
    .command("verify")
    .description(
      "Compare this tool's token totals against ccusage, on your own logs. Prints whether every day matched and any that differ, never a path, repository name, or prompt. Downloads ccusage through npx, so it needs the network.",
    )
    .option("--data-dir <path>", "data directory holding the database")
    .action((flags: LocationFlags) => {
      setExitCode(
        report(deps, () =>
          withReportDatabase(toPlanDatabaseOptions(flags, deps), (db) =>
            describeVerify(runVerify({ db, runCcusage: deps.runCcusage ?? runCcusage })),
          ),
        ),
      );
    });

  program
    .command("uninstall")
    .description(
      "Remove the hook and restore the status line setting it replaced. Recorded data is kept unless --delete-data is given.",
    )
    .option("--settings <path>", "settings file to change, if no install record names it")
    .option("--data-dir <path>", "data directory holding the install record")
    .option(
      "--delete-data",
      "also delete the recorded data: the database, the status line spool, and saved reports. This can't be undone",
    )
    .action((flags: UninstallFlags) => {
      setExitCode(
        report(deps, () => {
          const outcome = runUninstall(toInstallOptions(flags, deps));
          if (flags.deleteData !== true) {
            return describeUninstall(outcome);
          }
          // Read what is there before removing it: afterwards there is nothing left to ask.
          const summary = summarizeStoredData(toPlanDatabaseOptions(flags, deps));
          const deletion = deleteDataFiles(outcome.dataDir);
          const described = describeUninstall(outcome, { summary, deletion });
          // A file Nilometer wrote and could not remove is a failure, whatever else went right.
          return deletion.failed.length === 0 ? described : { ...described, exitCode: 1 };
        }),
      );
    });

  return program;
}

/**
 * Parses arguments and runs the chosen command.
 * @param argv - User arguments, without the node binary and script path.
 * @param deps - Program dependencies.
 * @returns The process exit code.
 * @throws {unknown} Errors from commands that aren't reportable (see {@link report}).
 */
export function runCli(argv: readonly string[], deps: CliDeps): number {
  let exitCode = 0;
  const program = buildProgram(deps, (code) => {
    exitCode = code;
  });
  // With no command, show help rather than doing nothing silently.
  if (argv.length === 0) {
    program.outputHelp();
    return 0;
  }
  try {
    program.parse([...argv], { from: "user" });
  } catch (error) {
    // commander signals --help and --version as errors with exit code 0 under exitOverride.
    if (error instanceof CommanderError) {
      return error.exitCode;
    }
    throw error;
  }
  return exitCode;
}
