/**
 * @file The HTML page's Interruptions tab, its upper part (D-119): the chosen date range's lockouts in
 * four numbers, and a timeline with one pin per lockout. Under the pins, a strip shows the weekly
 * window's level and, over it, each lockout at its true length.
 *
 * Implements README section Measurement Principles: nothing here is a projection (principle 2), every
 * number and pin lists its events (principle 4), and each section states its span (principle 5). What
 * happened during a lockout isn't observed, so a pin says only when it began, how long it ran to the
 * reset, and what the logs hold. The tables of everything recorded are in `html.ts`.
 */
import { formatDay, formatInstant, formatNumber, formatWeekday } from "./format.js";
import { afterReset, resumedText } from "./html-charts.js";
import type { HtmlReportData, LockoutBar, OverviewRange } from "./html-contract.js";
import {
  EVENTS_PANEL,
  FIRST_RANGE,
  OVERVIEW_LABELS,
  buttons,
  closedSources,
  key,
  onlyIn,
  pct,
  rangeName,
  runEnds,
  scaleTop,
  shortSpan,
  statTile,
} from "./html-overview.js";
import {
  HTML_LABELS,
  escapeHtml,
  eventsAttr,
  info,
  mergeEvents,
  para,
  periodText,
  sourceSpan,
} from "./html-parts.js";
import { lockoutHitsText, plural } from "./render.js";

/** The width a pin's label may need, percent of the timeline at its narrowest, by its kind. */
const LABEL_WIDTH = { dated: 13, plain: 10 } as const;

/** The most rows of labels; past that, the shortest lockouts of a crowd are pins without one. */
const MAX_ROWS = 8;

/** Lockouts a range may hold and still have room for the date in each label. */
const DATED = 10;

/** Height of a row of labels in pixels, with the date under the time and without it. */
const ROW = { dated: 40, plain: 25 } as const;

/** Height of the strip under the pins, pixels. */
const STRIP = 110;

/** A week in milliseconds. */
const WEEK_MS = 7 * 86_400_000;

/** The timeline's visible text, read by the banned-phrase guard like every label. */
export const LOCKOUT_LABELS = {
  weekly: "Weekly lockouts",
  fiveHour: "5-hour lockouts",
  longest: "Longest lockout",
  timeline: "When each lockout began",
  level: "Weekly window level",
  weeklyLimit: "Weekly limit",
  fiveHourLimit: "5-hour limit",
  noLimit: "The logs name no limit",
  noLogs: "No session logs yet",
  now: "Now",
} as const;

/** What the "i" beside the timeline's heading explains (D-091). */
const EXPLAIN = [
  "Each pin is one lockout, placed at its first limit hit and labeled with its length. The heights only keep the labels apart, and where many crowd together the shortest have no label. Select a pin to read about it.",
  "In the strip, the light area is the weekly window's level where it was read, and each colored bar is a lockout from its first limit hit to the reset, at its true length or as a thin line where that is too short to see.",
  "A lockout that hit both limits counts as weekly, because the weekly limit held longer.",
];

/** One pin's place. */
export interface PinRow {
  /** Its row, counted up from the strip; the label is on it. */
  readonly row: number;
  /** False when the crowd left no room for its label. */
  readonly labeled: boolean;
}

/**
 * Gives each pin a row so that no label covers another pin's line. A label runs to the right of its
 * line, so every pin that starts under it has to end below it: rows are dealt from the last pin back.
 * Where that needs too many rows, the shortest lockout of the crowd gives up its label.
 * @param at - Each pin's place, percent, ascending.
 * @param seconds - Each lockout's length.
 * @param width - The width a label may need, percent.
 * @returns A row for each, in the same order.
 */
export function pinRows(
  at: readonly number[],
  seconds: readonly number[],
  width: number,
): PinRow[] {
  const labeled = at.map(() => true);
  for (;;) {
    const rows = at.map(() => 0);
    let crowd: number[] | null = null;
    // Which pin each one had to clear, to walk down a crowd that grew too tall.
    const over: (number | null)[] = at.map(() => null);
    for (let i = at.length - 1; i >= 0 && crowd === null; i -= 1) {
      if (labeled[i] !== true) {
        continue;
      }
      for (let j = i + 1; j < at.length && (at[j] as number) < (at[i] as number) + width; j += 1) {
        if (labeled[j] === true && (rows[j] as number) >= (rows[i] as number)) {
          rows[i] = (rows[j] as number) + 1;
          over[i] = j;
        }
      }
      if ((rows[i] as number) >= MAX_ROWS) {
        crowd = [];
        for (let k: number | null = i; k !== null; k = over[k] as number | null) {
          crowd.push(k);
        }
      }
    }
    if (crowd === null) {
      return rows.map((row, i) => ({ row, labeled: labeled[i] === true }));
    }
    const shortest = crowd.reduce((a, b) =>
      (seconds[b] as number) < (seconds[a] as number) ? b : a,
    );
    labeled[shortest] = false;
  }
}

/**
 * Names the class that draws a lockout's shape, the Overview's own: a square or a circle.
 * @param bar - The lockout.
 * @returns The class.
 */
function markOf(bar: LockoutBar): string {
  return { seven_day: "k-weekly", five_hour: "k-hours", unknown: "k-other-limit" }[bar.limit];
}

/**
 * Says what a lockout was, for the panel its pin opens.
 * @param bar - The lockout.
 * @param zone - Display zone.
 * @returns A few short sentences, unescaped.
 */
function aboutLockout(bar: LockoutBar, zone: string): string {
  /**
   * Writes an instant with its weekday.
   * @param iso - The instant.
   * @returns E.g. `Wed Nov 25 17:50`.
   */
  const at = (iso: string): string =>
    `${formatWeekday(iso, zone)} ${formatDay(iso, zone)} ${formatInstant(iso, zone).slice(-5)}`;
  const limit = {
    seven_day: LOCKOUT_LABELS.weeklyLimit,
    five_hour: LOCKOUT_LABELS.fiveHourLimit,
    unknown: LOCKOUT_LABELS.noLimit,
  }[bar.limit];
  const hits = lockoutHitsText({
    hits: bar.hits,
    refused_requests: bar.refusedRequests,
    sessions: bar.sessions,
  });
  const after = afterReset(bar);
  return [
    `Locked out ${formatNumber(bar.seconds, "duration")}: ${at(bar.lockedFromUtc)} to ${at(bar.lockedUntilUtc)}.`,
    `${limit}.`,
    `${hits.charAt(0).toUpperCase()}${hits.slice(1)}.`,
    `${after.charAt(0).toUpperCase()}${after.slice(1)}.`,
    ...(bar.autoContinuations > 0 ? [`${resumedText(bar)}.`] : []),
    ...(bar.period === undefined ? [] : [`Plan: ${periodText(bar.period).join(", ")}.`]),
  ].join(" ");
}

/**
 * Renders the timeline.
 * @param data - Report data.
 * @param range - The date range.
 * @param bars - Its lockouts, in time order; at least one.
 * @param from - Where the timeline starts, ISO-8601 UTC.
 * @returns The graphic.
 */
function renderTimeline(
  data: HtmlReportData,
  range: OverviewRange,
  bars: readonly LockoutBar[],
  from: string,
): string {
  const zone = data.timeZone;
  const start = Date.parse(from);
  // A log dated after the page was made (a wrong clock) still gets a timeline, an hour long.
  const end = Math.max(Date.parse(data.generatedAtUtc), start + 3_600_000);
  /**
   * Places an instant on the timeline.
   * @param iso - The instant.
   * @returns Percent across, kept inside.
   */
  const across = (iso: string): number =>
    Math.min(100, Math.max(0, ((Date.parse(iso) - start) / (end - start)) * 100));
  const at = bars.map((bar) => across(bar.lockedFromUtc));
  const dated = bars.length <= DATED;
  const rows = pinRows(
    at,
    bars.map((bar) => bar.seconds),
    dated ? LABEL_WIDTH.dated : LABEL_WIDTH.plain,
  );
  const rowHeight = dated ? ROW.dated : ROW.plain;
  const highest = Math.max(...rows.map((r) => r.row));
  const pins = bars.map((bar, i) => {
    const { row, labeled } = rows[i] as PinRow;
    const left = pct(at[i] as number);
    // A pin without a label stands on the strip, under every labeled one.
    const top = labeled ? (highest - row) * rowHeight : (highest + 1) * rowHeight - 14;
    const long = formatNumber(bar.seconds, "duration");
    const day = `${formatWeekday(bar.lockedFromUtc, zone)} ${formatDay(bar.lockedFromUtc, zone)}`;
    const events = mergeEvents(bar.events, bar.nextRequestEvents, bar.autoContinuationEvents);
    const shape = markOf(bar);
    const words = labeled
      ? `<b>${escapeHtml(long)}</b>${dated ? `<span>${escapeHtml(day)}</span>` : ""}`
      : "";
    return [
      `<i class="nm-stem ${shape}" style="left:${left};top:${String(top + 12)}px"></i>`,
      `<i class="nm-length ${shape}" style="left:${left};width:${pct(across(bar.lockedUntilUtc) - (at[i] as number))}"></i>`,
      `<button type="button" class="nm-pin" style="left:${left};top:${String(top)}px"${eventsAttr(events)} data-tip aria-label="${escapeHtml(`${day}: ${long}`)}" data-about="${escapeHtml(aboutLockout(bar, zone))}"><i class="${shape}"></i>${words}</button>`,
    ].join("");
  });
  const resets = new Set(range.weeks.map((w) => w.resetAtUtc));
  const levels = data.series
    .filter((s) => s.window === "seven_day" && resets.has(s.resetAtUtc))
    .map((s) => runEnds(s).filter((p) => Date.parse(p.atUtc) >= start))
    .filter((points) => points.length > 0);
  const top = scaleTop(levels.flatMap((points) => points.map((p) => p.used)));
  const areas = levels.map((points) => {
    const line = points.map(
      (p) => `${(across(p.atUtc) * 10).toFixed(1)} ${(100 - (p.used / top) * 100).toFixed(1)}`,
    );
    // Readings a few minutes apart land on one point at this scale; one of them draws the same shape.
    const kept = line.filter((point, i) => point !== line[i - 1]);
    const [first, last] = [kept[0], kept.at(-1)].map((p) => (p as string).split(" ")[0]);
    return `M${String(first)} 100 L${kept.join(" L")} L${String(last)} 100 Z`;
  });
  // A date each week, or every second or fourth where that would crowd the dates.
  const weeks = (end - start) / WEEK_MS;
  const step = weeks <= 9 ? 1 : weeks <= 18 ? 2 : 4;
  const marks = Array.from({ length: Math.floor(weeks / step) + 1 }, (_, i) => ({
    left: ((i * step) / weeks) * 100,
    day: formatDay(new Date(start + i * step * WEEK_MS).toISOString(), zone),
  }));
  const height = (highest + 1) * rowHeight + STRIP;
  return [
    `<div class="nm-graphic nm-timeline" tabindex="0" role="group" aria-label="${escapeHtml(LOCKOUT_LABELS.timeline)}">`,
    `<div class="nm-timeline-in"><div class="nm-time" style="height:${String(height)}px">`,
    `<div class="nm-strip">${marks.map((m) => `<i class="nm-midnight" style="left:${pct(m.left)}"></i>`).join("")}`,
    areas.length === 0
      ? ""
      : `<svg class="nm-lines" aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none"><path d="${areas.join(" ")}"/></svg><div class="nm-limit" style="top:${pct(100 - (100 / top) * 100)}"><span>${escapeHtml(OVERVIEW_LABELS.limitLine)}</span></div>`,
    "</div>",
    ...pins,
    "</div>",
    `<div class="nm-dates" aria-hidden="true">${marks
      // The last date would run into "Now".
      .filter((m) => m.left < 92)
      .map((m) => `<span style="left:${pct(m.left)}">${escapeHtml(m.day)}</span>`)
      .join("")}<span style="left:100%">${escapeHtml(LOCKOUT_LABELS.now)}</span></div>`,
    "</div></div>",
  ].join("\n");
}

/**
 * Renders one date range: its numbers and its timeline.
 * @param data - Report data.
 * @param range - The range.
 * @returns The two sections, hidden unless the range shows without the script.
 */
function renderRange(data: HtmlReportData, range: OverviewRange): string {
  const zone = data.timeZone;
  const bars = range.lockoutBars.map((i) => data.lockouts[i] as LockoutBar);
  const { from } = range.logsSpan;
  // Without a log nothing is known about lockouts, which isn't the same as none.
  const known = from !== null;
  /**
   * Finds one limit's lockouts.
   * @param limit - The limit.
   * @returns Its count and time; none when the range has no lockout under it.
   */
  const under = (limit: LockoutBar["limit"]): LimitTotal =>
    range.lockoutLimits.find((l) => l.limit === limit) ?? { lockouts: 0, seconds: 0, events: [] };
  const [weekly, fiveHour, unnamed] = [under("seven_day"), under("five_hour"), under("unknown")];
  const longest = range.longestLockout === null ? undefined : data.lockouts[range.longestLockout];
  /**
   * Renders the count and time of one limit's lockouts.
   * @param name - Its name, unescaped.
   * @param total - Its count and time.
   * @returns The figure.
   */
  const limitTile = (name: string, total: LimitTotal): string =>
    statTile(
      name,
      known ? formatNumber(total.lockouts, "count") : null,
      known ? formatNumber(total.seconds, "duration") : LOCKOUT_LABELS.noLogs,
    );
  const others =
    unnamed.lockouts === 0
      ? ""
      : `, ${formatNumber(unnamed.lockouts, "count")} with no limit named`;
  const days = shortSpan(range.logsSpan, zone);
  const covers = sourceSpan("session logs", range.logsSpan, zone);
  const id = `nm-locked-${range.key}`;
  const summary = [
    `<section class="panel nm-summary nm-chart" id="${id}" aria-label="${escapeHtml(`${HTML_LABELS.tabInterruptions}, ${rangeName(range.key)}`)}"${onlyIn(range.key)}>`,
    '<div class="nm-stats">',
    statTile(
      HTML_LABELS.lockoutElapsed,
      known ? formatNumber(range.lockoutSeconds, "duration") : null,
      known
        ? `across ${plural(range.lockouts, "lockout", "lockouts")}${others}`
        : LOCKOUT_LABELS.noLogs,
      info(id, HTML_LABELS.lockoutElapsed, [HTML_LABELS.lockoutDefinition]),
    ),
    limitTile(LOCKOUT_LABELS.weekly, weekly),
    limitTile(LOCKOUT_LABELS.fiveHour, fiveHour),
    statTile(
      LOCKOUT_LABELS.longest,
      longest === undefined ? null : formatNumber(longest.seconds, "duration"),
      longest === undefined
        ? known
          ? HTML_LABELS.noLockouts
          : LOCKOUT_LABELS.noLogs
        : `from ${formatWeekday(longest.lockedFromUtc, zone)} ${formatDay(longest.lockedFromUtc, zone)}, ${formatInstant(longest.lockedFromUtc, zone).slice(-5)}`,
    ),
    "</div>",
    closedSources(
      days,
      [covers],
      [
        { name: HTML_LABELS.lockoutElapsed, events: range.lockoutEvents },
        { name: LOCKOUT_LABELS.weekly, events: weekly.events },
        { name: LOCKOUT_LABELS.fiveHour, events: fiveHour.events },
        { name: LOCKOUT_LABELS.longest, events: longest?.events ?? [] },
      ],
    ),
    EVENTS_PANEL,
    "</section>",
  ];
  const line = `nm-timeline-${range.key}`;
  const timeline = [
    `<section class="panel nm-pins nm-chart" id="${line}" aria-labelledby="${line}-h"${onlyIn(range.key)}>`,
    `<h3 id="${line}-h">${escapeHtml(LOCKOUT_LABELS.timeline)}${info(line, LOCKOUT_LABELS.timeline, EXPLAIN)}</h3>`,
    ...(from === null || bars.length === 0
      ? [para(known ? HTML_LABELS.noLockouts : LOCKOUT_LABELS.noLogs)]
      : [
          renderTimeline(data, range, bars, from),
          key([
            ...(
              [
                ["k-weekly", OVERVIEW_LABELS.weeklyDot],
                ["k-hours", OVERVIEW_LABELS.fiveHourDot],
                ["k-other-limit", OVERVIEW_LABELS.otherDot],
              ] as const
            ).filter(([shape]) => bars.some((bar) => markOf(bar) === shape)),
            ...(range.weeks.length > 0 ? ([["k-level", LOCKOUT_LABELS.level]] as const) : []),
          ]),
        ]),
    closedSources(
      days,
      [covers, sourceSpan("status line", range.weeksSpan, zone)],
      [{ name: LOCKOUT_LABELS.timeline, events: range.lockoutEvents }],
    ),
    EVENTS_PANEL,
    "</section>",
  ];
  return [...summary, ...timeline].join("\n");
}

/** One limit's lockouts. */
type LimitTotal = Omit<OverviewRange["lockoutLimits"][number], "limit">;

/**
 * Renders the upper part of the Interruptions tab: the date range, and each range's sections.
 * @param data - Report data.
 * @returns Its HTML.
 * @see D-119
 */
export function renderLockoutTimeline(data: HtmlReportData): string {
  return [
    '<div class="nm-picks nm-picks-end">',
    buttons(
      "range",
      OVERVIEW_LABELS.rangesLabel,
      data.overview.map((range) => [range.key, rangeName(range.key)] as const),
      FIRST_RANGE,
    ),
    "</div>",
    ...data.overview.map((range) => renderRange(data, range)),
  ].join("\n");
}

/** The timeline's styles, placed after the Overview's, whose colors and marks it shares. */
export const LOCKOUT_STYLE = `
.nm-timeline { overflow-x: auto; }
/* Room at the right for the last pin's label, which runs past "Now". */
.nm-timeline-in { min-width: 940px; padding: 4px 116px 0 20px; }
.nm-time { position: relative; }
.nm-strip { position: absolute; left: 0; right: 0; bottom: 0; height: ${String(STRIP)}px; background: color-mix(in oklab, var(--empty) 45%, var(--surface)); }
.nm-strip .nm-lines path { fill: var(--level); stroke: none; }
.nm-strip .nm-limit { right: -116px; }
/* Under the line, in the margin after "Now", where no pin's label can reach it. */
.nm-strip .nm-limit span { left: auto; right: 20px; top: 4px; bottom: auto; }
:root { --level: #b9d0ea; }
@media (prefers-color-scheme: dark) { :root { --level: #2c4673; } }
.k-level { width: 12px; height: 12px; border-radius: 2px; background: var(--level); }
.nm-stem { position: absolute; bottom: 0; width: 2px; margin-left: -1px; }
.nm-length { position: absolute; bottom: 0; height: ${String(STRIP)}px; min-width: 3px; }
.nm-stem.k-other-limit, .nm-length.k-other-limit { border: 0; background: var(--ink-2); }
.nm-stem, .nm-length { border-radius: 0; }
.nm-pin { position: absolute; display: grid; grid-template-columns: 11px auto; gap: 0 6px; align-items: center; margin-left: -6px; padding: 0 4px 0 1px; border: 0; border-radius: 4px; background: none; font: inherit; font-size: 14px; line-height: 20px; color: var(--ink); text-align: left; white-space: nowrap; cursor: pointer; }
.nm-pin i { width: 11px; height: 11px; box-sizing: border-box; box-shadow: 0 0 0 2px var(--surface); }
.nm-pin b { font-weight: 650; font-variant-numeric: tabular-nums; }
.nm-pin span { grid-column: 2; font-size: 12.5px; line-height: 15px; color: var(--ink-2); }
.nm-pin:hover, .nm-pin:focus-visible, .nm-pin.nm-sel { z-index: 2; background: var(--surface); outline: 2px solid var(--ink); outline-offset: 1px; }
.nm-dates { position: relative; height: 34px; background: var(--pool-deep); box-shadow: -20px 0 0 var(--pool-deep), 116px 0 0 var(--pool-deep); }
.nm-dates span { position: absolute; top: 8px; font-size: 13px; line-height: 18px; color: #fff; white-space: nowrap; }
@media print {
  .nm-timeline { overflow: visible; }
  .nm-timeline-in { min-width: 0; }
  .nm-strip, .nm-stem, .nm-length, .nm-pin i { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;
