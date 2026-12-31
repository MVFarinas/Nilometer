/**
 * @file The HTML page's shared building blocks: its wording, escaping, tables, chart sections and
 * the attributes that tie a number to its events. `viewer/html.ts` and `viewer/html-overview.ts`
 * both build on them (D-111).
 *
 * Implements README section Measurement Principles for every part of the page alike: a number
 * carries its raw line IDs (principle 4) and a section states its span (principle 5). See D-063
 * (ASCII only), D-070, D-091 (explanations behind an "i").
 */
import { formatCoverage, formatInstant, formatNumber, printable } from "./format.js";
import type {
  CoverageRow,
  EventRef,
  HtmlReportData,
  PlanPeriodRef,
  RepoBar,
  Span,
  WindowSeries,
} from "./html-contract.js";
import {
  LABELS,
  displayPath,
  planPeriodMonths,
  planPeriodName,
  plural,
  windowName,
} from "./render.js";

/**
 * Visible text that is new with the HTML report. The text report's wording stays in `LABELS`; these
 * follow the add-metric skill's section 2, and the banned-phrase guard reads the whole page.
 */
export const HTML_LABELS = {
  // The footer's pop-up (D-113): one bullet each. A saved page, a served one (D-097), and what
  // combining machines adds to either (D-103).
  privacyTitle: "Privacy Policy",
  privacy: [
    "This page makes no network requests.",
    "It holds session IDs and the paths of your session logs, like nilometer explain output. Think before sharing the file.",
  ],
  privacyServed: [
    "This page comes from your own computer (127.0.0.1), while nilometer view runs.",
    "Refresh reads new log lines and rebuilds the page.",
    "It holds session IDs and the paths of your session logs.",
  ],
  privacyLocal: "None of your data leaves this computer.",
  privacyCombining:
    "You turned on combining machines, so times, models, token counts, limit hits, status line readings, session and message IDs and a hash of your Claude account are also written to the folder you chose. Your sync provider moves them. No prompts, responses, file paths or project names are written there.",
  close: "Close",
  refresh: "Refresh",
  refreshHint: "Read new log lines and status line readings, then rebuild this page",
  refreshing: "Reading new log lines and rebuilding the page",
  refreshFailed: "Refresh failed",
  refreshStopped: "Couldn't reach nilometer view. Is it still running in your terminal?",
  tableView: "Table view",
  over100: "Readings above 100% are shown as recorded.",
  // D-087 (step G3.2): the section's heading and table columns; its sentences are the text report's.
  crossingsHeading: "Weekly windows at 75% and 90%",
  level: "Level",
  firstReading: "First reading at or above",
  usageAtReading: "Usage at that reading",
  timeLeft: "Time left before the reset",
  peakAt: "Peak reading at",
  limitHits: "Limit hits",
  time: "Time",
  event: "Event",
  usage: "Observed usage",
  reading: "Status line reading",
  hit: "Limit hit",
  lockoutFrom: "First limit hit",
  lockoutUntil: "Reset",
  lockoutElapsed: "Elapsed lockout time",
  lockoutDefinition:
    "Each lockout runs from its first limit hit to the window's reset; overlapping lockouts are counted once.",
  hits: "Limit hits",
  lockoutCaveat:
    "Each lockout runs from its first limit hit to the window's reset. What happened during it isn't observed.",
  noLockouts: "No lockouts in the covered span.",
  lockoutsAll: "Every lockout recorded",
  limitColumn: "Limit",
  noRequestAfter: "no request after the reset in the logs",
  resetAfterLogs: "reset came after the logs end",
  models: "Claude Code output tokens by model",
  noRequests: "No Claude Code requests in the logs yet.",
  projectedTag: "Projected",
  legendPrice: "Observed tokens at API list price",
  legendPlan: "Plan price entered for that month",
  repricing:
    "Only the plan price is a price. The amounts reprice the tokens observed at API list rates; they aren't a bill, because paying per token changes how people work.",
  // D-091: the caveat that stays beside the bars; the reasoning above is behind the section's "i".
  notABill: "Only the plan price is a price: the amounts aren't a bill.",
  unpricedNote:
    "Unpriced requests have no verified rate and are left out of the amounts, not counted as $0. Newer prices: nilometer prices update.",
  planHint:
    "To show a plan price beside these amounts: plan-price set <YYYY-MM> <usd> --name <plan>",
  // Step G2.1 (D-084): the tabs, the overview, and the two charts new to the page.
  tabsLabel: "Report views",
  observedGroup: "Observed",
  projectedGroup: "Projected: estimates, not observations",
  tabOverview: "Overview",
  tabWindows: "Usage windows",
  tabInterruptions: "Interruptions",
  tabUsage: "Where it went",
  tabBurn: "Burn rate",
  tabPrice: "API list price",
  openTab: "Open tab",
  /** The page's name; the text report's title stands under it. */
  pageTitle: "Nilometer",
  repos: "Claude Code output tokens by repository",
  repoCaveat:
    "Worktrees and subfolders count as their repository. A directory that no longer exists keeps its last known repository and is drawn faded.",
  noOpenWindow: "No open usage window in the status line readings.",
  lastFrom: "Last observed usage the projection starts from",
  byPlanCaption: "Lockouts by plan period",
  resumedColumn: "Resumed by Claude Code",
  limitProjectedFor: "Limit projected for",
} as const;

/** Which character each HTML-special character becomes. */
const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Makes text from the logs or a label safe to place in HTML text or a quoted attribute.
 *
 * Model names and paths come from data an attacker can influence (D-050), so the five special
 * characters become entities. Control characters are first written as visible escapes, as the text
 * report does, and anything outside printable ASCII becomes a numeric character reference, so the
 * file stays ASCII whatever the logs hold (D-063). A lone surrogate names no character, so it is
 * written as the replacement character U+FFFD, as a browser would show it.
 * @param value - Any text.
 * @returns The escaped text; never throws.
 * @example
 * escapeHtml('a<b & "c"'); // "a&lt;b &amp; &quot;c&quot;"
 * escapeHtml("caf\u00e9"); // "caf&#xe9;"
 */
export function escapeHtml(value: string): string {
  // `u` so an astral character is one code point and one reference, not two broken surrogates.
  return printable(value).replace(/[&<>"']|[^ -~]/gu, (char) => {
    // A regex match is never empty, so the first code point always exists.
    const code = char.codePointAt(0) as number;
    const shown = code >= 0xd800 && code <= 0xdfff ? 0xfffd : code;
    return ENTITIES[char] ?? `&#x${shown.toString(16)};`;
  });
}

/**
 * Serializes data for a `<script type="application/json">` block.
 *
 * A `<` inside the JSON could close the tag early (`</script>` in a path) or open a comment, so it
 * is written as the six-character JSON escape backslash-u-003c, which JSON.parse reads back as the
 * same character. `>` and `&` become their escapes (u003e, u0026) the same way for good measure,
 * and every character outside printable ASCII is escaped as well, one UTF-16 unit at a time, which
 * is valid JSON and keeps the file ASCII (D-063).
 * @param value - Any JSON-serializable value.
 * @returns JSON text safe to place between the script tags; never throws for plain data.
 */
export function embedJson(value: unknown): string {
  // No `u` flag: an astral character must become its two surrogate escapes, which JSON requires.
  return JSON.stringify(value).replace(
    /[<>&]|[^ -~]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * Merges event lists into one, each ID once, in ascending raw line order.
 * @param lists - Event lists, possibly overlapping.
 * @returns The union, sorted.
 */
export function mergeEvents(...lists: readonly EventRef[]): number[] {
  return [...new Set(lists.flat())].sort((a, b) => a - b);
}

/**
 * Builds the `data-events` attribute the page script reads (principle 4).
 * @param events - Raw line IDs.
 * @returns ` data-events="1 2 3"`, with a leading space so it can follow a tag name.
 */
export function eventsAttr(events: EventRef): string {
  return ` data-events="${events.join(" ")}"`;
}

/**
 * States a span with the source it comes from.
 * @param source - `session logs` or `status line`, as the text report writes it.
 * @param span - The span; nulls mean no data yet.
 * @param timeZone - Display zone.
 * @returns E.g. `session logs 2026-09-03 10:00 to 13:05 (UTC)`.
 */
export function sourceSpan(source: string, span: Span, timeZone: string): string {
  return `${source} ${formatCoverage(span.from, span.to, timeZone)}`;
}

/**
 * Finds one source's coverage.
 * @param data - Report data.
 * @param source - Which source.
 * @returns Its span, or an empty span when the source has no row.
 */
export function coverageOf(data: HtmlReportData, source: CoverageRow["source"]): Span {
  return data.coverage.find((row) => row.source === source)?.span ?? { from: null, to: null };
}

/** One table cell: its text and, for a number, the events behind it. */
export interface Cell {
  /** Display text, unescaped. */
  readonly text: string;
  /** Raw line IDs behind the value; omitted for text that isn't a measured number. */
  readonly events?: EventRef;
  /** True for a number, which is right-aligned. */
  readonly numeric?: boolean;
}

/** One table row: the name the script shows for its cells, and the cells. */
export interface Row {
  /** Names the row in an event panel's label, e.g. `5-hour window resetting 2026-09-03 13:00`. */
  readonly name: string;
  /** The row's cells, in column order. */
  readonly cells: readonly Cell[];
}

/**
 * Builds a plain text cell.
 * @param text - Display text.
 * @returns The cell.
 */
export function textCell(text: string): Cell {
  return { text };
}

/**
 * Builds a number cell that resolves to its events.
 * @param text - The formatted number.
 * @param events - Raw line IDs behind it.
 * @returns The cell.
 */
export function numberCell(text: string, events: EventRef): Cell {
  return { text, events, numeric: true };
}

/**
 * Renders a chart's table view, readable without JavaScript and by a screen reader (D-070).
 *
 * Built here from the same data as the chart, so the table and the picture can't disagree. A cell
 * with events carries `data-events` and a label naming its column and row, so a keyboard user can
 * list the events behind any number from the table too.
 * @param caption - What the table shows.
 * @param headers - Column names.
 * @param rows - The rows.
 * @param open - True to show the table expanded, for a split a tab exists to show (D-075).
 * @returns A `<details>` holding the table, closed unless `open`.
 */
export function tableView(
  caption: string,
  headers: readonly string[],
  rows: readonly Row[],
  open = false,
): string {
  // A column of numbers has its header right-aligned too, over the numbers it names.
  const head = headers
    .map((header, column) => {
      const numeric = rows.some((row) => row.cells[column]?.numeric === true);
      return `<th scope="col"${numeric ? ' class="num"' : ""}>${escapeHtml(header)}</th>`;
    })
    .join("");
  const body = rows
    .map((row) => {
      const cells = row.cells
        .map((cell, column) => {
          const numeric = cell.numeric === true ? ' class="num"' : "";
          const events =
            cell.events === undefined
              ? ""
              : // Rows are built beside their headers, one cell per column, so the header exists.
                `${eventsAttr(cell.events)} data-label="${escapeHtml(`${String(headers[column])}, ${row.name}`)}"`;
          return `<td${numeric}${events}>${escapeHtml(cell.text)}</td>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("\n");
  return [
    `<details class="nm-table"${open ? " open" : ""}><summary>${escapeHtml(`${HTML_LABELS.tableView}: ${caption}`)}</summary>`,
    `<div class="table-scroll"><table><caption>${escapeHtml(caption)}</caption>`,
    `<thead><tr>${head}</tr></thead>`,
    `<tbody>\n${body}\n</tbody></table></div></details>`,
  ].join("\n");
}

/** What one chart section holds. */
export interface SectionParts {
  /** The section's `id`, which the order guard reads. */
  readonly id: string;
  /** Heading text, unescaped. */
  readonly heading: string;
  /** The span line, unescaped, starting with "Covers:" (principle 5). */
  readonly span: string;
  /** HTML placed under the span. */
  readonly body: string;
  /** A small tag above the heading, unescaped; used to say "Projected" in the label itself. */
  readonly tag?: string;
  /**
   * Explanations for the heading's disclosure (D-091), one paragraph each, unescaped: how a number
   * is computed, why, what a term means. A caveat that changes what a number means stays in the body.
   */
  readonly info?: readonly string[];
}

/**
 * Renders an explanation behind a small "i" button (D-091). It opens on hover, keyboard focus, or a
 * tap, works without the script through CSS, and prints in full. Its text is in the page either
 * way, so the banned-phrase guard reads it.
 * @param id - Unique among the page's disclosures; the text's element takes `${id}-info`.
 * @param about - What it explains, for the button's accessible name.
 * @param paragraphs - The explanation, one paragraph each, unescaped.
 * @returns The disclosure's HTML, inline.
 */
export function info(id: string, about: string, paragraphs: readonly string[]): string {
  const text = paragraphs.map((p) => `<span>${escapeHtml(p)}</span>`).join("");
  return `<span class="nm-info"><button type="button" class="nm-info-btn" aria-expanded="false" aria-controls="${id}-info" aria-label="${escapeHtml(`About: ${about}`)}">i</button><span class="nm-info-text" id="${id}-info" role="note">${text}</span></span>`;
}

/**
 * Wraps a chart in its section: heading, span, body, and a hidden panel the script fills with the
 * events behind a selected element.
 * @param parts - The section's parts.
 * @returns The section HTML.
 */
export function chartSection(parts: SectionParts): string {
  const tag =
    parts.tag === undefined ? "" : `<p class="eyebrow projected">${escapeHtml(parts.tag)}</p>\n`;
  return [
    `<section class="panel nm-chart" id="${parts.id}" aria-labelledby="${parts.id}-h">`,
    `${tag}<div class="panel-title"><h3 id="${parts.id}-h">${escapeHtml(parts.heading)}${
      parts.info === undefined ? "" : info(parts.id, parts.heading, parts.info)
    }</h3>`,
    `<p class="span">${escapeHtml(parts.span)}</p></div>`,
    parts.body,
    // Hidden until the script fills it: without JavaScript it would be an empty box.
    '<div class="nm-events" aria-live="polite" hidden></div>',
    "</section>",
  ].join("\n");
}

/**
 * Wraps chart SVG so CSS can scale it.
 * @param svg - SVG text from a chart function.
 * @returns The wrapped chart.
 */
export function plot(svg: string): string {
  return `<div class="plot">${svg}</div>`;
}

/**
 * Renders a paragraph of escaped text.
 * @param text - Text, unescaped.
 * @param className - CSS class.
 * @returns The paragraph.
 */
export function para(text: string, className = "caveat"): string {
  return `<p class="${className}">${escapeHtml(text)}</p>`;
}

/**
 * Renders a paragraph stating a count, which resolves to the events behind it like any drawn
 * element (principle 4): the script lists them when the paragraph is selected.
 * @param text - The line, unescaped, with the count in it.
 * @param events - Raw line IDs behind the count.
 * @param label - Names the count at the head of its events list.
 * @param className - CSS class.
 * @returns The paragraph.
 */
export function countPara(
  text: string,
  events: EventRef,
  label: string,
  className = "caveat",
): string {
  return `<p class="${className}"${eventsAttr(events)} data-label="${escapeHtml(label)}">${escapeHtml(text)}</p>`;
}

/**
 * Renders a line of split counts in the text report's phrasing, each count its own element with
 * its own events, so every number on the line resolves to exactly the hits behind it (principle 4).
 * @param parts - Each split: its phrase before the count, the count, its events, and its name at
 *   the head of an events list.
 * @returns The paragraph, with the visible text `a: 1 | b: 2`.
 */
export function splitPara(
  parts: readonly {
    readonly phrase: string;
    readonly count: number;
    readonly events: EventRef;
    readonly name: string;
  }[],
): string {
  // Only the parts that happened: a zero says nothing, and a split with one part left is the total
  // above it again. The text report keeps every part (2026-10-22 click-through, D-091).
  const shown = parts.filter((part) => part.count > 0);
  if (shown.length <= 1) {
    return "";
  }
  const counts = shown.map(
    (part) =>
      `${escapeHtml(part.phrase)}: <span class="num"${eventsAttr(part.events)} data-label="${escapeHtml(part.name)}">${escapeHtml(formatNumber(part.count, "count"))}</span>`,
  );
  return `<p class="sub">${counts.join(" | ")}</p>`;
}

/**
 * Says how many limit hits belong to no window shown (D-023's membership rule in the contract).
 * Singular and plural differ past the count itself.
 * @param count - Hits in no window; above zero.
 * @returns The line, unescaped.
 */
export function noWindowText(count: number): string {
  const one = count === 1;
  // The three ways a hit misses every window, as the contract's membership rule defines them.
  return one
    ? "1 limit hit isn't in any window shown: its window is unknown, it has no time, or no counted window of its kind holds its time."
    : `${plural(count, "limit hit", "limit hits")} aren't in any window shown: their windows are unknown, they have no time, or no counted window of their kind holds their time.`;
}

/**
 * Finds the span of a list of instants.
 * @param instants - ISO-8601 UTC text, in any order.
 * @returns The earliest and latest; nulls when the list is empty.
 */
export function spanOf(instants: readonly string[]): Span {
  // ISO-8601 UTC text sorts chronologically, so a string sort finds both ends without parsing.
  const sorted = [...instants].sort();
  return { from: sorted[0] ?? null, to: sorted.at(-1) ?? null };
}

/**
 * Shows a repository as the text report does: `~/...` under the home directory, and a name for a
 * request with no working directory.
 * @param bar - The repository.
 * @param home - Home directory, or "".
 * @returns The display text, unescaped.
 */
export function repoName(bar: RepoBar, home: string): string {
  if (bar.kind === "other_machine") {
    return LABELS.otherMachines;
  }
  return bar.repository === null
    ? "unknown (no working directory)"
    : displayPath(bar.repository, home);
}

/**
 * Names a usage window instance for headings and table rows.
 * @param window - Window key.
 * @param resetAtUtc - Reset instant.
 * @param timeZone - Display zone.
 * @returns E.g. `5-hour window resetting 2026-09-03 13:00`.
 */
export function windowTitle(window: string, resetAtUtc: string, timeZone: string): string {
  return `${windowName(window)} window resetting ${formatInstant(resetAtUtc, timeZone)}`;
}

/**
 * Finds a gauge column's series by the window's identity (D-024), not by position, so a
 * reordering in the data can't pair a column with another window's readings.
 * @param data - Report data.
 * @param window - Window key.
 * @param resetAtUtc - Reset instant.
 * @returns The series; undefined when the data has none for that window.
 */
export function seriesOf(
  data: HtmlReportData,
  window: string,
  resetAtUtc: string,
): WindowSeries | undefined {
  return data.series.find((s) => s.window === window && s.resetAtUtc === resetAtUtc);
}

/**
 * Names a plan period as the text report's per-plan table does (D-075).
 * @param period - The period.
 * @returns Its name and its months, e.g. `["Max 5x", "2026-08 onward"]`.
 */
export function periodText(period: PlanPeriodRef): [string, string] {
  const row = {
    period_kind: period.kind,
    plan_name: period.planName,
    from_month: period.fromMonth,
    to_month: period.toMonth,
    until_month: period.untilMonth,
  };
  return [planPeriodName(row), planPeriodMonths(row)];
}
