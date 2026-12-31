/**
 * @file The contract between the HTML report's parts (step G1.0, D-070): shared types and the
 * names and signatures each part must export. Types only; nothing here runs.
 *
 * Implements README section MVP scope as a picture: the same observed and projected numbers as the text
 * report, from the same views, with every drawn bar, column, and point carrying the raw line IDs
 * of the events behind it (principle 4) and every chart carrying its span (principle 5). Observed
 * charts sit above the seam and projected ones below it (principle 2). See D-070, D-045, D-067,
 * D-068.
 *
 * Who implements what (step G1):
 * - `viewer/html-data.ts` exports `loadHtmlData`, typed {@link LoadHtmlData}.
 * - `viewer/html-charts.ts` exports `renderWindowSeries`, typed {@link RenderChart}; the tabs have
 *   modules of their own since D-111.
 * - `viewer/html.ts` exports `renderHtmlReport`, typed {@link RenderHtmlReport}.
 * - `viewer/save.ts` gains an optional `html` argument and `SavedReport.htmlPath` (G1.4).
 *
 * Every timestamp here is ISO-8601 UTC text as the views return it (`YYYY-MM-DDTHH:MM:SS.sssZ`).
 * Conversion to the display zone happens only when drawing, as the text report does.
 */
import type { Db } from "../core/db/database.js";
import type { AliasOrigin } from "../core/plans/repository-aliases.js";
import type { ObservedReport } from "./queries.js";

/** Raw line IDs (`raw_lines.id`) of the events behind one drawn element, in canonical order. */
export type EventRef = readonly number[];

/** The time span a chart covers, from the data present (principle 5). */
export interface Span {
  /** Earliest event covered; null when the source has no data. */
  readonly from: string | null;
  /** Latest event covered; null when the source has no data. */
  readonly to: string | null;
}

/** How far back one source reaches, from `source_coverage`. */
export interface CoverageRow {
  /** `session_logs` (tokens, models, limit hits) or `status_line` (usage windows). */
  readonly source: "session_logs" | "status_line";
  /** What the source covers. */
  readonly span: Span;
}

/** One usage window instance: a column in the gauge (D-024, D-068). */
export interface GaugeWindow {
  /** `five_hour` or `seven_day`. */
  readonly window: "five_hour" | "seven_day";
  /** The window's reset instant; with `window`, the window's identity. */
  readonly resetAtUtc: string;
  /** True while the window hasn't reset as of the last reading. */
  readonly open: boolean;
  /** Highest observed `used_percentage`; may exceed 100 (D-068); null with no usable reading. */
  readonly peak: number | null;
  /** When the peak was observed (D-045); null with no usable reading. */
  readonly peakAtUtc: string | null;
  /** Last observed `used_percentage` before the reset, a lower bound (D-024); null when none. */
  readonly last: number | null;
  /** When the last reading was observed; null when none. */
  readonly lastAtUtc: string | null;
  /** Readings counted for the window. */
  readonly readings: number;
  /**
   * Limit hits in the window, logged or status line. A hit belongs to the column of its own window
   * kind whose span holds its time: hit time in (reset minus the window's length, reset], the rule
   * D-023 uses to merge hits. Its own reset isn't matched, so a hit whose reset is unknown or a
   * second off still lands in its column. A hit whose window is unknown, or whose window has no
   * counted reading, or with no time, belongs to no column and is counted in
   * {@link InterruptionTotals.hitsInNoColumn}. Where two columns of one kind both hold a hit's time
   * (resets a second apart), the earlier reset takes it, as `obs_limit_hits_events` picks the
   * earliest status line group, so no hit counts twice.
   */
  readonly limitHits: number;
  /** The reading behind `peak`. */
  readonly peakEvents: EventRef;
  /** The reading behind `last`. */
  readonly lastEvents: EventRef;
  /** The limit-hit lines (or status line readings, for status-line-only hits) in the window. */
  readonly hitEvents: EventRef;
}

/** One observed reading in a window's line over time. */
export interface SeriesPoint {
  /** When the reading was observed (D-045). */
  readonly atUtc: string;
  /** `used_percentage` as recorded; may exceed 100 (D-068). */
  readonly used: number;
  /** The reading's raw line ID. */
  readonly event: number;
  /** Below an earlier reading in its window, so drawn apart from the line and used for no value (D-089). */
  readonly stale: boolean;
}

/** A limit hit placed on a window's line over time. */
export interface SeriesHit {
  /** When the hit was logged or first seen at the limit. */
  readonly atUtc: string;
  /** The hit's raw line ID. */
  readonly event: number;
}

/** One window's usage over time, opened by clicking its gauge column (D-070). */
export interface WindowSeries {
  /** Same identity as the {@link GaugeWindow} it belongs to. */
  readonly window: "five_hour" | "seven_day";
  /** Same identity as the {@link GaugeWindow} it belongs to. */
  readonly resetAtUtc: string;
  /** Every counted reading, in observation order. */
  readonly points: readonly SeriesPoint[];
  /** Limit hits inside the window, in time order. */
  readonly hits: readonly SeriesHit[];
}

/** Which plan period something falls in, as `obs_interruptions_by_plan` names it (D-075, step G2.2). */
export interface PlanPeriodRef {
  /** `plan` inside an entered plan's months, `none` before the first, `unknown` with no time. */
  readonly kind: "plan" | "none" | "unknown";
  /** First local month the plan applies; null for `none` and `unknown`. */
  readonly fromMonth: string | null;
  /** Last local month it applies; null while it still applies. */
  readonly toMonth: string | null;
  /** The month it stops applying (exclusive); for `none`, the first plan's month. */
  readonly untilMonth: string | null;
  /** The plan's name as entered; null for `none` and `unknown`. */
  readonly planName: string | null;
}

/** One plan period's interruptions (D-075, step G2.2). */
export interface PlanPeriodTotals {
  /** Which period. */
  readonly period: PlanPeriodRef;
  /** Limit hits in it. */
  readonly hits: number;
  /** Lockout intervals whose first hit is in it. */
  readonly lockouts: number;
  /** Their elapsed lockout time in seconds, unrounded. */
  readonly lockoutSeconds: number;
  /** What its data covers; nulls for `unknown`. */
  readonly span: Span;
  /** The hits behind `hits`. */
  readonly hitEvents: EventRef;
  /** The hits merged into its lockouts, behind `lockouts` and `lockoutSeconds`. */
  readonly lockoutEvents: EventRef;
}

/** One lockout interval: limit hit to reset, overlapping hits merged (D-023). */
export interface LockoutBar {
  /** First hit of the interval. */
  readonly lockedFromUtc: string;
  /** The reset that ended it. */
  readonly lockedUntilUtc: string;
  /** Elapsed lockout time in seconds, unrounded. */
  readonly seconds: number;
  /** Hits merged into the interval. */
  readonly hits: number;
  /** Its logged hits, each a request the limit refused (D-090). */
  readonly refusedRequests: number;
  /** Distinct sessions with a hit in it (D-090). */
  readonly sessions: number;
  /** Reset to the next Claude Code request, in seconds; null when none followed. */
  readonly resetToNextRequestSeconds: number | null;
  /** True when the reset came after the logs end, so no request could follow yet. */
  readonly resetAfterCoverage: boolean;
  /** The hits merged into the interval. */
  readonly events: EventRef;
  /** Which limit it was: weekly when any of its hits is (D-115); unknown when none names one. */
  readonly limit: "seven_day" | "five_hour" | "unknown";
  /** The first Claude Code request after the reset, behind `resetToNextRequestSeconds`; empty when none. */
  readonly nextRequestEvents: EventRef;
  /** The plan period its first hit falls in (D-075); undefined while no plan has been entered. */
  readonly period?: PlanPeriodRef;
  /** Sessions Claude Code resumed by itself after the reset, as logged (D-077, step G2.4). */
  readonly autoContinuations: number;
  /** Seconds from the reset to the first of those; null when none. */
  readonly firstAutoContinuationSeconds: number | null;
  /** The logged auto-continuation lines behind `autoContinuations`. */
  readonly autoContinuationEvents: EventRef;
}

/** The interruption counts the text report prints beside the lockouts, so the page states them too. */
export interface InterruptionTotals {
  /** Rate-limit interruptions, logged hits and status-line-only hits merged (D-023). */
  readonly hits: number;
  /** Of those, in 5-hour windows. */
  readonly fiveHourHits: number;
  /** Of those, in weekly windows. */
  readonly sevenDayHits: number;
  /** Of those, with no known window. */
  readonly unknownWindowHits: number;
  /** Of those, from the session logs. */
  readonly loggedHits: number;
  /** Of those, seen only in the status line. */
  readonly statusLineOnlyHits: number;
  /** Elapsed lockout time over all intervals, seconds, unrounded (`obs_lockout_time`). */
  readonly lockoutSeconds: number;
  /** Lockout intervals. */
  readonly lockoutIntervals: number;
  /** Hits with an unknown reset time or hit time, not included in elapsed lockout time. */
  readonly hitsWithUnknownReset: number;
  /** The hits behind `hitsWithUnknownReset`. */
  readonly unknownResetEvents: EventRef;
  /** Hits no gauge column holds: an unknown window, no time, or a window with no counted reading. */
  readonly hitsInNoColumn: number;
  /** The hits behind `hitsInNoColumn`. */
  readonly hitsInNoColumnEvents: EventRef;
  /** Every hit behind `hits`. */
  readonly events: EventRef;
  /** The hits behind `fiveHourHits`, so each split number resolves to its own events (principle 4). */
  readonly fiveHourEvents: EventRef;
  /** The hits behind `sevenDayHits`. */
  readonly sevenDayEvents: EventRef;
  /** The hits behind `unknownWindowHits`. */
  readonly unknownWindowEvents: EventRef;
  /** The hits behind `loggedHits`. */
  readonly loggedEvents: EventRef;
  /** The hits behind `statusLineOnlyHits`. */
  readonly statusLineOnlyEvents: EventRef;
  /** What the counts cover: the session logs' span, as the text report states it. */
  readonly span: Span;
  /** Per plan period, in the text report's order; empty while no plan has been entered (D-075). */
  readonly byPlan: readonly PlanPeriodTotals[];
}

/** A weekly window's first reading at or above a level, as `obs_weekly_crossings` lists it (D-087, step G3.2). */
export interface WeeklyCrossing {
  /** The window's reset. */
  readonly resetAtUtc: string;
  /** 75 or 90. */
  readonly threshold: number;
  /** When that reading was observed. */
  readonly firstAtUtc: string;
  /** Its value. */
  readonly usedPercentage: number;
  /** From the reading to the reset. */
  readonly secondsBeforeReset: number;
  /** The reading. */
  readonly events: EventRef;
}

/** Readings captured after their window's reset: not counted in any window (D-024). */
export interface AfterResetReadings {
  /** How many, as the text report prints it. */
  readonly count: number;
  /** The readings. */
  readonly events: EventRef;
}

/** One model's observed tokens (per request, D-007). */
export interface ModelBar {
  /** The exact `message.model` string. */
  readonly model: string;
  /** Deduplicated requests. */
  readonly requests: number;
  /** Output tokens, unrounded. */
  readonly outputTokens: number;
  /** The deduplicated requests behind the bar. */
  readonly events: EventRef;
}

/** One repository's observed tokens, as `obs_usage_by_repo` groups them (D-010, D-028; step G2.1). */
export interface RepoBar {
  /** The repository root, or the working directory where none resolved; null with no `cwd` logged. */
  readonly repository: string | null;
  /** `repo`, `not_git`, `missing`, or `unresolved`, as `request_repositories` labels it. */
  readonly kind: string;
  /** Deduplicated requests. */
  readonly requests: number;
  /** Output tokens, unrounded. */
  readonly outputTokens: number;
  /** The deduplicated requests behind the bar. */
  readonly events: EventRef;
}

/** One machine's recorded Claude Code usage (D-102), observed, from `obs_usage_by_machine`. */
export interface MachineBar {
  /** Its label; this machine's is marked by {@link MachineBar.isThisMachine}. */
  readonly label: string;
  /** Whether it's the machine the page was made on. */
  readonly isThisMachine: boolean;
  /** Deduplicated requests. */
  readonly requests: number;
  /** Input tokens. */
  readonly inputTokens: number;
  /** Output tokens. */
  readonly outputTokens: number;
  /** Cache read tokens. */
  readonly cacheReadTokens: number;
  /** Cache write tokens, every duration. */
  readonly cacheWriteTokens: number;
  /** Requests in the latest weekly window. */
  readonly weekRequests: number;
  /** Its span, from its own requests (principle 5). */
  readonly span: Span;
  /** When it last wrote its export; null for this machine. */
  readonly lastExportAtUtc: string | null;
  /** Its requests. */
  readonly events: EventRef;
}

/** One machine's observed tokens at API list price and share (D-102), a projection. */
export interface MachinePrice {
  /** As {@link MachineBar.label}. */
  readonly label: string;
  /** As {@link MachineBar.isThisMachine}. */
  readonly isThisMachine: boolean;
  /** At API list price, unrounded. */
  readonly listPriceUsd: number;
  /** Of every recorded machine's; null when nothing was priced. */
  readonly share: number | null;
  /** In the latest weekly window. */
  readonly weekListPriceUsd: number;
  /** Of every recorded machine's in that window. */
  readonly weekShare: number | null;
  /** Requests with no verified rate, left out of the amounts. */
  readonly unpricedRequests: number;
  /** Its requests. */
  readonly events: EventRef;
}

/** The latest weekly window with a reading, which the machine tables also report on. */
export interface LatestWeek {
  /** Seven days before the reset. */
  readonly startsAtUtc: string;
  /** Its reset. */
  readonly resetAtUtc: string;
  /** The account's last reading in it; null when none was counted. */
  readonly lastUsedPercentage: number | null;
}

/**
 * One open usage window's burn rate, a projection (D-026; step G2.1): the window's average rate
 * since it began, on the premise that its usage started at 0%, carried forward to the limit.
 */
export interface BurnWindow {
  /** `five_hour` or `seven_day`. */
  readonly window: "five_hour" | "seven_day";
  /** The window's reset; with `window`, its identity (D-024), shared with its {@link WindowSeries}. */
  readonly resetAtUtc: string;
  /** When the window began: its reset minus the window's length. */
  readonly windowStartUtc: string;
  /** The last observed `used_percentage` the projection starts from; null when none. */
  readonly last: number | null;
  /** When that reading was observed (D-045); null when none. */
  readonly lastAtUtc: string | null;
  /** True when the last reading was already at or above 100%, so nothing is projected. */
  readonly limitReached: boolean;
  /** Projected percentage points per hour, unrounded; null when no rate can be formed. */
  readonly ratePerHour: number | null;
  /** When the projected line reaches 100%; null when it can't be projected. */
  readonly projectedLimitAtUtc: string | null;
  /** True when that projected time falls before the window's reset. */
  readonly limitBeforeReset: boolean;
  /**
   * The level the projection reaches at the reset, unrounded (D-121); null when it reaches the limit
   * first, or when there's no rate.
   */
  readonly projectedAtReset: number | null;
  /** The status line span `proj_burn_rate` reports (principle 5). */
  readonly span: Span;
  /** The reading the projection starts from, as `nilometer explain burn-rate` lists it. */
  readonly events: EventRef;
}

/** One month of observed tokens at API list price, a projection (D-027, principle 3). */
export interface MonthBar {
  /** `YYYY-MM` in the display zone. */
  readonly month: string;
  /** Observed tokens at API list price in USD, unrounded; null when nothing was priced. */
  readonly apiListPriceUsd: number | null;
  /** Plan name entered for the month; null when none was entered. */
  readonly planName: string | null;
  /** Plan price entered for the month, USD; null when none was entered. */
  readonly planUsdPerMonth: number | null;
  /** Requests priced. */
  readonly pricedRequests: number;
  /** Requests left unpriced, never counted as $0 (D-005). */
  readonly unpricedRequests: number;
  /** The unpriced requests, grouped into months the same way as the priced ones. */
  readonly unpricedEvents: EventRef;
  /** The month's covered span. */
  readonly span: Span;
  /** The priced requests behind the bar. */
  readonly events: EventRef;
}

/** One price-reading date and the priced requests dated before it (D-020). */
export interface RateReading {
  /** The day the rate was read from Anthropic's pricing page, `YYYY-MM-DD`. */
  readonly verifiedOn: string;
  /** Priced requests dated before that day, priced at the rate read on it. */
  readonly pricedBeforeVerifiedRequests: number;
  /** Those requests, so the count resolves to its events (principle 4). */
  readonly events: EventRef;
}

/** The notes the text report prints under the monthly amounts, carried so the page prints them too. */
export interface PriceNotes {
  /** One entry per reading date that has requests dated before it, oldest first (as the text report prints them). */
  readonly rateReadings: readonly RateReading[];
  /** Requests whose cache writes had no recorded duration, priced at the 5-minute rate: their cost is a lower bound (D-020). */
  readonly lowerBoundRequests: number;
  /** Those requests. */
  readonly lowerBoundEvents: EventRef;
}

/** Where one event was read from, for the panel a click opens (like `nilometer explain`). */
export interface EventDetail {
  /** Index into {@link HtmlReportData.files}, so a path is stored once however many events share it. */
  readonly file: number;
  /** 1-based line number in that file. */
  readonly line: number;
  /** The event's timestamp; null when it didn't parse. */
  readonly atUtc: string | null;
}

/** One of the Overview's date ranges (D-111). */
export type OverviewRangeKey = "4" | "8" | "all";

/** One weekly window as the Overview draws it: a notch on the column and a basin of its own (D-111). */
export interface OverviewWeek {
  /** When the window began: its reset minus seven days. */
  readonly startUtc: string;
  /** The window's reset, its identity (D-024). */
  readonly resetAtUtc: string;
  /** True for the open window: the current week. */
  readonly open: boolean;
  /** Last observed `used_percentage`, a lower bound (D-024); may exceed 100 (D-068). */
  readonly last: number | null;
  /** When that reading was observed; null when none. */
  readonly lastAtUtc: string | null;
  /** Whether a reading reached 100% or a weekly limit hit was recorded in it. */
  readonly reachedLimit: boolean;
  /** The first of those, a reading or a hit; null when not reached, or when only an undated hit says so. */
  readonly reachedAtUtc: string | null;
  /** Seconds from then to the reset; null with `reachedAtUtc`. */
  readonly reachedBeforeResetSeconds: number | null;
  /** Lockouts whose first hit falls in it. */
  readonly lockouts: number;
  /** Of those, the ones with a weekly limit hit (D-115). */
  readonly weeklyLockouts: number;
  /** Of those, the ones that hit only the 5-hour limit. */
  readonly fiveHourLockouts: number;
  /** The reading behind `last`. */
  readonly lastEvents: EventRef;
  /** The peak reading, the weekly limit hits and the first of them, behind `reachedLimit`. */
  readonly limitEvents: EventRef;
  /** The hits behind `lockouts`. */
  readonly lockoutEvents: EventRef;
}

/**
 * Where the earlier weeks stood at one point of the week (D-111): observed, since each value is
 * a quartile of readings that were recorded, never a value for the current week.
 */
export interface UsualPoint {
  /** Seconds since the weekly window began. */
  readonly elapsedSeconds: number;
  /** Earlier weeks with a reading by this point. */
  readonly weeks: number;
  /** First quartile of those weeks' last readings. */
  readonly low: number;
  /** Their median. */
  readonly middle: number;
  /** Third quartile. */
  readonly high: number;
}

/** The earlier weeks at the point of the current week's last reading, with the readings behind it. */
export interface UsualNow extends UsualPoint {
  /** One reading per week: the first at the level that week had reached by then. */
  readonly events: EventRef;
}

/** The mean of a range's earlier weeks' last readings (D-112): observed, a lower bound like each. */
export interface WeekAverage {
  /** Percent, unrounded. */
  readonly used: number;
  /** Weeks in it: closed, and not replaced by a new window before their reset. */
  readonly weeks: number;
  /** The last reading of each. */
  readonly events: EventRef;
}

/** Everything the Overview draws for one date range (D-111). */
export interface OverviewRange {
  /** Which range. */
  readonly key: OverviewRangeKey;
  /** The range's weekly windows with a counted reading, oldest first; the open one last. */
  readonly weeks: readonly OverviewWeek[];
  /** What their readings cover. */
  readonly weeksSpan: Span;
  /** Their average level at the end; null when no earlier week ran to its reset. */
  readonly average: WeekAverage | null;
  /** The earlier weeks through the week, one entry per step that has any. */
  readonly usual: readonly UsualPoint[];
  /** The same at the current week's last reading; null with no open window or no earlier week by then. */
  readonly usualNow: UsualNow | null;
  /** Lockouts whose first hit is in the range. */
  readonly lockouts: number;
  /** Their elapsed lockout time in seconds, unrounded. */
  readonly lockoutSeconds: number;
  /** The hits behind them. */
  readonly lockoutEvents: EventRef;
  /** Output tokens by model in the range, largest first. */
  readonly models: readonly ModelBar[];
  /** Output tokens by repository in the range, largest first. */
  readonly repos: readonly RepoBar[];
  /** Everything those two lists count, counted on its own (D-120). */
  readonly usage: { readonly requests: number; readonly outputTokens: number };
  /** The same requests by machine, this one first; empty unless machines are combined. */
  readonly machines: readonly Pick<
    MachineBar,
    "label" | "isThisMachine" | "requests" | "outputTokens" | "events"
  >[];
  /** The same split by the limit that caused them (D-119); a limit with none is left out. */
  readonly lockoutLimits: readonly {
    readonly limit: LockoutBar["limit"];
    readonly lockouts: number;
    readonly seconds: number;
    readonly events: EventRef;
  }[];
  /** Which of the page's lockouts they are, as places in its list, in time order. */
  readonly lockoutBars: readonly number[];
  /** The longest of them, the same way; null for none. */
  readonly longestLockout: number | null;
  /** What the session logs cover of the range. */
  readonly logsSpan: Span;
}

/** One 5-hour window's place among the weeks (D-114); its numbers are its {@link GaugeWindow}'s. */
export interface FiveHourWindow {
  /** Its reset, the identity it shares with its {@link GaugeWindow}. */
  readonly resetAtUtc: string;
  /** Five hours earlier. */
  readonly startUtc: string;
  /**
   * The reset of the weekly window its first reading falls in; null when no weekly window with a
   * reading holds that time. A week replaced before its reset holds only what came before that.
   */
  readonly weekResetAtUtc: string | null;
  /** True when a reading was at 100% or a limit hit was recorded in it. */
  readonly reachedLimit: boolean;
}

/** One date range's 5-hour windows, counted (D-114). */
export interface FiveHourRange {
  /** The range, one of the Overview's. */
  readonly key: OverviewRangeKey;
  /** 5-hour windows in the range's weeks; for `all`, every one recorded. */
  readonly windows: number;
  /** Of those, how many reached the limit. */
  readonly reached: number;
  /** Each window's highest reading, and the limit hits in it. */
  readonly events: EventRef;
}

/** The 5-hour windows, placed and counted for the Usage windows tab (D-114). */
export interface FiveHours {
  /** Every one with a counted reading, oldest reset first. */
  readonly windows: readonly FiveHourWindow[];
  /** One entry per range, shortest first. */
  readonly ranges: readonly FiveHourRange[];
}

/** Everything the HTML report draws, loaded once from the database. */
export interface HtmlReportData {
  /** The Overview's ranges, shortest first (D-111). */
  readonly overview: readonly OverviewRange[];
  /** The 5-hour windows by week and by range (D-114). */
  readonly fiveHours: FiveHours;
  /** IANA zone every time is drawn in (D-007). */
  readonly timeZone: string;
  /** When the last ingest finished; null when never. */
  readonly lastIngestAt: string | null;
  /** When the report was produced, as passed in by the caller (tests fix it). */
  readonly generatedAtUtc: string;
  /** One row per source. */
  readonly coverage: readonly CoverageRow[];
  /** Every window with at least one counted reading, oldest reset first (the gauge reads left to right). */
  readonly gauge: readonly GaugeWindow[];
  /** One series per gauge window, same order. */
  readonly series: readonly WindowSeries[];
  /** Lockout intervals in time order. */
  readonly lockouts: readonly LockoutBar[];
  /** The interruption totals and caveats beside the lockouts. */
  readonly interruptions: InterruptionTotals;
  /** Readings that fell after their window's reset, which no column counts. */
  readonly afterReset: AfterResetReadings;
  /** Weekly windows' first readings at or above 75% and 90%, newest window first (D-087). */
  readonly crossings: readonly WeeklyCrossing[];
  /** Models by output tokens, largest first. */
  readonly models: readonly ModelBar[];
  /** Repositories by output tokens, largest first, as the text report orders them (step G2.1). */
  readonly repos: readonly RepoBar[];
  /** The home directory repository paths are shortened against (`~`), as the text report does; "" for none. */
  readonly home: string;
  /** The aliases in effect, by old path (D-092, D-115); listed under the repository chart. */
  readonly repositoryAliases: readonly {
    readonly from: string;
    readonly to: string;
    readonly by: AliasOrigin;
  }[];
  /** Each path whose requests an alias moved, and where they count, to name log folders by (D-115). */
  readonly movedFolders: readonly { readonly from: string; readonly to: string }[];
  /** The hook file the status line names when it doesn't exist (D-081); null otherwise. */
  readonly missingHookPath: string | null;
  /** Whether this machine has joined a folder (D-101); only then are machines shown. */
  readonly combining: boolean;
  /** Each machine's recorded usage, this machine first (D-102). */
  readonly machines: readonly MachineBar[];
  /** The latest weekly window, for the machine tables; null with no weekly reading. */
  readonly latestWeek: LatestWeek | null;
  /** Open windows' burn rates, projected (below the seam), as the text report lists them (step G2.1). */
  readonly burn: readonly BurnWindow[];
  /** Months in order, projected (below the seam). */
  readonly months: readonly MonthBar[];
  /** The notes under the monthly amounts, from the same projected views as the text report. */
  readonly priceNotes: PriceNotes;
  /** Each machine at API list price, projected (below the seam), in the same order as `machines`. */
  readonly machinePrices: readonly MachinePrice[];
  /** Source file paths as stored (relative to their log root), indexed by {@link EventDetail.file}. */
  readonly files: readonly string[];
  /** Every event any element refers to, keyed by raw line ID. */
  readonly events: Readonly<Record<number, EventDetail>>;
}

/** What the caller supplies besides the database. */
export interface HtmlMeta {
  /** IANA zone to draw times in. */
  readonly timeZone: string;
  /** When the report is produced; fixed in tests. */
  readonly generatedAt: Date;
  /** The home directory, so repository paths print as `~/...` as in the text report; omitted, paths print in full. */
  readonly home?: string;
  /** The status line's missing hook file, as the text report found it (D-081); omitted or null, none. */
  readonly missingHookPath?: string | null | undefined;
}

/**
 * What the text report already read, in the same transaction, which `loadHtmlData` reuses instead
 * of computing the costliest views twice. Same snapshot, so the numbers can't differ (D-070).
 */
export interface LoadedReport {
  /** `loadObserved(db)` as the text report read it: its limit-hit and lockout totals are reused. */
  readonly observed: ObservedReport;
}

/**
 * `loadHtmlData` in `viewer/html-data.ts`: reads everything from the existing views, in SQL. Given
 * what the text report already read from the same open database, it reuses those rows.
 */
export type LoadHtmlData = (db: Db, meta: HtmlMeta, loaded?: LoadedReport) => HtmlReportData;

/** Layout options every chart takes. */
export interface ChartOptions {
  /** IANA zone for axis labels and titles. */
  readonly timeZone: string;
  /** The SVG `viewBox` width; the page scales it to its container. */
  readonly width: number;
}

/**
 * A chart function in `viewer/html-charts.ts`: pure, deterministic SVG text from contract types,
 * with no DOM. Every bar, column, and point drawn from events has `data-events="<ids,
 * space-separated>"` and a `<title>` stating its value and span. Coverage bars draw a span, not
 * events, so they carry only the `<title>`.
 */
export type RenderChart<T> = (input: T, options: ChartOptions) => string;

/** How `nilometer view` serves the page (D-097); a saved page has none. */
export interface PageServing {
  /** The path the Refresh button posts to, with this run's token. */
  readonly refreshPath: string;
}

/**
 * `renderHtmlReport` in `viewer/html.ts`: the whole self-contained page. Saved, it has no network
 * references; served by `nilometer view`, its Refresh button posts to that server only (D-097).
 */
export type RenderHtmlReport = (data: HtmlReportData, serving?: PageServing) => string;
