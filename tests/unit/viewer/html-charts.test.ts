/**
 * @file Unit tests for viewer/html-charts.ts (step G1.2, D-070).
 *
 * Inputs are contract values built by hand, so no database is needed. Every expected coordinate is
 * worked out by hand from the layout constants in the module's source, with the arithmetic in a
 * comment beside the assertion; nothing expected here was found by running the code. The gauge and
 * window inputs follow the shared scenario in html-fixture.ts (the 5-hour window resetting 13:00
 * with readings of 20, 60, and 103, a limit hit at 12:00) wherever that scenario has the case.
 */
import { describe, expect, it } from "vitest";

import type { ChartOptions, LockoutBar, WindowSeries } from "../../../viewer/html-contract.js";
import { afterReset, resumedText, renderWindowSeries } from "../../../viewer/html-charts.js";

/** 600 wide, drawn in UTC, like the shared fixture's display zone. */
const OPTIONS: ChartOptions = { timeZone: "UTC", width: 600 };

/** One element's start tag, parsed. */
interface Tag {
  /** Element name. */
  readonly tag: string;
  /** Attribute values as written (still escaped). */
  readonly attrs: Readonly<Record<string, string>>;
}

/**
 * Parses every start tag in a chart.
 * @param svg - Chart SVG text.
 * @returns Each element's name and attributes, in document order.
 */
function tags(svg: string): Tag[] {
  return [...svg.matchAll(/<([a-z]+)((?:\s+[\w:-]+="[^"]*")*)\s*\/?>/g)].map((m) => ({
    tag: m[1] ?? "",
    attrs: Object.fromEntries(
      [...(m[2] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]),
    ) as Record<string, string>,
  }));
}

/**
 * Finds the elements with one class.
 * @param svg - Chart SVG text.
 * @param cls - A class name.
 * @returns Matching elements, in document order.
 */
function byClass(svg: string, cls: string): Tag[] {
  return tags(svg).filter((t) => (t.attrs.class ?? "").split(" ").includes(cls));
}

/**
 * Finds the one element with a class, failing the test when there isn't exactly one.
 * @param svg - Chart SVG text.
 * @param cls - A class name.
 * @returns Its attributes.
 * @throws {Error} When zero or several elements have the class.
 */
function only(svg: string, cls: string): Readonly<Record<string, string>> {
  const found = byClass(svg, cls);
  if (found.length !== 1) {
    throw new Error(`expected one .${cls}, found ${found.length}`);
  }
  return (found[0] as Tag).attrs;
}

/**
 * Collects the text content of every `<text>` element.
 * @param svg - Chart SVG text.
 * @returns Each text, still escaped.
 */
function texts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1] ?? "");
}

/** The fixture window's line, on round hours so positions can be worked out by hand. */
const SERIES: WindowSeries = {
  window: "five_hour",
  resetAtUtc: "2026-09-03T13:00:00.000Z",
  points: [
    { atUtc: "2026-09-03T10:00:00.000Z", used: 20, event: 1, stale: false },
    { atUtc: "2026-09-03T11:00:00.000Z", used: 60, event: 2, stale: false },
    { atUtc: "2026-09-03T12:00:00.000Z", used: 103, event: 3, stale: false },
  ],
  hits: [{ atUtc: "2026-09-03T12:30:00.000Z", event: 4 }],
};

/** Two lockouts: an hour with one hit, and half an hour with two merged hits. */
const LOCKOUTS: readonly LockoutBar[] = [
  {
    lockedFromUtc: "2026-09-03T12:00:00.000Z",
    limit: "five_hour",
    lockedUntilUtc: "2026-09-03T13:00:00.000Z",
    seconds: 3600,
    hits: 1,
    refusedRequests: 1,
    sessions: 1,
    resetToNextRequestSeconds: 300,
    resetAfterCoverage: false,
    events: [5],
    nextRequestEvents: [11],
    autoContinuations: 0,
    firstAutoContinuationSeconds: null,
    autoContinuationEvents: [],
  },
  {
    lockedFromUtc: "2026-09-04T09:00:00.000Z",
    limit: "five_hour",
    lockedUntilUtc: "2026-09-04T09:30:00.000Z",
    seconds: 1800,
    hits: 2,
    refusedRequests: 2,
    sessions: 1,
    resetToNextRequestSeconds: null,
    resetAfterCoverage: true,
    events: [6, 7],
    nextRequestEvents: [],
    autoContinuations: 0,
    firstAutoContinuationSeconds: null,
    autoContinuationEvents: [],
  },
];

describe("renderWindowSeries", () => {
  // Width 596: plot 44 to 584, 540 wide. Axis 10:00 to the 13:00 reset, 3 h: 180 per hour.
  // Readings top out at 103, so the scale's top is 110: y(p) = 276 - 2p.
  const svg = renderWindowSeries(SERIES, { timeZone: "UTC", width: 596 });

  it("carries the window's identity on its root", () => {
    expect(svg.startsWith('<svg class="nm-chart nm-chart-series"')).toBe(true);
    expect(tags(svg)[0]?.attrs["data-series"]).toBe("five_hour|2026-09-03T13:00:00.000Z");
  });

  it("draws a 2px line through the readings, with every reading's event", () => {
    // 10:00 -> (44, 236); 11:00 -> (44 + 180, 156) = (224, 156); 12:00 -> (404, 70).
    const line = only(svg, "nm-line");
    expect(line.d).toBe("M44 236L224 156L404 70");
    expect(line["stroke-width"]).toBe("2");
    expect(line["data-events"]).toBe("1 2 3");
  });

  it("widens the step for a very high reading instead of drawing more than 24 small ticks", () => {
    const high = renderWindowSeries(
      {
        ...SERIES,
        points: [{ atUtc: "2026-09-03T10:00:00.000Z", used: 240, event: 1, stale: false }],
      },
      { timeZone: "UTC", width: 596 },
    );
    // Step 10 needs floor(240 / 10) + 1 = 25 > 24 ticks; step 20 needs 13. top = 13 * 20 = 260.
    // y(p) = 56 + (260 - p) / 260 * 220. y(240) = 56 + 16.923 = 72.92; y(100) = 56 + 135.385 = 191.38.
    expect(only(high, "nm-point").cy).toBe("72.92");
    expect(only(high, "nm-limit").y1).toBe("191.38");
    // Numbers every second step (40%), so 20% is a small tick and 240% is labeled.
    expect(texts(high)).toContain("240%");
    expect(texts(high)).toContain("40%");
    expect(texts(high)).not.toContain("20%");
  });

  it("puts a point at each reading, the last one at its value above the 100% line", () => {
    const points = byClass(svg, "nm-point").map((t) => t.attrs);
    expect(points.map((p) => p["data-events"])).toEqual(["1", "2", "3"]);
    expect(points[2]?.cx).toBe("404");
    // 103 -> 276 - 206 = 70, above y(100) = 76.
    expect(points[2]?.cy).toBe("70");
    expect(only(svg, "nm-limit").y1).toBe("76");
    expect(svg).toContain("<title>Observed usage 103% at 2026-09-03 12:00</title>");
  });

  it("flags the limit hit at its time and draws the reset", () => {
    // 12:30 -> 44 + 2.5 * 180 = 494; the staff runs from the baseline 276 to the top 56.
    const hit = only(svg, "nm-hit");
    expect(hit["data-events"]).toBe("4");
    expect(hit.d).toBe("M494 276V56M494 56h8l-8 5z");
    // 13:00 -> 44 + 3 * 180 = 584.
    expect(only(svg, "nm-reset").x1).toBe("584");
    // The reset label ends at the reset line (584 - 44 = 540 leaves room), on the second label
    // row at 34, above the plot; the 100% key is on the first row, its dash at 14 - 4 = 10.
    expect(svg).toMatch(/<text x="584" y="34"[^>]*text-anchor="end"[^>]*>Resets 2026-09-03 13:00</);
    expect(only(svg, "nm-limit-key").y1).toBe("10");
    expect(texts(svg)).toContain("100%, your plan&#39;s limit");
    expect(texts(svg)).toContain("Readings 2026-09-03 10:00 to 12:00 (UTC)");
    expect(tags(svg)[0]?.attrs["aria-label"]).toBe(
      "5-hour window resetting 2026-09-03 13:00: observed usage over time, 3 readings, 1 limit hit. Readings 2026-09-03 10:00 to 12:00 (UTC)",
    );
  });

  it("extends the axis to a hit logged after the reset and labels the end", () => {
    const late = renderWindowSeries(
      {
        ...SERIES,
        points: [{ atUtc: "2026-09-03T10:00:00.000Z", used: 50, event: 1, stale: false }],
        hits: [{ atUtc: "2026-09-03T14:00:00.000Z", event: 2 }],
      },
      { timeZone: "UTC", width: 596 },
    );
    // Axis 10:00 to 14:00, 4 h over 540: 135 per hour. Reset 13:00 -> 44 + 405 = 449; hit -> 584.
    expect(only(late, "nm-reset").x1).toBe("449");
    expect(only(late, "nm-hit").d).toBe("M584 276V56M584 56h8l-8 5z");
    expect(texts(late)).toContain("2026-09-03 14:00");
  });

  it("keeps a single reading taken exactly at the reset on the left edge", () => {
    const single = renderWindowSeries(
      {
        ...SERIES,
        points: [{ atUtc: "2026-09-03T13:00:00.000Z", used: 50, event: 9, stale: false }],
        hits: [],
      },
      OPTIONS,
    );
    // Zero-length axis becomes 1 ms, and the reading is its start: x = 44.
    expect(only(single, "nm-point").cx).toBe("44");
    expect(byClass(single, "nm-hit")).toEqual([]);
    // The reset is at 44, too near the left edge to end a label there: it starts at the line.
    expect(single).toMatch(/<text x="44" y="34" fill="var\(--ink-2\)" class="nm-label">Resets /);
  });

  it("returns No data, still carrying data-series, for a window with no readings", () => {
    const empty = renderWindowSeries({ ...SERIES, points: [], hits: [] }, OPTIONS);
    expect(texts(empty)).toEqual(["No data"]);
    expect(empty).not.toContain("data-events");
    expect(tags(empty)[0]?.attrs["data-series"]).toBe("five_hour|2026-09-03T13:00:00.000Z");
  });
});

describe("a lockout in words", () => {
  const [first, second] = LOCKOUTS as [LockoutBar, LockoutBar];

  it("says what followed the reset", () => {
    expect(afterReset(first)).toBe("5 m 0 s reset to next Claude Code request");
    expect(afterReset(second)).toBe("the reset came after the logs end");
    expect(
      afterReset({ ...first, resetToNextRequestSeconds: null, resetAfterCoverage: false }),
    ).toBe("no Claude Code request followed the reset");
  });

  it("states a session Claude Code resumed by itself (D-077, step G2.4)", () => {
    expect(resumedText({ ...first, autoContinuations: 1, firstAutoContinuationSeconds: 46 })).toBe(
      "Resumed by Claude Code (logged auto-continuation): 1 session, 46 s after the reset",
    );
  });
});

describe("every chart", () => {
  const outputs: Record<string, string> = {
    series: renderWindowSeries(SERIES, OPTIONS),
    emptySeries: renderWindowSeries({ ...SERIES, points: [], hits: [] }, OPTIONS),
  };
  const all = Object.entries(outputs);

  /** The page's theme tokens (G1.3 defines them for light and dark). */
  const TOKENS = [
    "ink",
    "ink-2",
    "muted",
    "grid",
    "axis",
    "sunken",
    "surface",
    "water",
    "water-deep",
    "silt",
    "limit",
  ];

  it.each(all)("%s is one root svg with role, label, viewBox width, and aspect ratio", (_, svg) => {
    const root = tags(svg)[0];
    expect(root?.tag).toBe("svg");
    expect(root?.attrs.role).toBe("img");
    expect(root?.attrs["aria-label"]).not.toBe("");
    expect(root?.attrs.viewBox).toMatch(/^0 0 600 \d+(\.\d+)?$/);
    expect(root?.attrs.preserveAspectRatio).toBe("xMinYMin meet");
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg.match(/<svg/g)).toHaveLength(1);
  });

  it.each(all)("%s uses only the page's color tokens, never a literal color", (_, svg) => {
    const allowed = ["none", ...TOKENS.map((token) => `var(--${token})`)];
    const painted = tags(svg).flatMap((t) => [t.attrs.fill, t.attrs.stroke]);
    // Every fill and stroke is a CSS variable the page defines, or none.
    expect(painted.filter((v) => v !== undefined && !allowed.includes(v))).toEqual([]);
    expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(svg).not.toMatch(/rgba?\(|hsla?\(|\b(white|black|red|blue|green)\b/i);
    expect(svg).not.toContain("style=");
  });

  it.each(all)("%s references no network address and is ASCII only (D-063, D-070)", (_, svg) => {
    expect(svg).not.toMatch(/https?:|\/\/|url\(|@import|<script|href|src=/i);
    expect(svg).toMatch(/^[\x20-\x7e]*$/);
  });

  it.each(all)("%s gives every drawn data element its events and a title", (_, svg) => {
    const data = [...svg.matchAll(/<(\w+)[^>]*\bclass="nm-data[^"]*"[^>]*>/g)];
    for (const m of data) {
      expect(m[0]).toMatch(/ data-events="[\d ]*"/);
      expect(m[0].endsWith("/>")).toBe(false);
      expect(svg.startsWith("<title>", (m.index ?? 0) + m[0].length)).toBe(true);
    }
    // Every element carrying events is a data element or a gauge column that groups them.
    for (const t of tags(svg).filter((x) => x.attrs["data-events"] !== undefined)) {
      expect(t.attrs.class).toMatch(/^(nm-data |nm-col$)/);
    }
    // No element offers an empty events list: the page would open a panel with nothing in it.
    expect(svg).not.toContain('data-events=""');
    // Every gauge column names itself for the events panel, as it does for a screen reader.
    for (const col of byClass(svg, "nm-col")) {
      expect(col.attrs["data-label"]).toBe(col.attrs["aria-label"]);
    }
  });

  it.each(all)(
    "%s uses none of the banned framings and draws no other plan's limit (D-009, D-012)",
    (_, svg) => {
      const banned = [
        "time lost",
        "wasted",
        "would have spent",
        "you should switch plans",
        "savings",
        "cheaper by",
        "verdict",
        "recommend",
        "score",
        "efficiency",
        "productivity",
      ];
      for (const phrase of banned) {
        expect(svg.toLowerCase()).not.toContain(phrase);
      }
      expect(svg).not.toMatch(/\b(Pro|Max)\b/);
      expect(byClass(svg, "nm-limit").length).toBeLessThanOrEqual(1);
    },
  );

  it("is deterministic: the same input gives the same text", () => {
    expect(renderWindowSeries(SERIES, OPTIONS)).toBe(outputs.series);
  });
});
