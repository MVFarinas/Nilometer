/**
 * @file The HTML page's Usage windows tab (D-114): every 5-hour window as a bead on its week's
 * string, placed at the time it ran and filled to its highest reading, with the week's last reading
 * at the string's end. A selected bead or week says what it was and opens its readings over time.
 *
 * Implements README section Measurement Principles: nothing here is a projection (principle 2), every
 * number and bead lists its events (principle 4), and the tab states the span of the chosen date range
 * (principle 5). The strings are drawn once and shown or hidden by range, since a real page has
 * hundreds of beads. The table holds every window whatever the range.
 */
import { formatDay, formatInstant, formatNumber, formatWeekday } from "./format.js";
import { renderWindowSeries } from "./html-charts.js";
import type {
  ChartOptions,
  FiveHourWindow,
  GaugeWindow,
  HtmlReportData,
  OverviewRangeKey,
  OverviewWeek,
  Span,
  WindowSeries,
} from "./html-contract.js";
import {
  EVENTS_PANEL,
  FIRST_RANGE,
  OVERVIEW_LABELS,
  WEEK_MS,
  type SourceEntry,
  aboutWeek,
  buttons,
  dayParts,
  key,
  onlyIn,
  pct,
  rangeName,
  readAt,
  sourcesFoot,
  spread,
  weekAttrs,
  weekSlots,
} from "./html-overview.js";
import {
  type Cell,
  HTML_LABELS,
  type Row,
  chartSection,
  coverageOf,
  escapeHtml,
  eventsAttr,
  info,
  mergeEvents,
  noWindowText,
  numberCell,
  para,
  plot,
  seriesOf,
  sourceSpan,
  spanOf,
  tableView,
  textCell,
  windowTitle,
} from "./html-parts.js";
import { LABELS, plural, windowName } from "./render.js";

/** Half a 5-hour window in milliseconds: a bead sits at the middle of its window. */
const HALF_WINDOW_MS = 2.5 * 3_600_000;

/**
 * The least distance between two beads' middles, percent of a week: a 5-hour window's own width, less
 * a little, so windows that follow each other keep their true places and only overlapping ones move.
 */
const BEAD_GAP = 2.9;

/** The narrowest part of a day, percent of a week, that has room for its name. */
const DAY_NAME_MIN = 4;

/** How far apart in the week two windows may start and still share one row of day names. */
const SAME_START_MS = 2 * 3_600_000;

/** The tab's visible text, read by the banned-phrase guard like every label. */
export const WINDOWS_LABELS = {
  now: "5-hour window now",
  noneOpen: "None open",
  lastReset: "The last one reset",
  reached: "Reached the limit",
  fiveHour: "5-hour windows",
  beadKey: "One 5-hour window, filled to its highest reading",
  nowSource: "This 5-hour window's last reading",
  reachedSource: "Each 5-hour window's highest reading, and its limit hits",
  week: "Week",
  outside: "No week",
  strings: "5-hour windows by week",
  afterReset: "Readings captured after their window's reset, not counted",
} as const;

/** What the "i" beside the heading explains (D-091). */
const EXPLAIN = [
  "Each row is one weekly window and each bead one 5-hour window, placed when it ran. A row ends with the week's last reading. Select a bead or a week to see its readings over time.",
  "A bead belongs to the week its first reading falls in. Windows that overlap are moved apart enough to be seen. A bead is marked as having reached the limit when a reading was at 100% or a limit hit was recorded in it.",
];

/**
 * Renders one window's readings over time inside a closed `<details>`, which the script opens when
 * its gauge column is selected; without JavaScript it opens by hand (D-070).
 *
 * Its span line states the readings' span as the status line's, and the drawn hits' span apart
 * under their own name: a hit's time can come from a session log, so folding it into the status
 * line's span would claim that source covers a time it doesn't (principle 5). When the column
 * counts hits the series can't draw, a line says how many, with their events.
 * @param series - The window's readings and hits.
 * @param options - Chart options.
 * @returns The series container.
 */
function renderSeries(series: WindowSeries, options: ChartOptions): string {
  const zone = options.timeZone;
  const readingSpan = spanOf(series.points.map((p) => p.atUtc));
  const hitSpan = spanOf(series.hits.map((h) => h.atUtc));
  const covers =
    `Covers: ${sourceSpan("status line", readingSpan, zone)}` +
    (series.hits.length > 0 ? `; ${sourceSpan("limit hits", hitSpan, zone)}` : "");
  const title = windowTitle(series.window, series.resetAtUtc, zone);
  const rows: { at: string; cells: Cell[] }[] = [
    ...series.points.map((p) => ({
      at: p.atUtc,
      cells: [
        textCell(formatInstant(p.atUtc, zone)),
        textCell(HTML_LABELS.reading),
        numberCell(formatNumber(p.used, "percent"), [p.event]),
      ],
    })),
    ...series.hits.map((h) => ({
      at: h.atUtc,
      cells: [
        textCell(formatInstant(h.atUtc, zone)),
        // A hit has no usage value; its event hangs on the "Limit hit" cell instead.
        { text: HTML_LABELS.hit, events: [h.event] },
        { text: "", numeric: true },
      ],
    })),
  ];
  // Readings and hits interleaved in time order, as the chart draws them.
  rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const key = `${series.window}|${series.resetAtUtc}`;
  return [
    `<details class="nm-series" data-series="${escapeHtml(key)}">`,
    `<summary>${escapeHtml(`${title}: readings over time`)}</summary>`,
    // With the script on, a browser keeps this as text until the series opens (D-109): hundreds of
    // closed charts were most of the page's elements. Without it, this is ordinary content.
    "<noscript>",
    para(covers, "span"),
    plot(renderWindowSeries(series, options)),
    tableView(
      `${title}: readings over time`,
      [HTML_LABELS.time, HTML_LABELS.event, HTML_LABELS.usage],
      rows.map((row) => ({ name: `${title}, ${formatInstant(row.at, zone)}`, cells: row.cells })),
    ),
    "</noscript>",
    "</details>",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/** One string: a week, or a stretch of seven days without a weekly reading. */
interface StringRow {
  /** When it begins, ISO-8601 UTC. */
  readonly startUtc: string;
  /** The week; null when nothing was read in it. */
  readonly week: OverviewWeek | null;
  /** The date ranges that show it, separated by spaces. */
  readonly ranges: string;
}

/**
 * Lists the weeks to draw, newest first, each with the ranges it is in.
 * @param data - Report data.
 * @returns The rows; empty with no weekly reading.
 */
function stringRows(data: HtmlReportData): StringRow[] {
  const byRange = data.overview.map((range) => ({
    key: range.key,
    slots: weekSlots(range.weeks, data.generatedAtUtc),
  }));
  // The last range holds everything recorded, so it has every row the others do.
  return (byRange.at(-1)?.slots ?? [])
    .map((slot) => ({
      ...slot,
      ranges: byRange
        .filter((range) => range.slots.some((s) => s.startUtc === slot.startUtc))
        .map((range) => range.key)
        .join(" "),
    }))
    .reverse();
}

/**
 * Names a 5-hour window by its day and hours.
 * @param five - The window.
 * @param zone - Display zone.
 * @returns E.g. `Tue Dec 23, 14:00 to 19:00`.
 */
function hoursOf(five: FiveHourWindow, zone: string): string {
  const [from, to] = [five.startUtc, five.resetAtUtc].map((iso) =>
    formatInstant(iso, zone).slice(-5),
  ) as [string, string];
  return `${formatWeekday(five.startUtc, zone)} ${formatDay(five.startUtc, zone)}, ${from} to ${to}`;
}

/**
 * Renders one bead: a button that says in words what the window was, and opens its readings.
 * @param five - The window's place.
 * @param w - Its numbers.
 * @param left - Its middle, percent across the string; null on the row without a week.
 * @param zone - Display zone.
 * @returns The bead.
 */
function bead(five: FiveHourWindow, w: GaugeWindow, left: number | null, zone: string): string {
  const used = formatNumber(w.peak, "percent");
  const hours = hoursOf(five, zone);
  const reached = five.reachedLimit ? `. ${WINDOWS_LABELS.reached}` : "";
  const at = w.peakAtUtc === null ? "" : `, ${formatInstant(w.peakAtUtc, zone).slice(-5)}`;
  const about = [
    `5-hour window, ${hours}: ${used} used at its highest reading${at}${reached}.`,
    ...(w.limitHits > 0 ? [`${plural(w.limitHits, "limit hit", "limit hits")}.`] : []),
  ].join(" ");
  const names = [
    "nm-bead nm-col",
    ...(five.reachedLimit ? ["nm-full"] : []),
    ...(w.open ? ["nm-open-now"] : []),
  ].join(" ");
  // A reading above 100% is written as recorded (D-068); the bead is simply full.
  const fill = `--v:${pct(Math.min(100, w.peak ?? 0))}`;
  const place = left === null ? "" : `;left:${pct(left)};--i:${String(Math.round(left))}`;
  const events = mergeEvents(w.peakEvents, w.lastEvents, w.hitEvents);
  return `<button type="button" class="${names}" style="${fill}${place}" data-series="${escapeHtml(`five_hour|${five.resetAtUtc}`)}"${eventsAttr(events)} data-tip aria-label="${escapeHtml(`${hours}: ${used}${reached}`)}" data-about="${escapeHtml(about)}"></button>`;
}

/**
 * Renders the day names above the strings that start at the same time of the week.
 * @param row - The first of those strings.
 * @param zone - Display zone.
 * @returns The names; for sighted readers, since every bead names its own day.
 */
function dayNames(row: StringRow, zone: string): string {
  const parts = dayParts(Date.parse(row.startUtc), zone).map(
    (part) =>
      `<span style="left:${pct(part.left)}">${part.width < DAY_NAME_MIN ? "" : escapeHtml(formatWeekday(part.fromUtc, zone))}</span>`,
  );
  return `<div class="nm-string nm-string-days" data-ranges="${row.ranges}" aria-hidden="true"><span></span><div class="nm-thread">${parts.join("")}</div><span>${escapeHtml(WINDOWS_LABELS.week)}</span></div>`;
}

/**
 * Renders the strings of beads.
 * @param data - Report data.
 * @returns The graphic; "" when there is no window to draw.
 */
function renderStrings(data: HtmlReportData): string {
  const zone = data.timeZone;
  const gauge = new Map(
    data.gauge.filter((w) => w.window === "five_hour").map((w) => [w.resetAtUtc, w]),
  );
  /**
   * Draws the beads of one row.
   * @param weekReset - The week's reset; null for windows in no week.
   * @param start - When the row begins, milliseconds; null where beads have no place in time.
   * @returns The beads, oldest first.
   */
  const beads = (weekReset: string | null, start: number | null): string[] => {
    const inRow = data.fiveHours.windows.flatMap((five) => {
      const w = gauge.get(five.resetAtUtc);
      return five.weekResetAtUtc === weekReset && w !== undefined ? [{ five, w }] : [];
    });
    const wanted = inRow.map(
      ({ five }) => ((Date.parse(five.startUtc) + HALF_WINDOW_MS - (start ?? 0)) / WEEK_MS) * 100,
    );
    const placed = spread(wanted, BEAD_GAP, BEAD_GAP / 2, 100 - BEAD_GAP / 2);
    return inRow.map(({ five, w }, i) =>
      bead(five, w, start === null ? null : (placed[i] as number), zone),
    );
  };
  const now = Date.parse(data.generatedAtUtc);
  const parts: string[] = [];
  let named: number | null = null;
  const rows = stringRows(data);
  for (const [i, row] of rows.entries()) {
    const start = Date.parse(row.startUtc);
    // Weekly windows haven't always started on the same day, so the names repeat where that changes.
    const shift = named === null ? WEEK_MS / 2 : Math.abs(named - start) % WEEK_MS;
    if (Math.min(shift, WEEK_MS - shift) > SAME_START_MS) {
      parts.push(dayNames(row, zone));
      named = start;
    }
    const { week } = row;
    const midnights = dayParts(start, zone)
      .slice(1)
      .map((part) => `<i class="nm-midnight" style="left:${pct(part.left)}"></i>`);
    // The string runs to now in the open week. A week replaced before its reset stops at its last
    // reading, since what came after it counted in the next one.
    const next = rows[i - 1];
    const replaced =
      week !== null && next !== undefined && next.startUtc < week.resetAtUtc && !week.open;
    const end = replaced && week.lastAtUtc !== null ? Date.parse(week.lastAtUtc) : now;
    const until = pct(Math.min(100, ((end - start) / WEEK_MS) * 100));
    const name = week?.open === true ? OVERVIEW_LABELS.thisWeek : formatDay(row.startUtc, zone);
    const thread =
      week === null
        ? `<div class="nm-thread nm-no-thread">${escapeHtml(OVERVIEW_LABELS.missingKey)}</div>`
        : `<div class="nm-thread">${midnights.join("")}<i class="nm-cord" style="width:${until}"></i>${beads(week.resetAtUtc, start).join("")}</div>`;
    const level =
      week === null
        ? "<span></span>"
        : `<button type="button" class="nm-string-week nm-col${week.reachedLimit ? " nm-full" : ""}" data-series="${escapeHtml(`seven_day|${week.resetAtUtc}`)}"${weekAttrs(week, zone)} aria-label="${escapeHtml(aboutWeek(week, zone))}">${escapeHtml(formatNumber(week.last, "percent"))}</button>`;
    parts.push(
      `<div class="nm-string" data-ranges="${row.ranges}"><span class="nm-string-name">${escapeHtml(name)}</span>${thread}${level}</div>`,
    );
  }
  const loose = beads(null, null);
  if (loose.length > 0) {
    parts.push(
      `<div class="nm-string" data-ranges="all"><span class="nm-string-name">${escapeHtml(WINDOWS_LABELS.outside)}</span><div class="nm-loose">${loose.join("")}</div><span></span></div>`,
    );
  }
  return parts.length === 0
    ? ""
    : `<div class="nm-strings" tabindex="0" role="group" aria-label="${escapeHtml(WINDOWS_LABELS.strings)}">\n${parts.join("\n")}\n</div>`;
}

/**
 * Renders one headline figure.
 * @param heading - Its label, unescaped.
 * @param big - The number or words, unescaped.
 * @param under - The line under it, unescaped.
 * @param attrs - More attributes, already escaped, starting with a space.
 * @returns The figure.
 */
function figure(heading: string, big: string, under: string, attrs = ""): string {
  return `<div class="nm-figure"${attrs}><p class="nm-figure-name">${escapeHtml(heading)}</p><p class="nm-figure-n">${escapeHtml(big)}</p>${para(under, "nm-under")}</div>`;
}

/**
 * Renders the tab's figures: the two open windows, and how many 5-hour windows reached the limit.
 * @param data - Report data.
 * @param five - The open 5-hour window; undefined when none is.
 * @param week - The open weekly window; undefined when none is.
 * @returns The row of figures.
 */
function figures(
  data: HtmlReportData,
  five: GaugeWindow | undefined,
  week: OverviewWeek | undefined,
): string {
  const zone = data.timeZone;
  const lastFive = data.fiveHours.windows.at(-1);
  /**
   * Says when the last window of a kind reset, where none is open.
   * @param iso - Its reset; undefined when there has been none.
   * @returns The line, unescaped.
   */
  const ended = (iso: string | undefined): string =>
    iso === undefined ? "" : `${WINDOWS_LABELS.lastReset} ${formatInstant(iso, zone)}`;
  return [
    '<div class="nm-figures">',
    five === undefined
      ? figure(WINDOWS_LABELS.now, WINDOWS_LABELS.noneOpen, ended(lastFive?.resetAtUtc))
      : figure(WINDOWS_LABELS.now, formatNumber(five.last, "percent"), readAt(five, zone)),
    week === undefined
      ? figure(
          OVERVIEW_LABELS.usedHeading,
          WINDOWS_LABELS.noneOpen,
          ended(data.overview.at(-1)?.weeks.at(-1)?.resetAtUtc),
        )
      : figure(OVERVIEW_LABELS.usedHeading, formatNumber(week.last, "percent"), readAt(week, zone)),
    ...data.fiveHours.ranges.map((range) =>
      figure(
        WINDOWS_LABELS.reached,
        `${formatNumber(range.reached, "count")} of ${formatNumber(range.windows, "count")}`,
        WINDOWS_LABELS.fiveHour,
        onlyIn(range.key),
      ),
    ),
    "</div>",
  ].join("\n");
}

/**
 * Lists what no bead shows, each with its count: readings captured after their window's reset
 * (D-024), stale readings (D-089), and limit hits in no window. Only counts above zero.
 * @param data - Report data.
 * @returns Entries for the Sources of everything recorded.
 */
function notCounted(data: HtmlReportData): SourceEntry[] {
  // The stale points, as the text report counts readings_stale.
  const stale = data.series.flatMap((s) => s.points.filter((p) => p.stale).map((p) => p.event));
  const { hitsInNoColumn, hitsInNoColumnEvents } = data.interruptions;
  return [
    {
      name: `${WINDOWS_LABELS.afterReset}: ${formatNumber(data.afterReset.count, "count")}`,
      events: data.afterReset.events,
    },
    { name: `${LABELS.staleReadings}: ${formatNumber(stale.length, "count")}`, events: stale },
    {
      name: hitsInNoColumn > 0 ? noWindowText(hitsInNoColumn) : "",
      events: hitsInNoColumnEvents,
    },
  ];
}

/**
 * Renders the table of every window, whatever the range.
 * @param data - Report data.
 * @returns The table, closed.
 */
function windowsTable(data: HtmlReportData): string {
  const zone = data.timeZone;
  const c = LABELS.columns;
  const rows = data.gauge.map((w): Row => ({
    name: windowTitle(w.window, w.resetAtUtc, zone),
    cells: [
      textCell(windowName(w.window)),
      textCell(formatInstant(w.resetAtUtc, zone)),
      numberCell(formatNumber(w.peak, "percent"), w.peakEvents),
      textCell(formatInstant(w.peakAtUtc, zone)),
      numberCell(formatNumber(w.last, "percent"), w.lastEvents),
      textCell(formatInstant(w.lastAtUtc, zone)),
      // The counted readings are the window's series points, one event each.
      numberCell(
        formatNumber(w.readings, "count"),
        (seriesOf(data, w.window, w.resetAtUtc)?.points ?? []).map((p) => p.event),
      ),
      numberCell(formatNumber(w.limitHits, "count"), w.hitEvents),
      textCell(w.open ? "open" : "reset"),
    ],
  }));
  return tableView(
    LABELS.windows,
    [
      c.window,
      c.resets,
      c.peak,
      HTML_LABELS.peakAt,
      c.lastUsage,
      c.readingAt,
      c.readings,
      HTML_LABELS.limitHits,
      c.status,
    ],
    rows,
  );
}

/**
 * Renders the beadwork section: the figures, the strings, each window's readings, and the table.
 * @param data - Report data.
 * @param options - Chart options, for the readings over time.
 * @returns The section.
 */
function renderBeadwork(data: HtmlReportData, options: ChartOptions): string {
  const zone = data.timeZone;
  const id = "nm-windows";
  const all = data.overview.at(-1);
  // With several open (resets seconds apart), the latest reset is the current one.
  const five = data.gauge.filter((w) => w.window === "five_hour" && w.open).at(-1);
  const week = all?.weeks.filter((w) => w.open).at(-1);
  /**
   * Finds what a range's readings cover.
   * @param range - The range.
   * @returns Its weeks' span; for everything, the status line's own, which holds windows in no week.
   */
  const spanIn = (range: OverviewRangeKey): Span =>
    range === "all"
      ? coverageOf(data, "status_line")
      : (data.overview.find((r) => r.key === range)?.weeksSpan ?? { from: null, to: null });
  const feet = data.fiveHours.ranges.map((range) =>
    sourcesFoot(
      spanIn(range.key),
      "status line",
      [
        { name: WINDOWS_LABELS.nowSource, events: five?.lastEvents ?? [] },
        { name: OVERVIEW_LABELS.lastSource, events: week?.lastEvents ?? [] },
        { name: WINDOWS_LABELS.reachedSource, events: range.events },
        ...(range.key === "all" ? notCounted(data) : []),
      ],
      zone,
      onlyIn(range.key),
    ),
  );
  const explain = [...EXPLAIN, `${LABELS.windowsCaveat} ${HTML_LABELS.over100}`, LABELS.openNote];
  const drawn =
    data.gauge.length === 0
      ? [para(LABELS.noReadings), ...feet, EVENTS_PANEL]
      : [
          figures(data, five, week),
          renderStrings(data),
          key([
            ["k-bead", WINDOWS_LABELS.beadKey],
            ...(data.fiveHours.windows.some((w) => w.reachedLimit)
              ? ([["k-bead nm-full", WINDOWS_LABELS.reached]] as const)
              : []),
          ]),
          ...feet,
          EVENTS_PANEL,
          `<div class="nm-series-list">\n${data.series.map((s) => renderSeries(s, options)).join("\n")}\n</div>`,
          windowsTable(data),
        ];
  return [
    `<section class="panel nm-chart" id="${id}" aria-labelledby="${id}-h">`,
    `<h3 id="${id}-h">${escapeHtml(LABELS.windows)}${info(id, LABELS.windows, explain)}</h3>`,
    ...drawn.filter((part) => part !== ""),
    "</section>",
  ].join("\n");
}

/**
 * Renders the weekly windows' first readings at or above 75% and 90% (D-087, step G3.2), in the
 * text report's words, with each value and time left resolving to the reading behind it.
 * @param data - Report data.
 * @returns The section.
 */
function renderCrossingsSection(data: HtmlReportData): string {
  const zone = data.timeZone;
  const span = `Covers: ${sourceSpan("status line", coverageOf(data, "status_line"), zone)}`;
  if (data.crossings.length === 0) {
    return chartSection({
      id: "nm-crossings",
      heading: HTML_LABELS.crossingsHeading,
      span,
      body: para(LABELS.noCrossings),
    });
  }
  const c = LABELS.columns;
  const rows = data.crossings.map((x): Row => ({
    name: `${windowTitle("seven_day", x.resetAtUtc, zone)}, ${String(x.threshold)}%`,
    cells: [
      textCell(formatInstant(x.resetAtUtc, zone)),
      textCell(`${String(x.threshold)}%`),
      textCell(formatInstant(x.firstAtUtc, zone)),
      numberCell(formatNumber(x.usedPercentage, "percent"), x.events),
      numberCell(formatNumber(x.secondsBeforeReset, "duration"), x.events),
    ],
  }));
  return chartSection({
    id: "nm-crossings",
    heading: HTML_LABELS.crossingsHeading,
    span,
    info: [LABELS.crossingsWhat],
    body: [
      para(LABELS.crossingsCaveat),
      tableView(
        HTML_LABELS.crossingsHeading,
        [
          c.resets,
          HTML_LABELS.level,
          HTML_LABELS.firstReading,
          HTML_LABELS.usageAtReading,
          HTML_LABELS.timeLeft,
        ],
        rows,
        true,
      ),
    ].join("\n"),
  });
}

/**
 * Renders the Usage windows tab.
 * @param data - Report data.
 * @param options - Chart options.
 * @returns The tab's HTML: the date range, the beadwork, and the weeks at 75% and 90%.
 * @see D-114
 */
export function renderWindows(data: HtmlReportData, options: ChartOptions): string {
  return [
    '<div class="nm-win">',
    '<div class="nm-picks nm-picks-end">',
    buttons(
      "range",
      OVERVIEW_LABELS.rangesLabel,
      data.fiveHours.ranges.map((range) => [range.key, rangeName(range.key)] as const),
      FIRST_RANGE,
    ),
    "</div>",
    renderBeadwork(data, options),
    renderCrossingsSection(data),
    "</div>",
  ].join("\n");
}

/** The tab's styles, placed after the Overview's, whose colors and buttons it shares. */
export const WINDOWS_STYLE = `
.nm-win { display: grid; gap: 20px; min-width: 0; }
[data-ranges][hidden] { display: none !important; }
.nm-ov-on .nm-picks-end { justify-content: flex-end; }
.nm-figures { display: flex; flex-wrap: wrap; gap: 14px clamp(28px, 7vw, 80px); margin: 6px 0 10px; }
.nm-figure { display: grid; gap: 2px; align-content: start; }
.nm-figure-name { font-size: 14px; color: var(--ink-2); }
.nm-figure-n { font-size: clamp(34px, 6vw, 46px); line-height: 1.05; font-weight: 700; letter-spacing: -0.03em; }
.nm-strings { overflow-x: auto; margin: 0 -20px; padding: 2px 20px 4px; }
.nm-string { display: grid; grid-template-columns: 76px minmax(700px, 1fr) 58px; align-items: center; gap: 14px; height: 44px; font-size: 14px; }
.nm-string > :first-child { position: sticky; left: -20px; z-index: 2; align-self: stretch; display: flex; align-items: center; padding-left: 20px; margin-left: -20px; width: 96px; background: var(--surface); }
.nm-string-name { white-space: nowrap; }
.nm-string-days { height: 26px; font-size: 12.5px; color: var(--ink-2); }
.nm-string-days > :last-child { text-align: right; }
.nm-thread { position: relative; height: 100%; }
.nm-string-days .nm-thread span { position: absolute; top: 3px; padding-left: 5px; }
.nm-cord { position: absolute; left: 0; top: 50%; margin-top: -1px; border-top: 2px solid var(--axis); }
.nm-no-thread { display: grid; align-items: center; height: 24px; padding-left: 10px; border-radius: 12px; font-size: 13px; color: var(--ink-2); border: 1px dashed var(--axis); }
.nm-loose { display: flex; flex-wrap: wrap; gap: 6px; }
.nm-bead, .k-bead { box-sizing: border-box; border: 2px solid var(--pool); border-radius: 50%; padding: 0; background: linear-gradient(to top, var(--pool) var(--v), var(--empty) var(--v)); }
.nm-bead { width: 22px; height: 22px; box-shadow: 0 0 0 2px var(--surface); }
.nm-thread .nm-bead { position: absolute; top: 50%; margin: -11px 0 0 -11px; }
.nm-bead.nm-full, .k-bead.nm-full { border-color: var(--ink); background: var(--pool-full); }
.nm-bead.nm-open-now { outline: 2px dashed var(--ink); outline-offset: 3px; }
.nm-bead:hover, .nm-bead.nm-sel, .nm-bead:focus-visible { z-index: 1; outline: 2px solid var(--ink); outline-offset: 2px; }
.k-bead { width: 14px; height: 14px; --v: 55%; }
.nm-string-week { font: inherit; font-weight: 700; font-variant-numeric: tabular-nums; justify-self: end; padding: 3px 8px; border: 0; border-radius: 6px; background: var(--sunken); color: var(--ink); }
.nm-string-week.nm-full { background: var(--pool-full); color: #fff; }
.nm-hover { position: fixed; z-index: 30; max-width: 280px; padding: 6px 10px; border-radius: 6px; background: var(--ink); color: var(--page); font-size: 13px; font-weight: 600; pointer-events: none; }
.nm-hover[hidden] { display: none; }
@media (max-width: 520px) { .nm-strings { margin: 0 -12px; padding: 2px 12px 4px; } .nm-string > :first-child { left: -12px; padding-left: 12px; margin-left: -12px; width: 76px; } .nm-string { grid-template-columns: 64px minmax(700px, 1fr) 58px; gap: 10px; } }
@media (prefers-reduced-motion: no-preference) {
  @media screen { .nm-ov-on .nm-bead { animation: nm-pop .4s cubic-bezier(.2, .8, .3, 1.2) calc(var(--i, 0) * 7ms) backwards; } }
}
@keyframes nm-pop { from { transform: scale(0); } }
@media print {
  .nm-strings { overflow: visible; }
  .nm-string { grid-template-columns: 70px minmax(0, 1fr) 58px; }
  .nm-bead { width: 14px; height: 14px; }
  .nm-thread .nm-bead { margin: -7px 0 0 -7px; }
  .nm-bead, .k-bead, .nm-string-week { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;

/**
 * The tab's part of the page's script: a label beside the bead under the pointer or the keyboard,
 * the same words a screen reader gets. Without it, selecting a bead still says them.
 */
export const WINDOWS_SCRIPT = `
if (typeof document !== "undefined") {
  (function () {
    var tip = document.createElement("div");
    tip.className = "nm-hover";
    tip.hidden = true;
    /* A screen reader already has the bead's own name. */
    tip.setAttribute("aria-hidden", "true");
    document.body.appendChild(tip);
    function off() { tip.hidden = true; }
    function on(e) {
      var target = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
      if (!target) { off(); return; }
      tip.textContent = target.getAttribute("aria-label");
      tip.hidden = false;
      var at = target.getBoundingClientRect(), box = tip.getBoundingClientRect();
      var left = at.left + at.width / 2 - box.width / 2, top = at.top - box.height - 8;
      tip.style.left = Math.max(8, Math.min(left, document.documentElement.clientWidth - box.width - 8)) + "px";
      tip.style.top = (top < 8 ? at.bottom + 8 : top) + "px";
    }
    document.addEventListener("pointerover", on);
    document.addEventListener("focusin", on);
    document.addEventListener("focusout", off);
    window.addEventListener("scroll", off, true);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") { off(); } });
  })();
}
`;
