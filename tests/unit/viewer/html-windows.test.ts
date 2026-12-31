/**
 * @file Unit tests for viewer/html-windows.ts (step M30, D-114): where each bead goes, what it says,
 * and which date ranges show it. Every expected place is worked out by hand beside the assertion.
 */
import { describe, expect, it } from "vitest";

import type {
  FiveHourWindow,
  GaugeWindow,
  HtmlReportData,
  OverviewWeek,
} from "../../../viewer/html-contract.js";
import { spread } from "../../../viewer/html-overview.js";
import {
  WINDOWS_LABELS,
  WINDOWS_SCRIPT,
  WINDOWS_STYLE,
  renderWindows,
} from "../../../viewer/html-windows.js";
import { overviewRanges, overviewWeek } from "./overview-fixture.js";

/** Five hours in milliseconds. */
const FIVE_HOURS = 5 * 3_600_000;

/** A closed week from Monday 2026-08-31, last read at 40%. */
const OLD = overviewWeek("2026-08-31T00:00:00.000Z", 40);

/** The open week from Monday 2026-09-14, last read on Wednesday at 11:00. */
const OPEN = overviewWeek("2026-09-14T00:00:00.000Z", 25, {
  open: true,
  lastAtUtc: "2026-09-16T11:00:00.000Z",
});

/** One 5-hour window: its place and its numbers. */
interface Five {
  /** Its place. */
  readonly place: FiveHourWindow;
  /** Its numbers. */
  readonly gauge: GaugeWindow;
}

/**
 * Builds a 5-hour window read once, an hour in.
 * @param startUtc - Its start.
 * @param used - The reading.
 * @param week - Its week; null for none.
 * @param event - The reading's raw line.
 * @param more - Numbers that differ.
 * @returns The window: closed, with no limit hit.
 */
function five(
  startUtc: string,
  used: number,
  week: OverviewWeek | null,
  event: number,
  more: Partial<GaugeWindow> = {},
): Five {
  const start = Date.parse(startUtc);
  const resetAtUtc = new Date(start + FIVE_HOURS).toISOString();
  const at = new Date(start + 3_600_000).toISOString();
  return {
    place: {
      startUtc,
      resetAtUtc,
      weekResetAtUtc: week?.resetAtUtc ?? null,
      reachedLimit: used >= 100,
    },
    gauge: {
      window: "five_hour",
      resetAtUtc,
      open: false,
      peak: used,
      peakAtUtc: at,
      last: used,
      lastAtUtc: at,
      readings: 1,
      limitHits: 0,
      peakEvents: [event],
      lastEvents: [event],
      hitEvents: [],
      ...more,
    },
  };
}

/** Two overlapping windows in the old week, one at the limit, and the open one. */
const FIVES = [
  five("2026-09-01T00:00:00.000Z", 64, OLD, 21),
  five("2026-09-01T00:10:00.000Z", 103, OLD, 22, { limitHits: 2, hitEvents: [31, 32] }),
  five("2026-09-16T10:00:00.000Z", 8, OPEN, 23, { open: true }),
];

/**
 * Renders the tab in UTC, on Wednesday 2026-09-16 at 12:00.
 * @param fives - The 5-hour windows.
 * @param weeks - The weeks of the two longer ranges.
 * @param recent - The weeks of the 4-week range.
 * @returns The HTML.
 */
function render(
  fives: readonly Five[] = FIVES,
  weeks: readonly OverviewWeek[] = [OLD, OPEN],
  recent: readonly OverviewWeek[] = [OPEN],
): string {
  const data: Partial<HtmlReportData> = {
    overview: overviewRanges({ weeks }, { "4": { weeks: recent } }),
    fiveHours: {
      windows: fives.map((f) => f.place),
      ranges: [
        { key: "4", windows: 1, reached: 0, events: [23] },
        { key: "8", windows: 3, reached: 1, events: [21, 22, 23, 31, 32] },
        { key: "all", windows: 3, reached: 1, events: [21, 22, 23, 31, 32] },
      ],
    },
    timeZone: "UTC",
    generatedAtUtc: "2026-09-16T12:00:00.000Z",
    coverage: [],
    gauge: fives.map((f) => f.gauge),
    series: [],
    afterReset: { count: 0, events: [] },
    interruptions: {
      hitsInNoColumn: 0,
      hitsInNoColumnEvents: [],
    } as unknown as HtmlReportData["interruptions"],
    crossings: [],
  };
  return renderWindows(data as HtmlReportData, { timeZone: "UTC", width: 960 });
}

/**
 * Cuts one bead out of the tab.
 * @param html - The tab.
 * @param reset - The window's reset.
 * @returns The bead's tag; "" when it isn't drawn.
 */
function beadOf(html: string, reset: string): string {
  return new RegExp(`<button[^>]*data-series="five_hour\\|${reset}"[^>]*>`).exec(html)?.[0] ?? "";
}

/**
 * Lists the rows, each with its ranges.
 * @param html - The tab.
 * @returns Name and ranges, top to bottom.
 */
function rowsOf(html: string): [string, string][] {
  return [
    ...html.matchAll(
      /<div class="nm-string" data-ranges="([^"]*)"><span class="nm-string-name">([^<]*)</g,
    ),
  ].map((m) => [m[2] ?? "", m[1] ?? ""]);
}

describe("the strings", () => {
  it("draws one string per week, newest first, with a place for a week nobody read, each in its ranges", () => {
    // The week from 09-07 has no reading. The 4-week range here holds only the open week.
    expect(rowsOf(render())).toEqual([
      ["This week", "4 8 all"],
      ["Sep 7", "8 all"],
      ["Aug 31", "8 all"],
    ]);
    expect(render()).toContain('<div class="nm-thread nm-no-thread">No readings</div>');
  });

  it("places each bead at the middle of its window, and moves one that overlaps just clear", () => {
    const html = render();
    // Tuesday 00:00 to 05:00: its middle is 26.5 of 168 hours, 15.774%.
    expect(beadOf(html, "2026-09-01T05:00:00.000Z")).toContain("--v:64%;left:15.77%");
    // Ten minutes later would be 15.873%; it goes 2.9 past the first, 18.674%.
    expect(beadOf(html, "2026-09-01T05:10:00.000Z")).toContain("left:18.67%");
    // Wednesday 10:00: 58 + 2.5 of 168 hours, 36.012%.
    expect(beadOf(html, "2026-09-16T15:00:00.000Z")).toContain("--v:8%;left:36.01%");
  });

  it("says what a window was, lists its events, and names it for a screen reader", () => {
    const html = render();
    const plain = beadOf(html, "2026-09-01T05:00:00.000Z");
    expect(plain).toContain('aria-label="Tue Sep 1, 00:00 to 05:00: 64%"');
    expect(plain).toContain(
      'data-about="5-hour window, Tue Sep 1, 00:00 to 05:00: 64% used at its highest reading, 01:00."',
    );
    expect(plain).toContain('data-events="21"');
    // Above 100% the bead is full, and the number stays as recorded (D-068).
    const full = beadOf(html, "2026-09-01T05:10:00.000Z");
    expect(full).toContain('class="nm-bead nm-col nm-full" style="--v:100%');
    expect(full).toContain(
      '103% used at its highest reading, 01:10. Reached the limit. 2 limit hits."',
    );
    expect(full).toContain('data-events="22 31 32"');
    expect(beadOf(html, "2026-09-16T15:00:00.000Z")).toContain(
      'class="nm-bead nm-col nm-open-now"',
    );
  });

  it("marks a window at the limit by its hit alone, and one with no usable reading as unknown", () => {
    const hitOnly = five("2026-09-01T00:00:00.000Z", 90, OLD, 21, { limitHits: 1 });
    const html = render([{ ...hitOnly, place: { ...hitOnly.place, reachedLimit: true } }]);
    expect(beadOf(html, "2026-09-01T05:00:00.000Z")).toContain("nm-full");
    const unread = five("2026-09-01T00:00:00.000Z", 0, OLD, 21, { peak: null, peakAtUtc: null });
    expect(beadOf(render([unread]), "2026-09-01T05:00:00.000Z")).toContain(
      ": unknown used at its highest reading.",
    );
  });

  it("ends a string at now in the open week, and at the last reading of a week replaced early", () => {
    // Now is 60 of 168 hours in: 35.71%. The old week ran its whole length.
    const html = render();
    expect(html).toContain('<i class="nm-cord" style="width:35.71%"></i>');
    expect(html).toContain('<i class="nm-cord" style="width:100%"></i>');
    // A week from Thursday 09-03 replaces the old one, last read six days in: 85.71%.
    const replacing = overviewWeek("2026-09-03T00:00:00.000Z", 5);
    expect(render(FIVES, [OLD, replacing, OPEN])).toContain(
      '<i class="nm-cord" style="width:85.71%"></i>',
    );
  });

  it("names the days once, and again where weeks start on another day", () => {
    /**
     * Counts the rows of day names.
     * @param html - The tab.
     * @returns How many.
     */
    const names = (html: string): number =>
      html.split('class="nm-string nm-string-days"').length - 1;
    expect(names(render())).toBe(1);
    // From Thursday, between two weeks from Monday: its own names, then Monday's again.
    const thursday = overviewWeek("2026-09-03T00:00:00.000Z", 5);
    expect(names(render(FIVES, [OLD, thursday, OPEN]))).toBe(3);
  });

  it("opens the week's own readings from the number at the string's end", () => {
    const html = render();
    expect(html).toContain('data-series="seven_day|2026-09-07T00:00:00.000Z"');
    expect(html).toContain(">40%</button>");
    const reached = { ...OLD, last: 100, reachedLimit: true };
    expect(render(FIVES, [reached, OPEN])).toContain('class="nm-string-week nm-col nm-full"');
  });

  it("keeps windows in no week on a row of their own, in everything recorded only", () => {
    const html = render([...FIVES, five("2026-08-20T00:00:00.000Z", 30, null, 24)]);
    expect(rowsOf(html).at(-1)).toEqual([WINDOWS_LABELS.outside, "all"]);
    // No place in a week, so no place across the string.
    expect(beadOf(html, "2026-08-20T05:00:00.000Z")).toContain('style="--v:30%"');
  });
});

describe("the figures and the range", () => {
  it("states the open windows once, and each range's count for that range", () => {
    const html = render();
    expect(html).toContain(
      '<p class="nm-figure-n">8%</p><p class="nm-under">As of Wed 11:00, resets Wed 15:00</p>',
    );
    expect(html).toContain(
      '<p class="nm-figure-n">25%</p><p class="nm-under">As of Wed 11:00, resets Mon 00:00</p>',
    );
    expect(html).toMatch(
      /data-ranges="4" hidden><p class="nm-figure-name">Reached the limit<\/p><p class="nm-figure-n">0 of 1</,
    );
    expect(html).toMatch(
      /data-ranges="8" hidden><p class="nm-figure-name">Reached the limit<\/p><p class="nm-figure-n">1 of 3</,
    );
    // Without the script the widest range shows, so nothing recorded is missing from the page.
    expect(html).toMatch(/data-ranges="all"><p class="nm-figure-name">/);
    expect(html).toContain('data-events="21 22 23 31 32"');
  });

  it("says so when no window is open, with when the last one reset", () => {
    const html = render(FIVES.slice(0, 2), [OLD], []);
    expect(html).toContain(
      'None open</p><p class="nm-under">The last one reset 2026-09-01 05:10</p>',
    );
    expect(html).toContain(
      'None open</p><p class="nm-under">The last one reset 2026-09-07 00:00</p>',
    );
  });

  it("draws nothing but a sentence with no readings", () => {
    const html = render([], [], []);
    expect(html).toContain("No status line readings yet.");
    expect(html).not.toContain("nm-strings");
    expect(html).not.toContain("nm-figure");
  });

  it("shares the Overview's range, animates only when motion is welcome, and labels a bead on focus", () => {
    expect(render()).toContain('data-pick="range" data-value="8" aria-pressed="true"');
    expect(WINDOWS_STYLE).toContain("[data-ranges][hidden] { display: none !important; }");
    expect(WINDOWS_STYLE.indexOf("animation:")).toBeGreaterThan(
      WINDOWS_STYLE.indexOf("(prefers-reduced-motion: no-preference)"),
    );
    expect(WINDOWS_SCRIPT).toContain('document.addEventListener("focusin", on);');
    expect(WINDOWS_SCRIPT).toContain('tip.textContent = target.getAttribute("aria-label");');
  });
});

describe("spread", () => {
  it("keeps true places where there is room, and pushes back from the end", () => {
    expect(spread([10, 20], 3, 0, 100)).toEqual([10, 20]);
    // The last two would pass 100, so they stand 3 apart from the end.
    expect(spread([50, 99, 99.5], 3, 0, 100)).toEqual([50, 97, 100]);
    expect(spread([], 3, 0, 100)).toEqual([]);
  });
});
