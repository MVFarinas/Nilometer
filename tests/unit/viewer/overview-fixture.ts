/**
 * @file Hand-built Overview ranges for the page's tests (step M27, D-111): inputs only, so each test
 * works out what it expects.
 */
import type {
  OverviewRange,
  OverviewRangeKey,
  OverviewWeek,
} from "../../../viewer/html-contract.js";

/** A range with nothing recorded in it. */
const NOTHING: Omit<OverviewRange, "key"> = {
  weeks: [],
  weeksSpan: { from: null, to: null },
  average: null,
  usual: [],
  usualNow: null,
  lockouts: 0,
  lockoutSeconds: 0,
  lockoutEvents: [],
  lockoutLimits: [],
  lockoutBars: [],
  longestLockout: null,
  models: [],
  repos: [],
  usage: { requests: 0, outputTokens: 0 },
  machines: [],
  logsSpan: { from: null, to: null },
};

/**
 * Builds the page's three ranges.
 * @param shared - What every range holds; the rest is empty.
 * @param own - What one range holds instead, by its key.
 * @returns The ranges, in the page's order.
 */
export function overviewRanges(
  shared: Partial<OverviewRange> = {},
  own: Partial<Record<OverviewRangeKey, Partial<OverviewRange>>> = {},
): OverviewRange[] {
  return (["4", "8", "all"] as const).map((key) => ({ ...NOTHING, ...shared, ...own[key], key }));
}

/**
 * Builds a weekly window, reset seven days after it starts and last read six days in.
 * @param startUtc - Its start.
 * @param last - Its last reading, from raw line 14.
 * @param more - Fields that differ.
 * @returns The window: closed, limit not reached, no lockouts.
 */
export function overviewWeek(
  startUtc: string,
  last: number,
  more: Partial<OverviewWeek> = {},
): OverviewWeek {
  /**
   * Finds an instant some days into the window.
   * @param days - Days from its start.
   * @returns ISO-8601 UTC.
   */
  const after = (days: number): string =>
    new Date(Date.parse(startUtc) + days * 86_400_000).toISOString();
  return {
    startUtc,
    resetAtUtc: after(7),
    open: false,
    last,
    lastAtUtc: after(6),
    reachedLimit: false,
    reachedAtUtc: null,
    reachedBeforeResetSeconds: null,
    lockouts: 0,
    weeklyLockouts: 0,
    fiveHourLockouts: 0,
    lastEvents: [14],
    limitEvents: [14],
    lockoutEvents: [],
    ...more,
  };
}
