/**
 * @file Unit tests for viewer/html-projected.ts, the two projected tabs (step M37, D-121). The data
 * is hand-built but for one ingested window, and every expected place is worked out beside the
 * assertion.
 */
import { describe, expect, it } from "vitest";

import type { BurnWindow, HtmlReportData, MonthBar } from "../../../viewer/html-contract.js";
import { loadHtmlData } from "../../../viewer/html-data.js";
import { HTML_LABELS } from "../../../viewer/html-parts.js";
import {
  PROJECTED_LABELS,
  monthName,
  renderBurnCards,
  renderPriceCard,
} from "../../../viewer/html-projected.js";
import { ingest, request, user } from "../core/metrics/helpers.js";

/** A weekly window from Monday 2026-09-07, read at 30% half way through, on Thursday at noon. */
const WEEK: BurnWindow = {
  window: "seven_day",
  windowStartUtc: "2026-09-07T00:00:00.000Z",
  resetAtUtc: "2026-09-14T00:00:00.000Z",
  last: 30,
  lastAtUtc: "2026-09-10T12:00:00.000Z",
  limitReached: false,
  // 30 points in 84 h; 60% after 168.
  ratePerHour: 30 / 84,
  projectedLimitAtUtc: "2026-09-18T16:00:00.000Z",
  limitBeforeReset: false,
  projectedAtReset: 60,
  span: { from: "2026-09-01T00:00:00.000Z", to: "2026-09-10T12:00:00.000Z" },
  events: [9],
};

/** A 5-hour window read at 50% after two of its hours, so the limit is projected after four. */
const HOURS: BurnWindow = {
  ...WEEK,
  window: "five_hour",
  windowStartUtc: "2026-09-10T10:00:00.000Z",
  resetAtUtc: "2026-09-10T15:00:00.000Z",
  last: 50,
  ratePerHour: 25,
  projectedLimitAtUtc: "2026-09-10T14:00:00.000Z",
  limitBeforeReset: true,
  projectedAtReset: null,
};

/**
 * Renders the open windows' cards.
 * @param burn - The windows.
 * @returns The cards' HTML.
 */
function cards(...burn: readonly BurnWindow[]): string {
  return renderBurnCards({
    timeZone: "UTC",
    burn,
    series: [
      {
        window: "seven_day",
        resetAtUtc: WEEK.resetAtUtc,
        points: [
          { atUtc: "2026-09-08T18:00:00.000Z", used: 10, event: 8, stale: false },
          { atUtc: "2026-09-10T12:00:00.000Z", used: 30, event: 9, stale: false },
        ],
        hits: [],
      },
    ],
    // The cards read nothing else, so the rest is left out rather than invented.
  } as unknown as HtmlReportData);
}

/**
 * Reads the large numbers of a card.
 * @param html - The card.
 * @returns Each one's text, whether a number or what stands in for one.
 */
function big(html: string): (string | undefined)[] {
  return [...html.matchAll(/<p class="nm-big[^>]*>([^<]*)<\/p>/g)].map((m) => m[1]);
}

describe("the burn rate cards", () => {
  it("states the level projected at the reset when the limit isn't projected before it", () => {
    const card = cards(WEEK);
    // From Thursday noon to Monday midnight is 3 d 12 h.
    expect(big(card)).toEqual(["60%", "0.4", "30%", "3 d 12 h"]);
    expect(card).toContain(`<h3>${PROJECTED_LABELS.atReset}</h3>`);
    expect(card).toContain("Mon Sep 14, 00:00");
    // Read at 1.75 of 7 days (250), then 3.5 (500); projected to 60% at the right edge.
    expect(card).toContain('class="nm-now-line" d="M250.0 90.00 L500.0 70.00 L500.0 70.00"');
    expect(card).toContain('class="nm-to-come-line" d="M500.0 70.00 L1000.0 40.00"');
    expect(card).toContain('style="left:100%;top:40%"');
    expect(card).toContain('<b class="nm-flag-end">Projected 60%</b>');
    expect(card).toContain("<span>Weekly limit</span>");
  });

  it("states when the limit is projected, and stops the projection there", () => {
    const card = cards(HOURS);
    expect(big(card)).toEqual(["Thu 14:00", "25", "50%", "3 h 0 m"]);
    expect(card).toContain("Sep 10, before the reset on Thu Sep 10, 15:00");
    // Two of five hours is 400; the limit after four is 800, at the top.
    expect(card).toContain('class="nm-to-come-line" d="M400.0 50.00 L800.0 0.00"');
    expect(card).toContain(">Limit projected Thu 14:00</b>");
    expect(card).toContain("<span>5-hour limit</span>");
    // An hour each: 10:00 to 14:00.
    expect([...card.matchAll(/<span style="width:20%">([^<]*)/g)].map((m) => m[1])).toEqual([
      "10:00",
      "11:00",
      "12:00",
      "13:00",
      "14:00",
    ]);
  });

  it("projects nothing once the limit is reached, or without a rate or a reading", () => {
    const reached = cards({
      ...HOURS,
      last: 103,
      limitReached: true,
      projectedLimitAtUtc: null,
      limitBeforeReset: false,
    });
    expect(big(reached)[0]).toBe(PROJECTED_LABELS.reached);
    expect(reached).toContain(PROJECTED_LABELS.nothing);
    expect(reached).not.toContain("nm-to-come");
    expect(reached).not.toContain("k-ahead");
    const still = { ...WEEK, ratePerHour: null, projectedLimitAtUtc: null, projectedAtReset: null };
    expect(big(cards(still)).slice(0, 2)).toEqual(["Unknown", "Unknown"]);
    expect(cards(still)).not.toContain("nm-to-come");
    const unread = cards({ ...still, last: null, lastAtUtc: null, events: [] });
    expect(unread).not.toContain("<svg");
    expect(unread).not.toContain('<p class="nm-big">');
  });

  it("puts the weekly window first, each with its readings behind it", () => {
    const both = cards(HOURS, WEEK);
    expect(both.indexOf("Weekly window")).toBeLessThan(both.indexOf("5-hour window"));
    expect(both).toContain(`data-events="8 9" data-label="${PROJECTED_LABELS.readings}"`);
    expect(both).toContain(`data-events="9" data-label="${PROJECTED_LABELS.read}"`);
    expect(both.match(/class="eyebrow projected"/g)).toHaveLength(2);
    expect(cards()).toBe("");
  });

  it("carries the view's own rate to the reset, and not past the limit", () => {
    /**
     * Ingests one weekly reading taken half way through its window.
     * @param used - The reading.
     * @returns The window as loaded.
     */
    const loaded = (used: number): BurnWindow | undefined => {
      const at = "2026-09-10T12:00:00.000Z";
      const db = ingest(
        {
          "-demo/s1.jsonl": [
            user("s1", "u1", null, "2026-09-10T11:59:50.000Z"),
            request("s1", "r1", "u1", at),
          ],
        },
        [{ at, session: "s1", window: "seven_day", used, resets: WEEK.resetAtUtc }],
      );
      const generatedAt = new Date("2026-09-10T13:00:00.000Z");
      const data = loadHtmlData(db, { timeZone: "UTC", generatedAt });
      db.close();
      return data.burn[0];
    };
    // Twice as far at twice the time.
    expect(loaded(30)?.projectedAtReset).toBeCloseTo(60, 6);
    // 60% half way meets 100% before the reset, so there is no level at the reset.
    expect(loaded(60)?.limitBeforeReset).toBe(true);
    expect(loaded(60)?.projectedAtReset).toBeNull();
    expect(loaded(100)?.projectedAtReset).toBeNull();
  });
});

/**
 * Builds a month.
 * @param month - `YYYY-MM`.
 * @param usd - Its amount; null when nothing was priced.
 * @param plan - Its plan's price; null for none entered.
 * @param more - Fields that differ.
 * @returns The month.
 */
function month(
  month: string,
  usd: number | null,
  plan: number | null,
  more: Partial<MonthBar> = {},
): MonthBar {
  return {
    month,
    apiListPriceUsd: usd,
    planName: plan === null ? null : "Max 5x",
    planUsdPerMonth: plan,
    pricedRequests: 2,
    unpricedRequests: 0,
    unpricedEvents: [],
    span: { from: `${month}-01T00:00:00.000Z`, to: `${month}-20T00:00:00.000Z` },
    events: [1, 2],
    ...more,
  };
}

/**
 * Renders the price card.
 * @param months - The months.
 * @returns Its HTML.
 */
function price(...months: readonly MonthBar[]): string {
  return renderPriceCard({ timeZone: "UTC", months } as unknown as HtmlReportData);
}

describe("the price card", () => {
  it("states the last two months, the plan price and what had no price", () => {
    const card = price(
      month("2026-11", 200, null),
      month("2026-12", 50, 100, { unpricedRequests: 3, unpricedEvents: [5, 6, 7] }),
    );
    expect(big(card)).toEqual(["$50.00", "$200.00", "$100.00", "3"]);
    expect(card).toContain("<h3>December 2026, projected</h3>");
    expect(card).toContain("at API list price, Dec 1 to Dec 20");
    expect(card).toContain(`data-events="5 6 7" data-label="${PROJECTED_LABELS.unpriced}"`);
    expect(card).toContain('data-events="1 2" data-label="November 2026"');
    // Never the difference between the two prices (principle 3).
    expect(card).not.toContain("$150.00");
    expect(card).toContain(HTML_LABELS.notABill.replaceAll("'", "&#39;"));
  });

  it("stands each obelisk at its amount, with the plan's line across it", () => {
    const card = price(
      month("2026-12", 200, null),
      month("2027-01", 50, 100),
      month("2027-02", null, 100, { pricedRequests: 0, unpricedRequests: 1, events: [] }),
    );
    // Of the highest, 200: 100%, 25% and none; the plan at 50%.
    expect([...card.matchAll(/nm-obelisk" style="height:([^"]*)"/g)].map((m) => m[1])).toEqual([
      "100%",
      "25%",
    ]);
    expect(card.match(/nm-plan" style="bottom:50%"/g)).toHaveLength(2);
    // Nothing priced is unknown, never $0 (D-005).
    expect(card).toContain('<b style="bottom:0%">unknown</b>');
    expect(card).toContain("nothing could be priced. 1 request with no price, left out.");
    expect(card).not.toContain("$0.00");
    // A year on the first month and each January; the plan named once, where it begins.
    expect(card).toContain(
      "<span>Dec 2026</span><span>Jan 2027<small>Max 5x, $100.00</small></span><span>Feb</span>",
    );
    expect(card).toContain(
      "January 2027: $50.00 at API list price, projected from 2 requests. Plan price entered: Max 5x, $100.00 per month. Logs Jan 1 to Jan 20.",
    );
  });

  it("says what is missing: an earlier month, a plan, an amount, or everything", () => {
    const one = price(month("2026-12", null, null));
    expect(big(one)).toEqual(["Unknown", "None yet", PROJECTED_LABELS.noPlan, "0"]);
    expect(one).toContain(PROJECTED_LABELS.noneBefore);
    expect(one).not.toContain("k-plan");
    expect(price()).toBe("");
    // A plan price without a name is still shown.
    const unnamed = price(month("2026-12", 5, 20, { planName: null }));
    expect(unnamed).toContain("a plan, per month");
    expect(unnamed).toContain(`<small>${PROJECTED_LABELS.planPrice}, $20.00</small>`);
  });

  it("writes a plan name from outside safely (D-050, D-063)", () => {
    const card = price(month("2026-12", 5, 20, { planName: '<b a="1">caf\u00e9' }));
    expect(card).toContain("&lt;b a=&quot;1&quot;&gt;caf&#xe9;, $20.00");
    expect(card).not.toContain("<b a=");
    expect(card).toMatch(/^[\n\x20-\x7e]*$/);
  });
});

describe("monthName", () => {
  it("names a month whatever the machine's zone", () => {
    expect([monthName("2026-12", "long"), monthName("2027-01", "short")]).toEqual([
      "December 2026",
      "Jan",
    ]);
  });
});
