/**
 * @file The HTML report's page (step G1.3, D-070): one self-contained document that frames the
 * charts from `viewer/html-charts.ts` in the text report's order, with a table view of every chart
 * and one small inline script that lists the events behind a selected element.
 *
 * Implements README section Measurement Principles as a page: observed sections sit above a
 * visible seam labeled as projected and the monthly repricing below it (principle 2), every chart
 * section states the span it covers (principle 5), and every drawn element and table cell with a
 * number carries the raw line IDs behind it, which the script resolves to `file:line` and time the
 * way `nilometer explain` does (principle 4). README section Privacy: the page embeds session log
 * paths, so it says so in its header. See D-070, D-012 (wording), D-030 (saved copies), D-063
 * (ASCII only: every symbol is an HTML entity and user text outside ASCII becomes a character
 * reference), and D-066 (plain, factual tone in what the page tells the reader).
 *
 * Nothing here fetches or links anything: no external script, stylesheet, font, or image, so the
 * README's "makes no network requests" promise holds for a file opened in any browser.
 */
import { formatInstant, formatZone, formatNumber } from "./format.js";
import type {
  ChartOptions,
  HtmlReportData,
  LockoutBar,
  ModelBar,
  MonthBar,
  PageServing,
  RenderHtmlReport,
  RepoBar,
  Span,
  PriceNotes,
} from "./html-contract.js";
import {
  type Cell,
  HTML_LABELS,
  type Row,
  chartSection,
  countPara,
  coverageOf,
  embedJson,
  escapeHtml,
  eventsAttr,
  mergeEvents,
  numberCell,
  para,
  periodText,
  repoName,
  sourceSpan,
  splitPara,
  tableView,
  textCell,
  windowTitle,
} from "./html-parts.js";
import { DELTA_SCRIPT, DELTA_STYLE, renderDelta } from "./html-delta.js";
import { LOCKOUT_STYLE, renderLockoutTimeline } from "./html-lockouts.js";
import { PROJECTED_STYLE, renderBurnCards, renderPriceCard } from "./html-projected.js";
import { WINDOWS_SCRIPT, WINDOWS_STYLE, renderWindows } from "./html-windows.js";
import { OVERVIEW_SCRIPT, OVERVIEW_STYLE, renderOverview } from "./html-overview.js";
import { LABELS, displayPath, machineName, plural, repoKindName, windowName } from "./render.js";

// The tests and the text guards read these through the page they belong to.
export { HTML_LABELS, embedJson, escapeHtml, mergeEvents } from "./html-parts.js";

/** The `viewBox` width every chart is drawn at; CSS scales the SVG to its container. */
const CHART_WIDTH = 960;

/** The most events one selection lists; the rest are counted, as `explain` does without `--all`. */
export const EVENT_LIST_LIMIT = 200;

/**
 * Renders the header: the title, how fresh the page is, and anything the reader has to act on.
 * @param data - Report data.
 * @param serving - How `nilometer view` serves the page; omitted for a saved page.
 * @returns The header HTML.
 */
function renderHeader(data: HtmlReportData, serving?: PageServing): string {
  const zone = data.timeZone;
  const ingest =
    data.lastIngestAt === null
      ? "none yet"
      : `${formatInstant(data.lastIngestAt, zone)} ${formatZone(data.lastIngestAt, zone)}`;
  // The text report's wording, right under the title's line: readings stop until it's fixed (D-081).
  const hook =
    data.missingHookPath === null
      ? []
      : [
          '<div class="hook-warning" role="note">',
          para(LABELS.hookMissing),
          para(
            `${LABELS.hookMissingPath}: ${displayPath(data.missingHookPath, data.home)}`,
            "meta",
          ),
          "</div>",
        ];
  // Served by nilometer view: the button and where its progress shows (D-097).
  const refresh =
    serving === undefined
      ? []
      : [
          '<div class="nm-refresh">',
          `<button type="button" id="nm-refresh" data-path="${escapeHtml(serving.refreshPath)}" title="${escapeHtml(HTML_LABELS.refreshHint)}">${escapeHtml(HTML_LABELS.refresh)}</button>`,
          '<span id="nm-refresh-status" class="meta" role="status" aria-live="polite"></span>',
          "</div>",
        ];
  return [
    '<header class="nm-head">',
    `<div class="nm-name"><h1>${escapeHtml(HTML_LABELS.pageTitle)}</h1>${para(LABELS.title, "nm-under")}</div>`,
    '<div class="nm-fresh">',
    para(`Last ingest: ${ingest}`, "meta"),
    ...refresh,
    "</div>",
    ...hook,
    "</header>",
  ].join("\n");
}

/**
 * Renders the footer: a button that opens the privacy policy (README section Privacy) with the
 * page's own particulars, which a reader needs once rather than on every visit (D-112, D-113). It is
 * the browser's own popover, so it opens, closes with Escape and works without the script.
 * @param data - Report data.
 * @param serving - How `nilometer view` serves the page; omitted for a saved page.
 * @returns The footer HTML.
 */
function renderFooter(data: HtmlReportData, serving?: PageServing): string {
  const zone = data.timeZone;
  const points = [
    data.combining ? HTML_LABELS.privacyCombining : HTML_LABELS.privacyLocal,
    ...(serving === undefined ? HTML_LABELS.privacy : HTML_LABELS.privacyServed),
  ];
  const title = escapeHtml(HTML_LABELS.privacyTitle);
  return [
    '<footer class="nm-foot">',
    `<button type="button" class="nm-link" popovertarget="nm-privacy">${title}</button>`,
    '<div id="nm-privacy" class="nm-privacy" popover role="dialog" aria-labelledby="nm-privacy-h">',
    `<h2 id="nm-privacy-h">${title}</h2>`,
    `<ul>${points.map((point) => `<li>${escapeHtml(point)}</li>`).join("")}</ul>`,
    para(
      `Times are in ${zone}. Report produced: ${formatInstant(data.generatedAtUtc, zone)}.`,
      "nm-under",
    ),
    `<button type="button" class="nm-close" popovertarget="nm-privacy" popovertargetaction="hide">${escapeHtml(HTML_LABELS.close)}</button>`,
    "</div>",
    "</footer>",
  ].join("\n");
}

/**
 * Names the log folders that belong to a known repository, for the script's list of sources.
 *
 * Claude Code names a project's folder after its path with every other character as a hyphen, which
 * can't be undone, so a folder is matched to the repositories the report already has. A folder that
 * matches none keeps its own name without the home directory.
 * @param data - Report data.
 * @returns A name for each folder under `projects/`.
 */
function folderNames(data: HtmlReportData): Record<string, string> {
  /**
   * Writes a path as Claude Code names its folder.
   * @param path - The path.
   * @returns The folder's name.
   */
  const encode = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "-");
  const known = [
    ...data.repos.flatMap((repo) =>
      repo.repository === null ? [] : [{ from: repo.repository, to: repo.repository }],
    ),
    // A renamed project's old folders are the same project (D-115).
    ...data.movedFolders,
  ].map(({ from, to }) => ({ folder: encode(from), name: displayPath(to, data.home) }));
  const home = data.home === "" ? "" : `${encode(data.home)}-`;
  const names: Record<string, string> = {};
  for (const file of data.files) {
    const folder = /^projects\/([^/]+)\//.exec(file)?.[1];
    if (folder === undefined || names[folder] !== undefined) {
      continue;
    }
    // Two hyphens are a hidden directory under the repository, such as Claude Code's worktrees.
    const repo = known.find((k) => folder === k.folder || folder.startsWith(`${k.folder}--`));
    names[folder] =
      repo?.name ?? (home !== "" && folder.startsWith(home) ? folder.slice(home.length) : folder);
  }
  return names;
}

/**
 * Builds the cell for what followed a lockout's reset: a duration that resolves to the request
 * that ended it, or, when no request followed, the reason as plain text with no events.
 * @param bar - The lockout.
 * @returns The cell.
 */
function nextRequestCell(bar: LockoutBar): Cell {
  if (bar.resetToNextRequestSeconds !== null) {
    return numberCell(
      formatNumber(bar.resetToNextRequestSeconds, "duration"),
      bar.nextRequestEvents,
    );
  }
  return textCell(bar.resetAfterCoverage ? HTML_LABELS.resetAfterLogs : HTML_LABELS.noRequestAfter);
}

/**
 * Renders the counts the text report prints beside the lockouts (renderObserved), in its exact
 * phrases, each resolving to its events. Each split count by window and by source has its own
 * event list, so selecting one lists only the hits behind that number.
 * @param data - Report data.
 * @returns The total line and the count lines.
 */
function interruptionCounts(data: HtmlReportData): string {
  const t = data.interruptions;
  /**
   * Formats a count as the text report does.
   * @param value - The count.
   * @returns E.g. `1,204`.
   */
  const n = (value: number): string => formatNumber(value, "count");
  // The intervals' hits are exactly the events behind the total; hits with an unknown reset aren't.
  const inIntervals = mergeEvents(...data.lockouts.map((bar) => bar.events));
  const total = `<p class="total"><span class="num"${eventsAttr(inIntervals)} data-label="${escapeHtml(HTML_LABELS.lockoutElapsed)}">${escapeHtml(formatNumber(t.lockoutSeconds, "duration"))}</span> ${escapeHtml(`across ${plural(t.lockoutIntervals, "lockout", "lockouts")}`)}</p>`;
  return [
    '<div class="nm-counts">',
    total,
    // Only when there are some: "…: 0" says nothing (2026-10-22 click-through).
    t.hitsWithUnknownReset === 0
      ? ""
      : countPara(
          `Limit hits with an unknown reset time, in no lockout: ${n(t.hitsWithUnknownReset)}`,
          t.unknownResetEvents,
          "Limit hits with an unknown reset time",
          "sub",
        ),
    countPara(
      `${LABELS.limitHits}: ${n(t.hits)} in ${plural(t.lockoutIntervals, "lockout", "lockouts")}`,
      t.events,
      LABELS.limitHits,
      "count",
    ),
    splitPara([
      {
        phrase: "5-hour window",
        count: t.fiveHourHits,
        events: t.fiveHourEvents,
        name: `${LABELS.limitHits}, 5-hour window`,
      },
      {
        phrase: "weekly window",
        count: t.sevenDayHits,
        events: t.sevenDayEvents,
        name: `${LABELS.limitHits}, weekly window`,
      },
      {
        phrase: "window unknown",
        count: t.unknownWindowHits,
        events: t.unknownWindowEvents,
        name: `${LABELS.limitHits}, window unknown`,
      },
    ]),
    splitPara([
      {
        phrase: "From the session logs",
        count: t.loggedHits,
        events: t.loggedEvents,
        name: `${LABELS.limitHits}, from the session logs`,
      },
      {
        phrase: "seen only in the status line",
        count: t.statusLineOnlyHits,
        events: t.statusLineOnlyEvents,
        name: `${LABELS.limitHits}, seen only in the status line`,
      },
    ]),
    "</div>",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * Renders the interruptions per plan period (D-075): the note the text report prints, and the
 * table open, since it's the split this tab exists to show. Nothing until a plan has been entered.
 * @param data - Report data.
 * @returns Lines of HTML, or none.
 */
function byPlanBlock(data: HtmlReportData): string[] {
  const periods = data.interruptions.byPlan;
  if (periods.length === 0) {
    return [];
  }
  const zone = data.timeZone;
  const c = LABELS.columns;
  const rows = periods.map((p): Row => {
    const [name, months] = periodText(p.period);
    return {
      name: `${name}, ${months}`,
      cells: [
        textCell(name),
        textCell(months),
        numberCell(formatNumber(p.hits, "count"), p.hitEvents),
        numberCell(formatNumber(p.lockouts, "count"), p.lockoutEvents),
        numberCell(formatNumber(p.lockoutSeconds, "duration"), p.lockoutEvents),
        // Without the zone, as the month table's span cells: the section's "i" names it.
        textCell(
          p.period.kind === "unknown"
            ? ""
            : `${formatInstant(p.span.from, zone)} to ${formatInstant(p.span.to, zone)}`,
        ),
      ],
    };
  });
  // The by-plan rule is in the section's "i" (D-091); the table stays open, as the split it shows.
  return [
    tableView(
      HTML_LABELS.byPlanCaption,
      [c.plan, c.months, c.hits, c.lockouts, c.elapsed, c.covers],
      rows,
      true,
    ),
  ];
}

/**
 * Renders everything recorded about lockouts, whatever the date range (D-119), with the interruption counts and caveats next to the
 * number. The total is the view's own (`obs_lockout_time` through the data), not a sum of the
 * listed ones, so the page and the text report print the same figure.
 * @param data - Report data.
 * @returns The section.
 */
function renderLockoutSection(data: HtmlReportData): string {
  const zone = data.timeZone;
  // The counts' own span, as the text report states it beside them.
  const span = `Covers: ${sourceSpan("session logs", data.interruptions.span, zone)}; ${sourceSpan("status line", coverageOf(data, "status_line"), zone)}`;
  const bars = data.lockouts;
  const summary = [interruptionCounts(data), ...byPlanBlock(data)].join("\n");
  // D-091: the heading's definition, the hits note and the by-plan rule, behind the heading's "i".
  const explained = [
    HTML_LABELS.lockoutDefinition,
    LABELS.limitHitsNote,
    ...(data.interruptions.byPlan.length === 0
      ? []
      : [`${LABELS.byPlan}: ${LABELS.byPlanNote} (months in ${zone}).`]),
  ];
  // The text report's auto-resume caveat qualifies the not-resumed counts, which the page doesn't
  // print, so it stays with them in the text report rather than seeming to qualify the hits here.
  const caveats = para(HTML_LABELS.lockoutCaveat);
  if (bars.length === 0) {
    return chartSection({
      id: "nm-lockouts",
      heading: HTML_LABELS.lockoutsAll,
      span,
      info: explained,
      body: [summary, para(HTML_LABELS.noLockouts), caveats].join("\n"),
    });
  }
  const resetHeader =
    LABELS.resetToNextRequest.charAt(0).toUpperCase() + LABELS.resetToNextRequest.slice(1);
  const rows = bars.map((bar): Row => ({
    name: `Lockout from ${formatInstant(bar.lockedFromUtc, zone)}`,
    cells: [
      textCell(formatInstant(bar.lockedFromUtc, zone)),
      textCell(formatInstant(bar.lockedUntilUtc, zone)),
      bar.limit === "unknown"
        ? textCell("not named")
        : { text: windowName(bar.limit), events: bar.events },
      numberCell(formatNumber(bar.seconds, "duration"), bar.events),
      numberCell(formatNumber(bar.hits, "count"), bar.events),
      nextRequestCell(bar),
      // D-077: sessions Claude Code resumed by itself after the reset, as logged.
      numberCell(formatNumber(bar.autoContinuations, "count"), bar.autoContinuationEvents),
    ],
  }));
  return chartSection({
    id: "nm-lockouts",
    heading: HTML_LABELS.lockoutsAll,
    span,
    info: explained,
    body: [
      summary,
      caveats,
      tableView(
        LABELS.lockout,
        [
          HTML_LABELS.lockoutFrom,
          HTML_LABELS.lockoutUntil,
          HTML_LABELS.limitColumn,
          HTML_LABELS.lockoutElapsed,
          HTML_LABELS.hits,
          resetHeader,
          HTML_LABELS.resumedColumn,
        ],
        rows,
      ),
    ].join("\n"),
  });
}

/**
 * Renders output tokens by model.
 * @param data - Report data.
 * @returns The section.
 */
function renderModelSection(data: HtmlReportData): string {
  const span = `Covers: ${sourceSpan("session logs", coverageOf(data, "session_logs"), data.timeZone)}`;
  if (data.models.length === 0) {
    return chartSection({
      id: "nm-models",
      heading: HTML_LABELS.models,
      span,
      body: para(HTML_LABELS.noRequests),
    });
  }
  const c = LABELS.columns;
  const rows = data.models.map((m: ModelBar): Row => ({
    name: m.model,
    cells: [
      textCell(m.model),
      numberCell(formatNumber(m.requests, "count"), m.events),
      numberCell(formatNumber(m.outputTokens, "tokens"), m.events),
    ],
  }));
  return chartSection({
    id: "nm-models",
    heading: HTML_LABELS.models,
    span,
    body: [tableView(HTML_LABELS.models, [c.model, c.requests, c.output], rows)].join("\n"),
  });
}

/**
 * Renders output tokens by repository (step G2.1, D-084), new to the page: until now only the
 * text report showed it.
 * @param data - Report data.
 * @returns The section.
 */
function renderRepoSection(data: HtmlReportData): string {
  const span = `Covers: ${sourceSpan("session logs", coverageOf(data, "session_logs"), data.timeZone)}`;
  if (data.repos.length === 0) {
    return chartSection({
      id: "nm-repos",
      heading: HTML_LABELS.repos,
      // D-091: how paths count, behind the heading's "i".
      info: [HTML_LABELS.repoCaveat],
      span,
      body: para(HTML_LABELS.noRequests),
    });
  }
  const c = LABELS.columns;
  const rows = data.repos.map((r: RepoBar): Row => ({
    name: repoName(r, data.home),
    cells: [
      textCell(repoName(r, data.home)),
      textCell(repoKindName(r.kind)),
      numberCell(formatNumber(r.requests, "count"), r.events),
      numberCell(formatNumber(r.outputTokens, "tokens"), r.events),
    ],
  }));
  return chartSection({
    id: "nm-repos",
    heading: HTML_LABELS.repos,
    // D-091: how paths count, behind the heading's "i".
    info: [HTML_LABELS.repoCaveat],
    span,
    body: [
      // D-092, D-115: each link, beside the bars it moves, in the text report's words.
      ...data.repositoryAliases.map((a) =>
        para(
          `${a.by === "entered" ? LABELS.alias : LABELS.renamed}: ${displayPath(a.from, data.home)} counts under ${displayPath(a.to, data.home)}`,
          "sub",
        ),
      ),
      tableView(HTML_LABELS.repos, [c.repository, c.kind, c.requests, c.output], rows),
    ].join("\n"),
  });
}

/**
 * Renders the burn rate of every open window (step G2.1, D-026, D-084), new to the page, below the
 * seam: the premise next to the numbers, and each window's sentence exactly as the text report
 * prints it.
 * @param data - Report data.
 * @returns The section.
 */
function renderBurnSection(data: HtmlReportData): string {
  const zone = data.timeZone;
  // proj_burn_rate carries the status line's span on every row, as the text report prints it.
  const first = data.burn[0];
  const span = `Covers: ${sourceSpan("status line", first?.span ?? coverageOf(data, "status_line"), zone)}`;
  const heading = {
    id: "nm-burn",
    heading: LABELS.burnRate,
    tag: HTML_LABELS.projectedTag,
    // In sight on each window's card above; here behind the "i" (D-091).
    info: [LABELS.burnRatePremise],
  };
  if (data.burn.length === 0) {
    return chartSection({
      ...heading,
      span,
      body: para(HTML_LABELS.noOpenWindow),
    });
  }
  const c = LABELS.columns;
  const rows = data.burn.map((burn): Row => ({
    name: windowTitle(burn.window, burn.resetAtUtc, zone),
    cells: [
      textCell(windowName(burn.window)),
      textCell(formatInstant(burn.resetAtUtc, zone)),
      numberCell(formatNumber(burn.last, "percent"), burn.events),
      textCell(formatInstant(burn.lastAtUtc, zone)),
      numberCell(formatNumber(burn.ratePerHour, "rate"), burn.events),
      textCell(
        burn.limitReached
          ? "limit reached at the last reading"
          : formatInstant(burn.projectedLimitAtUtc, zone),
      ),
    ],
  }));
  return chartSection({
    ...heading,
    span,
    body: [
      tableView(
        LABELS.burnRate,
        [
          c.window,
          c.resets,
          HTML_LABELS.lastFrom,
          c.readingAt,
          LABELS.burnRate,
          HTML_LABELS.limitProjectedFor,
        ],
        rows,
      ),
    ].join("\n"),
  });
}

/**
 * The latest weekly window's line under the machine tables, as the text report words it.
 * @param data - Report data.
 * @returns The line, or null with no weekly reading.
 */
function latestWeekLine(data: HtmlReportData): string | null {
  const week = data.latestWeek;
  if (week === null) {
    return null;
  }
  return `${LABELS.latestWeek}: ${formatInstant(week.startsAtUtc, data.timeZone)} to ${formatInstant(week.resetAtUtc, data.timeZone)}. ${LABELS.accountWeek}: ${formatNumber(week.lastUsedPercentage, "percent")}.`;
}

/**
 * The span every machine's requests cover together, from their own spans (principle 5).
 * @param data - Report data.
 * @returns The earliest start and the latest end.
 */
function machinesSpan(data: HtmlReportData): Span {
  const froms = data.machines.flatMap((m) => (m.span.from === null ? [] : [m.span.from])).sort();
  const tos = data.machines.flatMap((m) => (m.span.to === null ? [] : [m.span.to])).sort();
  return { from: froms[0] ?? null, to: tos.at(-1) ?? null };
}

/**
 * Renders usage by machine (D-102, step G7.4): what each machine recorded, as the text report
 * lists it, with the line saying what no machine can see beside the numbers.
 * @param data - Report data, with machines combined.
 * @returns The section.
 */
function renderMachineSection(data: HtmlReportData): string {
  const c = LABELS.columns;
  const zone = data.timeZone;
  const machines = data.machines;
  const span = machinesSpan(data);
  const rows = machines.map((m): Row => {
    const name = machineName({ machine_label: m.label, is_this_machine: m.isThisMachine ? 1 : 0 });
    return {
      name,
      cells: [
        textCell(name),
        numberCell(formatNumber(m.requests, "count"), m.events),
        numberCell(formatNumber(m.inputTokens, "tokens"), m.events),
        numberCell(formatNumber(m.outputTokens, "tokens"), m.events),
        numberCell(formatNumber(m.cacheReadTokens, "tokens"), m.events),
        numberCell(formatNumber(m.cacheWriteTokens, "tokens"), m.events),
        textCell(formatNumber(m.weekRequests, "count")),
        textCell(`${formatInstant(m.span.from, zone)} to ${formatInstant(m.span.to, zone)}`),
        textCell(m.isThisMachine ? "this machine" : formatInstant(m.lastExportAtUtc, zone)),
      ],
    };
  });
  const week = latestWeekLine(data);
  return chartSection({
    id: "nm-machines",
    heading: LABELS.byMachine,
    info: [LABELS.byMachineWhat],
    span: `Covers: ${sourceSpan("session logs", span, zone)}`,
    body: [
      // The caveat that changes what the table means stays beside it (D-091).
      para(LABELS.elsewhere),
      machines.length === 0
        ? para(HTML_LABELS.noRequests)
        : tableView(
            LABELS.byMachine,
            [
              c.machine,
              c.requests,
              c.input,
              c.output,
              c.cacheRead,
              c.cacheWrite,
              c.week,
              c.covers,
              c.lastExport,
            ],
            rows,
            true,
          ),
      ...(week === null ? [] : [para(week, "sub")]),
    ].join("\n"),
  });
}

/**
 * Renders each machine's observed tokens at API list price and its share (D-102), below the seam.
 * @param data - Report data, with machines combined.
 * @returns The section.
 */
function renderMachinePriceSection(data: HtmlReportData): string {
  const c = LABELS.columns;
  /**
   * A share as a percentage.
   * @param value - The share, 0 to 1, or null.
   * @returns The percentage, or unknown.
   */
  const share = (value: number | null): string =>
    formatNumber(value === null ? null : value * 100, "percent");
  const rows = data.machinePrices.map((m): Row => {
    const name = machineName({ machine_label: m.label, is_this_machine: m.isThisMachine ? 1 : 0 });
    return {
      name,
      cells: [
        textCell(name),
        numberCell(formatNumber(m.listPriceUsd, "usd"), m.events),
        textCell(share(m.share)),
        textCell(formatNumber(m.weekListPriceUsd, "usd")),
        textCell(share(m.weekShare)),
        textCell(formatNumber(m.unpricedRequests, "count")),
      ],
    };
  });
  const week = data.latestWeek;
  const span = machinesSpan(data);
  return chartSection({
    id: "nm-machine-prices",
    heading: LABELS.apiListPriceByMachine,
    tag: HTML_LABELS.projectedTag,
    span: `Covers: ${sourceSpan("session logs", span, data.timeZone)}`,
    body: [
      para(LABELS.byMachineShare),
      rows.length === 0
        ? para(HTML_LABELS.noRequests)
        : tableView(
            LABELS.apiListPriceByMachine,
            [c.machine, c.apiListPrice, c.share, c.week, c.weekShare, c.unpriced],
            rows,
            true,
          ),
      ...(week === null
        ? []
        : [
            para(
              `${c.week}: ${formatInstant(week.startsAtUtc, data.timeZone)} to ${formatInstant(week.resetAtUtc, data.timeZone)}.`,
              "sub",
            ),
          ]),
    ].join("\n"),
  });
}

/** The page's tabs, in order: observed first, then projected after a visible gap (D-084). */
const TABS = [
  { key: "overview", label: HTML_LABELS.tabOverview, group: "observed" },
  { key: "windows", label: HTML_LABELS.tabWindows, group: "observed" },
  { key: "interruptions", label: HTML_LABELS.tabInterruptions, group: "observed" },
  // Models, repositories and machines, which had a tab each until D-120.
  { key: "usage", label: HTML_LABELS.tabUsage, group: "observed" },
  { key: "burn", label: HTML_LABELS.tabBurn, group: "projected" },
  { key: "price", label: HTML_LABELS.tabPrice, group: "projected" },
] as const;

/** A tab's key. */
type TabKey = (typeof TABS)[number]["key"];

/**
 * Renders the tab bar (D-084): two tab lists, observed and projected, apart and labeled. Shown only
 * when the script runs; without it the page reads top to bottom, seam included.
 * @returns The navigation HTML. The overview tab starts selected.
 */
function renderTabBar(): string {
  /**
   * Renders one group's tab list.
   * @param group - Which group.
   * @param label - The group's visible label.
   * @returns The group HTML.
   */
  const group = (group: "observed" | "projected", label: string): string => {
    const tabs = TABS.filter((tab) => tab.group === group)
      .map((tab) => {
        const selected = tab.key === "overview";
        return `<button type="button" role="tab" class="nm-tab" id="nm-tabbtn-${tab.key}" aria-controls="nm-tab-${tab.key}" aria-selected="${String(selected)}" tabindex="${selected ? 0 : -1}" data-tab="${tab.key}">${escapeHtml(tab.label)}</button>`;
      })
      .join("");
    return `<div class="nm-tabgroup nm-tabgroup-${group}"><span class="nm-group-label">${escapeHtml(label)}</span><div role="tablist" class="nm-tablist" aria-label="${escapeHtml(label)}">${tabs}</div></div>`;
  };
  return [
    `<nav class="nm-tabbar" aria-label="${escapeHtml(HTML_LABELS.tabsLabel)}">`,
    group("observed", HTML_LABELS.observedGroup),
    group("projected", HTML_LABELS.projectedGroup),
    "</nav>",
  ].join("\n");
}

/**
 * Wraps a tab's content in its panel.
 * @param key - The tab.
 * @param content - The panel's HTML.
 * @returns The panel; the overview's starts active.
 */
function tabPanel(key: TabKey, content: string): string {
  const active = key === "overview" ? " nm-active" : "";
  return `<div class="nm-tabpanel${active}" role="tabpanel" id="nm-tab-${key}" aria-labelledby="nm-tabbtn-${key}" data-tab="${key}">\n${content}\n</div>`;
}

/**
 * Formats the plan price cell, as the text report does.
 * @param month - A month.
 * @returns Name and price, or "none entered".
 */
function planText(month: MonthBar): string {
  return month.planName === null
    ? "none entered"
    : `${month.planName}, ${formatNumber(month.planUsdPerMonth, "usd")} per month`;
}

/**
 * Renders the notes the text report prints under the monthly table. The two counts resolve to
 * their requests like any other number on the page (principle 4); the plain notes don't count.
 * @param months - The months shown.
 * @param notes - Rate readings and the lower-bound count, with their requests.
 * @returns Paragraphs, escaped.
 */
function monthNotes(months: readonly MonthBar[], notes: PriceNotes): string[] {
  const lines: string[] = [];
  // One line per reading date, each with its own count, as renderProjected prints them.
  for (const reading of notes.rateReadings) {
    lines.push(
      countPara(
        `Rates were read from Anthropic's pricing page on ${reading.verifiedOn}; ${formatNumber(reading.pricedBeforeVerifiedRequests, "count")} requests dated before that are priced at those rates.`,
        reading.events,
        `Requests priced at the rate read on ${reading.verifiedOn}`,
        "note",
      ),
    );
  }
  if (notes.lowerBoundRequests > 0) {
    lines.push(
      countPara(
        `Requests with cache writes of unrecorded duration, priced at the 5-minute rate (their cost is a lower bound): ${formatNumber(notes.lowerBoundRequests, "count")}`,
        notes.lowerBoundEvents,
        "Requests priced as a lower bound",
        "note",
      ),
    );
  }
  if (months.some((month) => month.unpricedRequests > 0)) {
    lines.push(para(HTML_LABELS.unpricedNote, "note"));
  }
  if (months.every((month) => month.planName === null)) {
    lines.push(para(HTML_LABELS.planHint, "note"));
  }
  return lines;
}

/**
 * Renders observed tokens at API list price by month, the projected section below the seam.
 * @param data - Report data.
 * @returns The section.
 */
function renderMonthSection(data: HtmlReportData): string {
  const zone = data.timeZone;
  const months = data.months;
  // Months come in order, so the first starts the span and the last ends it.
  const span: Span = { from: months[0]?.span.from ?? null, to: months.at(-1)?.span.to ?? null };
  // D-091: behind the heading's "i"; the scope and "not a bill" are in sight on the card above.
  const heading = {
    id: "nm-months",
    heading: LABELS.apiListPrice,
    tag: HTML_LABELS.projectedTag,
    info: [`Months in ${zone}.`, LABELS.apiListPriceScope, HTML_LABELS.repricing],
  };
  const spanText = `Covers: ${sourceSpan("session logs", span, zone)}`;
  if (months.length === 0) {
    return chartSection({
      ...heading,
      span: spanText,
      body: para(HTML_LABELS.noRequests),
    });
  }
  const c = LABELS.columns;
  const rows = months.map((m): Row => ({
    name: m.month,
    cells: [
      textCell(m.month),
      numberCell(formatNumber(m.apiListPriceUsd, "usd"), m.events),
      textCell(planText(m)),
      numberCell(formatNumber(m.pricedRequests, "count"), m.events),
      numberCell(formatNumber(m.unpricedRequests, "count"), m.unpricedEvents),
      textCell(`${formatInstant(m.span.from, zone)} to ${formatInstant(m.span.to, zone)}`),
    ],
  }));
  return chartSection({
    ...heading,
    span: spanText,
    body: [
      tableView(
        LABELS.apiListPrice,
        [c.month, c.apiListPrice, c.planPrice, c.priced, c.unpriced, c.covers],
        rows,
      ),
      ...monthNotes(months, data.priceNotes),
    ].join("\n"),
  });
}

/**
 * The page's styles: lapis blue, papyrus, sand and gold (D-116). Theme tokens are shared with the chart SVG (G1.2), which fills and strokes
 * with `var(--...)`, so one redefinition under `prefers-color-scheme: dark` switches both. System
 * font stacks only: a web font would be a network request.
 */
const PAGE_STYLE = `
:root {
  color-scheme: light dark;
  --page: #f3ecdd; --surface: #fffdf8; --sunken: #e9dfca; --ink: #1b2340; --ink-2: #4c5168;
  --muted: #6b665f; --grid: #e6ddca; --axis: #c6b795; --water: #2a5fa5; --water-deep: #1d4580;
  --silt: #8a5c10; --limit: #a82040;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #0d1220; --surface: #151c2f; --sunken: #101728; --ink: #f3ecdc; --ink-2: #c5c2b8;
    --muted: #9a968e; --grid: #27304a; --axis: #3c4766; --water: #6d9fe0; --water-deep: #a3c4f0;
    --silt: #d8a94f; --limit: #e0567a;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--ink); font-family: var(--sans); font-size: 15px; line-height: 1.55; }
main { max-width: 1440px; margin: 0 auto; padding: 18px 20px 48px; display: grid; gap: 14px; }
@media (max-width: 520px) { main { padding: 20px 16px 48px; } }
h1 { font-size: clamp(24px, 4vw, 32px); line-height: 1.15; font-weight: 600; margin: 0; }
h2, h3 { margin: 0; }
h3 { font-size: 16px; font-weight: 600; }
p { margin: 0; }
.nm-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 24px; }
.nm-head .hook-warning { flex: 1 1 100%; }
.nm-name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; }
.meta, .span, .note { font-family: var(--mono); font-size: 12px; color: var(--muted); }
.nm-fresh { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
.nm-foot { border-top: 1px solid var(--grid); padding-top: 16px; }
.nm-link { font: inherit; font-size: 14px; color: var(--ink-2); background: none; border: 0; padding: 6px 0; cursor: pointer; }
.nm-link:hover { text-decoration: underline; }
.nm-privacy { width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 48px); overflow: auto; margin: auto; border: 0; border-radius: 22px; padding: 28px; background: var(--surface); color: var(--ink); }
.nm-privacy::backdrop { background: rgb(0 0 0 / 0.55); }
.nm-privacy h2 { font-size: 24px; line-height: 1.2; }
.nm-privacy ul { margin: 14px 0; padding-left: 20px; display: grid; gap: 8px; }
.nm-close { font: inherit; font-weight: 600; margin-top: 18px; padding: 10px 22px; border: 0; border-radius: 22px; background: var(--ink); color: var(--page); cursor: pointer; }
.nm-link:focus-visible, .nm-close:focus-visible, .nm-hide:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
@media print { .nm-link, .nm-close { display: none; } .nm-privacy { display: block; position: static; padding: 0; } }
.nm-refresh { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.nm-refresh button { font: inherit; font-size: 14px; font-weight: 600; color: var(--ink); background: var(--surface); border: 1px solid var(--ink-2); border-radius: 6px; padding: 6px 14px; cursor: pointer; }
.nm-refresh button:disabled { cursor: progress; opacity: .6; }
@media print { .nm-refresh { display: none; } }
.hook-warning { display: grid; gap: 4px; border-left: 3px solid var(--ink); padding: 8px 12px; background: var(--surface); font-weight: 600; }
.eyebrow { font-family: var(--mono); font-size: 12px; letter-spacing: 0.07em; text-transform: uppercase; color: var(--water); font-weight: 600; }
.eyebrow.projected { color: var(--silt); }
/* D-091: an explanation behind a small "i" beside a heading. Hover, keyboard focus, or a tap (the
   script's .nm-open) shows it; without the script, hover and focus still do. */
.nm-info { position: relative; display: inline-block; margin-left: 8px; vertical-align: 2px; }
.nm-info-btn { width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid var(--muted); background: transparent; color: var(--muted); font: italic 600 12px/1 Georgia, "Times New Roman", serif; padding: 0; cursor: help; }
.nm-info-btn:hover, .nm-info-btn:focus-visible, .nm-info.nm-open .nm-info-btn { border-color: var(--ink); color: var(--ink); }
.nm-info-text { display: none; position: absolute; left: 0; top: calc(100% + 6px); z-index: 10; width: max-content; max-width: min(420px, 80vw); padding: 10px 12px; background: var(--surface); border: 1px solid var(--axis); border-radius: 8px; box-shadow: 0 6px 20px rgb(0 0 0 / 0.2); font-size: 13px; font-weight: 400; line-height: 1.45; color: var(--ink-2); white-space: normal; letter-spacing: normal; text-transform: none; }
.nm-info-text > span { display: block; }
.nm-info-text > span + span { margin-top: 6px; }
.nm-info:hover .nm-info-text, .nm-info:focus-within .nm-info-text, .nm-info.nm-open .nm-info-text { display: block; }
/* On a narrow screen a popover beside the heading would run off the right edge: it opens as a sheet
   along the bottom of the screen instead. */
@media (max-width: 600px) {
  .nm-info-text { position: fixed; left: 12px; right: 12px; top: auto; bottom: 12px; width: auto; max-width: none; z-index: 20; }
}
/* Read by screen readers, not drawn. */
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
/* An empty column's full-height track, faint: in light mode it drew a grey stripe per window. */
.nm-track { fill-opacity: 0.5; }
.nm-part { display: grid; gap: 28px; }
.panel { display: grid; gap: 10px; background: var(--surface); border-radius: 10px; padding: 18px 20px; min-width: 0; }
@media (max-width: 520px) { .panel { padding: 14px 12px; } }
.panel-title { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; }
.caveat { font-size: 13px; color: var(--ink-2); }
.total { font-size: 15px; }
.total .num { font-weight: 600; }
.nm-counts { display: grid; gap: 2px; }
.nm-counts .count { font-size: 14px; margin-top: 6px; }
.nm-counts .sub { font-size: 13px; color: var(--ink-2); padding-left: 16px; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--ink-2); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { display: inline-block; }
.k-fill { width: 12px; height: 12px; border-radius: 2px; background: var(--water); }
.k-hit { width: 12px; height: 12px; border-radius: 2px; background: var(--limit); }
.k-price { width: 12px; height: 12px; border-radius: 2px; background: color-mix(in oklab, var(--silt) 62%, var(--surface)); }
.k-plan { width: 14px; height: 0; border-top: 2px dashed var(--ink-2); }
.plot svg { display: block; width: 100%; height: auto; overflow: visible; }
/* A phone scrolls a chart: a shrunken one can't be read (D-119). */
@media (max-width: 720px) {
  .plot { overflow-x: auto; }
  .plot svg { min-width: 1100px; }
}
svg text { font-family: var(--mono); font-size: 10.5px; fill: var(--muted); }
.nm-js [data-events], .nm-js .nm-col { cursor: pointer; }
[data-events]:focus-visible, .nm-col:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.nm-sel { outline: 2px solid var(--ink); outline-offset: 1px; }
.nm-hint { display: none; font-size: 13px; color: var(--muted); }
.nm-js .nm-hint { display: block; }
.nm-series-list { display: grid; gap: 6px; }
.nm-js .nm-series:not([open]) { display: none; }
.nm-series { background: var(--sunken); border-radius: 8px; padding: 10px 12px; }
.nm-series > summary { font-weight: 600; cursor: pointer; }
.nm-series[open] > * + * { margin-top: 8px; }
.seam { display: flex; align-items: center; gap: 12px; font-family: var(--mono); font-size: 12px; font-weight: 600; letter-spacing: 0.06em; color: var(--silt); }
.seam::before, .seam::after { content: ""; flex: 1; border-top: 2px dashed var(--silt); opacity: 0.7; }
#nm-observed-h { color: var(--water); }
.nm-events { background: var(--sunken); border-radius: 8px; padding: 10px 12px; font-size: 13px; display: grid; gap: 6px; }
.nm-events[hidden] { display: none; }
.nm-events-top { display: flex; align-items: start; justify-content: space-between; gap: 12px; }
.nm-hide { font: inherit; font-weight: 600; color: var(--ink); background: var(--surface); border: 0; border-radius: 6px; padding: 3px 10px; cursor: pointer; }
.nm-events summary { cursor: pointer; padding: 3px 0; overflow-wrap: anywhere; }
.nm-groups { display: grid; gap: 2px; }
.nm-groups > details > summary { font-weight: 600; }
.nm-groups details > :not(summary) { margin-left: 16px; }
.nm-events ul { margin: 2px 0 6px; padding: 0; list-style: none; font-family: var(--mono); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 260px; overflow: auto; }
details.nm-table > summary { cursor: pointer; font-size: 13px; color: var(--ink-2); }
details.nm-table, .nm-series { min-width: 0; max-width: 100%; }
.table-scroll { overflow-x: auto; max-width: 100%; margin-top: 8px; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
caption { text-align: left; font-size: 12px; color: var(--muted); padding-bottom: 4px; }
th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--grid); vertical-align: top; }
th { font-weight: 500; color: var(--muted); background: var(--sunken); white-space: nowrap; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
/* One line per cell: a narrow screen scrolls the table in its box rather than stacking its text. */
td { white-space: nowrap; }
code { font-family: var(--mono); }
.nm-tabpanel { display: grid; gap: 28px; min-width: 0; }
.nm-tabbar { display: none; }
.nm-tabs .nm-tabbar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 36px; background: var(--page); padding: 6px 0; border-bottom: 1px solid var(--grid); }
.nm-tabgroup { display: grid; gap: 4px; }
.nm-group-label { font-family: var(--mono); font-size: 11px; letter-spacing: 0.07em; text-transform: uppercase; font-weight: 600; color: var(--water); }
.nm-tabgroup-projected { padding-left: 20px; border-left: 2px dashed var(--silt); }
.nm-tabgroup-projected .nm-group-label { color: var(--silt); }
.nm-tablist { display: flex; flex-wrap: wrap; gap: 2px; }
/* Every menu is these pills, dark for the chosen one (D-118): the tabs, the views, the date ranges. */
.nm-tab, .nm-pick button { font: inherit; font-size: 14px; font-weight: 600; line-height: 1.2; min-height: 34px; padding: 0 14px; color: var(--ink-2); background: none; border: 0; border-radius: 22px; cursor: pointer; }
.nm-tab:hover, .nm-pick button:hover { color: var(--ink); }
.nm-tab:hover { background: var(--sunken); }
.nm-tab[aria-selected="true"], .nm-pick button[aria-pressed="true"] { background: var(--ink); color: var(--page); }
/* A high-contrast theme drops backgrounds, so the chosen one takes the system's own colors. */
@media (forced-colors: active) { .nm-tab[aria-selected="true"], .nm-pick button[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; } }
@media (max-width: 520px) { .nm-tab { min-height: 40px; } .nm-pick button { min-height: 44px; } }
.nm-tab:focus-visible, .nm-pick button:focus-visible, .nm-goto:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.nm-tabs .nm-tabpanel:not(.nm-active) { display: none; }
.nm-tabs .nm-part:not(.nm-has-active) { display: none; }
.nm-goto { font: inherit; font-size: 13px; color: var(--water-deep); background: var(--sunken); border: 0; border-radius: 6px; padding: 4px 10px; cursor: pointer; }
@media print {
  .nm-tabs .nm-tabbar, .nm-goto { display: none; }
  /* Every explanation in full on paper, where nothing can be hovered (D-091). */
  .nm-info-btn { display: none; }
  .nm-info { display: block; margin: 4px 0 0; }
  .nm-info-text { display: block; position: static; width: auto; max-width: none; padding: 0; border: 0; box-shadow: none; }
  /* Paper can't scroll a table's box, so cells wrap there again (screens keep one line per cell). */
  td { white-space: normal; }
  .table-scroll { overflow-x: visible; }
  /* The same selectors as the hiding rules, later in the sheet, so printing shows every tab. */
  .nm-tabs .nm-tabpanel:not(.nm-active), .nm-tabs .nm-part:not(.nm-has-active) { display: grid; }
}
`;

/**
 * The page's one script. Plain ES2015 in a string, with no imports and no network: it reads the
 * embedded event table and, on a click or on Enter or Space, lists the events behind the selected
 * element in its section's panel, formatted as `nilometer explain` prints them (time, then
 * `file:line`), and opens a gauge column's series. Its pure helpers sit on a global `NM` object so
 * the unit tests can run them in Node; the DOM wiring runs only in a browser. Every value from the
 * data reaches the page through `textContent`, never `innerHTML`, so a crafted path can't inject
 * elements. The one use of `innerHTML` is a closed series' own `<noscript>` markup, which this file
 * wrote and escaped, and which a browser without the script reads as HTML all the same (D-109).
 * It must never contain a closing-tag sequence, which a test checks.
 */
const PAGE_SCRIPT = `
"use strict";
var NM = (function () {
  /* Formats an ISO instant as the text report does: YYYY-MM-DD HH:MM in the report's zone. */
  function formatAt(iso, zone) {
    if (iso === null || iso === undefined) { return "unknown"; }
    var parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date(iso));
    function part(type) {
      for (var i = 0; i < parts.length; i++) { if (parts[i].type === type) { return parts[i].value; } }
      return "";
    }
    return part("year") + "-" + part("month") + "-" + part("day") + " " + part("hour") + ":" + part("minute");
  }
  /* Reads a data-events value: raw line IDs separated by spaces. */
  function parseIds(text) {
    return String(text || "").split(/\\s+/).filter(function (s) { return s !== ""; })
      .map(Number).filter(function (n) { return isFinite(n); });
  }
  /* Merges ID lists, each ID once, ascending, the order the data layer uses. */
  function union(lists) {
    var seen = {}, out = [];
    lists.forEach(function (list) { list.forEach(function (id) { if (!seen[id]) { seen[id] = true; out.push(id); } }); });
    return out.sort(function (a, b) { return a - b; });
  }
  /* Groups events by the project and session whose log holds them, most lines first (D-113). A
     session's subagents write files of their own under its ID, so they count with it. Inside a
     session, one line per event as explain prints it: time, two spaces, file:line, with the file
     left out where it is the session's own. Each session lists at most limit lines. */
  function groupEvents(ids, data, limit) {
    var groups = [], byName = {};
    function into(list, index, key, name) {
      if (!index[key]) { index[key] = { name: name, count: 0, parts: [], index: {}, lines: [], more: 0 }; list.push(index[key]); }
      index[key].count += 1;
      return index[key];
    }
    ids.forEach(function (id) {
      var e = data.events[id], file = e ? data.files[e.file] : undefined;
      var path = /^projects\\/([^\\/]+)\\/([^\\/]+?)(?:\\.jsonl|\\/(.+))$/.exec(file || "");
      var name = path ? (data.folders && data.folders[path[1]]) || path[1]
        : file === undefined ? "Unknown location" : file === "statusline.spool.jsonl" ? "Status line readings, " + file : file;
      var group = into(groups, byName, "g" + name, name);
      var part = into(group.parts, group.index, "p" + (path ? path[2] : ""), path ? path[2] : "");
      if (part.lines.length >= limit) { part.more += 1; return; }
      part.lines.push(!e ? "unknown  raw line " + id + ": not in this file"
        : formatAt(e.atUtc, data.timeZone) + "  " + (file === undefined ? "unknown location"
          : (path && !path[3]) || file === "statusline.spool.jsonl" ? "line " + e.line : (path ? path[3] : file) + ":" + e.line));
    });
    function most(a, b) { return b.count - a.count; }
    return groups.sort(most).map(function (g) {
      return { name: g.name, count: g.count, parts: g.parts.sort(most).map(function (p) {
        return { name: p.name, count: p.count, lines: p.lines, more: p.more };
      }) };
    });
  }
  /* Names a selected element at the head of its list: its data-label, else its SVG title, else
     its aria-label, which is how a gauge column names its window when opened by Enter. */
  function labelOf(el) {
    if (el.hasAttribute("data-label")) { return el.getAttribute("data-label"); }
    for (var i = 0; i < el.children.length; i++) {
      if (el.children[i].tagName.toLowerCase() === "title") { return el.children[i].textContent; }
    }
    if (el.hasAttribute("aria-label")) { return el.getAttribute("aria-label"); }
    return "";
  }
  /* Picks the tab a page address names ("#usage"), or the first tab when it names none (D-084). */
  function tabFromHash(hash, keys) {
    var key = String(hash || "").replace(/^#/, "");
    return keys.indexOf(key) >= 0 ? key : keys[0];
  }
  /* The tab an arrow, Home, or End key moves to, wrapping at both ends; -1 for any other key. */
  function nextTab(index, key, count) {
    if (key === "ArrowRight") { return (index + 1) % count; }
    if (key === "ArrowLeft") { return (index - 1 + count) % count; }
    if (key === "Home") { return 0; }
    if (key === "End") { return count - 1; }
    return -1;
  }
  return { formatAt: formatAt, parseIds: parseIds, union: union, groupEvents: groupEvents, labelOf: labelOf,
    tabFromHash: tabFromHash, nextTab: nextTab };
})();
if (typeof document !== "undefined") {
  (function () {
    /* Tabs (D-084): one panel at a time, and the part holding it, so the seam shows above a
       projected panel. Without this script every panel shows, top to bottom. */
    var tabs = Array.prototype.slice.call(document.querySelectorAll(".nm-tab"));
    if (tabs.length === 0) { return; }
    var keys = tabs.map(function (t) { return t.getAttribute("data-tab"); });
    document.documentElement.classList.add("nm-tabs");
    function select(key, focus) {
      tabs.forEach(function (t) {
        var on = t.getAttribute("data-tab") === key;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        if (on && focus) { t.focus(); }
      });
      Array.prototype.forEach.call(document.querySelectorAll(".nm-tabpanel"), function (p) {
        p.classList.toggle("nm-active", p.getAttribute("data-tab") === key);
      });
      Array.prototype.forEach.call(document.querySelectorAll(".nm-part"), function (part) {
        part.classList.toggle("nm-has-active", part.querySelector(".nm-tabpanel.nm-active") !== null);
      });
      if (window.history && window.history.replaceState) { window.history.replaceState(null, "", "#" + key); }
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { select(t.getAttribute("data-tab"), false); });
      t.addEventListener("keydown", function (e) {
        var n = NM.nextTab(i, e.key, tabs.length);
        if (n >= 0) { e.preventDefault(); select(keys[n], true); }
      });
    });
    document.addEventListener("click", function (e) {
      var go = e.target instanceof Element ? e.target.closest(".nm-goto") : null;
      if (go) { select(go.getAttribute("data-goto"), true); window.scrollTo(0, 0); }
    });
    select(NM.tabFromHash(window.location.hash, keys), false);
  })();
}
if (typeof document !== "undefined") {
  (function () {
    var LIMIT = ${EVENT_LIST_LIMIT};
    var source = document.getElementById("nm-data");
    if (!source) { return; }
    var data = JSON.parse(source.textContent);
    document.documentElement.classList.add("nm-js");
    /* Every element with events becomes reachable by keyboard; a gauge column is one stop. */
    function reachable(root) {
      Array.prototype.forEach.call(root.querySelectorAll("[data-events], .nm-col"), function (el) {
        var col = el.closest(".nm-col");
        if (col && col !== el) { return; }
        if (!el.hasAttribute("tabindex")) { el.setAttribute("tabindex", "0"); }
        if (el instanceof SVGElement && !el.hasAttribute("role")) { el.setAttribute("role", "button"); }
      });
    }
    reachable(document);
    /* A series is text inside noscript until it first opens (D-109); then it becomes the page's. */
    function fill(details) {
      var held = details.querySelector("noscript");
      if (!held) { return; }
      var box = document.createElement("template");
      box.innerHTML = held.textContent;
      details.replaceChild(box.content, held);
      reachable(details);
    }
    /* toggle doesn't bubble, so it is caught on the way down. */
    document.addEventListener("toggle", function (e) {
      if (e.target instanceof Element && e.target.matches("details.nm-series[open]")) { fill(e.target); }
      /* Closing a disclosure closes the list opened from inside it, which sits outside (D-113). */
      if (e.target instanceof Element && !e.target.open) {
        var section = e.target.closest("section.nm-chart"), panel = section ? section.querySelector(".nm-events") : null;
        if (panel && panel.nmFrom && (e.target.contains(panel.nmFrom)
          || (e.target.matches(".nm-series") && e.target.getAttribute("data-series") === panel.nmFrom.getAttribute("data-series")))) { hide(panel); }
      }
    }, true);
    function collect(el) {
      var lists = [];
      if (el.hasAttribute("data-events")) { lists.push(NM.parseIds(el.getAttribute("data-events"))); }
      Array.prototype.forEach.call(el.querySelectorAll("[data-events]"), function (child) {
        lists.push(NM.parseIds(child.getAttribute("data-events")));
      });
      return NM.union(lists);
    }
    /* A closed disclosure: a name, how many lines are under it, and what it holds. */
    function fold(name, count, open) {
      var box = document.createElement("details"), head = document.createElement("summary");
      head.textContent = name + " (" + count.toLocaleString("en-US") + (count === 1 ? " line)" : " lines)");
      box.appendChild(head);
      box.open = open;
      return box;
    }
    function listLines(part) {
      var box = document.createElement("div"), list = document.createElement("ul");
      part.lines.forEach(function (line) { var li = document.createElement("li"); li.textContent = line; list.appendChild(li); });
      box.appendChild(list);
      if (part.more > 0) {
        var more = document.createElement("p");
        more.textContent = part.more.toLocaleString("en-US") + " more not listed; nilometer explain lists every event.";
        box.appendChild(more);
      }
      return box;
    }
    function sourcesOf(ids) {
      var box = document.createElement("div"), groups = NM.groupEvents(ids, data, LIMIT);
      box.className = "nm-groups";
      groups.forEach(function (group) {
        /* A handful is quicker to read than to open. */
        var few = ids.length <= 5, project = fold(group.name, group.count, few || groups.length === 1);
        group.parts.forEach(function (part) {
          if (part.name === "") { project.appendChild(listLines(part)); return; }
          var session = fold("Session " + part.name, part.count, few);
          session.appendChild(listLines(part));
          project.appendChild(session);
        });
        box.appendChild(project);
      });
      return box;
    }
    function hide(panel) {
      panel.hidden = true;
      panel.textContent = "";
      var from = panel.nmFrom;
      panel.nmFrom = null;
      if (from) { from.classList.remove("nm-sel"); }
      /* A window's chart was opened with its answer, so it closes with it (D-114). */
      if (from && from.matches(".nm-col")) { openSeries(null); }
    }
    function show(panel, ids, label, about) {
      panel.textContent = "";
      var top = document.createElement("div"), text = document.createElement("p"), close = document.createElement("button");
      top.className = "nm-events-top";
      text.className = about ? "nm-about" : "nm-events-label";
      text.textContent = about || label;
      close.type = "button";
      close.className = "nm-hide";
      close.textContent = "Hide";
      close.addEventListener("click", function () {
        var from = panel.nmFrom;
        hide(panel);
        /* The button is gone, so the keyboard goes back to what opened the list. */
        if (from) { from.focus({ preventScroll: true }); }
      });
      top.appendChild(text);
      top.appendChild(close);
      panel.appendChild(top);
      /* An answer in words comes first, with the log lines folded under it (D-112). */
      if (about) {
        var more = fold("Sources", ids.length, false);
        more.appendChild(sourcesOf(ids));
        panel.appendChild(more);
      } else { panel.appendChild(sourcesOf(ids)); }
      panel.hidden = false;
      /* A tall picture can leave the answer below the screen. */
      if (about) { panel.scrollIntoView({ block: "nearest" }); }
    }
    function openSeries(key) {
      Array.prototype.forEach.call(document.querySelectorAll("details.nm-series"), function (d) {
        var on = d.getAttribute("data-series") === key;
        if (on) { fill(d); }
        d.open = on;
      });
    }
    function activate(target) {
      var col = target.closest(".nm-col");
      var el = target.closest("[data-events]");
      /* An element inside the column lists its own events; the column itself lists them all. */
      var chosen = el && (!col || col.contains(el)) ? el : col;
      if (!chosen) { return; }
      if (col) { openSeries(col.getAttribute("data-series")); }
      var ids = chosen === el ? NM.parseIds(el.getAttribute("data-events")) : collect(col);
      var section = chosen.closest("section.nm-chart");
      var panel = section ? section.querySelector(".nm-events") : null;
      /* The same thing again closes its list (D-113). */
      if (panel && !panel.hidden && panel.nmFrom === chosen) { hide(panel); return; }
      if (!panel) { return; }
      /* Each section remembers what opened its list, so closing one never touches another's. */
      if (panel.nmFrom) { panel.nmFrom.classList.remove("nm-sel"); }
      show(panel, ids, NM.labelOf(chosen), chosen.getAttribute("data-about"));
      panel.nmFrom = chosen;
      chosen.classList.add("nm-sel");
      if (col) {
        var chart = section.querySelector(".nm-series[open]");
        if (chart) { chart.scrollIntoView({ block: "nearest" }); }
      }
    }
    /* D-091: a tap or click toggles an explanation; a click elsewhere or Escape closes them. */
    function closeInfo(except) {
      var open = document.querySelectorAll(".nm-info.nm-open");
      for (var i = 0; i < open.length; i += 1) {
        if (open[i] !== except) {
          open[i].classList.remove("nm-open");
          open[i].querySelector(".nm-info-btn").setAttribute("aria-expanded", "false");
        }
      }
    }
    document.addEventListener("click", function (e) {
      var button = e.target instanceof Element ? e.target.closest(".nm-info-btn") : null;
      if (button) {
        var box = button.parentElement;
        closeInfo(box);
        var opening = !box.classList.contains("nm-open");
        box.classList.toggle("nm-open", opening);
        button.setAttribute("aria-expanded", String(opening));
        return;
      }
      closeInfo(null);
      if (e.target instanceof Element) { activate(e.target); }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeInfo(null); }
      var t = e.target;
      if ((e.key === "Enter" || e.key === " ") && t instanceof Element && t.matches("[data-events], .nm-col")) {
        e.preventDefault();
        activate(t);
      }
    });
  })();
}
`;

/**
 * The Refresh button's script, for a page `nilometer view` serves (D-097): it posts to the server,
 * counts the seconds while the server ingests and rebuilds, then reloads the same address, so the
 * tab in the address (#windows, #interruptions...) stays open.
 * @returns The script, with its wording from {@link HTML_LABELS}.
 */
function refreshScript(): string {
  const text = JSON.stringify({
    refreshing: HTML_LABELS.refreshing,
    failed: HTML_LABELS.refreshFailed,
    stopped: HTML_LABELS.refreshStopped,
  }).replace(/</g, "\\u003c");
  return `
"use strict";
(function () {
  var TEXT = ${text};
  var button = document.getElementById("nm-refresh");
  var status = document.getElementById("nm-refresh-status");
  if (button === null || status === null) { return; }
  button.addEventListener("click", function () {
    var started = Date.now();
    button.disabled = true;
    function tick() { status.textContent = TEXT.refreshing + " (" + Math.round((Date.now() - started) / 1000) + " s)"; }
    tick();
    var timer = setInterval(tick, 1000);
    function stop(message) { clearInterval(timer); button.disabled = false; status.textContent = message; }
    fetch(button.getAttribute("data-path"), { method: "POST" })
      .then(function (response) {
        return response.json().then(function (body) {
          if (response.ok && body.ok) { clearInterval(timer); location.reload(); return; }
          stop(TEXT.failed + ": " + body.message);
        });
      })
      .catch(function () { stop(TEXT.stopped); });
  });
})();
`;
}

/**
 * Renders the whole page (step G1.3, D-070): header, coverage, the observed sections, the seam,
 * and the projected monthly section, in the text report's order, with the event table embedded for
 * the script and a table view under every chart.
 * @param data - Everything the report draws, from `loadHtmlData`.
 * @param serving - How `nilometer view` serves the page (D-097); omitted for a saved page.
 * @returns One self-contained, ASCII-only HTML document; never throws for well-formed data.
 * @see D-070
 */
function renderPage(data: HtmlReportData, serving?: PageServing): string {
  const options: ChartOptions = { timeZone: data.timeZone, width: CHART_WIDTH };
  const embedded = embedJson({
    timeZone: data.timeZone,
    files: data.files,
    folders: folderNames(data),
    events: data.events,
  });
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(HTML_LABELS.pageTitle)}</title>`,
    `<style>${PAGE_STYLE}${OVERVIEW_STYLE}${WINDOWS_STYLE}${LOCKOUT_STYLE}${DELTA_STYLE}${PROJECTED_STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    renderHeader(data, serving),
    // Navigation only: its labels name the tabs, so the projected group's label sits above the
    // seam, while every projected panel stays below it in the document (principle 2, D-084).
    renderTabBar(),
    '<section class="nm-part" id="nm-observed" aria-labelledby="nm-observed-h">',
    // The tab group's label already shows OBSERVED; the section keeps its heading for screen readers.
    `<h2 class="eyebrow sr-only" id="nm-observed-h">${escapeHtml(LABELS.observed)}</h2>`,
    tabPanel("overview", renderOverview(data)),
    tabPanel("windows", renderWindows(data, options)),
    tabPanel(
      "interruptions",
      [
        '<div class="nm-win">',
        renderLockoutTimeline(data),
        renderLockoutSection(data),
        "</div>",
      ].join("\n"),
    ),
    tabPanel(
      "usage",
      [
        '<div class="nm-win">',
        renderDelta(data),
        renderModelSection(data),
        renderRepoSection(data),
        // Only once this machine has joined a folder (D-101).
        ...(data.combining ? [renderMachineSection(data)] : []),
        "</div>",
      ].join("\n"),
    ),
    "</section>",
    // The seam: everything below it is derived from the observations above (principle 2).
    '<section class="nm-part" id="nm-projected" aria-labelledby="nm-seam">',
    `<h2 class="seam" id="nm-seam">${escapeHtml(LABELS.projected)}</h2>`,
    tabPanel("burn", projectedTab(renderBurnCards(data), renderBurnSection(data))),
    tabPanel(
      "price",
      projectedTab(
        renderPriceCard(data),
        renderMonthSection(data),
        data.combining ? renderMachinePriceSection(data) : "",
      ),
    ),
    "</section>",
    renderFooter(data, serving),
    "</main>",
    `<script type="application/json" id="nm-data">${embedded}</script>`,
    `<script>${PAGE_SCRIPT}${OVERVIEW_SCRIPT}${WINDOWS_SCRIPT}${DELTA_SCRIPT}</script>`,
    // Only when served: a saved page makes no network requests (D-097).
    ...(serving === undefined ? [] : [`<script>${refreshScript()}</script>`]),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * Lays out a projected tab: its sections under one another, as in the observed tabs.
 * @param sections - The sections; "" for one the page doesn't have.
 * @returns The tab's HTML.
 */
function projectedTab(...sections: readonly string[]): string {
  return ['<div class="nm-win">', ...sections.filter((s) => s !== ""), "</div>"].join("\n");
}

/**
 * Renders the HTML report, typed by the contract so a signature change fails the typecheck.
 * @param data - Everything the report draws.
 * @returns The page.
 * @see D-070
 */
export const renderHtmlReport: RenderHtmlReport = renderPage;
