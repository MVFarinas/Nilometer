/**
 * @file The HTML page's "Where it went" tab, its upper part (D-120): the chosen date range's output
 * tokens in four numbers, and a river delta. Each model is a stream flowing in from the left; they
 * join into one river, which splits into a branch for each repository. When machines are combined, a
 * short list says which machine recorded the tokens.
 *
 * Implements README section Measurement Principles: nothing here is a projection (principle 2), every
 * number and stream lists its requests (principle 4), and each section states its span (principle 5).
 * The river joins two separate counts of the same requests. It doesn't say which model worked in
 * which repository, and its explanation says so. The tables of everything recorded are in `html.ts`.
 */
import { formatNumber } from "./format.js";
import type { EventRef, HtmlReportData, OverviewRange } from "./html-contract.js";
import {
  EVENTS_PANEL,
  FIRST_RANGE,
  OVERVIEW_LABELS,
  buttons,
  closedSources,
  onlyIn,
  pct,
  rangeName,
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
  repoName,
  sourceSpan,
} from "./html-parts.js";
import { LABELS, machineName, plural, repoKindName } from "./render.js";

/** The most streams drawn by name on each side; the rest share one. */
export const DELTA_MOST = { models: 5, repos: 8 } as const;

/** The river's width where every stream has joined, pixels. */
const RIVER = 150;

/** The least room a stream's label needs, pixels. */
const SLOT = 30;

/** Where the streams have joined, and where they part, in thousandths of the drawing's width. */
const JOINED = [380, 560] as const;

/** The tab's visible text, read by the banned-phrase guard like every label. */
export const DELTA_LABELS = {
  output: "Output tokens",
  topModel: "Largest model",
  topRepo: "Largest repository",
  repos: "Repositories and folders",
  recordedHere: "Recorded on this machine",
  delta: "From models to repositories",
  machines: "By machine",
  noOutput: "No output tokens in this range.",
  noLogs: "No session logs yet",
} as const;

/** What the "i" beside the river's heading explains (D-091). */
const EXPLAIN = [
  "A stream's width is its part of the range's output tokens. Select one to read about it.",
  "Both sides count the same requests, once by model and once by repository. The river between them doesn't say which model worked in which repository.",
  "A pale branch is a folder that no longer exists.",
];

/** One stream of the river. */
export interface Stream {
  /** Its name in the drawing, unescaped. */
  readonly name: string;
  /** What it is, for the panel it opens, unescaped. */
  readonly full: string;
  /** Its output tokens. */
  readonly tokens: number;
  /** Its requests. */
  readonly requests: number;
  /** The requests themselves. */
  readonly events: EventRef;
  /** Whether it's drawn pale: a folder that's gone. */
  readonly pale: boolean;
}

/** Where one stream runs, pixels from the drawing's top. */
export interface Course {
  /** The middle of its label, and of its outer end. */
  readonly middle: number;
  /** Its width. */
  readonly width: number;
  /** Its upper edge in the river. */
  readonly joins: number;
}

/**
 * Writes a part of a whole as a percentage. One too small for a decimal isn't shown as 0.
 * @param part - The part.
 * @param whole - The whole, above 0.
 * @returns E.g. `41.2%`, or `under 0.1%`.
 */
export function shareText(part: number, whole: number): string {
  const share = (part / whole) * 100;
  return share > 0 && share < 0.1 ? "under 0.1%" : formatNumber(share, "percent");
}

/**
 * Keeps the largest streams and folds the rest into one.
 * @param streams - Every stream, largest first.
 * @param most - How many keep their name.
 * @param rest - Names the folded ones from their count.
 * @returns At most one more than `most`. One left over keeps its own name.
 */
export function foldRest(
  streams: readonly Stream[],
  most: number,
  rest: (count: number) => string,
): Stream[] {
  if (streams.length <= most + 1) {
    return [...streams];
  }
  const folded = streams.slice(most);
  const name = rest(folded.length);
  return [
    ...streams.slice(0, most),
    {
      name,
      full: name,
      // Summed here only for drawing: each is a sum of its own unrounded rows.
      tokens: folded.reduce((sum, s) => sum + s.tokens, 0),
      requests: folded.reduce((sum, s) => sum + s.requests, 0),
      events: mergeEvents(...folded.map((s) => s.events)),
      pale: false,
    },
  ];
}

/**
 * Says how tall one side needs to be: room for each stream's width or its label, whichever is more.
 * @param tokens - Each stream's tokens.
 * @param total - The range's tokens.
 * @returns Pixels.
 */
function sideHeight(tokens: readonly number[], total: number): number {
  return tokens.reduce((sum, t) => sum + Math.max(SLOT, (t / total) * RIVER + 8), 0);
}

/**
 * Places one side's streams: spread over the height at their outer ends, side by side in the river.
 * @param tokens - Each stream's tokens, in order.
 * @param total - The range's tokens, above 0.
 * @param height - The drawing's height.
 * @returns Each stream's course.
 */
export function courses(
  tokens: readonly number[],
  total: number,
  height: number,
): readonly Course[] {
  const spare = (height - sideHeight(tokens, total)) / tokens.length;
  let top = 0;
  let joins = (height - RIVER) / 2;
  return tokens.map((t) => {
    const width = (t / total) * RIVER;
    const slot = Math.max(SLOT, width + 8) + spare;
    const course = { middle: top + slot / 2, width, joins };
    top += slot;
    joins += width;
    return course;
  });
}

/**
 * Draws a stream from its outer end to the river, or from the river to its outer end.
 * @param course - Where it runs.
 * @param side - `in` for a model, `out` for a repository.
 * @returns The path.
 */
function streamPath(course: Course, side: "in" | "out"): string {
  const [outer, inner] = side === "in" ? [0, JOINED[0]] : [1000, JOINED[1]];
  const bend = (outer + inner) / 2;
  const top = course.middle - course.width / 2;
  /**
   * Writes one point.
   * @param x - Across.
   * @param y - Down.
   * @returns E.g. `380 12.5`.
   */
  const at = (x: number, y: number): string => `${String(x)} ${y.toFixed(1)}`;
  const [low, joinsLow] = [top + course.width, course.joins + course.width];
  return `M${at(outer, top)} C${at(bend, top)} ${at(bend, course.joins)} ${at(inner, course.joins)} L${at(inner, joinsLow)} C${at(bend, joinsLow)} ${at(bend, low)} ${at(outer, low)} Z`;
}

/**
 * Renders the river.
 * @param range - The range.
 * @param models - Its models, folded.
 * @param repos - Its repositories, folded.
 * @returns The graphic.
 */
function renderRiver(
  range: OverviewRange,
  models: readonly Stream[],
  repos: readonly Stream[],
): string {
  const total = range.usage.outputTokens;
  const [ins, outs] = [models, repos].map((side) => side.map((s) => s.tokens)) as [
    number[],
    number[],
  ];
  const height = Math.ceil(Math.max(RIVER + 60, sideHeight(ins, total), sideHeight(outs, total)));
  /**
   * Renders one side's streams and labels.
   * @param side - `in` for models, `out` for repositories.
   * @param streams - The streams.
   * @param tokens - Their tokens.
   * @returns The paths and the labels.
   */
  const draw = (
    side: "in" | "out",
    streams: readonly Stream[],
    tokens: readonly number[],
  ): { paths: string; labels: string } => {
    const placed = courses(tokens, total, height);
    const parts = streams.map((s, i) => {
      const course = placed[i] as Course;
      const id = `nm-stream-${range.key}-${side}-${String(i)}`;
      const share = shareText(s.tokens, total);
      const about = `${s.full}: ${formatNumber(s.tokens, "tokens")} output tokens, ${share} of the range's, from ${plural(s.requests, "request", "requests")}.`;
      const tip = escapeHtml(`${s.name}: ${share}`);
      return {
        // The label is the control; a press on the water is passed on to it by the script.
        path: `<path class="nm-stream${s.pale ? " nm-pale" : ""}" data-stream="${id}" data-tip aria-label="${tip}" d="${streamPath(course, side)}"/>`,
        label: `<button type="button" class="nm-bank" id="${id}" style="top:${course.middle.toFixed(1)}px"${eventsAttr(s.events)} data-tip aria-label="${tip}" data-about="${escapeHtml(about)}"><span>${escapeHtml(s.name)}</span><b>${escapeHtml(share)}</b></button>`,
      };
    });
    return {
      paths: parts.map((p) => p.path).join(""),
      labels: parts.map((p) => p.label).join(""),
    };
  };
  const [left, right] = [draw("in", models, ins), draw("out", repos, outs)];
  const top = (height - RIVER) / 2;
  return [
    `<div class="nm-graphic nm-delta" tabindex="0" role="group" aria-label="${escapeHtml(DELTA_LABELS.delta)}">`,
    `<div class="nm-delta-in" style="height:${String(height)}px">`,
    `<div class="nm-banks nm-banks-in">${left.labels}</div>`,
    `<svg aria-hidden="true" viewBox="0 0 1000 ${String(height)}" preserveAspectRatio="none">${left.paths}<rect class="nm-river" x="${String(JOINED[0] - 1)}" y="${String(top)}" width="${String(JOINED[1] - JOINED[0] + 2)}" height="${String(RIVER)}"/>${right.paths}</svg>`,
    `<div class="nm-banks nm-banks-out">${right.labels}</div>`,
    "</div></div>",
  ].join("\n");
}

/**
 * Shortens repository paths to their folder's name, where no two in the list share it.
 * @param paths - The paths as the page shows them.
 * @returns A name for each, in order.
 */
export function shortNames(paths: readonly string[]): string[] {
  /**
   * Takes a path's last part.
   * @param path - The path.
   * @returns The folder's name; the whole text when it isn't a path.
   */
  const last = (path: string): string => /[^/\\]+(?=[/\\]*$)/.exec(path)?.[0] ?? path;
  const names = paths.map(last);
  return paths.map((path, i) =>
    names.filter((name) => name === names[i]).length > 1 ? path : (names[i] as string),
  );
}

/**
 * Renders one date range: its numbers, its river, and its machines when they're combined.
 * @param data - Report data.
 * @param range - The range.
 * @returns The sections, hidden unless the range shows without the script.
 */
function renderRange(data: HtmlReportData, range: OverviewRange): string {
  const total = range.usage.outputTokens;
  const known = range.logsSpan.from !== null;
  const days = shortSpan(range.logsSpan, data.timeZone);
  const covers = sourceSpan("session logs", range.logsSpan, data.timeZone);
  const models = range.models.map((m): Stream => ({
    // The drawing has little room, and every name starts the same.
    name: m.model.replace(/^claude-/, ""),
    full: m.model,
    tokens: m.outputTokens,
    requests: m.requests,
    events: m.events,
    pale: false,
  }));
  const paths = range.repos.map((r) => repoName(r, data.home));
  const names = shortNames(paths);
  const repos = range.repos.map((r, i): Stream => ({
    name: names[i] as string,
    full: `${paths[i] as string} (${repoKindName(r.kind)})`,
    tokens: r.outputTokens,
    requests: r.requests,
    events: r.events,
    pale: r.kind === "missing",
  }));
  const here = range.machines.find((m) => m.isThisMachine);
  /**
   * Renders the figure for the largest of a list.
   * @param heading - Its name, unescaped.
   * @param first - The largest; undefined with none.
   * @param name - How the figure names it, unescaped.
   * @returns The figure.
   */
  const largest = (heading: string, first: Stream | undefined, name = first?.name ?? ""): string =>
    statTile(
      heading,
      first === undefined || total === 0 ? null : shareText(first.tokens, total),
      first === undefined || total === 0
        ? known
          ? DELTA_LABELS.noOutput
          : DELTA_LABELS.noLogs
        : name,
    );
  const id = `nm-usage-${range.key}`;
  const summary = [
    `<section class="panel nm-summary nm-chart" id="${id}" aria-label="${escapeHtml(`${HTML_LABELS.tabUsage}, ${rangeName(range.key)}`)}"${onlyIn(range.key)}>`,
    '<div class="nm-stats">',
    statTile(
      DELTA_LABELS.output,
      known ? formatNumber(total, "tokens") : null,
      known
        ? `from ${plural(range.usage.requests, "Claude Code request", "Claude Code requests")}`
        : DELTA_LABELS.noLogs,
    ),
    largest(DELTA_LABELS.topModel, models[0], models[0]?.full),
    largest(DELTA_LABELS.topRepo, repos[0]),
    // With machines combined, which one recorded the tokens says more than how many folders there are.
    data.combining
      ? statTile(
          DELTA_LABELS.recordedHere,
          here === undefined || total === 0 ? null : shareText(here.outputTokens, total),
          `of ${plural(range.machines.length, "machine", "machines")} with requests`,
          info(id, DELTA_LABELS.recordedHere, [LABELS.elsewhere]),
        )
      : statTile(
          DELTA_LABELS.repos,
          known ? formatNumber(repos.length, "count") : null,
          known ? "with at least one request" : DELTA_LABELS.noLogs,
        ),
    "</div>",
    closedSources(
      days,
      [covers],
      [
        // The other figures list theirs in the river and under By machine: a second copy of tens of
        // thousands of requests, in each range, would only make the page slower to open.
        { name: DELTA_LABELS.output, events: mergeEvents(...repos.map((r) => r.events)) },
      ],
    ),
    EVENTS_PANEL,
    "</section>",
  ];
  const line = `nm-delta-${range.key}`;
  const river = [
    `<section class="panel nm-flow nm-chart" id="${line}" aria-labelledby="${line}-h"${onlyIn(range.key)}>`,
    `<h3 id="${line}-h">${escapeHtml(DELTA_LABELS.delta)}${info(line, DELTA_LABELS.delta, EXPLAIN)}</h3>`,
    total === 0
      ? para(known ? DELTA_LABELS.noOutput : DELTA_LABELS.noLogs)
      : renderRiver(
          range,
          foldRest(models, DELTA_MOST.models, (count) => `${String(count)} more models`),
          foldRest(repos, DELTA_MOST.repos, (count) => `${String(count)} more`),
        ),
    closedSources(days, [covers], []),
    EVENTS_PANEL,
    "</section>",
  ];
  const each = `nm-by-machine-${range.key}`;
  const machines =
    range.machines.length === 0
      ? []
      : [
          `<section class="panel nm-flow nm-chart" id="${each}" aria-labelledby="${each}-h"${onlyIn(range.key)}>`,
          `<h3 id="${each}-h">${escapeHtml(DELTA_LABELS.machines)}</h3>`,
          '<div class="nm-tokens">',
          ...range.machines.map((m) => {
            const name = machineName({
              machine_label: m.label,
              is_this_machine: m.isThisMachine ? 1 : 0,
            });
            const share = total === 0 ? 0 : m.outputTokens / total;
            const shown = `${formatNumber(m.outputTokens, "tokens")}${total === 0 ? "" : ` (${shareText(m.outputTokens, total)})`}`;
            return `<button type="button" class="nm-token"${eventsAttr(m.events)} data-label="${escapeHtml(name)}"><span>${escapeHtml(name)}</span><b>${escapeHtml(shown)}</b><i class="nm-wide" style="width:${pct(share * 100)}"></i></button>`;
          }),
          "</div>",
          closedSources(days, [covers], []),
          EVENTS_PANEL,
          "</section>",
        ];
  return [...summary, ...river, ...machines].join("\n");
}

/**
 * Renders the upper part of the tab: the date range, and each range's sections.
 * @param data - Report data.
 * @returns Its HTML.
 * @see D-120
 */
export function renderDelta(data: HtmlReportData): string {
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

/** The tab's styles, placed after the Overview's, whose colors it shares. */
export const DELTA_STYLE = `
.nm-delta { overflow-x: auto; background: color-mix(in oklab, var(--empty) 45%, var(--surface)); }
.nm-delta-in { display: grid; grid-template-columns: minmax(150px, 200px) minmax(300px, 1fr) minmax(200px, 270px); min-width: 690px; margin: 14px 0; }
.nm-delta svg { display: block; width: 100%; height: 100%; }
/* Mixed, not see-through: where two streams overlap by a hair, a see-through one shows a seam. */
.nm-delta { --stream: color-mix(in oklab, var(--water) 84%, var(--surface)); }
.nm-stream { fill: var(--stream); stroke: var(--stream); stroke-width: 1px; vector-effect: non-scaling-stroke; cursor: pointer; }
.nm-stream.nm-pale { fill: color-mix(in oklab, var(--water) 42%, var(--surface)); stroke: none; }
.nm-river { fill: var(--stream); }
.nm-stream:hover, .nm-stream.nm-on { fill: var(--water-deep); stroke: var(--water-deep); }
.nm-banks { position: relative; }
.nm-bank { position: absolute; left: 8px; right: 8px; transform: translateY(-50%); display: flex; gap: 8px; align-items: baseline; padding: 2px 6px; border: 0; border-radius: 4px; background: none; font: inherit; font-size: 14px; line-height: 20px; color: var(--ink); cursor: pointer; }
.nm-banks-in .nm-bank { justify-content: flex-end; }
.nm-banks-out .nm-bank { flex-direction: row-reverse; justify-content: flex-end; }
.nm-bank span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm-bank b { flex: none; font-weight: 650; font-variant-numeric: tabular-nums; }
.nm-bank:hover, .nm-bank:focus-visible, .nm-bank.nm-sel { background: var(--surface); outline: 2px solid var(--ink); }
button.nm-token { padding: 2px 0; border: 0; background: none; font: inherit; font-size: 14px; color: var(--ink); text-align: left; cursor: pointer; }
@media print { .nm-delta { overflow: visible; } .nm-delta-in { min-width: 0; } .nm-delta svg { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
`;

/** Joins each stream to its label: a press on the water presses the label, and either lights both. */
export const DELTA_SCRIPT = `
if (typeof document !== "undefined") {
  (function () {
    var streams = Array.prototype.slice.call(document.querySelectorAll(".nm-stream"));
    streams.forEach(function (stream) {
      var label = document.getElementById(stream.getAttribute("data-stream"));
      function light(on) { return function () { stream.classList.toggle("nm-on", on); }; }
      stream.addEventListener("click", function () { label.click(); });
      label.addEventListener("pointerenter", light(true));
      label.addEventListener("pointerleave", light(false));
      label.addEventListener("focus", light(true));
      label.addEventListener("blur", light(false));
    });
  })();
}
`;
