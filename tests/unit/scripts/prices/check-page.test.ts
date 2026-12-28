/**
 * @file Tests for scripts/prices/check-page.ts, over the pricing page's two tables as published
 * 2026-12-27 (tests/fixtures/pricing/page.md; D-107).
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { type PriceRow, parsePriceTable } from "../../../../core/pricing/prices.js";
import {
  PageError,
  applyProposal,
  describeProposal,
  main,
  parseModel,
  parsePage,
  parseRate,
  propose,
} from "../../../../scripts/prices/check-page.js";
import { ROOT } from "../../core/metrics/helpers.js";

/** The page. */
const PAGE = readFileSync(join(ROOT, "tests/fixtures/pricing/page.md"), "utf8");

/** The committed price file. */
const FILE = readFileSync(join(ROOT, "core/pricing/prices.json"), "utf8");

/** Its rows. */
const ROWS = parsePriceTable(FILE, "prices.json").rows;

/** The day the tests read the page. */
const TODAY = "2027-01-05";

/**
 * Drops models from the committed rows.
 * @param ids - Model IDs to drop.
 * @returns The other rows.
 */
function without(...ids: string[]): PriceRow[] {
  return ROWS.filter((row) => !ids.includes(row.model_id));
}

describe("parsePage", () => {
  it("reads every model, with fast and over-threshold rates", () => {
    const models = parsePage(PAGE);
    expect(models).toHaveLength(23);
    expect(models.find((m) => m.id === "claude-opus-5-6")).toEqual({
      id: "claude-opus-5-6",
      rates: { input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.2 },
      fast: { input: 8, output: 40, cache_write_5m: 10, cache_write_1h: 16, cache_read: 0.4 },
      maxInput: null,
      longContext: null,
    });
    expect(models.find((m) => m.id === "claude-haiku-5-5")).toMatchObject({
      rates: { input: 0.1 },
      maxInput: 100000,
      longContext: { input: 0.5, output: 2.5, cache_read: 0.05 },
    });
  });

  it.each([
    ["a renamed column", PAGE.replace("Base input tokens", "Input tokens"), "expected one table"],
    ["a second copy of a table", `${PAGE}\n${PAGE}`, "found 2"],
    ["a missing cell", PAGE.replace("| $50 / MTok |", "|"), "5 cells, not 6"],
    [
      "a model listed twice",
      PAGE.replace("Claude Opus 5.5 |", "Claude Opus 5.6 |"),
      "listed twice",
    ],
    ["half a threshold", PAGE.replace(/^.*over 100,000.*\n/m, ""), "don't pair up"],
    [
      "a short table",
      PAGE.replace(/^\| Claude (Opus|Sonnet|Haiku|Mythos).*\n/gm, ""),
      "only 3 models",
    ],
  ])("refuses %s", (_name, page, message) => {
    expect(() => parsePage(page)).toThrow(PageError);
    expect(() => parsePage(page)).toThrow(message);
  });
});

describe("parseRate and parseModel", () => {
  it("reads a price with a footnote or a currency", () => {
    expect(parseRate("$0.20 / MTok<sup>1</sup>")).toBe(0.2);
    expect(parseRate("$16 USD / MTok")).toBe(16);
  });

  it.each(["Free", "$5 / KTok", "$1,000 / MTok", ""])("refuses the price %j", (cell) => {
    expect(() => parseRate(cell)).toThrow("not a price per million tokens");
  });

  it("reads names and the notes it knows", () => {
    expect(parseModel("Claude Opus 4 ([retired, except on X](u))").id).toBe("claude-opus-4");
    expect(parseModel("Claude Haiku 5.5 (for prompts over 100,000 tokens)")).toEqual({
      id: "claude-haiku-5-5",
      tier: "over",
      threshold: 100000,
    });
  });

  it("refuses a name or note it doesn't know, rather than guessing what it changes", () => {
    expect(() => parseModel("Claude Preview")).toThrow("not a model name");
    expect(() => parseModel("Claude Opus 7 (until March)")).toThrow("doesn't know how to read");
  });
});

describe("propose", () => {
  it("proposes nothing for the committed table: every row agrees with the page", () => {
    // Also an independent check of the hand-entered rates against the page.
    expect(propose(ROWS, parsePage(PAGE), TODAY)).toEqual({ added: [], changed: [] });
  });

  it("rebuilds a new model's committed row from the page alone", () => {
    const { added, changed } = propose(without("claude-opus-5-6"), parsePage(PAGE), TODAY);
    const committed = ROWS.find((row) => row.model_id === "claude-opus-5-6");
    expect(added).toEqual([{ ...committed, verified_on: TODAY }]);
    expect(changed).toEqual([]);
  });

  it("finds the October 2026 cut to Sonnet 5.5 cache reads the table had missed", () => {
    // The real case: the price fell on 2026-10-07 and stood wrong here until 2026-12-27.
    const stale = ROWS.filter(
      (row) => row.model_id !== "claude-sonnet-5-5" || row.effective_from === "0000-01-01",
    );
    expect(propose(stale, parsePage(PAGE), TODAY).changed).toEqual([
      expect.objectContaining({
        model_id: "claude-sonnet-5-5",
        effective_from: TODAY,
        cache_read: 0.1,
      }),
    ]);
  });

  it("covers every ID a model goes by, and notices fast and over-threshold changes", () => {
    const page = PAGE.replace(/(Claude Opus 4 .*)\$75/, "$1$70")
      .replace("| Claude Opus 5.6 | $8 USD", "| Claude Opus 5.6 | $9 USD")
      .replace("| $2.50 / MTok |\n| Claude Haiku 4.5", "| $3 / MTok |\n| Claude Haiku 4.5");
    expect(propose(ROWS, parsePage(page), TODAY).changed.map((row) => row.model_id)).toEqual([
      "claude-opus-5-6",
      "claude-opus-4-0",
      "claude-opus-4-20250514",
      "claude-haiku-5-5",
    ]);
  });
});

describe("applyProposal and main", () => {
  /**
   * Saves inputs for a run.
   * @param prices - The price file's text.
   * @returns Arguments for `main`.
   */
  function files(prices: string): [string, string, string] {
    const dir = mkdtempSync(join(tmpdir(), "aua-check-page-"));
    writeFileSync(join(dir, "page.md"), PAGE);
    writeFileSync(join(dir, "prices.json"), prices);
    return [join(dir, "page.md"), join(dir, "prices.json"), join(dir, "body.md")];
  }

  it("adds rows on top, keeps the rest exactly, and raises the revision", () => {
    const document = JSON.parse(FILE) as { revision: number; rows: PriceRow[] };
    const old = without("claude-opus-5-6", "claude-haiku-5-5");
    const text = JSON.stringify({
      ...document,
      rows: document.rows.filter((r) => old.some((o) => o.model_id === r.model_id)),
    });
    const [page, prices, body] = files(text);
    const printed: string[] = [];
    const deps = { today: TODAY, print: (line: string) => printed.push(line) };
    expect(main([page, prices, body], deps)).toBe(0);
    expect(printed).toEqual(["Proposed 2 rows: claude-opus-5-6, claude-haiku-5-5"]);
    const next = JSON.parse(readFileSync(prices, "utf8")) as typeof document;
    expect(next.revision).toBe(document.revision + 1);
    expect(next.rows.slice(2)).toEqual((JSON.parse(text) as typeof document).rows);
    expect(parsePriceTable(readFileSync(prices, "utf8"), "p").rows).toHaveLength(old.length + 2);
    const described = readFileSync(body, "utf8");
    expect(described).toContain("fast mode $8 / $40");
    expect(described).toContain("over 100000 prompt tokens $0.5 / $2.5");
    // Run again on its own result: nothing left to propose, so the daily run is quiet.
    expect(main([page, prices, body], deps)).toBe(0);
    expect(printed[1]).toBe("23 models on the page, all priced as the table has them.");
  });

  it("tells the reviewer to find a changed price's real date", () => {
    const row = ROWS[0] as PriceRow;
    const body = describeProposal({ added: [], changed: [{ ...row, effective_from: TODAY }] });
    expect(body).toContain("release notes");
    expect(body).not.toContain("New models");
    // The same model and day twice is ambiguous, so the file is refused before it can be proposed.
    expect(() => applyProposal(FILE, { added: [row], changed: [] })).toThrow("repeats");
  });

  it("explains itself without its arguments", () => {
    const printed: string[] = [];
    expect(main([], { today: TODAY, print: (line) => printed.push(line) })).toBe(1);
    expect(printed[0]).toContain("Usage");
  });
});
