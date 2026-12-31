/**
 * @file The HTML report's charts (step G1.2, D-070). Each exported function turns contract types
 * into one inline `<svg>` element as text: pure and deterministic, with no DOM, no clock, and no
 * randomness, so the page (G1.3) embeds the string and a test reads it in Node.
 *
 * Implements README "MVP scope" and "Measurement Principles" as pictures:
 * - every drawn column, bar, point, and hit flag carries `data-events` with the raw line IDs of the
 *   events behind it, and a `<title>` stating its value and what it is (principle 4); the one
 *   exception is a coverage bar, which draws a span rather than events, so it has only a title;
 * - every chart whose input carries times states the span it covers (principle 5);
 * - the month chart says "projected" in its own label (principles 2 and 3).
 *
 * Usage charts draw only the user's own 100% line, never a Pro or Max limit (D-009, D-070), and
 * their scale reaches above 100% whenever a reading does (D-068). A window is `(window, reset)`
 * (D-024), and readings are dated by their API response (D-045). Colors are CSS variables the page
 * defines for both themes; text always wears a text color, never a series color. Source text is
 * ASCII (D-063). See D-024, D-045, D-063, D-068, D-070.
 */
import type {
  BurnWindow,
  ChartOptions,
  EventRef,
  LockoutBar,
  RenderChart,
  SeriesPoint,
  WindowSeries,
} from "./html-contract.js";
import { formatCoverage, formatDuration, formatInstant, formatNumber } from "./format.js";
import { escapeHtml } from "./html-parts.js";
import type { BurnRateRow } from "./queries.js";
import { LABELS, autoContinuedText, describeBurnRate, plural, windowName } from "./render.js";

/** Attributes of one SVG element, written in insertion order; an undefined value is left out. */
type Attrs = Readonly<Record<string, string | number | undefined>>;

/** The percentage plot shared by the gauge and a window's line, so both read on the same ruler. */
const PLOT = {
  /**
   * Room above the plot: the 100% key on the first row, group or reset labels on the second, and
   * hit flags below that. Labels drawn on the plot itself collided with columns and the reset.
   */
  top: 56,
  /** Baseline of the first label row above the plot (the 100% key). */
  keyRow: 14,
  /** Baseline of the second label row above the plot (group names, the reset). */
  labelRow: 34,
  /** Plot height; 220 makes a 0 to 110% scale exactly 2 units per percentage point. */
  height: 220,
  /** Room left of the plot for the percentage labels. */
  left: 44,
  /** Room right of the plot. */
  right: 12,
  /** Room below the plot for the column labels and the span caption. */
  bottom: 60,
} as const;

/** Most minor ticks the percentage scale draws before it widens its step, so it stays legible. */
const MAX_MINOR_TICKS = 24;

/** Label text for the user's own 100% line: the only limit any usage chart draws (D-009, D-070). */
const LIMIT_LABEL = "100%, your plan's limit";

/**
 * Writes a coordinate. Rounding here is display rounding: every position is computed unrounded.
 * @param value - A coordinate or length in viewBox units.
 * @returns At most two decimals, trailing zeros dropped; `-0` is written `0`.
 */
function num(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Writes an element's attributes.
 * @param attributes - Name to value; numbers are coordinates, strings are escaped.
 * @returns ` name="value"` pairs, in insertion order, skipping undefined values.
 */
function attrs(attributes: Attrs): string {
  return Object.entries(attributes)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(
      ([name, value]) => ` ${name}="${typeof value === "number" ? num(value) : escapeHtml(value)}"`,
    )
    .join("");
}

/**
 * Writes one SVG element.
 * @param tag - Element name.
 * @param attributes - Its attributes.
 * @param children - SVG text inside it, already escaped; empty writes a self-closing element.
 * @returns The element as SVG text.
 */
function el(tag: string, attributes: Attrs, children = ""): string {
  return children === ""
    ? `<${tag}${attrs(attributes)}/>`
    : `<${tag}${attrs(attributes)}>${children}</${tag}>`;
}

/**
 * Writes a `<title>` child, which browsers show on hover and screen readers read.
 * @param text - What the element is and its value, in the report's wording.
 * @returns The escaped element.
 */
function title(text: string): string {
  return `<title>${escapeHtml(text)}</title>`;
}

/**
 * Writes a text element in a text color (series colors are for drawn elements only).
 * @param x - Anchor x.
 * @param y - Baseline y.
 * @param content - The text, escaped here.
 * @param attributes - Extra attributes; `fill` defaults to the muted text color.
 * @returns The element as SVG text.
 */
function text(x: number, y: number, content: string, attributes: Attrs = {}): string {
  return el("text", { x, y, fill: "var(--muted)", ...attributes }, escapeHtml(content));
}

/**
 * Writes the `data-events` value for a drawn element (principle 4).
 * @param ids - Raw line IDs.
 * @returns The IDs separated by single spaces; empty when there are none.
 */
function eventList(ids: EventRef): string {
  return ids.join(" ");
}

/**
 * Finds the earliest and latest of some instants.
 * @param isos - ISO-8601 instants.
 * @returns The earliest and latest as given, or null when there are none.
 */
function extent(isos: readonly string[]): { from: string; to: string } | null {
  if (isos.length === 0) {
    return null;
  }
  // Compare as instants, not as text, so a differently written offset can't reorder them.
  const sorted = [...isos].sort((a, b) => Date.parse(a) - Date.parse(b));
  return { from: sorted[0] as string, to: sorted[sorted.length - 1] as string };
}

/**
 * Writes a chart's root element.
 * @param kind - Short chart name; the root gets class `nm-chart-<kind>`, apart from the element classes.
 * @param options - Width and zone.
 * @param height - viewBox height.
 * @param label - The accessible name: what the chart shows and its span.
 * @param body - Child SVG text.
 * @param extra - Extra root attributes (the window series carries `data-series`).
 * @returns The `<svg>` element.
 */
function svg(
  kind: string,
  options: ChartOptions,
  height: number,
  label: string,
  body: readonly string[],
  extra: Attrs = {},
): string {
  // No xmlns: the element is embedded inline in HTML, which needs none, and the namespace URI
  // would be the only URL in a file that promises to make no network requests (D-070).
  return el(
    "svg",
    {
      class: `nm-chart nm-chart-${kind}`,
      viewBox: `0 0 ${num(options.width)} ${num(height)}`,
      preserveAspectRatio: "xMinYMin meet",
      role: "img",
      "aria-label": label,
      "font-size": 11,
      ...extra,
    },
    body.join(""),
  );
}

/**
 * Writes the chart shown for empty input: a label and no drawn data elements.
 * @param kind - Short chart name.
 * @param options - Width and zone.
 * @param label - What the chart would show.
 * @param extra - Extra root attributes.
 * @returns A small `<svg>` saying "No data".
 */
function noData(kind: string, options: ChartOptions, label: string, extra: Attrs = {}): string {
  return svg(
    kind,
    options,
    40,
    `${label}: No data`,
    [text(0, 24, "No data", { class: "nm-empty" })],
    extra,
  );
}

/** A percentage scale: 0 to `top`, a small tick every `minor`, a number every second tick. */
interface PercentScale {
  /** The highest percentage the scale reaches; always above 100 and above every value. */
  readonly top: number;
  /** Percentage points between small ticks: 10 unless the values need a wider step. */
  readonly minor: number;
}

/**
 * Chooses a percentage scale that reaches above 100% and above every value (D-068).
 *
 * The scale is one minor step past the highest of 100 and the values, so a reading of exactly
 * 100 or 103 still has room above it. Steps run 10, 20, 50, 100, ... so a stray very large valid
 * reading (anything below the epoch check, D-068) widens the ticks instead of drawing hundreds.
 * @param values - Percentages to fit; null and non-finite values are ignored.
 * @returns The scale.
 */
function percentScale(values: readonly (number | null)[]): PercentScale {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const reach = Math.max(100, ...finite);
  let step = 0;
  let minor = 10;
  while (Math.floor(reach / minor) + 1 > MAX_MINOR_TICKS) {
    step += 1;
    minor = oneTwoFive(step) * 10;
  }
  return { top: (Math.floor(reach / minor) + 1) * minor, minor };
}

/**
 * The 1, 2, 5, 10, 20, 50, ... sequence, for tick steps a reader can add up at a glance.
 * @param index - Position in the sequence, from 0.
 * @returns The value at that position.
 */
function oneTwoFive(index: number): number {
  const digit = index % 3 === 0 ? 1 : index % 3 === 1 ? 2 : 5;
  return digit * 10 ** Math.floor(index / 3);
}

/**
 * Places a percentage on the shared plot.
 * @param scale - The chart's scale.
 * @param percent - A percentage, possibly above 100 (D-068).
 * @returns Its y coordinate: {@link PLOT}.top at the scale's top, top plus height at 0.
 */
function percentY(scale: PercentScale, percent: number): number {
  return PLOT.top + ((scale.top - percent) / scale.top) * PLOT.height;
}

/**
 * The readings a usage line joins: those that aren't stale (D-089). A stale reading is below an
 * earlier one in its window, so joining it would draw usage falling, which it can't.
 * @param points - A window's readings in time order.
 * @returns The ones the line passes through.
 */
function onLine(points: readonly SeriesPoint[]): SeriesPoint[] {
  return points.filter((p) => !p.stale);
}

/**
 * A reading's marker: filled on the line, hollow and muted off it when stale (D-089).
 * @param p - The reading.
 * @returns The circle's size and paint.
 */
function pointStyle(p: SeriesPoint): Record<string, string | number> {
  // A ring in the surface color keeps overlapping points apart.
  return p.stale
    ? { r: 3, fill: "var(--surface)", stroke: "var(--muted)", "stroke-width": 1.5 }
    : { r: 4, fill: "var(--water)", stroke: "var(--surface)", "stroke-width": 2 };
}

/**
 * A reading's hover title, saying when it's stale and why it's off the line (D-089).
 * @param p - The reading.
 * @param tz - Display zone.
 * @returns The title text.
 */
function pointTitle(p: SeriesPoint, tz: string): string {
  const reading = `${formatNumber(p.used, "percent")} at ${formatInstant(p.atUtc, tz)}`;
  return p.stale
    ? `Stale reading ${reading}: below an earlier reading in this window, so not used`
    : `Observed usage ${reading}`;
}

/**
 * Draws the graduated percentage scale and the user's own 100% line.
 * @param scale - The chart's scale.
 * @param left - Plot's left edge.
 * @param right - Plot's right edge.
 * @returns Grid lines, small ticks, labels, and the dashed 100% line.
 */
function percentAxis(scale: PercentScale, left: number, right: number): string[] {
  const parts: string[] = [];
  // Multiply rather than accumulate, so no floating-point drift moves a tick.
  for (let k = 0; k * scale.minor <= scale.top; k += 1) {
    const percent = k * scale.minor;
    const y = percentY(scale, percent);
    if (k % 2 === 0) {
      // A recessive hairline and a number every second tick; the baseline is one step stronger.
      parts.push(
        el("line", {
          class: "nm-grid",
          x1: left,
          x2: right,
          y1: y,
          y2: y,
          stroke: percent === 0 ? "var(--axis)" : "var(--grid)",
          "stroke-width": 1,
        }),
        text(left - 7, y + 3.5, formatNumber(percent, "percent"), {
          class: "nm-tick",
          "text-anchor": "end",
        }),
      );
    } else {
      // The small graduation between numbers, drawn at the axis only, like a stone gauge.
      parts.push(
        el("line", {
          class: "nm-tick",
          x1: left - 4,
          x2: left,
          y1: y,
          y2: y,
          stroke: "var(--axis)",
          "stroke-width": 1,
        }),
      );
    }
  }
  // The only limit line on a usage chart: the user's own plan at 100% (D-009, D-070).
  const limitY = percentY(scale, 100);
  parts.push(
    el("line", {
      class: "nm-limit",
      x1: left,
      x2: right,
      y1: limitY,
      y2: limitY,
      stroke: "var(--limit)",
      "stroke-width": 1.5,
      "stroke-dasharray": "5 4",
    }),
    // Its key sits above the plot, where no column, point, or reset label can cover it.
    el("line", {
      class: "nm-limit-key",
      x1: left,
      x2: left + 18,
      y1: PLOT.keyRow - 4,
      y2: PLOT.keyRow - 4,
      stroke: "var(--limit)",
      "stroke-width": 1.5,
      "stroke-dasharray": "5 4",
    }),
    text(left + 24, PLOT.keyRow, LIMIT_LABEL, { class: "nm-label", fill: "var(--ink-2)" }),
  );
  return parts;
}

/**
 * Names a window instance for titles and labels.
 * @param window - `five_hour` or `seven_day`.
 * @param resetAtUtc - The window's reset.
 * @param timeZone - Display zone.
 * @returns E.g. `5-hour window resetting 2026-09-03 13:00`.
 */
function windowTitle(window: string, resetAtUtc: string, timeZone: string): string {
  return `${windowName(window)} window resetting ${formatInstant(resetAtUtc, timeZone)}`;
}

/**
 * One window's usage over time: a 2px line through its readings, a point at each reading, a flag
 * at each limit hit, the user's own 100% line, and the reset (D-045, D-068, D-070).
 *
 * The time axis runs from the first reading or hit to the reset (or to a later hit, if any), and
 * the percentage axis is the gauge's, so a column and its line read on the same ruler.
 * @param series - The window's readings and hits.
 * @param options - Width and zone.
 * @returns One `<svg>` whose `data-series` is `<window>|<reset>`; a "No data" svg, with the same
 *   `data-series`, when the window has no readings.
 */
export const renderWindowSeries: RenderChart<WindowSeries> = (series, options) => {
  const tz = options.timeZone;
  const name = windowTitle(series.window, series.resetAtUtc, tz);
  const identity = { "data-series": `${series.window}|${series.resetAtUtc}` };
  const label = `${name}: observed usage over time`;
  if (series.points.length === 0) {
    return noData("series", options, label, identity);
  }
  const scale = percentScale(series.points.map((p) => p.used));
  const reset = Date.parse(series.resetAtUtc);
  const times = [...series.points, ...series.hits].map((p) => Date.parse(p.atUtc));
  const from = Math.min(...times);
  const to = Math.max(reset, ...times);
  // A single instant still needs a width to divide by; one millisecond keeps it at the left edge.
  const duration = Math.max(1, to - from);
  const left = PLOT.left;
  const right = options.width - PLOT.right;
  const top = percentY(scale, scale.top);
  const baseline = percentY(scale, 0);
  /**
   * Places an instant on the time axis.
   * @param iso - ISO-8601 instant.
   * @returns Its x coordinate.
   */
  const timeX = (iso: string): number =>
    left + ((Date.parse(iso) - from) / duration) * (right - left);
  const parts = percentAxis(scale, left, right);
  const resetX = timeX(series.resetAtUtc);
  const resetLabel = `${LABELS.columns.resets} ${formatInstant(series.resetAtUtc, tz)}`;
  parts.push(
    el("line", {
      class: "nm-reset",
      x1: resetX,
      x2: resetX,
      y1: top,
      y2: baseline,
      stroke: "var(--ink-2)",
      "stroke-width": 1,
    }),
    // Above the plot, ending at the reset line; when the reset is too near the left edge for the
    // label to fit before it, the label starts at the line instead.
    resetX - left >= 160
      ? text(resetX, PLOT.labelRow, resetLabel, {
          class: "nm-label",
          "text-anchor": "end",
          fill: "var(--ink-2)",
        })
      : text(resetX, PLOT.labelRow, resetLabel, { class: "nm-label", fill: "var(--ink-2)" }),
  );
  // Hit flags first, so the line and its points draw over the flag staffs.
  for (const hit of series.hits) {
    const x = timeX(hit.atUtc);
    parts.push(
      el(
        "path",
        {
          class: "nm-data nm-hit",
          "data-events": String(hit.event),
          // A staff from the baseline to the top, and a small pennant at the top.
          d: `M${num(x)} ${num(baseline)}V${num(top)}M${num(x)} ${num(top)}h8l-8 5z`,
          fill: "var(--limit)",
          stroke: "var(--limit)",
          "stroke-width": 1.5,
        },
        title(`Limit hit at ${formatInstant(hit.atUtc, tz)}`),
      ),
    );
  }
  const readings = extent(series.points.map((p) => p.atUtc)) as { from: string; to: string };
  const span = `Readings ${formatCoverage(readings.from, readings.to, tz)}`;
  parts.push(
    el(
      "path",
      {
        class: "nm-data nm-line",
        "data-events": eventList(onLine(series.points).map((p) => p.event)),
        d: onLine(series.points)
          .map(
            (p, i) =>
              `${i === 0 ? "M" : "L"}${num(timeX(p.atUtc))} ${num(percentY(scale, p.used))}`,
          )
          .join(""),
        fill: "none",
        stroke: "var(--water)",
        "stroke-width": 2,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      },
      title(
        `Observed usage in the ${name}, ${plural(series.points.length, "reading", "readings")}`,
      ),
    ),
    ...series.points.map((p) =>
      el(
        "circle",
        {
          class: "nm-data nm-point",
          "data-events": String(p.event),
          cx: timeX(p.atUtc),
          cy: percentY(scale, p.used),
          ...pointStyle(p),
        },
        title(pointTitle(p, tz)),
      ),
    ),
    text(left, baseline + 16, formatInstant(new Date(from).toISOString(), tz)),
  );
  if (to > reset) {
    // A hit logged after the reset extends the axis; label its end so the extra reach is visible.
    parts.push(
      text(right, baseline + 16, formatInstant(new Date(to).toISOString(), tz), {
        "text-anchor": "end",
      }),
    );
  }
  parts.push(text(left, baseline + 54, span, { class: "nm-span" }));
  return svg(
    "series",
    options,
    PLOT.top + PLOT.height + PLOT.bottom,
    `${label}, ${plural(series.points.length, "reading", "readings")}, ${plural(series.hits.length, "limit hit", "limit hits")}. ${span}`,
    parts,
    identity,
  );
};

/**
 * States a lockout's logged resumption in the text report's words (D-077).
 * @param bar - A lockout with at least one marker.
 * @returns E.g. `Resumed by Claude Code (logged auto-continuation): 1 session, 46 s after the reset`.
 */
export function resumedText(bar: LockoutBar): string {
  const text = autoContinuedText({
    auto_continuations: bar.autoContinuations,
    first_auto_continuation_seconds: bar.firstAutoContinuationSeconds,
  }).replace(/^; /, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Describes what followed a lockout's reset.
 * @param bar - The lockout.
 * @returns The reset-to-next-request text, or why there is none.
 */
export function afterReset(bar: LockoutBar): string {
  if (bar.resetToNextRequestSeconds !== null) {
    return `${formatDuration(bar.resetToNextRequestSeconds)} ${LABELS.resetToNextRequest}`;
  }
  return bar.resetAfterCoverage
    ? "the reset came after the logs end"
    : "no Claude Code request followed the reset";
}

/**
 * Turns a burn window back into the `proj_burn_rate` row it was read from, so the page can state it
 * with the text report's own sentence and the two can never word it differently.
 * @param burn - The window's projection.
 * @returns The row; `window_open` is 1, since only open windows are loaded.
 */
export function burnRow(burn: BurnWindow): BurnRateRow {
  return {
    window: burn.window,
    reset_at_utc: burn.resetAtUtc,
    window_start_utc: burn.windowStartUtc,
    last_used_percentage: burn.last,
    last_reading_at_utc: burn.lastAtUtc,
    window_open: 1,
    // The page loads only windows still open at the report's time (D-083).
    open_at_report: 1,
    limit_reached: burn.limitReached ? 1 : 0,
    projected_percentage_points_per_hour: burn.ratePerHour,
    projected_limit_at_utc: burn.projectedLimitAtUtc,
    projected_limit_before_reset: burn.limitBeforeReset ? 1 : 0,
    covers_from: burn.span.from,
    covers_to: burn.span.to,
  };
}

/**
 * States a burn rate in the text report's words (`describeBurnRate`), without its indent, for the
 * projection's title: what it starts from, the rate, and when it reaches 100%.
 * @param burn - The window's projection.
 * @param tz - Display zone.
 * @returns One sentence; it says "projected" unless the limit was already reached.
 */
export function burnSentence(burn: BurnWindow, tz: string): string {
  return describeBurnRate(burnRow(burn), tz).trim();
}
