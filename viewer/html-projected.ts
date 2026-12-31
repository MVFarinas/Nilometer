/**
 * @file The HTML page's two projected tabs, their upper parts (D-121). Burn rate: for each open
 * window, four numbers and its water, solid as far as it was read and dotted gold from there on. API
 * list price: four numbers and an obelisk for each month, with the plan price entered as a dashed line.
 *
 * Implements README section Measurement Principles: everything here stands below the page's seam, and
 * every card carries the word "projected" (principle 2). Observed readings are blue and projections
 * gold, dotted or labeled, so the two can't be taken for each other. The price of the tokens and the
 * price of the plan are shown side by side and never subtracted (principle 3). The premise and the
 * scope that change what a number means stay in sight, not behind an "i". Each number lists its events
 * (principle 4) and each card its span (principle 5). The tables are in `html.ts`.
 */
import { formatDay, formatInstant, formatNumber, formatWeekday } from "./format.js";
import { burnSentence } from "./html-charts.js";
import type { BurnWindow, HtmlReportData, MonthBar, Span } from "./html-contract.js";
import {
  EVENTS_PANEL,
  OVERVIEW_LABELS,
  type SourceEntry,
  closedSources,
  dayParts,
  key,
  limitLine,
  pct,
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
  seriesOf,
  sourceSpan,
} from "./html-parts.js";
import { LABELS, plural, windowName } from "./render.js";

/** An hour in milliseconds. */
const HOUR_MS = 3_600_000;

/** The tabs' visible text, read by the banned-phrase guard like every label. */
export const PROJECTED_LABELS = {
  limitAt: "Projected limit",
  atReset: "Projected at the reset",
  rate: "Projected rate",
  rateUnit: "percentage points per hour, on average",
  read: "Last observed reading",
  untilReset: "From that reading to the reset",
  reached: "Limit reached",
  nothing: "Nothing is projected past 100%",
  noRate: "The window has no reading to project from",
  readings: "Observed readings",
  ahead: "Projected at the window's average rate",
  months: "Observed tokens at API list price",
  planPrice: "Plan price entered",
  unpriced: "Requests with no price",
  leftOut: "left out of the amount, not counted as $0",
  noPlan: "None entered",
  noneBefore: "No earlier month",
  obelisk: "The tip of each obelisk stands at the month's amount.",
} as const;

/**
 * Starts a name with a capital.
 * @param name - The name.
 * @returns E.g. `Weekly`; `5-hour` stays as it is.
 */
function sentenceCase(name: string): string {
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/**
 * Names an instant in or near a window.
 * @param iso - The instant.
 * @param zone - Display zone.
 * @returns E.g. `Sat 15:00`.
 */
function clock(iso: string, zone: string): string {
  return `${formatWeekday(iso, zone)} ${formatInstant(iso, zone).slice(-5)}`;
}

/**
 * Names an instant with its date.
 * @param iso - The instant.
 * @param zone - Display zone.
 * @returns E.g. `Sat Jan 2, 15:00`.
 */
function dated(iso: string, zone: string): string {
  return `${formatWeekday(iso, zone)} ${formatDay(iso, zone)}, ${formatInstant(iso, zone).slice(-5)}`;
}

/**
 * Renders the figure a window's projection comes down to: when the limit is projected, or the level
 * projected at the reset when the limit isn't projected before it.
 * @param burn - The window.
 * @param zone - Display zone.
 * @returns The figure.
 */
function outcome(burn: BurnWindow, zone: string): string {
  if (burn.limitReached) {
    return statTile(
      PROJECTED_LABELS.limitAt,
      null,
      PROJECTED_LABELS.nothing,
      "",
      PROJECTED_LABELS.reached,
    );
  }
  if (burn.limitBeforeReset && burn.projectedLimitAtUtc !== null) {
    return statTile(
      PROJECTED_LABELS.limitAt,
      clock(burn.projectedLimitAtUtc, zone),
      `${formatDay(burn.projectedLimitAtUtc, zone)}, before the reset on ${dated(burn.resetAtUtc, zone)}`,
    );
  }
  return statTile(
    PROJECTED_LABELS.atReset,
    burn.projectedAtReset === null ? null : formatNumber(burn.projectedAtReset, "percent"),
    burn.projectedAtReset === null ? PROJECTED_LABELS.noRate : dated(burn.resetAtUtc, zone),
    "",
    "Unknown",
  );
}

/**
 * Renders a window's water: its readings, then its projection to the limit or the reset.
 * @param data - Report data.
 * @param burn - The window.
 * @returns The graphic and its key; "" with no reading.
 */
function renderAhead(data: HtmlReportData, burn: BurnWindow): string {
  const zone = data.timeZone;
  const points = runEnds(seriesOf(data, burn.window, burn.resetAtUtc));
  if (burn.last === null || burn.lastAtUtc === null) {
    return "";
  }
  const [start, reset] = [Date.parse(burn.windowStartUtc), Date.parse(burn.resetAtUtc)];
  const top = scaleTop([...points.map((p) => p.used), burn.last]);
  /**
   * Places a value on the graphic.
   * @param iso - When.
   * @param used - Percent.
   * @returns Across, 0 to 1000, and down, 0 to 100.
   */
  const place = (iso: string, used: number): readonly [number, number] => [
    Math.min(1000, Math.max(0, ((Date.parse(iso) - start) / (reset - start)) * 1000)),
    100 - (used / top) * 100,
  ];
  /**
   * Writes points as a path's line.
   * @param line - The points.
   * @returns E.g. `0.0 90.00 L10.0 80.00`.
   */
  const draw = (line: readonly (readonly [number, number])[]): string =>
    line.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(2)}`).join(" L");
  /**
   * Closes a line down to the bottom, for the water under it.
   * @param line - The points, at least one.
   * @returns The path.
   */
  const under = (line: readonly (readonly [number, number])[]): string => {
    const [first, last] = [line[0], line.at(-1)] as [
      readonly [number, number],
      readonly [number, number],
    ];
    return `M${first[0].toFixed(1)} 100 L${draw(line)} L${last[0].toFixed(1)} 100 Z`;
  };
  const now = place(burn.lastAtUtc, burn.last);
  const read = [...points.map((p) => place(p.atUtc, p.used)), now];
  // To 100% where the limit comes first, else to the level at the reset (D-026).
  const end = burn.limitReached
    ? null
    : burn.limitBeforeReset && burn.projectedLimitAtUtc !== null
      ? place(burn.projectedLimitAtUtc, 100)
      : burn.projectedAtReset === null
        ? null
        : place(burn.resetAtUtc, burn.projectedAtReset);
  const ahead = end === null ? null : [now, end];
  const marks =
    burn.window === "seven_day"
      ? dayParts(start, zone).map((day) => ({
          left: day.left,
          width: day.width,
          name: day.width < 6 ? "" : formatWeekday(day.fromUtc, zone),
        }))
      : Array.from({ length: Math.round((reset - start) / HOUR_MS) }, (_, i) => ({
          left: ((i * HOUR_MS) / (reset - start)) * 100,
          width: (HOUR_MS / (reset - start)) * 100,
          name: formatInstant(new Date(start + i * HOUR_MS).toISOString(), zone).slice(-5),
        }));
  /**
   * Renders a labeled point on the water.
   * @param at - Where.
   * @param kind - Its class: observed or projected.
   * @param words - Its label, unescaped.
   * @returns A button that answers with the whole projection, in the text report's sentence.
   */
  const flag = (at: readonly [number, number], kind: string, words: string): string =>
    `<button type="button" class="nm-tip nm-flag ${kind}" style="left:${pct(at[0] / 10)};top:${pct(at[1])}"${eventsAttr(burn.events)} aria-label="${escapeHtml(words)}" data-about="${escapeHtml(`${burnSentence(burn, zone)} ${LABELS.burnRatePremise}`)}"><i></i><b class="${at[0] > 960 ? "nm-flag-end" : at[0] > 850 ? "nm-tip-left" : at[0] < 150 ? "nm-tip-right" : ""}">${escapeHtml(words)}</b></button>`;
  const level = formatNumber(burn.last, "percent");
  return [
    '<div class="nm-graphic nm-ahead">',
    ...marks
      .slice(1)
      .map((tick) => `<div class="nm-midnight" style="left:${pct(tick.left)}"></div>`),
    limitLine(top, `${sentenceCase(windowName(burn.window))} limit`),
    '<svg class="nm-lines" aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">',
    ahead === null
      ? ""
      : `<path class="nm-to-come" d="${under(ahead)}"/><path class="nm-to-come-line" d="M${draw(ahead)}"/>`,
    `<path class="nm-read" d="${under(read)}"/><path class="nm-now-line" d="M${draw(read)}"/></svg>`,
    flag(now, "nm-flag-read", `Read ${level}`),
    end === null
      ? ""
      : flag(
          end,
          "nm-flag-ahead",
          burn.limitBeforeReset && burn.projectedLimitAtUtc !== null
            ? `Limit projected ${clock(burn.projectedLimitAtUtc, zone)}`
            : `Projected ${formatNumber(burn.projectedAtReset, "percent")}`,
        ),
    "</div>",
    `<div class="nm-days">${marks.map((tick) => `<span style="width:${pct(tick.width)}">${escapeHtml(tick.name)}</span>`).join("")}</div>`,
    key([
      ["k-level", PROJECTED_LABELS.readings],
      ...(end === null ? [] : ([["k-ahead", PROJECTED_LABELS.ahead]] as const)),
    ]),
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * Renders one open window's card.
 * @param data - Report data.
 * @param burn - The window.
 * @param index - Its place, which names its elements.
 * @returns The section.
 */
function burnCard(data: HtmlReportData, burn: BurnWindow, index: number): string {
  const zone = data.timeZone;
  const id = `nm-open-${String(index)}`;
  const points = runEnds(seriesOf(data, burn.window, burn.resetAtUtc));
  const span: Span = { from: burn.windowStartUtc, to: burn.lastAtUtc };
  const entries: SourceEntry[] = [
    { name: PROJECTED_LABELS.read, events: burn.events },
    { name: PROJECTED_LABELS.readings, events: points.map((p) => p.event) },
  ];
  return [
    `<section class="panel nm-proj nm-chart" id="${id}" aria-labelledby="${id}-h">`,
    `<p class="eyebrow projected">${escapeHtml(HTML_LABELS.projectedTag)}</p>`,
    `<h3 id="${id}-h">${escapeHtml(`${sentenceCase(windowName(burn.window))} window`)}</h3>`,
    '<div class="nm-stats">',
    outcome(burn, zone),
    statTile(
      PROJECTED_LABELS.rate,
      burn.ratePerHour === null || burn.limitReached
        ? null
        : formatNumber(burn.ratePerHour, "rate").replace(/ .*/, ""),
      burn.limitReached ? PROJECTED_LABELS.nothing : PROJECTED_LABELS.rateUnit,
      "",
      burn.limitReached ? OVERVIEW_LABELS.none : "Unknown",
    ),
    statTile(
      PROJECTED_LABELS.read,
      burn.last === null ? null : formatNumber(burn.last, "percent"),
      burn.lastAtUtc === null ? OVERVIEW_LABELS.noReading : dated(burn.lastAtUtc, zone),
    ),
    statTile(
      PROJECTED_LABELS.untilReset,
      burn.lastAtUtc === null
        ? null
        : formatNumber(
            (Date.parse(burn.resetAtUtc) - Date.parse(burn.lastAtUtc)) / 1000,
            "duration",
          ),
      `resets ${dated(burn.resetAtUtc, zone)}`,
    ),
    "</div>",
    renderAhead(data, burn),
    para(LABELS.burnRatePremise),
    closedSources(shortSpan(span, zone), [sourceSpan("status line", burn.span, zone)], entries),
    EVENTS_PANEL,
    "</section>",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * Renders the Burn rate tab's upper part: a card for each open window, the weekly one first.
 * @param data - Report data.
 * @returns Its HTML; "" with no open window, which the section under it says.
 * @see D-121
 */
export function renderBurnCards(data: HtmlReportData): string {
  return [
    ...data.burn.filter((b) => b.window === "seven_day"),
    ...data.burn.filter((b) => b.window !== "seven_day"),
  ]
    .map((burn, i) => burnCard(data, burn, i))
    .join("\n");
}

/**
 * Names a month.
 * @param month - `YYYY-MM`.
 * @param length - `long` for `December 2026`, `short` for `Dec`.
 * @returns The name.
 */
export function monthName(month: string, length: "long" | "short"): string {
  return new Intl.DateTimeFormat("en-US", {
    month: length,
    ...(length === "long" ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(new Date(`${month}-15T00:00:00Z`));
}

/**
 * Writes a month's plan as entered.
 * @param month - The month.
 * @returns E.g. `Max 5x, $100.00`; null when none was entered.
 */
function planOf(month: MonthBar): string | null {
  return month.planUsdPerMonth === null
    ? null
    : `${month.planName ?? PROJECTED_LABELS.planPrice}, ${formatNumber(month.planUsdPerMonth, "usd")}`;
}

/**
 * Renders the obelisks.
 * @param months - The months in order, at least one.
 * @param zone - Display zone.
 * @returns The graphic and its key.
 */
function renderObelisks(months: readonly MonthBar[], zone: string): string {
  const top = Math.max(...months.flatMap((m) => [m.apiListPriceUsd ?? 0, m.planUsdPerMonth ?? 0]));
  /**
   * Places an amount on the graphic.
   * @param usd - The amount.
   * @returns Its height in percent; 0 where every amount is 0.
   */
  const height = (usd: number): string => pct(top === 0 ? 0 : (usd / top) * 100);
  const columns = months.map((m) => {
    const plan = planOf(m);
    // "unknown" for a month nothing was priced in, never $0 (D-005).
    const amount = formatNumber(m.apiListPriceUsd, "usd");
    const name = monthName(m.month, "long");
    const about = [
      `${name}: ${m.apiListPriceUsd === null ? "nothing could be priced" : `${amount} at API list price, projected from ${plural(m.pricedRequests, "request", "requests")}`}.`,
      ...(m.unpricedRequests > 0
        ? [`${plural(m.unpricedRequests, "request", "requests")} with no price, left out.`]
        : []),
      ...(plan === null ? [] : [`${PROJECTED_LABELS.planPrice}: ${plan} per month.`]),
      `Logs ${shortSpan(m.span, zone)}.`,
    ].join(" ");
    return [
      `<button type="button" class="nm-month-col"${eventsAttr(mergeEvents(m.events, m.unpricedEvents))} aria-label="${escapeHtml(`${name}: ${amount}`)}" data-about="${escapeHtml(about)}">`,
      m.apiListPriceUsd === null
        ? ""
        : `<i class="nm-obelisk" style="height:${height(m.apiListPriceUsd)}"></i>`,
      m.planUsdPerMonth === null
        ? ""
        : `<i class="nm-plan" style="bottom:${height(m.planUsdPerMonth)}"></i>`,
      `<b style="bottom:${height(m.apiListPriceUsd ?? 0)}">${escapeHtml(amount)}</b></button>`,
    ].join("");
  });
  const names = months.map((m, i) => {
    // The first month and each January carry the year; a plan is named where it begins.
    const year = i === 0 || m.month.endsWith("-01") ? ` ${m.month.slice(0, 4)}` : "";
    const plan = planOf(m);
    const begins = plan !== null && (i === 0 || planOf(months[i - 1] as MonthBar) !== plan);
    return `<span>${escapeHtml(monthName(m.month, "short") + year)}${begins ? `<small>${escapeHtml(plan)}</small>` : ""}</span>`;
  });
  return [
    `<div class="nm-graphic nm-obelisks" tabindex="0" role="group" aria-label="${escapeHtml(PROJECTED_LABELS.months)}">`,
    `<div style="min-width:${String(months.length * 84)}px"><div class="nm-months">${columns.join("")}</div>`,
    `<div class="nm-month-names" aria-hidden="true">${names.join("")}</div></div></div>`,
    key([
      ["k-price", HTML_LABELS.legendPrice],
      ...(months.some((m) => m.planUsdPerMonth !== null)
        ? ([["k-plan", HTML_LABELS.legendPlan]] as const)
        : []),
    ]),
  ].join("\n");
}

/**
 * Renders the API list price tab's upper part: the latest month's numbers and every month's obelisk.
 * @param data - Report data.
 * @returns The section; "" with no month, which the section under it says.
 * @see D-121
 */
export function renderPriceCard(data: HtmlReportData): string {
  const zone = data.timeZone;
  const { months } = data;
  const latest = months.at(-1);
  if (latest === undefined) {
    return "";
  }
  const before = months.at(-2);
  const span: Span = { from: (months[0] as MonthBar).span.from, to: latest.span.to };
  /**
   * Renders one month's amount.
   * @param month - The month.
   * @returns The figure.
   */
  const amount = (month: MonthBar): string =>
    statTile(
      `${monthName(month.month, "long")}, projected`,
      month.apiListPriceUsd === null ? null : formatNumber(month.apiListPriceUsd, "usd"),
      `at API list price, ${shortSpan(month.span, zone)}`,
      "",
      "Unknown",
    );
  const id = "nm-price";
  const entries: SourceEntry[] = [
    { name: monthName(latest.month, "long"), events: latest.events },
    ...(before === undefined
      ? []
      : [{ name: monthName(before.month, "long"), events: before.events }]),
    { name: PROJECTED_LABELS.unpriced, events: latest.unpricedEvents },
  ];
  return [
    `<section class="panel nm-proj nm-chart" id="${id}" aria-labelledby="${id}-h">`,
    `<p class="eyebrow projected">${escapeHtml(HTML_LABELS.projectedTag)}</p>`,
    `<h3 id="${id}-h">${escapeHtml(PROJECTED_LABELS.months)}${info(id, PROJECTED_LABELS.months, [PROJECTED_LABELS.obelisk, `Months in ${zone}.`, HTML_LABELS.repricing])}</h3>`,
    '<div class="nm-stats">',
    amount(latest),
    before === undefined
      ? statTile("The month before", null, PROJECTED_LABELS.noneBefore)
      : amount(before),
    statTile(
      PROJECTED_LABELS.planPrice,
      latest.planUsdPerMonth === null ? null : formatNumber(latest.planUsdPerMonth, "usd"),
      latest.planUsdPerMonth === null
        ? HTML_LABELS.planHint
        : `${latest.planName ?? "a plan"}, per month`,
      "",
      PROJECTED_LABELS.noPlan,
    ),
    statTile(
      PROJECTED_LABELS.unpriced,
      formatNumber(latest.unpricedRequests, "count"),
      `in ${monthName(latest.month, "long")}, ${PROJECTED_LABELS.leftOut}`,
    ),
    "</div>",
    renderObelisks(months, zone),
    // What the amounts cover, and that they aren't a bill, change what they mean, so they stay in sight.
    para(`${LABELS.apiListPriceScope} ${HTML_LABELS.notABill}`),
    closedSources(shortSpan(span, zone), [sourceSpan("session logs", span, zone)], entries),
    EVENTS_PANEL,
    "</section>",
  ].join("\n");
}

/** The two tabs' styles, placed after the others', whose colors and marks they share. */
export const PROJECTED_STYLE = `
.nm-proj { gap: 10px; }
.nm-ahead { height: 230px; margin-top: 40px; background: color-mix(in oklab, var(--empty) 45%, var(--surface)); }
.nm-lines .nm-read { fill: var(--level); }
.nm-lines .nm-to-come { fill: color-mix(in oklab, var(--silt) 20%, var(--surface)); }
.nm-lines .nm-to-come-line { stroke: var(--silt); stroke-width: 3; stroke-dasharray: 1 7; }
.nm-ahead .nm-now-line { stroke-width: 4; }
.nm-flag { padding: 0; border: 0; background: none; font: inherit; cursor: pointer; }
.nm-flag i { left: -9px; top: -9px; width: 18px; height: 18px; box-sizing: border-box; }
.nm-flag b { left: 0; }
/* At the very edge, the label ends where the card does. */
.nm-tip b.nm-flag-end { transform: translateX(-100%); }
.nm-flag-ahead i { background: var(--surface); border: 3px dotted var(--silt); }
.nm-flag-ahead b { background: var(--surface); color: var(--ink); outline: 2px dotted var(--silt); }
.nm-flag:hover b, .nm-flag:focus-visible b, .nm-flag.nm-sel b { outline: 2px solid var(--ink); }
.nm-flag:focus-visible { outline: none; }
.k-ahead { width: 22px; height: 0; border-top: 3px dotted var(--silt); }
.nm-obelisks { overflow-x: auto; }
.nm-months { display: flex; height: 260px; padding: 34px 20px 0; background: color-mix(in oklab, var(--empty) 45%, var(--surface)); }
.nm-month-col { position: relative; flex: 1 1 0; min-width: 0; padding: 0; border: 0; background: none; font: inherit; color: var(--ink); cursor: pointer; }
.nm-obelisk { position: absolute; bottom: 0; left: 50%; width: min(64px, 56%); transform: translateX(-50%); background: color-mix(in oklab, var(--silt) 62%, var(--surface)); clip-path: polygon(50% 0, 90% min(18px, 50%), 100% 100%, 0 100%, 10% min(18px, 50%)); }
.nm-plan { position: absolute; left: 0; right: 0; border-top: 2px dashed var(--ink-2); }
/* Over the plan's line where the two meet. */
.nm-month-col b { z-index: 1; background: color-mix(in oklab, var(--empty) 45%, var(--surface)); position: absolute; left: 50%; transform: translateX(-50%); margin-bottom: 5px; padding: 0 5px; border-radius: 4px; font-size: 14px; font-weight: 650; font-variant-numeric: tabular-nums; white-space: nowrap; }
.nm-month-col:hover b, .nm-month-col:focus-visible b, .nm-month-col.nm-sel b { background: var(--surface); outline: 2px solid var(--ink); }
.nm-month-col:focus-visible { outline: none; }
.nm-month-names { display: flex; padding: 0 20px; background: var(--pool-deep); color: #fff; font-size: 13.5px; }
.nm-month-names span { flex: 1 1 0; min-width: 0; padding: 9px 0; text-align: center; white-space: nowrap; }
.nm-month-names small { display: block; font-size: 12px; }
@media print { .nm-obelisks { overflow: visible; } .nm-obelisk { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
`;
