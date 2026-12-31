/**
 * @file The HTML page's Overview tab (D-111, D-117): the range's four numbers in one card, then one
 * large graphic at a time, chosen by three buttons.
 *
 * - **Now:** the weekly window as a measuring column, with a notch where each earlier week ended.
 * - **This week:** the current week's readings over the range the middle half of the earlier weeks
 *   kept to.
 * - **Past weeks:** one basin per week, filled to its last reading.
 *
 * Beside it, the tokens by model and repository, all for one date range the reader picks. Implements README section Measurement Principles: nothing here is a projection (principle
 * 2), every number lists its events in its section's Sources (principle 4, D-112), every section states
 * its span (principle 5), and a week without readings is drawn as missing, not as empty. The graphics are
 * HTML boxes rather than the fixed-width SVG of `html-charts.ts`, so their text keeps its size on a
 * phone. Everything comes from {@link OverviewRange}; nothing here reads the database, so the same
 * graphics can be drawn from any data of that shape.
 */
import { formatDay, formatInstant, formatNumber, formatWeekday } from "./format.js";
import type {
  EventRef,
  HtmlReportData,
  OverviewRange,
  OverviewWeek,
  Span,
  WindowSeries,
} from "./html-contract.js";
import {
  HTML_LABELS,
  type Row,
  coverageOf,
  escapeHtml,
  eventsAttr,
  info,
  mergeEvents,
  numberCell,
  para,
  repoName,
  sourceSpan,
  tableView,
  textCell,
} from "./html-parts.js";
import { LABELS, plural } from "./render.js";

/** A week in milliseconds. */
export const WEEK_MS = 7 * 86_400_000;

/** A day in milliseconds. */
const DAY_MS = 86_400_000;

/** The column's height in CSS pixels; its labels are placed in pixels so they can be kept apart. */
const COLUMN_HEIGHT = 300;

/** The least distance between two labels on one side of the column. */
const LABEL_GAP = 25;

/** How near the top or bottom edge a label's middle may be: half its height, and a pixel. */
const LABEL_EDGE = 12;

/** The most earlier weeks marked on the column: what fits beside it. Past weeks shows them all. */
const COLUMN_WEEKS = 24;

/** Earlier weeks needed before a usual range is drawn: fewer have no middle half to speak of. */
export const USUAL_WEEKS = 3;

/** Lockout dots a basin draws before it writes the number instead. */
const MAX_DOTS = 4;

/** Below this percentage a basin is too light for white text. */
const PALE = 45;

/** Weeks at the limit named under the headline. */
const MAX_REACHED = 3;

/** The least water, in pixels, that holds the average's figure. */
const FIGURE_HEIGHT = 70;

/** Bars each token list shows; its tab has them all. */
const TOP_BARS = 3;

/** The range the page opens on. */
export const FIRST_RANGE = "8";

/** The Overview's visible text, read by the banned-phrase guard like every label. */
export const OVERVIEW_LABELS = {
  viewsLabel: "Choose a view",
  now: "Now",
  week: "This week",
  past: "Past weeks",
  rangesLabel: "Date range",
  range4: "4 weeks",
  range8: "8 weeks",
  rangeAll: "All",
  usedHeading: "Used this week",
  noReading: "No reading yet",
  none: "None yet",
  needsTwo: "Needs two earlier weeks",
  thisIncluded: "this week included",
  summary: "Summary",
  noOpenWeek: "No weekly window is open.",
  lastWindow: "The last one reset",
  nowHeading: "Where earlier weeks ended",
  weekHeading: "This week, day by day",
  reachedHeading: "Weeks at the limit",
  limitLine: "Weekly limit",
  usualKey: "Usual",
  usualBand: "Usual range",
  thisWeek: "This week",
  average: "Average week",
  lineSource: "The line: each reading where the level changed",
  lastSource: "This week's last reading",
  usualSource: "Usual by now: one reading per earlier week",
  reachedSource: "Each week's highest reading, and its weekly limit hits",
  limitKey: "Reached the weekly limit",
  limitAt: "Weekly limit reached",
  beforeReset: "before the reset",
  weeklyDot: "Weekly lockout",
  fiveHourDot: "5-hour lockout",
  otherDot: "Lockout, limit not named",
  missingKey: "No readings",
  noWeeks: "No weekly readings in this range.",
  weekOf: "Week from",
  weekUsed: "Used, at the last reading",
  reached: "Weekly limit reached",
  yes: "yes, time not recorded",
  no: "no",
  soFar: "so far",
  sources: "Sources",
  models: "Output tokens by model",
  repos: "Output tokens by repository",
  noRequests: "No requests in this range.",
  seeAll: "See all",
  weeksSpan: "Weeks",
  lockoutsSpan: "lockouts",
} as const;

/** What the "i" beside each view's heading explains (D-091). */
const EXPLAIN = {
  used: [
    "The percentage is the last one Claude Code's status line reported for the weekly window. Use after that reading isn't seen, so it is a lower bound.",
  ],
  average: [
    "The earlier weeks in the chosen range that ran to their reset, each at its last reading. There is none until there are two such weeks.",
  ],
  reached: [
    "A week counts as having reached the weekly limit when a reading was at 100% or a weekly limit hit was recorded.",
  ],
  now: [
    "The marks are where earlier weeks ended, named by their first day. Select one to read about it.",
    `The water is your average week, and changes with the range. Until there are two such weeks, the water is this week. At most the latest ${COLUMN_WEEKS} weeks are marked; the average has them all.`,
  ],
  week: [
    "The thick line joins this week's readings. The usual week is made of your earlier weeks in the chosen range: at each point of the week, the last reading each had reached by then. The thin line is the middle one, and the band holds the middle half.",
    `A week with no reading yet by some point isn't counted there, so the band can step down where one joins it. One whose first reading is 0% is counted from its start: use only rises within a week, so it was 0% until then. A window replaced before its reset is counted only until then. The band is drawn where at least ${USUAL_WEEKS} weeks are.`,
    "It shows what earlier weeks did, and says nothing about how this week will end.",
  ],
  past: [
    "Each basin is one weekly window, filled to its last reading, a lower bound. The fuller it is, the darker its blue. Select one to read about it.",
    "A window can be replaced by a new one before its reset. Both are shown, so two can start in the same week.",
    "There are two limits. The weekly limit is what fills a basin; reaching it locks you out until the week resets. The 5-hour limit is separate: reaching it locks you out until that 5-hour window resets, and says nothing about the week.",
    "The time a week's limit was reached is its first reading at 100% or its first weekly limit hit, whichever came first. It may have been reached earlier, between readings.",
    "A lockout is counted in the week of its first limit hit. One that hit both limits counts as weekly.",
  ],
} as const;

/**
 * Writes a length as a percentage for CSS.
 * @param value - Percent.
 * @returns At most two decimals, then `%`.
 */
export function pct(value: number): string {
  return `${String(Math.round(value * 100) / 100)}%`;
}

/**
 * Writes an average or a median of percentages, whole: the readings behind it mostly are.
 * @param value - Percent, unrounded; this is the only place it is rounded.
 * @returns E.g. `67%`.
 */
function whole(value: number): string {
  return `${String(Math.round(value))}%`;
}

/**
 * The top of a percentage scale: 100, or the next ten above a higher reading, which is drawn as
 * recorded (D-068).
 * @param values - Every value the scale has to hold.
 * @returns The top, at least 100.
 */
export function scaleTop(values: readonly number[]): number {
  return Math.max(100, Math.ceil(Math.max(0, ...values) / 10) * 10);
}

/**
 * Moves points on a line apart: each to at least a gap past the one before it, and back from the end
 * when that pushes the last ones out.
 * @param wanted - Where each belongs, ascending.
 * @param gap - The least distance between two.
 * @param first - The least the first may be.
 * @param last - The most the last may be.
 * @returns Where each one goes, in the same order.
 */
export function spread(
  wanted: readonly number[],
  gap: number,
  first: number,
  last: number,
): number[] {
  const placed: number[] = [];
  for (const at of wanted) {
    placed.push(Math.max(at, (placed.at(-1) ?? first - gap) + gap));
  }
  let limit = last;
  for (let i = placed.length - 1; i >= 0; i -= 1) {
    placed[i] = Math.min(placed[i] as number, limit);
    limit = (placed[i] as number) - gap;
  }
  return placed;
}

/**
 * Moves the column's labels apart. The first keeps clear of the name written above the top line.
 * @param wanted - Where each label belongs, in pixels, top to bottom.
 * @param height - The lowest a label may sit.
 * @returns Where each one goes, in the same order.
 */
export function spreadLabels(wanted: readonly number[], height: number): number[] {
  return spread(wanted, LABEL_GAP, LABEL_EDGE, height);
}

/** One place in the Past weeks row: a week, or a stretch of seven days no reading covers. */
export interface WeekSlot {
  /** When the seven days begin, ISO-8601 UTC. */
  readonly startUtc: string;
  /** The week; null when nothing was read in it. */
  readonly week: OverviewWeek | null;
}

/**
 * Lays the weeks out in time, with a place for each week nothing was read in, so a gap in the
 * readings is seen as one.
 * @param weeks - Weekly windows, oldest first.
 * @param nowUtc - The page's time; the weeks since the last window are gaps too.
 * @returns The places, oldest first; empty for no weeks.
 */
export function weekSlots(weeks: readonly OverviewWeek[], nowUtc: string): WeekSlot[] {
  const slots: WeekSlot[] = [];
  let end: number | null = null;
  /**
   * Adds a place for each whole week between the last window and an instant.
   * @param until - Milliseconds; where the next window starts.
   */
  const fill = (until: number): void => {
    // Rounded, so a reset moved by hours isn't a missing week.
    const missing = end === null ? 0 : Math.round((until - end) / WEEK_MS);
    for (let i = 0; i < missing; i += 1) {
      const start = new Date((end as number) + i * WEEK_MS).toISOString();
      slots.push({ startUtc: start, week: null });
    }
  };
  for (const week of weeks) {
    fill(Date.parse(week.startUtc));
    slots.push({ startUtc: week.startUtc, week });
    end = Date.parse(week.resetAtUtc);
  }
  const now = Date.parse(nowUtc);
  if (end !== null && now >= end) {
    // The week now running counts as a whole one, however little of it has passed.
    fill(end + (Math.floor((now - end) / WEEK_MS) + 1) * WEEK_MS);
  }
  return slots;
}

/** One number of a section, as its Sources list names it. */
export interface SourceEntry {
  /** What the number is, unescaped. */
  readonly name: string;
  /** The raw lines behind it. */
  readonly events: EventRef;
}

/**
 * Renders the foot of a section: the days it covers, and a closed list of its numbers, each opening
 * the log lines behind it. A reader sees every span and can trace every number (principles 4 and 5)
 * without either standing in the way of the picture (D-112).
 * @param span - What the section covers.
 * @param source - `status line` or `session logs`.
 * @param entries - Its numbers.
 * @param zone - Display zone.
 * @returns The foot and the panel the script fills.
 */
function sources(
  span: Span,
  source: "status line" | "session logs",
  entries: readonly SourceEntry[],
  zone: string,
): string {
  return `${sourcesFoot(span, source, entries, zone)}\n${EVENTS_PANEL}`;
}

/** The hidden panel the script fills with the events behind a selected element; one per section. */
export const EVENTS_PANEL = '<div class="nm-events" aria-live="polite" hidden></div>';

/**
 * Renders the foot alone, for a section with one per date range over a single panel.
 * @param span - What the section covers.
 * @param source - `status line` or `session logs`.
 * @param entries - Its numbers.
 * @param zone - Display zone.
 * @param attrs - More attributes for its element, already escaped, starting with a space.
 * @returns The closed Sources.
 */
export function sourcesFoot(
  span: Span,
  source: "status line" | "session logs",
  entries: readonly SourceEntry[],
  zone: string,
  attrs = "",
): string {
  return closedSources(shortSpan(span, zone), [sourceSpan(source, span, zone)], entries, attrs);
}

/**
 * Renders the closed list itself.
 * @param days - The days covered, as its label writes them, unescaped.
 * @param covers - The exact span of each source, unescaped.
 * @param entries - The numbers to list.
 * @param attrs - More attributes for its element, already escaped, starting with a space.
 * @returns The closed Sources.
 */
export function closedSources(
  days: string,
  covers: readonly string[],
  entries: readonly SourceEntry[],
  attrs = "",
): string {
  const items = entries
    .filter((entry) => entry.events.length > 0)
    .map(
      (entry) =>
        `<li><button type="button"${eventsAttr(entry.events)} data-label="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</button></li>`,
    );
  return [
    `<details class="nm-sources"${attrs}><summary>${escapeHtml(`${days} | ${OVERVIEW_LABELS.sources}`)}</summary>`,
    ...covers.map((span) => para(`Covers: ${span}`, "span")),
    ...(items.length === 0 ? [] : [`<ul>${items.join("")}</ul>`]),
    "</details>",
  ].join("\n");
}

/**
 * Writes a span as days; the exact one is in the same section's Sources.
 * @param span - The span.
 * @param zone - Display zone.
 * @returns E.g. `Nov 7 to Dec 30`, with years when they differ, one day alone, or `No data yet`.
 */
export function shortSpan(span: Span, zone: string): string {
  if (span.from === null || span.to === null) {
    return "No data yet";
  }
  const [from, to] = [span.from, span.to].map((iso) => ({
    day: formatDay(iso, zone),
    year: formatInstant(iso, zone).slice(0, 4),
  })) as [{ day: string; year: string }, { day: string; year: string }];
  if (from.year !== to.year) {
    return `${from.day}, ${from.year} to ${to.day}, ${to.year}`;
  }
  return from.day === to.day ? from.day : `${from.day} to ${to.day}`;
}

/**
 * Renders a view's heading and the lines under it. The numbers are in the summary above every view
 * (D-117).
 * @param id - The heading's `id`.
 * @param about - The view, for its explanation.
 * @param heading - The heading, unescaped.
 * @param under - Lines under it, unescaped.
 * @param explain - Further paragraphs behind the "i", unescaped.
 * @returns The heading.
 */
function viewHead(
  id: string,
  about: "now" | "week" | "past",
  heading: string,
  under: readonly string[] = [],
  explain: readonly string[] = [],
): string {
  const lines = under.map((line) => para(line, "nm-under"));
  const title = `<h3 id="${id}-h">${escapeHtml(heading)}${info(id, heading, [...EXPLAIN[about], ...explain])}</h3>`;
  return `<div class="nm-hero">${[title, ...lines].join("\n")}</div>`;
}

/**
 * Renders one view: a chart section like the other tabs', with its graphic running edge to edge.
 * @param view - Which button shows it.
 * @param input - The range and its weeks.
 * @param entries - The numbers its Sources list.
 * @param body - Its HTML.
 * @returns The section.
 */
function viewSection(
  view: "now" | "week" | "past",
  input: ViewInput,
  entries: readonly SourceEntry[],
  body: readonly string[],
): string {
  const id = `nm-${view}-${input.range.key}`;
  return [
    `<section class="panel nm-view nm-chart" id="${id}" data-view="${view}" aria-labelledby="${id}-h">`,
    ...body.filter((part) => part !== ""),
    sources(input.range.weeksSpan, "status line", entries, input.data.timeZone),
    "</section>",
  ].join("\n");
}

/**
 * Says what a week was, for the panel its label or basin opens.
 * @param week - The week.
 * @param zone - Display zone.
 * @returns One to three short sentences, unescaped.
 */
export function aboutWeek(week: OverviewWeek, zone: string): string {
  const name = week.open ? OVERVIEW_LABELS.thisWeek : `Week of ${formatDay(week.startUtc, zone)}`;
  const read =
    week.lastAtUtc === null
      ? ""
      : `, ${formatDay(week.lastAtUtc, zone)} ${formatInstant(week.lastAtUtc, zone).slice(-5)}`;
  return [
    `${name}: ${formatNumber(week.last, "percent")} used at the last reading${read}.`,
    ...(week.reachedLimit ? [`${reachedAt(week, zone) ?? OVERVIEW_LABELS.limitKey}.`] : []),
    ...(week.lockouts > 0 ? [`${lockoutWords(week)}.`] : []),
  ].join(" ");
}

/**
 * Says when a week's limit was reached. The time falls inside one week, so the weekday is enough.
 * @param week - The week.
 * @param zone - Display zone.
 * @returns E.g. `Weekly limit reached Wed 17:50, 2 d 21 h before the reset`; null when not dated.
 */
function reachedAt(week: OverviewWeek, zone: string): string | null {
  return week.reachedAtUtc === null
    ? null
    : `${OVERVIEW_LABELS.limitAt} ${formatWeekday(week.reachedAtUtc, zone)} ${formatInstant(week.reachedAtUtc, zone).slice(-5)}, ${formatNumber(week.reachedBeforeResetSeconds, "duration")} ${OVERVIEW_LABELS.beforeReset}`;
}

/**
 * Sorts a week's lockouts by the limit that caused them.
 * @param week - The week.
 * @returns The kinds it has, weekly first: the dot's class, how many, and their name.
 */
function lockoutKinds(
  week: OverviewWeek,
): { readonly dot: string; readonly count: number; readonly name: string }[] {
  return [
    { dot: "k-weekly", count: week.weeklyLockouts, name: "weekly" },
    { dot: "k-hours", count: week.fiveHourLockouts, name: "five-hour" },
    {
      dot: "k-other-limit",
      count: week.lockouts - week.weeklyLockouts - week.fiveHourLockouts,
      name: "other",
    },
  ].filter((kind) => kind.count > 0);
}

/**
 * Counts a week's lockouts in words.
 * @param week - The week, with at least one.
 * @returns E.g. `1 weekly lockout, 2 five-hour lockouts`.
 */
function lockoutWords(week: OverviewWeek): string {
  return lockoutKinds(week)
    .map(({ count, name }) => plural(count, `${name} lockout`, `${name} lockouts`))
    .join(", ");
}

/**
 * Writes the attributes that make a week answer a click, in words first (D-112).
 * @param week - The week.
 * @param zone - Display zone.
 * @returns The attributes: every raw line its sentences rest on, and the sentences.
 */
export function weekAttrs(week: OverviewWeek, zone: string): string {
  const events = mergeEvents(
    week.lastEvents,
    week.reachedLimit ? week.limitEvents : [],
    week.lockoutEvents,
  );
  return `${eventsAttr(events)} data-about="${escapeHtml(aboutWeek(week, zone))}"`;
}

/**
 * Renders a key of what the colors mean.
 * @param entries - Class and text; an empty class writes the text alone.
 * @returns The key; empty for no entries.
 */
export function key(entries: readonly (readonly [string, string])[]): string {
  const items = entries.map(
    ([name, text]) =>
      `<span>${name === "" ? "" : `<i class="${name}"></i>`}${escapeHtml(text)}</span>`,
  );
  return items.length === 0 ? "" : `<div class="legend">${items.join("")}</div>`;
}

/**
 * Renders the line at 100% with its name.
 * @param top - The scale's top.
 * @param name - Which limit it is, unescaped.
 * @returns The line, placed inside a graphic.
 */
export function limitLine(top: number, name: string = OVERVIEW_LABELS.limitLine): string {
  return `<div class="nm-limit" style="top:${pct(100 - (100 / top) * 100)}"><span>${escapeHtml(name)}</span></div>`;
}

/** What every view is drawn from. */
interface ViewInput {
  /** The range. */
  readonly range: OverviewRange;
  /** The whole report's data. */
  readonly data: HtmlReportData;
  /** The open weekly window; undefined when none is open. */
  readonly current: OverviewWeek | undefined;
  /** The range's other windows. */
  readonly earlier: readonly OverviewWeek[];
}

/**
 * Says how fresh the current week's level is and when it resets. Both fall inside one week, so the
 * weekday is enough.
 * @param week - The week.
 * @param zone - Display zone.
 * @returns The line, unescaped.
 */
export function readAt(week: Pick<OverviewWeek, "lastAtUtc" | "resetAtUtc">, zone: string): string {
  /**
   * Names a time within the week.
   * @param iso - The instant.
   * @returns E.g. `Wed 16:50`.
   */
  const at = (iso: string): string =>
    `${formatWeekday(iso, zone)} ${formatInstant(iso, zone).slice(-5)}`;
  const read = week.lastAtUtc === null ? "" : `As of ${at(week.lastAtUtc)}, resets `;
  return `${read === "" ? "Resets " : read}${at(week.resetAtUtc)}`;
}

/**
 * Says why there is no current week.
 * @param input - The range and its weeks.
 * @returns Where the last window ended, or that nothing was recorded; unescaped.
 */
function noCurrent(input: ViewInput): string {
  const last = input.earlier.at(-1);
  return last === undefined
    ? LABELS.noReadings
    : `${OVERVIEW_LABELS.noOpenWeek} ${OVERVIEW_LABELS.lastWindow} ${formatDay(last.resetAtUtc, input.data.timeZone)}.`;
}

/**
 * Finds the average week. One week's end isn't an average, and its own label already shows it.
 * @param range - The range.
 * @returns The average of two weeks or more; null without them.
 */
function averageOf(range: OverviewRange): OverviewRange["average"] {
  return range.average !== null && range.average.weeks > 1 ? range.average : null;
}

/**
 * Renders one number of a summary card, with its name and a line under it.
 * @param name - Its name, unescaped.
 * @param value - The number, unescaped; null for none.
 * @param under - The line, unescaped.
 * @param explain - The "i" beside its name, already HTML.
 * @param none - What stands in for a missing number, unescaped.
 * @returns The figure.
 */
export function statTile(
  name: string,
  value: string | null,
  under: string,
  explain = "",
  none: string = OVERVIEW_LABELS.none,
): string {
  const number =
    value === null
      ? `<p class="nm-big nm-big-none">${escapeHtml(none)}</p>`
      : `<p class="nm-big">${escapeHtml(value)}</p>`;
  return `<div class="nm-stat"><h3>${escapeHtml(name)}${explain}</h3>${number}${para(under, "nm-under")}</div>`;
}

/**
 * Marks an element as one range's own. Only the widest one shows until the script applies the chosen
 * range, so a page without the script states everything recorded once.
 * @param range - The range.
 * @returns The attributes.
 */
export function onlyIn(range: OverviewRange["key"]): string {
  return ` data-ranges="${range}"${range === "all" ? "" : " hidden"}`;
}

/**
 * Renders the summary: the range's four numbers in one card, above whichever view is chosen (D-117).
 * @param input - The range and its weeks.
 * @returns The section.
 */
function renderSummary(input: ViewInput): string {
  const { range, data, current } = input;
  const zone = data.timeZone;
  const id = `nm-summary-${range.key}`;
  const average = averageOf(range);
  const full = range.weeks.filter((w) => w.reachedLimit);
  /**
   * Renders one number with its name and a line under it.
   * @param name - Its name, unescaped.
   * @param value - The number, unescaped; null for none.
   * @param under - The line, unescaped.
   * @param about - Its explanation, if it has one.
   * @returns The figure.
   */
  const stat = (
    name: string,
    value: string | null,
    under: string,
    about?: "used" | "average" | "reached",
  ): string =>
    statTile(
      name,
      value,
      under,
      about === undefined ? "" : info(`${id}-${about}`, name, EXPLAIN[about]),
      about === "used" ? OVERVIEW_LABELS.noReading : OVERVIEW_LABELS.none,
    );
  const [weeks, logs] = [range.weeksSpan, range.logsSpan].map((span) => shortSpan(span, zone));
  // Lockouts go back further than readings in the longest range, so the label then says both.
  const days =
    weeks === logs
      ? (weeks as string)
      : `${OVERVIEW_LABELS.weeksSpan} ${String(weeks)}, ${OVERVIEW_LABELS.lockoutsSpan} ${String(logs)}`;
  return [
    `<section class="panel nm-summary nm-chart" id="${id}" aria-label="${escapeHtml(`${OVERVIEW_LABELS.summary}, ${rangeName(range.key)}`)}">`,
    '<div class="nm-stats">',
    stat(
      OVERVIEW_LABELS.usedHeading,
      current === undefined ? null : formatNumber(current.last, "percent"),
      current === undefined ? noCurrent(input) : readAt(current, zone),
      "used",
    ),
    stat(
      OVERVIEW_LABELS.average,
      average === null ? null : whole(average.used),
      average === null
        ? OVERVIEW_LABELS.needsTwo
        : plural(average.weeks, "earlier week", "earlier weeks"),
      "average",
    ),
    stat(
      OVERVIEW_LABELS.reachedHeading,
      range.weeks.length === 0 ? null : `${String(full.length)} of ${String(range.weeks.length)}`,
      range.weeks.length === 0
        ? OVERVIEW_LABELS.noWeeks
        : current === undefined
          ? plural(range.weeks.length, "week", "weeks")
          : OVERVIEW_LABELS.thisIncluded,
      "reached",
    ),
    stat(
      HTML_LABELS.lockoutElapsed,
      // Without a log nothing is known about lockouts, which isn't the same as none.
      range.logsSpan.from === null ? null : formatNumber(range.lockoutSeconds, "duration"),
      range.logsSpan.from === null
        ? OVERVIEW_LABELS.noRequests
        : `across ${plural(range.lockouts, "lockout", "lockouts")}`,
    ),
    "</div>",
    closedSources(
      days,
      [
        sourceSpan("status line", range.weeksSpan, zone),
        sourceSpan("session logs", range.logsSpan, zone),
      ],
      [
        { name: OVERVIEW_LABELS.lastSource, events: current?.lastEvents ?? [] },
        {
          name: `Average of ${plural(average?.weeks ?? 0, "earlier week", "earlier weeks")}`,
          events: average?.events ?? [],
        },
        {
          name: OVERVIEW_LABELS.reachedSource,
          events: mergeEvents(...range.weeks.map((w) => w.limitEvents)),
        },
        { name: HTML_LABELS.lockoutElapsed, events: range.lockoutEvents },
      ],
    ),
    EVENTS_PANEL,
    "</section>",
  ].join("\n");
}

/**
 * Renders the Now view: a measuring column standing in the average week, with a notch where each
 * earlier week ended. One water only (D-113), which carries its number as each line does; this
 * week's is in the summary and isn't repeated in the picture (D-115).
 * @param input - The range and its weeks.
 * @returns The section.
 */
function renderNow(input: ViewInput): string {
  const { range, data, current } = input;
  const zone = data.timeZone;
  const id = `nm-now-${range.key}`;
  const marked = input.earlier.slice(-COLUMN_WEEKS);
  const now = current?.last ?? null;
  const top = scaleTop([now ?? 0, ...marked.map((w) => w.last ?? 0)]);
  // Highest first, dealt to the two sides in turn, so neighbours in height rarely share a side.
  const byLevel = [...marked].sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
  const sides = (["left", "right"] as const).map((side, n) => {
    const weeks = byLevel.filter((_, i) => i % 2 === n);
    const wanted = weeks.map((w) => COLUMN_HEIGHT * (1 - (w.last ?? 0) / top));
    const placed = spreadLabels(wanted, COLUMN_HEIGHT - LABEL_EDGE);
    const labels = weeks.map((w, i) => {
      const name = `<span>${escapeHtml(formatDay(w.startUtc, zone))}</span>`;
      const value = `<strong>${escapeHtml(formatNumber(w.last, "percent"))}</strong>`;
      return `<span class="nm-notch nm-notch-${side}" style="top:${String(Math.round(placed[i] as number))}px"${weekAttrs(w, zone)}>${side === "left" ? `${name} ${value}` : `${value} ${name}`}</span>`;
    });
    // Each lead runs from the column's edge at the true height out to where its label had room.
    const leads = weeks.map((w, i) => {
      const [y, label] = [wanted[i] as number, placed[i] as number].map((v) =>
        String(Math.round(v)),
      ) as [string, string];
      const d = n === 0 ? `M56 ${y}H40L0 ${label}` : `M140 ${y}H156L196 ${label}`;
      return `<path d="${d}"/>`;
    });
    return { labels, leads };
  });
  const rules = Array.from({ length: top / 5 - 1 }, (_, i) => (i + 1) * 5).map((v) => {
    const long = v % 25 === 0;
    const line = `<i class="nm-rule${long ? " nm-long" : ""}" style="bottom:${pct((v / top) * 100)}"></i>`;
    return long && v < 100
      ? `${line}<b class="nm-rule-n" style="bottom:${pct((v / top) * 100)}">${String(v)}</b>`
      : line;
  });
  const average = averageOf(range);
  // Until there is an average, the water is this week.
  const water = average?.used ?? now;
  const height = pct(((water ?? 0) / top) * 100);
  // Drawn once as the water settles, then gone (D-111): decoration, so hidden from screen readers.
  const wave = `<svg class="nm-ripple" aria-hidden="true" width="2880" height="40" viewBox="0 0 2880 40"><path d="M0 6${" q30 -6 60 0 t60 0".repeat(24)}"/><path d="M0 22${" q30 -6 60 0 t60 0".repeat(24)}"/></svg>`;
  // In the water, under its surface. Water too shallow to hold it has it standing on top instead.
  const shallow = COLUMN_HEIGHT * ((water ?? 0) / top) < FIGURE_HEIGHT;
  const averageFigure =
    average === null
      ? ""
      : `<div class="nm-average nm-late${shallow ? " nm-low" : ""}" style="${shallow ? `bottom:${height}` : `top:${pct(100 - (average.used / top) * 100)}`}"><span>${escapeHtml(OVERVIEW_LABELS.average)}</span><strong>${escapeHtml(whole(average.used))}</strong></div>`;
  const graphic = [
    `<div class="nm-graphic nm-column" style="height:${String(COLUMN_HEIGHT)}px">`,
    water === null ? "" : `<div class="nm-water nm-level" style="height:${height}">${wave}</div>`,
    averageFigure,
    limitLine(top),
    // The tint goes under the marks, or it would wash out the numbers below the surface.
    `<div class="nm-staff">${water === null ? "" : `<div class="nm-wet nm-level" style="height:${height}"></div>`}${rules.join("")}</div>`,
    `<svg class="nm-leads nm-late" aria-hidden="true" viewBox="0 0 196 ${String(COLUMN_HEIGHT)}" preserveAspectRatio="none">${sides.flatMap((s) => s.leads).join("")}</svg>`,
    `<div class="nm-late">${sides.flatMap((s) => s.labels).join("\n")}</div>`,
    "</div>",
  ]
    .filter((part) => part !== "")
    .join("\n");
  const entries = [
    // This week is drawn only as the water, until there is an average to draw.
    {
      name: OVERVIEW_LABELS.lastSource,
      events: average === null ? (current?.lastEvents ?? []) : [],
    },
    {
      name: `Average of ${plural(average?.weeks ?? 0, "earlier week", "earlier weeks")}`,
      events: average?.events ?? [],
    },
  ];
  return viewSection("now", input, entries, [
    viewHead(
      id,
      "now",
      OVERVIEW_LABELS.nowHeading,
      range.weeks.length === 0 ? [OVERVIEW_LABELS.noWeeks] : [],
    ),
    range.weeks.length === 0 ? "" : graphic,
    // A phone has labels on both sides of the column and no room for the name in the water.
    average === null
      ? water === null
        ? ""
        : key([["k-fill", OVERVIEW_LABELS.thisWeek]])
      : `<div class="nm-water-key">${key([["k-fill", OVERVIEW_LABELS.average]])}</div>`,
  ]);
}

/** One calendar day, or the part of one, that falls in a weekly window. */
export interface DayPart {
  /** When the part starts, ISO-8601 UTC. */
  readonly fromUtc: string;
  /** Where it starts, percent of the week. */
  readonly left: number;
  /** How much of the week it takes, percent. */
  readonly width: number;
}

/**
 * Cuts a weekly window at each local midnight. A window resets at any hour, so its first and last
 * day are usually parts of the same weekday.
 * @param start - The window's start, milliseconds.
 * @param zone - Display zone.
 * @returns The parts, in order: seven for a window starting at midnight, otherwise eight.
 */
export function dayParts(start: number, zone: string): DayPart[] {
  /**
   * Reads the time since local midnight.
   * @param at - Milliseconds.
   * @returns Milliseconds, to the minute.
   */
  const sinceMidnight = (at: number): number => {
    const time = formatInstant(new Date(at).toISOString(), zone).slice(-5);
    return (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000;
  };
  const cuts = [start];
  let next = start + DAY_MS - sinceMidnight(start);
  while (next < start + WEEK_MS) {
    // A day the clocks change on isn't 24 hours, so pull the guess back to the midnight nearest it.
    const past = sinceMidnight(next);
    next += past < DAY_MS / 2 ? -past : DAY_MS - past;
    cuts.push(next);
    next += DAY_MS;
  }
  return cuts.map((cut, i) => ({
    fromUtc: new Date(cut).toISOString(),
    left: ((cut - start) / WEEK_MS) * 100,
    width: (((cuts[i + 1] ?? start + WEEK_MS) - cut) / WEEK_MS) * 100,
  }));
}

/** One point of a drawn line: percent across and down the graphic. */
interface Point {
  /** Across, 0 to 1000. */
  readonly x: number;
  /** Down, 0 to 100. */
  readonly y: number;
}

/**
 * Writes points as an SVG path.
 * @param points - In drawing order.
 * @returns `M x y L x y ...`, or "" for none.
 */
function path(points: readonly Point[]): string {
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(2)}`)
    .join(" ");
}

/**
 * Drops the readings inside a run of equal ones, which add nothing to a line: a week can have
 * thousands, and the ends of each run draw the same shape.
 * @param series - The week's series; undefined when none was loaded.
 * @returns Its counted readings, without the inner ones; stale readings aren't on the line (D-089).
 */
export function runEnds(series: WindowSeries | undefined): WindowSeries["points"] {
  const points = (series?.points ?? []).filter((p) => !p.stale);
  return points.filter((p, i) => p.used !== points[i - 1]?.used || p.used !== points[i + 1]?.used);
}

/**
 * Renders the This week view: the current week's readings over the earlier weeks' middle half.
 * @param input - The range and its weeks.
 * @returns The section.
 */
function renderWeek(input: ViewInput): string {
  const { range, data, current } = input;
  const zone = data.timeZone;
  const id = `nm-week-${range.key}`;
  const band = range.usual.filter((p) => p.weeks >= USUAL_WEEKS);
  const usualNow =
    range.usualNow !== null && range.usualNow.weeks >= USUAL_WEEKS ? range.usualNow : null;
  const points = runEnds(
    data.series.find((s) => s.window === "seven_day" && s.resetAtUtc === current?.resetAtUtc),
  );
  const top = scaleTop([...points.map((p) => p.used), ...band.map((p) => p.high)]);
  // With no open week, the band still has a shape to show, laid out from the last week's start.
  const start = Date.parse((current ?? input.earlier.at(-1))?.startUtc ?? data.generatedAtUtc);
  /**
   * Places a value on the graphic.
   * @param elapsedMs - Milliseconds into the week.
   * @param used - Percent.
   * @returns The point.
   */
  const place = (elapsedMs: number, used: number): Point => ({
    x: (elapsedMs / WEEK_MS) * 1000,
    y: 100 - (used / top) * 100,
  });
  const line = points.map((p) => place(Date.parse(p.atUtc) - start, p.used));
  const end = line.at(-1);
  const upper = band.map((p) => place(p.elapsedSeconds * 1000, p.high));
  const lower = band.map((p) => place(p.elapsedSeconds * 1000, p.low)).reverse();
  const middle = band.map((p) => place(p.elapsedSeconds * 1000, p.middle));
  const days = dayParts(start, zone);
  const svg =
    '<svg class="nm-lines" aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">';
  const graphic = [
    '<div class="nm-graphic nm-week">',
    ...days.slice(1).map((day) => `<div class="nm-midnight" style="left:${pct(day.left)}"></div>`),
    limitLine(top),
    `<div class="nm-half" style="top:${pct(100 - (50 / top) * 100)}"><span>50%</span></div>`,
    band.length === 0
      ? ""
      : `${svg}<g class="nm-fade"><path class="nm-band" d="${path([...upper, ...lower])} Z"/><path class="nm-middle" d="${path(middle)}"/></g></svg>`,
    line.length === 0
      ? ""
      : `${svg.replace("nm-lines", "nm-lines nm-wipe")}<path class="nm-now-line" d="${path(line)}"/></svg>`,
    end === undefined || current === undefined
      ? ""
      : `<span class="nm-tip nm-late" style="left:${pct(end.x / 10)};top:${pct(end.y)}"><i></i><b class="${end.x > 850 ? "nm-tip-left" : end.x < 150 ? "nm-tip-right" : ""}">${escapeHtml(OVERVIEW_LABELS.thisWeek)}</b></span>`,
    "</div>",
    // A sliver of a day has no room for its name; its line is still there.
    `<div class="nm-days">${days.map((day) => `<span style="width:${pct(day.width)}">${day.width < 6 ? "" : escapeHtml(formatWeekday(day.fromUtc, zone))}</span>`).join("")}</div>`,
  ]
    .filter((part) => part !== "")
    .join("\n");
  const under =
    usualNow === null
      ? `Your usual week needs ${String(USUAL_WEEKS)} earlier weeks; this range has ${String(range.usualNow?.weeks ?? 0)}.`
      : `Usually ${whole(usualNow.middle)} by now`;
  const head = viewHead(id, "week", OVERVIEW_LABELS.weekHeading, [
    current === undefined ? noCurrent(input) : under,
  ]);
  const entries = [
    { name: OVERVIEW_LABELS.lastSource, events: current?.lastEvents ?? [] },
    { name: OVERVIEW_LABELS.usualSource, events: usualNow?.events ?? [] },
    { name: OVERVIEW_LABELS.lineSource, events: points.map((p) => p.event) },
  ];
  const drawn = line.length > 0 || band.length > 0;
  return viewSection("week", input, entries, [
    head,
    drawn ? graphic : "",
    drawn
      ? key([
          ...(line.length > 0 ? ([["k-now", OVERVIEW_LABELS.thisWeek]] as const) : []),
          ...(band.length > 0
            ? ([
                ["k-middle", OVERVIEW_LABELS.usualKey],
                ["k-band", OVERVIEW_LABELS.usualBand],
              ] as const)
            : []),
        ])
      : "",
  ]);
}

/**
 * Renders one basin: a week filled to its last reading, or a hatched one for a week without any.
 * @param slot - The week's place.
 * @param index - Its position, which staggers the filling.
 * @param count - How many there are.
 * @param top - The scale's top.
 * @param zone - Display zone.
 * @returns The basin.
 */
function basin(slot: WeekSlot, index: number, count: number, top: number, zone: string): string {
  const day = formatDay(slot.startUtc, zone);
  const { week } = slot;
  if (week === null) {
    return `<div class="nm-basin"><div class="nm-pool nm-missing" title="${escapeHtml(`${day}: ${OVERVIEW_LABELS.missingKey}`)}"></div><span class="nm-base">${escapeHtml(day)}</span><span class="nm-dots"></span></div>`;
  }
  const lockouts = lockoutWords(week);
  const marks = lockoutKinds(week).map(({ dot, count }) =>
    week.lockouts > MAX_DOTS
      ? `<i class="${dot}"></i>${String(count)}`
      : `<i class="${dot}"></i>`.repeat(count),
  );
  const dots =
    week.lockouts === 0
      ? '<span class="nm-dots"></span>'
      : `<span class="nm-dots" title="${escapeHtml(lockouts)}">${marks.join("")}<span class="sr-only">${escapeHtml(lockouts)}</span></span>`;
  const filled = pct(((week.last ?? 0) / top) * 100);
  // Too shallow to hold its number, which then stands on the water instead of in it.
  const low = (week.last ?? 0) / top < 0.15;
  // White reads on the darker half of the scale only.
  const pale = (week.last ?? 0) < PALE;
  // The whole row fills within half a second of starting, however many weeks it has.
  const delay = ((index / count) * 0.5).toFixed(2);
  return [
    `<div class="nm-basin${week.open ? " nm-current" : ""}"${weekAttrs(week, zone)}>`,
    `<div class="nm-pool">`,
    `<div class="nm-fill nm-rise" style="--level:${pct(Math.min(100, week.last ?? 0))};height:${filled};animation-delay:${delay}s"></div>`,
    `<strong${low ? ` class="nm-low" style="bottom:calc(${filled} + 8px)"` : pale ? ' class="nm-on-light"' : ""}>${escapeHtml(formatNumber(week.last, "percent"))}</strong></div>`,
    `<span class="nm-base">${escapeHtml(week.open ? OVERVIEW_LABELS.thisWeek : day)}</span>${dots}</div>`,
  ].join("");
}

/**
 * Says how far back each kind of number goes, where a reader would wonder why the weeks stop.
 * @param data - The whole report's data.
 * @returns One sentence, unescaped; none until both sources have data.
 */
function startsAt(data: HtmlReportData): string[] {
  const [logs, status] = (["session_logs", "status_line"] as const).map(
    (source) => coverageOf(data, source).from,
  );
  if (logs === null || logs === undefined || status === null || status === undefined) {
    return [];
  }
  /**
   * Writes a full date.
   * @param iso - The instant.
   * @returns `YYYY-MM-DD`.
   */
  const day = (iso: string): string => formatInstant(iso, data.timeZone).slice(0, 10);
  return [
    `Weekly usage is known from ${day(status)}, when Nilometer first recorded Claude Code's status line. Tokens and lockouts go back to ${day(logs)}, the oldest session log it read.`,
  ];
}

/**
 * Renders the Past weeks view: a basin per week, and the same weeks as a table.
 * @param input - The range and its weeks.
 * @returns The section.
 */
function renderPast(input: ViewInput): string {
  const { range, data } = input;
  const zone = data.timeZone;
  const id = `nm-past-${range.key}`;
  const { weeks } = range;
  const full = weeks.filter((w) => w.reachedLimit);
  const slots = weekSlots(weeks, data.generatedAtUtc);
  const top = scaleTop(weeks.map((w) => w.last ?? 0));
  const rows = [...weeks].reverse().map((w): Row => {
    const start = formatInstant(w.startUtc, zone);
    return {
      name: `${OVERVIEW_LABELS.weekOf} ${start}`,
      cells: [
        textCell(w.open ? `${start}, ${OVERVIEW_LABELS.soFar}` : start),
        numberCell(formatNumber(w.last, "percent"), w.lastEvents),
        textCell(formatInstant(w.lastAtUtc, zone)),
        w.reachedAtUtc === null
          ? textCell(w.reachedLimit ? OVERVIEW_LABELS.yes : OVERVIEW_LABELS.no)
          : numberCell(
              `${formatInstant(w.reachedAtUtc, zone)}, ${formatNumber(w.reachedBeforeResetSeconds, "duration")} ${OVERVIEW_LABELS.beforeReset}`,
              w.limitEvents,
            ),
        w.lockouts === 0 ? textCell("0") : numberCell(lockoutWords(w), w.lockoutEvents),
      ],
    };
  });
  const head = viewHead(
    id,
    "past",
    OVERVIEW_LABELS.past,
    weeks.length === 0
      ? [OVERVIEW_LABELS.noWeeks]
      : // The latest few; each week says its own when selected, and the table has them all.
        full
          .slice(-MAX_REACHED)
          .reverse()
          .map(
            (w) =>
              `${w.open ? OVERVIEW_LABELS.thisWeek : `Week of ${formatDay(w.startUtc, zone)}`}: ${reachedAt(w, zone) ?? OVERVIEW_LABELS.limitKey}`,
          ),
    startsAt(data),
  );
  const entries = [
    {
      name: OVERVIEW_LABELS.reachedSource,
      events: mergeEvents(...weeks.map((w) => w.limitEvents)),
    },
  ];
  if (weeks.length === 0) {
    return viewSection("past", input, entries, [head]);
  }
  const size = slots.length > 10 ? " nm-many" : slots.length > 5 ? "" : " nm-few";
  return viewSection("past", input, entries, [
    head,
    `<div class="nm-graphic nm-basins${size}" tabindex="0" role="group" aria-label="${escapeHtml(OVERVIEW_LABELS.past)}">${slots.map((slot, i) => basin(slot, i, slots.length, top, zone)).join("\n")}</div>`,
    key([
      ...(
        [
          ["k-weekly", OVERVIEW_LABELS.weeklyDot],
          ["k-hours", OVERVIEW_LABELS.fiveHourDot],
          ["k-other-limit", OVERVIEW_LABELS.otherDot],
        ] as const
      ).filter(([dot]) => weeks.some((w) => lockoutKinds(w).some((kind) => kind.dot === dot))),
      ...(slots.some((s) => s.week === null)
        ? ([["k-missing", OVERVIEW_LABELS.missingKey]] as const)
        : []),
    ]),
    // The range is in the caption, so each of the page's three has its own name.
    tableView(
      `${OVERVIEW_LABELS.past}, ${rangeName(range.key)}`,
      [
        OVERVIEW_LABELS.weekOf,
        OVERVIEW_LABELS.weekUsed,
        HTML_LABELS.time,
        OVERVIEW_LABELS.reached,
        LABELS.columns.lockouts,
      ],
      rows,
    ),
  ]);
}

/**
 * Names a range as its button does.
 * @param range - The range's key.
 * @returns The name.
 */
export function rangeName(range: OverviewRange["key"]): string {
  return {
    "4": OVERVIEW_LABELS.range4,
    "8": OVERVIEW_LABELS.range8,
    all: OVERVIEW_LABELS.rangeAll,
  }[range];
}

/** One small section beside the graphic: a tab's largest bars. */
interface SmallSection {
  /** The tab it opens. */
  readonly tab: string;
  /** Its heading, unescaped. */
  readonly heading: string;
  /** Its HTML. */
  readonly body: string;
  /** The numbers its Sources list. */
  readonly entries: readonly SourceEntry[];
  /** What its button to the tab says, unescaped. */
  readonly button: string;
}

/**
 * Renders a small section with a button to its tab.
 * @param range - The range.
 * @param section - The section's parts.
 * @param zone - Display zone.
 * @returns The section.
 */
function smallSection(range: OverviewRange, section: SmallSection, zone: string): string {
  const id = `nm-ov-${section.tab}-${range.key}`;
  return [
    `<section class="panel nm-small nm-chart" id="${id}" aria-labelledby="${id}-h">`,
    `<div class="panel-title"><h3 id="${id}-h">${escapeHtml(section.heading)}</h3>`,
    `<button type="button" class="nm-goto" data-goto="usage" aria-label="${escapeHtml(`${HTML_LABELS.openTab}: ${section.heading}`)}">${escapeHtml(section.button)}</button></div>`,
    section.body,
    sources(range.logsSpan, "session logs", section.entries, zone),
    "</section>",
  ].join("\n");
}

/**
 * Renders the largest few of a list as bars.
 * @param bars - Name, tokens and requests, largest first.
 * @returns The bars, the events behind each one drawn, and a button that counts the ones left out; a
 *   sentence when there are none.
 */
function tokenBars(
  bars: readonly (SourceEntry & { readonly tokens: number })[],
): Pick<SmallSection, "body" | "entries" | "button"> {
  const longest = bars[0]?.tokens ?? 0;
  if (bars.length === 0) {
    return { body: para(OVERVIEW_LABELS.noRequests), entries: [], button: HTML_LABELS.openTab };
  }
  const shown = bars.slice(0, TOP_BARS);
  const rows = shown.map((bar) => {
    const name = escapeHtml(bar.name);
    const value = escapeHtml(formatNumber(bar.tokens, "tokens"));
    // A range whose requests all have no output has nothing to scale against, so no bar.
    const width = longest === 0 ? 0 : (bar.tokens / longest) * 100;
    return `<div class="nm-token"><span title="${name}">${name}</span><b>${value}</b><i class="nm-wide" style="width:${pct(width)}"></i></div>`;
  });
  const button =
    bars.length > TOP_BARS
      ? `${OVERVIEW_LABELS.seeAll} ${String(bars.length)}`
      : HTML_LABELS.openTab;
  return { body: `<div class="nm-tokens">${rows.join("\n")}</div>`, entries: shown, button };
}

/**
 * Renders one date range: its numbers, then the three views with the tokens beside them.
 * @param range - The range.
 * @param data - The whole report's data.
 * @returns The range's block, hidden unless it is the one the page opens on.
 */
function renderRange(range: OverviewRange, data: HtmlReportData): string {
  const zone = data.timeZone;
  const input: ViewInput = {
    range,
    data,
    // With several open (resets seconds apart), the latest reset is the current one.
    current: range.weeks.filter((w) => w.open).at(-1),
    earlier: range.weeks.filter((w) => !w.open),
  };
  const small: SmallSection[] = [
    {
      tab: "models",
      heading: OVERVIEW_LABELS.models,
      ...tokenBars(
        range.models.map((m) => ({ name: m.model, tokens: m.outputTokens, events: m.events })),
      ),
    },
    {
      tab: "repos",
      heading: OVERVIEW_LABELS.repos,
      ...tokenBars(
        range.repos.map((r) => ({
          name: repoName(r, data.home),
          tokens: r.outputTokens,
          events: r.events,
        })),
      ),
    },
  ];
  return [
    `<div class="nm-range" data-range="${range.key}"${range.key === FIRST_RANGE ? "" : " hidden"}>`,
    renderSummary(input),
    '<div class="nm-board">',
    '<div class="nm-main">',
    renderNow(input),
    renderWeek(input),
    renderPast(input),
    "</div>",
    `<div class="nm-smalls">\n${small.map((s) => smallSection(range, s, zone)).join("\n")}\n</div>`,
    "</div>",
    "</div>",
  ].join("\n");
}

/**
 * Renders a group of buttons of which one is pressed.
 * @param group - `view` or `range`: what the script changes.
 * @param label - The group's accessible name.
 * @param options - Each button's value and text.
 * @param first - The value pressed when the page opens.
 * @returns The group.
 */
export function buttons(
  group: "view" | "range",
  label: string,
  options: readonly (readonly [string, string])[],
  first: string,
): string {
  const items = options.map(
    ([value, text]) =>
      `<button type="button" data-pick="${group}" data-value="${value}" aria-pressed="${String(value === first)}">${escapeHtml(text)}</button>`,
  );
  return `<div class="nm-pick nm-pick-${group}" role="group" aria-label="${escapeHtml(label)}">${items.join("")}</div>`;
}

/**
 * Renders the Overview.
 *
 * Without the script the buttons are hidden and the three views of the opening range show one under
 * another; the other tabs hold everything recorded either way.
 * @param data - Report data.
 * @returns The tab's HTML, without the coverage section.
 * @see D-111
 */
export function renderOverview(data: HtmlReportData): string {
  return [
    '<div class="nm-ov" data-view="now">',
    '<div class="nm-picks">',
    buttons(
      "view",
      OVERVIEW_LABELS.viewsLabel,
      [
        ["now", OVERVIEW_LABELS.now],
        ["week", OVERVIEW_LABELS.week],
        ["past", OVERVIEW_LABELS.past],
      ],
      "now",
    ),
    buttons(
      "range",
      OVERVIEW_LABELS.rangesLabel,
      data.overview.map((range) => [range.key, rangeName(range.key)] as const),
      FIRST_RANGE,
    ),
    "</div>",
    ...data.overview.map((range) => renderRange(range, data)),
    "</div>",
  ].join("\n");
}

/**
 * The Overview's styles, placed after the page's own. `--pool` and `--pool-full` hold white text, so
 * they stay the same in both themes. Every animation runs once and ends on the plain drawing; none
 * runs for a reader who asked for reduced motion, or on paper.
 */
export const OVERVIEW_STYLE = `
:root { --pool: #2a5fa5; --pool-deep: #1c3f73; --pool-full: #a82040; --low: #b3cdec; --high: #12316a; --weekly: #12316a; --hours: #b8811f; --empty: #efe6d3; --band: #e2d3b2; --staff: #dcc48f; --staff-2: #c3a76a; }
@media (prefers-color-scheme: dark) {
  :root { --high: #2f66b8; --weekly: #8db4ee; --hours: #d8a94f; --empty: #232c45; --band: #4a4433; --staff: #b9a473; --staff-2: #9c8859; }
}
.nm-ov, .nm-range, .nm-main { display: grid; gap: 14px; min-width: 0; }
.nm-range[hidden] { display: none; }
.nm-picks { display: none; }
.nm-ov-on .nm-picks { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; }
.nm-pick { display: flex; gap: 2px; padding: 3px; background: var(--sunken); border-radius: 25px; }
@media (max-width: 520px) { .nm-pick, .nm-pick button { flex: 1 1 auto; } .nm-pick button { padding: 0 8px; } }
.nm-ov-on[data-view="now"] .nm-view:not([data-view="now"]),
.nm-ov-on[data-view="week"] .nm-view:not([data-view="week"]),
.nm-ov-on[data-view="past"] .nm-view:not([data-view="past"]) { display: none; }
/* On a wide screen the numbers, a graphic and the token lists fit without scrolling (D-117). */
.nm-board { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 14px; }
.nm-smalls { display: grid; gap: 14px; min-width: 0; }
.nm-small { align-content: start; padding-top: 12px; padding-bottom: 10px; }
.nm-small .panel-title { flex-wrap: nowrap; gap: 8px; }
.nm-small .nm-goto { flex: none; }
@media (max-width: 1000px) { .nm-board { grid-template-columns: minmax(0, 1fr); } .nm-smalls { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 720px) { .nm-smalls { grid-template-columns: minmax(0, 1fr); } }
.nm-view { gap: 10px; align-content: start; }
.nm-summary { padding: 12px 20px 10px; }
.nm-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px 24px; }
.nm-stat { display: grid; gap: 2px; align-content: start; }
.nm-stat + .nm-stat { border-left: 1px solid var(--grid); padding-left: 24px; }
.nm-stat h3 { min-height: 24px; line-height: 24px; font-size: 14px; color: var(--ink-2); }
.nm-stat .nm-info { height: 18px; line-height: 1; vertical-align: middle; }
.nm-stat .nm-under { font-size: 13.5px; line-height: 1.4; }
/* The second and fourth stand near the right edge on a narrow screen, so their text opens leftwards. */
@media (min-width: 601px) { .nm-stat .nm-info-text { max-width: 300px; } .nm-stat:nth-child(even) .nm-info-text { left: auto; right: 0; } }
@media (max-width: 860px) { .nm-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; } .nm-stat:nth-child(odd) { border-left: 0; padding-left: 0; } .nm-stat:nth-child(even) { padding-left: 16px; } }
.nm-hero { display: flex; flex-wrap: wrap; gap: 2px 28px; }
.nm-hero h3 { flex: 1 0 100%; }
.nm-big { font-size: clamp(30px, 8vw, 42px); line-height: 1.1; font-weight: 700; letter-spacing: -0.03em; white-space: nowrap; }
.nm-under { font-size: 14px; color: var(--ink-2); }
.nm-sources summary, .nm-events summary { cursor: pointer; font-size: 13px; color: var(--ink-2); }
.nm-sources[open] { display: grid; gap: 6px; }
.nm-sources ul { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 6px; }
.nm-sources button { font: inherit; font-size: 13px; color: var(--ink); background: var(--sunken); border: 0; border-radius: 6px; padding: 5px 10px; cursor: pointer; text-align: left; }
.nm-about { font-size: 15px; }
.nm-big-none { font-size: 24px; line-height: 1.9; white-space: normal; letter-spacing: -0.01em; color: var(--ink-2); }
.nm-graphic { position: relative; margin: 14px -20px 0; }
.nm-basins { margin-top: 4px; }
@media (max-width: 520px) { .nm-graphic, .nm-days { margin-left: -12px !important; margin-right: -12px !important; } }
.nm-limit, .nm-half { position: absolute; left: 0; right: 0; border-top: 1.5px dashed var(--ink-2); }
.nm-half { border-top: 1px solid var(--grid); }
.nm-limit span, .nm-half span { position: absolute; left: 20px; bottom: 3px; font-size: 12.5px; color: var(--ink-2); white-space: nowrap; }
.nm-column { --lead: 98px; border-bottom: 18px solid var(--pool-deep); box-sizing: content-box; overflow-x: clip; }
@media (max-width: 520px) { .nm-column { --lead: 62px; } }
.nm-water { position: absolute; left: 0; right: 0; bottom: 0; background: var(--pool); overflow: hidden; }
.nm-average { position: absolute; right: 20px; padding: 8px 0; display: grid; justify-items: end; color: #fff; font-size: 14px; line-height: 1.35; font-weight: 600; }
.nm-average strong { font-size: 28px; line-height: 1.1; font-weight: 700; letter-spacing: -0.02em; }
.nm-average.nm-low { color: var(--ink); }
.nm-water-key { display: none; }
@media (max-width: 720px) { .nm-average { display: none; } .nm-water-key { display: block; } }
.nm-staff { position: absolute; top: 0; bottom: 0; left: 50%; width: calc(var(--lead) * 1.184); transform: translateX(-50%); background: linear-gradient(to right, var(--staff) 77%, var(--staff-2) 77%); color: #13212a; }
.nm-rule { position: absolute; left: 0; width: 14%; border-top: 2px solid #13212a; }
.nm-rule.nm-long { width: 29%; }
.nm-rule-n { position: absolute; left: 36%; transform: translateY(50%); font-size: 15px; line-height: 1; font-weight: 650; }
.nm-wet { position: absolute; left: 0; right: 0; bottom: 0; background: rgb(136 178 226 / 0.88); border-top: 3px solid #fff; }
.nm-leads { position: absolute; top: 0; left: 50%; width: calc(var(--lead) * 2); height: 100%; transform: translateX(-50%); overflow: visible; pointer-events: none; }
.nm-leads path { fill: none; stroke: #13212a; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.nm-notch { position: absolute; transform: translateY(-50%); padding: 0 8px; font-size: 13.5px; line-height: 22px; border-radius: 4px; white-space: nowrap; background: var(--surface); color: var(--ink); }
.nm-notch-left { right: calc(50% + var(--lead)); }
.nm-notch-right { left: calc(50% + var(--lead)); }
@media (max-width: 520px) { .nm-notch { padding: 0 5px; font-size: 13px; } }
@media (prefers-color-scheme: dark) { .nm-leads path { stroke: #eef3f4; } }
.nm-ripple { position: absolute; left: 0; top: 8px; opacity: 0; }
.nm-ripple path { fill: none; stroke: #fff; stroke-width: 2; }
.nm-week { height: 240px; }
.nm-lines { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.nm-lines path { fill: none; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.nm-lines .nm-band { fill: var(--band); }
.nm-lines .nm-middle { stroke: var(--ink-2); stroke-width: 2.5; }
.nm-lines .nm-now-line { stroke: var(--water); stroke-width: 6; }
.nm-tip { position: absolute; width: 0; height: 0; }
.nm-tip i { position: absolute; left: -11px; top: -11px; width: 22px; height: 22px; border: 3px solid var(--surface); border-radius: 50%; background: var(--water); }
.nm-tip b { position: absolute; bottom: 17px; transform: translateX(-50%); padding: 2px 10px; border-radius: 6px; background: var(--pool); color: #fff; font-size: 14.5px; font-weight: 650; white-space: nowrap; }
.nm-tip b.nm-tip-left { transform: translateX(-88%); }
.nm-tip b.nm-tip-right { transform: translateX(-12%); }
.nm-days { display: flex; margin: -10px -20px 0; background: var(--pool-deep); color: #fff; font-size: 13.5px; }
.nm-midnight { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--grid); }
.nm-days span { box-sizing: border-box; min-height: 40px; overflow: hidden; padding: 9px 0 10px 6px; border-left: 1px solid rgb(255 255 255 / 0.35); }
.nm-days span:first-child { border-left: 0; }
.nm-basins { display: flex; gap: 4px; overflow-x: auto; }
.nm-basin { flex: 1 0 62px; min-width: 0; display: grid; }
.nm-pool { position: relative; height: 190px; background: var(--empty); }
.nm-basin[data-events]:focus-visible, .nm-basin.nm-sel { outline: 3px solid var(--ink); outline-offset: -3px; }
.nm-pool strong { position: absolute; left: 0; right: 0; bottom: 12px; text-align: center; font-size: 26px; line-height: 1; font-weight: 700; color: #fff; }
.nm-pool strong.nm-low { color: var(--ink); }
.nm-few .nm-pool strong { font-size: 40px; }
.nm-many .nm-pool strong { font-size: 19px; }
@media (max-width: 720px) { .nm-basins .nm-pool strong { font-size: 19px; } }
.nm-fill { position: absolute; left: 0; right: 0; bottom: 0; background: var(--pool); }
/* Deeper water is a darker blue: --level is the week's own percentage (D-116). */
.nm-basin .nm-fill { background: color-mix(in oklab, var(--high) var(--level), var(--low)); }
.nm-pool strong.nm-on-light { color: #1b2340; }
.nm-missing, .k-missing { background: repeating-linear-gradient(45deg, var(--empty) 0 5px, var(--surface) 5px 10px); }
.nm-base { padding: 9px 2px; text-align: center; font-size: 13px; line-height: 18px; white-space: nowrap; background: var(--staff); color: #1b2340; }
.nm-current .nm-base { background: var(--ink); color: var(--page); }
.nm-dots { display: flex; align-items: center; justify-content: center; gap: 4px; height: 28px; font-size: 13px; }
.nm-dots i, .legend .k-weekly, .legend .k-hours, .legend .k-other-limit { width: 11px; height: 11px; }
/* Told apart by shape as well as color. */
.k-weekly { background: var(--weekly); }
.k-hours { border-radius: 50%; background: var(--hours); }
.k-other-limit { border-radius: 50%; border: 2px solid var(--ink-2); }
.k-now { width: 22px; height: 5px; border-radius: 3px; background: var(--water); }
.k-middle { width: 22px; height: 2px; background: var(--ink-2); }
.k-band, .k-missing { width: 12px; height: 12px; border-radius: 2px; }
.k-band { background: var(--band); }
.nm-tokens { display: grid; gap: 10px; }
.nm-token { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; font-size: 14px; }
.nm-token span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm-token b { font-weight: 600; font-variant-numeric: tabular-nums; }
.nm-token i { grid-column: 1 / -1; height: 10px; min-width: 2px; background: var(--water); border-radius: 0 4px 4px 0; }
@media (prefers-reduced-motion: no-preference) {
  @media screen {
    .nm-ov-on .nm-rise { animation: nm-rise 1.1s cubic-bezier(.2, .8, .3, 1) backwards; }
    .nm-ov-on .nm-level { animation: nm-level .9s cubic-bezier(.2, .8, .3, 1) backwards; }
    .nm-ov-on .nm-late { animation: nm-fade .45s ease .9s backwards; }
    .nm-ov-on .nm-fade { animation: nm-fade .45s ease backwards; }
    .nm-ov-on .nm-wipe { animation: nm-wipe 1.2s ease-in-out backwards; }
    .nm-ov-on .nm-wide { animation: nm-wide .8s cubic-bezier(.2, .8, .3, 1) backwards; }
    .nm-ov-on .nm-ripple { animation: nm-ripple 4.5s ease-out; }
    .nm-ov-on .nm-moved .nm-rise, .nm-ov-on .nm-moved .nm-late, .nm-ov-on .nm-moved .nm-ripple { animation: none; }
  }
}
@keyframes nm-rise { from { height: 0; } }
@keyframes nm-level { from { height: var(--from, 0%); } }
@keyframes nm-wide { from { width: 0; } }
@keyframes nm-fade { from { opacity: 0; } }
@keyframes nm-wipe { from { clip-path: inset(-30px 100% -30px -30px); } to { clip-path: inset(-30px -30px -30px -30px); } }
@keyframes nm-ripple { 20% { opacity: .5; } 100% { opacity: 0; transform: translateX(-240px); } }
@media print {
  .nm-ov-on .nm-picks { display: none; }
  .nm-board { grid-template-columns: minmax(0, 1fr); }
  .nm-ov-on[data-view] .nm-range:not([hidden]) .nm-view[data-view] { display: grid; }
  .nm-graphic, .nm-days, .nm-token i, .legend i { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;

/**
 * The Overview's part of the page's script: its two groups of buttons. The choice is kept for the
 * browser tab, so the Refresh button's reload comes back to the same view; where a browser refuses
 * storage to a file, the page just opens on its first view.
 */
export const OVERVIEW_SCRIPT = `
if (typeof document !== "undefined") {
  (function () {
    var root = document.querySelector(".nm-ov");
    if (!root) { return; }
    /* Every tab with these buttons shares the choice (D-114). */
    Array.prototype.forEach.call(document.querySelectorAll(".nm-ov, .nm-win"), function (tab) { tab.classList.add("nm-ov-on"); });
    /* Shows what belongs to a range, where a tab draws its parts once for all of them. */
    function ranged(value) {
      Array.prototype.forEach.call(document.querySelectorAll("[data-ranges]"), function (part) {
        part.hidden = part.getAttribute("data-ranges").split(" ").indexOf(value) < 0;
      });
    }
    function pick(group, value) {
      Array.prototype.forEach.call(document.querySelectorAll('[data-pick="' + group + '"]'), function (b) {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-value") === value));
      });
      if (group === "view") {
        root.setAttribute("data-view", value);
        settle("");
      }
      if (group === "range") {
        /* The water moves from where it stood, and nothing else runs again (D-112, D-113). */
        var old = root.querySelector(".nm-range:not([hidden]) .nm-water");
        settle(old ? old.style.height : "0%");
        Array.prototype.forEach.call(root.querySelectorAll(".nm-range"), function (r) {
          r.hidden = r.getAttribute("data-range") !== value;
        });
        ranged(value);
      }
      latest();
    }
    /* Where the water starts from: "" for the opening rise from the bottom. */
    function settle(from) {
      Array.prototype.forEach.call(root.querySelectorAll(".nm-column"), function (column) {
        column.classList.toggle("nm-moved", from !== "");
        column.style.setProperty("--from", from === "" ? "0%" : from);
      });
    }
    /* A row of weeks wider than the screen opens at its newest end. */
    function latest() {
      Array.prototype.forEach.call(root.querySelectorAll(".nm-basins"), function (row) { row.scrollLeft = row.scrollWidth; });
    }
    document.addEventListener("click", function (e) {
      var button = e.target instanceof Element ? e.target.closest("[data-pick]") : null;
      if (!button) { return; }
      var group = button.getAttribute("data-pick"), value = button.getAttribute("data-value");
      pick(group, value);
      try { window.sessionStorage.setItem("nm-" + group, value); } catch (error) { /* Not kept, then. */ }
    });
    ranged("${FIRST_RANGE}");
    ["view", "range"].forEach(function (group) {
      var kept = null;
      try { kept = window.sessionStorage.getItem("nm-" + group); } catch (error) { /* Nothing kept. */ }
      if (kept === "now" || kept === "week" || kept === "past" || kept === "4" || kept === "8" || kept === "all") { pick(group, kept); }
    });
    latest();
  })();
}
`;
