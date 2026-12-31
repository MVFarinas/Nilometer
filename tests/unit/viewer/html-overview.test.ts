/**
 * @file Unit tests for viewer/html-overview.ts, the page's Overview tab (step M27, D-111). The data
 * is hand-built (`overview-fixture.ts`), and every expected position is worked out beside it.
 */
import { describe, expect, it } from "vitest";

import type { HtmlReportData, OverviewRange } from "../../../viewer/html-contract.js";
import {
  OVERVIEW_LABELS,
  OVERVIEW_SCRIPT,
  OVERVIEW_STYLE,
  dayParts,
  renderOverview,
  spreadLabels,
  weekSlots,
} from "../../../viewer/html-overview.js";
import { escapeHtml } from "../../../viewer/html-parts.js";
import { overviewRanges, overviewWeek } from "./overview-fixture.js";

/** The current week starts Monday 2026-10-19 00:00 UTC and was last read two days in, at 25%. */
const CURRENT = overviewWeek("2026-10-19T00:00:00.000Z", 25, {
  open: true,
  lastAtUtc: "2026-10-21T00:00:00.000Z",
  lastEvents: [30],
});

/** Three earlier weeks, at 80%, 100% (at the limit) and 5%. */
const EARLIER = [
  overviewWeek("2026-09-28T00:00:00.000Z", 80, { lastEvents: [21] }),
  overviewWeek("2026-10-05T00:00:00.000Z", 100, {
    lastEvents: [22],
    limitEvents: [22, 23],
    reachedLimit: true,
    // Friday 2026-10-09 19:00; the reset is Monday 2026-10-12 00:00, 53 hours later.
    reachedAtUtc: "2026-10-09T19:00:00.000Z",
    reachedBeforeResetSeconds: 190_800,
    lockouts: 2,
    weeklyLockouts: 1,
    fiveHourLockouts: 1,
    lockoutEvents: [23, 24],
  }),
  overviewWeek("2026-10-12T00:00:00.000Z", 5, { lastEvents: [25] }),
];

/** The usual week: three points, the first with too few weeks to draw. */
const USUAL: Partial<OverviewRange> = {
  usual: [
    { elapsedSeconds: 0, weeks: 2, low: 1, middle: 1, high: 1 },
    { elapsedSeconds: 302_400, weeks: 3, low: 20, middle: 30, high: 40 },
    { elapsedSeconds: 604_800, weeks: 3, low: 60, middle: 70, high: 80 },
  ],
  usualNow: {
    elapsedSeconds: 172_800,
    weeks: 3,
    low: 10,
    middle: 15.55,
    high: 20,
    events: [21, 22, 25],
  },
};

/**
 * Renders the Overview for one range's contents, shown in the range the page opens on.
 * @param range - The range's contents.
 * @param zone - Display zone.
 * @param points - The current week's readings, as days in, percent and whether stale.
 * @returns That range's HTML.
 */
function render(
  range: Partial<OverviewRange>,
  zone = "UTC",
  points: readonly (readonly [number, number, boolean?])[] = [
    [0.5, 10],
    [1, 10],
    [1.5, 10],
    [1.75, 4, true],
    [2, 25],
  ],
): string {
  const data = {
    timeZone: zone,
    generatedAtUtc: "2026-10-21T12:00:00.000Z",
    home: "/home/example",
    coverage: [
      {
        source: "session_logs",
        span: { from: "2026-07-19T00:00:00.000Z", to: "2026-10-21T00:00:00.000Z" },
      },
      {
        source: "status_line",
        span: { from: "2026-09-13T00:00:00.000Z", to: "2026-10-21T00:00:00.000Z" },
      },
    ],
    overview: overviewRanges({}, { "8": range }),
    series: [
      {
        window: "seven_day",
        resetAtUtc: CURRENT.resetAtUtc,
        points: points.map(([days, used, stale], i) => ({
          atUtc: new Date(Date.parse(CURRENT.startUtc) + days * 86_400_000).toISOString(),
          used,
          event: 26 + i,
          stale: stale === true,
        })),
        hits: [],
      },
    ],
    // The Overview reads nothing else, so the rest is left out rather than invented.
  } as unknown as HtmlReportData;
  const html = renderOverview(data);
  return html.slice(html.indexOf('data-range="8"'), html.indexOf('data-range="all"'));
}

/**
 * Cuts one section out of a range.
 * @param html - The range.
 * @param id - The section's `id`, without its range.
 * @returns The section.
 */
function part(html: string, id: string): string {
  const start = html.indexOf(`id="${id}-8"`);
  return html.slice(start, html.indexOf("</section>", start));
}

describe("spreadLabels", () => {
  it("keeps labels 25 apart, clear of both edges, and leaves the rest where they belong", () => {
    // 0 moves to the edge at 12, the next to 37; 200 has room.
    expect(spreadLabels([0, 0, 200], 428)).toEqual([12, 37, 200]);
    // 455 is past the bottom, so it comes back to 428 and pushes the one above to 403.
    expect(spreadLabels([430, 435], 428)).toEqual([403, 428]);
    expect(spreadLabels([], 428)).toEqual([]);
  });
});

describe("weekSlots", () => {
  it("leaves a place for each week without readings, before and after the last window", () => {
    const weeks = [EARLIER[0], CURRENT].map((w) => w as typeof CURRENT);
    // From 10-05 to 10-19 is two weeks; the current week hasn't reset.
    expect(weekSlots(weeks, "2026-10-21T12:00:00Z").map((s) => [s.startUtc, s.week?.last])).toEqual(
      [
        ["2026-09-28T00:00:00.000Z", 80],
        ["2026-10-05T00:00:00.000Z", undefined],
        ["2026-10-12T00:00:00.000Z", undefined],
        ["2026-10-19T00:00:00.000Z", 25],
      ],
    );
    // Nine days after the reset: one whole week, and the one now running.
    expect(weekSlots([CURRENT], "2026-11-04T00:00:00Z").map((s) => s.startUtc)).toEqual([
      "2026-10-19T00:00:00.000Z",
      "2026-10-26T00:00:00.000Z",
      "2026-11-02T00:00:00.000Z",
    ]);
  });

  it("adds none where a window was replaced early or a reset moved by hours, or for no weeks", () => {
    const replaced = overviewWeek("2026-10-16T05:00:00.000Z", 3);
    expect(
      weekSlots([EARLIER[2] as typeof CURRENT, replaced], "2026-10-21T00:00:00Z"),
    ).toHaveLength(2);
    const moved = overviewWeek("2026-10-19T09:00:00.000Z", 3);
    expect(weekSlots([EARLIER[2] as typeof CURRENT, moved], "2026-10-21T00:00:00Z")).toHaveLength(
      2,
    );
    expect(weekSlots([], "2026-10-21T00:00:00Z")).toEqual([]);
  });
});

describe("dayParts", () => {
  it("cuts a week at local midnights, with parts of a day at each end", () => {
    expect(dayParts(Date.parse("2026-10-19T00:00:00Z"), "UTC")).toHaveLength(7);
    // From Monday 06:00: 18 hours of it, six whole days, and 6 hours of the next Monday.
    const parts = dayParts(Date.parse("2026-10-19T06:00:00Z"), "UTC");
    expect(parts.map((p) => Math.round((p.width / 100) * 168))).toEqual([
      18, 24, 24, 24, 24, 24, 24, 6,
    ]);
    expect(parts[1]?.fromUtc).toBe("2026-10-20T00:00:00.000Z");
  });

  it("follows the day the clocks change: 25 hours in autumn, 23 in spring", () => {
    /**
     * Lists the parts' lengths.
     * @param start - The window's start.
     * @returns Hours.
     */
    const hours = (start: string): number[] =>
      dayParts(Date.parse(start), "America/Chicago").map((p) => Math.round((p.width / 100) * 168));
    // Local midnight is 05:00 UTC before 2026-11-01 and 06:00 after it.
    expect(hours("2026-10-30T05:00:00Z")).toEqual([24, 24, 25, 24, 24, 24, 23]);
    // And 06:00 UTC before 2026-03-08, 05:00 after: the last hour is the next Friday's.
    expect(hours("2026-03-06T06:00:00Z")).toEqual([24, 24, 23, 24, 24, 24, 24, 1]);
  });
});

describe("the summary (D-117)", () => {
  it("states the range's four numbers once each, with the lines behind them (principle 4)", () => {
    const html = render({
      weeks: [...EARLIER, CURRENT],
      average: { used: 185 / 3, weeks: 3, events: [21, 22, 25] },
      logsSpan: { from: "2026-09-28T00:00:00.000Z", to: "2026-10-21T00:00:00.000Z" },
      lockouts: 2,
      lockoutSeconds: 36_000,
      lockoutEvents: [23, 24],
    });
    const summary = part(html, "nm-summary");
    const big = [...summary.matchAll(/<p class="nm-big">([^<]*)<\/p>/g)].map((m) => m[1]);
    // (80 + 100 + 5) / 3 = 61.67, written whole.
    expect(big).toEqual(["25%", "62%", "1 of 4", "10 h 0 m"]);
    const under = [...summary.matchAll(/<p class="nm-under">([^<]*)<\/p>/g)].map((m) => m[1]);
    // 2026-10-21 is a Wednesday, 2026-10-26 a Monday.
    expect(under).toEqual([
      "As of Wed 00:00, resets Mon 00:00",
      "3 earlier weeks",
      "this week included",
      "across 2 lockouts",
    ]);
    for (const events of ["30", "21 22 25", "14 22 23", "23 24"]) {
      expect(summary).toContain(`<li><button type="button" data-events="${events}" data-label=`);
    }
    // It is the only place with a large number, whichever view is chosen.
    expect(html.match(/class="nm-big/g)).toHaveLength(4);
  });

  it("says what is missing instead of a number, never 0", () => {
    const none = part(render({}), "nm-summary");
    expect(none).toContain(`nm-big-none">${OVERVIEW_LABELS.noReading}<`);
    expect(none.match(new RegExp(`nm-big-none">${OVERVIEW_LABELS.none}<`, "g"))).toHaveLength(3);
    expect(none).not.toContain("0 s");
    expect(none).toContain(OVERVIEW_LABELS.noWeeks);
    const closed = part(render({ weeks: EARLIER }), "nm-summary");
    expect(closed).toContain(`${OVERVIEW_LABELS.lastWindow} Oct 19.`);
    expect(closed).toContain('<p class="nm-under">3 weeks</p>');
    // One week isn't an average.
    const one = render({ weeks: [CURRENT], average: { used: 80, weeks: 1, events: [21] } });
    expect(part(one, "nm-summary")).toContain(OVERVIEW_LABELS.needsTwo);
  });

  it("states both spans when lockouts go back further than readings (principle 5)", () => {
    const weeksSpan = { from: "2026-09-13T08:00:00.000Z", to: "2026-10-21T09:30:00.000Z" };
    const logsSpan = { from: "2026-07-19T08:00:00.000Z", to: "2026-10-21T09:30:00.000Z" };
    const both = part(render({ weeksSpan, logsSpan }), "nm-summary");
    expect(both).toContain("<summary>Weeks Sep 13 to Oct 21, lockouts Jul 19 to Oct 21 | Sources<");
    expect(both).toContain("Covers: status line 2026-09-13 08:00 to 2026-10-21 09:30 (UTC)");
    expect(both).toContain("Covers: session logs 2026-07-19 08:00 to 2026-10-21 09:30 (UTC)");
    expect(part(render({ weeksSpan, logsSpan: weeksSpan }), "nm-summary")).toContain(
      "<summary>Sep 13 to Oct 21 | Sources<",
    );
  });
});

describe("the Now view", () => {
  it("draws this week as the water until there is an average, and lists its reading", () => {
    const now = part(render({ weeks: [...EARLIER, CURRENT] }), "nm-now");
    expect(now).toContain(
      `<button type="button" data-events="30" data-label="${escapeHtml(OVERVIEW_LABELS.lastSource)}">`,
    );
    expect(now).toContain(`<i class="k-fill"></i>${OVERVIEW_LABELS.thisWeek}`);
    // The water and the wet part of the column both stand at the reading.
    expect(now.match(/nm-level" style="height:25%"/g)).toHaveLength(2);
  });

  it("marks each earlier week at its own height, highest first, on alternating sides", () => {
    const now = part(render({ weeks: [...EARLIER, CURRENT] }), "nm-now");
    // 300 px tall: 100% is at 0, kept 12 from the edge; 80% is at 60; 5% at 285.
    // The water's tint is drawn before the marks, so it never covers their numbers.
    expect(now.indexOf('class="nm-wet')).toBeGreaterThan(-1);
    expect(now.indexOf('class="nm-wet')).toBeLessThan(now.indexOf('class="nm-rule'));
    expect(now).toContain('nm-notch-left" style="top:12px" data-events="22 23 24"');
    expect(now).toContain('nm-notch-right" style="top:60px" data-events="21"');
    expect(now).toContain('nm-notch-left" style="top:285px" data-events="25"');
    // The leads start at the true heights.
    expect(now).toContain('<path d="M56 0H40L0 12"/>');
    expect(now).toContain('<path d="M140 60H156L196 60"/>');
  });

  it("answers a click on a week in words, with every line its sentences rest on (D-112)", () => {
    const now = part(render({ weeks: [...EARLIER, CURRENT] }), "nm-now");
    // Read six days in, 2026-10-11 00:00.
    expect(now).toContain(
      'data-events="22 23 24" data-about="Week of Oct 5: 100% used at the last reading, Oct 11 00:00. Weekly limit reached Fri 19:00, 2 d 5 h before the reset. 1 weekly lockout, 1 five-hour lockout."',
    );
    expect(now).toContain(
      'data-events="21" data-about="Week of Sep 28: 80% used at the last reading, Oct 4 00:00."',
    );
  });

  it("draws one water, the average week, which changes with the range and holds its own number (D-113, D-115)", () => {
    /**
     * Renders the view with an average.
     * @param used - The average.
     * @param weeks - The range's weeks.
     * @returns The view.
     */
    const view = (used: number, weeks = [...EARLIER, CURRENT]): string =>
      part(render({ weeks, average: { used, weeks: 3, events: [21, 22, 25] } }), "nm-now");
    // (80 + 100 + 5) / 3 = 61.666..., drawn at two decimals and written whole.
    const now = view(185 / 3);
    expect(now.match(/class="nm-water /g)).toHaveLength(1);
    expect(now).toContain('<div class="nm-water nm-level" style="height:61.67%">');
    expect(now).toContain(
      '<div class="nm-average nm-late" style="top:38.33%"><span>Average week</span><strong>62%</strong></div>',
    );
    // Phones have no room for its name in the water, so a key under the picture has it for them.
    expect(now).toContain('<div class="nm-water-key"><div class="legend">');
    // This week's number is in the summary, and not in the picture.
    expect(now).not.toContain(">25%<");
    // 300 px at 25% is 75, just enough for the figure; at 20% it is 60, so it stands on the water.
    expect(view(25)).toContain('<div class="nm-average nm-late" style="top:75%">');
    expect(view(20)).toContain('<div class="nm-average nm-late nm-low" style="bottom:20%">');
    expect(now).toContain('data-events="21 22 25" data-label="Average of 3 earlier weeks"');
    expect(view(40)).toContain('<div class="nm-water nm-level" style="height:40%">');
    // With no open week the average still stands.
    expect(view(40, EARLIER)).toContain('<div class="nm-water nm-level" style="height:40%">');
    expect(view(40, EARLIER)).toContain("<strong>40%</strong></div>");
  });

  it("draws no average from a single week, whose own line already shows it", () => {
    const now = part(
      render({ weeks: [CURRENT], average: { used: 80, weeks: 1, events: [21] } }),
      "nm-now",
    );
    // The water is this week then.
    expect(now).toContain('<div class="nm-water nm-level" style="height:25%">');
    expect(now).not.toContain("nm-average");
  });

  it("makes room above the limit for a reading over 100%, drawn as recorded (D-068)", () => {
    const over = { ...CURRENT, last: 103 };
    const now = part(render({ weeks: [over] }), "nm-now");
    // The scale reaches 110: 103 is 93.64% of it, and the limit line is 9.09% down.
    expect(now).toContain("height:93.64%");
    expect(now).toContain('class="nm-limit" style="top:9.09%"');
  });

  it("marks the latest 24 weeks, and its explanation says so", () => {
    const many = Array.from({ length: 30 }, () => EARLIER[2] as typeof CURRENT);
    const now = part(render({ weeks: [...many, CURRENT] }), "nm-now");
    expect(now.match(/class="nm-notch /g)).toHaveLength(24);
    expect(now).toContain("At most the latest 24 weeks are marked");
  });

  it("draws no water when no weekly window is open and there is no average", () => {
    const now = part(render({ weeks: EARLIER }), "nm-now");
    expect(now).not.toContain("nm-water");
    expect(now.match(/class="nm-notch /g)).toHaveLength(3);
  });
});

describe("the This week view", () => {
  it("joins the week's readings, without stale ones or the inside of a flat run", () => {
    const week = part(render({ weeks: [...EARLIER, CURRENT], ...USUAL }), "nm-week");
    // Half a day of seven is 71.4 of 1000 across; 10% is 90 of 100 down. Reading 27 is inside the
    // run at 10%, and 29 is stale (D-089).
    expect(week).toContain('class="nm-now-line" d="M71.4 90.00 L214.3 90.00 L285.7 75.00"');
    expect(week).toContain(`data-events="26 28 30" data-label="${OVERVIEW_LABELS.lineSource}"`);
    expect(week).toContain("left:28.57%;top:75%");
  });

  it("draws the band only where three earlier weeks have a reading, and states the one at now", () => {
    const week = part(render({ weeks: [...EARLIER, CURRENT], ...USUAL }), "nm-week");
    expect(week).toContain(
      'class="nm-band" d="M500.0 60.00 L1000.0 20.00 L1000.0 40.00 L500.0 80.00 Z"',
    );
    expect(week).toContain('class="nm-middle" d="M500.0 70.00 L1000.0 30.00"');
    // 15.55 rounds only here, at display.
    expect(week).toContain("Usually 16% by now");
    expect(week).toContain(`data-events="21 22 25" data-label="${OVERVIEW_LABELS.usualSource}"`);
  });

  it("draws only the week's own line until there are three, and says how many there are", () => {
    const week = part(
      render({
        weeks: [EARLIER[0] as typeof CURRENT, CURRENT],
        usual: [{ elapsedSeconds: 0, weeks: 1, low: 1, middle: 1, high: 1 }],
        usualNow: { elapsedSeconds: 0, weeks: 1, low: 1, middle: 1, high: 1, events: [21] },
      }),
      "nm-week",
    );
    expect(week).not.toContain("nm-band");
    expect(week).toContain("this range has 1.");
    expect(part(render({ weeks: [CURRENT] }), "nm-week")).toContain("this range has 0.");
  });

  it("keeps the week's name inside the picture at both ends", () => {
    const late = part(
      render({ weeks: [CURRENT], ...USUAL }, "UTC", [
        [1, 10],
        [6.5, 60],
      ]),
      "nm-week",
    );
    expect(late).toContain('class="nm-tip-left"');
    const early = part(render({ weeks: [CURRENT], ...USUAL }, "UTC", [[0.1, 1]]), "nm-week");
    expect(early).toContain('class="nm-tip-right"');
  });

  it("names the days in the display zone", () => {
    // Monday 00:00 UTC is Sunday 19:00 in Chicago; the first part, 5 hours, is too narrow to name.
    const week = part(render({ weeks: [CURRENT], ...USUAL }, "America/Chicago"), "nm-week");
    expect(week).toContain(
      '<span style="width:2.98%"></span><span style="width:14.29%">Mon</span>',
    );
  });

  it("keeps the earlier weeks' band when no window is open", () => {
    const week = part(render({ weeks: EARLIER, usual: USUAL.usual ?? [] }), "nm-week");
    expect(week).toContain(OVERVIEW_LABELS.noOpenWeek);
    expect(week).toContain("nm-band");
    expect(week).not.toContain("nm-now-line");
  });
});

describe("the Past weeks view", () => {
  it("lists the readings behind each week's limit", () => {
    const past = part(render({ weeks: [...EARLIER, CURRENT] }), "nm-past");
    // Every window's peak reading, 14 in the fixture, and the limit window's 22 and 23.
    expect(past).toContain(
      `data-events="14 22 23" data-label="${escapeHtml(OVERVIEW_LABELS.reachedSource)}"`,
    );
  });

  it("says how far back each kind of number goes, behind its i (D-113)", () => {
    expect(part(render({ weeks: [CURRENT] }), "nm-past")).toContain(
      "Weekly usage is known from 2026-09-13, when Nilometer first recorded Claude Code&#39;s status line. Tokens and lockouts go back to 2026-07-19,",
    );
  });

  it("fills one basin per window, with a dot per lockout, and stands a low number on the water", () => {
    const past = part(render({ weeks: [...EARLIER, CURRENT] }), "nm-past");
    expect(past.match(/class="nm-basin(?: nm-current)?" data-events/g)).toHaveLength(4);
    // One blue scale, darker the fuller (D-116), and no key to it: each basin says its percentage.
    expect(past).toContain('nm-rise" style="--level:100%;height:100%');
    expect(past).toContain('nm-rise" style="--level:25%;height:25%');
    expect(past).not.toContain('class="k-hit"');
    expect(past).not.toContain('class="k-fill"');
    // White text on the dark half, dark text on the pale half.
    expect(past).toContain("<strong>80%</strong>");
    expect(past).toContain('<strong class="nm-on-light">25%</strong>');
    expect(past).toContain('<strong class="nm-low" style="bottom:calc(5% + 8px)">5%</strong>');
    // Weekly and 5-hour lockouts are marked apart (D-115).
    expect(past).toContain(
      'title="1 weekly lockout, 1 five-hour lockout"><i class="k-weekly"></i><i class="k-hours"></i>',
    );
    expect(past).toContain(OVERVIEW_LABELS.weeklyDot);
    expect(past).toContain(OVERVIEW_LABELS.fiveHourDot);
    expect(past).not.toContain(OVERVIEW_LABELS.otherDot);
    expect(past).toContain(`<span class="nm-base">${OVERVIEW_LABELS.thisWeek}</span>`);
    expect(past).toContain('data-about="This week: 25% used at the last reading, Oct 21 00:00."');
    // The table lists them newest first.
    expect(past.indexOf("2026-10-19 00:00, so far")).toBeLessThan(
      past.indexOf("<td>2026-10-12 00:00</td>"),
    );
  });

  it("draws a week without readings as missing, not as empty, and writes a long row of lockouts", () => {
    // One weekly, three 5-hour, and two whose hits name no limit.
    const busy = {
      ...CURRENT,
      lockouts: 6,
      weeklyLockouts: 1,
      fiveHourLockouts: 3,
      lockoutEvents: [23],
    };
    const past = part(render({ weeks: [EARLIER[1] as typeof CURRENT, busy] }), "nm-past");
    expect(past).toContain(`nm-missing" title="Oct 12: ${OVERVIEW_LABELS.missingKey}"`);
    expect(past).toContain(
      'title="1 weekly lockout, 3 five-hour lockouts, 2 other lockouts"><i class="k-weekly"></i>1<i class="k-hours"></i>3<i class="k-other-limit"></i>2<',
    );
    expect(past).toContain(OVERVIEW_LABELS.otherDot);
  });

  it("says when the weekly limit was reached and how long before the reset, latest first (D-115)", () => {
    const [, red] = EARLIER as [typeof CURRENT, typeof CURRENT, typeof CURRENT];
    const undated = { ...red, reachedAtUtc: null, reachedBeforeResetSeconds: null };
    const first = overviewWeek("2026-09-21T00:00:00.000Z", 100, { ...undated });
    const past = part(
      render({
        weeks: [
          { ...first, startUtc: "2026-09-21T00:00:00.000Z" },
          red,
          { ...red, startUtc: "2026-10-12T00:00:00.000Z" },
          { ...CURRENT, ...undated, startUtc: CURRENT.startUtc, open: true },
        ],
      }),
      "nm-past",
    );
    const said = [...past.matchAll(/<p class="nm-under">([^<]*)<\/p>/g)].map((m) => m[1]);
    // Four weeks reached it; the latest three are named, and one of those has no time.
    expect(said).toEqual([
      "This week: Reached the weekly limit",
      "Week of Oct 12: Weekly limit reached Fri 19:00, 2 d 5 h before the reset",
      "Week of Oct 5: Weekly limit reached Fri 19:00, 2 d 5 h before the reset",
    ]);
    expect(past).toContain("2026-10-09 19:00, 2 d 5 h before the reset");
    expect(past).toContain(`<td>${OVERVIEW_LABELS.yes}</td>`);
  });

  it("sizes the row by how many it holds", () => {
    /**
     * Renders a number of adjacent weeks.
     * @param count - How many.
     * @returns The view.
     */
    const row = (count: number): string =>
      part(
        render({
          weeks: Array.from({ length: count }, (_, i) =>
            overviewWeek(
              new Date(
                Date.parse("2026-10-12T00:00:00Z") - (count - i) * 604_800_000,
              ).toISOString(),
              50,
            ),
          ),
        }),
        "nm-past",
      );
    // Two missing weeks run up to 2026-10-21, so 2, 6 and 12 make 4, 8 and 14.
    expect(row(2)).toContain("nm-basins nm-few");
    expect(row(6)).toContain('nm-basins"');
    expect(row(12)).toContain("nm-basins nm-many");
  });
});

describe("the small sections", () => {
  it("states the three largest token counts, each with its events and its tab", () => {
    const models = Array.from({ length: 7 }, (_, i) => ({
      model: `model-${String(i)}`,
      requests: 1,
      outputTokens: 1000 - i * 100,
      events: [i],
    }));
    const html = render({
      models,
      repos: [
        {
          repository: "/home/example/app",
          kind: "repo",
          requests: 1,
          outputTokens: 0,
          events: [9],
        },
      ],
    });
    const list = part(html, "nm-ov-models");
    expect(list.match(/class="nm-token"/g)).toHaveLength(3);
    expect(list).toContain('data-events="1" data-label="model-1"');
    expect(list).toContain('style="width:90%"');
    // The rest are counted on the button to the tab; a list that is all here just opens it.
    expect(list).toContain(">See all 7</button>");
    expect(part(html, "nm-ov-repos")).toContain(">Open tab</button>");
    expect(list).toContain('data-goto="usage"');
    // Nothing to scale against, so no bar; the home directory is shortened as elsewhere.
    expect(part(html, "nm-ov-repos")).toContain("~/app");
    expect(part(html, "nm-ov-repos")).toContain('style="width:0%"');
  });

  it("states each span as days, with the exact one in its Sources (principle 5)", () => {
    /**
     * Renders the models section over a span.
     * @param from - Its start.
     * @param to - Its end.
     * @returns The section.
     */
    const over = (from: string, to: string): string =>
      part(render({ logsSpan: { from, to } }), "nm-ov-models");
    const days = over("2026-10-01T08:00:00.000Z", "2026-10-21T09:30:00.000Z");
    expect(days).toContain("<summary>Oct 1 to Oct 21 | Sources</summary>");
    expect(days).toContain("Covers: session logs 2026-10-01 08:00 to 2026-10-21 09:30 (UTC)");
    expect(over("2026-10-01T08:00:00.000Z", "2026-10-01T09:30:00.000Z")).toContain(
      "<summary>Oct 1 | ",
    );
    expect(over("2025-12-30T08:00:00.000Z", "2026-01-02T09:30:00.000Z")).toContain(
      "<summary>Dec 30, 2025 to Jan 2, 2026 | ",
    );
    expect(part(render({}), "nm-ov-models")).toContain("<summary>No data yet | ");
  });

  it("says so when a range has no requests", () => {
    expect(part(render({}), "nm-ov-models")).toContain(OVERVIEW_LABELS.noRequests);
  });
});

describe("the ranges and the buttons", () => {
  const html = renderOverview({
    timeZone: "UTC",
    generatedAtUtc: "2026-10-21T12:00:00.000Z",
    home: "",
    coverage: [],
    overview: overviewRanges(),
    series: [],
  } as unknown as HtmlReportData);

  it("opens on Now and 8 weeks, with the other ranges hidden until picked", () => {
    expect(html).toContain('data-value="now" aria-pressed="true"');
    expect(html).toContain('data-value="8" aria-pressed="true"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html).toContain('data-range="4" hidden>');
    expect(html).toContain('data-range="8">');
    expect(html).toContain('data-range="all" hidden>');
  });

  it("hides views and buttons only when the script runs, so the page reads without it", () => {
    expect(OVERVIEW_STYLE).toContain(".nm-picks { display: none; }");
    for (const [, selector] of OVERVIEW_STYLE.matchAll(/(\S+) \.nm-view:not/g)) {
      expect(selector).toMatch(/^\.nm-ov-on/);
    }
    expect(OVERVIEW_SCRIPT).toContain('tab.classList.add("nm-ov-on")');
  });

  it("runs every animation once, and none for reduced motion or on paper", () => {
    expect(OVERVIEW_STYLE).not.toContain("infinite");
    const guarded = OVERVIEW_STYLE.indexOf(
      "@media (prefers-reduced-motion: no-preference) {\n  @media screen {",
    );
    expect(guarded).toBeGreaterThan(0);
    // Every rule that starts one is inside that block, which ends where the keyframes begin.
    const block = OVERVIEW_STYLE.slice(guarded, OVERVIEW_STYLE.indexOf("@keyframes"));
    expect(OVERVIEW_STYLE.match(/animation: /g)).toHaveLength(
      (block.match(/animation: /g) ?? []).length,
    );
  });
});
