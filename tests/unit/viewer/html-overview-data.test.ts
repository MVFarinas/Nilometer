/**
 * @file Unit tests for viewer/html-overview-data.ts (step M27, D-111).
 *
 * One scenario, built below, with every expected value worked out by hand beside it. Weekly windows
 * reset on Mondays at 00:00 UTC, except one that replaces another early. Readings are captured in a
 * session with no requests, so each is observed when captured (D-045).
 *
 * | Window | Readings (days in: percent) |
 * |---|---|
 * | A, from 2026-09-14 | 1: 10, 3: 40, 3.5: 5 (stale, D-089), 6: 80 |
 * | B, from 2026-09-21 | 1: 20, 3: 60, 6: 100 |
 * | none, from 2026-09-28 | |
 * | C, from 2026-10-05 | 1: 30, 3: 50; replaced by D's first reading, 4.25 days in |
 * | D, from 2026-10-09 | 0.25: 5 |
 * | E, from 2026-10-19, open | 1: 15, 2: 25 |
 *
 * B's reading at 100% is a lockout of its own, one day to its reset (D-023). Two more, of 5 h, each hit at 12:00 and reset at 17:00: 2026-09-24 (in B) and 2026-10-09 (in
 * both C and D). A request ten minutes before each: 100 output tokens of claude-opus-5, then 50 of
 * claude-sonnet-5.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db } from "../../../core/db/database.js";
import type { HtmlReportData, OverviewRange } from "../../../viewer/html-contract.js";
import { loadHtmlData } from "../../../viewer/html-data.js";
import { type Reading, hit, ingest, request, user } from "../core/metrics/helpers.js";

/** Each window's start and its readings, as days in and percent. */
const WINDOWS: readonly (readonly [string, readonly (readonly [number, number])[]])[] = [
  [
    "2026-09-14",
    [
      [1, 10],
      [3, 40],
      [3.5, 5],
      [6, 80],
    ],
  ],
  [
    "2026-09-21",
    [
      [1, 20],
      [3, 60],
      [6, 100],
      [6.5, 100],
    ],
  ],
  [
    "2026-10-05",
    [
      [1, 30],
      [3, 50],
    ],
  ],
  ["2026-10-09", [[0.25, 5]]],
  [
    "2026-10-19",
    [
      [1, 15],
      [2, 25],
    ],
  ],
];

/**
 * Finds an instant some days after a date.
 * @param date - `YYYY-MM-DD`, at 00:00 UTC.
 * @param days - Days to add.
 * @returns ISO-8601 UTC with milliseconds.
 */
const day = (date: string, days = 0): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString();

/**
 * Builds the scenario's readings.
 * @returns One per table entry.
 */
function readings(): Reading[] {
  return WINDOWS.flatMap(([start, points]) =>
    points.map(([days, used]) => ({
      at: day(start, days),
      session: "status",
      window: "seven_day",
      used,
      resets: day(start, 7),
    })),
  );
}

/**
 * Loads the page's data as of a time.
 * @param db - The scenario.
 * @param generatedAt - The page's time.
 * @returns The data.
 */
const load = (db: Db, generatedAt: string): HtmlReportData =>
  loadHtmlData(db, { timeZone: "UTC", generatedAt: new Date(generatedAt) });

/**
 * Picks a range.
 * @param data - The page's data.
 * @param key - The range.
 * @returns It.
 */
const range = (data: HtmlReportData, key: string): OverviewRange =>
  data.overview.find((r) => r.key === key) as OverviewRange;

describe("loadOverview (D-111)", () => {
  let db: Db;
  let data: HtmlReportData;

  beforeAll(() => {
    db = ingest(
      {
        "-overview/s1.jsonl": [
          user("s1", "u1", null, "2026-09-24T11:49:00Z"),
          request("s1", "r1", "u1", "2026-09-24T11:50:00Z", {
            model: "claude-opus-5",
            usage: { input_tokens: 1, output_tokens: 100 },
          }),
          hit(
            "s1",
            "h1",
            "r1",
            "2026-09-24T12:00:00Z",
            "You've hit your session limit · resets 5pm (UTC)",
          ),
          user("s1", "u2", "h1", "2026-10-09T11:49:00Z"),
          request("s1", "r2", "u2", "2026-10-09T11:50:00Z", {
            model: "claude-sonnet-5",
            usage: { input_tokens: 1, output_tokens: 50 },
          }),
          hit(
            "s1",
            "h2",
            "r2",
            "2026-10-09T12:00:00Z",
            "You've hit your session limit · resets 5pm (UTC)",
          ),
        ],
      },
      readings(),
    );
    data = load(db, "2026-10-21T12:00:00Z");
  });

  afterAll(() => {
    db.close();
  });

  it("holds the weekly windows of each range, ending with the current week", () => {
    expect(data.overview.map((r) => r.key)).toEqual(["4", "8", "all"]);
    // 4 weeks end at E's reset, 2026-10-26, so they start 2026-09-28: C, D and E, not B.
    expect(range(data, "4").weeks.map((w) => w.startUtc)).toEqual([
      day("2026-10-05"),
      day("2026-10-09"),
      day("2026-10-19"),
    ]);
    // 8 weeks start 2026-08-31, before the first window.
    const starts = WINDOWS.map(([start]) => day(start));
    expect(range(data, "8").weeks.map((w) => w.startUtc)).toEqual(starts);
    expect(range(data, "all").weeks.map((w) => w.startUtc)).toEqual(starts);
    expect(range(data, "all").weeks.map((w) => w.open)).toEqual([false, false, false, false, true]);
  });

  it("states what the range's readings and logs cover, not what was asked for (principle 5)", () => {
    // C's first reading to E's last.
    expect(range(data, "4").weeksSpan).toEqual({ from: day("2026-10-06"), to: day("2026-10-21") });
    // The logs reach back past 2026-09-28, so the range's start is where they start in it.
    expect(range(data, "4").logsSpan).toEqual({
      from: day("2026-09-28"),
      to: "2026-10-09T12:00:00.000Z",
    });
    // They start after 2026-08-31, so 8 weeks state their own first line.
    expect(range(data, "8").logsSpan.from).toBe("2026-09-24T11:49:00.000Z");
  });

  it("marks the window that reached the limit, with its first reading at 100% and no other", () => {
    const { weeks } = range(data, "all");
    expect(weeks.map((w) => w.reachedLimit)).toEqual([false, true, false, false, false]);
    expect(weeks[1]?.last).toBe(100);
    // Two readings are at 100%: the first is behind it, and the week's last is the later one.
    expect(weeks[1]?.limitEvents).toHaveLength(1);
    expect(weeks[1]?.limitEvents[0]).toBeLessThan(weeks[1]?.lastEvents[0] as number);
  });

  it("dates the weekly limit from its first reading at 100%, and measures to the reset (D-115)", () => {
    const { weeks } = range(data, "all");
    // B, 2026-09-21 to 09-28, first reads 100% six days in: a day before its reset.
    expect(weeks.map((w) => w.reachedAtUtc)).toEqual([null, day("2026-09-27"), null, null, null]);
    expect(weeks.map((w) => w.reachedBeforeResetSeconds)).toEqual([null, 86_400, null, null, null]);
  });

  it("dates it from the refused request when that came first, with the request behind it", () => {
    const own = ingest(
      {
        "-overview/s2.jsonl": [
          user("s2", "u1", null, "2026-09-26T11:59:00Z"),
          hit("s2", "h1", "u1", "2026-09-26T12:00:00Z", "You've hit your weekly limit"),
        ],
      },
      readings(),
    );
    const week = range(load(own, "2026-10-21T12:00:00Z"), "all").weeks[1];
    // Half a day before the 100% reading: 36 hours to the reset.
    expect(week?.reachedAtUtc).toBe("2026-09-26T12:00:00.000Z");
    expect(week?.reachedBeforeResetSeconds).toBe(129_600);
    const line = own
      .prepare("SELECT raw_line_id AS id FROM parsed_lines WHERE timestamp_utc = ?")
      .get("2026-09-26T12:00:00.000Z") as { id: number };
    expect(week?.limitEvents).toContain(line.id);
    own.close();
  });

  it("counts weekly and 5-hour lockouts apart (D-115)", () => {
    const { weeks } = range(data, "all");
    // B's 100% weekly reading, and the session limit of 2026-09-24. C holds only a session limit.
    expect(weeks.map((w) => [w.weeklyLockouts, w.fiveHourLockouts])).toEqual([
      [0, 0],
      [1, 1],
      [0, 1],
      [0, 0],
      [0, 0],
    ]);
  });

  it("puts each lockout in one window, the earlier reset where a replaced window overlaps the next", () => {
    const { weeks } = range(data, "all");
    // 2026-10-09 12:00 is inside C (to 10-12) and D (to 10-16); C resets first.
    expect(weeks.map((w) => w.lockouts)).toEqual([0, 2, 1, 0, 0]);
    // B holds its own 100% reading and the hit of 2026-09-24.
    expect(weeks[1]?.lockoutEvents).toHaveLength(2);
    expect(weeks[2]?.lockoutEvents).toHaveLength(1);
  });

  it("averages the earlier weeks that ran to their reset, not a replaced one or the current one", () => {
    // A 80, B 100, D 5: 185 / 3. C was replaced, and E is still open.
    const { average, weeks } = range(data, "all");
    expect(average?.used).toBeCloseTo(185 / 3, 10);
    expect(average?.weeks).toBe(3);
    // The readings behind it are those weeks' last ones, and re-add to it (principle 4).
    const counted = weeks.filter((w) => average?.events.includes(w.lastEvents[0] as number));
    expect(counted.map((w) => w.last)).toEqual([80, 100, 5]);
    // Four weeks hold only D of them.
    expect(range(data, "4").average).toMatchObject({ used: 5, weeks: 1 });
  });

  it("finds the earlier weeks' quartiles at the current week's last reading, with a reading each", () => {
    // Two days in: A 10, B 20, C 30, D 5. Sorted 5, 10, 20, 30, so the quartiles fall 0.75, 1.5
    // and 2.25 places in: 5 + 0.75 x 5 = 8.75; 10 + 0.5 x 10 = 15; 20 + 0.25 x 10 = 22.5.
    const now = range(data, "all").usualNow;
    expect(now).toMatchObject({
      elapsedSeconds: 172_800,
      weeks: 4,
      low: 8.75,
      middle: 15,
      high: 22.5,
    });
    // The readings behind them re-add to the same median (principle 4).
    const used = data.series
      .flatMap((s) => s.points)
      .filter((p) => now?.events.includes(p.event))
      .map((p) => p.used)
      .sort((a, b) => a - b);
    expect(used).toEqual([5, 10, 20, 30]);
    // Four weeks hold only C and D: (5 + 30) / 2.
    expect(range(data, "4").usualNow).toMatchObject({ weeks: 2, middle: 17.5 });
  });

  it("counts a week first read at 0% from its start, since use only rises within one (D-116)", () => {
    // Three earlier weeks. The third is first read two days in, at 0%; its reading stands for the
    // days before it. Each reads 10% or 30% from half a day in.
    const weeks: [string, [number, number][]][] = [
      ["2026-09-28", [[0.5, 10]]],
      ["2026-10-05", [[0.5, 30]]],
      ["2026-10-12", [[2, 0]]],
      ["2026-10-19", [[2, 25]]],
    ];
    const own = ingest(
      {},
      weeks.flatMap(([start, points]) =>
        points.map(([days, used]) => ({
          at: day(start, days),
          session: "status",
          window: "seven_day",
          used,
          resets: day(start, 7),
        })),
      ),
    );
    const { usual } = range(load(own, "2026-10-21T12:00:00Z"), "4");
    // At the start only the third week is known, at 0. A day in, 0, 10 and 30: the middle is 10.
    expect(usual[0]).toMatchObject({ elapsedSeconds: 0, weeks: 1, middle: 0 });
    expect(usual.find((p) => p.elapsedSeconds === 86_400)).toMatchObject({ weeks: 3, middle: 10 });
    own.close();
  });

  it("leaves a week out before its first reading, and a replaced window out after its successor's", () => {
    const { usual } = range(data, "all");
    /**
     * Finds the point some days into the week.
     * @param days - Days from its start.
     * @returns The point, or undefined when no week had a reading by then.
     */
    const at = (days: number): unknown => usual.find((p) => p.elapsedSeconds === days * 86_400);
    // Nothing is read in the first three hours of any week.
    expect(usual[0]?.elapsedSeconds).toBe(6 * 3600);
    // Half a day in, only D has a reading.
    expect(at(0.5)).toMatchObject({ weeks: 1, low: 5, middle: 5, high: 5 });
    // Three days in: A 40, B 60, C 50, D 5.
    expect(at(3)).toMatchObject({ weeks: 4, middle: 45 });
    // Four days in, A is still at 40: its 5 is stale. Counted, the middle would be 27.5.
    expect(at(4)).toMatchObject({ weeks: 4, middle: 45 });
    // Six days in C is out: 5, 80, 100, whose quartiles are 42.5, 80 and 90.
    expect(at(6)).toMatchObject({ weeks: 3, low: 42.5, middle: 80, high: 90 });
  });

  it("counts a range's lockouts and tokens from its start, and everything as the other tabs do", () => {
    const four = range(data, "4");
    // Only 2026-10-09's: 12:00 to 17:00 is 18,000 s.
    expect([four.lockouts, four.lockoutSeconds]).toEqual([1, 18_000]);
    expect(four.lockoutEvents).toHaveLength(1);
    expect(four.models.map((m) => [m.model, m.outputTokens, m.requests, m.events.length])).toEqual([
      ["claude-sonnet-5", 50, 1, 1],
    ]);
    expect(four.repos.map((r) => [r.outputTokens, r.events.length])).toEqual([[50, 1]]);
    const all = range(data, "all");
    // 18,000 twice and 86,400 for B's last day.
    expect([all.lockouts, all.lockoutSeconds]).toEqual([3, 122_400]);
    expect(all.models).toEqual(data.models);
    expect(all.repos).toEqual(data.repos);
    // 8 weeks hold all of it too, counted by their own query.
    expect(range(data, "8").models).toEqual(data.models);
    expect(range(data, "8").lockoutSeconds).toBe(122_400);
    // Counted on their own (D-120), the totals agree with both lists they are split into.
    for (const r of data.overview) {
      for (const list of [r.models, r.repos]) {
        expect(list.reduce((sum, x) => sum + x.outputTokens, 0)).toBe(r.usage.outputTokens);
        expect(list.reduce((sum, x) => sum + x.requests, 0)).toBe(r.usage.requests);
      }
    }
    expect(all.usage.requests).toBeGreaterThan(four.usage.requests);
    // Machines aren't combined here, so none are listed.
    expect(all.machines).toEqual([]);
    // By limit (D-119): the weekly one ran a day, the two 5-hour ones 5 h each.
    expect(all.lockoutLimits.map((l) => [l.limit, l.lockouts, l.seconds])).toEqual([
      ["five_hour", 2, 36_000],
      ["seven_day", 1, 86_400],
    ]);
    expect(four.lockoutLimits.map((l) => [l.limit, l.lockouts, l.seconds])).toEqual([
      ["five_hour", 1, 18_000],
    ]);
    // Each split's hits re-add to the range's.
    expect(all.lockoutLimits.flatMap((l) => l.events).sort((a, b) => a - b)).toEqual(
      all.lockoutEvents,
    );
    // Their places in the page's list, and the longest: the weekly one.
    expect(all.lockoutBars).toEqual([0, 1, 2]);
    expect(four.lockoutBars).toEqual([2]);
    expect(data.lockouts[all.longestLockout as number]?.seconds).toBe(86_400);
    expect(four.longestLockout).toBe(2);
  });

  it("lists every event it refers to, so each number resolves (principle 4)", () => {
    const ids = data.overview.flatMap((r) => [
      ...(r.usualNow?.events ?? []),
      ...r.lockoutEvents,
      ...r.weeks.flatMap((w) => [...w.lastEvents, ...w.limitEvents, ...w.lockoutEvents]),
      ...r.models.flatMap((m) => m.events),
      ...r.repos.flatMap((m) => m.events),
    ]);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => data.events[id] === undefined)).toEqual([]);
  });

  it("carries the reset forward by whole weeks when nothing has been read since", () => {
    const later = load(db, "2026-11-04T12:00:00Z");
    // E reset 2026-10-26; the week now running ends 2026-11-09, so 4 weeks start 2026-10-12. D's
    // middle is 2026-10-12 12:00, just inside.
    const four = range(later, "4");
    expect(four.weeks.map((w) => w.startUtc)).toEqual([day("2026-10-09"), day("2026-10-19")]);
    expect(four.weeks.every((w) => !w.open)).toBe(true);
    expect(four.usualNow).toBeNull();
    // The logs end 2026-10-09, before the range starts.
    expect(four.logsSpan).toEqual({ from: null, to: null });
  });

  it("ends a range at the page's time when there are no weekly readings", () => {
    const bare = ingest({
      "-overview/s2.jsonl": [
        user("s2", "u1", null, "2026-10-01T10:00:00Z"),
        request("s2", "r1", "u1", "2026-10-01T10:00:05Z", {
          model: "claude-opus-5",
          usage: { input_tokens: 1, output_tokens: 7 },
        }),
      ],
    });
    // 28 days before 2026-10-28 12:00 is 2026-09-30 12:00, so the request is in; a day later it's out.
    expect(range(load(bare, "2026-10-28T12:00:00Z"), "4").models).toHaveLength(1);
    const after = range(load(bare, "2026-10-29T12:00:00Z"), "4");
    expect(after.models).toEqual([]);
    expect(after.average).toBeNull();
    expect(after.weeks).toEqual([]);
    expect(after.weeksSpan).toEqual({ from: null, to: null });
    bare.close();
  });
});

describe("the 5-hour windows by week and range (D-114)", () => {
  /**
   * Builds one reading of a 5-hour window, with the weekly window in the same payload.
   * @param at - Capture time, `MM-DDTHH:MM` in 2026, UTC.
   * @param used - The 5-hour percentage.
   * @param resets - The 5-hour reset, same form.
   * @param week - The weekly reset, same form; none when the payload had no weekly window.
   * @returns The reading.
   */
  const read = (at: string, used: number, resets: string, week?: string): Reading => ({
    at: `2026-${at}:00Z`,
    session: "s1",
    window: "five_hour",
    used,
    resets: `2026-${resets}:00Z`,
    more: week === undefined ? [] : [{ window: "seven_day", used: 10, resets: `2026-${week}:00Z` }],
  });
  // Weeks: from 08-10; from 09-14, replaced by the one from 09-19 at that one's first reading.
  const db = ingest({}, [
    read("08-11T01:00", 30, "08-11T05:00", "08-17T00:00"),
    read("09-10T01:00", 20, "09-10T05:00"),
    read("09-15T01:00", 40, "09-15T05:00", "09-21T00:00"),
    // Began at 22:00, before the new week, and first read in it, while the old one hadn't reset.
    read("09-19T00:30", 50, "09-19T03:00", "09-26T00:00"),
    read("09-22T11:00", 100, "09-22T15:00", "09-26T00:00"),
  ]);
  const { fiveHours, gauge } = loadHtmlData(db, {
    timeZone: "UTC",
    generatedAt: new Date("2026-09-23T00:00:00Z"),
  });
  afterAll(() => {
    db.close();
  });

  it("places each window in the week its first reading falls in", () => {
    expect(
      fiveHours.windows.map((w) => [w.startUtc, w.resetAtUtc, w.weekResetAtUtc, w.reachedLimit]),
    ).toEqual([
      ["2026-08-11T00:00:00.000Z", "2026-08-11T05:00:00.000Z", "2026-08-17T00:00:00.000Z", false],
      ["2026-09-10T00:00:00.000Z", "2026-09-10T05:00:00.000Z", null, false],
      ["2026-09-15T00:00:00.000Z", "2026-09-15T05:00:00.000Z", "2026-09-21T00:00:00.000Z", false],
      ["2026-09-18T22:00:00.000Z", "2026-09-19T03:00:00.000Z", "2026-09-26T00:00:00.000Z", false],
      ["2026-09-22T10:00:00.000Z", "2026-09-22T15:00:00.000Z", "2026-09-26T00:00:00.000Z", true],
    ]);
  });

  it("counts a range's windows by its weeks, and every window for everything", () => {
    // Four weeks end with the current one's reset, so they start 08-29: the last three windows.
    // Eight add August's; the one in no week is only in "all".
    expect(fiveHours.ranges.map((r) => [r.key, r.windows, r.reached])).toEqual([
      ["4", 3, 1],
      ["8", 4, 1],
      ["all", 5, 1],
    ]);
    // Each window was read once, so its highest reading is its only one.
    const readings = gauge.filter((w) => w.window === "five_hour").map((w) => w.peakEvents[0]);
    expect(fiveHours.ranges[0]?.events).toEqual(readings.slice(2));
    expect(fiveHours.ranges[2]?.events).toEqual(readings);
  });
});
