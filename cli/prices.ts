/**
 * @file What `nilometer prices` and an automatic update say (D-107).
 *
 * States which prices are in use and what isn't priced: facts about the table, nothing about what
 * the amounts mean (CLAUDE.md, "Wording is part of correctness").
 */
import type {
  CurrentPrices,
  PricesStep,
  PriceUpdate,
  UnpricedModel,
  UpdateSetting,
} from "../core/pricing/update.js";
import { formatInstant, printable } from "../viewer/format.js";
import { plural } from "../viewer/render.js";

/** Plain words for each `unpriced_reason` in the cost view. */
const REASONS: Readonly<Record<string, string>> = {
  no_price_row: "no price for this model",
  unparsed_timestamp: "no readable time",
  fast_rate_unknown: "fast mode, with no published fast price",
  service_tier_not_standard: "not the standard service tier",
  long_context_rate_unverified: "a prompt longer than its published prices cover",
};

/**
 * Describes one update.
 * @param update - What it did.
 * @returns Lines for stdout.
 */
export function describePriceUpdate(update: PriceUpdate): string[] {
  switch (update.kind) {
    case "updated":
      return [
        `Prices: updated to revision ${update.revision}${update.added.length === 0 ? "" : `; now priced: ${update.added.join(", ")}`}.`,
      ];
    case "current":
      return [`Prices: revision ${update.revision} is the latest published.`];
    case "failed":
      return [`Prices: not updated (${update.reason}). The prices already here are still used.`];
  }
}

/**
 * Describes an ingest's price step.
 * @param step - What it did.
 * @returns Lines for stdout; none when nothing changed and nothing is wrong.
 */
export function describePricesStep(step: PricesStep): string[] {
  return [
    // "Already the latest" once a day would be noise in every ingest's output.
    ...(step.update === null || step.update.kind === "current"
      ? []
      : describePriceUpdate(step.update)),
    ...describeProblem(step.problem),
  ];
}

/**
 * Says why a downloaded copy isn't used.
 * @param problem - The problem, or null.
 * @returns Zero or one line.
 */
function describeProblem(problem: string | null): string[] {
  return problem === null
    ? []
    : [
        `Prices: the downloaded table isn't used (${problem}). Run \`nilometer prices update\` to replace it.`,
      ];
}

/**
 * Describes the setting just made.
 * @param automatic - The new setting.
 * @returns Lines for stdout.
 */
export function describeAutomatic(automatic: boolean): string[] {
  return automatic
    ? [
        "Automatic price updates are on: at most once a day, an ingest downloads the price table from Nilometer's GitHub repository.",
        "The request sends nothing about you or your usage. Turn it off with `nilometer prices auto off`.",
      ]
    : ["Automatic price updates are off. `nilometer prices update` still checks when you run it."];
}

/**
 * Describes the prices in use, the setting, and what isn't priced.
 * @param current - The table in use.
 * @param setting - The automatic-update setting.
 * @param unpriced - Requests the table can't price.
 * @param timeZone - IANA zone to show times in.
 * @returns Lines for stdout.
 */
export function describePriceStatus(
  current: CurrentPrices,
  setting: UpdateSetting,
  unpriced: readonly UnpricedModel[],
  timeZone: string,
): string[] {
  const { rows, revision } = current.table;
  const models = new Set(rows.map((row) => row.model_id)).size;
  // YYYY-MM-DD strings sort as dates.
  const newest =
    rows
      .map((row) => row.verified_on)
      .sort()
      .at(-1) ?? "never";
  return [
    `Prices in use: revision ${revision}, ${current.source === "package" ? "shipped with this version" : "downloaded"}; ${plural(models, "model ID", "model IDs")}, last read from Anthropic's pricing page on ${newest}.`,
    ...describeProblem(current.problem),
    `Automatic updates: ${setting.automatic ? "on" : "off (`nilometer prices auto on` turns them on)"}. Last check: ${setting.lastCheckUtc === null ? "never" : formatInstant(setting.lastCheckUtc, timeZone)}.`,
    ...(unpriced.length === 0
      ? ["Every stored request has a price."]
      : [
          "Requests with no price, left out of the API list price amounts:",
          ...unpriced.map(
            (u) =>
              `  ${printable(u.model ?? "unknown model")}: ${plural(u.requests, "request", "requests")}, ${REASONS[u.reason] ?? u.reason}`,
          ),
        ]),
  ];
}
