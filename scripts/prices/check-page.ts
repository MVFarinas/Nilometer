/**
 * @file Compares the published price table with Anthropic's pricing page and proposes new rows (D-107).
 *
 * Run daily by the public repository's `prices` workflow, which opens a pull request from the result.
 * A person checks each number against the page before merging (D-005: sourced, never guessed), so
 * this only proposes. It reads the page's two rate tables strictly: anything it doesn't recognize
 * is an error, because a page read halfway would propose wrong rates that look right.
 */
import { readFileSync, writeFileSync } from "node:fs";

import {
  type PriceRow,
  type Rates,
  parsePriceTable,
  validatePriceTable,
} from "../../core/pricing/prices.js";

/** The page the rates are read from. */
export const PRICING_PAGE = "https://platform.claude.com/docs/en/about-claude/pricing";

/** Where Anthropic announces price changes, with their dates. */
const RELEASE_NOTES = "https://platform.claude.com/docs/en/release-notes/overview";

/** Column headers of the page's model table, in order. A change means the page needs a person. */
const MODEL_HEADER = [
  "Model",
  "Base input tokens",
  "5m cache writes",
  "1h cache writes",
  "Cache hits and refreshes",
  "Output tokens",
];

/** Column headers of the fast mode table. */
const FAST_HEADER = ["Model", "Input", "Output"];

/** Fewest models a complete page lists; fewer means the table was cut short. */
const MIN_MODELS = 10;

/** One model as the page prices it. */
export interface PageModel {
  /** Model ID built from the page's name, e.g. `claude-opus-5-6`. The page itself gives no IDs. */
  readonly id: string;
  /** Standard rates. */
  readonly rates: Rates;
  /** Fast mode rates, or null when the page lists none. */
  readonly fast: Rates | null;
  /** Largest prompt at the standard rates, or null when the page gives no threshold. */
  readonly maxInput: number | null;
  /** Rates past that threshold, or null. */
  readonly longContext: Rates | null;
}

/** The page couldn't be read as expected. */
export class PageError extends Error {
  /**
   * Creates the error.
   * @param message - What wasn't recognized.
   */
  constructor(message: string) {
    super(message);
    this.name = "PageError";
  }
}

/**
 * Finds a Markdown table by its header and returns its body rows.
 * @param page - The page's Markdown.
 * @param header - Expected column headers.
 * @returns Cells per row, trimmed.
 * @throws {PageError} If there isn't exactly one such table, or a row has another number of cells.
 */
function tableRows(page: string, header: readonly string[]): string[][] {
  const lines = page.split(/\r?\n/);
  /**
   * Splits a table line into cells.
   * @param line - The line.
   * @returns Its cells.
   */
  const cells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
  const starts = lines.flatMap((line, i) =>
    line.trimStart().startsWith("|") && cells(line).join("|") === header.join("|") ? [i] : [],
  );
  const [start] = starts;
  if (start === undefined || starts.length > 1) {
    throw new PageError(
      `expected one table headed "${header.join(" | ")}", found ${starts.length}`,
    );
  }
  const rows: string[][] = [];
  // +2 skips the header and the |---| line under it.
  for (const line of lines.slice(start + 2)) {
    if (!line.trimStart().startsWith("|")) {
      break;
    }
    const row = cells(line);
    if (row.length !== header.length) {
      throw new PageError(`a row has ${row.length} cells, not ${header.length}: ${line}`);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Reads a rate cell.
 * @param cell - The cell's text.
 * @returns USD per million tokens.
 * @throws {PageError} If it isn't a price per million tokens.
 * @example parseRate("$0.20 / MTok<sup>1</sup>") // 0.2
 */
export function parseRate(cell: string): number {
  // Footnote marks sit against the price, so they go before the number is read.
  const text = cell.replace(/<sup>[^<]*<\/sup>/g, "").trim();
  const match = /^\$(\d+(?:\.\d+)?)(?: USD)? \/ MTok$/.exec(text);
  if (match?.[1] === undefined) {
    throw new PageError(`not a price per million tokens: "${cell}"`);
  }
  return Number(match[1]);
}

/**
 * Reads a model cell.
 * @param cell - The cell's text.
 * @returns The model ID, and which side of a prompt-length threshold the row prices, if any.
 * @throws {PageError} If the name or its note isn't one this knows how to read.
 * @example parseModel("Claude Haiku 5.5 (for prompts over 100,000 tokens)")
 * // { id: "claude-haiku-5-5", tier: "over", threshold: 100000 }
 */
export function parseModel(cell: string): {
  id: string;
  tier: "all" | "up to" | "over";
  threshold: number | null;
} {
  const match = /^(Claude [A-Z][a-z]+ \d+(?:\.\d+)?)(?: \((.*)\))?$/.exec(cell);
  if (match?.[1] === undefined) {
    throw new PageError(`not a model name: "${cell}"`);
  }
  const id = match[1].toLowerCase().replace(/[ .]/g, "-");
  const note = match[2];
  // Notes about who can use a model say nothing about its price.
  if (note === undefined || /^\[(limited availability|retired\b)/.test(note)) {
    return { id, tier: "all", threshold: null };
  }
  const tier = /^for prompts (up to|over) ([\d,]+) tokens$/.exec(note);
  if (tier?.[2] === undefined) {
    throw new PageError(`a note this doesn't know how to read: "${cell}"`);
  }
  return {
    id,
    tier: tier[1] === "over" ? "over" : "up to",
    threshold: Number(tier[2].replaceAll(",", "")),
  };
}

/**
 * Rounds away floating-point noise from multiplying a rate, e.g. 0.30000000000000004.
 * @param rate - USD per million tokens.
 * @returns The rate to six decimals.
 */
function clean(rate: number): number {
  return Number(rate.toFixed(6));
}

/**
 * Reads every model on the pricing page.
 * @param page - The page's Markdown.
 * @returns One entry per model, in the page's order.
 * @throws {PageError} If a table, name, note, or price isn't as expected, or models are missing.
 */
export function parsePage(page: string): PageModel[] {
  const fastRates = new Map(
    tableRows(page, FAST_HEADER).flatMap(([name = "", input = "", output = ""]) =>
      // The batch and tool tables have other headers, so only fast mode rows are here.
      [[parseModel(name).id, { input: parseRate(input), output: parseRate(output) }] as const],
    ),
  );
  const standard = new Map<string, { rates: Rates; maxInput: number | null }>();
  const over = new Map<string, { rates: Rates; threshold: number | null }>();
  for (const [name = "", input = "", w5 = "", w1 = "", read = "", output = ""] of tableRows(
    page,
    MODEL_HEADER,
  )) {
    const { id, tier, threshold } = parseModel(name);
    const rates: Rates = {
      input: parseRate(input),
      output: parseRate(output),
      cache_write_5m: parseRate(w5),
      cache_write_1h: parseRate(w1),
      cache_read: parseRate(read),
    };
    if ((tier === "over" ? over : standard).has(id)) {
      throw new PageError(`${id} is listed twice`);
    }
    if (tier === "over") {
      over.set(id, { rates, threshold });
    } else {
      standard.set(id, { rates, maxInput: threshold });
    }
  }
  if (standard.size < MIN_MODELS) {
    throw new PageError(`only ${standard.size} models found; the page may have been cut short`);
  }
  // A threshold needs both halves, and the same number in each.
  for (const id of new Set([...standard.keys(), ...over.keys()])) {
    if ((standard.get(id)?.maxInput ?? null) !== (over.get(id)?.threshold ?? null)) {
      throw new PageError(`${id}'s rates by prompt length don't pair up`);
    }
  }
  return [...standard].map(([id, { rates, maxInput }]) => {
    const fast = fastRates.get(id);
    return {
      id,
      rates,
      // The page gives fast input and output, and says the caching multipliers apply on top.
      fast:
        fast === undefined
          ? null
          : {
              ...fast,
              cache_write_5m: clean((rates.cache_write_5m / rates.input) * fast.input),
              cache_write_1h: clean((rates.cache_write_1h / rates.input) * fast.input),
              cache_read: clean((rates.cache_read / rates.input) * fast.input),
            },
      maxInput,
      longContext: over.get(id)?.rates ?? null,
    };
  });
}

/**
 * Finds the table's rows for a model on the page, under every ID it goes by.
 * @param rows - The table's rows.
 * @param id - ID built from the page's name.
 * @returns The latest row per matching ID: the ID itself, its `-0` alias (Opus 4 is
 *   `claude-opus-4-0`), and its dated snapshots.
 */
function rowsFor(rows: readonly PriceRow[], id: string): PriceRow[] {
  const latest = new Map<string, PriceRow>();
  for (const row of rows) {
    const rest = row.model_id.startsWith(id) ? row.model_id.slice(id.length) : null;
    if (rest === null || !/^(-0|-\d{8})?$/.test(rest)) {
      continue;
    }
    const seen = latest.get(row.model_id);
    if (seen === undefined || seen.effective_from < row.effective_from) {
      latest.set(row.model_id, row);
    }
  }
  return [...latest.values()];
}

/**
 * Compares two sets of rates.
 * @param a - Rates, or null.
 * @param b - Rates, or null.
 * @returns True when both are null or every rate is equal.
 */
function sameRates(a: Rates | null, b: Rates | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.input === b.input &&
    a.output === b.output &&
    a.cache_write_5m === b.cache_write_5m &&
    a.cache_write_1h === b.cache_write_1h &&
    a.cache_read === b.cache_read
  );
}

/** What the page has that the table doesn't. */
export interface Proposal {
  /** Rows for models the table doesn't know. */
  readonly added: readonly PriceRow[];
  /** Rows for models whose rates differ from the table's latest, dated today. */
  readonly changed: readonly PriceRow[];
}

/**
 * Compares the page with the table.
 * @param rows - The table's rows.
 * @param models - The page's models.
 * @param today - UTC day the page was read, `YYYY-MM-DD`.
 * @returns Proposed rows. A model missing from the page proposes nothing: its past requests keep
 *   their price. Neither does a fast rate the page no longer lists.
 */
export function propose(
  rows: readonly PriceRow[],
  models: readonly PageModel[],
  today: string,
): Proposal {
  const added: PriceRow[] = [];
  const changed: PriceRow[] = [];
  for (const model of models) {
    /**
     * Builds a row at the page's rates.
     * @param modelId - The ID it prices.
     * @param effectiveFrom - The day it takes effect.
     * @param fast - Fast rates to record.
     * @returns The row.
     */
    const row = (modelId: string, effectiveFrom: string, fast: Rates | null): PriceRow => ({
      model_id: modelId,
      effective_from: effectiveFrom,
      ...model.rates,
      fast,
      standard_rate_max_input_tokens: model.maxInput,
      long_context: model.longContext,
      source_url: PRICING_PAGE,
      verified_on: today,
    });
    const known = rowsFor(rows, model.id);
    if (known.length === 0) {
      // Since release as far as can be verified (D-020): nothing earlier contradicts it.
      added.push(row(model.id, "0000-01-01", model.fast));
    }
    for (const old of known) {
      const same =
        sameRates(old, model.rates) &&
        (model.fast === null || sameRates(old.fast, model.fast)) &&
        // Older models carry a limit the page doesn't state (D-020), so only a published tier counts.
        (model.longContext === null ||
          (sameRates(old.long_context, model.longContext) &&
            old.standard_rate_max_input_tokens === model.maxInput));
      if (!same) {
        changed.push(row(old.model_id, today, model.fast ?? old.fast));
      }
    }
  }
  return { added, changed };
}

/**
 * Writes a row the way the file does: `long_context` only where it's set.
 * @param row - The row.
 * @returns The object to serialize.
 */
function fileRow(row: PriceRow): object {
  const { long_context: longContext, source_url: url, verified_on: verified, ...rest } = row;
  return {
    ...rest,
    ...(longContext === null ? {} : { long_context: longContext }),
    source_url: url,
    verified_on: verified,
  };
}

/**
 * Adds proposed rows to the price file and raises its revision.
 * @param text - The current file.
 * @param proposal - The proposed rows.
 * @returns The new file's text. Existing rows are kept exactly (D-005: a past row is never edited).
 * @throws {import("../../core/pricing/prices.js").PriceTableError} If the result isn't valid.
 */
export function applyProposal(text: string, proposal: Proposal): string {
  const document = JSON.parse(text) as { revision: number; rows: object[] };
  const next = {
    ...document,
    revision: document.revision + 1,
    rows: [...proposal.added, ...proposal.changed].map(fileRow).concat(document.rows),
  };
  // Checked here because the pull request has no other check: installs would refuse a bad file.
  validatePriceTable(next);
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * Writes the pull request's text: what to check, one line per row.
 * @param proposal - The proposed rows.
 * @returns Markdown.
 */
export function describeProposal(proposal: Proposal): string {
  /**
   * Describes one row's rates.
   * @param row - The row.
   * @returns A Markdown list item.
   */
  const item = (row: PriceRow): string =>
    `- [ ] \`${row.model_id}\`: input $${row.input}, output $${row.output}, cache writes $${row.cache_write_5m} (5 minutes) and $${row.cache_write_1h} (1 hour), cache reads $${row.cache_read}` +
    (row.fast === null ? "" : `; fast mode $${row.fast.input} / $${row.fast.output}`) +
    (row.long_context === null
      ? ""
      : `; over ${String(row.standard_rate_max_input_tokens)} prompt tokens $${row.long_context.input} / $${row.long_context.output}`);
  return [
    `Proposed from [Anthropic's pricing page](${PRICING_PAGE}). Merging publishes these prices to every install that downloads them, so check each number against the page first.`,
    ...(proposal.added.length === 0
      ? []
      : [
          "",
          "**New models.** The page gives names, not IDs, so also check that each ID is the one Claude Code logs.",
          "",
          ...proposal.added.map(item),
        ]),
    ...(proposal.changed.length === 0
      ? []
      : [
          "",
          `**Changed prices.** effective_from is the day this check saw the change. Replace it with the date [Anthropic's release notes](${RELEASE_NOTES}) give.`,
          "",
          ...proposal.changed.map(item),
        ]),
    "",
  ].join("\n");
}

/** What {@link main} needs. */
export interface CheckDeps {
  /** Today's UTC day, `YYYY-MM-DD`. */
  readonly today: string;
  /** Writes a line to output. */
  readonly print: (line: string) => void;
}

/**
 * Checks a saved copy of the page against a price file, and updates the file when the page has more.
 * @param args - `<page.md> <prices.json> <body.md>`: the page, the file to update, and where to
 *   write the pull request's text.
 * @param deps - Date and output.
 * @returns 0 when it finished, whether or not anything was proposed; 1 when the arguments are wrong.
 * @throws {PageError} If the page can't be read as expected, so the workflow run fails visibly.
 * @throws {import("../../core/pricing/prices.js").PriceTableError} If the price file isn't valid.
 */
export function main(args: readonly string[], deps: CheckDeps): number {
  const [pagePath, pricesPath, bodyPath] = args;
  if (pagePath === undefined || pricesPath === undefined || bodyPath === undefined) {
    deps.print("Usage: check-page <page.md> <prices.json> <body.md>");
    return 1;
  }
  const text = readFileSync(pricesPath, "utf8");
  const models = parsePage(readFileSync(pagePath, "utf8"));
  const proposal = propose(parsePriceTable(text, pricesPath).rows, models, deps.today);
  const count = proposal.added.length + proposal.changed.length;
  if (count === 0) {
    deps.print(`${models.length} models on the page, all priced as the table has them.`);
    return 0;
  }
  writeFileSync(pricesPath, applyProposal(text, proposal));
  writeFileSync(bodyPath, describeProposal(proposal));
  deps.print(
    `Proposed ${count} rows: ${[...proposal.added, ...proposal.changed].map((r) => r.model_id).join(", ")}`,
  );
  return 0;
}
