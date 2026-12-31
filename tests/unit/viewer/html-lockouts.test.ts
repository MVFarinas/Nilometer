/**
 * @file Unit tests for viewer/html-lockouts.ts, the Interruptions tab's timeline (step M35, D-119).
 * The data is hand-built, and every expected place is worked out beside the assertion.
 */
import { describe, expect, it } from "vitest";

import type { HtmlReportData, LockoutBar, OverviewRange } from "../../../viewer/html-contract.js";
import {
  LOCKOUT_LABELS,
  LOCKOUT_STYLE,
  pinRows,
  renderLockoutTimeline,
} from "../../../viewer/html-lockouts.js";
import { OVERVIEW_LABELS } from "../../../viewer/html-overview.js";
import { HTML_LABELS, escapeHtml } from "../../../viewer/html-parts.js";
import { overviewRanges, overviewWeek } from "./overview-fixture.js";

/** The logs: four weeks from Monday 2026-09-07, so 28 days are the timeline's 100%. */
const LOGS = { from: "2026-09-07T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" };

/** The third week, read at 40%, 40%, 40% and 100%. */
const WEEK = overviewWeek("2026-09-21T00:00:00.000Z", 100);

/** A 5-hour lockout on Monday 2026-09-14, 7 of 28 days in: 25%. */
const HOURS: LockoutBar = {
  lockedFromUtc: "2026-09-14T00:00:00.000Z",
  lockedUntilUtc: "2026-09-14T04:00:00.000Z",
  seconds: 14_400,
  hits: 2,
  refusedRequests: 2,
  sessions: 1,
  resetToNextRequestSeconds: 300,
  resetAfterCoverage: false,
  events: [4, 5],
  limit: "five_hour",
  nextRequestEvents: [6],
  autoContinuations: 0,
  firstAutoContinuationSeconds: null,
  autoContinuationEvents: [],
};

/** A weekly one from Friday 2026-09-25 (18 days in) to the reset on Monday, 3 days later. */
const WEEKLY: LockoutBar = {
  ...HOURS,
  lockedFromUtc: "2026-09-25T00:00:00.000Z",
  lockedUntilUtc: "2026-09-28T00:00:00.000Z",
  seconds: 259_200,
  events: [7],
  limit: "seven_day",
  nextRequestEvents: [],
  resetToNextRequestSeconds: null,
  autoContinuations: 1,
  firstAutoContinuationSeconds: 46,
  autoContinuationEvents: [8],
  period: {
    kind: "plan",
    fromMonth: "2026-08",
    toMonth: null,
    untilMonth: null,
    planName: "Max 5x",
  },
};

/** What the data says of those two. */
const BOTH: Partial<OverviewRange> = {
  weeks: [WEEK],
  weeksSpan: LOGS,
  logsSpan: LOGS,
  lockouts: 2,
  lockoutSeconds: 273_600,
  lockoutEvents: [4, 5, 7],
  lockoutLimits: [
    { limit: "five_hour", lockouts: 1, seconds: 14_400, events: [4, 5] },
    { limit: "seven_day", lockouts: 1, seconds: 259_200, events: [7] },
  ],
  lockoutBars: [0, 1],
  longestLockout: 1,
};

/**
 * Renders the tab's upper part and cuts out one section of the widest range.
 * @param id - `nm-locked` for the numbers, `nm-timeline` for the timeline.
 * @param range - What the range holds.
 * @param lockouts - The page's lockouts.
 * @returns The section.
 */
function part(
  id: string,
  range: Partial<OverviewRange> = BOTH,
  lockouts: readonly LockoutBar[] = [HOURS, WEEKLY],
): string {
  const html = renderLockoutTimeline({
    timeZone: "UTC",
    generatedAtUtc: LOGS.to,
    overview: overviewRanges({}, { all: range }),
    lockouts,
    series: [
      {
        window: "seven_day",
        resetAtUtc: WEEK.resetAtUtc,
        points: [1, 2, 3, 3.5].map((days, i) => ({
          atUtc: new Date(Date.parse(WEEK.startUtc) + days * 86_400_000).toISOString(),
          used: i === 3 ? 100 : 40,
          event: 20 + i,
          stale: false,
        })),
        hits: [],
      },
    ],
    // The timeline reads nothing else, so the rest is left out rather than invented.
  } as unknown as HtmlReportData);
  const start = html.indexOf(`id="${id}-all"`);
  return html.slice(start, html.indexOf("</section>", start));
}

describe("pinRows", () => {
  it("keeps far pins on one row and stacks a crowd from its last pin back", () => {
    // 12 apart is enough for a label.
    expect(pinRows([0, 12, 40], [1, 1, 1], 12).map((r) => r.row)).toEqual([0, 0, 0]);
    // 50 starts under 45's label and 45 under 40's; 40's reaches 52, over both.
    expect(pinRows([40, 45, 50], [1, 1, 1], 12).map((r) => r.row)).toEqual([2, 1, 0]);
    expect(pinRows([], [], 12)).toEqual([]);
  });

  it("never draws a pin's line through another's label", () => {
    const at = [3, 5, 14, 15, 26, 30, 31, 41, 60, 61];
    const rows = pinRows(
      at,
      at.map(() => 1),
      12,
    );
    const crossed = at.flatMap((x, i) =>
      at.filter((y, j) => j > i && y < x + 12 && (rows[j]?.row ?? 0) >= (rows[i]?.row ?? 0)),
    );
    expect(crossed).toEqual([]);
  });

  it("takes the label from the shortest of a crowd that needs more than eight rows", () => {
    // Ten pins one apart all share one label's width: two too many. The shortest are 1 and 2 long.
    const seconds = [9, 8, 1, 7, 6, 2, 5, 9, 9, 9];
    const rows = pinRows(
      seconds.map((_, i) => i),
      seconds,
      12,
    );
    expect(rows.flatMap((r, i) => (r.labeled ? [] : [i]))).toEqual([2, 5]);
    expect(Math.max(...rows.map((r) => r.row))).toBe(7);
  });
});

describe("the numbers", () => {
  it("states the time, each limit's share and the longest, with the lines behind each", () => {
    const summary = part("nm-locked");
    const big = [...summary.matchAll(/<p class="nm-big">([^<]*)<\/p>/g)].map((m) => m[1]);
    // 273,600 s is 3 d 4 h.
    expect(big).toEqual(["3 d 4 h", "1", "1", "3 d 0 h"]);
    const under = [...summary.matchAll(/<p class="nm-under">([^<]*)<\/p>/g)].map((m) => m[1]);
    expect(under).toEqual(["across 2 lockouts", "3 d 0 h", "4 h 0 m", "from Fri Sep 25, 00:00"]);
    for (const [name, events] of [
      [HTML_LABELS.lockoutElapsed, "4 5 7"],
      [LOCKOUT_LABELS.weekly, "7"],
      [LOCKOUT_LABELS.fiveHour, "4 5"],
      [LOCKOUT_LABELS.longest, "7"],
    ] as const) {
      expect(summary).toContain(`data-events="${events}" data-label="${name}"`);
    }
    expect(summary).toContain("Covers: session logs 2026-09-07 00:00 to 2026-10-05 00:00 (UTC)");
  });

  it("counts lockouts whose limit isn't named, and tells no lockouts from no logs", () => {
    const unnamed = part("nm-locked", {
      ...BOTH,
      lockoutLimits: [{ limit: "unknown", lockouts: 2, seconds: 273_600, events: [4, 5, 7] }],
    });
    expect(unnamed).toContain("across 2 lockouts, 2 with no limit named");
    const none = part("nm-locked", { logsSpan: LOGS });
    expect(none).toContain('<p class="nm-big">0 s</p>');
    expect(none).toContain(HTML_LABELS.noLockouts);
    const nothing = part("nm-locked", {});
    expect(nothing).not.toContain('<p class="nm-big">');
    expect(nothing.match(/nm-big-none/g)).toHaveLength(4);
    expect(nothing).toContain(LOCKOUT_LABELS.noLogs);
  });
});

describe("the timeline", () => {
  it("puts each pin at its first limit hit, and each length at its true size", () => {
    const line = part("nm-timeline");
    // 7 / 28 = 25% and 18 / 28 = 64.29%. 4 h of 28 days is 0.6%, 3 days is 10.71%.
    expect(line).toContain('<i class="nm-length k-hours" style="left:25%;width:0.6%"></i>');
    expect(line).toContain('<i class="nm-length k-weekly" style="left:64.29%;width:10.71%"></i>');
    expect(line).toContain("<b>3 d 0 h</b><span>Fri Sep 25</span>");
    // One row of 40 px over the 110 px strip.
    expect(line).toContain('class="nm-time" style="height:150px"');
    expect(line.match(/class="nm-pin"/g)).toHaveLength(2);
    // A date each week: 0, 25, 50, 75 and 100%. The last would run into "Now".
    expect(line).toContain(
      '<span style="left:75%">Sep 28</span><span style="left:100%">Now</span>',
    );
  });

  it("answers a click in words, with every line they rest on", () => {
    const line = part("nm-timeline");
    expect(line).toContain(
      'data-events="4 5 6" data-tip aria-label="Mon Sep 14: 4 h 0 m" data-about="Locked out 4 h 0 m: Mon Sep 14 00:00 to Mon Sep 14 04:00. 5-hour limit. 2 refused requests in 1 session. 5 m 0 s reset to next Claude Code request."',
    );
    expect(line).toContain('data-events="7 8"');
    expect(line).toContain(
      "Weekly limit. 2 refused requests in 1 session. No Claude Code request followed the reset. Resumed by Claude Code (logged auto-continuation): 1 session, 46 s after the reset. Plan: Max 5x, 2026-08 onward.",
    );
  });

  it("draws the weekly level only where it was read", () => {
    const line = part("nm-timeline");
    // The week starts 14 days in. Read at 15, 17 and 17.5 days: 535.7, 607.1 and 625.0 of 1000.
    // The reading at 16 days is inside a run of equal ones.
    expect(line).toContain('d="M535.7 100 L535.7 60.0 L607.1 60.0 L625.0 0.0 L625.0 100 Z"');
    expect(line).toContain(LOCKOUT_LABELS.level);
    const unread = part("nm-timeline", { ...BOTH, weeks: [] });
    expect(unread).not.toContain("<svg");
    expect(unread).not.toContain(LOCKOUT_LABELS.level);
  });

  it("drops the dates from the labels past ten lockouts, and stands a crowded-out pin on the strip", () => {
    // Eleven an hour apart: all in one crowd, so eight keep a label.
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...HOURS,
      seconds: 60 * (i + 1),
      lockedFromUtc: new Date(Date.parse(HOURS.lockedFromUtc) + i * 3_600_000).toISOString(),
    }));
    const line = part("nm-timeline", { ...BOTH, lockoutBars: many.map((_, i) => i) }, many);
    expect(line.match(/class="nm-pin"/g)).toHaveLength(11);
    expect(line.match(/<b>/g)).toHaveLength(8);
    expect(line).not.toContain("<span>Mon Sep 14</span>");
    // Eight rows of 25 px; the pins without a label are 14 above the strip, at 186.
    expect(line.match(/class="nm-pin" style="left:[^"]*top:186px"/g)).toHaveLength(3);
  });

  it("spaces the dates by how long the range is, and keys a limit the logs don't name", () => {
    /**
     * Counts the dates under a timeline.
     * @param weeks - Its length.
     * @returns How many, with "Now".
     */
    const dates = (weeks: number): number => {
      const from = new Date(Date.parse(LOGS.to) - weeks * 7 * 86_400_000).toISOString();
      const line = part("nm-timeline", { ...BOTH, logsSpan: { from, to: LOGS.to } });
      return (/nm-dates.*/.exec(line)?.[0].match(/<span/g) ?? []).length;
    };
    // Every second week of 12: 0, 2 ... 10 (83%), and Now. Every fourth of 24: 0, 4 ... 20, and Now.
    expect([dates(12), dates(24)]).toEqual([7, 7]);
    const line = part("nm-timeline", BOTH, [{ ...HOURS, limit: "unknown" }, WEEKLY]);
    expect(line).toContain(`<i class="k-other-limit"></i>${OVERVIEW_LABELS.otherDot}`);
    expect(line).toContain(escapeHtml(LOCKOUT_LABELS.noLimit));
  });

  it("still draws a log dated after the page was made", () => {
    const from = "2026-10-06T00:00:00.000Z";
    const late = { ...HOURS, lockedFromUtc: from, lockedUntilUtc: "2026-10-06T04:00:00.000Z" };
    const line = part(
      "nm-timeline",
      { ...BOTH, weeks: [], logsSpan: { from, to: from }, lockoutBars: [0] },
      [late],
    );
    // An hour long, from the lockout's own start; the lockout runs past its end.
    expect(line).toContain('<i class="nm-length k-hours" style="left:0%;width:100%"></i>');
    expect(line).not.toContain("NaN");
  });

  it("says so when there is nothing to draw", () => {
    expect(part("nm-timeline", { logsSpan: LOGS })).toContain(HTML_LABELS.noLockouts);
    expect(part("nm-timeline", {})).toContain(LOCKOUT_LABELS.noLogs);
  });
});

describe("the ranges", () => {
  it("shows the widest range alone until the script applies the chosen one", () => {
    const html = renderLockoutTimeline({
      timeZone: "UTC",
      generatedAtUtc: LOGS.to,
      overview: overviewRanges(),
      lockouts: [],
      series: [],
    } as unknown as HtmlReportData);
    expect(html.match(/data-ranges="(?:4|8)" hidden>/g)).toHaveLength(4);
    expect(html.match(/data-ranges="all">/g)).toHaveLength(2);
    expect(LOCKOUT_STYLE).toContain(".nm-timeline { overflow-x: auto; }");
  });
});
