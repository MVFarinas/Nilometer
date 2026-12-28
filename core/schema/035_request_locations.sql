-- 035_request_locations: the report's repository and machine views stop repeating and over-reading work (D-109, step M25).
--
-- Two costs that grew with the data, neither changing a result:
--   1. request_repositories (030) looked up each alias target's kind in a subquery that SQLite ran again for every
--      aliased request, scanning every request each time. It is now computed once per alias.
--   2. obs_usage_events and machine_requests (033) joined raw_lines only to learn which file a request came from.
--      raw_lines holds every line's full text (gigabytes), so on an uncached database that was one disk read per
--      request. requests_dedup already holds the file's root and path, unique in source_files, so they join that.

DROP VIEW request_repositories;

-- Observed: each deduplicated request with its repository, as in 030, with alias targets computed once (D-109).
CREATE VIEW request_repositories AS
WITH attributed AS (
  SELECT
    d.raw_line_id,
    d.cwd,
    CASE
      WHEN r.cwd IS NULL THEN 'unresolved'
      WHEN r.repo_root IS NOT NULL AND r.root_exists = 1 THEN 'repo'
      WHEN r.repo_root IS NOT NULL THEN 'missing'
      ELSE r.kind
    END AS repo_kind,
    COALESCE(r.repo_root, d.cwd) AS repository,
    r.resolved_via
  FROM requests_dedup d
  LEFT JOIN repositories r ON r.cwd = d.cwd
),
normalized AS MATERIALIZED (
  SELECT
    raw_line_id,
    cwd,
    repo_kind,
    CASE
      WHEN repository GLOB '[A-Za-z]:[\/]*'
      THEN upper(substr(repository, 1, 1)) || replace(substr(repository, 2), char(92), '/')
      ELSE repository
    END AS repository,
    resolved_via
  FROM attributed
),
targets AS MATERIALIZED (
  -- An aliased request takes its target's kind, so the two count as one row: a repository when any
  -- request under the target is one, else whatever the target has, else its own.
  SELECT
    a.from_repository,
    a.to_repository,
    (SELECT m.repo_kind FROM normalized m WHERE m.repository = a.to_repository
       ORDER BY m.repo_kind = 'repo' DESC, m.repo_kind LIMIT 1) AS to_kind
  FROM repository_aliases a
)
SELECT
  n.raw_line_id,
  n.cwd,
  CASE WHEN t.from_repository IS NULL THEN n.repo_kind ELSE COALESCE(t.to_kind, n.repo_kind) END AS repo_kind,
  COALESCE(t.to_repository, n.repository) AS repository,
  n.resolved_via,
  -- The repository the request had before an alias moved it; NULL when no alias applies.
  CASE WHEN t.from_repository IS NULL THEN NULL ELSE n.repository END AS aliased_from
FROM normalized n
LEFT JOIN targets t ON t.from_repository = n.repository;

DROP VIEW machine_requests;

-- Observed: each deduplicated request with the machine that recorded it, as in 033, plus its line's place (D-109).
CREATE VIEW machine_requests AS
-- Materialized: window_instances is costly, and a correlated lookup would run it once per request (G7.4: 523 s on
-- real data before, against 6.5 s for the whole page).
WITH week AS MATERIALIZED (SELECT starts_at_utc, reset_at_utc FROM latest_weekly_window),
this AS MATERIALIZED (SELECT machine_id, label FROM this_machine)
SELECT
  d.raw_line_id,
  d.dedup_key,
  d.timestamp_utc,
  d.model,
  -- This machine has no row in machines; its ID and label come from this_machine, else plain names.
  COALESCE(mf.machine_id, (SELECT machine_id FROM this), 'this-machine') AS machine_id,
  COALESCE(m.label, CASE WHEN mf.machine_id IS NULL
    THEN COALESCE((SELECT label FROM this), 'This machine') END, 'Unnamed machine') AS machine_label,
  mf.machine_id IS NULL AS is_this_machine,
  d.input_tokens,
  d.output_tokens,
  d.cache_read_tokens,
  COALESCE(d.cache_write_5m_tokens, 0) + COALESCE(d.cache_write_1h_tokens, 0)
    + COALESCE(d.cache_write_unsplit_tokens, 0) AS cache_write_tokens,
  -- Inside the latest weekly window with a reading: its seven days back from the reset.
  COALESCE(d.timestamp_utc >= w.starts_at_utc AND d.timestamp_utc < w.reset_at_utc, 0) AS in_latest_week,
  -- Where the request's line is, in the canonical raw line order (001), so listing requests in it needs no raw_lines.
  f.id AS source_file_id,
  d.first_run_id,
  d.line_number
FROM requests_dedup d
JOIN source_files f ON f.root = d.root AND f.relative_path = d.relative_path
LEFT JOIN machine_files mf ON mf.source_file_id = f.id
LEFT JOIN machines m ON m.machine_id = mf.machine_id
LEFT JOIN week w;

DROP VIEW obs_usage_events;

-- Observed: every deduplicated request with its repository, as in 033, plus its line's place (D-109).
CREATE VIEW obs_usage_events AS
SELECT
  d.raw_line_id, d.dedup_key, d.session_id, d.timestamp_utc, d.model,
  CASE WHEN mf.machine_id IS NULL THEN r.repository END AS repository,
  CASE WHEN mf.machine_id IS NULL THEN r.repo_kind ELSE 'other_machine' END AS repo_kind,
  d.input_tokens, d.output_tokens, d.cache_read_tokens,
  d.cache_write_5m_tokens, d.cache_write_1h_tokens, d.cache_write_unsplit_tokens,
  CASE WHEN mf.machine_id IS NULL THEN r.aliased_from END AS aliased_from,
  -- Where the request's line is, in the canonical raw line order (001), so listing requests in it needs no raw_lines.
  f.id AS source_file_id,
  d.first_run_id,
  d.line_number
FROM requests_dedup d
JOIN request_repositories r ON r.raw_line_id = d.raw_line_id
JOIN source_files f ON f.root = d.root AND f.relative_path = d.relative_path
LEFT JOIN machine_files mf ON mf.source_file_id = f.id;
