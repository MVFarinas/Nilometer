/**
 * @file Unit tests for viewer/html-delta.ts, the "Where it went" tab's river (step M36, D-120). The
 * data is hand-built, and every expected place is worked out beside the assertion.
 */
import { describe, expect, it } from "vitest";

import type { HtmlReportData, OverviewRange } from "../../../viewer/html-contract.js";
import {
  DELTA_LABELS,
  DELTA_SCRIPT,
  type Stream,
  courses,
  foldRest,
  renderDelta,
  shareText,
  shortNames,
} from "../../../viewer/html-delta.js";
import { overviewRanges } from "./overview-fixture.js";

/** What the logs cover. */
const LOGS = { from: "2026-09-07T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" };

/** 1,000 tokens: 600 and 400 by model; 750, 250 and none by repository; 900 and 100 by machine. */
const USED: Partial<OverviewRange> = {
  logsSpan: LOGS,
  usage: { requests: 10, outputTokens: 1000 },
  models: [
    { model: "claude-opus-5-6", requests: 6, outputTokens: 600, events: [1, 2] },
    { model: "other-model", requests: 4, outputTokens: 400, events: [3] },
  ],
  repos: [
    {
      repository: "/home/example/alpha",
      kind: "repo",
      requests: 7,
      outputTokens: 750,
      events: [1, 3],
    },
    {
      repository: "/home/example/gone",
      kind: "missing",
      requests: 2,
      outputTokens: 250,
      events: [2],
    },
    { repository: null, kind: "unresolved", requests: 1, outputTokens: 0, events: [4] },
  ],
  machines: [
    { label: "laptop", isThisMachine: true, requests: 9, outputTokens: 900, events: [1, 2] },
    { label: "desktop", isThisMachine: false, requests: 1, outputTokens: 100, events: [3] },
  ],
};

/**
 * Renders the tab's upper part and cuts out one section of the widest range.
 * @param id - `nm-usage`, `nm-delta` or `nm-by-machine`.
 * @param range - What the range holds.
 * @param combining - Whether machines are combined.
 * @returns The section; "" when the page has none.
 */
function part(id: string, range: Partial<OverviewRange> = USED, combining = true): string {
  const html = renderDelta({
    timeZone: "UTC",
    home: "/home/example",
    combining,
    overview: overviewRanges({}, { all: range }),
    // The tab's upper part reads nothing else, so the rest is left out rather than invented.
  } as unknown as HtmlReportData);
  const start = html.indexOf(`id="${id}-all"`);
  return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start));
}

/**
 * Builds a stream.
 * @param tokens - Its tokens, also its one request's raw line.
 * @returns The stream.
 */
function stream(tokens: number): Stream {
  const name = `s${String(tokens)}`;
  return { name, full: name, tokens, requests: 1, events: [tokens], pale: false };
}

describe("shareText", () => {
  it("never shows something as 0%", () => {
    expect([shareText(1, 2), shareText(0, 5), shareText(1, 5000)]).toEqual([
      "50%",
      "0%",
      "under 0.1%",
    ]);
  });
});

describe("foldRest", () => {
  /**
   * Names the folded streams.
   * @param count - How many.
   * @returns The name.
   */
  const rest = (count: number): string => `${String(count)} more`;

  it("folds what is past the most into one stream that holds all of their requests", () => {
    const folded = foldRest([9, 5, 3, 2].map(stream), 2, rest);
    expect(folded.map((s) => [s.name, s.tokens, s.requests, s.events])).toEqual([
      ["s9", 9, 1, [9]],
      ["s5", 5, 1, [5]],
      ["2 more", 5, 2, [2, 3]],
    ]);
  });

  it("names the last one rather than folding it alone", () => {
    expect(foldRest([9, 5, 3].map(stream), 2, rest).map((s) => s.name)).toEqual(["s9", "s5", "s3"]);
  });
});

describe("courses", () => {
  it("gives each stream room for its label, and joins them edge to edge in the river", () => {
    // Of a 150 px river: 90, 60 and 0. Slots 98, 68 and 30 are 196; at 226, 10 more each: 108, 78, 40.
    const placed = courses([600, 400, 0], 1000, 226);
    expect(placed.map((c) => c.middle)).toEqual([54, 147, 206]);
    expect(placed.map((c) => c.width)).toEqual([90, 60, 0]);
    // The river is centered: (226 - 150) / 2 = 38.
    expect(placed.map((c) => c.joins)).toEqual([38, 128, 188]);
  });
});

describe("shortNames", () => {
  it("shows the folder's name, or the whole path where two folders share one", () => {
    expect(
      shortNames(["~/Projects/alpha", "~/a/web", "~/b/web/", "C:\\work\\site", "unknown (none)"]),
    ).toEqual(["alpha", "~/a/web", "~/b/web/", "site", "unknown (none)"]);
  });
});

describe("the numbers", () => {
  it("states the total, the largest of each and this machine's part", () => {
    const summary = part("nm-usage");
    const big = [...summary.matchAll(/<p class="nm-big">([^<]*)<\/p>/g)].map((m) => m[1]);
    expect(big).toEqual(["1,000", "60%", "75%", "90%"]);
    const under = [...summary.matchAll(/<p class="nm-under">([^<]*)<\/p>/g)].map((m) => m[1]);
    expect(under).toEqual([
      "from 10 Claude Code requests",
      "claude-opus-5-6",
      "alpha",
      "of 2 machines with requests",
    ]);
    expect(summary).toContain(`data-events="1 2 3 4" data-label="${DELTA_LABELS.output}"`);
    expect(summary).toContain("Covers: session logs 2026-09-07 00:00 to 2026-10-05 00:00 (UTC)");
  });

  it("counts repositories instead where machines aren't combined", () => {
    const summary = part("nm-usage", { ...USED, machines: [] }, false);
    expect(summary).toContain(`<h3>${DELTA_LABELS.repos}</h3><p class="nm-big">3</p>`);
    expect(summary).not.toContain(DELTA_LABELS.recordedHere);
  });

  it("tells no output from no logs", () => {
    const none = part("nm-usage", { logsSpan: LOGS }, false);
    expect(none).toContain('<p class="nm-big">0</p>');
    expect(none).toContain(DELTA_LABELS.noOutput);
    for (const combining of [true, false]) {
      expect(part("nm-usage", {}, combining)).not.toContain('<p class="nm-big">');
    }
    expect(part("nm-usage", {})).toContain(DELTA_LABELS.noLogs);
  });
});

describe("the river", () => {
  it("answers a press in words, with the requests behind the stream", () => {
    const river = part("nm-delta");
    expect(river).toContain(
      'data-events="1 2" data-tip aria-label="opus-5-6: 60%" data-about="claude-opus-5-6: 600 output tokens, 60% of the range&#39;s, from 6 requests."',
    );
    expect(river).toContain('data-events="1 3" data-tip aria-label="alpha: 75%"');
    expect(river).toContain("~/gone (directory no longer exists): 250 output tokens, 25%");
  });

  it("draws a stream for each label, a gone folder's pale, over one river", () => {
    const river = part("nm-delta");
    const ids = [...river.matchAll(/data-stream="([^"]+)"/g)].map((m) => m[1] as string);
    expect(ids).toHaveLength(5);
    for (const id of ids) {
      expect(river).toContain(`class="nm-bank" id="${id}"`);
    }
    expect(river.match(/nm-pale/g)).toHaveLength(1);
    // Repositories need 120.5 + 45.5 + 30 = 196 px, models 98 + 68; at least 150 + 60 = 210.
    expect(river).toContain('viewBox="0 0 1000 210"');
    expect(river).toContain('y="30" width="182" height="150"');
    // 90 px wide, joining from the river's top: 30 to 120. Slots 98 + 22 and 68 + 22, so the
    // middle is 60 and the outer end runs from 15 to 105.
    expect(river).toContain('d="M0 15.0 C190 15.0 190 30.0 380 30.0 L380 120.0 C190 120.0');
  });

  it("escapes a hostile name wherever it's written, and keeps the page ASCII (D-050, D-063)", () => {
    const models = [
      { model: '<b a="1">\ncaf\u00e9', requests: 1, outputTokens: 1000, events: [1] },
    ];
    const river = part("nm-delta", { ...USED, models });
    expect(river).toContain("<span>&lt;b a=&quot;1&quot;&gt;\\ncaf&#xe9;</span>");
    expect(river).not.toContain("<b a=");
    expect(river).toMatch(/^[\n\x20-\x7e]*$/);
  });

  it("folds a long list, and says when there is nothing to draw", () => {
    const repos = Array.from({ length: 12 }, (_, i) => ({
      repository: `/home/example/r${String(i)}`,
      kind: "repo",
      requests: 1,
      outputTokens: 100 - i,
      events: [i],
    }));
    expect(part("nm-delta", { ...USED, repos })).toContain("<span>4 more</span>");
    // Seven models, one past what is folded only from two over: five named, two together.
    const models = repos.slice(0, 7).map((r, i) => ({ ...r, model: `m${String(i)}` }));
    expect(part("nm-delta", { ...USED, models })).toContain("<span>2 more models</span>");
    expect(part("nm-delta", { logsSpan: LOGS })).toContain(DELTA_LABELS.noOutput);
    expect(part("nm-delta", {})).toContain(DELTA_LABELS.noLogs);
    expect(DELTA_SCRIPT).toContain("label.click()");
  });
});

describe("the machines", () => {
  it("lists each one's tokens and part, with its requests", () => {
    const machines = part("nm-by-machine");
    expect(machines).toContain(
      'data-events="1 2" data-label="laptop (this machine)"><span>laptop (this machine)</span><b>900 (90%)</b><i class="nm-wide" style="width:90%">',
    );
    expect(machines).toContain('data-events="3" data-label="desktop"');
  });

  it("is left out without any, and shows no part of nothing", () => {
    expect(part("nm-by-machine", { ...USED, machines: [] }, false)).toBe("");
    const idle = (USED.machines ?? []).map((m) => ({ ...m, outputTokens: 0 }));
    const empty = part("nm-by-machine", {
      ...USED,
      usage: { requests: 10, outputTokens: 0 },
      machines: idle,
    });
    expect(empty).toContain('<b>0</b><i class="nm-wide" style="width:0%">');
  });
});
