/**
 * @file The Overview's numbers for each of its date ranges (D-111): which weekly windows a range
 * holds, where the earlier weeks stood at each point of the week, and the lockouts and tokens in it.
 *
 * Implements README section Measurement Principles for the page's first tab: everything here is
 * observed (principle 2), each number comes with the raw line IDs behind it (principle 4), and each
 * range states what its data covers, not what was asked for (principle 5). Selection, counting and
 * quartiles stay in SQL. The windows, lockouts and all-time bars are the rows `html-data.ts` has
 * already read, passed back in as JSON: the views behind them are the costliest on real data (D-096),
 * and one reading of each means the Overview can't disagree with the other tabs.
 */
import type { Db } from "../core/db/database.js";
import type {
  EventRef,
  FiveHours,
  GaugeWindow,
  InterruptionTotals,
  LockoutBar,
  MachineBar,
  ModelBar,
  OverviewRange,
  OverviewRangeKey,
  RepoBar,
  UsualNow,
  UsualPoint,
} from "./html-contract.js";

/** What the Overview takes from the rows the page has already loaded. */
export interface OverviewSource {
  /** Every gauge window, both kinds. */
  readonly gauge: readonly GaugeWindow[];
  /** Every lockout interval. */
  readonly lockouts: readonly LockoutBar[];
  /** The text report's totals, shown as they are for the whole range. */
  readonly interruptions: InterruptionTotals;
  /** All-time tokens by model. */
  readonly models: readonly ModelBar[];
  /** All-time tokens by repository. */
  readonly repos: readonly RepoBar[];
  /** Whether machines are combined; without, no range lists any. */
  readonly combining: boolean;
  /** All-time usage by machine. */
  readonly machines: readonly MachineBar[];
}

/** Each range's key and its length in weeks; null for everything recorded. */
const RANGES: readonly (readonly [OverviewRangeKey, number | null])[] = [
  ["4", 4],
  ["8", 8],
  ["all", null],
];

/** Hours between two points of the usual-week band: fine enough to follow a day, 57 points a week. */
const STEP_HOURS = 3;

/**
 * Two CTEs, for the head of a `WITH RECURSIVE`. `ranges`: each range's start in Unix seconds, null
 * for all. A range ends with the current week, so "4 weeks" is this week and the three before it
 * rather than parts of five. With no open window, the last window's reset is carried forward by whole
 * weeks, and with no weekly reading at all a range simply ends at the page's time. `weeks`: the
 * weekly windows whose middle is inside each range, so a reset that moves by hours can't drop one.
 */
const RANGE_CTES = `listed AS (
         SELECT value ->> 'reset' AS reset_at_utc, unixepoch(value ->> 'reset', 'subsec') AS reset_s,
           value ->> 'open' AS open, value ->> 'last' AS last, value ->> 'lastAt' AS last_at_utc,
           value ->> 'reached' AS reached
         FROM json_each(:windows)
       ),
       windows AS MATERIALIZED (
         SELECT f.*,
           -- A window can be replaced before its reset: from the next one's first reading on, the
           -- account's usage is counted there, and this one says nothing more.
           MIN(f.reset_s, COALESCE(LEAD(f.first_s) OVER (ORDER BY f.reset_s), f.reset_s)) AS until_s
         FROM (
           SELECT l.*, (SELECT MIN(r.observed_at_s) FROM window_readings r
             WHERE r.window = 'seven_day' AND r.reset_at_utc = l.reset_at_utc AND r.after_reset = 0)
             AS first_s
           FROM listed l
         ) f
       ),
       latest AS (SELECT MAX(reset_s) AS reset_s FROM windows),
       ranges AS MATERIALIZED (
         SELECT value ->> 0 AS key,
           CASE WHEN l.reset_s IS NULL THEN :at
             ELSE l.reset_s + 604800 * MAX(0, CAST(CEIL((:at - l.reset_s) / 604800.0) AS INTEGER))
           END - (value ->> 1) * 604800 AS from_s
         FROM json_each(:ranges), latest l
       ),
       weeks AS MATERIALIZED (
         SELECT r.key, w.*
         FROM ranges r JOIN windows w ON r.from_s IS NULL OR w.reset_s - 302400 >= r.from_s
       )`;

/** One weekly window in one range. */
interface WeekSqlRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** The window's reset, as the gauge has it. */
  readonly reset_at_utc: string;
  /** Seven days earlier. */
  readonly start_utc: string;
  /** 1 when a reading reached 100% or a weekly limit hit was recorded. */
  readonly reached: number;
  /** Lockouts whose first hit is in the window. */
  readonly lockouts: number;
  /** Of those, the ones with a weekly limit hit. */
  readonly weekly_lockouts: number;
  /** Of those, the ones that hit only the 5-hour limit. */
  readonly five_hour_lockouts: number;
  /** Their hits, as a JSON array. */
  readonly lockout_ids: string;
  /** The first reading at 100% or weekly limit hit; null when none is dated. */
  readonly reached_at_utc: string | null;
  /** Seconds from it to the reset. */
  readonly reached_before_reset: number | null;
  /** Its raw line. */
  readonly reached_id: number | null;
  /** The window's first counted reading. */
  readonly first_at_utc: string | null;
  /** 1 when the week is in the range's average. */
  readonly averaged: number;
  /** The mean of the averaged weeks' last readings, the same on each of a range's rows. */
  readonly average: number | null;
}

/** One point of a range's usual week. */
interface UsualSqlRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** Seconds since the window began. */
  readonly at_s: number;
  /** Weeks with a reading by then. */
  readonly weeks: number;
  /** First quartile. */
  readonly low: number;
  /** Median. */
  readonly middle: number;
  /** Third quartile. */
  readonly high: number;
  /** The readings behind them, as a JSON array. */
  readonly ids: string;
}

/** One range's lockouts and log coverage. */
interface RangeSqlRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** Its start, ISO-8601 UTC; null for all. */
  readonly from_utc: string | null;
  /** Lockouts whose first hit is in it. */
  readonly lockouts: number;
  /** Their elapsed time in seconds. */
  readonly seconds: number;
  /** Their hits, as a JSON array. */
  readonly ids: string;
  /** Their places in the page's list, as a JSON array. */
  readonly places: string;
  /** The longest one's place; null for none. */
  readonly longest: number | null;
  /** Start of what the logs cover of the range; null when they cover none of it. */
  readonly covers_from: string | null;
  /** End of the same. */
  readonly covers_to: string | null;
}

/** One range's requests, or one machine's of them. */
interface UsageSqlRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** The machine's label; null in the totals. */
  readonly label: string | null;
  /** Whether it's this machine, 0 or 1. */
  readonly is_this_machine: number;
  /** Deduplicated requests. */
  readonly requests: number;
  /** Their output tokens. */
  readonly output_tokens: number;
  /** The requests, as a JSON array; empty in the totals, whose requests the other lists hold. */
  readonly ids: string;
}

/** One range's lockouts under one limit. */
interface LimitSqlRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** The limit. */
  readonly limit_window: LockoutBar["limit"];
  /** Its lockouts. */
  readonly lockouts: number;
  /** Their elapsed time in seconds. */
  readonly seconds: number;
  /** Their hits, as a JSON array. */
  readonly ids: string;
}

/** One model's or repository's tokens in a range. */
interface TokenSqlRow {
  /** The model; null in the repository query. */
  readonly model: string | null;
  /** The repository; null in the model query, or with no working directory logged. */
  readonly repository: string | null;
  /** The repository's kind; null in the model query. */
  readonly repo_kind: string | null;
  /** Deduplicated requests. */
  readonly requests: number;
  /** Output tokens. */
  readonly output_tokens: number;
  /** The requests, as a JSON array. */
  readonly ids: string;
}

/**
 * Reads a JSON array of raw line IDs, each once and ascending.
 * @param json - The array's text, possibly with repeats when hits were gathered from several lists.
 * @returns The IDs.
 */
function ids(json: string): EventRef {
  return [...new Set(JSON.parse(json) as number[])].sort((a, b) => a - b);
}

/**
 * Writes gauge windows as the JSON the queries here read.
 * @param windows - Windows of one kind.
 * @returns A JSON array.
 */
function windowsJson(windows: readonly GaugeWindow[]): string {
  return JSON.stringify(
    windows.map((w) => ({
      reset: w.resetAtUtc,
      open: w.open ? 1 : 0,
      last: w.last,
      lastAt: w.lastAtUtc,
      // Either record of it: a reading at the limit, or a hit logged with no reading that high.
      reached: (w.peak !== null && w.peak >= 100) || w.limitHits > 0 ? 1 : 0,
    })),
  );
}

/** One 5-hour window in one range, or in none. */
interface FiveHourSqlRow {
  /** The window's reset, as the gauge has it. */
  readonly reset_at_utc: string;
  /** Five hours earlier. */
  readonly start_utc: string;
  /** 1 when it reached the limit. */
  readonly reached: number;
  /** Its week's reset; null when no weekly window holds its first reading. */
  readonly week_reset_utc: string | null;
}

/** One range's count of 5-hour windows. */
interface FiveHourCountRow {
  /** The range. */
  readonly key: OverviewRangeKey;
  /** Windows in it. */
  readonly windows: number;
  /** Of those, at the limit. */
  readonly reached: number;
  /** Their resets, as a JSON array. */
  readonly resets: string;
}

/**
 * Places each 5-hour window in the weekly window its first reading falls in, and counts them for
 * each date range. By its first reading rather than its start: a window can begin minutes before the
 * week does, and its use then counts in the new week.
 * @param db - Open, migrated database.
 * @param at - The page's time in Unix seconds (D-083).
 * @param gauge - Every gauge window, as the page has read them.
 * @returns The windows and the counts.
 * @see D-114
 */
export function loadFiveHours(db: Db, at: number, gauge: readonly GaugeWindow[]): FiveHours {
  const five = gauge.filter((w) => w.window === "five_hour");
  const bindings = {
    at,
    windows: windowsJson(gauge.filter((w) => w.window === "seven_day")),
    ranges: JSON.stringify(RANGES),
    five: windowsJson(five),
  };
  const placed = `firsts AS MATERIALIZED (
         SELECT reset_at_utc, MIN(observed_at_s) AS first_s FROM window_readings
         WHERE window = 'five_hour' AND after_reset = 0
         GROUP BY reset_at_utc
       ),
       placed AS MATERIALIZED (
         SELECT f.value ->> 'reset' AS reset_at_utc, f.value ->> 'reached' AS reached,
           -- A reading that starts a new week belongs to it, so a week ends just before the next.
           (SELECT w.reset_at_utc FROM windows w
             WHERE i.first_s >= w.reset_s - 604800 AND i.first_s < w.until_s
             ORDER BY w.reset_s LIMIT 1) AS week_reset_utc
         FROM json_each(:five) f JOIN firsts i ON i.reset_at_utc = f.value ->> 'reset'
       )`;
  // The ranges aren't needed to place a window, but SQLite refuses a binding no part names.
  const rows = db
    .prepare(
      `WITH ${RANGE_CTES}, ${placed}
       SELECT reset_at_utc, reached, week_reset_utc,
         strftime('%Y-%m-%dT%H:%M:%fZ', unixepoch(reset_at_utc, 'subsec') - 18000, 'unixepoch')
           AS start_utc
       FROM placed ORDER BY reset_at_utc`,
    )
    .all(bindings) as unknown as FiveHourSqlRow[];
  const counts = db
    .prepare(
      `WITH ${RANGE_CTES}, ${placed}
       SELECT r.key, COUNT(p.reset_at_utc) AS windows, COALESCE(SUM(p.reached), 0) AS reached,
         json_group_array(p.reset_at_utc) FILTER (WHERE p.reset_at_utc IS NOT NULL) AS resets
       FROM ranges r LEFT JOIN placed p ON r.from_s IS NULL
         OR EXISTS (SELECT 1 FROM weeks w WHERE w.key = r.key AND w.reset_at_utc = p.week_reset_utc)
       GROUP BY r.key ORDER BY r.key`,
    )
    .all(bindings) as unknown as FiveHourCountRow[];
  const byReset = new Map(five.map((w) => [w.resetAtUtc, w]));
  return {
    windows: rows.map((row) => ({
      resetAtUtc: row.reset_at_utc,
      startUtc: row.start_utc,
      weekResetAtUtc: row.week_reset_utc,
      reachedLimit: row.reached === 1,
    })),
    ranges: counts.map((row) => ({
      key: row.key,
      windows: row.windows,
      reached: row.reached,
      events: [
        ...new Set(
          (JSON.parse(row.resets) as string[]).flatMap((reset) => {
            // The resets went into the query from this same list.
            const w = byReset.get(reset) as GaugeWindow;
            return [...w.peakEvents, ...w.hitEvents];
          }),
        ),
      ].sort((a, b) => a - b),
    })),
  };
}

/**
 * Loads one range's tokens grouped by model or by repository.
 * @param db - Open, migrated database.
 * @param from - The range's start, ISO-8601 UTC.
 * @param columns - The grouping columns of `obs_usage_events`; from this file, never from data.
 * @returns The groups by output tokens, largest first, ties by name, as the all-time views order them.
 */
function loadTokens(
  db: Db,
  from: string,
  columns: "model" | "repository, repo_kind",
): TokenSqlRow[] {
  const selected =
    columns === "model"
      ? "model, NULL AS repository, NULL AS repo_kind"
      : `NULL AS model, ${columns}`;
  return db
    .prepare(
      // The set obs_usage_by_model and obs_usage_by_repo count, from the range's start on. A request
      // with no time can't be placed in a range, so it's only in the all-time bars.
      `SELECT ${selected}, COUNT(*) AS requests, SUM(output_tokens) AS output_tokens,
         json_group_array(raw_line_id) AS ids
       FROM obs_usage_events
       WHERE timestamp_utc >= :from
       GROUP BY ${columns}
       ORDER BY SUM(output_tokens) DESC, ${columns}`,
    )
    .all({ from }) as unknown as TokenSqlRow[];
}

/**
 * Loads every range's requests and output tokens, counted once from the deduplicated requests rather
 * than added up from the lists, so the lists have something to agree with (D-120).
 * @param db - Open, migrated database.
 * @param starts - Each range's key and start, as JSON; a null start for everything.
 * @returns One row per range.
 */
function loadUsage(db: Db, starts: string): UsageSqlRow[] {
  return db
    .prepare(
      `SELECT s.value ->> 'key' AS key, NULL AS label, 0 AS is_this_machine,
         COUNT(d.raw_line_id) AS requests, COALESCE(SUM(d.output_tokens), 0) AS output_tokens,
         '[]' AS ids
       FROM json_each(:starts) s
         LEFT JOIN requests_dedup d
           ON s.value ->> 'from' IS NULL OR d.timestamp_utc >= s.value ->> 'from'
       GROUP BY s.key`,
    )
    .all({ starts }) as unknown as UsageSqlRow[];
}

/**
 * Loads each machine's requests in the ranges that have a start; everything recorded is
 * `obs_usage_by_machine`, read already.
 * @param db - Open, migrated database.
 * @param starts - Each range's key and start, as JSON.
 * @returns One row per range and machine, in that view's order.
 */
function loadMachineUsage(db: Db, starts: string): UsageSqlRow[] {
  return db
    .prepare(
      // Read once for both ranges: the view works out the latest weekly window each time it's read.
      `WITH requests AS MATERIALIZED (
         SELECT machine_id, machine_label, is_this_machine, timestamp_utc, output_tokens, raw_line_id
         FROM machine_requests
         WHERE timestamp_utc >= (SELECT MIN(value ->> 'from') FROM json_each(:starts))
       )
       SELECT s.value ->> 'key' AS key, m.machine_label AS label, m.is_this_machine,
         COUNT(*) AS requests, SUM(m.output_tokens) AS output_tokens,
         json_group_array(m.raw_line_id) AS ids
       FROM json_each(:starts) s JOIN requests m ON m.timestamp_utc >= s.value ->> 'from'
       GROUP BY s.key, m.machine_id, m.machine_label, m.is_this_machine
       ORDER BY m.is_this_machine DESC, COUNT(*) DESC, m.machine_label`,
    )
    .all({ starts }) as unknown as UsageSqlRow[];
}

/**
 * Loads where the earlier weeks stood through the week, for every range at once.
 *
 * At each step, each earlier week counts with the level it had reached by then: its last reading so
 * far, which is a lower bound like every reading. A week with no reading yet by a step isn't counted
 * there, because nothing says what its usage was, unless its first reading is 0% (D-116), and a window replaced before its reset isn't counted
 * after that. Quartiles are linearly interpolated, the usual
 * definition. Stale readings are left out, as everywhere (D-089).
 * @param db - Open, migrated database.
 * @param shared - The bindings of {@link RANGE_CTES}.
 * @param shared.at - The page's time, Unix seconds.
 * @param shared.windows - The weekly windows, as JSON.
 * @param shared.ranges - The ranges, as JSON.
 * @returns One row per range and step with at least one week, in step order; the current week's last
 *   reading is a step of its own.
 */
function loadUsual(
  db: Db,
  shared: { readonly at: number; readonly windows: string; readonly ranges: string },
): UsualSqlRow[] {
  return db
    .prepare(
      `WITH RECURSIVE ${RANGE_CTES},
       steps(at_s) AS (
         SELECT 0 UNION ALL SELECT at_s + ${STEP_HOURS * 3600} FROM steps WHERE at_s < 604800
       ),
       points AS (
         SELECT at_s FROM steps
         UNION
         SELECT unixepoch(last_at_utc, 'subsec') - (reset_s - 604800) FROM windows
         WHERE open = 1 AND last_at_utc IS NOT NULL
       ),
       readings AS (
         SELECT r.reset_at_utc, r.observed_at_s - (r.resets_at - 604800) AS elapsed_s,
           r.used_percentage AS used, r.raw_line_id,
           LAG(r.used_percentage) OVER (
             PARTITION BY r.reset_at_utc ORDER BY r.observed_at_s, r.raw_line_id) AS previous
         FROM window_readings r
         WHERE r.window = 'seven_day' AND r.after_reset = 0 AND r.stale = 0
       ),
       -- Only the readings where the level moved: at most a hundred or so a week, where a week can
       -- have thousands of readings.
       changes AS MATERIALIZED (
         SELECT reset_at_utc, used, raw_line_id,
           -- Use only rises within a window (D-089), so one first read at 0% stood there from its
           -- start. One first read any higher says nothing about before it.
           CASE WHEN previous IS NULL AND used = 0 THEN MIN(elapsed_s, 0) ELSE elapsed_s END AS elapsed_s
         FROM readings WHERE previous IS NULL OR used <> previous
       ),
       levels AS MATERIALIZED (
         SELECT p.at_s, c.reset_at_utc, c.used, c.raw_line_id,
           ROW_NUMBER() OVER (
             PARTITION BY p.at_s, c.reset_at_utc ORDER BY c.elapsed_s DESC, c.raw_line_id DESC) AS latest
         FROM points p JOIN changes c ON c.elapsed_s <= p.at_s
       ),
       ranked AS (
         SELECT w.key, l.at_s, l.used, l.raw_line_id,
           ROW_NUMBER() OVER (PARTITION BY w.key, l.at_s ORDER BY l.used, l.raw_line_id) - 1 AS place,
           COUNT(*) OVER (PARTITION BY w.key, l.at_s) AS weeks
         FROM levels l
         -- The current week is what the others are drawn under, so it isn't one of them.
         JOIN weeks w ON w.reset_at_utc = l.reset_at_utc AND w.open = 0
           AND l.at_s <= w.until_s - (w.reset_s - 604800)
         WHERE l.latest = 1
       )
       -- Each quartile falls between two places; a place weighs by how near it is, and past one
       -- place away it weighs nothing.
       SELECT key, at_s, weeks,
         SUM(used * MAX(0.0, 1 - ABS(place - (weeks - 1) * 0.25))) AS low,
         SUM(used * MAX(0.0, 1 - ABS(place - (weeks - 1) * 0.5))) AS middle,
         SUM(used * MAX(0.0, 1 - ABS(place - (weeks - 1) * 0.75))) AS high,
         json_group_array(raw_line_id) AS ids
       FROM ranked
       GROUP BY key, at_s, weeks
       ORDER BY key, at_s`,
    )
    .all(shared) as unknown as UsualSqlRow[];
}

/**
 * Loads the Overview's date ranges.
 * @param db - Open, migrated database.
 * @param at - The page's time in Unix seconds (D-083).
 * @param source - What the page has already read from the same snapshot.
 * @returns The ranges, shortest first.
 * @see D-111.
 */
export function loadOverview(db: Db, at: number, source: OverviewSource): OverviewRange[] {
  const weekly = source.gauge.filter((w) => w.window === "seven_day");
  const windows = windowsJson(weekly);
  const shared = { at, windows, ranges: JSON.stringify(RANGES) };
  const lockouts = JSON.stringify(
    source.lockouts.map((bar, place) => ({
      place,
      from: bar.lockedFromUtc,
      seconds: bar.seconds,
      limit: bar.limit,
      ids: bar.events,
    })),
  );
  const hits = JSON.stringify(
    weekly.flatMap((w) => w.hitEvents.map((id) => ({ reset: w.resetAtUtc, id }))),
  );
  const locked = `locked AS MATERIALIZED (
         SELECT value ->> 'place' AS place,
           unixepoch(value ->> 'from', 'subsec') AS from_s, value ->> 'seconds' AS seconds,
           value ->> 'limit' AS limit_window, value -> 'ids' AS ids
         FROM json_each(:lockouts)
       )`;
  const weekRows = db
    .prepare(
      `WITH ${RANGE_CTES}, ${locked},
       -- Each lockout in one window only: where a replaced window and its successor both span it,
       -- the earlier reset takes it, as it does a limit hit (D-023).
       placed AS (
         SELECT l.ids, l.limit_window, (SELECT w.reset_at_utc FROM windows w
           WHERE l.from_s > w.reset_s - 604800 AND l.from_s <= w.reset_s
           ORDER BY w.reset_s LIMIT 1) AS reset_at_utc
         FROM locked l
       ),
       inside AS (
         SELECT p.reset_at_utc, COUNT(*) AS lockouts,
           COUNT(*) FILTER (WHERE p.limit_window = 'seven_day') AS weekly_lockouts,
           COUNT(*) FILTER (WHERE p.limit_window = 'five_hour') AS five_hour_lockouts,
           (SELECT json_group_array(i.value) FROM placed q JOIN json_each(q.ids) i
             WHERE q.reset_at_utc = p.reset_at_utc) AS ids
         FROM placed p WHERE p.reset_at_utc IS NOT NULL
         GROUP BY p.reset_at_utc
       ),
       -- Whichever record came first. Either can be missing: a hit can be logged with no reading that
       -- high, and a reading can stand at 100% with no request refused.
       at_limit AS (
         SELECT reset_at_utc, observed_at_s AS at_s, raw_line_id FROM window_readings
         WHERE window = 'seven_day' AND used_percentage >= 100 AND after_reset = 0 AND stale = 0
         UNION ALL
         SELECT h.value ->> 'reset', unixepoch(p.timestamp_utc, 'subsec'), p.raw_line_id
         FROM json_each(:hits) h JOIN parsed_lines p ON p.raw_line_id = h.value ->> 'id'
         WHERE p.timestamp_utc IS NOT NULL
       ),
       firsts AS (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY reset_at_utc ORDER BY at_s, raw_line_id) AS place
         FROM at_limit
       )
       SELECT w.key, w.reset_at_utc, w.reached,
         strftime('%Y-%m-%dT%H:%M:%fZ', t.at_s, 'unixepoch', 'subsec') AS reached_at_utc,
         w.reset_s - t.at_s AS reached_before_reset, t.raw_line_id AS reached_id,
         COALESCE(i.weekly_lockouts, 0) AS weekly_lockouts,
         COALESCE(i.five_hour_lockouts, 0) AS five_hour_lockouts,
         strftime('%Y-%m-%dT%H:%M:%fZ', w.reset_s - 604800, 'unixepoch') AS start_utc,
         COALESCE(i.lockouts, 0) AS lockouts, COALESCE(i.ids, '[]') AS lockout_ids,
         strftime('%Y-%m-%dT%H:%M:%fZ', w.first_s, 'unixepoch', 'subsec') AS first_at_utc,
         -- Whole weeks only: the current one isn't over, and a replaced one was cut short.
         w.open = 0 AND w.until_s >= w.reset_s AND w.last IS NOT NULL AS averaged,
         AVG(w.last) FILTER (WHERE w.open = 0 AND w.until_s >= w.reset_s)
           OVER (PARTITION BY w.key) AS average
       FROM weeks w LEFT JOIN inside i ON i.reset_at_utc = w.reset_at_utc
         LEFT JOIN firsts t ON t.reset_at_utc = w.reset_at_utc AND t.place = 1
       ORDER BY w.key, w.reset_s`,
    )
    .all({ ...shared, lockouts, hits }) as unknown as WeekSqlRow[];
  const rangeRows = db
    .prepare(
      `WITH ${RANGE_CTES}, ${locked}
       SELECT r.key,
         strftime('%Y-%m-%dT%H:%M:%fZ', r.from_s, 'unixepoch') AS from_utc,
         (SELECT COUNT(*) FROM locked l WHERE r.from_s IS NULL OR l.from_s >= r.from_s) AS lockouts,
         (SELECT COALESCE(SUM(l.seconds), 0) FROM locked l
           WHERE r.from_s IS NULL OR l.from_s >= r.from_s) AS seconds,
         COALESCE((SELECT json_group_array(i.value) FROM locked l JOIN json_each(l.ids) i
           WHERE r.from_s IS NULL OR l.from_s >= r.from_s), '[]') AS ids,
         (SELECT json_group_array(l.place ORDER BY l.place) FROM locked l
           WHERE r.from_s IS NULL OR l.from_s >= r.from_s) AS places,
         -- The earliest of equals.
         (SELECT l.place FROM locked l WHERE r.from_s IS NULL OR l.from_s >= r.from_s
           ORDER BY l.seconds DESC, l.place LIMIT 1) AS longest,
         -- What the logs hold of the range: its start only when they reach back that far.
         CASE WHEN r.from_s IS NULL OR unixepoch(c.covers_from, 'subsec') >= r.from_s THEN c.covers_from
           WHEN unixepoch(c.covers_to, 'subsec') >= r.from_s
             THEN strftime('%Y-%m-%dT%H:%M:%fZ', r.from_s, 'unixepoch') END AS covers_from,
         CASE WHEN r.from_s IS NULL OR unixepoch(c.covers_to, 'subsec') >= r.from_s
           THEN c.covers_to END AS covers_to
       FROM ranges r LEFT JOIN source_coverage c ON c.source = 'session_logs'`,
    )
    .all({ ...shared, lockouts }) as unknown as RangeSqlRow[];
  const limitRows = db
    .prepare(
      `WITH ${RANGE_CTES}, ${locked}
       SELECT r.key, l.limit_window, COUNT(*) AS lockouts, SUM(l.seconds) AS seconds,
         (SELECT json_group_array(i.value) FROM locked m JOIN json_each(m.ids) i
           WHERE m.limit_window = l.limit_window
             AND (r.from_s IS NULL OR m.from_s >= r.from_s)) AS ids
       FROM ranges r JOIN locked l ON r.from_s IS NULL OR l.from_s >= r.from_s
       GROUP BY r.key, l.limit_window
       ORDER BY r.key, l.limit_window`,
    )
    .all({ ...shared, lockouts }) as unknown as LimitSqlRow[];
  const starts = JSON.stringify(rangeRows.map((r) => ({ key: r.key, from: r.from_utc })));
  const usageRows = loadUsage(db, starts);
  const machineRows = source.combining ? loadMachineUsage(db, starts) : [];
  const usualRows = loadUsual(db, shared);
  const byReset = new Map(weekly.map((w) => [w.resetAtUtc, w]));
  return rangeRows.map((range): OverviewRange => {
    const rows = weekRows.filter((row) => row.key === range.key);
    const weeks = rows.map((row) => {
      // The windows went into the query from this same list, so each comes back to its own.
      const w = byReset.get(row.reset_at_utc) as GaugeWindow;
      return {
        startUtc: row.start_utc,
        resetAtUtc: w.resetAtUtc,
        open: w.open,
        last: w.last,
        lastAtUtc: w.lastAtUtc,
        reachedLimit: row.reached === 1,
        reachedAtUtc: row.reached_at_utc,
        reachedBeforeResetSeconds: row.reached_before_reset,
        lockouts: row.lockouts,
        weeklyLockouts: row.weekly_lockouts,
        fiveHourLockouts: row.five_hour_lockouts,
        lastEvents: w.lastEvents,
        limitEvents: [
          ...new Set([
            ...w.peakEvents,
            ...w.hitEvents,
            ...(row.reached_id === null ? [] : [row.reached_id]),
          ]),
        ].sort((a, b) => a - b),
        lockoutEvents: ids(row.lockout_ids),
      };
    });
    const current = weeks.filter((w) => w.open).at(-1);
    const averaged = weeks.filter((_, i) => rows[i]?.averaged === 1);
    const average = rows[0]?.average ?? null;
    const usual = usualRows.filter((row) => row.key === range.key);
    const nowSeconds =
      current === undefined || current.lastAtUtc === null
        ? null
        : (Date.parse(current.lastAtUtc) - Date.parse(current.startUtc)) / 1000;
    // SQLite computes the same offset in floating point, so match to the millisecond.
    const nowRow = usual.find(
      (row) => nowSeconds !== null && Math.abs(row.at_s - nowSeconds) < 0.001,
    );
    const all = range.from_utc === null;
    return {
      key: range.key,
      weeks,
      weeksSpan: {
        from: rows.map((row) => row.first_at_utc).sort()[0] ?? null,
        to:
          weeks
            .map((w) => w.lastAtUtc)
            .sort()
            .at(-1) ?? null,
      },
      average:
        average === null
          ? null
          : {
              used: average,
              weeks: averaged.length,
              events: averaged.flatMap((w) => w.lastEvents).sort((a, b) => a - b),
            },
      usual: usual.map(toUsual),
      usualNow:
        nowRow === undefined
          ? null
          : ({ ...toUsual(nowRow), events: ids(nowRow.ids) } satisfies UsualNow),
      // For everything, the text report's own totals, so the two never differ by a rounding.
      lockouts: all ? source.interruptions.lockoutIntervals : range.lockouts,
      lockoutSeconds: all ? source.interruptions.lockoutSeconds : range.seconds,
      lockoutEvents: ids(range.ids),
      usage: usageOf(usageRows, range.key),
      machines: all
        ? source.machines
        : machineRows
            .filter((row) => row.key === range.key)
            .map((row) => ({
              label: row.label as string,
              isThisMachine: row.is_this_machine === 1,
              requests: row.requests,
              outputTokens: row.output_tokens,
              events: ids(row.ids),
            })),
      lockoutLimits: limitRows
        .filter((row) => row.key === range.key)
        .map((row) => ({
          limit: row.limit_window,
          lockouts: row.lockouts,
          seconds: row.seconds,
          events: ids(row.ids),
        })),
      // In time order already, which ids() keeps: a place is its lockout's rank by start.
      lockoutBars: ids(range.places),
      longestLockout: range.longest,
      models: all
        ? source.models
        : loadTokens(db, range.from_utc, "model").map((row) => ({
            model: row.model as string,
            requests: row.requests,
            outputTokens: row.output_tokens,
            events: ids(row.ids),
          })),
      repos: all
        ? source.repos
        : loadTokens(db, range.from_utc, "repository, repo_kind").map((row) => ({
            repository: row.repository,
            kind: row.repo_kind as string,
            requests: row.requests,
            outputTokens: row.output_tokens,
            events: ids(row.ids),
          })),
      logsSpan: { from: range.covers_from, to: range.covers_to },
    };
  });
}

/**
 * Finds a range's totals.
 * @param rows - From {@link loadUsage}, which has a row for every range.
 * @param key - The range.
 * @returns Its requests and output tokens.
 */
function usageOf(rows: readonly UsageSqlRow[], key: OverviewRangeKey): OverviewRange["usage"] {
  const row = rows.find((r) => r.key === key) as UsageSqlRow;
  return { requests: row.requests, outputTokens: row.output_tokens };
}

/**
 * Maps one point of the usual week onto the contract.
 * @param row - From {@link loadUsual}.
 * @returns The point, without its readings: only the one at the current reading prints a number.
 */
function toUsual(row: UsualSqlRow): UsualPoint {
  return {
    elapsedSeconds: row.at_s,
    weeks: row.weeks,
    low: row.low,
    middle: row.middle,
    high: row.high,
  };
}
