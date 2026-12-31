/**
 * @file Guards on the HTML report's output (step G1.3, D-070): audit check A9's banned-phrase
 * rule over the page's visible text, no network reference anywhere in the file, observed sections
 * above the seam and the projected one below it (principle 2), a span in every chart section
 * (principle 5), embedded data that can't break out of its script tag, and ASCII-only output
 * (D-063).
 *
 * Runs the real page with the real chart module, so a chart that brings in a banned phrase or a
 * network URL fails here too. The report data is synthetic and built by hand in this file (no
 * database), in three shapes: a full report modeled on the scenario in
 * `tests/unit/viewer/html-fixture.ts`, an empty one, and a hostile one whose names try to break out
 * of the page. Each guard first proves it can see what it is looking for, so a guard that never
 * fires can't pass for one that works.
 */
import { describe, expect, it } from "vitest";

import type { HtmlReportData } from "../../viewer/html-contract.js";
import { HTML_LABELS, renderHtmlReport } from "../../viewer/html.js";
import { OVERVIEW_LABELS } from "../../viewer/html-overview.js";
import { LABELS } from "../../viewer/render.js";
import { overviewRanges, overviewWeek } from "../unit/viewer/overview-fixture.js";
import { bannedPhrases, findBanned } from "./banned-phrases.js";

/**
 * Places a time on the scenario's day.
 * @param time - `HH:MM:SS` UTC.
 * @returns ISO-8601 UTC with milliseconds.
 */
const at = (time: string): string => `2026-09-03T${time}.000Z`;

/** The current week for the overview, the weekly window at 16%. */
const CURRENT = overviewWeek("2026-09-03T00:00:00.000Z", 16, {
  open: true,
  lastAtUtc: at("13:05:10"),
});

/**
 * One earlier week per count, back from the current one.
 * @param count - How many.
 * @param skip - Weeks left out between them and the current one, drawn as missing.
 * @returns The weeks, oldest first; the oldest reached the limit and had more lockouts than dots.
 */
const earlier = (count: number, skip: number): ReturnType<typeof overviewWeek>[] =>
  Array.from({ length: count }, (_, i) =>
    overviewWeek(
      new Date(
        Date.parse("2026-09-03T00:00:00Z") - (count - i + skip) * 7 * 86_400_000,
      ).toISOString(),
      i === 0 ? 100 : 40 + i,
      i === 0
        ? {
            reachedLimit: true,
            reachedAtUtc: "2026-08-30T00:00:00.000Z",
            reachedBeforeResetSeconds: 90_000,
            lockouts: 6,
            weeklyLockouts: 1,
            fiveHourLockouts: 4,
            lockoutEvents: [8],
          }
        : { lockouts: 1, reachedLimit: i === 1 },
    ),
  );

/**
 * The overview in three states, one per range, so guard (a) reads every line it can print: a usual
 * range with missing weeks and more marks than the column holds; too few weeks for one; and no open
 * weekly window.
 */
const OVERVIEW = overviewRanges(
  {
    weeksSpan: { from: at("10:00:05"), to: at("13:05:10") },
    logsSpan: { from: at("10:00:00"), to: at("13:05:10") },
    lockouts: 1,
    lockoutSeconds: 3600,
    lockoutEvents: [8],
    lockoutLimits: [{ limit: "unknown", lockouts: 1, seconds: 3600, events: [8] }],
    lockoutBars: [0],
    longestLockout: 0,
    usage: { requests: 12, outputTokens: 60 },
    repos: [
      { repository: "/home/example/a", kind: "repo", requests: 6, outputTokens: 40, events: [4] },
      { repository: null, kind: "unresolved", requests: 5, outputTokens: 20, events: [2] },
      { repository: "/home/example/b", kind: "missing", requests: 1, outputTokens: 0, events: [6] },
    ],
    machines: [
      { label: "laptop", isThisMachine: true, requests: 11, outputTokens: 50, events: [4] },
      { label: "desktop", isThisMachine: false, requests: 1, outputTokens: 10, events: [2] },
    ],
    models: Array.from({ length: 6 }, (_, i) => ({
      model: `claude-opus-${String(i)}`,
      requests: 1,
      outputTokens: 10 - i,
      events: [4],
    })),
  },
  {
    "4": {
      weeks: [...earlier(25, 1), CURRENT],
      usual: [
        { elapsedSeconds: 10_800, weeks: 5, low: 2, middle: 4, high: 6 },
        { elapsedSeconds: 604_800, weeks: 5, low: 50, middle: 60, high: 70 },
      ],
      usualNow: { elapsedSeconds: 47_110, weeks: 5, low: 5, middle: 9, high: 12, events: [11, 12] },
    },
    "8": {
      weeks: [...earlier(1, 0), CURRENT],
      usualNow: { elapsedSeconds: 47_110, weeks: 1, low: 5, middle: 5, high: 5, events: [11] },
    },
    all: { weeks: earlier(3, 2), average: { used: 55, weeks: 3, events: [14] } },
  },
);

/**
 * Full synthetic report: a window reading 103% with a hit, a lockout, two models, a month. Every
 * conditional line has something to say, so its wording is guarded too: hit 9 has an unknown
 * window and reset, and hit 16 has no time, so both are in no column (the contract's rule); and
 * reading 15 came after its window's reset.
 */
const FULL: HtmlReportData = {
  overview: OVERVIEW,
  // A window at the limit in no recorded week, so that row's words are guarded too (D-114).
  fiveHours: {
    windows: [
      {
        startUtc: at("08:00:00"),
        resetAtUtc: at("13:00:00"),
        weekResetAtUtc: null,
        reachedLimit: true,
      },
    ],
    ranges: (["4", "8", "all"] as const).map((key) => ({
      key,
      windows: key === "all" ? 1 : 0,
      reached: key === "all" ? 1 : 0,
      events: key === "all" ? [8, 13] : [],
    })),
  },
  timeZone: "UTC",
  lastIngestAt: at("13:10:00"),
  generatedAtUtc: at("14:00:00"),
  coverage: [
    { source: "session_logs", span: { from: at("10:00:00"), to: at("13:05:10") } },
    { source: "status_line", span: { from: at("10:00:05"), to: at("13:05:10") } },
  ],
  gauge: [
    {
      window: "five_hour",
      resetAtUtc: at("13:00:00"),
      open: false,
      peak: 103,
      peakAtUtc: at("11:58:00"),
      last: 103,
      lastAtUtc: at("11:58:00"),
      readings: 3,
      // Only hit 8: hit 16 has no time, so no column holds it.
      limitHits: 1,
      peakEvents: [13],
      lastEvents: [13],
      hitEvents: [8],
    },
    {
      window: "seven_day",
      resetAtUtc: "2026-09-10T00:00:00.000Z",
      open: true,
      peak: 16,
      peakAtUtc: at("13:05:10"),
      last: 16,
      lastAtUtc: at("13:05:10"),
      readings: 4,
      limitHits: 0,
      peakEvents: [14],
      lastEvents: [14],
      hitEvents: [],
    },
  ],
  series: [
    {
      window: "five_hour",
      resetAtUtc: at("13:00:00"),
      points: [
        { atUtc: at("10:00:05"), used: 20, event: 11, stale: false },
        { atUtc: at("10:00:20"), used: 60, event: 12, stale: false },
        { atUtc: at("11:58:00"), used: 103, event: 13, stale: false },
        // Stale: below the 103 before it (D-089), so its hollow marker's wording is guarded too.
        { atUtc: at("12:30:00"), used: 70, event: 15, stale: true },
      ],
      hits: [{ atUtc: at("12:00:00"), event: 8 }],
    },
    {
      window: "seven_day",
      resetAtUtc: "2026-09-10T00:00:00.000Z",
      points: [
        { atUtc: at("10:00:05"), used: 10, event: 11, stale: false },
        { atUtc: at("13:05:10"), used: 16, event: 14, stale: false },
      ],
      hits: [],
    },
  ],
  lockouts: [
    {
      lockedFromUtc: at("12:00:00"),
      limit: "five_hour",
      lockedUntilUtc: at("13:00:00"),
      seconds: 3600,
      hits: 1,
      refusedRequests: 1,
      sessions: 1,
      resetToNextRequestSeconds: 310,
      resetAfterCoverage: false,
      events: [8],
      nextRequestEvents: [10],
      // Resumed by Claude Code, so the page's resumption wording is guarded too (D-077).
      autoContinuations: 1,
      firstAutoContinuationSeconds: 46,
      autoContinuationEvents: [11],
      // Drawn in a lane, so the lane heading's wording is guarded too (D-075).
      period: {
        kind: "plan",
        fromMonth: "2026-09",
        toMonth: null,
        untilMonth: null,
        planName: "Max",
      },
    },
  ],
  interruptions: {
    hits: 3,
    fiveHourHits: 2,
    sevenDayHits: 0,
    unknownWindowHits: 1,
    loggedHits: 3,
    statusLineOnlyHits: 0,
    lockoutSeconds: 3600,
    lockoutIntervals: 1,
    hitsWithUnknownReset: 2,
    unknownResetEvents: [9, 16],
    hitsInNoColumn: 2,
    hitsInNoColumnEvents: [9, 16],
    events: [8, 9, 16],
    // By hand: 9 has no window (so it's in no column); 8 and 16 are five-hour; all three logged.
    fiveHourEvents: [8, 16],
    sevenDayEvents: [],
    unknownWindowEvents: [9],
    loggedEvents: [8, 9, 16],
    statusLineOnlyEvents: [],
    span: { from: at("10:00:00"), to: at("13:05:10") },
    // Every period name and month form the page can print (D-075, step G2.2).
    byPlan: [
      {
        period: {
          kind: "none",
          fromMonth: null,
          toMonth: "2026-06",
          untilMonth: "2026-07",
          planName: null,
        },
        hits: 0,
        lockouts: 0,
        lockoutSeconds: 0,
        span: { from: at("10:00:00"), to: at("10:00:00") },
        hitEvents: [],
        lockoutEvents: [],
      },
      {
        period: {
          kind: "plan",
          fromMonth: "2026-07",
          toMonth: "2026-08",
          untilMonth: "2026-09",
          planName: "Pro",
        },
        hits: 0,
        lockouts: 0,
        lockoutSeconds: 0,
        span: { from: at("10:00:00"), to: at("10:00:00") },
        hitEvents: [],
        lockoutEvents: [],
      },
      {
        period: {
          kind: "plan",
          fromMonth: "2026-09",
          toMonth: null,
          untilMonth: null,
          planName: "Max",
        },
        hits: 2,
        lockouts: 1,
        lockoutSeconds: 3600,
        span: { from: at("10:00:05"), to: at("13:05:10") },
        hitEvents: [8, 9],
        lockoutEvents: [8],
      },
      {
        period: {
          kind: "unknown",
          fromMonth: null,
          toMonth: null,
          untilMonth: null,
          planName: null,
        },
        hits: 1,
        lockouts: 0,
        lockoutSeconds: 0,
        span: { from: null, to: null },
        hitEvents: [16],
        lockoutEvents: [],
      },
    ],
  },
  afterReset: { count: 1, events: [15] },
  // Both levels in one window, so the section's every line and column label is guarded (D-087).
  crossings: [
    {
      resetAtUtc: at("17:00:00"),
      threshold: 75,
      firstAtUtc: at("12:00:00"),
      usedPercentage: 80,
      secondsBeforeReset: 18_000,
      events: [15],
    },
    {
      resetAtUtc: at("17:00:00"),
      threshold: 90,
      firstAtUtc: at("13:00:00"),
      usedPercentage: 95,
      secondsBeforeReset: 14_400,
      events: [15],
    },
  ],
  models: [
    { model: "claude-opus-5", requests: 3, outputTokens: 360, events: [4, 6, 10] },
    { model: "claude-sonnet-5", requests: 1, outputTokens: 100, events: [2] },
  ],
  // Twelve rows, so the remainder bar and its legend are drawn, one directory gone and one request
  // with no cwd, so every repository line and legend key the page can print is guarded (step G2.1).
  repos: [
    {
      repository: "/home/example/alpha",
      kind: "repo",
      requests: 1,
      outputTokens: 120,
      events: [2],
    },
    {
      repository: "/home/example/gone",
      kind: "missing",
      requests: 1,
      outputTokens: 110,
      events: [4],
    },
    { repository: null, kind: "unresolved", requests: 1, outputTokens: 100, events: [6] },
    ...Array.from({ length: 9 }, (_, i) => ({
      repository: `/home/example/r${String(i)}`,
      kind: "not_git",
      requests: 1,
      outputTokens: 90 - i,
      events: [10],
    })),
  ],
  home: "/home/example",
  missingHookPath: "/home/example/nilometer/hooks/statusline.sh",
  // Combining machines (D-102), so the Machines tab and the per-machine prices are guarded too.
  combining: true,
  machines: [
    {
      label: "Desk",
      isThisMachine: true,
      requests: 2,
      inputTokens: 10,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      weekRequests: 2,
      span: { from: at("10:00:00"), to: at("13:05:10") },
      lastExportAtUtc: null,
      events: [1],
    },
    {
      label: "Laptop",
      isThisMachine: false,
      requests: 1,
      inputTokens: 5,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      weekRequests: 0,
      span: { from: at("11:00:00"), to: at("11:00:00") },
      lastExportAtUtc: at("12:00:00"),
      events: [2],
    },
  ],
  latestWeek: {
    startsAtUtc: "2026-08-28T14:00:00.000Z",
    resetAtUtc: at("14:00:00"),
    lastUsedPercentage: 46,
  },
  machinePrices: [
    {
      label: "Desk",
      isThisMachine: true,
      listPriceUsd: 1.5,
      share: 0.75,
      weekListPriceUsd: 1.5,
      weekShare: 1,
      unpricedRequests: 0,
      events: [1],
    },
    {
      label: "Laptop",
      isThisMachine: false,
      listPriceUsd: 0.5,
      share: 0.25,
      weekListPriceUsd: 0,
      weekShare: 0,
      unpricedRequests: 0,
      events: [2],
    },
  ],
  // An alias, so the line naming it is guarded too (D-092).
  repositoryAliases: [
    { from: "/home/example/old-name", to: "/home/example/alpha", by: "entered" },
    { from: "/home/example/older", to: "/home/example/alpha", by: "first_commit" },
  ],
  movedFolders: [{ from: "/home/example/old-name", to: "/home/example/alpha" }],
  // Every sentence describeBurnRate can produce: limit before the reset, after it, already
  // reached, and with no projected time.
  burn: [
    {
      window: "seven_day",
      resetAtUtc: "2026-09-10T00:00:00.000Z",
      windowStartUtc: "2026-09-03T00:00:00.000Z",
      last: 16,
      lastAtUtc: at("13:05:10"),
      limitReached: false,
      ratePerHour: 1.2,
      projectedLimitAtUtc: "2026-09-06T09:47:17.500Z",
      limitBeforeReset: true,
      projectedAtReset: null,
      span: { from: at("10:00:05"), to: at("13:05:10") },
      events: [13],
    },
    {
      window: "five_hour",
      resetAtUtc: at("18:00:00"),
      windowStartUtc: at("13:00:00"),
      last: 2,
      lastAtUtc: at("13:05:10"),
      limitReached: false,
      projectedAtReset: 50,
      ratePerHour: 10,
      projectedLimitAtUtc: at("23:00:00"),
      limitBeforeReset: false,
      span: { from: at("10:00:05"), to: at("13:05:10") },
      events: [13],
    },
    {
      window: "five_hour",
      resetAtUtc: at("17:00:00"),
      windowStartUtc: at("12:00:00"),
      last: 103,
      lastAtUtc: at("12:30:00"),
      limitReached: true,
      projectedAtReset: null,
      ratePerHour: 206,
      projectedLimitAtUtc: null,
      limitBeforeReset: false,
      span: { from: at("10:00:05"), to: at("13:05:10") },
      events: [13],
    },
    {
      window: "five_hour",
      resetAtUtc: at("16:00:00"),
      windowStartUtc: at("11:00:00"),
      last: 0,
      lastAtUtc: at("11:00:00"),
      limitReached: false,
      projectedAtReset: null,
      ratePerHour: null,
      projectedLimitAtUtc: null,
      limitBeforeReset: false,
      span: { from: at("10:00:05"), to: at("13:05:10") },
      events: [13],
    },
  ],
  months: [
    {
      month: "2026-09",
      apiListPriceUsd: 0.0123,
      planName: "Max",
      planUsdPerMonth: 100,
      pricedRequests: 4,
      unpricedRequests: 1,
      unpricedEvents: [12],
      span: { from: at("10:00:05"), to: at("13:05:10") },
      events: [2, 4, 6, 10],
    },
  ],
  priceNotes: { rateReadings: [], lowerBoundRequests: 0, lowerBoundEvents: [] },
  files: ["-fixture-html/s1.jsonl", "status-line/readings.jsonl"],
  events: {
    2: { file: 0, line: 2, atUtc: at("10:00:05") },
    4: { file: 0, line: 4, atUtc: at("10:00:20") },
    6: { file: 0, line: 6, atUtc: at("11:58:00") },
    8: { file: 0, line: 8, atUtc: at("12:00:00") },
    9: { file: 0, line: 9, atUtc: at("12:40:00") },
    10: { file: 0, line: 10, atUtc: at("13:05:10") },
    11: { file: 1, line: 1, atUtc: at("10:00:05") },
    12: { file: 1, line: 2, atUtc: at("10:00:20") },
    13: { file: 1, line: 3, atUtc: at("11:58:00") },
    14: { file: 1, line: 4, atUtc: null },
    15: { file: 1, line: 5, atUtc: at("13:00:30") },
    16: { file: 0, line: 12, atUtc: null },
  },
};

/** The same report with nothing recorded. */
const EMPTY: HtmlReportData = {
  ...FULL,
  overview: overviewRanges(),
  fiveHours: {
    windows: [],
    ranges: (["4", "8", "all"] as const).map((key) => ({
      key,
      windows: 0,
      reached: 0,
      events: [],
    })),
  },
  lastIngestAt: null,
  coverage: [
    { source: "session_logs", span: { from: null, to: null } },
    { source: "status_line", span: { from: null, to: null } },
  ],
  gauge: [],
  series: [],
  lockouts: [],
  interruptions: {
    hits: 0,
    fiveHourHits: 0,
    sevenDayHits: 0,
    unknownWindowHits: 0,
    loggedHits: 0,
    statusLineOnlyHits: 0,
    lockoutSeconds: 0,
    lockoutIntervals: 0,
    hitsWithUnknownReset: 0,
    unknownResetEvents: [],
    hitsInNoColumn: 0,
    hitsInNoColumnEvents: [],
    events: [],
    fiveHourEvents: [],
    sevenDayEvents: [],
    unknownWindowEvents: [],
    loggedEvents: [],
    statusLineOnlyEvents: [],
    span: { from: null, to: null },
    byPlan: [],
  },
  afterReset: { count: 0, events: [] },
  crossings: [],
  models: [],
  repos: [],
  burn: [],
  months: [],
  files: [],
  events: {},
};

/** A path that tries to close the data block and open a script of its own. */
const HOSTILE_PATH = "-evil/</script><script>alert(1)</script><!--.jsonl";

/** The full report with names that try to break out of the page. */
const HOSTILE: HtmlReportData = {
  ...FULL,
  models: [{ model: "</script><b>x</b>", requests: 1, outputTokens: 1, events: [2] }],
  overview: overviewRanges({
    models: [{ model: "</script><b>x</b>", requests: 1, outputTokens: 1, events: [2] }],
    repos: [
      {
        repository: "/home/example/</script><b>x</b>",
        kind: "repo",
        requests: 1,
        outputTokens: 1,
        events: [2],
      },
    ],
  }),
  // Another machine names itself (D-103): a label is checked for control characters, not markup.
  machines: FULL.machines.map((m) => ({ ...m, label: "</script><b>x</b>" })),
  machinePrices: FULL.machinePrices.map((m) => ({ ...m, label: "</script><b>x</b>" })),
  repos: [
    {
      repository: "/home/example/</script><b>x</b>",
      kind: "repo",
      requests: 1,
      outputTokens: 1,
      events: [2],
    },
  ],
  files: [HOSTILE_PATH, "status-line/readings.jsonl"],
};

/** Every report shape the guards run over. */
const REPORTS: readonly (readonly [string, HtmlReportData])[] = [
  ["full", FULL],
  ["empty", EMPTY],
  ["hostile", HOSTILE],
];

/** Named character references the page writes, decoded for reading. */
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
  middot: "|",
  ndash: "-",
};

/**
 * Decodes the character references in HTML text.
 * @param text - Text with references.
 * @returns The text a reader sees; an unknown named reference becomes a space.
 */
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (_, ref: string) => {
    if (ref.startsWith("#x") || ref.startsWith("#X")) {
      return String.fromCodePoint(parseInt(ref.slice(2), 16));
    }
    if (ref.startsWith("#")) {
      return String.fromCodePoint(parseInt(ref.slice(1), 10));
    }
    return NAMED[ref.toLowerCase()] ?? " ";
  });
}

/**
 * Extracts what a reader of the page sees: scripts, styles, tags, and their attributes removed,
 * references decoded. SVG `<title>` text stays, since a browser shows it on hover.
 * @param html - The page.
 * @returns The visible text.
 */
function visibleText(html: string): string {
  // Whitespace runs collapse to one space, as a browser renders them, so a sentence built from
  // inline elements (each split count is its own <span>) reads as the sentence the reader sees.
  // findBanned already matches across any whitespace; this is for the tests that quote sentences.
  return decode(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  ).replace(/\s+/g, " ");
}

/**
 * Collects attribute values that reach a reader another way: read aloud by a screen reader, shown
 * as a tooltip, or written into the events panel by the script.
 * @param html - The page.
 * @returns The values, decoded, one per line.
 */
function spokenAttributes(html: string): string {
  return [...html.matchAll(/\s(?:aria-label|title|alt|data-label|data-about)="([^"]*)"/g)]
    .map((match) => decode(match[1] ?? ""))
    .join("\n");
}

/**
 * Collects the string literals of the page's inline script: the text it writes into the events
 * panel (the count line, the "more events" line, "unknown location") reaches the reader without
 * ever being in the page's HTML, so the visible-text guard can't see it. Comments are skipped;
 * they are never shown.
 * @param html - The page, or any text holding a bare script block.
 * @returns Each literal's contents, one per line.
 */
function scriptStrings(html: string): string {
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1] ?? "")
    .join("\n")
    // A comment could hold a quote that would pair with one in code, so comments go first.
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  return [...script.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`([^`]*)`/g)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? "")
    .join("\n");
}

/** Patterns that would make the page fetch, link, or load something. */
const NETWORK_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /<link\b/i,
  /@import/i,
  /<script\b[^>]*\bsrc\s*=/i,
  // A url() or a src/href that isn't a fragment in this document or inline data points outside.
  /url\((?!\s*["']?(?:#|data:))/i,
  /\b(?:src|href|srcset|action)\s*=(?!\s*["']?(?:#|data:))/i,
  /\b(?:fetch|importScripts)\s*\(|\bimport\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/,
];

/**
 * Finds anything in the page that could make a request.
 * @param html - The page.
 * @returns Each matching pattern's source; empty when there is none.
 */
function networkReferences(html: string): string[] {
  return NETWORK_PATTERNS.filter((pattern) => pattern.test(html)).map((pattern) => pattern.source);
}

/**
 * Finds characters outside ASCII.
 * @param text - Any text.
 * @returns Each distinct offending character's code point, e.g. `U+00B7`.
 */
function nonAscii(text: string): string[] {
  const found = new Set<string>();
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x7f) {
      found.add(`U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
    }
  }
  return [...found];
}

describe("the guards see what they look for", () => {
  const phrases = bannedPhrases();

  it("finds a banned phrase in visible text and in a spoken attribute, but not in script or style", () => {
    const page =
      "<p>Your savings</p><svg><title>Time\n lost</title></svg><script>var savings;</script><style>.verdict{}</style>";
    expect(findBanned(visibleText(page), phrases).sort()).toEqual(["savings", "time lost"]);
    // The sentence a click on a week puts on the page (D-112).
    expect(
      findBanned(spokenAttributes('<span data-about="a verdict"></span>'), phrases),
    ).toHaveLength(1);
    expect(findBanned(spokenAttributes('<td data-label="a verdict">1</td>'), phrases)).toEqual([
      "verdict",
    ]);
    expect(findBanned(visibleText('<p data-x="wasted">ok</p>'), phrases)).toEqual([]);
  });

  it("finds a banned phrase in any kind of script string, but not in a comment or code", () => {
    const page =
      "<script>/* verdict */ var savings = 1; a(\"your savings\"); b('it was wasted'); c(`time lost`);</script>";
    expect(findBanned(scriptStrings(page), phrases).sort()).toEqual([
      "savings",
      "time lost",
      "wasted",
    ]);
    // An escaped quote stays inside its string.
    expect(scriptStrings('<script>x("a \\" verdict")</script>')).toBe('a \\" verdict');
  });

  it("reads the strings the real page script writes into the events panel", () => {
    const strings = scriptStrings(renderHtmlReport(FULL));
    for (const panelText of [
      "Status line readings, ",
      " more not listed; nilometer explain lists every event.",
      "unknown location",
    ]) {
      expect(strings).toContain(panelText);
    }
  });

  it("sees every conditional line of the full report, so guard (a) reads their wording", () => {
    const text = visibleText(renderHtmlReport(FULL));
    // Hits 9 (no window) and 16 (no time) are in no window shown: 2.
    expect(text).toContain("Readings captured after their window's reset, not counted: 1");
    expect(text).toContain("2 limit hits aren't in any window shown");
    expect(text).toContain("Limit hits with an unknown reset time, in no lockout: 2");
    // A zero part is left out of a split on the page (the text report keeps it).
    expect(text).toContain("5-hour window: 2 | window unknown: 1");
    // The overview's three states.
    expect(text).toContain("Usually 9% by now");
    expect(text).toContain("Your usual week needs 3 earlier weeks");
    expect(text).toContain(OVERVIEW_LABELS.noOpenWeek);
    expect(text).toContain("55% 3 earlier weeks");
    expect(text).toContain(OVERVIEW_LABELS.missingKey);
    expect(text).toContain("See all 6");
  });

  it("reads a sentence built from inline elements as the reader sees it", () => {
    expect(
      visibleText('<p class="sub">5-hour window: <span class="num">2</span> | weekly</p>'),
    ).toBe(" 5-hour window: 2 | weekly ");
  });

  it("decodes references before matching, so an escaped phrase is still found", () => {
    expect(findBanned(visibleText("<p>cheaper&#32;by &amp; more</p>"), phrases)).toEqual([
      "cheaper by",
    ]);
    expect(decode("&middot;&ndash;&nbsp;&lt;&#x41;&unknown;")).toBe("|- <A ");
  });

  it("finds every kind of network reference", () => {
    for (const bad of [
      '<script src="x.js"></script>',
      "<link rel=stylesheet href=a.css>",
      "@import 'a.css';",
      "a { background: url(//cdn.example/x.png) }",
      "see https://example.com",
      '<img src="x.png">',
      '<a href="page.html">',
      "fetch('/x')",
      "new WebSocket(u)",
    ]) {
      // The sample rides along in the compared value, so a miss names it.
      expect({ bad, found: networkReferences(bad).length > 0 }).toEqual({ bad, found: true });
    }
    expect(
      networkReferences('<a href= "#nm-seam"></a><use href="#g"/> url( #grad) url("data:,x")'),
    ).toEqual([]);
  });

  it("finds a character outside ASCII", () => {
    expect(nonAscii("a \u00b7 b \u2013 c")).toEqual(["U+00B7", "U+2013"]);
    expect(nonAscii("plain ascii")).toEqual([]);
  });
});

describe.each(REPORTS)("the %s HTML report", (_name, data) => {
  const html = renderHtmlReport(data);
  const phrases = bannedPhrases();

  it("(a) has no banned phrase in its visible text, spoken attributes, or script strings (A9, D-012)", () => {
    expect(findBanned(visibleText(html), phrases)).toEqual([]);
    expect(findBanned(spokenAttributes(html), phrases)).toEqual([]);
    expect(findBanned(scriptStrings(html), phrases)).toEqual([]);
  });

  it("(b) has no network reference anywhere in the file", () => {
    expect(networkReferences(html)).toEqual([]);
  });

  it("(c) places every observed section above the seam and every projected one below it", () => {
    const seam = html.indexOf('id="nm-seam"');
    expect(seam).toBeGreaterThan(0);
    const observed = ["nm-observed", "nm-windows", "nm-lockouts", "nm-models", "nm-repos"];
    for (const id of [...observed, "nm-now-8", "nm-week-8", "nm-past-8", "nm-summary-8"]) {
      const index = html.indexOf(`id="${id}"`);
      expect({ id, aboveSeam: index > 0 && index < seam }).toEqual({ id, aboveSeam: true });
    }
    for (const id of [
      "nm-burn",
      "nm-months",
      ...data.burn.map((_, i) => `nm-open-${String(i)}`),
      ...(data.months.length > 0 ? ["nm-price"] : []),
    ]) {
      expect({ id, belowSeam: html.indexOf(`id="${id}"`) > seam }).toEqual({ id, belowSeam: true });
    }
    // The tab bar is navigation, not content: it names the projected tabs, in their own labeled
    // group after the observed one (D-084), and is the one place above the seam that may.
    const nav = /<nav class="nm-tabbar"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
    expect(nav.indexOf("nm-tabgroup-observed")).toBeGreaterThan(0);
    expect(nav.indexOf("nm-tabgroup-projected")).toBeGreaterThan(
      nav.indexOf("nm-tabgroup-observed"),
    );
    expect(visibleText(nav.slice(nav.indexOf("nm-tabgroup-projected")))).toContain(
      HTML_LABELS.projectedGroup,
    );
    // Nothing else above the seam calls itself a projection or an estimate (principle 2).
    expect(visibleText(html.slice(0, seam).replace(nav, ""))).not.toMatch(/project|estimat/i);
    expect(visibleText(html.slice(seam))).toContain(LABELS.projected);
  });

  it("(d) states a span in every chart section and every window's series", () => {
    const sections = html.split('<section class="panel nm-chart"').slice(1);
    // Gauge, weekly crossings (D-087), lockouts, models, repositories, burn rate, months
    // (D-084); with machines combined, usage by machine and its price too (D-102).
    expect(sections).toHaveLength(data.combining ? 9 : 7);
    const span = /<p class="span">Covers: [^<]*(\d{4}-\d{2}-\d{2} \d{2}:\d{2} to|no data yet)/;
    for (const part of sections) {
      expect(part).toMatch(span);
    }
    // Each of the overview's sections states its own span too (principle 5): the summary, three
    // views and two small ones, in each of three date ranges; the Interruptions tab has two in each,
    // and Where it went two, with a third where machines have requests.
    const cards = html
      .split(/<section class="panel nm-(?:summary|view|small|pins|flow|proj) nm-chart"/)
      .slice(1);
    // Below the seam, one for each open window and one for the prices.
    const projected = data.burn.length + (data.months.length > 0 ? 1 : 0);
    const machines = data.overview.some((r) => r.machines.length > 0) ? 3 : 0;
    expect(cards).toHaveLength(30 + machines + projected);
    for (const part of cards) {
      expect(part).toMatch(span);
    }
    for (const part of html.split('<details class="nm-series"').slice(1)) {
      expect(part).toMatch(span);
    }
  });

  it("(e) keeps its embedded data inside the data block", () => {
    // One closing tag for the data block and one for the page script, whatever the data holds.
    expect(html.match(/<\/script/gi)).toHaveLength(2);
    expect(html).not.toContain("<!--");
    const json = /<script type="application\/json" id="nm-data">([\s\S]*?)<\/script>/.exec(
      html,
    )?.[1];
    expect((JSON.parse(json ?? "null") as { files: string[] }).files).toEqual(data.files);
  });

  it("(f) is ASCII only (D-063)", () => {
    expect(nonAscii(html)).toEqual([]);
  });
});

describe("the hostile report", () => {
  it("carries the crafted path only as escaped data and the crafted model only as escaped text", () => {
    const html = renderHtmlReport(HOSTILE);
    expect(html).toContain("-evil/\\u003c/script\\u003e\\u003cscript\\u003ealert(1)");
    expect(html).toContain("&lt;/script&gt;&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
  });

  it("keeps the new labels free of banned phrases too", () => {
    expect(findBanned(Object.values(HTML_LABELS).join("\n"), bannedPhrases())).toEqual([]);
  });
});

describe("the page as nilometer view serves it (D-097)", () => {
  const serving = { refreshPath: "/tok3n/refresh" };
  const served = renderHtmlReport(FULL, serving);
  const saved = renderHtmlReport(FULL);

  it("(a) has no banned phrase in its visible text, spoken attributes, or script strings", () => {
    const phrases = bannedPhrases();
    expect(findBanned(visibleText(served), phrases)).toEqual([]);
    expect(findBanned(spokenAttributes(served), phrases)).toEqual([]);
    expect(findBanned(scriptStrings(served), phrases)).toEqual([]);
  });

  it("(b) makes one network request, the Refresh button's POST to its own server", () => {
    // The only network pattern it trips is the script-call one, and only through one fetch.
    expect(networkReferences(served)).toHaveLength(1);
    expect(served.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(served).not.toMatch(
      /importScripts|\bimport\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/,
    );
    expect(served).toContain('data-path="/tok3n/refresh"');
    expect(served).toContain('fetch(button.getAttribute("data-path"), { method: "POST" })');
  });

  it("says where it's served from, and the saved page keeps its own wording and no button", () => {
    for (const point of HTML_LABELS.privacyServed) {
      expect(visibleText(served)).toContain(point);
    }
    expect(visibleText(served)).not.toContain(HTML_LABELS.privacy[0]);
    expect(served).toContain(`>${HTML_LABELS.refresh}</button>`);
    expect(saved).not.toContain('id="nm-refresh"');
    expect(saved).not.toContain(HTML_LABELS.privacyServed[0]);
  });

  it("is ASCII only, and differs from the saved page only in the header, the privacy policy and the added script", () => {
    expect(nonAscii(served)).toEqual([]);
    /**
     * From the end of the header to the end of the page script: everything the reader sees and uses.
     * @param page - A rendered page.
     * @returns That part of it.
     */
    const body = (page: string) =>
      page
        .slice(page.indexOf("</header>"), page.indexOf("</script>", page.indexOf("<script>")))
        // The privacy policy says which of the two it is.
        .replace(/<footer[\s\S]*?<\/footer>/, "");
    expect(body(served)).toBe(body(saved));
  });
});
