# Decisions

**This file is an ADR log:** numbered, dated decisions, each with the options that were rejected. Entries are never edited to reverse them. A later entry supersedes an earlier one, in writing.

[`README.md`](README.md) remains the specification. Where a decision here changes something the README says, the entry's **Consequences** line names the change.

Most entries below come from studying five existing Claude usage tools (2026-09-12): [ccusage](https://github.com/ccusage/ccusage), [Claude-Code-Usage-Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor), [phuryn/claude-usage](https://github.com/phuryn/claude-usage), [jimdawdy-hub/claude-usage-tracker](https://github.com/jimdawdy-hub/claude-usage-tracker), and [haasonsaas/claude-usage-tracker](https://github.com/haasonsaas/claude-usage-tracker). References like `ccusage#888` are issue or PR numbers in those repos.

**Observations** in this file describe outside state that can change, such as a log format or a tool's behavior. Each carries an as-of date. Re-verify them before relying on them.

**Numbering:** D-032 to D-042 were reserved for decisions a plan for live usage display needed. That plan is on hold (D-031), so those numbers are unused. Entries are in the order they were written, which isn't always numeric.

---

## D-001: Dedup key is `(sessionId, message.id)`, and the largest record wins (2026-09-12)

- **Status:** accepted. Supersedes the "deduplicate by `requestId`" wording in the README and CLAUDE.md.
- **Context:** Claude Code writes one API response as several JSONL lines. The lines are cumulative streaming snapshots that share `message.id` and `requestId`; the last one carries the final `output_tokens`. *Observed on a real log set (2026-09-12):* 70% of response keys span multiple lines. With no dedup, output tokens came out 2.5× too high. Keeping the first line undercounted by 1.4%. Separately, `/btw` sidechain replays reuse a `message.id` under a new `requestId` (ccusage#913), and gateways reuse message IDs across sessions (ccusage#1635).
- **Options:**
  - (a) No dedup, as haasonsaas does. Rejected: 2.5× overcount.
  - (b) Key on `requestId` alone. Rejected: `/btw` replays get counted twice.
  - (c) Key on `message.id` alone, first insert wins, as phuryn and jimdawdy do. Rejected: it locks in a partial snapshot when a scan lands mid-stream (phuryn#86, Monitor#158).
  - (d) Last line read wins. Rejected: read order isn't write order once a session spans files.
  - (e) Key on `(sessionId, message.id)`, where the winner has the largest `output_tokens`, then the non-sidechain copy, then the latest line.
- **Decision:** (e).
  - When `message.id` is missing, fall back to `(sessionId, requestId)`.
  - When both are missing, the row is **unkeyed**: counted as-is, and reported in the ingest report. Never invent a key (haasonsaas used `Date.now()`).
  - The winner is chosen in a SQL view over the raw lines (D-002), not at insert time.
- **Consequences:**
  - The README's "How it works" and CLAUDE.md's ingestion rule are updated to this key.
  - Test fixtures must include streamed snapshots with different output counts, a `/btw` replay, a missing `message.id`, and a missing `requestId`.
  - *Observed (2026-09-12):* subagent transcripts under `<session>/subagents/` carry the parent's `sessionId` and `isSidechain: true`, so session scoping keeps them together.

## D-002: Store every raw line; derive everything else in views (2026-09-12)

- **Status:** accepted
- **Context:** Every studied tool keeps only parsed fields. A parsing mistake then stays in the data forever, and a format change can't be re-ingested. ccusage re-reads the logs on each run instead, but Claude Code deletes them after 30 days.
- **Options:**
  - (a) Keep parsed columns only, as phuryn and jimdawdy do.
  - (b) Upsert a winning row at insert time, as Monitor PR #237 does.
  - (c) Keep no store and re-read the logs each run, as ccusage does.
  - (d) An append-only `raw_lines` table holding the exact bytes, source path, byte offset, and content hash. Parsed columns and dedup winners are views, or tables rebuilt entirely from `raw_lines`.
- **Decision:** (d). A rebuild never deletes the database (phuryn#138 wiped a user's history this way). It drops and re-derives the tables built from `raw_lines`.
- **Consequences:**
  - The database is larger than the parsed data alone.
  - Re-runnability can be proven by fingerprinting the derived tables before and after a rebuild.
  - Lines unique on `(source_path, content_hash)` make a repeated ingest a no-op.

## D-003: Incremental ingest by byte offset of the last complete line (2026-09-12)

- **Status:** accepted
- **Context:** phuryn records a *line count* per file. A half-written last line fails to parse, still gets counted, and is then skipped forever once it's complete. That turn is lost with no trace. Full re-reads are simple but slow on multi-GB log directories (ccusage#821), and single files can exceed V8's max string length (ccusage#1151).
- **Options:**
  - (a) Re-read everything each run.
  - (b) Line count plus mtime, as phuryn does.
  - (c) Byte offset of the last `\n`, plus file size and inode.
- **Decision:** (c).
  - Read line by line from the stored offset. A trailing fragment with no newline is left for the next run.
  - If a file shrank or its inode changed, re-read it from byte 0; D-002 makes that safe.
  - A `--full` rescan exists for proving idempotency.
- **Consequences:** a file rewritten in place to the same size and inode goes unnoticed until a `--full` run. That's accepted.

## D-004: Limit hits come from structured log fields, not message text (2026-09-12)

- **Status:** accepted
- **Context:** The README assumed interruptions only exist from `init` onward, via `used_percentage` reaching 100. But Claude Code also writes a synthetic assistant line into the session log when a limit stops a turn. *Observed (2026-09-12, Claude Code 2.1.214):* the line has `model: "<synthetic>"`, `isApiErrorMessage: true`, `error: "rate_limit"`, `apiErrorStatus: 429`, zero usage, and text like "You've hit your session limit · resets 6:10am (<timezone>)". Monitor matches the older wording "5-hour limit reached" and substrings like "rate"/"limit", which misses the current wording and misclassifies other messages (Monitor#151). The same log set had ten other `<synthetic>` error lines (overloaded, network, sleep), all with `error: "server_error"`.
- **Options:**
  - (a) Status line `used_percentage >= 100` only. This delays the metric until `init`.
  - (b) Substring match on message text, as Monitor does.
  - (c) The structured `error == "rate_limit"` field as the event, with `used_percentage >= 100` as a second source from `init` on.
- **Decision:** (c).
  - **Window type and reset time** (5-hour vs weekly, "resets 6:10am") exist only in the text. They are parsed best-effort. A line whose text doesn't parse still counts as a limit hit, with window and reset recorded as **unknown**. **Superseded in part 2026-09-24 ([D-067](decisions.md)):** from Claude Code 2.1.281 on, the line also carries them as structured `quotaLimits` fields, which are preferred; the text parse remains the fallback for older lines.
  - **Other `<synthetic>` lines** are kept as events but aren't API requests. They are excluded from token sums and from the "Claude Code made a request" signal used by unattributed usage.
- **Consequences:**
  - Rate-limit interruptions, mid-task interruptions, and sessions not resumed can be backfilled from existing logs. Elapsed lockout time is backfillable only where the reset time parsed.
  - The README's History section and interruptions row are updated.
  - Headroom, peak usage, and unattributed usage still start at `init`.
  - The `error` field's values are an observation. Fixtures pin them, and an unrecognized `error` value goes to the ingest report.

## D-005: Pricing is a dated, hand-verified table in the repo; unknown models are unpriced (2026-09-12)

- **Status:** accepted
- **Context:** Every studied tool has been mispriced in public.
  - **Wrong or stale rates:** Opus at 3× the current rate (jimdawdy 2497b8c, Monitor#182, Monitor#241).
  - **Fuzzy matching:** 5× overcharges (ccusage#934). A new model priced as its family's previous one (phuryn#175).
  - **Cache writes:** 1h writes priced as 5m (phuryn#162 measured a 49% undercount of cache-write cost).
  - **Unpriced models:** silently shown as $0 (haasonsaas, phuryn#21).
  - **No history:** none of them has effective-dated Claude prices. ccusage fetches LiteLLM's current rates, so old requests get today's prices.
- **Options:**
  - (a) Fetch LiteLLM at runtime, as ccusage does. Not re-runnable, no dates.
  - (b) Embed a LiteLLM snapshot. No history.
  - (c) Hardcoded dicts, as phuryn does. They drifted across four copies.
  - (d) One table re-priced retroactively on each version bump, as jimdawdy does. Breaks "price at the rate in effect on the request's date".
  - (e) A committed table of rows keyed by `(model_id, effective_from)`. Each row has an explicit rate per token type, a source URL, and a `verified_on` date.
- **Decision:** (e).
  - **Token types:** input, output, 5-minute cache write, 1-hour cache write, and cache read are separate columns, not derived from multipliers.
  - **Models:** matched on the exact model ID only.
  - **Unknown models:** a request with no matching row is **unpriced**. It is excluded from cost totals, and the output shows the unpriced token count. It is never $0 and never a family fallback.
  - **Premium pricing:** long-context and `usage.speed == "fast"` pricing are applied only when a verified row defines them.
- **Consequences:**
  - Adding a model is a manual, sourced step (see the `pricing-table` skill).
  - Our historical costs will differ from ccusage wherever prices changed, which is expected. Verification (D-011) compares within a single price period.

## D-006: Cost is computed at query time, never stored at ingest (2026-09-12)

- **Status:** accepted
- **Context:** jimdawdy's sync agent stored costs computed with stale prices, and the one-time repricing never reached them. phuryn computes cost in browser JS, apart from its SQL.
- **Options:**
  - (a) Store a cost column at ingest.
  - (b) A SQL view joining deduplicated requests to the price row in effect on each request's timestamp.
- **Decision:** (b). Correcting a price row corrects every number that depends on it.
- **Consequences:** all cost logic lives in one view, which the verification suite tests directly.

## D-007: Model and time are per request, never per session (2026-09-12)

- **Status:** accepted
- **Context:** jimdawdy and phuryn label each session with one model (its most frequent, or its first) and bucket the whole session at its start time. Mixed-model sessions are then misattributed (phuryn#160, #165, #173), and sessions spanning midnight or a month boundary land in the wrong bucket. Timezone handling broke in every tool: UTC days compared against local bounds (phuryn#151), local days beside UTC hours (haasonsaas), and invalid timezones silently falling back (ccusage).
- **Options:**
  - (a) Session-level labels.
  - (b) Per-request model and timestamp. Timestamps are stored in UTC and bucketed in SQL with the machine's local timezone, whose name is printed in the output.
- **Decision:** (b). A timestamp that doesn't parse is stored raw and reported, never dropped (ccusage drops non-standard lengths).
- **Consequences:** SQLite's `localtime` only knows the machine's zone. Choosing a different display zone needs an ADR.

## D-008: The status line hook appends to a spool file and never fails (2026-09-12)

- **Status:** accepted
- **Context:** Monitor overwrites one `latest.json`, so it has no history. It writes `null` over good data when `rate_limits` is absent, and discards `session_id`, `transcript_path`, and `cost`. Its hook also replaces the user's status line; installation is manual, with no backup and no wrapping. Payload quirks it has hit:
  - `used_percentage` sometimes carries the `resets_at` epoch (Claude Code bug #52326, per Monitor)
  - NaN/Infinity values
  - a stale capture displayed as current

  The hook runs on every turn, possibly in several sessions at once.
- **Options:**
  - (a) Overwrite a latest-state file, as Monitor does.
  - (b) Write to SQLite directly from the hook. That contends for locks across concurrent sessions, and a hook failure would break the status line.
  - (c) Append one line per payload to a spool JSONL file, and ingest the spool into SQLite with the logs.
- **Decision:** (c).
  - **Line contents:** the full raw payload plus a capture timestamp.
  - **Order of work:** pass through the wrapped command's output first, then append.
  - **Errors:** catch everything and exit 0.
  - **Validation happens at ingest.** Out-of-range or non-finite values are stored raw and flagged invalid, not clamped. Monitor clamps values up to 101 down to 100. **Range corrected 2026-09-24 ([D-068](decisions.md)):** above 100 is in range for plan windows too; only negative values are.
- **Consequences:**
  - Status line readings reach the database at the next ingest, not instantly. The README has no live updating, so this costs nothing.
  - The spool is append-only; ingest records its byte offset like any log (D-003).

## D-009: Subscription state comes only from the status line payload (2026-09-12)

- **Status:** accepted
- **Context:** Other tools get limits without the payload, and each method fails the Measurement Principles.
  - **Plan presets and P90 estimates** (Monitor): circular, since a block counts as a "hit" at 95% of any preset. Advertised as "95% accuracy", but that's just the threshold constant. Users saw 50% where Claude showed 98% (Monitor#212).
  - **Invented hours-per-week limits** (haasonsaas).
  - **A token-based estimate** that showed 100% against a real 58% (phuryn#149).
  - **Browser-cookie extraction** with TLS impersonation to call claude.ai's internal usage endpoint (jimdawdy).
  - **The OAuth usage endpoint** (phuryn PR #149).
- **Options:**
  - (a) Infer limits from tokens.
  - (b) Read the undocumented claude.ai or OAuth usage endpoints.
  - (c) Status line payload only.
- **Decision:** (c).
  - (a) produces guesses presented as observations, breaking principles 1 and 2.
  - (b) reads credentials, depends on an undocumented API, and needs the network.
- **Consequences:**
  - No headroom or percentage metrics before `init`.
  - We don't get what the claude.ai endpoint exposes and the payload doesn't. *Observed via jimdawdy's parser (2026-09-12):* per-model weekly windows (`seven_day_opus`, `seven_day_sonnet`) and extra-usage credits. That loss is accepted.

## D-010: Repository attribution uses `cwd` resolved through git (2026-09-12)

- **Status:** accepted (records the options behind the existing CLAUDE.md rule)
- **Context:**
  - ccusage decodes the project directory name, which is lossy and treats worktrees as separate projects.
  - phuryn and jimdawdy take the last two path segments of `cwd`.
  - haasonsaas hardcodes its author's home path.
  - phuryn has two open PRs just to fold worktrees back into their repo (#154, #179).
- **Options:**
  - (a) Encoded directory name.
  - (b) Path segments.
  - (c) Per-line `cwd` → `git -C <cwd> rev-parse --git-common-dir`, cached per distinct `cwd`, with a path fallback labeled "not a git repo" or "path no longer exists".
- **Decision:** (c). Attribution is per request, since `cwd` can change within a session.
- **Consequences:** ingest shells out to git once per distinct `cwd`, not once per line.

## D-011: Verify cost math against pinned ccusage on synthetic fixtures (2026-09-12)

- **Status:** accepted
- **Context:** The README names ccusage as the reference implementation. But ccusage has known divergences from Anthropic billing: it prices each token type above 200K separately, lacks `fallback_message` iterations (ccusage#1552), and has no dated prices. Its production CLI was rewritten in Rust (ccusage PR #977). The last TypeScript loader is at commit `a2ca34a5^`, in `apps/ccusage/src/adapter/claude/data-loader.ts`.
- **Options:**
  - (a) Match ccusage exactly, including its errors.
  - (b) Compare against ccusage within a single price period on synthetic fixtures, pinned and offline, with every known divergence listed as an expected delta.
- **Decision:** (b). Command shape, run against a fixture directory and never real logs:
  `CLAUDE_CONFIG_DIR=<fixtures> npx ccusage@20.0.20 claude daily --json --mode calculate --offline -z UTC --breakdown`
- **Consequences:** a mismatch means one of three things: a bug in our code, a new entry in the known-deltas list, or an ADR. It never means silently adjusting our numbers to match.

## D-012: No savings, verdicts, recommendations, or scores, even derived from real data (2026-09-12)

- **Status:** accepted
- **Context:** Features found in the studied tools:
  - **jimdawdy:** "Plan Savings", "API cheaper by", "Saving $X/mo", with the sign inverted between views (commit effabfe).
  - **haasonsaas:** "switch 30% of Opus to save", `efficiencyScore`, `successScore`, a model advisor, and budget alerts.
  - **Monitor:** a plan recommendation computed from session reconstruction that doesn't respect the 5-hour cap.

  All of them are counterfactuals or judgments.
- **Options:**
  - (a) Offer them clearly labeled.
  - (b) Don't build them. Show plan price and "observed tokens at API list price" side by side, and let the reader subtract.
- **Decision:** (b). Principle 3, and the README's non-goals.
- **Consequences:** the banned-phrase test (CLAUDE.md) adds *savings*, *cheaper by*, *verdict*, *recommend*, and *score* to its list.

## D-013: The project is named Nilometer (2026-09-13)

- **Status:** accepted. Resolves the open naming entry that step P7.3 was waiting on.
- **Context:** the name becomes the npm package, the command, the data directory, the environment variable, and the hook's ownership marker. Until now code and docs used the working name `ai-usage-analyzer`. The name shouldn't contain "Claude": the tool is third-party and may be published. It also shouldn't imply a judgment ("planfit", "saver"), which D-012 rules out for the output.
- **Options** (npm availability checked 2026-09-13):
  - (a) **Tidemark:** the line where water reached. Available, and the clearest.
  - (b) **Highwater:** a familiar image, but `highwater` is taken on npm.
  - (c) **Polevault:** a bar as the limit. It frames going over the limit as the goal, which leans toward judgment.
  - (d) **Meterline, Quotalog, Tapmeter:** descriptive, but without the vertical-marker image.
  - (e) **Nilometer:** ancient Egyptian columns that recorded the Nile's height each year, which was used to set that year's taxes. It records how high the level actually rose and uses the record to judge a cost, which is close to what this tool does.
- **Decision:** (e), chosen by the maintainer.
- **Consequences:**
  - **Package and command:** `nilometer`; `npm link` installs the command from a clone.
  - **Data directory:** `~/.local/share/nilometer`, overridden by `NILOMETER_HOME`. The cache is `~/.cache/nilometer`.
  - **Hook marker:** `# nilometer-hook`. No compatibility code reads the old marker or directory: the only install, on the maintainer's machine, was uninstalled with the old code, its data directory moved, and the hook installed again.
  - **Repository:** renamed to `Nilometer` by the maintainer the same day.

## D-014: SQLite library is `better-sqlite3` (2026-09-12)

- **Status:** superseded by [D-093](decisions.md) (2026-10-22): `node:sqlite`, for the npm package
- **Context:** The analysis lives in `.sql` files, so the Node database layer is thin: open, run migrations, prepare, iterate. The status line hook never touches the database (D-008), so library load time doesn't matter per turn.
- **Options:**
  - (a) `better-sqlite3`: mature, synchronous, prebuilt native binaries.
  - (b) Built-in `node:sqlite`: no dependency. On Node 22.11 it needs `--experimental-sqlite` and prints a warning (observed 2026-09-12). It's unflagged from Node 22.13/23.4, but only reached release candidate in Node 25.7 (as of 2026-09-12, per Node docs), so its API may still change.
  - (c) `sql.js` (WASM): no native build, but an in-memory database that must be written back to disk by hand.
- **Decision:** (a).
- **Consequences:**
  - One native dependency. Installs depend on a prebuilt binary for the platform, or a working build toolchain.
  - Revisit (b) once `node:sqlite` is stable on the pinned Node version (D-015). Because of the thin layer, switching touches only `core/db/`.

## D-015: Pin Node.js 24 LTS (2026-09-12)

- **Status:** accepted
- **Context:** The dev machine has Node 22.11 (observed 2026-09-12). Node 22 is maintenance LTS, ending April 2027, which is inside this project's likely lifetime. Node 24 is the Active LTS. Node 26 is Current and becomes LTS in October 2026.
- **Options:**
  - (a) Stay on 22: no install, but a forced upgrade mid-project.
  - (b) 24 LTS.
  - (c) 26: newest, but not yet LTS.
- **Decision:** (b). Pinned in `.nvmrc` and in `package.json` `engines` as `>=24 <25`.
- **Consequences:**
  - Install Node 24 before P0.2.
  - CI uses the same major (D-016).
  - The hook-latency spike (P0.3a) is measured on Node 24, not 22.

## D-016: Tooling and CI (2026-09-12)

- **Status:** accepted
- **Context:** The Standards (docs/development.md) require docstrings on every function, 100% function coverage, formatting, and an `npm run audit` that runs every check.
- **Options:**
  - **Tests:** vitest or `node:test`.
  - **CLI:** commander or `node:util` `parseArgs`.
  - **CI:** local only, or GitHub Actions plus local.
- **Decision:**
  - TypeScript strict.
  - vitest with `@vitest/coverage-v8` (thresholds built in).
  - eslint with typescript-eslint and eslint-plugin-jsdoc (enforces the docstring rules).
  - prettier.
  - commander for the CLI; the hook entry point imports none of these.
  - `tsx` for development.
  - **GitHub Actions runs `npm run audit` on every push**, in addition to local runs.
- **Consequences:**
  - The workflow is required in P0.2 (no longer optional), and its Node version comes from `.nvmrc`.
  - CI minutes are limited, so the audit must stay fast. If it grows past a few minutes, split slow suites into a nightly job via an ADR.
  - CI never has real session logs, so real-log checks stay local (docs/development.md § Testing).

## D-017: The independent reference implementation is Python standard library (2026-09-12)

- **Status:** accepted
- **Context:** The fidelity suite (`verify-against-ccusage` skill) needs a second implementation of the D-001 and D-004 rules that can't share code or mistakes with the TypeScript loader.
- **Options:**
  - (a) TypeScript in a separate folder, kept independent by a lint rule banning imports from `core/`.
  - (b) Python 3 standard library.
- **Decision:** (b). A different language makes accidental reuse impossible rather than merely forbidden, and needs no dependencies.
- **Consequences:**
  - CI installs Python 3.
  - A rule change in `decisions.md` must be implemented twice, once in each language. The suite fails until both agree, which is the point.

## D-018: The status line hook is a POSIX shell script (2026-09-12)

- **Status:** accepted. Refines D-008, which is unchanged in intent: spool append, never fail, validate at ingest.
- **Context:** The hook runs after every assistant turn. Spike P0.3a timed it against a wrapped command that reads stdin and prints one ANSI line: 50 interleaved runs with a realistic 1 KB payload, Node 24.21.0, on the dev Mac (observed 2026-09-12). The pre-set gate was *use Node if it adds ≤ 100 ms at p95*.

  | Variant | Added p50 | Added p95 |
  |---|---|---|
  | Node, importing only `fs` and `child_process` | 107 ms | 118 ms |
  | Node, also importing commander and better-sqlite3 | 130 ms | 140 ms |
  | POSIX `sh`, payload via `$(cat)` | 24 ms | 25 ms |
  | POSIX `sh`, payload via temp file (exact bytes) | 38 ms | 39 ms |

  Separately, Claude Code may run the hook without the user's shell profile. A `node` resolved from PATH could then be a different version than the pinned one (docs/development.md P0.3). A shell hook has no Node dependency.
- **Options:**
  - (a) Node entry point. Fails the gate, and depends on which `node` is on PATH.
  - (b) Node with V8 compile cache or a startup snapshot. Rejected untested: the measured cost is process boot, not script compilation.
  - (c) `sh` with `$(cat)`. Command substitution strips trailing newlines, so the stored payload isn't byte-exact.
  - (d) `sh` with a temp file: `mktemp`, `cat >` it, run the wrapped command from it, and append `{"captured_at_s":<epoch s>,"hook_version":N,"payload_b64":"<base64>"}`.
- **Decision:** (d).
  - **Base64** avoids JSON escaping in shell and preserves any bytes. The spike verified exact round-trips for trailing newlines, invalid JSON, multi-line Unicode, empty input, and bytes 1–255.
  - **The wrapped command** runs as `sh -c "<command>"`, because `statusLine.command` is a shell string.
  - **The temp file** is removed by an `EXIT` trap.
- **Consequences:**
  - **Capture timestamps are whole seconds** (BSD `date` has no sub-second format). Within one second, order comes from spool line order.
  - **No coverage tooling for the hook.** It's tested black-box from vitest by spawning it, and linted with `shellcheck`, a new audit check added in P1.1.
  - **stderr must stay silent even when the spool path isn't writable.** The spike showed a redirection failure still writes to stderr, so P1.1 must redirect the whole append block.
  - **Concurrent appends:** a long line may interleave under concurrent sessions. Ingestion reports such lines as malformed (D-008, report-don't-fix) rather than repairing them.
  - **Testing P1.1:** the hook is tested with black-box shell cases instead of TypeScript unit tests.

## D-019: `system`/`api_error` lines are retry notices, a class of their own (2026-09-12)

- **Status:** accepted. Extends D-004's classification.
- **Context:** *Observed (2026-09-12, Claude Code 2.1.196–2.1.269):* 159 lines with `type: "system"`, `subtype: "api_error"`, `source: "request_retry"`, `retryAttempt`, `maxRetries`, `retryInMs`, and an `error` object with `message`, `formatted`, `connection`, `status`, `isNetworkDown`, and `rateLimits`. `rateLimits` was null in every observed line. These are Claude Code retrying a failed request, not a limit stopping a turn. D-004's classification would have filed them under `ignored_type`.
- **Options:**
  - (a) Leave them as `ignored_type`.
  - (b) Treat them as limit hits when `error.status` is 429.
  - (c) A `retry_notice` class, stored as events with their scalar fields, never counted as limit hits or requests.
- **Decision:** (c).
  - Retries are observable interruptions of a different kind; dropping them to "ignored" loses them.
  - Promoting a 429 retry to a limit hit would double-count the synthetic `rate_limit` line D-004 already uses.
  - A non-null `error.rateLimits` goes to the ingest report until its shape has been observed and an ADR decides how to use it.
- **Consequences:** the `ingest-session-logs` skill's classification table and fixture list gain the class.

## D-020: Price rows are verified snapshots; unverifiable history is labeled, not guessed (2026-09-13)

- **Status:** accepted. Refines D-005 and D-006.
- **Context:** Anthropic's pricing page (https://platform.claude.com/docs/en/about-claude/pricing, read 2026-09-13) publishes today's per-type rates, fast mode rates for Opus 5 and 4.8, a 1.1× multiplier for US-only inference (`inference_geo: "us"`, Claude 4.6 and later), and "Claude 4.6 and later models … include the full 1M token context window at standard pricing". It publishes no price history except that Sonnet 5's launch price of $2/$10 became standard. The models overview gives no release dates. D-005 wants each request priced at the rate in effect on its date, but no page states the rate before 2026-09-13.
- **Options:**
  - (a) Price only requests on or after `verified_on`, leaving all history unpriced. Honest, but useless for the backfilled 30 days.
  - (b) Invent release dates or past prices from memory. Violates D-005's "sourced, never recalled".
  - (c) A first row per model with `effective_from` `0000-01-01`, meaning "in effect since release as far as can be verified", carrying `verified_on`. Cost output for requests dated before `verified_on` states that they were priced at a rate verified later.
- **Decision:** (c).
  - **Price file:** rows live in `core/pricing/prices.json` (committed and reviewable), synced into the `prices` table on every ingest, so a correction applies without a migration.
  - **A price change** adds a row with a real `effective_from`, taken from the announcement that states it.
  - **Priced request:** each deduplicated request is priced in SQL (the `request_costs` view) from its exact `model` and its UTC day.
  - **Unpriced request:** one with a reason: `unparsed_timestamp`, `no_price_row`, `fast_rate_unknown` (`speed: "fast"` on a model without published fast rates), `service_tier_not_standard` (priority tier rates aren't in the file), or `long_context_rate_unverified` (total input above a row's `standard_rate_max_input_tokens`, set only for pre-4.6 models, where the page doesn't state the rule).
  - **`inference_geo: "us"`** multiplies every token type by 1.1. Any other value is standard.
  - **Cache writes without the 5m/1h split** are priced at the 5-minute rate and flagged as a lower bound.
- **Consequences:**
  - Migration 007 adds `service_tier` and `inference_geo` to derived requests; parser version 3.
  - Viewer output (Phase 7) must show `verified_on` next to any cost that includes requests dated before it.
  - Only model IDs seen in logs or verifiable on the overview page get rows (as of 2026-09-13: Fable 5.1 and 5, Opus 5, 4.8, 4.7, 4.6, Sonnet 5 and 4.6, Haiku 4.5 by alias and dated ID). Anything else is reported as `no_price_row`. **Extended 2026-09-24:** every model on the pricing page now has a row, whether or not it has appeared in a log, so no one running a listed model sees `no_price_row` for it. Added that day: Opus 5.5, then Opus 4.5, 4.1 and 4, Sonnet 4.5 and 4, Haiku 3.5, and Mythos 5 and 5.1, by alias and dated ID where both exist. Haiku 3, Sonnet 3.7 and 3.5, and Opus 3 aren't on the page and stay unpriced.

## D-021: "Mid-task" is decided by what the stopped request was answering (2026-09-13)

- **Status:** accepted. **Refined 2026-10-13 by [D-076](decisions.md):** the parent chain is followed past attachment lines of known metadata types.
- **Context:** The README counts mid-task interruptions: a limit that stopped the model inside an agentic loop rather than at a turn boundary. *Observed (2026-09-13, Claude Code 2.1.196–2.1.269):* every log line carries `uuid` and `parentUuid`. A synthetic error line's parent is the message the failed request was answering. Of the 11 `isApiErrorMessage` lines on disk, the one `rate_limit` line and 2 `server_error` lines had a parent `user` line whose content was a `tool_result` block. 7 had a parent prompt (text content). 1 had an assistant parent. User prompt lines carry `origin.kind` (`human`, `task-notification`, or `coordinator`); tool results carry no `origin`.
- **Options:**
  - (a) The previous line in the file ended in `tool_use`. Line order interleaves subagents and metadata lines, so the previous line is often unrelated.
  - (b) Time since the last prompt above a threshold. That's a guess with a tunable constant.
  - (c) The limit-hit line's parent, found by `parentUuid` in the same session. A parent `user` line whose content includes a `tool_result` block means the model was continuing its own loop.
- **Decision:** (c).
  - **`mid_task`:** the parent is a user line with a `tool_result` block.
  - **`turn_start`:** the parent is a user line without one that isn't `isMeta`.
  - **`unknown`:** everything else. That covers no `parentUuid`, a parent not on disk, a meta line, or a parent of another type. Unknown is shown as its own count, never folded into either side.
  - **Hits seen only in the status line** have no parent, so they're `unknown`.
- **Consequences:** `parsed_lines` gains `uuid`, `parent_uuid`, `origin_kind`, `user_content`, and `is_meta` (parser version 4).

## D-022: Resumption is reported as activity; auto-resume is not inferred (2026-09-13)

- **Status:** accepted, provisional. **Refined 2026-10-13 by [D-077](decisions.md):** the logged `auto-continuation` marker is shown as Claude Code's own resumption. Revisit at the first limit hit logged after the hook is installed. **Re-inspected 2026-09-18** and unchanged: the only hit on record is still the 2.1.214 one described below, and the source log has since been deleted by Claude Code's 30-day cleanup, so it survives only because ingestion copies raw lines into the database. Inspecting it again needed no file. Structure, for the next reader: `type: "assistant"`, `isApiErrorMessage: true`, `error: "rate_limit"`, no `rate_limits` on the retry; the window reset 2.8 hours after the hit, and the session's next line came about seven hours after that reset, from a `user` line with `origin.kind: "human"` preceded by two `queue-operation` lines (classified `ignored_type`, not reported as unknown). **Re-inspected 2026-09-24, on the first hits after install** (Claude Code 2.1.281). Structure only:
  - **A marker exists for Claude Code's own resumption.** After the reset it writes a `user` line with `isMeta: true` and `origin.kind: "auto-continuation"`, preceded by a `queue-operation` enqueue and dequeue and a `system` line of subtype `informational`. Seen in every session that resumed, each within two minutes of the reset.
  - **Work a background workflow restarts carries no marker.** After a reset, new subagent transcripts began within a minute, their first lines shaped exactly like those written before the hit. The transcripts that hit never continued.
  - **The hit lines carry more than in 2.1.214:** `apiErrorStatus: 429`, and a `quotaLimits` object with `rateLimitType`, `resetsAt`, `status`, `overageStatus`, and `overageDisabledReason`. Its `resetsAt` matched the reset parsed from the message text on every hit. Ingestion doesn't read it yet.
  - **Not yet acted on, so the metric is unchanged:** the event view takes the next *non-meta* prompt, so it skips the auto-continuation line and reports the next human or task-notification prompt after it. Showing the marker, and reading `quotaLimits`, each need their own ADR.
- **Context:** Claude Code resumes automatically after a reset since 2.1.234 (README, Auto-resume). The only logged limit hit on disk (2.1.214) predates that, so how an automatic continuation is logged hasn't been observed. The user line after that hit had `origin.kind: "human"`. Step P6.1 asked for this ADR after inspecting a post-install hit; that hit hasn't happened, and waiting would block the metric.
- **Options:**
  - (a) Wait for a post-install hit before building the metric.
  - (b) Guess a marker (a non-human `origin.kind`, a short gap after the reset) and label resumptions as automatic.
  - (c) Report the observed fields only: the next request in the session and the `origin.kind` of the next prompt line, as written. Nothing is labeled automatic.
- **Decision:** (c).
  - **The event view carries `origin.kind` as written.** The viewer prints it under its own name, not as "automatic" or "manual".
  - **"Sessions not resumed"** means no later request in that session. A hit whose reset time is after the end of log coverage is counted separately, because resumption wasn't possible yet.
- **Consequences:** when a post-install hit shows a structured marker, a new ADR may map it to a label. The metric's data doesn't change.

## D-023: Lockout is hit → reset, merged across hits; reset → next request is separate (2026-09-13)

- **Status:** accepted
- **Context:** The README defines elapsed lockout time as "`resets_at` → next observed activity". That span is the time between the reset and the user's return, not the time spent locked out. Both are observable, so both are reported under names that say what they measure.
  - **Several hits can share one lockout.** Retries while limited each write a limit-hit line, and a 5-hour lock can sit inside a weekly one, so summing per-hit spans overcounts.
  - **The reset time in the log is text:** "resets 6:10am (<zone>)", with an IANA zone name in the parentheses (D-004).
  - **The status line gives `resets_at` exactly,** from `init` on.
- **Options for the span:**
  - (a) Keep the README's `resets_at` → next activity as "lockout".
  - (b) Hit → reset as **elapsed lockout time**, and reset → next Claude Code request as a second observed column, **reset to next request**.
- **Options for merging:**
  - (a) Sum per-hit spans.
  - (b) Take the union of `[hit, reset]` intervals, so overlapping hits count once.
- **Decision:** (b) for the span and (b) for merging.
  - **Reset time from text:** a time of day with am/pm and an IANA zone in parentheses. It resolves to the first UTC minute at or after the hit's minute whose wall-clock time in that zone matches, searched up to 48 hours ahead. A DST-repeated time resolves to its first occurrence; a DST-skipped time resolves to the next day. Any other wording, or an unknown zone, leaves the reset unknown, and those hits are counted separately.
  - **Status line hits:** readings with a valid `used_percentage >= 100` group by `(window, resets_at)`, one hit per group, starting at the group's first reading.
  - **Merging hits:** a status line group and a logged hit are the same lockout when the logged hit's time is in `(resets_at − window length, resets_at]` and the windows match. A logged hit with an unknown window matches either. Merged hits keep the logged line and take `resets_at` from the payload, which is exact.
  - **Duplicate limit-hit lines:** copies of one line (same session and `uuid`) count once, keeping the first in source order.
- **Consequences:** the README's elapsed-lockout row is reworded to hit → reset, with reset → next request beside it.

## D-024: A window instance is `(window, resets_at)`; headroom is its last reading before the reset (2026-09-13)

- **Status:** accepted, provisional. Revisit with the first real spool data (P1.3 live check).
- **Context:** Headroom and peak usage are read per window: each 5-hour and 7-day period, from the first status line reading on (D-009). No real spool data exists yet, so how stable `resets_at` is across readings of one window hasn't been observed. The README calls headroom a lower bound, because usage after the last Claude Code turn isn't seen.
- **Options for identifying a window:**
  - (a) Exact `(window, resets_at)`.
  - (b) `resets_at` rounded to the minute or hour, which absorbs jitter nobody has seen.
  - (c) Consecutive readings until the percentage drops.
- **Options for which readings count:**
  - (a) All of them.
  - (b) Only those captured at or before `resets_at`. A reading after the reset belongs to no usable window and is counted apart.
- **Decision:** exact `(window, resets_at)`, and readings at or before the reset.
  - Rounding would merge windows on an unobserved assumption, and (c) breaks on the first out-of-order capture.
  - **Scope:** only `five_hour` and `seven_day` count, with `validity = 'valid'`.
  - **Headroom** is the last reading's `used_percentage` and its capture time. Ties go to the later line.
  - **Peak** is the highest reading, the earliest if tied.
  - **A window whose `resets_at` is after the last status line reading** is marked open. Its last reading isn't final yet.
  - **The views report percentages as written.** They don't subtract from 100, so the viewer states "last observed usage" rather than a computed amount left unused.
- **Consequences:** if real spool data shows `resets_at` jittering within one window, a new ADR supersedes the identity rule. The ingest report's invalid-window count still covers readings excluded for validity.
- *Observed (2026-09-13, first real spool, Claude Code 2.1.232 in a terminal, 50 readings over 15 minutes):*
  - **`resets_at` was stable within each window:** one value across 49 weekly readings, and two 5-hour values for a real rollover. The new 5-hour window reset exactly 5 hours after the previous reset, which matches D-026's window-start premise.
  - **The payload lags a reset.** For about 2 minutes after the 5-hour reset, 3 readings still carried the old window at its old percentage. Excluding readings captured after `resets_at` was needed.
  - **`used_percentage` was a whole number** in every reading, and the first reading of the session had no `rate_limits`, as the README describes.

## D-025: Unattributed usage counts increases between readings with no Claude Code request in between (2026-09-13)

- **Status:** accepted, provisional. The falsifier below runs on the first real spool data (the P1.3 live check, then weeks of real use). **Settled 2026-10-13 by [D-079](decisions.md):** zero in all 49 windows of Phase 8, so the metric leaves the report; the view stays.
- **Context:** `rate_limits` is account-wide, so the web app, mobile, and Claude Design consume the same budget. They leave nothing on disk. The status line is only captured when Claude Code runs, and how quickly a payload's percentage reflects the request just made isn't observed yet. Tokens can't be converted to percentage points without inferring limits (D-009).
- **Options:**
  - (a) Percentage change minus the Claude Code tokens in between, converted to percent. That infers limits; rejected by D-009.
  - (b) Every increase between consecutive readings of one window with **no logged Claude Code request** in between.
  - (c) Don't build it until spool data shows the payload's timing.
- **Decision:** (b), labeled a lower bound.
  - **Pairs:** consecutive valid readings of one window instance (D-024), ordered by capture time, then line.
  - **No request in between:** no deduplicated request timestamp in `[previous capture, capture + 1 s)`. Captures are whole seconds, so the interval is widened at the end, and it includes the previous capture's second. The widening only removes pairs from the count, which keeps the number a lower bound.
  - **Counted:** only positive changes. Decreases are counted apart as pairs, never subtracted.
  - **Missed usage:** usage elsewhere that coincides with Claude Code requests isn't separable and isn't counted.
- **Consequences:**
  - **Falsifier:** during a stretch of Claude Code-only use, the metric must stay at 0. A positive value then means the payload lags its requests, and this ADR is superseded.
  - Requests from Claude Code on another machine also count as unattributed, since their logs aren't here. The viewer states this next to the number.
- *Falsifier, first run (2026-09-13, 15 minutes of terminal-only use):* 0 percentage points of rise across 40 reading pairs with no request in between, so no lag was detected. The run was short and percentages are whole numbers, so it runs again during weeks of real use.

## D-026: Burn rate is the window's average rate since it began, from status line percentages (2026-09-13)

- **Status:** accepted
- **Context:** The README's burn rate projects when the current window's limit would be reached. It's a projection, so it lives in a `proj_` view and carries the word "projected".
- **Options:**
  - (a) ccusage: tokens per minute across a 5-hour block, from its first to its last entry. Tokens don't convert to percentage without inferring limits (D-009).
  - (b) Monitor: the last 60 minutes of tokens against plan presets. Same inference, and a short span swings with each burst.
  - (c) The change between a window's first and last observed readings. Undefined with one reading, and the first reading depends on when the collector was installed or the session started.
  - (d) The last reading's `used_percentage` divided by the time since the window began, with the window start at `resets_at` minus the window length (5 hours or 7 days).
- **Decision:** (d).
  - **Rate:** `used ÷ (last reading − window start)`, in percentage points per hour.
  - **Projected limit time:** `window start + elapsed × 100 ÷ used`.
  - **Projected before reset:** compares that time with `resets_at`.
  - **Unknown:** no reading, a reading at 0%, or a reading at or before the computed window start leaves the projection unknown, and it's never shown as "never".
  - **Premise, stated beside the number:** the window's usage started at 0% at `resets_at` minus its length, and the average rate since then continues.
- **Consequences:** a window at 100% at its last reading is flagged as reached, not projected. If real spool data shows windows of another length, the premise and this ADR change.

## D-027: API list price is bucketed by local calendar month, beside a user-entered monthly plan price (2026-09-13)

- **Status:** accepted
- **Context:** The README shows observed tokens at API list price beside what the plan cost over the same period, in USD. Nothing on disk records the plan or its price, so the user enters it. D-012 forbids subtracting one from the other.
- **Options for the period:**
  - (a) UTC days, summed by the viewer.
  - (b) Calendar months in the machine's local timezone (D-007), matching monthly billing.
  - (c) Billing cycles from a user-entered renewal day.
- **Options for entry:**
  - (a) A config file.
  - (b) A `plan-price` command writing a `plan_prices` table: one row per month from which a price applies. A later month adds a row, and re-entering a month replaces that month's row.
- **Decision:** (b) for the period and (b) for entry.
  - Renewal days would add a setting that affects every number, and a day in the middle of a month is rarely what a plan price is quoted by.
  - **Plan price:** a month takes the row with the latest `effective_month` at or before it.
  - **Cost:** only priced requests contribute, and the view counts unpriced requests beside them.
  - **Lower-bound requests** are also counted.
  - **Priced before verified:** requests dated before their price row's `verified_on` (D-020) are counted.
  - **Unpriced month:** a month with no priced request has an unknown cost, not $0.
- **Consequences:** `plan_prices` is user data. Rebuilds never touch it, and it's never committed. The viewer prints the timezone name with each month.

## D-028: Repository attribution is re-checked when paths disappear, and missing paths inherit a repository (2026-09-13)

- **Status:** accepted. Refines D-010.
- **Context:** D-010 resolves each working directory once and caches the result. The first real report after the rename (2026-09-13) showed two problems:
  - **Stale entries:** a folder resolved while it existed stays labeled "git repository" after it's renamed or deleted, because cached entries are never re-checked. This contradicts CLAUDE.md: "a `cwd` that no longer exists on disk stays attributable by path and is labeled as such."
  - **Orphaned subfolders:** subfolders of a repository that still exists appeared as their own "directory no longer exists" rows. They were deleted before their first ingest, and git can't run inside a folder that's gone. *Observed (counts only):* 7 such working directories, 5 of them inside repositories still on disk.
- **Options for stale entries:**
  - (a) Keep the cache forever. That's the current bug.
  - (b) Re-resolve every working directory on every ingest, running git about 70 times per run.
  - (c) On every ingest, check only whether each cached working directory and its repository root still exist, which is cheap. Re-resolve through git only when that changed.
- **Options for a missing working directory:**
  - (a) Attribute it to its own path, as before.
  - (b) If it was resolved while it existed, keep that last-known repository root.
  - (c) Otherwise, run git on its nearest existing parent folder and take that repository.
  - (d) Match its path against repository roots already in the cache, without git.
- **Decision:** (c) for stale entries; (b), then (c), then (a) for missing directories.
  - A last-known root was verified by git, so it outranks any guess.
  - The parent-folder lookup uses git rather than path matching (d), because a parent can be inside a repository whose root was never cached.
  - **A repository row is labeled "git repository"** when its root still exists. It's labeled "directory no longer exists" when the root is gone too. So a deleted subfolder joins its repository's row, while a renamed repository keeps its old path, labeled missing.
  - **Risk accepted:** a deleted repository nested inside another repository, resolved only after its deletion, is attributed to the outer one. The row says how it was resolved (`resolved_via`).
- **Consequences:** migration 013 rebuilds `repositories` with `root_exists` and `resolved_via`, and recreates the views that read it. Existing entries are re-checked on the next ingest. Renamed projects still split across two paths; merging them needs a user-entered alias, not built yet.

## D-029: Status line readings come only from Claude Code running in a terminal (2026-09-13)

- **Status:** accepted (records an observed limit on D-008 and D-009)
- **Context:** *Observed (2026-09-13, Claude Code 2.1.269–2.1.270):* after the hook was installed, hundreds of assistant turns ran through the VS Code extension (`entrypoint: "claude-vscode"`), and the hook recorded no readings. The extension doesn't run the `statusLine` command. Session logs are written either way, so token, cost, and limit-hit metrics are unaffected.
- **Options:**
  - (a) Read usage percentages from another source for extension sessions. D-009 rules that out: undocumented endpoints or credentials.
  - (b) State the limit wherever readings are missing: `init`'s output, the report's "no readings" lines, and the README.
- **Decision:** (b).
- **Consequences:**
  - Headroom, peak, unattributed usage, and burn rate cover terminal sessions only. Unattributed usage also counts extension turns made between two terminal readings, since the extension leaves no reading but does write logs. Its request check still sees those requests, so they aren't miscounted as usage outside Claude Code.
  - Re-verify when a Claude Code release changes the extension's status line support.
    - *Re-verified (2026-10-04, macOS on 2.1.287, Windows on 2.1.289), counts only:* sessions run only in the extension had no readings (31 of 31 on macOS, 16 of 16 on Windows), and every session with readings ran at least partly in the terminal. In the sessions used both ways, every reading fell in a terminal stretch and none in an extension stretch. On macOS the last reading came one second after the last terminal request, and three days of extension-only use followed with none.

## D-030: `report --save` writes a dated text and JSON copy to the data directory (2026-09-13)

- **Status:** accepted
- **Context:** `report` recomputes everything from the database and saves nothing. The maintainer wanted dated copies to compare over time, starting with a month of real use. A saved copy also records what the screen said at the time, while prices, views, and repository attribution can all change later (D-020, D-028). Reports contain personal usage and spend figures.
- **Options:**
  - (a) Leave it to shell redirection.
  - (b) An opt-in `--save` flag that writes both a `.txt` and a `.json` copy to `<data dir>/reports/`.
  - (c) Save every report automatically.
  - (d) Store report snapshots in a SQLite table.
- **Decision:** (b).
  - Automatic copies (c) clutter the folder with runs nobody meant to keep.
  - A table (d) duplicates data the database can already recompute, and a copy the reader can't open without the tool is no use for comparing weeks by eye.
  - **Two files per save:** the text is exactly what was printed, and the JSON has the unrounded rows and every label for later comparison.
  - **Name:** `report_YYYY-MM-DD_HHMMSS` in the machine's local time, so file names sort by date. The zone is named inside both files.
  - **Location:** the data directory, never the working directory, so a copy can't land inside a repository that may be published.
  - **Permissions:** the folder is created readable only by the user (0700), and each file too (0600).
  - **No overwriting:** a name that already exists gets `-2`, `-3`, and so on.
- **Consequences:** where the saved files went is printed after the report. With `--json`, that note goes to stderr so stdout stays pure JSON.

## D-043: Everything Nilometer stores is owner-only (2026-09-13)

- **Status:** accepted.
- **Context:** *Observed (2026-09-13, the maintainer's machine):* the data directory was `drwxr-xr-x`, and `usage.db` and `statusline.spool.jsonl` were `-rw-r--r--`. Any other account on the computer could read them. The database holds copies of session log lines (prompts, code, file paths), while Claude Code keeps the originals owner-only (`~/.claude` is `drwx------`, transcripts `-rw-------`). Nilometer's copies were therefore easier to read than the source. `settings.json` backups copied the source's mode, and settings can hold secrets (API keys in `env`).
- **Options:**
  - (a) Document it and leave permissions to the user's umask.
  - (b) Set a process-wide `umask 077` in the CLI entry point only. That's untestable through `runCli`, and misses files created before it runs and libraries' own files.
  - (c) Create every path owner-only explicitly and tighten existing installs on next open, in the hook (`umask 077`) and in code (explicit modes plus chmod).
- **Decision:** (c).
  - **New paths:** directories 0700, files 0600.
  - **The database file is created 0600 before SQLite opens it,** because SQLite gives its `-wal` and `-shm` files the database file's mode.
  - **`ingest`, `report`, `explain`, and `plan-price` tighten an existing data directory and its known files** (never loosening), and say so once, on stdout for `ingest` and on stderr otherwise.
  - **A directory is tightened only if it already holds a Nilometer file,** so a `--data-dir` pointed at a shared folder by mistake keeps that folder's permissions.
  - **Symbolic links are never followed by chmod.** The hook refuses to append through a symlinked spool or error log, and records `spool-symlink-refused`.
  - **`settings.json`:** backups are 0600, and a new settings file is 0600. An existing settings file keeps its mode, because it's the user's.
- **Consequences:** Windows is handled separately (D-049). Hook error log lines now have two kinds, `append-failed` and `spool-symlink-refused`, and ingest still counts lines.

## D-031: The scope stays retrospective; live updating stays out until weeks of real use are reviewed (2026-09-13)

- **Status:** accepted for now. Revisit after several weeks of real use. **Revisited 2026-10-13 ([D-074](decisions.md)):** the live features are dropped, and combining data from several machines is the one v2 candidate.
- **Context:** Usage that updates in real time ("95% remaining; resets in 1h") across devices was requested on 2026-09-13, and a plan was drafted: a status bar display, `nilometer watch`, a tray app, a background agent, and multi-device sync. Reconsidered the same day: does that fit the tool this set out to be? The README's purpose is the plan-fit question in both directions (interruptions, headroom, where usage goes), answered from evidence gathered over weeks. It sets "one screen, no daemon, no desktop app, no live updating; every metric is retrospective."
- **Options:**
  - (a) Build that plan now.
  - (b) Build only the status bar display.
  - (c) Keep v1's scope, use it for a month, and decide on changes from real use.
- **Decision:** (c).
  - **Live usage is already shown by Claude itself** (`/usage`, claude.ai), fresher than Nilometer can manage without undocumented endpoints (D-009). Rebuilding it doesn't serve a monthly plan decision.
  - **Readings are never lost between ingests.** The hook records every turn, so freshness only matters for the report you're looking at. The one real deadline is Claude Code deleting session logs after 30 days.
  - **Periodic ingest is documented as a scheduled command** (README § Keeping it current). No daemon or agent is built.
- **Consequences:**
  - The live-display plan stays on hold; only its owner-only storage part was built (D-043).
  - Its pending decisions (D-032–D-042) aren't made; their numbers stay unused.
  - Multi-device sync stays parked, to be justified by real use or dropped. (A public release of v1's scope went ahead; see D-047 and D-048.)

## D-044: A reading is observed at its session's last API response, not at capture (2026-09-15)

- **Status:** accepted. Refines D-024 and D-025.
- **Context:** *Observed (2026-09-14 to 15, Claude Code 2.1.270, `statusLine.refreshInterval: 60`):* an idle terminal session re-ran the status line every minute for hours, while other sessions made over a hundred requests.
  - **Its percentages never changed,** through about a hundred requests elsewhere.
  - **After that window reset, the idle session reported no 5-hour window for hours,** although other sessions had started a new one.
  - **`rate_limits` in a payload are therefore the numbers from that session's last API response.** Re-running the status line (a timer, a reset event, `/compact`) repeats them.

  Views that dated a reading by its capture time made stale numbers look fresh: a reading shown with a recent capture time could come from a response hours earlier. That puts a wrong time on headroom's last reading and understates burn rate. D-024's "readings captured after reset" were likely the same effect. The payload also carried `used_percentage: 7.000000000000001`, a computed value rather than a strict integer.
- **Options:**
  - (a) Keep capture time, and document the caveat.
  - (b) Date each reading by the latest request line in the same session at or before the capture (+1 s, since captures are whole seconds), restricted to the window the reading reports. Fall back to capture time when there's none.
  - (c) Drop readings that repeat the previous reading's values.
- **Decision:** (b).
  - **Restriction:** the request must fall within `(resets_at − window length, capture + 1 s]`. A request from before the window started can't have produced numbers for it.
  - **One observation per response:** readings sharing window, reset, session, and observed time collapse to one, keeping the latest capture. A capture-time fallback is never merged.
  - **Observed time is what counts:** after-reset exclusion, ordering, headroom's reading time, peak, window reading counts, reading pairs, status line limit groups, and status line coverage.
  - **Why not (c):** a genuinely unchanged value observed after a new request is still a new observation.
  - **Unchanged:** `window_open` still uses capture time, because it's about time having passed, not what was observed.
- **Consequences:**
  - Migration 014 recreates the status-line views. Row counts called "readings" in the report now count observations.
  - **D-025 falsified by design:** under this model, every fresh observation follows a Claude Code request in its own session, so no pair of distinct observations lacks a request in between. Unattributed usage as defined can't detect usage outside Claude Code from status line data alone; before this, it only ever saw re-rendered duplicates. The metric stays, labeled, pending a decision after weeks of real use.
  - **The refresh experiment's result:** a `refreshInterval` with an idle terminal doesn't produce readings of other sessions' usage. Only a new turn in that session does. (A probe that starts such a turn on purpose is on hold under D-031.)

## D-045: A status line observation is one API response, dated by its first log line (2026-09-15)

- **Status:** accepted. Refines D-044.
- **Context:** D-044 dated each reading by the latest request *line* in its session. But one API response is written as several streaming snapshot lines, each with its own timestamp (D-001). *Observed on real data (2026-09-15, counts and structure only):* readings captured 1–7 s apart while one response was still streaming matched different snapshot lines of the same `message.id`, with identical token counts. They became separate "observations" of a single response. D-044's reading-pair request count also used the dedup winner's timestamp, the response's *last* line. A response whose last line landed after the next observation's `+1 s` bound wasn't counted, which is why real data still showed reading pairs with no request.
- **Options:**
  - (a) Key observations by the snapshot line, as in D-044.
  - (b) Key them by the response: the D-001 dedup key of the latest request line at or before capture, dated by that response's first line (when its numbers first existed). Count requests between observations as distinct responses with any line in the interval.
- **Decision:** (b).
  - **Unkeyed request lines** (neither `message.id` nor `requestId`) are their own response.
  - **The window bound and capture fallback** from D-044 are unchanged.
- **Consequences:** migration 015 recreates `window_readings` and `window_reading_pairs`; dependent views keep their columns.

## D-046: The checkout keeps every file's committed bytes on every platform (2026-09-17)

- **Status:** accepted.
- **Context:** Nilometer was being tested on a Windows PC. Git for Windows installs with `core.autocrlf=true` by default, which rewrites text files to CRLF on checkout. The status line hook is a POSIX `sh` script, and `sh` fails on CRLF lines (`$'\r': command not found`). Test fixtures are also byte-exact data (`.prettierignore` already exempts them from formatting). A clone made in VS Code or GitHub Desktop can't pass a `-c core.autocrlf=false` flag.
- **Options:**
  - (a) Document the clone flag. Rejected: easy to miss, and the failure is silent until the hook runs.
  - (b) `* text=auto eol=lf`: normalize text files to LF. Rejected: it would also rewrite any fixture that deliberately contains CRLF bytes.
  - (c) `* -text`: no line-ending conversion for any file.
- **Decision:** (c), in `.gitattributes`.
- **Consequences:** a Windows checkout matches the repository byte for byte, whatever the local `core.autocrlf`. Every tracked file is LF today (checked 2026-09-17), so nothing changes on macOS.

## D-047: The public repository is `MVFarinas/Nilometer`, with fresh history (2026-09-17)

- **Status:** accepted.
- **Context:** Nilometer was built in a private working copy. Its history includes personal notes and observations from the maintainer's own logs, which can't be removed from history reliably. Publishing needed a repository without that history, under the project's name.
- **Options:**
  - (a) Make the working copy public. Rejected: its history would go with it.
  - (b) A new repository under the project's name, starting from one commit built from an allowlist of the working copy's files, and checked for private references and terms before publishing.
  - (c) A new repository under a different name or a new organization.
- **Decision:** (b), chosen by the maintainer.
- **Consequences:**
  - **History starts at the first public commit.** The decision log and the build history ([docs/development.md](docs/development.md)) carry the reasoning; the audit records of the private build aren't published.
  - **An existing install keeps working:** the data directory, schema, and hook marker are unchanged. Moving a checkout folder re-points the status line hook when `init` runs again, with a settings backup. The report then lists the project under two paths, the old one labeled as a directory that no longer exists, until repository aliases exist (D-028).

## D-048: Development continues in the public repository (2026-09-17)

- **Status:** accepted.
- **Context:** after publishing, work could continue in the public repository, or in the private working copy with each release exported again.
- **Options:**
  - (a) Develop in the public repository.
  - (b) Keep developing privately and export each release. Rejected: two copies drift, every release repeats the export and its checks, and fixes made in public have to be carried back by hand.
- **Decision:** (a), chosen by the maintainer.
- **Consequences:**
  - **Data carries over:** an existing install's data directory, schema, and hook marker are unchanged, so its history stays. Nothing deletes the data directory.
  - **Personal material stays out of the repository:** real-log check results are printed as counts, and never committed.

## D-049: Windows is supported with Git for Windows; paths are written one way, and file modes are skipped (2026-09-17)

- **Status:** accepted. Nilometer needed to work on Windows as well as macOS.
- **Context:** *Observed on a Windows 11 PC (2026-09-17, Claude Code 2.1.273–2.1.274, Git for Windows 2.52, Node 24.12; two rounds of integration tests, counts only):*
  - **What already works:**
    - Claude Code runs the status line command through Git Bash when Git for Windows is installed, even when started from PowerShell. The POSIX hook ran unchanged, and single-quoted backslash paths (with spaces, accents, and apostrophes) arrived intact.
    - `init` wraps an existing shell or PowerShell status line, and `uninstall` restores the file byte for byte.
    - 20 concurrent hooks wrote 20 intact lines, three times.
    - Tokens and cost matched ccusage exactly (10 day/model rows).
    - Node's zone and SQLite's local time agreed.
    - The hook adds about 114 ms at p95 (macOS: about 33 ms).
  - **What didn't:**
    - **False owner-only note:** Node's `chmod` on Windows only toggles read-only, so modes read back as 666, and "Made Nilometer's data owner-only" printed on every command. It was never true.
    - **Backslashes in stored paths:** discovery joined log paths with `\`, so stored paths, `explain` locations, and fixture comparisons differed from every other platform.
    - **Duplicate repository rows:** Claude Code logged one folder with both `C:` and `c:`, and git returns roots with `/`. A deleted folder appeared as two repositories.
    - **Username in report paths:** no path shortened to `~` in reports, because the comparison assumed `/`.
    - **Test suite:** 105 of 814 tests failed, from `/bin/sh` spawns, POSIX modes, symbolic links (which need Developer Mode), `TZ` set at runtime, `/` expectations, and a temp cleanup that only set TMPDIR (336 folders left behind).
- **Options and decisions:**
  - **Supported setup:** (a) Windows with Git for Windows; (b) also without it, through a PowerShell or compiled hook; (c) WSL only. **Decision: (a).** (b) is a second hook to build and test, and Claude Code recommends Git for Windows anyway. (c) would exclude the native setup that already works.
  - **Owner-only storage on Windows:** (a) set owner-only ACLs with `icacls`; (b) skip mode changes on Windows and never report them; (c) keep calling `chmod`. **Decision: (b).** The data lives under the user profile, whose permissions already limit it to the user, SYSTEM, and administrators by default. (a) is more code that could lock out backup or admin tools, and it's untested. (c) prints a false statement.
  - **Stored log paths:** (a) the platform separator; (b) `/` on every platform, rewriting a Windows database's existing `\` paths once at the start of each ingest. **Decision: (b).** It gives one database format, and `explain` locations and fixtures match everywhere. The rewrite runs only on Windows, where `\` can't be part of a file name, and it keeps files from being read twice.
  - **Repository names:** (a) normalize the stored `cwd`/`repo_root`; (b) normalize only the attributed repository in `request_repositories`: uppercase drive letter, `/` separators; (c) fold the whole path's case. **Decision: (b)** (migration 016). The source columns keep their spelling, and no POSIX value can match a leading drive letter. (c) goes beyond what was observed; only the drive letter's case varied.
  - **Home shortening:** `displayPath` treats a Windows home as matching with either separator and either drive-letter case.
- **Consequences:**
  - **Tests adapt or skip, with the reason stated** (`tests/setup/platform.ts`):
    - the shell is `sh` from PATH;
    - mode tests skip without POSIX modes, and symbolic link tests skip when links can't be created;
    - the two fixed-zone month tests skip on Windows;
    - child processes get `USERPROFILE`, so a test never touches the real profile;
    - the test temp root sets TEMP and TMP as well as TMPDIR.
  - **CI:** Ubuntu first. Windows runners cost double in private-repository minutes, so a Windows PC was the Windows check until the public repository, whose CI adds macOS and Windows runners.
  - **Hook speed on Windows** stays as measured. Reducing process starts is possible later if it proves noticeable.

## D-050: A security and privacy review before the public repository: paths are absolute, files Nilometer didn't write aren't followed, and text from the logs is escaped before printing (2026-09-17)

- **Status:** accepted. Publishing turns "what could a mistake on this machine do?" into "what could a hostile input do on someone else's machine?", so the code was reviewed as if the person supplying its inputs were not the person running it.
- **Context:** Nilometer reads three things it doesn't control: Claude Code's status line payload, Claude Code's session logs, and the paths a user passes it. All three carry text from elsewhere — repository and branch names, model names, file paths, session IDs — and none of it is Nilometer's own. The review looked for what that text, or a file planted in the data directory, could make Nilometer do. Findings were fixed here; what was checked and deliberately left alone is listed under Consequences.
- **Options and decisions:**
  - **A relative `--data-dir` or `NILOMETER_HOME`:** (a) keep it relative; (b) resolve it to an absolute path when it's read, and refuse a relative path when building the status line command. **Decision: (b)** (`core/install/locations.ts`, `core/settings/statusline.ts`). `init` writes the data directory into the status line command, and Claude Code runs that command in whatever project is open. A relative path would resolve against each project in turn, so a folder committed to a repository — `./nilometer-data/wrapped-command` — would decide what the hook executes. The refusal is a second check in the one function that builds the command, so no future caller can reintroduce it.
  - **A symbolic link at `wrapped-command`:** (a) follow it; (b) refuse it and record the refusal. **Decision: (b)** (`hooks/statusline.sh`). The file's contents are executed, so following a link runs a command from a file Nilometer never wrote. `init` only ever writes a regular file, so a link there is not a setup to preserve. The refusal is logged as `wrapped-command-symlink-refused` and the status line still prints, matching how a symlinked spool and error log were already handled.
  - **A symbolic link at the install record:** (a) follow it; (b) refuse it. **Decision: (b)** (`core/install/record.ts`). The record decides what `uninstall` writes back into `settings.json`; a planted one could restore any command. `uninstall` now also prints the command it restored, so the change is visible rather than only recorded.
  - **A symbolic link at `settings.json`:** (a) let the atomic rename replace it; (b) write through it, and refuse a link whose target doesn't exist. **Decision: (b)** (`core/settings/settings-file.ts`). Linking `~/.claude/settings.json` into a dotfiles repository is a normal setup, and a rename would quietly detach it; writing through the link keeps both the link and the atomic write. A *dangling* link is refused instead, because "the file isn't there" would otherwise make `init` create the link's target, wherever on the machine it points.
  - **`uninstall` run without the `--data-dir` the install used:** (a) report that no record was found and remove the `statusLine` entry; (b) recover the data directory from the hook command being removed, and restore from the record there. **Decision: (b)** (`dataDirFromHookCommand` in `core/settings/statusline.ts`, used by `runUninstall`). (a) was the behaviour, and it deleted the user's own status line — the one thing the project promises never to do — because the record it needed was sitting in a directory it hadn't been told about. The command being removed is the one other place `init` writes that path down.
  - **Text from the logs printed to a terminal:** (a) print it as stored; (b) write control characters as escapes at the display boundary. **Decision: (b)** (`printable` in `viewer/format.ts`, applied in `renderTable` and `explain`). A directory or branch name can contain a newline or an escape sequence; printed raw, a newline forges an extra table row and an escape sequence can recolor, move, or erase what the reader is looking at — a report that lies about its own numbers. Escaping at display keeps the stored value exact (principle 4 still resolves it back to its events), and column widths are measured after escaping, so the table stays aligned.
  - **A log file or folder that can't be read mid-run:** (a) fail the run; (b) skip it, count it, and say so. **Decision: (b)** (`core/ingest/ingest.ts`, `core/ingest/discover.ts`). Claude Code deletes logs on its own schedule, so a file vanishing between listing and reading is ordinary, not an error; one unreadable folder shouldn't cost a whole ingest. Only errors carrying a filesystem `code` are counted — a bug still throws, rather than being absorbed as an unreadable file. The count is printed with the run ("N files or folders that couldn't be read this run (skipped)"), because a silent skip is a silent gap in the data (report, don't fix).
- **Consequences:**
  - **Every fix has a test that was watched to fail without it.** Reverting each change in turn failed exactly the test written for it (absolute paths, the command builder's refusal, both symlink refusals, the settings link, the escaping, the unreadable file and the unreadable folder). A guard that has never failed isn't known to work.
  - **Found by running the commands, not by reading them:** the `uninstall` data loss appeared in an end-to-end run of `init --data-dir ./reldata` followed by a plain `uninstall`, after the code review was finished. Reviewing the source found the input-handling faults; only running it found the one that needed two commands and a flag to appear.
  - **Checked and left as they are:**
    - `report --save` creates with `wx` (exclusive create), which fails on an existing path including a symbolic link, so a report can't be written through a link.
    - No SQL is assembled from log text: values are always bound parameters, and the five statements that interpolate anything interpolate a table or view name from a fixed `as const` list, or a name read from `sqlite_master` with its quotes doubled.
    - The hook never interpolates payload text into a command: the payload goes to a temp file, reaches the wrapped command on stdin, and is base64-encoded into the spool line. The only thing executed is the status line command the user already had, which Claude Code runs as a shell string anyway.
    - `init` makes the data directory owner-only and says so. A directory the user pointed at that was deliberately shared becomes owner-only too — for usage data that is the right default, and it's reported rather than silent.
  - **Not changed, and why:** the settings backups aren't pruned (they're small, and deleting a user's backups is worse than keeping them); the database has no size ceiling (growth is measured in Phase 8 first); there's no lock around ingest (one user, one machine, and the spool is append-only).

## D-051: The audit runs on Windows, and a path test states what `resolve` returns there (2026-09-18)

- **Status:** accepted. Found by re-running D-050's changes on the Windows PC. Applied again 2026-10-26 to `tests/unit/core/ingest/spool.test.ts`, which timed out on the Windows CI job from 0.2.1 (M16).
- **Context:** *Observed on the Windows 11 PC (2026-09-18, Node 24.12, Git for Windows):*
  - **An integration test timed out** at 6.9 s against Vitest's 5-second default, on macOS, under coverage — a flake, not a defect, but one that would recur on slower CI runners.
  - **`npx` failed the same way** in `scripts/compare/ccusage.ts` (check A7), which is why both spawn sites now go through one module rather than each solving it again.
  - **`npm run audit` failed all 14 checks without running any of them.** Eleven exited 127 and two exited 9009. The runner spawns `tsc`, `eslint`, `prettier`, `vitest`, and `tsx` by name; npm installs them on Windows as `.cmd` shims, and Node refuses to spawn a `.cmd` without a shell. `python3` on that machine is the Windows Store stub, which exits 9009 instead of running Python; the real interpreter is `python`. `gitleaks` and `shellcheck` aren't installed there at all.
  - **Four tests failed** on correct values: D-050 resolves the data directory, and `path.resolve("/flag-data")` on Windows returns `C:\flag-data`. The tests compared against the POSIX spelling.
  - Everything D-050 changed behaved correctly in use, including a data directory named `Ana María O'Brien\data dir`, which round-tripped through the status line command, the hook, and an `uninstall` run without `--data-dir`.
- **Options and decisions:**
  - **Starting the audit's tools on Windows:** (a) `shell: true` with the command and arguments as they are; (b) `shell: true` with the whole command line quoted here and passed as one string; (c) resolve each `.cmd` path explicitly; (d) spawn each tool's JavaScript entry point through `node`. **Decision: (b)**, in `core/util/commands.ts` (`scripts/util/` until D-064 moved it into shipped code). (a) was tried first and was wrong: Node concatenates arguments without escaping them under a shell (DEP0190), so `C:\Program Files\nodejs\node.exe` is split at the space and the command fails — the audit's own checks all use bare names and relative paths, but `defaultDeps().run` is exported and would have been a trap for the next caller. Quoting here also silences that deprecation, because no arguments are passed for Node to concatenate. (c) can't work: Node refuses to spawn a `.cmd` at all without a shell. (d) needs a name-to-package map for five tools and breaks when a package moves its entry point. POSIX keeps spawning directly, with no shell.
  - **Telling "not installed" from "failed":** (a) read it off the exit code; (b) look the command up before running it. **Decision: (b)** (`commandFound`), at **every** spawn site: the audit runner and the ccusage comparison's `runCommand`, which was missed on the first pass and kept reporting a missing command as exit 1 on Windows. (a) was tried first and doesn't work there: through `cmd.exe` a command that isn't there exits 1, exactly like a tool that ran and found something. `where.exe` is a real executable, so it spawns without a shell. On POSIX nothing is looked up, because a missing command already reports itself as ENOENT — so the two platforms word it differently ("ENOENT" against "was not found") and the test accepts either.
  - **`python3` that isn't Python:** (a) require `python3` on PATH; (b) try `python3`, then `python` on Windows. **Decision: (b).** The stub is on PATH by default on Windows and can't be removed without the user's involvement. If `python` were Python 2, the reference tests would fail loudly rather than quietly skipping.
  - **A tool that isn't installed:** (a) print its exit code; (b) print "not installed" and still fail. **Decision: (b).** The summary is pasted into an audit record, where `FAIL (exit 9009)` reads as a check that ran and found something. A check whose tool is missing hasn't run, and an unrun secret scan is never a pass, so it still fails.
  - **Integration tests timing out on a loaded machine:** (a) leave Vitest's 5-second default; (b) raise the timeout for the two integration files only. **Decision: (b)** (`vi.setConfig({ testTimeout: 60_000 })`, proven by setting it to 1 ms and watching all seven fail). Each of those tests starts several real CLI processes, and Node plus tsx plus coverage instrumentation costs a second or two per start; one run of the full audit timed out at 6.9 s while nothing was wrong. The unit tests keep the 5-second default, where a timeout still means a hang.
  - **POSIX path expectations:** (a) keep the POSIX spelling and skip those tests on Windows; (b) state the expectation as `resolve` returns it on the platform running the test (`absolute()` in `tests/setup/platform.ts`). **Decision: (b).** The behaviour under test — a relative path is made absolute, a flag wins over the environment — is the same on both platforms; only the spelling of an absolute path differs. Skipping would leave D-050's own guarantee untested on Windows.
- **Consequences:**
  - **CI is unchanged:** the full audit still runs on Linux, where Python, gitleaks, and shellcheck are installed; the macOS and Windows jobs run the test suite. The Windows job was the one D-050 would have broken.
  - **`commandFound` reflects the PATH it runs under.** Without `node_modules/.bin` on PATH, `where.exe` doesn't find `tsc`, `eslint`, `prettier`, `vitest`, or `tsx` — but neither would the spawn, so the report is accurate rather than pessimistic. `npm run` puts that directory on PATH, and every audit entry point is an npm script.
  - **Found by re-running on Windows, three times.** Each round found faults in the round before it, and none of them could have been seen from macOS. The first fix ran the checks but split a command path containing a space and still read a missing tool as an ordinary failure; the second fixed both but left one spawn site — the ccusage comparison's own `runCommand` — consulting nothing. Only re-running on the machine found each one.
  - **Windows without gitleaks and shellcheck** reports those three checks as `FAIL (not installed)`. That's accurate: on that machine the audit is incomplete, and the Linux CI run is what clears them.
  - **Symbolic-link tests skip on Windows without Developer Mode** (5 of them after D-050, 32 skipped in total), as D-049 established.
  - **Extended 2026-09-25 to the git attribution tests.** `tests/unit/core/ingest/attribution.test.ts` starts real `git` processes in every test, and on the public repository's Windows CI job its `runGit` test timed out twice (at 9.4 s once) and passed each time on re-run. That file now takes the same 60-second limit, proven the same way: set to 1 ms, 12 of its 15 tests time out (the other three finish inside a millisecond). The other unit tests keep the 5-second default, including the few that start a process once, until one of them shows the same pattern.

## D-052: The coverage thresholds are a POSIX gate; Windows runs the tests without them (2026-09-18)

- **Status:** accepted. Found when the PC re-ran the audit after D-051 fixed the runner.
- **Context:** With the audit finally running on Windows, check A4 still failed there — not on a test, but on the threshold: **832 passed, 32 skipped, functions 98.74%**. The skips are the tests Windows can't run (symbolic links need Developer Mode; `chmod` only toggles the read-only attribute, D-049), and the gap is exactly the code they cover: `core/install/private-files.ts` at 85.71% of functions, `viewer/report.ts` at 66.66%, and a branch in `runCommand` that Windows returns from before reaching. The same suite reaches 100% on macOS and in CI. No amount of test-writing closes this while those tests skip, because the functions can't be executed on the platform at all.
- **Options:**
  - (a) Lower the thresholds, or make them platform-aware. Rejected: it weakens the gate on the platforms where the whole suite does run, and creates a second, quieter definition of "the audit passed".
  - (b) Exclude the affected files from the threshold on Windows. Rejected: the exclusion list would have to grow with every platform-specific test, and a file excluded for one platform is excluded from everyone's attention.
  - (c) Rewrite the skipped tests to run everywhere by injecting a fake filesystem. Rejected for now: those tests exist to check what real `chmod` and real symbolic links do (D-043, D-050). A test that only exercises injected doubles would stop being the test that caught anything.
  - (d) **Run the tests on Windows without the coverage thresholds, and say so.** **Chosen.**
- **Decision:** (d). `checksFor(platform)` in `scripts/audit/run.ts` drops `--coverage` from A4 on Windows and renames it `Unit tests (coverage is a POSIX gate)`. The name is in the summary table, so an audit record pasted from Windows shows on its face which gate didn't run. The thresholds are untouched where the whole suite runs.
- **Consequences:**
  - **Nothing is lowered.** macOS and the Linux CI job still enforce 100% of functions; a function without a test still fails the audit there.
  - **Windows still proves the code works there**, which is what that machine is for: 864 tests, 832 run, 0 failed.
  - **CI already agreed with this:** the Windows job runs `npx vitest run`, without coverage. This makes the local audit match what CI does.
  - **A full audit on Windows also needs gitleaks and shellcheck**, which aren't installed there; those three checks report `FAIL (not installed)`. The complete audit is the Linux CI run and a macOS run, and that is now written down rather than assumed.

## D-053: MIT, with the copyright in the maintainer's legal name (2026-09-18)

- **Status:** accepted. Written down on 2026-09-18, after the choice had already been made and shipped (`LICENSE`, `package.json`, and the README's license line), because a decision this cheap to change now and expensive to change later shouldn't live only in a file header.
- **Context:** The public repository needs a license before it's public: without one, nobody may legally use, copy, or modify the code, whatever the README invites them to do. Three facts shaped the choice:
  - **The point of publishing is that other people run it.** The tool answers a question about a subscription someone already pays for; a license that makes it awkward to adopt defeats that.
  - **Nothing in the runtime forces a license.** The whole shipped dependency closure is three packages — `better-sqlite3`, `node-addon-api`, and `commander` — and all three are MIT (checked 2026-09-18). No copyleft anywhere, so every option below was genuinely open.
  - **There is one copyright holder and no outside contributors yet.** Relicensing today means editing three files. After other people's commits are merged it needs every contributor's agreement, or a contributor licence agreement set up in advance.
- **Options:**
  - (a) **MIT.** Chosen.
  - (b) **Apache-2.0.** Rejected: its additions over MIT are an explicit patent grant and a requirement to state changes. There are no patents here and no corporate contributors to defend against, so it buys length rather than protection for a project this size.
  - (c) **GPL-3.0.** Rejected: copyleft would stop a closed fork, but it also rules the tool out at many workplaces, which is where a subscription's headroom question actually gets asked. The cost falls on the people meant to use it.
  - (d) **AGPL-3.0.** Rejected for (c)'s reasons and because its distinguishing clause covers use over a network. Nothing here is hosted: the tool reads local files and writes to a local database.
  - (e) **Source-available (PolyForm, BUSL).** Rejected: it isn't open source, it conflicts with the norms of the package registry the roadmap points at, and it deters the contributions that a tool depending on an undocumented log format needs.
- **Decision:** (a), chosen by the maintainer, with the copyright notice in a legal name rather than a platform username. A copyright notice identifies a person who can hold copyright; an account name can be renamed or transferred, and the notice would then point at nothing.
- **Consequences:**
  - **Anyone may ship a closed-source or commercial derivative**, provided the notice travels with it. That is the accepted price of (a), not an oversight.
  - **The "AS IS" disclaimer earns its place here.** `init` edits a file Claude Code owns and the tool reads session logs; the disclaimer is the only thing standing between a bug and a claim.
  - **Three places state the license** — `LICENSE`, `package.json`, and the README — and they have to stay in step. A change means all three.
  - **Revisit before the first outside contribution is merged**, if it's going to be revisited at all. That is the last moment it stays a three-file edit.

## D-054: The private working copy keeps the personal material; it is not a staging copy of the code (2026-09-18)

- **Status:** accepted. Refines [D-048](#d-048-development-continues-in-the-public-repository-2026-09-17) and replaces the plan to freeze the private working copy.
- **Context:** D-048 settled where code is developed, but not what becomes of the private working copy afterwards. The plan said to archive it. Two things were then noticed:
  - **Some material can never be public and never stops being produced:** real-log check results, and personal planning. Archiving the only place they live means they either stop or move somewhere with no history.
  - **The export's gates would stop running.** A21 and A22 — no references to private documents, no private terms — only ever inspected files the export produced. With nothing exported, the checks that kept personal material out of the public tree simply wouldn't run any more, exactly when commits start going straight there.
- **Options:**
  - (a) **Archive the private copy and develop only in public.** Rejected: it loses the place the personal material lives, and the gates with it.
  - (b) **Develop privately and export every release, so the public repository only ever receives reviewed exports.** Rejected, for D-048's reasons and one more that decides it: the export overwrites the target, so a contribution made in the public repository is destroyed by the next export, or has to be replayed by hand under the wrong author. An export-based repository is hostile to the contributors this one invites.
  - (c) **Develop in public; the private copy keeps only what can't be public, and the gates move to a pre-push hook on the public clone.** Chosen.
- **Decision:** (c). The private working copy stops holding a second copy of the code and keeps the personal material, so it stays in use rather than frozen. `scanMain` (`scripts/export/scan.cli.ts`) runs A21 and A22 against a live repository's **tracked** files — only those get pushed — and `release/public-pre-push-scan.sh` runs it as the public clone's `pre-push` hook.
- **Consequences:**
  - **The gate runs at the last moment anything can be stopped**, on every push, rather than once per export. Proven by committing a denylist term to the public clone and watching the push be refused; the output named the term's source, never the term.
  - **It fails closed.** A missing scanner, denylist, database, or folder refuses the push. A gate that passes because it couldn't check is worse than no gate, because it is trusted.
  - **The hook is local and uncommitted**, like the push guard in private clones, so no machine-specific path is ever committed. It has to be installed per clone, which the script's own header documents.
  - **One copy of the code.** Contributions land in public and stay there, with their author's name on them.
  - **The export stays** for as long as the two repositories both exist, and becomes unnecessary once the public one is the only place code lives.

## D-055: The test run's temporary root is canonicalized, because Windows shortens long user names (2026-09-18)

- **Status:** accepted. Found by the public repository's Windows CI job, which failed while the same commit passed on the Windows PC.
- **Context:** Five `attribution.test.ts` tests failed on the GitHub Windows runner, comparing two spellings of the same directory. The runner's account name is longer than eight characters, so `TEMP` holds its 8.3 short form (a truncation ending in `~1`) while git reports the name in full. Every failing assertion was a temp path that differed only in that one segment. The tests already called `realpathSync` for the macOS case of exactly this problem (`/var` → `/private/var`), but plain `realpathSync` on Windows resolves links without expanding a short name; only `realpathSync.native` does.
- **Why the PC didn't see it:** its user name is eight characters or fewer, so nothing is shortened there. The two Windows machines disagreed, and only CI had the long name.
- **Options:**
  - (a) Use `realpathSync.native` at the three call sites that failed. Rejected: it fixes the instances, and the next test to compare a built path against a tool's output starts the same way.
  - (b) **Canonicalize the run's temporary root once, before any test derives a path from it.** Chosen. Everything downstream — every worker, every child process, every `mkdtempSync(join(tmpdir(), …))` — then spells the root the way the filesystem does.
- **Decision:** (b), in `tests/setup/temp-root.ts`.
- **Consequences:**
  - **The per-test `realpathSync` calls stay** and are now redundant for the root, which is harmless: canonicalizing an already-canonical path returns it unchanged.
  - **Not a product defect, but a real product limit.** In use, `cwd` comes from Claude Code and `repo_root` from git. If a `cwd` ever arrived with a short name, the two would disagree and one repository would be recorded as two — the same shape as the `C:`/`c:` duplicate that [D-049](decisions.md) fixed. That one was fixable in a migration because a drive letter's case can be normalized from the string alone; a short name can't, since expanding it needs the directory to still exist, and missing directories stay attributable by path (D-028). It isn't normalized, and nothing has been seen in real data. Recorded here so a duplicate repository row on Windows has a first place to look.
  - **A second Windows machine earns its place.** The PC and the CI runner disagree about user names, temp paths, and symbolic-link permissions, and each has now caught something the other couldn't.

## D-056: `init` installs the hook into the data directory, so no upgrade can move it (2026-09-18)

- **Status:** accepted. Closes R2.2, the item that blocked publishing to a package registry.
- **Context:** `init` wrote the path of `hooks/statusline.sh` *inside the package* into Claude Code's `statusLine.command`. That path is only as stable as the package's location, and it isn't stable:
  - **A global install lives under the Node version in use.** On the machine this was found on, `npm root -g` is under `node-versions/v24.21.0/`. Upgrading Node leaves the command naming a file that no longer exists.
  - **A clone can move.** Observed the same day: switching between two checkouts made `init` print "the hook's location had changed", and it was only corrected because `init` happened to run.
  - **The failure is silent.** The shell reports "No such file or directory" into a status line nobody reads, exits non-zero, and Claude Code shows nothing unusual. Readings simply stop. A gap in the data that announces itself as nothing is the failure this project exists to prevent.
- **Options:**
  - (a) Keep naming the package, and tell people to re-run `init` after every upgrade. Rejected: it makes a silent data gap the user's responsibility, and nothing reminds them.
  - (b) Resolve the hook through the `nilometer` command at run time. Rejected: it puts Node in the status line's critical path on every reply, where today there's only `sh`.
  - (c) **Copy the hook into the data directory and name that copy.** Chosen. The data directory is chosen by the user, holds the database and the spool, and never moves on its own.
- **Decision:** (c). `init` writes `<data dir>/statusline.sh` on every run (`installHook`), and `resolveTargets` builds the command from it. The copy is written to a temporary file and renamed, so a hook running during an upgrade never reads half a script; it is owner-only; and a symbolic link in that place is refused rather than written through, like every other file `init` owns (D-050).
- **Consequences:**
  - **Proven, both ways.** With the package deleted outright, the status line command still ran the user's wrapped command and recorded a reading. The command `init` would have written before this change fails with exit 127 on the same setup, recording nothing.
  - **A stale copy is possible, and is reported.** Pulling a new version leaves the settings command correct but the installed copy old, so `init` compares the two and says when it refreshed one. That's why `init` copies on every run, including when it changes nothing else.
  - **Existing installs move across by running `init` again**, which updates the command in place and keeps the install record. Nothing needs to be uninstalled first.
  - **The data directory now holds an executable script**, listed in `DATA_DIR_FILES` so it is made owner-only with everything else. It sits beside `wrapped-command`, which was already executed and already protected.
  - **Publishing to a registry is no longer blocked by this.** It stays unscheduled for its own reasons (an account, a name that can't be unpublished quietly, and a release workflow).

## D-057: Node 24 with `better-sqlite3` stays; `node:sqlite` is measured and kept in reserve (2026-09-18)

- **Status:** accepted; its reserved option was taken by [D-093](decisions.md) (2026-10-22), for the npm package. Closes R2.3, which had been "decide from the spike" since the release plan was written.
- **Context:** The runtime is what the tool asks of someone else's machine. `better-sqlite3` is a native module: it needs a prebuilt binary for the platform or a compiler, and it is compiled against one Node major version — a mismatch doesn't degrade, it crashes. That was observed on the development machine, where the shell's older Node segfaults on the module built for Node 24. Node's built-in `node:sqlite` would remove the native dependency entirely. The question was whether it produces the same numbers, which is the only thing that matters here.
- **The spike (2026-09-18), both drivers against the same real database, read-only:**

  | | `better-sqlite3` | `node:sqlite` |
  |---|---|---|
  | Every report view and three aggregates, compared row for row | reference | **0 mismatches** |
  | Integer columns (token sums) | `number` | `number`, equal |
  | BLOB columns (`raw_lines.bytes`) | `Buffer` | `Uint8Array` |
  | Reading every report query | 19.1 s | 21.5 s (about 12% slower) |
  | Experimental warning on Node 24.21 | — | none |

- **What a port would cost:** eight `db.transaction()` call sites become explicit `BEGIN`/`COMMIT`, three `db.pragma()` calls become `exec("PRAGMA …")`, and the one `.raw()` maps to `setReturnArrays()`. The BLOB difference is the only trap: ingestion calls `Buffer` methods on `raw_lines.bytes`, and a `Uint8Array` has no `toString("utf8")` or `equals`. It fails as a `TypeError` rather than a wrong number, which is the right way for it to fail.
- **Options:**
  - (a) **Keep Node 24 with `better-sqlite3`.** Chosen.
  - (b) Port to `node:sqlite` now. Rejected for now: the prize is losing the native build, which nobody has yet been unable to install, while the port touches every write path and has to be re-verified against the fidelity checks and ccusage. It also makes reads about 12% slower, on a report that is already too slow for a different reason.
  - (c) Support a wider range of Node versions. Rejected: every major needs its own `better-sqlite3` build and its own CI job, and a version mismatch is exactly the crash this project already hit once.
- **Decision:** (a). `.nvmrc` and `engines` stay at Node 24.
- **Consequences:**
  - **`node:sqlite` is now a measured option, not a guess.** If someone can't install the native module, or if publishing to a registry makes prebuilt binaries a support burden, the port is known to produce identical results and the work is known to be contained.
  - **Revisit when there's a reason**, not on a schedule: a platform without a prebuilt binary, or a Node release that breaks the module.
  - **The spike found something else.** Reading every report view takes about 16 seconds on a real database, and `obs_unattributed_usage` is about 55% of that while returning one row per window. That is a separate problem from the driver, and the faster driver is the one already in use.

## D-058: A response is dated by its final streaming snapshot, and a fixture now pins that (2026-09-18)

- **Status:** accepted. Writes down behaviour that was already there but never chosen on purpose.
- **Context:** One API response is written as several cumulative snapshots. Deduplication keeps the one with the largest `output_tokens` ([D-001](decisions.md)), which is the last snapshot written, so a request carries **that** line's timestamp — the moment the response finished, not the moment it started. Nothing said so, and nothing tested it: case 07 covers day boundaries but gives every response a single line, so no fixture exercised a response whose snapshots fall on either side of midnight. The choice was an accident of a tie-break made for a different reason.
- **What it actually moves:** the gap between a response's first and last snapshot is a few seconds — a median of about 3.4 s and at most a few minutes on a real log set — so the two choices differ only for a response that straddles a boundary. Across a real log set, one response crossed a UTC day boundary and seven crossed a clock hour. It changes a day's totals, and which five-hour window a request is attributed to, for that handful.
- **Options:**
  - (a) **Date a response by its final snapshot** (when it finished). Chosen.
  - (b) Date it by its first snapshot (when it started). Rejected: see below — the reference implementation does not do this, and adopting it would trade a matching number for a permanent documented difference, for no gain in accuracy.
- **Decision:** (a), now tested rather than assumed. Fixture `18-streaming-across-midnight` writes one response as two snapshots five seconds apart, straddling UTC midnight, and the ccusage comparison reports **MATCH** on it: the reference implementation counts it on the finishing day too. **Narrowed by [D-065](decisions.md):** that fixture has growing counts, so the largest-output rule picks the final line on its own. Where every line carries the same counts the rule picks nothing, the two tools disagreed, and the earliest line wins instead.
- **Consequences:**
  - **The fixture is the guard.** Changing the tie-break in D-001 now moves this fixture's day totals and fails both the loader check and the ccusage comparison, instead of quietly moving a number.
  - **It is defensible on its own terms**, not only by agreement: the final snapshot is the one carrying the response's full output count, so dating a request by it dates it by the line the tokens actually come from.
  - **Choosing (b) later means declaring a delta.** It would move this fixture out of MATCH and into the known-deltas list, which is the honest way to do it, and a reason would have to be better than "it feels earlier".

## D-059: The report reads twice as fast, and the index that does it is partial on purpose (2026-09-18)

- **Status:** accepted. Plan item M7.
- **Context:** `nilometer report` took about 16.5 seconds on a real database, and one view was 55% of it: `obs_unattributed_usage` spent about 8.9 seconds returning one row per window. The cause is `window_reading_pairs`, which counts the distinct responses between two status line readings with a subquery run once per pair. That subquery filters `parsed_lines` by class and a timestamp range with no session, and every index led with `session_id`, so each of hundreds of pairs scanned the whole table.
- **What was tried, and measured, as medians of three runs on a real database:**

  | | no index | index on `(class, timestamp_utc)` | partial index |
  |---|---|---|---|
  | `obs_unattributed_usage` | 9347 ms | 1794 ms | **1236 ms** |
  | `obs_lockout_time` | 2296 ms | 3391 ms | 2313 ms |
  | `obs_sessions_not_resumed` | 1157 ms | 1740 ms | 1167 ms |
  | every report view | 17281 ms | 13633 ms | **9285 ms** |

- **Two things were wrong on the way here, and both were found by measuring rather than reasoning:**
  - **The first diagnosis was wrong.** The obvious fault was that `obs_unattributed_usage` asked `window_reading_pairs` four correlated questions per window, so the first fix computed the pairs once and grouped them (migration 017). On its own that made the view **worse** — 9.0 s to 15.8 s — because the outer repetition was never the cost; the per-pair subquery was, and grouping forced it for every pair instead of letting the planner skip it.
  - **A plain index fixed the wrong thing too.** It cut the slow view to 1.8 s but made eight other views slower by 270–1070 ms each, because the planner started reaching for it in the window views, which filter by session and time. A partial index can only be used by a query carrying the same `WHERE` clause, so it serves this subquery and is invisible to everything else.
- **Decision:** keep both changes together — the grouped view (017) and the **partial** index `parsed_lines_request_time ON parsed_lines (timestamp_utc) WHERE class = 'request'` (018). The grouped view is a pessimisation alone and nearly doubles the gain once the index exists.
- **Consequences:**
  - **Not one number moved.** `report --json` on a real database is byte-identical before and after, and that was checked after every step, not once at the end. End to end the command went from about 16.5 s to about 7.7 s.
  - **A test now asserts the indexes exist**, and that this one is partial. Removing the migration fails it. Nothing in the suite measures time, so without that test a later migration could drop the index and only a person would notice, months later.
  - **Ingest writes are slightly slower**, by one small index. A line is written once and these views are read on every report.
  - **This does not decide the metric's future.** `obs_unattributed_usage` still can't be nonzero on real status line data ([D-044](decisions.md)) and may be relabeled or dropped at the review of a month's use. Making it fast doesn't argue for keeping it; if it goes, this work goes with it.

## D-060: A first run says what to do next, and deleting the data is explicit and itemized (2026-09-18)

- **Status:** accepted. Closes R2.5, the last item before other people use this.
- **Context:** Two moments were never designed, only inherited — the first five minutes and the last.
  - **The first run printed forty lines of nothing.** Every section correctly said "no data yet" and none of them said what produces data, that the two sources arrive separately, or that usage percentages need a terminal. A new user read a page of zeros to learn that nothing had happened.
  - **There was no way to remove the data.** `uninstall` restores the settings file and keeps everything recorded, which is right by default and a dead end for someone who tried the tool and wants it gone. The README didn't say where the data was or how to delete it either.
- **Options and decisions:**
  - **The first run:** (a) leave the empty sections; (b) add a line at the top of them; (c) replace them until there is something to report. **Decision: (c).** A first run has no coverage to state, so there is no number the sections are protecting. `--json` is untouched, so anything reading the report programmatically still sees every key.
  - **Deleting data:** (a) document a manual `rm`; (b) `uninstall --delete-data`. **Decision: (b).** A documented `rm -rf` on a path the user has to assemble is how the wrong directory gets deleted. The flag is opt-in and never implied: plain `uninstall` keeps everything and now names the flag, so it can be found without the README.
  - **What gets deleted:** (a) the data directory; (b) only the files Nilometer writes, then the directory if nothing else is left. **Decision: (b).** A `--data-dir` can point at a folder holding other things, and deleting a directory because of its name would take those with it ([D-043](decisions.md) already refuses to touch shared folders). What was left behind is named in the output.
  - **What it prints:** the files removed, how many requests and readings they held, the span those requests covered, and that it can't be undone. The database holds copies of session logs Claude Code deleted under its own 30-day cleanup, so **that output is the only remaining record of what was there.**
- **Consequences:**
  - **Both are guarded by tests that were watched to fail**: removing the first-run branch, and removing the "only what Nilometer wrote" filter.
  - **A real bug came out of writing those tests.** Removing the emptied directory used `rm` without recursion, which refuses a directory; the end-to-end run had missed it because a foreign file was present, so the directory was never removed. It is `rmdir` now, which fails rather than succeeds if anything appeared since the check.
  - **`summarizeStoredData` returns null rather than throwing** when there is no database, because `--delete-data` runs on installs that never recorded anything.
  - **The README documents removal** beside privacy, including that only Nilometer's own files go.

## D-061: A removal is reported from the filesystem, not from the call returning (2026-09-18)

- **Status:** accepted. Found on a Windows machine during the public repository's first verification pass.
- **Context:** `uninstall --delete-data` printed that it had deleted four files, then printed the same four files under "left alone", and all four were still on disk. The self-contradiction was the clue: the code appended each name to `removed` as soon as `rmSync` returned, then listed whatever `readdirSync` still found.
  - **The cause is below Nilometer.** On Windows, `fs.rmSync` on a single path removes nothing when any component of that path holds a non-ASCII character. It throws nothing, and `force: true` hides that it did nothing. Reproduced with no Nilometer code involved on Node 24.12, win32; **not reproducible on macOS Node 24.21**, so a newer Node may fix it. `unlinkSync`, `rmdirSync`, and `writeFileSync` + `renameSync` all work on those same paths.
  - **Who it reaches:** anyone on Windows whose account name isn't ASCII, because the data directory defaults under the home directory. The same call sat in three more places:
    - `uninstall` reported *"Removed settings.json: init had created it"* while the file survived **with the hook still registered**, so the hook kept running and kept recording after a reported uninstall. That is the worst of them: a tool that says it is gone and isn't.
    - the install record and wrapped command survived `uninstall`.
    - a failed settings write would leave its temporary file behind.
- **Options:**
  - (a) Swap `rmSync` for `unlinkSync` and `rmdirSync`, which work on the affected paths. Necessary, and not sufficient: it fixes one diagnosed platform bug and leaves the next one silent.
  - (b) **Remove, then check the filesystem, and report what survived.** Chosen, with (a) inside it.
- **Decision:** (b). `removePath` walks a tree apart with `unlinkSync` and `rmdirSync`, swallows whatever the call throws, and returns `!existsSync(path)` — the answer comes from the disk, not from the API. Every caller reports only what is confirmed gone: `deleteDataFiles` splits `removed` from `failed`, `uninstall` carries `notRemoved` and **exits 1** when a file it meant to remove is still there.
- **Consequences:**
  - **The claim is now falsifiable, and false claims cost an exit code.** "Deleted" means checked. A file Nilometer wrote, tried to remove, and could not, is printed as still there, with a line saying nothing above claims it is gone.
  - **The guard is proven where it can be.** The Windows fault cannot be reproduced on macOS, so a test forces the same shape with a read-only parent directory: the unlink fails, the file survives, and the report has to say so. Reverting the check to `return true` fails that test. Without it, nothing on a POSIX machine exercised the failed path at all.
  - **Non-ASCII paths are now tested**, which nothing did before — a data directory under `données de test` is deleted and verified.
  - **This cannot be confirmed fixed from the machine that fixed it.** The verification belongs to the Windows machine that found it.
  - **A test can be wrong in a platform-specific way too:** the same pass found an assertion that slashed raw JSON text, where every backslash is escaped, so it only failed on Windows. Compare parsed values, not file text.

## D-062: `--delete-data` reports the deletion in every branch, including the ones that change nothing (2026-09-18)

- **Status:** accepted. Found on the Windows machine while verifying [D-061](decisions.md), and reproduced on macOS: not a platform fault.
- **Context:** `uninstall --delete-data` deletes the data before `describeUninstall` chooses its wording, and two of that function's four branches returned without ever mentioning it. So:
  - `uninstall --delete-data` on an install whose hook was already removed printed **"Nothing was changed."** and exited 0, with the data directory gone.
  - The same after a user replaced `statusLine` by hand printed **"It was left unchanged."**, with the data directory gone.
  - It also lost the request and reading counts and their span — which D-060 exists to print, because they are the only remaining record once the database holding logs Claude Code already deleted is gone.
- **This is D-061 pointing the other way.** One said a deletion happened that hadn't; this said nothing happened while it had. Both are the same fault: output written from what the code intended rather than from what occurred.
- **Options:**
  - (a) Refuse `--delete-data` when the hook isn't ours to remove. Rejected: someone who already uninstalled and now wants their data gone has a legitimate reason to run it, and refusing sends them to a hand-assembled `rm -rf`, which is exactly what D-060 avoided.
  - (b) **Report the deletion in every branch.** Chosen.
- **Decision:** (b). The two branches that leave the settings file alone now append the same deletion summary the others print, and "Nothing was changed" is only said when nothing was — the sentence becomes "the settings file was not changed" once data has gone.
- **Consequences:**
  - **Every path that deletes says so, with the counts.** Proven by a test over both branches that fails when the lines are dropped.
  - **The rule this leaves behind:** a message is assembled from what happened, not from which branch produced it. Both defects came from a branch describing its own intent while another part of the command did something it never mentioned.
  - **Verification found a second defect by doing the work, not by reading it.** D-061 was fixed and verified, and the verification pass then walked the neighbouring paths and found this. Checking a fix is worth more than checking the code that was changed.

## D-063: Everything the viewer prints is ASCII, and a test keeps it that way (2026-09-18)

- **Status:** accepted. Both beta testers are on Windows, which decided it.
- **Context:** A Windows console on a legacy code page decodes UTF-8 as CP437 or CP850, so the output's own punctuation arrived as mojibake. Observed on a supported platform: a coverage line read `02:27ΓÇô02:29`, and the middle dot used as a field separator throughout the report and `explain` garbles the same way. It is not a font, and it is not the user's setting to fix: the program chose characters its supported platform cannot render by default.
- **Options:**
  - (a) Keep the typography and tell Windows users to run `chcp 65001`. Rejected: that is handing the user a problem the tool created, in a README they read once, to fix output they see every day.
  - (b) Detect the console and degrade. Rejected: a second rendering path to test, on a platform already carrying the most platform-specific code.
  - (c) **Stay inside ASCII.** Chosen. `·` becomes `|` and the same-day coverage dash becomes `to`, which also made two adjacent lines say the same thing the same way.
- **Decision:** (c), with a test rather than a habit: `tests/wording/ascii-output.test.ts` renders the report, its JSON, and every `explain` view over an empty database and the report fixture, and fails on any character above U+007F. The test checks itself first, asserting it can see a middle dot and an en dash before it asserts there are none.
- **Consequences:**
  - **Only Nilometer's own wording is covered.** Repository names, model names and file paths come from the user's logs and may hold anything; the fixtures this renders over are ASCII, so a non-ASCII character in that output is the tool's own. `printable` still passes user text through unchanged, and a test asserts it.
  - **Claude Code's text is not ours to change.** Its limit message contains a middle dot, and the parser tests carry it verbatim. A blanket replace across the tests hit those too and was reverted: the same character means different things on either side of the boundary, and only the side this project writes is in scope.
  - **The guard is why this is a decision and not a tidy-up.** Without it the next ornamental character arrives with the next feature, and the person who finds it is on Windows.

## D-064: `nilometer verify` checks a user's own numbers against ccusage, and says nothing about their data (2026-09-18)

- **Status:** accepted. Built because a beta made the gap obvious.
- **Context:** The audit compares this tool against ccusage on committed fixtures (check A7), which proves the reading rules on data everyone can see. Nothing proved them on anyone's real logs. Testers are asked not to send reports — they hold prompts, file paths and project names — so a beta could report that the tool installs and runs, and nothing at all about whether its numbers are right. "Tell me if it breaks" is a thin use of somebody's week.
- **Decision:** a command that runs the same comparison where the logs are, and prints a result that can be sent to someone without sending the data: days compared, and any day, model and field where the two disagree. No path, repository name, session id or prompt text, asserted by a test.
- **What it compares, and why not more:**
  - **Tokens, not cost.** Cost needs both tools' price tables to agree, which is a different question from whether the logs were read the same way. A model with no price row here would otherwise report a "difference" that is [D-020](decisions.md) working.
  - **Only days both sides can see.** Ingestion keeps raw lines after Claude Code deletes a log ([D-002](decisions.md)); ccusage reads what is on disk now.
  - **A response counts if *any* copy of it survives, not the copy dedup kept.** This was found by running it: the first version excluded a response when the largest-output line's file was gone, and on a real machine that was 802 responses, making this tool look a third of a day short. One response is written to several lines and sometimes several files, and ccusage reads whichever survives.
- **The comparison rules moved into shipped code** (`core/verify/compare.ts`), shared by the audit and the command. Two implementations of "do these agree" would be free to drift, and the value of a reference implementation is that the comparison itself is trustworthy. A7 passing unchanged after the move is the evidence it changed nothing.
- **Consequences:**
  - **It uses the network**, by fetching a pinned ccusage through `npx` — the first thing in the installed tool that does. `SECURITY.md` said there was no runtime network access at all; it now names this command, what it reads, and that nothing is uploaded.
  - **Every failure path is testable offline.** The lookup and the spawn are injected, so "npx is missing" and "ccusage failed" are covered without a download, and the spawn plumbing is proven against a local process instead.
  - **It found something on the first real run**, which is the point: a handful of responses attributed to different days than ccusage puts them, conserved exactly across the boundary — the same magnitude missing from one day and present on the next. Nothing lost, an attribution question, and a fixture does not cover it.

## D-065: When the dedup rule cannot choose, the earliest line wins (2026-09-18)

- **Status:** accepted. Corrects a consequence claimed in [D-058](decisions.md), and found by `nilometer verify` on its first real run.
- **Context:** One API response is written as several lines and the largest `output_tokens` wins ([D-001](decisions.md)). When every line carries the **same** counts, that rule selects nothing, and the tie-breaks behind it ended on `line_number DESC` — the last line. Which line wins normally decides nothing, because the numbers are identical. At a day boundary it decides which day the response counts on.
  - *Observed on a real log set:* one response written three times across `23:59:57` to `00:00:01`, counted on the later day here and the earlier one by ccusage. It moved 4,680 output tokens and 590,251 cache reads between two days — conserved exactly, so nothing was lost and nothing was double-counted, but two days were wrong.
  - **D-058 overstated its evidence.** It said the reference implementation "counts it on the finishing day too", proven by a fixture. That fixture has *growing* counts, where the largest-output rule picks the last line on its own and both tools agree. It says nothing about the tied case, which is the only case where the tie-break matters. A fixture proves the shape it contains.
- **Options:**
  - (a) Keep the last line. Rejected: the reason D-058 gives for the final snapshot — "the line the tokens actually come from" — is satisfied by every tied line equally, so it picks none of them. The rule was doing unprincipled work.
  - (b) **The earliest of the tied lines.** Chosen.
  - (c) Match ccusage. Rejected as a reason, though it is the same answer: agreeing with the reference implementation is corroboration, not a principle.
- **Decision:** (b), migration 019. Among lines tied on `output_tokens` and sidechain status, the earliest timestamp wins; a line whose timestamp did not parse never wins on that alone. This is the rule this project already states for the same problem: [D-045](decisions.md) collapses duplicate readings and dates each by its response's first line, "when its numbers first existed".
- **Consequences:**
  - **Nothing changes where the counts grow.** The largest output still wins before this is reached, so case 18 and every ordinary streamed response are untouched.
  - **Fixture 19 pins the tied shape**, and the ccusage comparison reports MATCH on it. The independent Python reference implements the same tie-break, so the two agree by construction rather than by import.
  - **On real logs, this was the last disagreement.** `verify` went from 12 differences to 0 across 33 days.
  - **What it corrects in D-058:** not the decision, which stands, but the claim that the fixture proved agreement in general. It proved it for one shape.

## D-066: Nilometer checks the Node.js version first, stops below 24, and warns above it (2026-09-24)

- **Status:** accepted. Refines [D-057](decisions.md), which it leaves standing: Node 24 is still the one supported version. Amended by [D-094](decisions.md) (2026-10-22): Node 24 and 26 are both tested; other majors from 24 on warn.
- **Context:** A beta tester tried to install without Node.js at all, and the README gave one line of requirements. Getting it wrong is worse than it looks, because nothing on the install path stops a wrong version:
  - **`npm ci` only warns.** `engines` is `>=24 <25`, but npm doesn't enforce it unless told to.
  - **An older Node.js crashes without a word.** *Observed 2026-09-24 on Node 22.11.0:* `--help` works, then `ingest` and `report` both exit 139 (a segfault) the moment the database opens, with nothing printed. A user sees a crash, not "you need Node.js 24".
  - **A newer Node.js works.** *Observed the same day on Node 26.10.0:* `ingest` and `report` ran, and the whole suite passed (907 tests; two git-spawning tests timed out under load in the full run and passed when rerun alone, on 26 and on 24). This refines D-057's premise that "every major needs its own `better-sqlite3` build": the version in use ships one prebuilt binary per platform (`prebuilds/darwin-x64.node` and so on), not one per Node.js major. The crash runs in one direction only.
- **Options:**
  - (a) Documentation only. Rejected on its own: the people who most need the guide are the ones who skip it, and they still get a silent segfault.
  - (b) `engine-strict=true` in `.npmrc`, so `npm ci` refuses a wrong version. Rejected: it applies to every dependency's `engines`, and three development tools ask for `>=24.15.0`, so it would refuse the Node 24.12.0 the Windows test PC runs (the `EBADENGINE` warnings recorded in the README). It also checks only at install, not when an older Node.js runs an existing install.
  - (c) Refuse anything but 24. Rejected: it would stop a setup observed to work, and make someone downgrade for a failure nobody has seen.
  - (d) **Stop below 24 with a message; run above 24 with a one-line warning.** Chosen.
- **Decision:** (d). `checkNodeVersion` (`core/util/node-version.ts`) runs first in `cli/main.cli.ts`, which loads the rest of the program with a dynamic import only after it passes, because a static import would run before the check could. Below 24 it prints which version was found, that the database would crash, where the install guide is, and "Nothing was changed.", then exits 1. Above 24 it prints that newer versions aren't tested and runs. The messages go to stderr, so `--json` output is unaffected.
- **Consequences:**
  - **[`docs/requirements.md`](docs/requirements.md)** is the install guide both messages point to: how to check for Claude Code, Node.js 24, git, and Git for Windows, and how to install each, including how to get 24 rather than the newest release.
  - **The supported major is written in three places**, `.nvmrc`, `engines`, and `SUPPORTED_NODE_MAJOR`, and a test fails if they disagree. A test also fails if the entry point goes back to importing the program statically.
  - **Proven against real runtimes, not only in unit tests:** the built command under Node 22.11.0 prints the message and exits 1 where it used to exit 139, and under Node 26.10.0 it prints the warning and runs.
  - **Supporting newer Node.js is still a separate decision.** It would need a CI job per major, which D-057 declined. The warning keeps that honest in the meantime: newer versions are allowed, not claimed.
  - **The status line hook is unaffected.** It is a shell script and never starts Node.js ([D-056](decisions.md)).

## D-067: A limit hit's window and reset come from `quotaLimits` when present; the text is the fallback (2026-09-24)

- **Status:** accepted. Refines [D-004](decisions.md), whose premise that window and reset "exist only in the text" no longer holds for current versions, and keeps [D-023](decisions.md)'s precedence for the status line.
- **Context:** Re-inspecting [D-022](decisions.md) on the first hits after install (Claude Code 2.1.281) found a structured `quotaLimits` object on every limit-hit line, absent on the 2.1.214 hit D-004 was written from. It holds `rateLimitType` (`"five_hour"` on every hit examined), `resetsAt` (Unix seconds), `status`, `overageStatus`, `overageDisabledReason`, and a few others. The text parse still worked on every one, but it depends on wording, which has already changed across versions, and on a zone name in parentheses.
- **Options:**
  - (a) Keep parsing the text only. Rejected: it ignores an exact value in favor of a best-effort one.
  - (b) Replace the text parse with the fields. Rejected: older lines, including ones still in backfill, have no `quotaLimits`, and would lose a window and reset they have today.
  - (c) **Read both; prefer the field, fall back to the text, and say which was used.** Chosen.
  - For a value that is present but unusable (an unknown `rateLimitType`, a non-integer `resetsAt`): (i) map it to the nearest known window, or (ii) **report it and leave the field empty.** (ii), because a window like a per-model weekly limit mapped onto `seven_day` would be a guess shown as an observation.
- **Decision:** (c) with (ii).
  - **Storage:** `events` gains `quota_window` and `quota_resets_at_utc` (migration 020). `window`, `reset_text`, and `reset_at_utc` keep meaning "from the text", so nothing already stored changes meaning.
  - **Precedence is in SQL:** `logged_limit_hits` takes `COALESCE(field, text)` for window and reset, and gains `window_source` and `reset_source` (`log_field` or `log_text`). `obs_limit_hits_events` passes `reset_source` through, and a status line group still wins when one matches, as D-023 set.
  - **Read only what's recognized:** `rateLimitType` of exactly `five_hour` or `seven_day`; `resetsAt` as whole seconds from 1 to 253402300799.
  - **Report, don't fix:** line problems `unusable_quota_field` (the member), `quota_window_disagrees`, and `quota_reset_disagrees` (both values; resets under a minute apart agree, because reset text has minute precision). The field still wins where they disagree.
- **Consequences:**
  - **Both implementations follow the spec.** fixtures/README.md defines `quota_window`, `quota_resets_at`, `unusable_quota_fields`, and `quota_window_disagreements`. The Python reference and the loader agree on all 19 cases, including case 20, whose seven hits cover agreement, disagreement, unusable members, and absence. The reset disagreement is loader-only, since resolving reset text is (D-023), and is unit-tested instead.
  - **Real data didn't move.** Re-derived under parser version 5, a real database gave the same hits, the same lockouts with the same spans, and the same window and reset on every hit. Hits written by a version with `quotaLimits` now take them from the fields and older ones from the text, with no disagreements.
  - **The rest of `quotaLimits` is kept, not read.** It stays in `raw_lines`, so a later decision can use `overageStatus` and the others without re-ingesting.

## D-068: A usage percentage above 100 is a reading, not an error (2026-09-24)

- **Status:** accepted. Corrects the range in [D-008](decisions.md) and the `statusline-collector` validation table.
- **Context:** Spool validation accepted `used_percentage` from 0 to 100 for plan windows, on the premise that only a spend limit can pass 100. *Observed 2026-09-24 (Claude Code 2.1.281):* during a 5-hour lockout the status line reported that window at several values just above 100%. All were flagged `invalid_percentage` and left out, so the report showed a peak well below 100% for a window where the limit was hit, and the status line's own limit detection missed that lockout; only the log caught it. The rule was built to keep bad values out, and it kept out real ones.
- **Options:**
  - (a) Keep 0 to 100. Rejected: it hides the readings that show a limit being hit, and understates peak and last observed usage for exactly those windows.
  - (b) Clamp to 100. Rejected, as D-008 already rejected it: a recorded value is stored as recorded.
  - (c) Accept any value up to some cap, say 200. Rejected: nothing observed motivates a cap below the existing check for an epoch in the percentage (Claude Code bug #52326), and an invented cap would be a guess.
  - (d) **Accept every non-negative number below the epoch check, for every window.** Chosen.
- **Decision:** (d). `validateWindow` flags only a negative or non-numeric percentage as `invalid_percentage`; a value of 1e9 or more stays `invalid_epoch_in_percentage`. Parser version 6 re-derives stored readings.
- **Consequences:**
  - **Peak and last observed usage can read above 100%**, as recorded. The views needed no change: limit detection already used `>= 100`, and burn rate already skips windows at or over the limit.
  - **A status line hit can start at a reading above 100**, when no reading of exactly 100 was captured. That lockout then merges with the logged hits as D-023 describes, with the payload's exact reset.
  - **Tests:** 101, 105 and 999,999,999 validate; −1 still doesn't. A hand-computed scenario with readings of 80, 100, 103 and 101 gives a peak of 103 and a last reading of 101, and fails under the old rule. Tests that used 101 as their example of an invalid reading now use −1, keeping what they test.

## D-069: The hook appends each spool line with one write (2026-09-24)

- **Status:** accepted. Refines [D-008](decisions.md) and [D-018](decisions.md): same hook, same line format (`hook_version` stays 1), one write per line.
- **Context:** The hook built the whole line and appended it with `printf '%s\n' "$line" >>spool`, on the premise that one command is one write. It isn't. *Observed 2026-09-24:* after a reset, several sessions resumed at once and their hooks appended together. One line was split exactly 2,048 bytes in, with another hook's complete line between its two pieces. Both readings were lost, and ingest reported them as malformed, as designed. `/bin/sh` on macOS is bash 3.2, whose `printf` wrote in 2,048-byte pieces, and real spool lines are 2.5 to 3.5 KB, so nearly every line was exposed. The skill had accepted interleaving of "long" lines as a limit; in practice every line was long.
  - **Reproduced:** 20 hooks at once, five rounds, with 3 KB payloads corrupted 4 to 7 lines in every 100. With 12 KB payloads, 4 to 17 lines in every 60.
- **Options:**
  - (a) Keep `printf` and accept the loss. Rejected: every concurrent burst risks it, and bursts happen exactly when several sessions resume after a limit.
  - (b) A lock around the append (`mkdir` as a mutex). Rejected: a hook killed while holding it leaves a stale lock, and stale-lock handling adds waiting and complexity to every turn.
  - (c) Write the line to a second temp file, then append it with `cat`, which copies a small file in one write. Worked, but a second `mktemp` added about 11 ms per turn at the median.
  - (d) **Reuse the payload's temp file for the line, then append it with `cat`.** Chosen. Once `$line` holds the base64 and the wrapped command has run, the payload file is no longer needed. One extra process, no second temp file, and no second name in `/tmp`.
- **Decision:** (d). `printf '%s\n' "$line" >"$tmp" && cat "$tmp" >>spool`, inside the same error handling as before.
- **Consequences:**
  - **Measured:** 0 corrupted lines in 900 with payloads of 3 KB, 12 KB and 60 KB (lines up to about 80 KB), against the reproduction above. Cost: about 4 to 8 ms more per turn at the median on the development machine, from the one `cat`.
  - **A regression test** runs 20 hooks at once, three rounds, with 12 KB payloads, and checks every line decodes to a payload sent. It failed three runs out of three against the old hook, at positions just past multiples of 2,048, and passes on the new one. CI runs it on macOS, Linux, and Windows under Git Bash.
  - **Installed hooks don't change by themselves.** `init` copies the hook into the data directory ([D-056](decisions.md)), so each machine needs `nilometer init` after updating. `init` reports when it refreshed the copy.
  - **If a line ever interleaves anyway,** ingest still reports it as malformed and never repairs it.

## D-070: The GUI is a static HTML report, built before the Phase 8 review (2026-09-25)

- **Status:** accepted. An early exception to [D-031](decisions.md)'s hold on a GUI, which deferred it to the Phase 8 review. **The review (2026-10-13, [D-074](decisions.md)) kept the page as the main view; [D-084](decisions.md) organizes it in tabs.**
- **Context:** Using the report for a week and a half answered the question the review would have asked: the tables were correct but hard to read at a glance, while a single hand-drawn chart of one lockout made the data clear at once. The concepts drawn on 2026-09-18 (usage windows as graduated columns, a seam between observed and projected, every figure opening its events) and the principles constrain what any interface may draw. How it's delivered was the open part.
- **Options for delivery:**
  - (a) **A static HTML report,** `nilometer report --save --html`. Chosen.
  - (b) A local web dashboard (`nilometer serve`). Rejected for now: a process to start, stop, and keep from answering other machines, for the same charts. The static report's chart code would carry over if a snapshot proves too limiting.
  - (c) A menu-bar or tray overlay. Rejected: a live display, which D-031 set aside because Claude Code's `/usage` already shows it, and a native build per operating system.
  - (d) Charts in the terminal. Rejected: the ASCII-only rule ([D-063](decisions.md)) rules out the block and braille characters that make terminal charts readable.
  - (e) A VS Code panel. Rejected: the extension never runs the status line ([D-029](decisions.md)), so it would live where half the data doesn't come from.
- **Options for timing:** (a) **build now**, chosen, because the report adds an output and changes no number, so it can't disturb the data Phase 8 is collecting, and the review can then judge the interface after two weeks of use; (b) record the design and wait for the review, rejected as waiting on a question already answered.
- **Options for the main picture:** (a) one column per usage window, filled to its peak with a tick at the last observed reading (the gauge); (b) a continuous line of usage over time; (c) **the gauge as the main view, with a window's line over time opened by clicking its column.** Chosen: the gauge answers how full each window got, and the line explains how it got there, which a single lockout chart showed is the clearest way to read a burst.
- **Decision:**
  - **One self-contained file,** written next to the text and JSON copies when `--save` and `--html` are given. No server, no background process, and no network requests: charts are hand-drawn SVG and the data is embedded, so the "makes no network requests" promise holds. No chart library: a static file can't load one from a CDN without breaking that promise, and bklit-ui needs React and a build step.
  - **The same views as the text report,** so the two can't disagree. Observed above a visible seam, projected below it, as the text report orders them. Every chart carries the span it covers.
  - **Every bar, column, and point opens the events behind it,** embedded in the file so it works offline. The file therefore holds session IDs, like `explain` output, and gets the same privacy note.
  - **No Pro or Max limit line on the usage chart.** Nothing records what another plan's window holds (D-009), and "which plan would have been enough" is a counterfactual (principle 3). Plan prices appear only as the prices entered, beside observed tokens at API list price, below the seam.
- **Consequences:**
  - **Tests hold it to the text report's rules:** the banned-phrase guard runs over the HTML's text, a snapshot pins the page, every drawn bar, column, and point must carry its events, and both themes and a table view are required.
  - **Checked on real data** against the text report, number for number, before release.
  - **The Phase 8 review still decides** whether the interface stays, grows into a dashboard, or goes, now with two weeks of use behind the answer.
  - **The text report's first-run rule now counts limit hits (decided 2026-09-25).** It printed "Nothing has been recorded yet" when a database held no readings and no requests, even with limit hits in it, while the HTML page saved beside it drew those lockouts. The G1.6 verifier found the two copies of one save disagreeing. Options: (a) count limit hits in the first-run check, chosen, since a hit is recorded data and hiding it drops an interruption (principle 1); (b) have the page follow the text report's rule, rejected, since it would hide the same hits in both. `hasNoData` in `viewer/render.ts`, with a test that fails under the old rule.

## D-071: The Python reference reads Unix seconds without the platform's C runtime (2026-10-05)

- **Status:** accepted. Found by the first Phase 8 weekly audit on the Windows PC.
- **Context:** A6a failed on Windows with 117 of 118 tests passing. `parse_quota_limits` in `scripts/fidelity/reference.py` turned `quotaLimits.resetsAt` into a date with `datetime.fromtimestamp`, which goes through the C runtime. On Windows that raises `OSError: [Errno 22]` for any time past about the year 3000, so the upper bound the README accepts, `253402300799` (9999-12-31T23:59:59Z), could not be read there. The macOS audit never showed it. The TypeScript loader was never affected: `new Date(seconds * 1000)` is defined by JavaScript, not the platform, up to the year 275760.
- **Options:**
  - (a) Lower `MAX_RESETS_AT` to what Windows can convert. Rejected: the reference would then disagree with the loader and the README about which values are readable, and the suite exists to catch exactly that.
  - (b) Skip the bound test on Windows. Rejected: a skip hides a reference that can't read a value the loader accepts.
  - (c) **Add the seconds to a fixed 1970-01-01 UTC datetime.** Chosen: plain arithmetic, the same on every platform, and the same result wherever both work.
- **Decision:** (c), `UNIX_EPOCH + timedelta(seconds=...)`. It was the reference's only `fromtimestamp`.
- **Consequences:**
  - **The existing test is the guard.** `QuotaLimitsTests.test_reset_bounds` already failed on Windows. On macOS it was proven with a stand-in `fromtimestamp` that raises past the Windows limit: the old code failed under it and the new code passed.
  - **Any later date conversion in the reference** should avoid `fromtimestamp`, `utcfromtimestamp` and `time.gmtime` for the same reason.

## D-072: A data directory moved to a new computer keeps its readings and its repositories (2026-10-07)

- **Status:** accepted. A one-time operation on one install, recorded because it settles how a move is done until repository aliases exist ([D-028](decisions.md)).
- **Context:** The maintainer's Mac was replaced during Phase 8, and the new account has a different home directory name. The old data directory arrived as a zip: the database, the status line spool, the hook, the install record, and the saved reports. The session logs did not come with it; the database already holds copies of them ([D-002](decisions.md)). Three things in it still named the old home directory:
  - **The spool's file record.** `source_files` keys a file by `(root, relative_path)`, and the spool's root is the data directory. At the new path, the next ingest would have read the whole spool again as a new file and stored every reading twice, since raw-line identity is per file.
  - **Repository roots.** Every cached root in `repositories` was under the old home directory. On the new computer each would have been re-checked, found missing, and kept as "directory no longer exists". Each project would then have shown as two rows, its old path and its new one.
  - **The install record and the status line command.** Both pointed at the old settings file and the old hook. The migrated `settings.json` still ran the old path, which doesn't exist on the new computer, so the status line recorded nothing there until `init` ran again.
- **Options for the spool:**
  - (a) Let ingest read the spool at its new path as a new file. Rejected: every reading stored twice.
  - (b) **Point the spool's existing `source_files` row at the new data directory.** Chosen. The new file's inode differs, so ingest re-reads it from byte 0 (D-003), every line already stored is a no-op by content hash, and only the lines appended after the old computer's last ingest are added.
- **Options for repositories:**
  - (a) Leave the old roots, labeled missing. Rejected: it splits every project in the by-repository table.
  - (b) Build repository aliases now. Rejected for now: the backlog defers them until needed, and a move is the case that needs them, but a feature isn't built to finish a data migration.
  - (c) **Rewrite a cached root only where git confirms a repository at the translated path** (`git -C <new path> rev-parse --git-common-dir` returns `<new path>/.git`). Chosen. The `cwd` values copied from the logs are left exactly as logged. Ingest's own re-check (D-028) then carries each root forward as `last_known`, labeled a git repository because its root exists.
- **Decision:** (b) for the spool, (c) for repositories. Then `init` re-pointed the status line, after the install record was given the new settings path. The record's `backupPath` became null, because the old computer's settings backup didn't move. The new computer's own short-lived database was set aside, and its requests were read again from its logs, which are still on disk.
- **Consequences:**
  - **Checked on real data.** After the merge:
    - The spool has one file row and no repeated lines.
    - The usage-window section of the report matches the old computer's last saved report line for line.
    - July to September at API list price, and all 18 limit hits, match it exactly.
  - **20 of 21 repository roots joined their new paths.** The one missing from the new computer, and the working folders that were never repositories (the home directory, a temporary folder), stay labeled "directory no longer exists". That is correct, because they don't exist there.
  - **`resolved_via = 'last_known'` is stretched slightly.** Git verified the old path on the old computer and the new path on this one, not one path on one machine. A query that needs the distinction can compare `cwd` with `repo_root`.
  - **A second move should get a command, not a repeat by hand.** The alias table D-028 describes would make the repository part a user-entered mapping. The spool part belongs in that command too.
  - **`init` and `ingest` don't notice a status line command whose hook file is missing.** The hook never runs, so `hook-errors.log` has nothing to record. Whether to warn about it is a Phase 8 review question, not part of this decision.

## D-073: The private-term scan takes repository names only from roots git confirmed (2026-10-07)

- **Status:** accepted. Refines the private-term gate (A22) behind the export and the public clone's pre-push scan.
- **Context:** The gate builds its terms from the denylist, session IDs, Claude Code's project folder names, and the last segment of every repository in the maintainer's database. "Repository" there meant the `repository` column of `request_repositories`, which falls back to the working folder itself when git found no repository. After the D-072 merge, those fallbacks included the home folder, Downloads, Desktop, `~/.claude/projects`, a `memory` folder, and a temporary `tasks` folder. Their names are ordinary words, so the scan reported 381 findings in files that hadn't changed, and any export or push would have been blocked.
- **Options:**
  - (a) Add the words to the gate's list of allowed public terms. Rejected: every new folder Claude Code is started in can add another word, so the gate would break again on the next one.
  - (b) **Take repository terms only from rows with a git-confirmed root** (`repositories.repo_root IS NOT NULL`: resolved by git directly, carried forward as last known, or found through a parent folder). Chosen. A folder that was never a repository has no project name to protect, as a rule. The exceptions are private folder names without git, and those go in the denylist by hand.
  - (c) Skip short or dictionary words. Rejected: real repository names are often ordinary words, so this weakens the gate exactly where it matters.
- **Decision:** (b), in `collectTerms` (`scripts/export/export.ts`). On the maintainer's data it dropped 14 names: ten ordinary folder words, and four project folders that were never git repositories. Those four were added to the denylist, together with the new computer's account and host names.
- **Consequences:**
  - **Proven both ways.**
    - A new test fails on the old query, which returned a never-repository folder and a missing folder with no root as terms, and passes on the new one.
    - On real data the export went from 381 findings to 0.
    - Two real repository names written into a carried file were still flagged.
  - **A private project kept outside git is no longer caught automatically.** It needs a denylist line. The cost is accepted, because the alternative fails on every ordinary folder name.

## D-074: The Phase 8 review: what a month of use decided (2026-10-13)

- **Status:** accepted. The review that [D-031](decisions.md) and [D-070](decisions.md) deferred to. Refines both.
- **Context:** v1 ran for 30 days on real use, from 2026-09-13 to 2026-10-13, on two Macs in turn (D-072) and a Windows PC. On the maintainer's data at the review:
  - 31 limit hits across 6 lockouts. 1 hit came on the plan before the upgrade; 30 came after, 4 of their 5 lockouts in the last three days.
  - 11,361 status line readings and about 23,000 requests.
  - Weekly passes 1 and 2: every audit passed, and `verify` matched ccusage on every day both tools can see, on both platforms.
- **What the maintainer reported:**
  - **The page, not the numbers.** They read the HTML page's charts, not the text report or the ingest output. That was the reason for building the page (D-070).
  - **No live view.** Claude's own `/usage` already shows live percentages, and this tool exists to show what `/usage` can't: what happened across weeks.
- **Decisions:**
  - **The HTML page stays, and becomes the main view.** D-070 left whether the page stays, grows, or goes to this review. A change to a metric is done only when it shows on the page, not only in the text report. The page gets tabs ([D-084](decisions.md)).
  - **Changes to headline numbers, each in its own entry:**
    - limit hits split by plan period ([D-075](decisions.md))
    - a hit's position read past attachment lines ([D-076](decisions.md))
    - Claude Code's own resumption shown ([D-077](decisions.md))
    - status-line-only lockouts built from counted readings ([D-078](decisions.md))
  - **Unattributed usage leaves the report** ([D-079](decisions.md)).
  - **Found during the phase, each in its own entry:**
    - refused-and-retried requests become their own event class ([D-080](decisions.md))
    - `report` warns when the status line's hook file is missing ([D-081](decisions.md))
    - `report --html --open` ([D-082](decisions.md))
    - a window is open only until its reset time, and "open" says as of which reading ([D-083](decisions.md))
  - **Not now:**
    - **Saying a lockout "wasn't total"** (one subagent got responses during one lockout): seen once, cause unknown.
    - **A warning that recorded days aren't representative:** the days without readings held about 3% of requests from 2026-09-14 to 10-12, so the bias is small. The finding is recorded; no warning is shown.
    - **Main session against subagents:** it describes how someone works, not their subscription. Stays in the backlog.
    - **Repository aliases or a move command** (D-028, D-072): one move so far. Stays in the backlog.
    - **Other uses for the tool** (a separate notes file): no action.
  - **The plan for v2 ([D-031](decisions.md)):**
    - The live features are dropped: the status bar display, `watch`, the tray app, and the background agent. Nothing in a month of use called for them, and `/usage` covers live state.
    - **Combining data from several machines** is the one v2 candidate. A machine move (D-072) and a PC whose data never meets the Mac's both showed the need.
    - The public release has already happened (D-047, D-054).
  - **The `explain` criterion is met through the page.** "Every number checked once with `explain`" becomes "every kind of chart clicked through once, and the page checked against the text report on the same data", because the page is how the numbers are read.
- **Consequences:**
  - **Phase 8 closes on its use period.** Its remaining checks finish by 2026-10-26: weekly passes 3 and 4, the three new line types, and the chart click-through.
  - **The changes are built page first.** Tabs come first, because the other changes need somewhere to appear.

## D-075: Limit hits are counted per plan period (2026-10-13)

- **Status:** accepted, not built. From the Phase 8 review (D-074).
- **Context:** The plan price table already records which plan applied from which month (D-027), but only the API-list-price projection reads it. The interruption metrics span from the oldest backfilled log (D-004), so "31 limit hits across 6 lockouts" mixes 1 hit on the plan before an upgrade with 30 after it. Principle 5 holds, since the date range is shown, but the number still misleads, because the plan changed inside that range.
- **Options:**
  - (a) Keep one count, and add the plan change to the span note. Rejected: the reader still has to split the number in their head.
  - (b) **Count hits, lockouts, and elapsed lockout time per plan period, using the periods `plan-price set` already records.** Hits before the first entered plan form their own period, labelled "no plan entered". Chosen.
  - (c) Ask for plan dates separately. Rejected: a second place to enter the same fact.
- **Decision:** (b). Each plan period is a row with its own span. A lockout that crosses a period boundary belongs to the period its first hit falls in, so it is never split or counted twice.
- **Consequences:** plan periods are months (D-027), so a mid-month upgrade is placed in the month it was entered for. The span note says so. The page draws the periods as separate lanes on the interruptions timeline.
- **Built 2026-10-13 (step G2.2), with one judgment made while building:** the metric-structure test forbade any observed view from reading `plan_prices`, even indirectly, because it holds prices.
  - **Options:**
    - (a) Drop `plan_prices` from the guard's list. Rejected: an observed view could then read a price.
    - (b) Copy plan names into a table of their own. Rejected: two places to enter one fact.
    - (c) **A helper view, `plan_periods`, that reads only `plan_prices`' months and plan names.** The guard lets an observed view reach `plan_prices` through `plan_periods` and nowhere else. A test pins `plan_periods` to `plan_prices` alone and fails if it reads `usd_per_month` or selects `*`. Chosen.
  - **Proof:** a synthetic observed view that reads `plan_prices` directly is still reported as a leak.
  - **What it adds:**
    - `obs_interruptions_by_plan`, beside the tagged events in `obs_limit_hits_by_plan_events` and `obs_lockout_by_plan_events`, with `explain by-plan`.
    - Hits with no time count in a "time unknown" row, so the rows always add up to the totals. On real data: 31 hits and 11 h 20 m split as 1 hit and 2 h 48 m on the plan before the upgrade, and 30 hits and 8 h 32 m after it.
  - **Shown only once a plan is entered:** before that, every row would be "no plan entered" and repeat the totals.

## D-076: A limit hit's position looks past attachment lines (2026-10-13)

- **Status:** accepted, not built. Refines [D-021](decisions.md). From the Phase 8 review (D-074).
- **Context:** D-021 reads only a hit's direct parent. Newer Claude Code versions insert `attachment` lines between a request and what it answered: token reminders, memory, queued commands. By the end of Phase 8, 24 of 31 hits were "position unknown", which made the mid-task count (1) close to meaningless. Following each unknown hit's parent chain past attachment lines:
  - 19 land on a tool result (mid-task)
  - 3 land on a prompt (turn start)
  - 2 land on a meta line and stay unknown

  14 attachment types appeared in those chains, and `total_tokens_reminder` was the most common.
- **Options:**
  - (a) Keep D-021 as it is. Rejected: "unknown" swallows most hits.
  - (b) Walk past every attachment line. Rejected as stated: some attachment types may be the input the request answered, not metadata about it. `queued_command` looks like one.
  - (c) **Walk past attachment types known to be metadata. Classify each type seen in the logs as pass-through or as ending the walk, and treat a type not yet classified as ending it, with the position unknown.** Chosen.
- **Decision:** (c). A new attachment type therefore can only leave a hit unknown; it can never quietly move one to mid-task. Each hit records how many attachment lines were passed, so `explain` shows the walk.
- **Consequences:**
  - Before building, every attachment type in the logs is checked by structure (keys and type only) and listed with its classification. `queued_command` gets a decision of its own.
  - A fixture covers a hit behind one attachment, behind several, and behind an unclassified type.
  - The mid-task count is expected to change sharply, so the change gets its own audit on real data.
- **Built 2026-10-13 (step G2.3, migration 022).**
  - **The survey:** 37 attachment types in real logs, classified by their keys alone. Of those, 36 are walked past: reminders, session context, tool and skill listings, notes on a tool call, notes on files and thinking, and the file or plan-exit lines that travel with a prompt or tool result.
  - **`queued_command` is decided by its own fields:**
    - A task notification (`commandMode: task-notification`, 247 of 271) is automatic, and walked past.
    - A message typed by a person (11) or sent by another session (13) is input delivered into a running loop, which is neither mid-task nor a turn start. It stops the walk, position unknown.
  - **The rule lives in `attachment_walk`;** a type it doesn't list stops the walk.
  - **Each hit carries `attachments_passed`,** and `explain` prints it, e.g. "position mid task, past 2 attachment lines".
  - **A walk stops at 50 steps;** the longest real one is 9.
- **On real data:** mid-task moved from 1 to 20 of 31 hits, turn start from 6 to 9, and unknown from 24 to 2. The two still unknown end on meta lines, which D-021 leaves unknown. The total is unchanged.
- **Cost:** the report on a month of real data went from about 34 s to about 39 s.

## D-077: Claude Code's own resumption after a limit hit is shown (2026-10-13)

- **Status:** accepted, not built. Refines [D-022](decisions.md), which said a structured marker would need its own ADR. From the Phase 8 review (D-074).
- **Context:** D-022 found on 2026-09-24 that Claude Code marks its own resumption with an `isMeta` user line of `origin.kind: "auto-continuation"`. By the end of Phase 8 there were 6 such lines, every one within an hour after a limit hit's reset in the same session. The report still says only "reset to next Claude Code request", which doesn't tell the reader who continued.
- **Options:**
  - (a) Keep reporting the next request only. Rejected: the marker is structured and observed, so leaving it out drops information (principle 1).
  - (b) Label any quick continuation as automatic. Rejected: that infers from timing, which D-022 rejected.
  - (c) **Show the marker where it was logged: "resumed by Claude Code (logged auto-continuation)". Otherwise show the next request as now.** Chosen.
- **Decision:** (c). Only the logged marker earns the label. A background workflow restarting its subagents leaves no marker (D-022), so it stays unlabelled.
- **Consequences:** "Sessions not resumed" is unchanged. The page shows the marker on the lockout timeline.
- **Built 2026-10-13 (step G2.4, migration 023).**
  - **Matching:** a marker belongs to the latest logged hit before it in its own session, and through that hit to its lockout. `obs_lockout_intervals` counts each lockout's markers and the delay to the first. `obs_auto_continuation_events` lists them.
  - **Where it shows:**
    - each lockout line of the text report
    - a second group in `explain lockout`
    - a ring at the end of the lockout's bar on the page, with a table column and a line on the overview
  - **On real data:** 6 markers, all 46 s to about 5 min after a reset: 3 sessions after the 2026-09-24 afternoon lockout, 1 after 2026-10-11, 2 after the 2026-10-13 morning one.
  - **Performance, with one judgment:** the first version found each marker's hit through the merged limit-hit view, which SQLite evaluated per marker, and the real-data report went from about 39 s to 126 s.
    - **Options:**
      - (a) Accept it. Rejected: three times slower for a count of 6.
      - (b) Store the matches in a table at ingest. Rejected: a derived table to keep in step with every rebuild.
      - (c) **Find the hit from the raw limit-hit lines in a helper view (`auto_continuation_marks`), and compute lockout membership once per view.** Chosen. It gives identical output, and the report takes 42 s.

## D-078: A status-line-only lockout starts from a counted reading (2026-10-13)

- **Status:** accepted, not built. Refines [D-023](decisions.md) and [D-024](decisions.md). Found 2026-09-25 by the G1 verifier, and decided at the Phase 8 review (D-074).
- **Context:** `status_limit_groups` builds hits seen only in the status line from every reading, including readings observed after their own window's reset (the payload lag D-024 describes). A group whose first at-limit reading came after the reset draws a lockout of 0 s, from a hit to a reset it already passed.
- **Options:**
  - (a) Keep it and explain the 0 s. Rejected: a lockout that never happened is not an observation.
  - (b) **Build the groups from counted readings only (`after_reset = 0`).** Chosen. It's the rule every other window metric already follows.
- **Decision:** (b), with a scenario test: an at-limit reading after its reset makes no group; one before it makes a group, as now.
- **Consequences:** no current real data changes. Every real hit so far is in the logs, and none is seen only in the status line.
- **Built 2026-10-14 (step G2.6, migration 024).**
  - **The change:** `status_limit_groups` takes at-limit readings only where `after_reset = 0`.
  - **The test:** an at-limit reading 30 s after its reset makes no group; one an hour before its reset makes a group and a 3,600 s lockout. Without the migration, both tests fail.
  - **Real data:** 5 groups, 0 status-line-only hits and 6 lockouts, the same before and after, as predicted. None of the 23 real at-limit readings came after its reset.

## D-079: Unattributed usage leaves the report (2026-10-13)

- **Status:** accepted, not built. Settles [D-025](decisions.md)'s falsifier in the direction [D-044](decisions.md) predicted. From the Phase 8 review (D-074).
- **Context:** D-044 showed that every fresh status line reading follows a request in its own session, so a rise "with no Claude Code request in between" can hardly be seen from status line data. Over Phase 8: 49 windows, the metric 0 in every one, and only 12 of 8,738 reading pairs with no request between them.
- **Options:**
  - (a) Keep it, relabelled. Rejected: a number that can't be nonzero tells the reader nothing, and a relabel doesn't change that.
  - (b) **Remove it from the report and the page.** Keep the view, so `explain unattributed` still works for anyone checking this decision. Chosen.
  - (c) Drop the view too. Rejected: the view is what shows the metric is always zero.
- **Decision:** (b). The README keeps the point in "What this cannot see": usage from the web, mobile, and other machines is in the account-wide percentages, and nothing local can separate it out.
- **Consequences:** the README's metric table and roadmap entry for unattributed usage are updated when this is built.
- **Built 2026-10-14 (step G2.7).**
  - **What went:** the section left the text report, its JSON, and its labels. The page never drew it.
  - **What stayed:** the view and `explain unattributed`, listed as an explain-only view (`EXPLAIN_ONLY_VIEWS`). The view-coverage test names it, so dropping a metric from the screen is never silent.
  - **The README:**
    - The metric's row is gone, and the roadmap entry records the decision.
    - "What this cannot see" no longer claims the tool reports *that* budget was spent elsewhere. It now says the readings mix that usage in and can't separate it.
  - **Real data:** the report lost exactly the section's 56 lines and changed nothing else.

## D-080: A request refused by one model and retried by another is its own event (2026-10-13)

- **Status:** accepted, not built. Found in Phase 8 weekly pass 2. From the Phase 8 review (D-074).
- **Context:** Claude Code writes a `system` line with subtype `model_refusal_fallback` when a model refuses a request and another model retries it. It names `originalModel`, `fallbackModel`, `requestId`, and a refusal category. On real data there were 4 such lines, and none of their `requestId`s appears on any request line. So if a refused request used budget, no token record of it exists, and ccusage can't see it either. Today the line is classed `ignored_type`.
- **Options:**
  - (a) Leave it ignored. Rejected: it is the only place the refusal is recorded.
  - (b) Price the refused request. Rejected: no token count exists, so any number would be invented (principle 1).
  - (c) **Class it as an event (like `api_error`), keeping both models and the `requestId`, and count it in the ingest report.** Chosen.
- **Decision:** (c). Whether the report shows a count ("requests refused and retried with another model") is decided when there's more than one week of data.
- **Consequences:** a fixture with a fallback line, a request line from the fallback model, and no line from the refused request. The refusal category is stored but never shown on the page.
- **Built 2026-10-14 (step G2.8, migration 025, parser version 7).**
  - **The class:** `model_fallback` is rule 7 of the classification, before `ignored_type`. Its events carry `fallback_original_model`, `fallback_model` and `fallback_request_id`, null on other classes, as D-067's fields are. `refusal_category` is stored in `events`, but not in any output.
  - **The ingest summary** counts "requests refused and retried with another model" apart from errors and retries.
  - **The rebuild:** `parsed_lines` and `events` are rebuilt for their CHECK constraints in SQLite's legacy rename mode. A modern rename re-checks every view and fails while the old table is dropped.
  - **Fixture 22:** written by hand. The Python reference and the loader both matched it on first run. The 21 earlier fixtures gained a zero count and null fields, and ccusage shows no new delta.
  - **On real data, re-derived with no new logs:** exactly 4 lines moved from `ignored_type` to `model_fallback`. Requests (23,039), output tokens, limit hits, and the text report are unchanged.
- **The other two new line types, checked by structure (2026-10-14), are bookkeeping:**
  - **`agent-name`** (6 lines, keys `type`, `agentName`, `sessionId`) names a subagent.
  - **`failed`** (3 lines, keys `type`, `key`, `agentId`) sits only in workflow `journal.jsonl` files. Each named agent's own transcript has its requests logged (35 to 55 each), and the line carries no usage or request id.
  - Both stay `ignored_type`, counted by type.

## D-081: `report` warns when the status line's hook file is missing (2026-10-13)

- **Status:** accepted, not built. Found in the D-072 move. From the Phase 8 review (D-074).
- **Context:** After a machine move, `settings.json` pointed at a hook path that didn't exist on the new machine. The status line ran nothing for about two days. `hook-errors.log` can't record a hook that never starts, and the report only showed that no new readings had arrived, which looks the same as working in the VS Code extension (D-029).
- **Options:**
  - (a) Check in `ingest`. Rejected: ingest is often run from cron, where nobody reads the output.
  - (b) **Check in `report`: read `statusLine.command` from `settings.json`. If it carries the hook marker and names a hook file that doesn't exist, print a warning above the report and on the page.** Chosen.
  - (c) Re-point the hook automatically. Rejected: `settings.json` changes only through `init`, with a backup.
- **Decision:** (b). The warning names the fix (`nilometer init`). The settings file is read, never written. A file that's missing or unparsable gives no warning; the check simply doesn't apply.
- **Consequences:** a test for a missing hook, a present hook, and a non-Nilometer status line.
- **Built 2026-10-14 (step G2.9).**
  - **Where it looks:** `report` checks the settings file `init` would write: `CLAUDE_CONFIG_DIR/settings.json` when that's set, else `~/.claude/settings.json`.
  - **What it reads:** the hook path is the first quoted word of the command `init` builds, read back the way `uninstall` reads the data directory from the second.
  - **When there's no warning:** a status line that isn't Nilometer's, a command carrying the marker but not that shape, and a settings file that's missing, empty or invalid JSON. In the last case `init` would report the problem, so `report` doesn't repeat it.
  - **Where it shows:** the text report's header, the page's header in the same words, and JSON as `missingHookPath`. JSON gives the full path, or null.
  - **Not checked:** whether the hook file runs. The case D-072 found was a file that wasn't there.

## D-082: `report --html --open` opens the page it wrote (2026-10-13)

- **Status:** accepted, not built. From the Phase 8 review (D-074).
- **Context:** The page is the main view (D-074), but `report --save --html` only writes the file. One user expected it to open.
- **Options:**
  - (a) Always open it. Rejected: `report` also runs in scripts and over SSH, where a browser can't open.
  - (b) **An `--open` flag: open the saved page with the platform's opener (`open`, `xdg-open`, `start`).** Chosen.
- **Decision:** (b). If the opener fails, the command prints the page's path and still succeeds.
- **Consequences:** the opener is injected, so tests never launch a browser.
- **Built 2026-10-14 (step G2.10).**
  - **`--open` needs both `--save` and `--html`.** Without them, `report` refuses before opening the database, like `--html` without `--save`.
  - **Windows:** `start` runs through the same quoted `cmd.exe` command line as other commands (D-051). An empty window title comes first, so the quoted path isn't read as the title.
  - **Waiting:** the opener is waited for, up to 15 s, so a failure can be reported.
  - **Failure:** an exit other than 0, an opener that can't start, or a timeout prints one stderr line after the `Saved:` line: why, and where the page is. The exit code stays 0.
  - **Success:** nothing extra is printed.: A window is open until its reset time, and "open" says as of which reading (2026-10-13)

- **Status:** accepted, not built. Found on the Windows PC in Phase 8 weekly pass 2. From the Phase 8 review (D-074).
- **Context:** `window_open` compares a window's `resets_at` with the latest status line reading, not with the time the report runs (`009_headroom.sql`, `014_observed_readings.sql`). When readings stop, every window that reset after the last one stays "open". On the PC, which has run only VS Code sessions since 2026-10-07, a weekly window that reset on 2026-10-11 still read "open" on 2026-10-13.
- **Options:**
  - (a) Compare with the report's own time. It needs the time passed into the query, because a view can't read the clock reproducibly.
  - (b) Keep the rule, and label it "open at the last reading (date)".
  - (c) **Both.** Chosen.
- **Decision:** (c).
  - A window whose reset time is before the report's time is never open.
  - An open window says which reading it is open as of.
  - The report's time is a query parameter, so two runs on the same data and the same time give the same output.
- **Consequences:** burn rate, which projects only open windows, uses the same rule. A test covers readings that stop before a reset.
- **Built 2026-10-14 (step G2.5).**
  - **Where the rule lives:** the views keep their rule, open as of the last reading. The loaders add `open_at_report`: open at the last reading, and resetting after the report's time.
  - **Where the time comes from:** the `report` command takes one instant for the report's time, the saved files' names, and the page's date. Without a time, as `explain` and older callers use the loaders, `open_at_report` equals `window_open`.
  - **What reads it:** the text table's status, the page's gauge, and which windows burn rate projects.
  - **What the reader sees:** a note under the table says "open" is as of the report, and an open window's usage is as of its last reading.
- **On real data:** the 5-hour window resetting 2026-10-13 17:20 local read "open" with a projection in a report taken that night. It now reads "reset", and the weekly window is the only one projected. No other window of 49 changed.

## D-084: The HTML page is organized in tabs (2026-10-13)

- **Status:** accepted, not built. Refines [D-070](decisions.md). From the Phase 8 review (D-074).
- **Context:** The page is one long scroll: four charts and about a hundred event lists. Usage by repository and burn rate appear only in the text report, so a reader of the page never sees them. D-075 to D-077 and D-083 add to what the page has to show.
- **Options:**
  - (a) Keep one page and add links that jump to each section. Less to build, and nothing is hidden. Rejected: the page keeps growing, and the reader wants one chart at a time.
  - (b) **Tabs: an overview first, then one tab per chart, with observed and projected in separate groups.** Chosen.
  - (c) Several HTML files. Rejected: one self-contained file was a promise in D-070.
- **Decision:** (b).
  - **The observed tabs come first:** Overview, Usage windows, Interruptions, By model, By repository.
  - **The projected tabs come after a visible gap, styled apart:** Burn rate, API list price. The page never opens on a projected tab (principle 2).
  - **The overview opens first.** It shows a small version of each observed chart with its span, and each one opens its tab.
  - **Each tab states its own span** (principle 5).
  - **Hidden content stays in the page.** Tabs hide, they don't remove, so the file still works offline with no network requests, and printing shows every tab.
  - **Tabs follow the ARIA tabs pattern:** `tablist`, `tab`, and `tabpanel` roles, arrow keys between tabs.
- **Consequences:** every rule D-070's tests enforce applies to every tab, including the banned-phrase guard over hidden text and events behind every bar, column, and point. The snapshot test is updated deliberately, once.

## D-085: `verify` says its days are UTC days (2026-10-14)

- **Status:** accepted, built (step M13).
- **Context:** The first run on a work laptop, at 19:00 local in a zone at UTC-6, printed "2026-10-15 was not compared: both sides are still being written to today". The laptop's local date was still 2026-10-14. Both sides count days in UTC: Nilometer groups `timestamp_utc` by its date, and ccusage runs with `-z UTC`. The comparison was right; the word "today" wasn't.
- **Options:**
  - (a) Compare in the machine's own zone, running ccusage with `-z` set to it. Rejected: the result would depend on where it ran, so two people's outputs couldn't be compared, and the day boundary would move with daylight saving time.
  - (b) **Keep UTC days and say so: "Compared N UTC days", and "<day> (the current UTC day) was not compared".** Chosen.
  - (c) Leave the wording. Rejected: an output built to be sent to someone else shouldn't contain a date that reads wrong.
- **Decision:** (b). The README says the days are UTC dates.
- **Consequences:** `verify`'s output is now also checked against the banned-phrase list, across every branch. Before, only its privacy shapes were checked.

## D-086: A status line value that changed without a new response is its own observation (2026-10-19)

- **Status:** accepted, built (step G3.1). Refines D-044 and D-045.
- **Context:** Weekly pass 3 (2026-10-18) found the report's chart drawing a weekly window at 96% on Monday evening, beside readings of 35% the same hour.
  - Two idle sessions were captured on Thursday carrying the account's later total. D-044 dated them to each session's last request, on Monday.
  - D-044's premise was observed on Claude Code 2.1.270: an idle session repeats its last response's numbers. Since 2.1.281 it holds only mostly. Over the Mac's real data, about 90% or more of response groups never change between captures, but 740 captures changed, 739 of them upward.
  - D-044 also kept only the latest capture of each response, so a changed value replaced the response's own.
- **Options:**
  - (a) Keep D-044, and document the caveat. Rejected: the chart is the main view (D-074), and it put a Thursday value on Monday.
  - (b) **Within one response's captures, a run of the same value is one observation. The first run is dated by the response, as before. Each later run is dated by its first capture: the value first existed somewhere between the previous capture and that one, and the capture is the earliest time it's known to have existed.** Chosen.
  - (c) Date every reading by its capture. Rejected: it brings back D-044's problem. A repeated value would look fresh, and the response's time is the better date whenever the value didn't change.
  - (d) Drop changed captures. Rejected: they're real readings of the account, and principle 1 keeps observations.
- **Decision:** (b).
  - **Tolerance:** a change means more than 0.01 percentage points, because payloads carry computed values such as 7.000000000000001.
  - **Columns:** unchanged. `observed_via` gains `changed_capture`, which `explain` describes as "observed at capture (changed since the session's last request)".
  - **Unchanged:** capture-time fallbacks (no request found) and `window_open`.
- **Consequences:** migration 026 recreates `window_readings`. On real data, 2026-10-19:
  - **Observations:** 740 more. Reading counts in the windows table rise.
  - **Window values:** peaks are unchanged in all 60 windows. "Last observed" changes in 3:
    - 100% at 04:05 becomes 102% at 04:08.
    - 100% at 17:59 becomes 100% at 18:02.
    - 59% at 02:10 becomes 57% at 02:45, a changed value below an earlier one (next point).
  - **The week ending 2026-10-18** now reads 15, 35, 91, 95, 96, 98 and 99% by day.
  - **Not quite fresh:** 20 changed values sit below a value another session reported earlier, from 1 to 25 points. Those sessions' payloads were refreshed with something not quite current. Dated at capture, they read as what that session showed then. "Last observed" is already a lower bound (D-024).
  - **Text report:** 24 s down to 14 s on the same copy. The projected section is unchanged.
  - **Unattributed usage (D-025, D-079):** D-044's consequence that no fresh observation lacks a request no longer holds. The view now finds 2 rises, 18 points in one window: it counts requests from every session, and some session nearly always has one. D-079's choice to keep it out of the report still stands.

## D-087: Show when each weekly window first reached 75% and 90% (2026-10-19)

- **Status:** accepted, built (step G3.2).
- **Context:** In the week ending 2026-10-18, the weekly window reached 91% on its third day and 99% by its last.
  - **The user's account (context, not a measurement):** they avoided the weekly limit only by tapering their work, and took the Saturday off.
  - **The Mac's requests** fell from 1,259 to 3,214 a day to 64 to 222 a day.
  - **What the report showed:** interruptions count only limits that were hit, so this week read as zero.
  - **What principle 3 allows:** stating how close the window came and when, but not inferring what would have happened without the tapering.
- **Options:**
  - (a) Nothing new. Rejected: the week that mattered most read as zero.
  - (b) **For each weekly window, the first reading at or above 75% and 90%, and the time from it to the reset.** Chosen. It's observed, every row resolves to one reading, and it carries no judgment.
  - (c) Infer "held back" from a drop in requests after a high reading. Rejected under principle 3: a drop has many causes. It's the user's to read.
  - (d) A warning when a window is near its limit. Rejected: the report is retrospective, and a warning is advice (the add-metric checklist).
  - **Other levels:** 80% and 95% were rejected. 75% marks the last quarter and 90% the last tenth, so two levels show how early and how close. Per-user levels were rejected as a setting before anyone has asked for one.
  - **5-hour windows:** left out. A 5-hour window passes 90% often, with minutes left, and its lockouts already describe it. A weekly crossing is rare and leaves days.
- **Decision:** (b). `obs_weekly_crossings` takes the counted readings (after D-086's dating) and their time to the reset.
  - **Where it shows:** under the usage windows table, as one line per window, newest first. It's also a table on the page's usage windows tab, `explain crossings`, and `weeklyCrossings` in JSON.
  - **The caveat next to it:** the level may have been passed earlier, between readings, so the time left is a lower bound.
- **Consequences:**
  - **Migration:** 027 adds the view.
  - **Real data, 2026-10-19:** two weeks qualify.
    - **The week ending 2026-10-18:** 75% at Tuesday 13:06 with 4 d 22 h left, and 90% at Tuesday 22:27 with 4 d 13 h left.
    - **The week ending 2026-09-27:** 75% at 01:50 with 2 d 10 h left, and 90% not reached.
  - **D-086's effect:** all three readings are changed captures. Before D-086 they would have been dated to earlier responses.
  - **Report time:** 13.9 s to 14.2 s for the text report.

## D-088: Phase 8 closes with the machine-move gap accepted (2026-10-20)

- **Status:** accepted.
- **Context:** Phase 8's first criterion asks for 30 consecutive days with the hook installed and 0 hook errors. The error count is 0. But the machine move (D-072) left the status line naming a missing hook from 2026-10-05 to 10-07. The error log can't record a hook that never starts, so a clean 30 days would run to 2026-11-06.
- **Options:**
  - (a) Extend Phase 8 to 2026-11-06. Rejected: it waits two weeks for a number already explained. The rest of the phase finishes around 2026-10-26.
  - (b) **Accept the documented gap, and close Phase 8 after weekly pass 4, around 2026-10-26.** Chosen. The gap and its cause are recorded (D-072). The same failure now prints a warning in `report` (D-081), so it can't recur silently.
  - (c) Restart the criterion from 2026-10-07 without saying so. Rejected: it would hide the gap.
- **Decision:** (b).
- **Consequences:** Phase 8 is done when passes 3 and 4 are recorded on both machines and the chart click-through is done.

## D-089: A reading below an earlier one in its window is stale (2026-10-22)

- **Status:** accepted, built (step G4.1).
- **Context:** The user's chart click-through found a 5-hour window whose "last observed usage" was 73%, though it was locked at 100% from 01:17 until its 02:40 reset. The reading came from one session's status line at 01:59.
  - **Usage within one window only rises.** So a reading lower than an earlier one in the same window carries a number from before that earlier reading.
  - **How common:** on real data, 268 of 14,024 counted readings (1.9%), in 23 windows, are more than 1 point below an earlier reading in their window. Every model and Claude Code version is affected, at about 1% each, and readings dated by a fresh response as well as changed captures (D-086).
  - **The effects:** such a reading became "last observed" whenever it came last. It also made the page's usage lines dip, as in the burn-rate chart's drop to 10% in a week already at 36%.
- **Options:**
  - (a) Keep every reading as the latest-in-time value. Rejected: it reports usage falling, which can't happen within a window.
  - (b) **Flag such a reading as stale.** It stays a row, is counted in the window's readings and is listed in `explain`. It's never the last observed value, never part of a reading pair, and drawn as a hollow point off the line. Chosen.
  - (c) Drop it. Rejected: principle 1 keeps observations, and the count of stale readings is itself worth seeing.
  - (d) Report each window's running maximum instead of its last reading. Rejected: it would hide that a lower reading arrived at all.
- **Decision:** (b).
  - **The rule:** a counted reading more than 1 point below the highest earlier counted reading in its window, from any session. The 1-point allowance keeps 99.5 after 100 from being called stale.
  - **Unaffected:** peaks and weekly crossings, because a stale reading is below an earlier one by definition.
  - **Burn rate:** its last reading now comes from a reading that isn't stale.
- **Consequences:**
  - **Schema:** migration 028 adds `stale` to `window_readings` and `readings_stale` to `window_instances` and `obs_window_headroom`. Headroom and reading pairs skip stale readings.
  - **What's shown:** the text report and the page print "Readings below an earlier reading in their window, not used: N", and `explain headroom` lists them, each contributing nothing.
  - **Real data:** the 10-19 window's last observed value is 100% at 01:17. The 10-12 05:20 window's is 59% at 02:10, where D-086's below-earlier change had made it 57%. No other value moves.
  - **Report time:** 17.0–17.4 s rising to 18.1 s on the same copy.
  - **A known limit:** a plan upgrade during a window could lower the percentage for real. Its readings would be marked stale until the window resets. It's rare, and the readings stay listed.

## D-090: Lockouts lead, and a lockout's limit hits read as refused requests (2026-10-22)

- **Status:** accepted, built (step G4.2).
- **Context:** The user's chart click-through asked "how is it possible I hit the limit 13 times?" about the lockout of 2026-09-24 16:15 to 16:30.
  - **What it was:** one lockout. Within it, 13 requests were refused in 3 minutes, from 3 sessions, 6 of them in subagents.
  - **How the report showed it:** each refused request is a logged limit hit (D-004), shown as "13 hits". The headline "Rate-limit interruptions: 35" summed such lines across 8 lockouts.
  - **Why that misled:** both read as limits reached, not as one limit and the requests it refused.
- **Options:**
  - (a) Keep the counts and add a footnote. Rejected: the misreading is in the headline.
  - (b) Count lockouts only. Rejected: how many requests a lockout refused, and from how many sessions, is observed and worth seeing. The mid-task count is per refused request.
  - (c) **Lead with lockouts. Keep "limit hits" as the name of the logged events, always shown with their lockout count ("Limit hits: 35 in 8 lockouts"). Say what one lockout's hits were: "13 refused requests in 3 sessions", and status line readings at 100% apart when there are any.** Chosen.
  - (d) Rename every "limit hit" to "refused request". Rejected: a status-line-only hit (D-023) is a reading at 100% with no refusal logged, so the word would be false for it.
- **Decision:** (c).
  - **Text:** the elapsed lockout time comes first, with each lockout's refused requests and sessions, then the limit hits with a one-line note.
  - **Page:** the same order. The Overview card leads with lockouts, and each plan's line counts lockouts.
  - **Other labels:** the table columns are "Limit hits", and the gauge legend reads "Locked out in this window".
  - **Unchanged:** JSON keys and `explain` metric names, which tools may read.
- **Consequences:**
  - **Schema:** migration 029 adds `sessions` and `refused_requests` to `obs_lockout_intervals`, counting a logged hit's session or a status-line hit's reading session.
  - **Real data:** the 09-24 16:15 lockout reads "13 refused requests in 3 sessions", and the headline reads "Limit hits: 35 in 8 lockouts". Nothing outside the interruptions section changes.

## D-091: Explanations move behind an "i"; caveats that change a number's meaning stay beside it (2026-10-22)

- **Status:** accepted, built (step G4.4). Also covers G4.3's hiding of zero lines on the page.
- **Context:** The user's chart click-through found the page "quite text heavy", and suggested moving information behind an info icon shown on hover.
  - **What a render of every tab showed:** five paragraphs under the usage windows chart, a by-plan paragraph, a hits note, a heading with a parenthetical definition, and repricing reasoning beside the monthly bars.
  - **The constraint:** the add-metric checklist requires caveats to sit next to the number. Principle 2 requires a projection's label to say so.
- **Options:**
  - (a) Keep all text visible. Rejected: the explanations crowded out the charts.
  - (b) Move everything into hover tooltips. Rejected on three counts:
    - a phone has no hover;
    - paper can't hover;
    - "a lower bound", "Claude Code only", "not a bill", a projection's premise, and "what happened during a lockout isn't observed" change what a number means, so they must be seen with it.
  - (c) **Explanations go behind a small "i" beside each section's heading.** That covers how a number is computed, what a term means, how to use a chart, and a rule's details. Chosen:
    - It opens on hover, keyboard focus, or a tap. The script toggles it, and CSS alone handles hover and focus.
    - On a narrow screen it opens as a sheet along the bottom.
    - It prints in full.
    - **Stays visible:** caveats that change a number's meaning, counts that open their events (principle 4), and every span (principle 5).
- **Decision:** (c).
  - **Usage windows:** the lower-bound and over-100% note, the open-window note, and the selection hint move. "A lower bound" stays in the legend.
  - **Weekly crossings:** what the table shows moves; the lower-bound caveat stays.
  - **Lockouts:**
    - The heading shortens to "Elapsed lockout time".
    - Its definition, the hits note (D-090) and the by-plan rule move.
    - "What happened during it isn't observed" stays.
  - **Monthly list price:** the month zone and the reasoning move. "Covers Claude Code only. Only the plan price is a price: the bars aren't a bill." stays.
  - **Repositories:** how paths count moves.
  - **Zero lines (G4.3):** the page shows a split only when two or more of its parts are above 0, and the unknown-reset line only above 0. The text report keeps every line; it's the complete record.
  - **The icon** is a CSS-drawn "i", because the page stays ASCII-only (D-063).
- **Consequences:**
  - **Measured on the real page,** 2026-10-22: visible paragraph text went from 642 words in 46 paragraphs to 452 in 37. That's 30% less, not the "more than half" estimated beforehand.
  - **What remains** is mostly spans, counts, card lines, and caveats this decision keeps visible.
  - **The guard still reads it:** the text behind each "i" is in the page, so the banned-phrase guard reads it.

## D-092: A user-entered alias counts a renamed or moved project's old path under its new one (2026-10-22)

- **Status:** accepted, built (step G4.5). Builds the backlog's "repository aliases" (D-028).
- **Context:** The user's chart click-through showed this project twice in the repository chart.
  - **The two rows:** the project's current checkout (2.7M output tokens), and the old Mac's `ai-usage-analyzer` checkout under the previous account's home directory (1.0M). The second is its old name, a directory that no longer exists.
  - **Why nothing joins them:** nothing in the logs links an old path to a new one (D-028), so only the user can say they're one project.
- **Options:**
  - (a) Leave them apart. Rejected: the first real case is the user's own most-used project.
  - (b) Guess from the directory name. Rejected: it isn't observed, and two projects can share a name.
  - (c) **A user-entered alias, `nilometer alias set <old-path> <new-path>`, stored like plan prices (user data, untouched by rebuilds).** `request_repositories` counts the old path's requests under the new one and keeps the old path on each request as `aliased_from`. Chosen.
- **Decision:** (c).
  - **The aliased requests' kind:** they take the target's kind, so the two count as one row.
  - **Kept visible:** the report and the page list every alias under the repository table, because an alias is the user's link, not an observation. `explain by-repo` marks each request an alias moved.
  - **Refused:**
    - an old path with no recorded request;
    - an alias from a path to itself;
    - a chain: a new path that is itself moved, or an old path that something else counts under.
- **Consequences:**
  - **Schema:** migration 030 adds `repository_aliases`, and `request_repositories` and `obs_usage_events` gain `aliased_from`.
  - **Real data,** on a copy, with the user's case entered:
    - the current checkout holds 3,721,571 output tokens, its 2,728,045 plus the old path's 993,526, and the old row is gone.
    - The text report took 17.9 s before and 19.0 s after, under 10%.
  - **The user's live install** gets the alias only when the user enters it, after the public sync.

## D-093: The database is Node's built-in `node:sqlite`, so an npm install compiles nothing (2026-10-22)

- **Status:** accepted. Supersedes [D-014](decisions.md)'s choice of `better-sqlite3`, and takes the option [D-057](decisions.md) kept in reserve.
- **Context:** Publishing to npm (plan step G5) makes the install path a stranger's machine. `better-sqlite3` is a native module: an install downloads a prebuilt binary matching the user's Node version and platform, or compiles one, which fails without a C++ toolchain — most often on Windows, where both beta testers are. It also needs install scripts, which anyone running with `ignore-scripts` (as this repository does) has turned off. D-057 named "publishing to a registry" as the reason to revisit, and measured the alternative: 0 mismatches across every report view.
- **Options:**
  - (a) **Port to `node:sqlite`.** No native module and no install script. Chosen.
  - (b) Keep `better-sqlite3` and widen `engines` to Node 22–26, with a CI job per version. Rejected: every install still depends on a matching prebuilt binary or a compiler.
  - (c) Keep Node 24 only, with `better-sqlite3`. Rejected: it leaves the install friction the package exists to remove.
- **Decision:** (a).
  - **The port:** `transaction(db, work)` replaces `db.transaction()`, and a nested call becomes a savepoint, as before. Pragmas run through `exec`. The fingerprint reads rows as arrays with `setReturnArrays`.
  - **Blobs come back as `Uint8Array`, not `Buffer`.** That was the one trap D-057 found, and it's quieter than D-057 said: a `Uint8Array`'s `toString("utf8")` doesn't throw, it joins the byte values with commas, so a missed conversion would have made every stored line parse as malformed. Both reads of `raw_lines.bytes` go through `blobBytes()`, and the fingerprint hashes a blob's bytes the same way under either driver.
- **Proof, both drivers side by side on Node 24.21 (SQLite 3.53.4 in both):**
  - **A fresh ingest** of one snapshot of real logs and spool into two empty data directories: 13 of 17 tables have identical fingerprints. The other four differ only in run timestamps (`ingest_runs`, `repositories.resolved_at`, `schema_migrations.applied_at`) and each copy's own spool path (`source_files`). Every log file row is identical.
  - **`report --json`** on two copies of a real database holding three months of history: identical apart from the database path. The saved text report and HTML page differ only in the minute they were produced.
  - **Speed:** the report with the page took 49.1–49.3 s, against 44.6–46.1 s before: about 7–10% slower, in line with D-057's 12%. A fresh ingest took 5.3 s, against 5.8 s.
  - **Tests:** all 1,385 pass. One changed: it compared a stored blob with a `Buffer`.
- **Node versions, run on the same machine:**
  - **Node 22.23:** `node:sqlite` prints an experimental warning on every run, and Node 22.11 needs a flag to load it at all. The version check keeps stopping below 24; its message now gives this reason instead of the old segfault.
  - **Node 26.12 bundles SQLite 3.54.0, and two views fail to prepare there: "VIEWs and/or subqueries nested too deep"** (`obs_lockout_time` and `obs_interruptions_by_plan`; 79 tests fail). This isn't the driver: `better-sqlite3` will meet the same error once it bundles 3.54. Node 26 becomes the newest LTS this month, so it's the next step (G5.2) before publishing.
- **Consequences:**
  - **No native dependency is left.** The runtime dependencies are `commander` and Node itself.
  - **`engines` stays at Node 24** until G5.2 makes the views prepare on SQLite 3.54 and a CI job runs Node 26.

## D-094: The lockout views read each costly view once, and Node 26 joins Node 24 as tested (2026-10-22)

- **Status:** accepted. Amends [D-066](decisions.md): the version check now knows the tested majors, 24 and 26, instead of one.
- **Context:** G5.1 found that Node 26.12, which bundles SQLite 3.54.0, can't prepare `obs_lockout_time` or `obs_interruptions_by_plan`: "VIEWs and/or subqueries nested too deep". Node 26 becomes the newest LTS this month, and an npm package reaches whatever Node a user has.
  - **The cause is in SQLite.** 3.54.0 refuses a statement once a CTE's cursor number passes `SQLITE_LIMIT_EXPR_DEPTH` (1,000). That's a fix for an earlier bug (SQLite's "Bug 2026-10-04"), and its side effect was reported on the SQLite forum on 2026-10-16. Trunk replaced it on 2026-10-18 (check-in `b32709ea06`) with a separate `SQLITE_LIMIT_CTES` limit that defaults to 50,000. When that reaches a Node release isn't known.
  - **Why these two views:**
    - Every reference to a view expands it again, cursors and all.
    - `obs_lockout_intervals` read the lockout hits four times. Measured by the lowest expression-depth limit it prepares under on 3.54, that comes to 593.
    - `obs_lockout_time` read it twice more, plus the hit views, and `obs_interruptions_by_plan` read the hit views six times: both over 1,000.
    - No simple chain of views comes close. 100 views stacked one on another, or a view tree that expands to 4,096 copies, prepare on 3.54 without CTEs.
- **Options:**
  - (a) **Restructure the views so each costly view is read once.** Chosen.
  - (b) Wait for a Node 26 release with a fixed SQLite. Rejected: no date, and Node 26 users would see the interruption views fail meanwhile.
  - (c) Raise the limit at runtime. Rejected: 1,000 is the compiled maximum, so it can only be lowered.
  - (d) Turn off SQLite's defensive mode. Rejected: in 3.54.0 the check doesn't depend on it; that's only in the proposed fix.
  - (e) Store the lockout intervals in a table at ingest. Rejected for now: analysis lives in views (README § Tech stack), and (a) is enough.
- **Decision:** (a), in migration 031. Same rows, same columns and order, same values and SQLite types.
  - **`obs_lockout_intervals`:** one pass over the lockout hits. Auto-continuations are counted per hit before the join, so each hit stays one row. The earliest continuation minus the reset gives the first one's delay, since the reset is one time per lockout.
  - **`obs_lockout_time`:** aggregates `obs_lockout_intervals` once. Its hits with a known reset are the intervals' hits added up, because each is in exactly one interval.
  - **`obs_interruptions_by_plan`:** counts hits and lockouts per period with `GROUP BY`, then joins. Before, every count was its own subquery, each reading the views again.
- **Proof:**
  - **Real data,** a copy holding three months of history, on Node 24, before and after the migration: all four affected views identical, including SQLite types.
  - **Speed:** reading those four views went from 18.5 s to 9.1 s.
  - **`report --json` on Node 24 and on Node 26:** identical to the `better-sqlite3` baseline from G5.1, apart from the database path. The saved page differs only in the minute it was produced.
  - **The report with the page:** 46.0–47.7 s on Node 24, against 49.1–49.3 s before this step and 44.6–46.1 s with `better-sqlite3`. Most of D-093's slowdown is gone.
  - **Margin on 3.54**, as the lowest limit each view prepares under:
    - `obs_interruptions_by_plan`: 619, the largest; it had been over 1,000.
    - `obs_lockout_time`: 335; it had been over 1,000.
    - `obs_lockout_intervals`: 170; it had been 593.
  - **Tests:** all 1,393 pass on Node 24 and on Node 26.
- **Consequences:**
  - **Supported Node:** `engines` becomes `>=24`. Node 24 and 26 run quietly. Other majors from 24 on (25, or anything after 26) run with a warning. Below 24 still stops.
  - **CI:** the public workflow runs the suite on Linux, macOS and Windows under Node 24 and 26. A test keeps that list and the version check in step.
  - **A guard for the margin:** a test prepares every view with the limit lowered to 800. On SQLite 3.54 or later that caps CTE cursors, so it fails a view that grows within 20% of the real limit, before Node 26 users see it. It runs on every version, as the audit requires, and CI runs it under Node 26. With migration 031 removed, it fails on Node 26 and names both views.
  - **Revisit when Node bundles an SQLite with `SQLITE_LIMIT_CTES`:** the budget then becomes 50,000, and the test can check the new limit instead.

## D-095: npm releases come from a GitHub release, through trusted publishing, as the rehearsed tarball (2026-10-22)

- **Status:** accepted. Carries out plan-public R5.4, and changes Q7 to (a) for this step (G5.6).
- **Context:** A published version can be deprecated but not taken back, and a stolen npm token is the usual way a package gets replaced. The maintainer made an npm account with 2FA on 2026-10-22.
- **Options:**
  - (a) **A workflow, run by publishing a GitHub release, that publishes through npm's trusted publishing.** npm trusts the workflow file by name and exchanges the run's OIDC token for a one-time credential. Chosen.
  - (b) An npm token stored as a repository secret. Rejected: a long-lived credential that anyone with write access to the workflows could use.
  - (c) Publish from the maintainer's machine each time. Rejected: no provenance, and the published files are whatever that checkout's `dist/` held. G5.3 showed `tsc` leaves stale output behind.
- **Decision:** (a).
  - **The workflow refuses** a release whose tag isn't `v` plus `package.json`'s version.
  - **What gets published:** it builds from an empty `dist/`, runs the tests, A23 and the install rehearsal (G5.4), and publishes **that rehearsed tarball**, not a fresh pack.
  - **Pre-releases:** a version with a pre-release part goes to the `next` tag, so `npm install -g nilometer` doesn't pick it up.
  - **The first version is published by hand,** because npm configures a trusted publisher on a package that already exists. The hand-publish follows the same steps: a clean build, A23, and the rehearsal.
  - **`private: true` is removed from `package.json`,** in this repository too, since the export copies it. A23 now fails a private manifest, a command whose file isn't shipped, a missing license, or a missing Node range. Publishing still needs the maintainer's npm login and 2FA.
  - **Price changes** reach users only through a release, since an npm install can't edit `prices.json` (R2.6). CONTRIBUTING says so.
- **Consequences:**
  - **After the first publish,** the maintainer adds the trusted publisher on npmjs.com: the repository and `publish.yml`. Requiring 2FA and disallowing tokens for publishing then means only that workflow, or the maintainer with 2FA, can publish.
  - **A publish now triggers R7** (D-054): development moves to the public repository when that's decided.

## D-096: Ingest stores the two views every report statement is built on (2026-10-22)

- **Status:** accepted. Refines [D-002](decisions.md) ("store every raw line; derive everything else in views"): the derivation stays in views, and ingest keeps a stored copy of two of them. Step G6.1, the speed a refresh button needs (G6).
- **Context:**
  - **The report and page took 45–53 s on three months of real data,** too slow behind a button.
  - **Profiling found no single slow query.** About 20 statements each recomputed the same two views from the raw tables:
    - `window_readings` pairs each of about 35,000 rate-limit readings with its API response through correlated lookups, about 0.3 s each time;
    - `requests_dedup` ranks every request line.
  - **They're read everywhere:** `source_coverage`, `window_instances` and every limit-hit and lockout view read them, often several times per statement.
  - **SQLite can't share the work across statements.** A view always reads the original, so a temporary table under the same name doesn't stand in for it. That was tested.
- **Options:**
  - (a) **Store both views' rows in tables that ingest refills; keep the definitions as views named `*_computed`.** Chosen.
  - (b) Rewrite the report as one statement with shared CTEs. Rejected: `explain`, the text report and the page each read the views on their own, so every reader would need rewriting, and each rewrite proving equal.
  - (c) Store every metric's rows. Rejected: the two base views are the shared cost. Metric views stay views, so a definition change needs no refill logic.
  - (d) Speed up `window_readings` itself. Rejected for now: it would still be computed about 20 times per report.
- **Decision:** (a), in migration 032.
  - **The two tables:** `requests_dedup` and `window_readings` are STRICT tables with ANY columns, so values are stored exactly as the view returned them, with no type affinity. Each has indexes for how other views read it.
  - **The definitions:** they're unchanged, under `requests_dedup_computed` and `window_readings_computed`, so every row still traces back to its raw lines (principle 4).
  - **When the tables are refilled:**
    - ingest refills them after deriving, but only when an input changed. The check uses each input table's row count and highest rowid, plus every source file's root and path; it takes 17 ms on real data.
    - A full rebuild of derived rows always refills.
    - The migration fills them on upgrade.
  - **The refill:** delete and insert, then `ANALYZE` so SQLite's planner has table statistics. On real data that's 0.8 s plus 0.4 s.
  - **A test** compares every row, value and SQLite type of each table with its view, in both directions: after an ingest, after a later ingest, and after migration 032 on a database that already held data. With the refresh removed from ingest, it fails.
- **Proof, on two copies of a real database with three months of history:** both ingested one frozen snapshot of the logs, one with 0.1.0 and one with this build.
  - **Output:** `report --json` is identical apart from the ingest time and the database path. The saved text report and page differ only in the minute they were produced.
  - **Speed:**
    - `report`: 23.4 s → 1.8 s.
    - `report --save --html`: 53.1 s → 6.5 s.
    - An ingest with nothing new: 1.5 s → 0.4 s, since its summary counts the stored table.
    - The first ingest after upgrading took 11.7 s, once, because the tables are filled by the migration and again by the first refresh.
- **Consequences:**
  - **Anything that writes the views' inputs outside `ensureDerived` must refill.** Today nothing does; the signature and the test guard it.
  - **A future migration that redefines either computed view** must refill its table, as 032 does.
  - **The rest of the page's time** is the repository totals with aliases (about 3.7 s) and drawing (about 1 s). They're left for now.

## D-097: `nilometer view` serves the page on 127.0.0.1 with a Refresh button (2026-10-22)

- **Status:** accepted. Step G6.2. Revises the README's "no daemon, no live updating" line to say what `view` does, and doesn't reverse [D-074](decisions.md).
- **Context:**
  - **What the maintainer had in mind from the start:** "a person can click a button and that automatically runs the ingest and other commands and it updates the existing page they are on".
  - **Why the saved page can't do it:** it's a file, and a browser won't let a file run programs.
  - **What D-074 dropped is different:** the live features (the status bar display, `watch`, a tray app, a background agent), because `/usage` already shows live state. This is on demand and retrospective: the record is brought up to date when the reader asks.
  - **Speed came first:** D-096 brought the page from 53 s to 6.5 s, so a click is answered in seconds.
- **Options:**
  - (a) **A command that serves the page on the loopback address while it runs, with a Refresh button that posts to it.** Chosen.
  - (b) A desktop app. Rejected: D-039's reasons, size and attack surface, and a second way to ship.
  - (c) A `nilometer://` link registered with the operating system. Rejected: a per-OS install step, and any page on the web could trigger it.
  - (d) A background service that rebuilds the page on a timer. Rejected: that's the background agent D-074 dropped.
- **Decision:** (a), as `nilometer view [--data-dir] [--port <n>] [--no-open]`.
  - **Startup:** it ingests, builds the page, and serves it at `http://127.0.0.1:<port>/<token>/`, where the token is 24 random bytes made for each run. It prints the address and opens the browser.
  - **Refresh:** the button posts to `/<token>/refresh`. The server ingests, rebuilds the page, and answers. The page then reloads the same address, so the tab in the address stays open. While it waits, the page counts seconds. If the server is gone, it says so.
  - **What the server accepts:**
    - it listens on 127.0.0.1 only;
    - it answers only the token's paths;
    - the Host header must name it, which defeats DNS rebinding;
    - a refresh must be a POST whose Origin is the server itself, so a page on another site can't trigger one;
    - it does one thing, refresh.
  - **Its response headers:** a Content-Security-Policy that limits the page to its own inline script and style and to talking only to this server, `no-referrer`, and `no-store`.
  - **The saved page is unchanged:** no button and no script that reaches anything. The served page's privacy line says where it's served from instead.
  - **It runs in the foreground** and stops with Ctrl+C or the terminal. Nothing starts by itself.
- **Proof:**
  - **Tests:**
    - the routing rules as a pure function;
    - a real server sent the requests a browser, another site, and a rebinding page would send;
    - the served page's wording (A9), and that its only network reference is that one POST;
    - the command with the server stubbed.
  - **Live, on a copy of real data:** curl got 200 for the page, 404 for a wrong token, and 403 for a forged Host, a POST without Origin, and a POST from another site. A refresh from the page took 6.1 s.
  - **In a real browser** (headless Brave over its debugging protocol), on the Interruptions tab:
    - a click disabled the button, showed the counting status, and reloaded the page on the same tab with new ingest and report times;
    - with the server stopped, a click said it couldn't reach `view`.
  - **Rendering:** the served page in light mode at phone width has no horizontal scroll.
- **Consequences:**
  - **The README and SECURITY.md say what `view` listens on.** Its server is in the security scope.
  - **The first `view` on a database opened by an older version** takes longer, once: migration 032 fills the stored views.

## D-098: A build refuses schema files or a database newer than itself, and opening a database refreshes stale stored views (2026-10-26)

- **Status:** accepted. Maintenance step M15. Amends [D-096](decisions.md), whose consequence "anything that writes the views' inputs outside `ensureDerived` must refill; today nothing does" missed a case.
- **Context:** weekly pass 4 on a second machine, running the public clone, found `verify` failing. The report and ingest gave no sign.
  - **The skew:** the clone had been pulled after its last build. The migration files there were 030–032, from Oct 22 at 23:55. `dist/` was from Oct 22 at 05:18 and contained no refresh code.
  - **How it broke:** Nilometer reads migrations from `core/schema` on disk but runs compiled code from `dist/`. So the old code applied migration 032, which filled `requests_dedup` once. No later ingest refreshed it.
  - **The effect:** every report and `verify` read a copy that stopped on Oct 22. 218 deduplicated requests were missing, including 255,037 output tokens on claude-opus-5.
  - **The live view was right:** `requests_dedup_computed` matched ccusage. Only the stored copy was stale.
  - **npm installs can't be hit:** the package ships compiled code and migrations together. The maintainer's Mac, on npm, matched ccusage on all 18 days.
- **Options:**
  - (a) **Both: the compiled code names the newest migration it knows and refuses anything newer, and opening a database refills stale stored views.** Chosen.
  - (b) Only the version check. Rejected: a database left stale by an old build stays wrong until the next ingest with new code, and `report` and `verify` would keep reading it.
  - (c) Only the refill on open. Rejected: old code would still apply migrations it doesn't understand, and the next such migration might not be a stored view.
  - (d) Compile the migrations into `dist/`. Rejected: they're plain SQL, read by the audit's schema check, the export and the package check. Two copies would be a new way to disagree.
- **Decision:** (a).
  - **`BUILT_SCHEMA_VERSION`** in `core/db/database.ts` (32). A test keeps it equal to the newest file in `core/schema`.
  - **`openDatabase` refuses** before creating or applying anything:
    - when the schema folder holds a newer migration: "the compiled code is older than its schema files. In a clone, run npm run build after pulling";
    - when the database's applied version is newer: "updated by a newer Nilometer".
    - Both are reported errors, ending "Nothing was changed."
  - **On every open, `openDatabase` refreshes the stored views when their inputs' signature changed.** That's a 17 ms check, or about 1.2 s when they need refilling.
  - **Module layout:** `stored-views.ts` and `transaction()` move into `core/db`, so the database layer doesn't depend on ingest.
- **Proof:**
  - **The failure, reproduced:** the published 0.1.0 code, given the current migrations, ran two ingests. The stored table held 0 rows against 2 computed.
  - **The repair:** the fixed build's `report` alone, with no ingest, refilled it to 2 of 2.
  - **The refusal:** with a migration 033 added to the folder, the fixed build refused with the rebuild message.
  - **Tests:**
    - the constant matches the files;
    - newer schema files are refused before the database file is created;
    - a newer database is refused and left at its version;
    - a stale table left the way the old build left it is refilled on the next open;
    - the CLI prints the refusal.
  - **Guard proofs:**
    - with the refill on open disabled, the stale-table test failed;
    - with the constant set one below the files, 236 tests failed.
  - **A23 caught the module move:** the old `dist/core/ingest/stored-views.js` was left behind, and A23 named it until `dist/` was rebuilt clean.
- **Consequences:**
  - **Every new migration bumps `BUILT_SCHEMA_VERSION`;** the test fails otherwise.
  - **A clone pulled without a build** now stops with an instruction instead of reporting old numbers.
  - **A build from before this change can't be protected.** The second machine needs `npm run build`, or the npm package. Its next open then refills the table.

## D-099: File IDs are read and stored exactly, and only filesystem errors count as unreadable files (2026-10-26)

- **Status:** accepted. Maintenance step M17. Fixes a regression from [D-093](decisions.md).
- **Context:** weekly pass 4's check on the work laptop, after it moved to 0.2.1, found `ingest` reporting "2 files or folders that couldn't be read" on every run. The laptop's own session traced it with a patched copy against a copy of its database.
  - **The cause:** `source_files.inode` holds each log file's ID, so a replaced file is noticed and reread (D-003). NTFS file IDs are 64-bit and often above 2^53. Two of the laptop's ten were about 1.6e17 and 2.0e16.
  - **Precision was already lost:** `statSync` returns the ID as a number, so it was rounded before it was stored.
  - **Why it surfaced now:** `better-sqlite3` read such values back rounded but silently. `node:sqlite` throws `ERR_OUT_OF_RANGE`.
  - **Why it was hidden:** ingest counted any error with a `code` as an unreadable file. So a database error read as a filesystem one, and only a count was kept.
  - **The impact:**
    - **On the laptop:** none yet, because both files had been read in full before 0.2.1.
    - **On any Windows install from 0.2.0:** lines appended to such a file are skipped on every run after its first, with nothing saying why.
    - **How common it is:** on the PC, 29 of 40 fresh temp files had an ID above 2^53, around 1.7e16.
    - **The lines can still be read:** they stay in the logs, and the fix resumes from the stored offset. Logs Claude Code deletes after 30 days are the exception.
  - **It was also the Windows test flake:** on the PC, the spool test failed intermittently at both 0.2.0 and 0.2.1. Run outside Vitest, its second ingest counted the spool `"unreadable": 1` in 8 rounds of 8, right after the spool grew. On the fixed code, the private Windows CI ran that test in 720 ms.
- **Options:**
  - **Exact IDs:**
    - (a) **Read them with `stat(…, { bigint: true })`, store the same 64 bits as a signed SQLite INTEGER, and read them back as text then BigInt.** Chosen: no migration, and every ID is exact.
    - (b) A TEXT column. Rejected: it needs a migration and a table rebuild for a value that fits in an INTEGER.
    - (c) Read every integer as a bigint (`setReadBigInts`). Rejected for the ingest code: offsets, sizes and counts are numbers everywhere else. Used only in the fingerprint, which reads whole rows.
  - **Rounded IDs already stored:**
    - (a) **Treat a stored value equal to the current ID rounded to a number as the same file, and store the exact ID on the next save.** Chosen.
    - (b) Let them mismatch. Rejected: every such file would be reread from the start once and logged as rewritten, for no change in the file.
  - **The catch:**
    - (a) **Count only real filesystem codes as unreadable, and raise the rest.** The codes are ENOENT, ENOTDIR, EISDIR, EACCES, EPERM, EBUSY, ELOOP, ENAMETOOLONG and EIO. Each skip is recorded in `ingest_report` as `file_unreadable`, with its code and relative path. Chosen.
    - (b) Keep counting any coded error. Rejected: it's what hid this.
- **Decision:** both (a)s, and the fingerprint reads integers as bigints, writing safe ones as plain numbers so fingerprints don't change.
- **Proof:**
  - **Tests:**
    - `statFile` keeps a large ID exact, keeps 0 as unknown, and stores an ID above 2^63 as the same bits signed;
    - a file with a large ID, read and then appended to, has its new line read: not skipped, not counted as unreadable, not reread;
    - an ID stored rounded matches, so the file isn't reread;
    - EACCES is counted and recorded, while `ERR_OUT_OF_RANGE` is raised;
    - the fingerprint reads a large integer.
  - **Guard proofs:**
    - the stored ID read as a number failed 2 tests;
    - every error code counted again failed 1;
    - no match for rounded IDs failed 2.
- **Consequences:**
  - **On the laptop,** the two affected files are read again on the next ingest with the fix, as the same files, and their IDs are stored exactly.
  - **A file skipped for a real filesystem reason** now names its code in `ingest_report`.

## D-100: Nilometer drops node:sqlite's "experimental feature" notice, and keeps Node 24.0 as the floor (2026-10-26)

- **Status:** accepted. Maintenance step M18. Found by the PC's check of 0.2.2 on Node 24.12.
- **Context:** on Node 24.0 to 24.14, loading `node:sqlite` prints `ExperimentalWarning: SQLite is an experimental feature and might change at any time` on every command. From 24.15, and on 26, it doesn't. That was checked on 24.12, 24.13, 24.14, 24.15, 24.18, 24.21 and 26.12.
  - **Why it matters:** it's the first thing a user on an older 24 sees. It says the database their history lives in is experimental.
  - **Why it hadn't shown before:** D-057's spike ran on 24.21, so it didn't see the notice.
  - **What else the older 24s lack:** the full suite passes on 24.0 and 24.12, apart from the test that expects an empty stderr, and the cursor-budget test, which needs `db.limits`. That arrived in 24.15, and Nilometer itself doesn't use it.
- **Options:**
  - (a) **Drop that one notice in the entry point, before node:sqlite loads, and keep 24.0 as the floor.** Chosen. The notice is matched by type and wording, and every other warning still prints.
  - (b) Raise the floor to 24.15. Rejected: it refuses a working install for a message.
  - (c) Start node with `--no-warnings`. Rejected: it hides every warning, and a shebang can't pass flags portably.
  - (d) Document it and leave it. Rejected: it would sit in front of every new user on an older 24.
- **Decision:** (a).
  - `isSqliteExperimentalWarning` and `quietSqliteWarning` live in `core/util/node-version.ts`, and `cli/main.cli.ts` installs the filter first.
  - The cursor-budget test fails with "this test needs db.limits, from Node 24.15" on older Node, rather than a `TypeError`.
  - The development guide says the full suite needs Node 24.15 or later.
- **Proof:**
  - **Node 24.12:** `nilometer --version` prints 0.2.2, with nothing on stderr. Another `ExperimentalWarning` still prints.
  - **Tests:** the matcher, for each way Node passes a type; the filter, which drops only the notice; and the entry point, which installs it before the program loads.
  - **Guard proof:** without the call in the entry point, the structure test failed, and the CLI test on Node 24.12 failed on the notice. Restored, both pass.

## D-101: Machines' data meets in a folder the user already syncs, not on a website (2026-11-07)

- **Status:** accepted 2026-11-07 ("proceed with your design"). Plan group G7. Confirms D-034's recommendation, which was never confirmed, and replaces plan-v2's V4 for this scope.
- **Context:** the Phase 8 review kept combining machines' data as the one v2 candidate (D-074). On 2026-11-07 the maintainer described the goal: see how usage splits across their machines, and how much went somewhere none of them recorded. They pictured a website where a user logs in with the email address of their Anthropic account and each machine's ingested data is pooled there.
- **Options:**
  - (a) **A folder the user already syncs** (iCloud Drive, Dropbox, OneDrive, Syncthing). Each machine writes its own export file there; `report` and `view` on any machine read every file. Chosen.
  - (b) A hosted website with a login. Rejected for now:
    - it ends "nothing leaves your computer", which is both a rule (README principles, D-034) and the pitch;
    - it means holding strangers' usage data, with login security, hosting costs, uptime, a privacy policy, and someone answering when it breaks;
    - an email login proves who owns an inbox, not whose Claude usage is uploaded: a third-party site has no way to confirm an email belongs to a given Anthropic account;
    - a login framed around Anthropic accounts suggests an affiliation the README disclaims.
  - (c) One SQLite database on a shared or synced filesystem. Rejected, as in D-034: sync providers corrupt a database written from two machines.
  - (d) Copying exports by hand (a USB stick, email). Not rejected: the same file works, and the folder is only where `report` looks.
- **Decision:** (a), on demand. A machine writes its file when it ingests (so `report`, `view` and its Refresh button), and reads the others' files then. No background job, no network requests, no account.
- **Revisit when:** users ask for a hosted view. It would be a separate, opt-in service with its own decision, and (b)'s problems would each need an answer first.
- **Consequences:** the README's "cloud sync" in "Explicitly out of scope" becomes "a hosted service or account"; "What this cannot see" says other machines are seen once they write to the folder.

## D-102: Machines are compared by their recorded usage; usage elsewhere is named, not numbered (2026-11-07)

- **Status:** accepted 2026-11-07 ("proceed with your design"). Plan group G7.
- **Context:** the goal as stated: "40% of their usage on 1 local machine and 50% on another within a week. That means 10% of their total usage went somewhere else." The windows' percentages are account-wide, and every machine's readings show the same account total.
  - **Splitting a percentage by machine needs a conversion** from tokens (or API list price) to percentage points. Measured on real data, 2026-11-07: points per dollar of API list price vary about threefold across 5-hour windows (10th percentile 0.44, median 0.76, 90th percentile 1.26) and across weekly windows (0.04 to 0.15). A 10-point remainder sits inside that spread.
  - **The direct measure is a rise in a window with no request from any recorded machine in between.** That is the unattributed-usage view (D-025), and it has been 0 in every window (D-079), including weeks when a second machine was active: a reading is taken only when the reading machine makes a request, so another surface's usage arrives mixed into it.
- **Options:**
  - (a) **Each machine's share of the recorded Claude Code usage, observed:** requests, tokens and API list price per machine, as a share of all recorded machines, each with its span. Beside it, unchanged, the account's own window percentages. Usage elsewhere is named in words. Chosen.
  - (b) "Elsewhere = account total − known machines", computed through the conversion. Rejected: it breaks principle 1 and D-009 (no limits inferred from tokens), and the threefold spread could turn a 10% remainder into 0% or 25%.
  - (c) (b) shown as a projection with a range. Not now: the range would span most of the window, and a number that can't tell 0 from 25 tells the reader little. Reconsidered if merged readings narrow the spread.
  - (d) Show unattributed rises across all machines as "at least N points" when nonzero, as a true lower bound. Kept in `explain` (D-079); on the page only if merged readings ever make it nonzero.
- **Decision:** (a). The page's wording, for example: "Of the Claude Code usage your machines recorded this week: Machine A 85%, Machine B 15% (by API list price). The account used 46% of this week's window. Usage elsewhere (computers not added, claude.ai, the mobile app, Claude Design) is in that 46% but can't be measured here." The share's basis is always named, and it is never called a share of the window.
- **Consequences:** limit hits, lockouts and window readings merge across machines, so a lockout recorded on any machine shows on every one. Headroom and peaks gain the other machines' readings.
- **Built 2026-11-07 (steps G7.3 and G7.4), with one change:** usage at API list price is a projection in this codebase (`proj_api_list_price`), so the shares are too.
  - `obs_usage_by_machine` holds requests and tokens, with no cost data, as the structure test requires of every observed view. `proj_api_list_price_by_machine` holds each machine's amount and share, under the seam.
  - Both read `machine_requests`, and each also reports the latest weekly window, which is computed once per query. Looked up once per request, it took the page from 6.5 s to 523 s on real data. Computed once, the report and page take 4.7 s.
  - **Shown only once this machine has joined a folder.** A single machine sees no change.
  - **Another machine's requests** count in the repository table under their own kind, "Other machines", never as this machine's unresolved directories.
  - `explain by-machine` and `explain price-by-machine` list each machine's requests.

## D-103: What a machine's export holds (2026-11-07)

- **Status:** accepted 2026-11-07 ("proceed with your design"). Plan group G7.
- **Context:** the export sits in a folder a sync provider stores. Plan-v2's V4 designed encrypted, append-only segments with a pairing code; that suited a background job writing every minute, which D-074 dropped.
- **Options:**
  - (a) **One file per machine, rewritten whole on each ingest:** gzip-compressed JSON lines, written to a temporary name then renamed, so a reader sees the old file or the new one. Holds only what the views need: request times, model, token counts, speed and service tier; limit-hit and auto-continuation events; status line readings (window values and times); hashed session and message IDs, so cross-machine dedup stays exact. No prompts, responses, tool input or output, file paths, repository names or working directories. Chosen.
  - (b) Append-only segments (plan-v2 V4.2). Rejected: an on-demand export needs no sequence numbers, and one file per machine can't produce a sync conflict, because only that machine writes it.
  - (c) Encrypted exports. Not in the first version: the file holds counts, times and model names, and encryption needs a key shared between machines, which brings back the pairing step. Reconsidered if an export ever carries repository names or paths.
- **Decision:** (a), amended as built (2026-11-07, step G7.1):
  - **What a file holds:** this machine's own stored lines, each scrubbed to the fields the classifier and the views read (`core/machines/scrub.ts`), in a gzip file per kind (`logs`, `readings`) and per month of first reading. An export rewrites only the months that gained lines, so after the first export one small file changes per ingest. (Since D-110 it adds the new lines rather than rewriting the month.)
    - **Why lines, not view rows:** another machine then reads them with the same classifier and views as its own logs, and every rule (D-001 dedup, D-021 position, D-076 attachments, D-077 continuations) applies unchanged.
    - **Proof on real data:** all 268,937 lines on the Mac were scrubbed into a fresh database, and every compared observed and projected view came out identical, requests, readings, lockouts, positions and costs included. Two simulated machines, one with the real database and one empty, then gave identical views end to end. The only exception was the plan-price views, since plan prices are entered per machine.
    - **Size:** 132 MB of scrubbed lines for four months of heavy use, 16 MB compressed.
  - **IDs travel as written, not hashed.** Session, message and request IDs are random and carry no content. Hashing them would stop one session's lines on two machines (after a machine move, say) from deduplicating against each other.
  - **Each line carries its origin:** a hash of its source file's path and its bytes (`nilometerLine`). Two lines that become identical once scrubbed stay two lines, as they are on their machine; on real data, without it, retry notices and readings collapsed. An origin already stored is skipped, so a month written again, or a machine whose database was rebuilt and which comes back under a new ID, adds nothing twice.
  - **Account check:** the file carries a hash of the account Claude Code is logged in to: `oauthAccount.accountUuid` in Claude Code's config file (`~/.claude.json`, or the one in `CLAUDE_CONFIG_DIR`), hashed with a fixed Nilometer prefix so the file never holds the ID itself. A file from another account is refused and listed, never merged. A machine whose config has no account (an API key, or logged out) exports nothing and says why.
    - **Why not the session logs:** spike G7.0 found `ownerAccountUuid` in 3 of 442 log files on the Mac, and only inside tool output text, never as a field of a log line. The logs don't record the account.
    - **What the check can't see:** it's the account logged in when the file is written. Logs from before a switch of accounts would be merged under the current one. The README says so.
  - **Untrusted input:** every file is validated for version, size, account and shape; provider debris (conflict copies, placeholders, empty files) is ignored and counted.
  - **Machine names:** a random machine ID and a label the user chooses, never the hostname.
  - **Repositories stay per machine:** another machine's requests count under "Other machines" in the repository table.
  - **Proofs (step G7.2 tests):** the merged views equal one machine holding every machine's logs, in either import order; nothing is stored twice after a re-export or a rebuilt database; another account, a forged description, a newer format and sync debris (conflict copies, placeholders, a truncated file, a line without an origin) are refused or ignored and counted; an export holds only allowlisted keys and none of the fixtures' text or paths.
  - **Guard proofs:** exporting `cwd`, accepting any account, trusting a description's machine ID, and dropping `parentUuid` or `attachment.type` from the scrub each failed a test. Restored, all pass.
  - **Not built:** D-042's clock tolerance for unattributed usage across machines. That metric is in `explain` only (D-079) and stays as it is.
  - **Checked on two real machines (step G7.6, 2026-11-07):** a Mac and a Windows PC through one OneDrive folder. Each machine's own requests and tokens in the combined view equal its report from before combining, and each stored exactly the other's distinct line origins.
    - **Placeholders:** OneDrive kept the other machine's files online-only on both systems, and reading them downloaded them. No special handling was needed.
    - **What it found:** `verify` counted another machine's requests as requests whose logs are gone from disk, because it looked for their files on disk. They are now left out of the comparison under their own count, since ccusage reads only this machine's logs.

## D-104: A spool read at a new path stores only readings it doesn't already hold (2026-11-21)

- **Status:** accepted 2026-11-21 ("do 1-3"). Step M21.
- **Context:** Nilometer knows each file by its path. A data folder that is moved or copied (`--data-dir`, `NILOMETER_HOME`) carries the status line spool to a new path, so the spool looks like a file never read and is read from its first byte. Every reading the database already held was stored a second time: in G7.6's copies, 25,706 readings on the Mac and 1,343 on the PC, with `status_readings` doubled and 612 window readings listed twice. Peaks and last readings didn't change, since a duplicate has the same value. Session logs aren't affected: they live in Claude Code's folder, not Nilometer's, and requests deduplicate by their IDs (D-001).
- **Options:**
  - (a) **Before storing a spool line, look for the same bytes already stored from this machine's spool at another path; count it instead of storing it, and record the count in the ingest report.** Chosen. A spool line carries its own capture time, hook version and payload, and one file already stores identical lines once (D-002's identity, `UNIQUE (source_file_id, content_hash)`), so identical bytes at another path are the same reading. Nothing is dropped unseen: the run prints how many readings were already stored, and `ingest_report` keeps a row per file.
  - (b) Move the old path's row to the new path, keeping its offset. Rejected: a copy, unlike a move, leaves both paths alive, and a spool written at both paths after the copy would then be read from the wrong offset at one of them.
  - (c) Deduplicate in the views. Rejected: every reading view would carry the rule, and the raw count in `ingest` would still double.
  - (d) Leave it and document it. Rejected once G7.6 showed the doubling in practice.
- **Decision:** (a). Another machine's readings are left out of the check: they never share this machine's spool, and the importer already stores each line once by its origin (D-103).
- **Cost:** none in normal use, where the database holds one local spool path and the check isn't prepared at all. After a move, one indexed lookup per spool line: 8 s for an ingest that recognised 32,871 readings on real data.
- **Proof:** a copy of the Mac's real data folder, ingested at its new path, recognised all 32,871 readings it already held and stored the 107 written since, instead of 33,725 lines. A fixture moving a three-reading spool and adding one stores four, reports three, and then reads on from its offset. With the check removed, that test fails.

## D-105: On Windows, every test takes the 60-second limit (2026-11-21)

- **Status:** accepted 2026-11-21, during the 0.3.1 release. It changes one of D-051's decisions, the timeout for integration tests.
- **Context:** D-051 raised the timeout file by file, for the files that had timed out. Windows CI runners have since timed out four more files in turn: the spool tests (M16, 4.0–7.7 s), the git attribution tests, `combine.test.ts` (0.3.0, 7.3–9.8 s), and then, on 0.3.1's push, `report.test.ts` (7.1 s) and `cli/machines.test.ts` (5.6 s). Each time every result was right, and the same tests run in under a second on a Mac. Each was found by a failed release CI run, after the push.
- **Options:**
  - (a) Keep raising the limit file by file. Rejected: every test that builds a real database is a candidate, and the next one is found only by a failed release.
  - (b) **Raise the limit to 60 s for every test on Windows, in `vitest.config.ts`; keep the 5-second default on macOS and Linux.** Chosen.
  - (c) Raise it everywhere. Rejected: a test that really slows down should still fail somewhere, and on macOS and Linux the default leaves room.
- **Decision:** (b). The per-file limits D-051 added stay, since they also cover loaded Macs.
- **Consequence:** a Windows-only slowdown under 60 s no longer fails CI. The Windows job's run times stay in its log.

## D-106: Development stays in the private repository, and each release is exported (2026-11-24)

- **Status:** accepted 2026-11-24 ("I feel more comfortable developing on the private repo and then just pushing into the public one like we've been doing"). It settles plan-public R7 and changes D-054's decision.
- **Context:** D-048 and D-054 planned to move development into the public repository at the end of the beta, leaving this one with only the material that can never be public. In practice every release since 0.1.0 has been built here and exported: the export (A20 to A22) and the public clone's pre-push scan have caught private terms each time, the last one 2026-11-21.
- **Options:**
  - (a) Move development to the public repository (D-054's choice). Rejected by the maintainer: the private copy is where the personal planning and real-log checks live, and working next to them is the point.
  - (b) **Keep developing here and export each release.** Chosen. D-054 rejected it for one reason, which still holds and is now a rule instead: the export overwrites the public tree.
- **Decision:** (b).
- **Consequences:**
  - **A change made only in the public repository is erased by the next export.** That includes a merged contribution or an edit made on GitHub. Before each export, the public clone is pulled, and any commit there that didn't come from an export is copied into this repository first. The staged diff after an export shows any reversal: a change undone there is one that was missed.
  - **Contributions keep their author** only if they are copied with their authorship (for example `git am` of the contributor's patch). A plain re-typing would lose it.
  - **The gates stay as they are:** the export's A20 to A22 checks and the public clone's pre-push scan.

## D-107: Prices are published as one reviewed file, and an install downloads it only when asked (2026-12-27)

- **Status:** accepted 2026-12-27 ("Is there a way for our program to automatically pull the latest models so we do not have to manually release versions every time?", then "yes start with step 1"). Refines [D-005](decisions.md); its rules for rows stand.
- **Context:** a new price needed an npm release and an upgrade on every machine.
  - Opus 5.6 launched 2026-12-21. By 2026-12-27 it was thousands of real requests, all left out of the amounts.
  - **A price change was missed entirely.** Sonnet 5.5's cache reads went from $0.20 to $0.10 per million on 2026-10-07 (Anthropic's release notes). The table, read on 2026-10-04, still said $0.20 on 2026-12-27. Nothing looks at the page again once a row exists, and a wrong price shows no warning, unlike a missing one.
- **Options:**
  - (a) Fetch LiteLLM's table, as ccusage does. Rejected again, for D-005's reasons: no dates, and nobody checks a wrong rate before it is used.
  - (b) Each install reads Anthropic's pricing page. Rejected: the page gives names rather than model IDs, states no dates, and a layout change would break or misprice every install at once.
  - (c) **One reviewed `prices.json` on the public repository's `prices` branch, downloaded on request.** A daily workflow compares the page with it and opens a pull request; a person checks and merges. Chosen.
  - (d) (c), with downloads on by default. Rejected: "no network requests when it runs" is a promise the README and SECURITY.md make, and an upgrade shouldn't change it without asking.
- **Decision:** (c).
  - **`nilometer prices update`** downloads the file now. **`nilometer prices auto on`** lets an ingest do it, at most once a day, counting failed attempts so a machine with no connection doesn't wait on every ingest. **`prices status`** shows what's in use and what has no price.
  - **The request:** a fixed HTTPS address, no redirects, 5 seconds, 1 MB. It sends nothing about the user or their usage; GitHub sees the IP address, as for any download.
  - **What's accepted:** the same validation as the committed file. Model IDs may not hold control characters, since they are printed.
  - **Which copy wins:** `revision` goes up by one with every change, and the higher one is used whole. A merge row by row was rejected: a row removed as wrong would come back from the older copy.
  - **`format`** goes up when a field changes meaning. A build refuses a newer format instead of ignoring what it doesn't know, which could misprice silently.
  - **A damaged download** is passed over and named; the package's own prices still work.
  - **The workflow proposes, never publishes.** It reads the page strictly and fails on anything it doesn't recognize. A changed price is dated the day it was seen, and the pull request says to replace that with the announced date.
- **Consequences:**
  - **The `prices` branch comes first.** A price is changed there, then copied into `core/pricing/prices.json` before the next release. Editing both separately could give two different files one revision. A test fails when the committed rows change without a new revision.
  - **The release export doesn't touch the branch** (D-106): it replaces the files on `main` only.
  - **Prices now depend on who can write to that branch.** The file is data: the worst a bad one can do is show wrong amounts, among the projections.

## D-108: A prompt over a model's threshold is priced at its published higher rates (2026-12-27)

- **Status:** accepted 2026-12-27. Completes audit M22, which left this for later.
- **Context:** Claude Haiku 5.5 charges more for "a request whose prompt is over 100,000 tokens", counting cache reads and writes. The table had one set of rates per model, so such a request was reported as unpriced.
- **Options:**
  - (a) Leave it unpriced until a real request crosses the threshold. Rejected: the rates are published, and with D-107 the published file should be able to hold every rate on the page.
  - (b) Two rows per model, one per tier. Rejected: a row is keyed by model and date, and every reader assumes one.
  - (c) **An optional second set of rates on the row, `long_context`, used for the whole request when its input is over `standard_rate_max_input_tokens`.** Chosen (migration 034).
- **Decision:** (c). The page says each request is priced on its own by its prompt length, so the higher rates apply to all its tokens, output included.
- **Consequences:**
  - A model with a limit and no second set stays `long_context_rate_unverified`, as before: the pre-4.6 models.
  - Fast mode over a threshold also stays unpriced. No model publishes both, and combining the two would be a guess.

## D-109: The page is built without rereading log text, and draws a window's chart when it's opened (2026-12-28)

- **Status:** accepted 2026-12-28. Step M25. Continues [D-096](decisions.md), whose 6.5 s page had grown to 23 s, or 35 s on an uncached database, after two more months of data.
- **Context, from a profile of a real 9.5 GB database:**
  - **An alias made one lookup run once per request.** `request_repositories` (D-092) finds the kind of an alias's target in a subquery. SQLite ran it again for every aliased request, scanning every request each time: 13 s of a 23 s page.
  - **Lists of requests read `raw_lines` only to sort by file and line.** Its rows hold each line's full text, so each request cost a disk read on an uncached database: about 17 s.
  - **A date formatter was built for every timestamp:** 3.5 s.
  - **Every window's chart over time was in the page, closed:** 236 charts and 55,500 table rows, over half of a 45 MB file, all built into elements on load.
- **Options for the closed charts:**
  - (a) Draw them in the browser from embedded data. Rejected: a second drawing of the same chart to keep equal to the first, and nothing without JavaScript (D-070).
  - (b) Show only recent windows. Rejected: a number whose readings aren't in the page no longer resolves to them (principle 4).
  - (c) **Keep each one's markup in `<noscript>` inside its `<details>`.** With scripting on, a browser keeps that as text until the series is opened, and the script then puts it in place. With it off, it is ordinary content. Chosen.
- **Decision:**
  - (c), for the series only.
  - **Migration 035:** alias targets are computed once, and `obs_usage_events` and `machine_requests` take a request's file from the path `requests_dedup` stores. Both gain the line's place as columns.
  - **Event locations** come from the `raw_lines_order` index alone.
  - **One formatter per zone.**
- **Proof:** on two copies of one real database, the old and new builds gave the same page, text report and JSON, line for line, apart from the `<noscript>` tags, the page's script and the time and place they were produced.
- **Consequences:**
  - The file is still about 45 MB. That's disk space, not waiting.
  - Find-in-page doesn't reach a series that hasn't been opened.
  - `innerHTML` is used once, on markup this program wrote and escaped.
  - **Not addressed: the export for combined machines** rewrites the current month's file on every ingest (D-103), about 10 s late in a busy month, and `view` runs an ingest before it builds the page.

## D-110: An export adds new lines to a month's file instead of rewriting it (2026-12-28)

- **Status:** accepted 2026-12-28 ("yes", to the sync fix D-109 left open). Step M26. Refines [D-103](decisions.md): the files, their names, their lines and `EXPORT_FORMAT` are unchanged.
- **Context:** any new line made an ingest read, scrub and compress the whole current month again. In a month with 235,000 lines that was most of a 15 s ingest, on every `report`, `view` and Refresh, and it grew through the month.
- **Options:**
  - (a) One file per day. Rejected: older versions ignore names they don't know, so every machine would have to update together, and the folder would gain files without end.
  - (b) **Add the new lines to the month's file as one more gzip member.** Chosen. The gzip format defines a file as one or more members read as one, and Node's `gunzipSync`, which every released version reads with, does that.
  - (c) Keep the scrubbed month in the database and only compress it again. Rejected: a second copy of every line, and compressing alone still grows with the month.
- **Decision:** (b), with migration 036's `export_files` recording each file's hash, last line and number of members.
  - **Only a file that is byte for byte the one last written is added to.** A missing, older or damaged one is written whole, so what a sync provider does to a file still heals itself, as it did when every export rewrote it.
  - **Each file has its own position,** recorded after the file is written. A run stopped in between leaves a hash that doesn't match, so that file is written whole.
  - **After 50 members they are joined into one,** from the file itself, since small members compress less well.
  - **The file is still written to a temporary name and renamed,** so a reader never sees half of one. A provider that uploads whole files still uploads the month's; only the work on this machine shrinks.
- **Proof:** the released 0.3.0 and 0.4.0 each read a real folder with a three-member file and stored all 667,435 lines, none missing and none extra.
- **Consequence:** the ingest output's "lines written" now counts the lines added, not the month's.

## D-111: The Overview is one large picture with three views and a date range (2026-12-30)

- **Status:** accepted 2026-12-30, from 17 mockups. Step M27. Refines [D-084](decisions.md): the tabs stay, and the Overview's four cards are replaced.
- **Context:** the Overview repeated small copies of the other tabs' charts, with no way to choose a period and nothing to say whether this week was unlike the others.
- **Options:**
  - (a) Keep the cards and restyle them. Rejected: four small charts still leave no single thing to read first.
  - (b) One picture holding everything. Rejected: the level now, the week so far and past weeks need different axes.
  - (c) **One large picture at a time, chosen with three buttons:** Now (a measuring column, with a line where each earlier week ended), This week (the week's line over the range earlier weeks were in), Past weeks (one basin per week). Lockouts, models and repositories follow below. Chosen.
- **Decision:**
  - **Date ranges are 4 weeks, 8 weeks and All,** opening on 8, and end with the current weekly window. With none open, the last reset is carried forward by whole weeks. A window belongs to a range when its middle does. The range covers the Overview only.
  - **The usual week is observed, not projected.** At every 3 hours it takes each earlier week's last reading so far and shows the middle and the middle half. A week with no reading by then isn't counted there, stale readings are left out (D-089), and nothing is drawn from fewer than 3 weeks.
  - **A replaced window** (a new one opened before its reset) counts in the usual week only until then, and stays in Past weeks as its own basin. Real data has some.
  - **A lockout is counted in one window,** that of its first hit, and in the earlier reset where two overlap, as limit hits are (D-023).
  - **A week without readings is drawn hatched,** never as an empty one.
  - **No projection on the Overview,** as in D-084. The mockup's API list price box was left out; it stays on its own tab.
  - **The queries are in the loader, with no migration,** so 0.4.1 still opens the database.
  - **Animations** are CSS only, run once, never count a number up, and are off for reduced motion and print.
- **Consequences:**
  - The highest weekly peak, the limit hit count, the lines per plan and the "resumed" count are no longer on the Overview. They stay on their tabs.
  - Without JavaScript, the three views of the 8-week range follow one another.

## D-112: The Overview answers in words, and keeps its log lines folded (2026-12-30)

- **Status:** accepted 2026-12-30, from the first day of use. Step M28. Refines [D-111](decisions.md).
- **Context:** the water in Now looked like a default, since nothing on it changed with the date range. Selecting the line or the number listed up to 167 `file:line` rows, which told the reader nothing. The page opened with three lines of particulars.
- **The average week:** the mean of the last readings of the range's earlier weeks, drawn as a second, lighter level. When the range changes only it moves; the water stays this week's level.
  - **Which weeks:** those that ran to their reset. A window replaced early was cut short, so it would pull the average down. At least two, since one week's own line already shows it.
  - **Rejected: making the water itself the average.** The page's largest number and its picture would then say different things.
- **Tracing (principle 4) stays, folded away.** Options:
  - (a) Remove the lists from the Overview. Rejected: a number that can't be traced to its events breaks principle 4.
  - (b) **One closed "Sources" per section,** naming each of its numbers, each opening its lines. The exact span and zone (principle 5) are in it too, with the days always in view. Chosen.
  - **Only a week answers a click in the picture,** with a sentence saying what it was, and its lines folded below.
- **Less text:** the header is the title and the last ingest with its zone's short name. The privacy note, the zone's full name and the time produced are in a footer. "Where the numbers come from" is closed until opened.
- **Consequences:**
  - Averages and medians on the Overview are written whole.
  - A zone's short name comes from the time zone data of the Node version that builds the page, as its clock times do.
  - The other tabs keep their lists as they were.

## D-113: One water level, and sources grouped by project and session (2026-12-30)

- **Status:** accepted 2026-12-30, from the second look at the page. Step M29. Refines [D-112](decisions.md).
- **One water level.** D-112's second level read as two answers. The water is now the average week, so it moves with the date range, and this week is a tag on the column. This is the option D-112 rejected because the page's main number and its picture would differ; the average now stands beside this week's number, at the same size. Until two earlier weeks exist, the water is this week.
- **Sources are grouped,** on every tab: by project, then session, most lines first, each closed until opened.
  - **Rejected: by repository from the database.** One log file can hold work in several repositories, and the list shows where a line is, which is the file.
  - **A project's name** is the known repository whose path gives its folder's name. Claude Code writes every other character as a hyphen, which can't be undone, so a folder that matches none keeps its own name.
  - A session's subagents write files of their own, and count with it.
- **A list can be closed:** by selecting the same thing again, by its Hide button, or by closing the disclosure it was opened from.
- **The privacy policy is a pop-up** behind a footer button, using the browser's own popover, so it needs no script. It also holds the zone and the time produced. **It no longer says that no data leaves the computer when machines are combined** (D-103): that was untrue there.
- **"Where the numbers come from" is gone,** with its chart. Each section states its own span, and why usage starts later than tokens is behind the "i" in Past weeks.
- **Elapsed lockout time is a square tile** beside the token lists.

## D-114: Usage windows as beads on a string per week (2026-12-30)

- **Status:** accepted 2026-12-30, from the approved mockups (option L). Step M30. Replaces the gauge of [D-070](decisions.md) and [D-090](decisions.md), and extends [D-111](decisions.md)'s date ranges to a second tab.
- **Context:** the gauge drew every window as a column on one axis. With more than 200 windows each column was a sliver, and nothing said which week or day it was in. The page should also feel closer to a usual dashboard, while keeping a graphic of its own.
- **The picture:** one row per weekly window, newest first, one bead per 5-hour window, filled to its highest reading. The week's last reading is at the row's end.
  - **A bead stands where its window ran.** The mockup spaced beads evenly within a day. True places show the time of day, the gaps, and what is left of the week. **Beads that would overlap are moved apart,** by the least that keeps both visible.
  - **Day names repeat where weeks start on another day.** Rejected: one row of names, which would be wrong for some rows.
- **A window's week is the one its first reading falls in.** Its start would put a window that began minutes before the week in the wrong one. A week replaced before its reset holds only what came before that, and its string stops at its last reading.
- **A window in no recorded week** has a row of its own under All, and is counted only there.
- **Three figures** stand over the picture, as on a usual dashboard: the open 5-hour window, this week, and how many 5-hour windows reached the limit in the range.
- **One date range for the page.** Choosing it on one tab changes the other. The strings are drawn once and shown or hidden, since a copy per range would triple the page's beads.
- **Selecting a bead or a week** says what it was, and opens its readings over time. Both close together.
- **What moved:** the counts of readings and hits that no bead shows were lines under the chart. They are in the Sources of All, the range they describe, and still in the text report. The table still lists every window.

## D-115: Renamed repositories are joined, and the two limits are told apart (2026-12-30)

- **Status:** accepted 2026-12-30, from use. Step M31. Extends [D-092](decisions.md), and refines [D-111](decisions.md) and [D-113](decisions.md).
- **Context:** a renamed project showed as two repositories, and its old folder, gone before it was first read, as a row per subfolder. An alias matched one exact path, so it would have taken 27 of them. On Past weeks, a red week and a red dot both said "limit" without saying which.
- **An alias covers the old folder's subfolders.** A subfolder Git identified as a repository of its own keeps its own row. The most specific alias wins.
- **A rename is found by the repository's first commit.** It stays the same through a rename, a move or a new clone. Ingest saves each repository's once, while its folder exists. When the folder is gone and exactly one existing repository has the same one, the two are joined.
  - **It isn't the guess D-092 rejected.** That was matching folder names. This is a recorded fact about both folders.
  - **What it can get wrong:** a deleted fork or a copy made from a template with its history joins the one copy left. So every automatic join is named where it counts and in the ingest output, with the command that undoes it. An undone one is never made again.
  - **With two copies left** nothing says which one it became, so nothing is joined. **A shallow clone** is skipped: its oldest commit is only where the copy was cut.
  - **A folder that returns** drops its join, as with a drive that was unplugged.
  - **The user's own alias comes first,** and is never replaced.
  - **Rejected: joining folders one session ran in.** A session often visits several projects, and on real data this joined many unrelated ones.
  - **It can't help with a folder deleted before this version** read its first commit. That needs an alias.
- **Automatic joins have a table of their own,** so what ingest found is never mixed with what the user entered.
- **Past weeks names the weekly limit.** Each red week says when it was reached and how long that was before the reset, from its first reading at 100% or its first weekly limit hit, whichever is earlier. Lockouts are marked by limit, in shape as well as color. One with hits on both limits counts as weekly.
- **On Now, the average's number is in the water it describes,** and this week's is only the headline. D-113 had the average beside the headline and a tag on the column repeating it. A phone has no room beside the column, so there the average is under the picture.

## D-116: Lapis and sand, one blue scale for weeks, and weeks known to start at zero (2026-12-30)

- **Status:** accepted 2026-12-30, from use. Step M32. Refines [D-111](decisions.md) and [D-115](decisions.md).
- **The usual range had a gap at the start of the week.** One of three earlier weeks had no reading until its second day, so for that time only two weeks counted, and the range needs three.
  - **A week first read at 0% now counts from its start.** Use only rises within a window ([D-089](decisions.md)), so nothing had been used before that reading. This is what the reading says, not a guess.
  - **A week first read any higher still counts only from that reading.** Nothing says how it got there. Rejected: a line from zero up to it, and a range drawn from two weeks.
- **Palette:** lapis blue, papyrus, sand and gold, after the Egyptian theme of the name. Checked by script for contrast and for color blindness, in light and dark. Terracotta was tried for limits and rejected: too close to gold. Garnet passes.
- **Past weeks:** a week's blue is darker the more was used, and no week is red. The number, and the square under it, already say that the limit was reached. The weekly lockout's square is the blue of a full week.
- **Keys name only what the picture doesn't:** the two lockouts, and weeks without readings. The key under Now is gone, since the water names itself.
- **The page is up to 1,440 pixels wide,** from 1,040.

## D-117: One summary card, and an Overview that fits one screen (2026-12-30)

- **Status:** accepted 2026-12-30, from use and from a video of a dashboard redesign. Step M33. Replaces the square lockout tile of [D-113](decisions.md) and the large headline of each view ([D-111](decisions.md)).
- **One card holds the range's four numbers:** used this week, the average week, weeks at the limit, and elapsed lockout time. It stays in place whichever view is chosen. Each number was a view's own headline before, so seeing all four took three clicks.
- **Its label states both spans when they differ.** Session logs go back further than status line readings, so "All" covers more time for lockouts than for weeks.
- **The average is also written in the water,** smaller, as each line in the column carries its own number. This week's isn't repeated there ([D-115](decisions.md)).
- **The graphics are shorter, and the token lists stand beside them,** three bars each, with a button that counts the rest. Aimed at a window 820 pixels tall. Rejected: scaling the graphics to the window, which would move every label the page places by hand.
- **No log means no lockout time,** not 0.
- **The page is called Nilometer.** "Claude subscription usage" stands beside the name; the text report keeps it as its title.

## D-118: Every menu is the same pill (2026-12-30)

- **Status:** accepted 2026-12-30. Step M34. Changes how [D-084](decisions.md)'s tabs and [D-111](decisions.md)'s buttons look, not what they do.
- **The chosen item is a dark pill everywhere:** tabs, views and date ranges, from one shared style rule. There were three styles before: underlined tabs, blue pills and a dark switch.
- **Views and date ranges sit on a sand strip; tabs don't.** The strip marks a choice within the page, apart from moving between tabs.
- **The projected tabs keep their dashed gold line and label,** which set them apart whether or not one is chosen. Their dashed underline went with the others.

## D-119: Lockouts on a timeline, and charts a phone can read (2026-12-30)

- **Status:** accepted 2026-12-30, from the mockups. Step M35. Replaces the lockout duration bars of [D-070](decisions.md) and [D-075](decisions.md)'s lanes, and extends the date range of [D-111](decisions.md) to the Interruptions tab.
- **One pin per lockout, at its first limit hit,** with its length as the label. The bars compared lengths but didn't show when lockouts happened or how they gathered.
  - **Heights mean nothing,** and the "i" says so: they keep each label off the other pins' lines. Rejected: the mockup's three fixed heights, where labels ran together with real data.
  - **In a crowd of more than eight, the shortest lose their label,** never their pin. Every lockout is in the table.
- **A strip under the pins shows each lockout at its true length** over the weekly window's level, drawn only where it was read. One too short to see is a thin line, and the "i" says that too.
- **The marks are Past weeks' own:** a square for a weekly lockout, a circle for a 5-hour one.
- **Four numbers lead,** for the chosen range: elapsed lockout time, weekly and 5-hour lockouts, and the longest one. A lockout belongs to the range its first hit is in, as on the Overview.
- **Everything recorded stays below,** whatever the range, with the hit counts, the plan periods and every lockout. The table now names each lockout's limit. A session resumed by Claude Code is told in the pin's text and the table instead of by a ring.
- **On a phone, model and repository bars are drawn at the phone's width,** with each name above its bar. The other charts keep their size and scroll sideways. Before, all of them shrank until the text couldn't be read. Rejected: drawing every chart twice, which would double the page's largest charts.

## D-120: Models, repositories and machines share one tab, drawn as a river delta (2026-12-30)

- **Status:** accepted 2026-12-30. Step M36. Replaces three tabs of [D-084](decisions.md) and [D-102](decisions.md), and the bar charts [D-119](decisions.md) had drawn a second time for phones.
- **One tab, "Where it went",** with the date buttons the other tabs have. The three old tabs counted the same requests three ways, and ignored the date range.
- **The picture is a delta:** each model flows in from the left, they join into one river, and it splits into a branch for each repository. A stream's width is its part of the range's output tokens.
  - **It doesn't link a model to a repository,** and the "i" says so. Both sides are separate counts of the same requests. Rejected: ribbons from each model to each repository, which cross too much to follow.
  - **Five models and eight repositories have a name;** the rest share one stream. The tables list every one.
  - **A pale branch** is a folder that's gone. Repositories go by their folder's name, or the whole path where two share one.
- **Machines are a short list under it,** only when they're combined, rather than a third side of the river. A request from another machine has no repository here, so those would have been one branch twice.
- **The totals are counted on their own,** not added up from the lists, so a test can check that models, repositories and machines each add up to them.
- **A share too small for a decimal reads "under 0.1%",** never 0%.
- **The largest model's and repository's requests are listed in the river, not again in the card's Sources.** The second copies made the page 2.5 MB larger.

## D-121: The projected tabs get the page's new look, in gold (2026-12-30)

- **Status:** accepted 2026-12-30. Step M37. Replaces the charts of [D-084](decisions.md)'s Burn rate tab and of [D-070](decisions.md)'s price section. What is projected, and how, is unchanged ([D-026](decisions.md), [D-027](decisions.md)).
- **Gold means projected, blue means observed.** On Burn rate, the water is blue as far as it was read and continues as pale gold under a dotted line. D-084 had made the projection gray because gold beside a red limit line was hard to tell apart; the limit line is now gray, so gold is free. Every card is also tagged "Projected", so color is never the only sign.
- **The line starts at the last reading,** not at the window's start. It's the same line, drawn only where nothing has been read yet.
- **The first number is what the projection comes down to:** when the limit is projected, or, when it isn't projected before the reset, the level projected at the reset. A limit time after the reset says little, as the window has started again by then. It's still in the table and in the text report's sentence behind each label.
- **API list price is an obelisk for each month,** its tip at the amount, with the plan price entered as a dashed line. Both amounts are labeled and never subtracted (principle 3). Rejected: a dollar axis, since each obelisk carries its own number; and a total over all months, which would invite comparing it with the plan.
- **The premise, the scope and "not a bill" stay in sight** once on each tab, and behind the "i" on the tables below.
- **No date buttons here.** Burn rate is about the windows open now, and prices are by calendar month.
