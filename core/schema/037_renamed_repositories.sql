-- 037_renamed_repositories: an alias covers its old subfolders, and a renamed repository is joined by its first commit (D-115, step M31).
--
-- 1. An alias (030) matched one exact path. A renamed project whose folder was gone before its first ingest left a
--    row for each subfolder a session had run in, and each needed an alias of its own. Now one alias covers them all,
--    except a subfolder git identified as a repository of its own.
-- 2. Nothing in the logs links an old path to a new one (D-028), but git does: a renamed or moved repository keeps
--    its first commit. Each repository's first commit is saved while its folder exists, and once that folder is gone
--    and exactly one existing repository has the same first commit, ingest links the two (core/ingest/renames.ts).

-- The first commit of each repository seen on this machine, kept after its folder is gone.
CREATE TABLE repository_commits (
  repository   TEXT PRIMARY KEY, -- derived: the repository's root as git gave it (repositories.repo_root), written as request_repositories writes it
  first_commit TEXT NOT NULL,    -- derived: git rev-list --max-parents=0 HEAD; several first commits are sorted and joined by spaces
  observed_at  TEXT NOT NULL     -- derived: ISO-8601 UTC time it was read
) STRICT;

-- Links found by ingest, never entered by the user, whose own are in repository_aliases and come first.
CREATE TABLE repository_renames (
  from_repository TEXT PRIMARY KEY, -- derived: the repository whose folder is gone
  to_repository   TEXT NOT NULL,    -- derived: the one existing repository with the same first commit
  first_commit    TEXT NOT NULL,    -- derived: the first commit both have
  found_at        TEXT NOT NULL,    -- derived: ISO-8601 UTC time the link was made
  undone_at       TEXT,             -- source: user entry, when the user undid it or entered an alias of their own; it's then never made again
  CHECK (from_repository <> to_repository)
) STRICT;

DROP VIEW request_repositories;

-- Observed: each deduplicated request's repository, as in 035, after the user's aliases and the renames ingest found, each covering its subfolders (D-115).
CREATE VIEW request_repositories AS
WITH folders AS MATERIALIZED (
  -- One row per working directory, not per request: matching links to each request took seconds (D-109).
  SELECT
    c.cwd,
    CASE
      WHEN r.cwd IS NULL THEN 'unresolved'
      WHEN r.repo_root IS NOT NULL AND r.root_exists = 1 THEN 'repo'
      WHEN r.repo_root IS NOT NULL THEN 'missing'
      ELSE r.kind
    END AS repo_kind,
    CASE
      WHEN COALESCE(r.repo_root, c.cwd) GLOB '[A-Za-z]:[\/]*'
      THEN upper(substr(COALESCE(r.repo_root, c.cwd), 1, 1))
        || replace(substr(COALESCE(r.repo_root, c.cwd), 2), char(92), '/')
      ELSE COALESCE(r.repo_root, c.cwd)
    END AS repository,
    r.repo_root IS NOT NULL AS is_root,
    r.resolved_via
  FROM (SELECT DISTINCT cwd FROM requests_dedup WHERE cwd IS NOT NULL) c
  LEFT JOIN repositories r ON r.cwd = c.cwd
),
links AS MATERIALIZED (
  SELECT from_repository, to_repository, 'entered' AS link FROM repository_aliases
  UNION ALL
  SELECT from_repository, to_repository, 'first_commit' FROM repository_renames
  WHERE undone_at IS NULL AND from_repository NOT IN (SELECT from_repository FROM repository_aliases)
),
matched AS (
  SELECT
    f.cwd, k.to_repository, k.link,
    -- The most specific link wins, so a subfolder can have an alias of its own.
    ROW_NUMBER() OVER (PARTITION BY f.cwd ORDER BY length(k.from_repository) DESC) AS place
  FROM folders f
  JOIN links k ON f.repository = k.from_repository
    OR (f.is_root = 0
      -- The separator is part of the match: /a/app covers /a/app/src and not /a/app-two.
      AND substr(f.repository, 1, length(k.from_repository) + 1) = k.from_repository || '/'
      -- A project moved into a folder of its old place: what is in the new place is there already.
      AND f.repository <> k.to_repository
      AND substr(f.repository, 1, length(k.to_repository) + 1) <> k.to_repository || '/')
),
targets AS (
  SELECT m.cwd, m.link,
    -- An alias entered to a repository that was itself renamed later follows it. Nothing else takes two steps.
    COALESCE(n.to_repository, m.to_repository) AS repository
  FROM matched m
  LEFT JOIN links n ON n.from_repository = m.to_repository AND n.link = 'first_commit' AND m.link = 'entered'
  WHERE m.place = 1
),
kinds AS (
  -- A linked request takes its target's kind, so the two count as one row: a repository when any
  -- folder under the target is one, else whatever the target has, else its own.
  SELECT repository, CASE WHEN MAX(repo_kind = 'repo') = 1 THEN 'repo' ELSE MIN(repo_kind) END AS repo_kind
  FROM folders GROUP BY repository
),
homes AS MATERIALIZED (
  SELECT
    f.cwd,
    CASE WHEN t.cwd IS NULL THEN f.repo_kind ELSE COALESCE(k.repo_kind, f.repo_kind) END AS repo_kind,
    COALESCE(t.repository, f.repository) AS repository,
    f.resolved_via,
    CASE WHEN t.cwd IS NOT NULL THEN f.repository END AS aliased_from,
    t.link
  FROM folders f
  LEFT JOIN targets t ON t.cwd = f.cwd
  LEFT JOIN kinds k ON k.repository = t.repository
)
SELECT
  d.raw_line_id,
  d.cwd,
  COALESCE(h.repo_kind, 'unresolved') AS repo_kind,
  h.repository,
  h.resolved_via,
  -- The repository the request had before a link moved it; NULL when none applies.
  h.aliased_from,
  -- Who made that link: 'entered' by the user, or 'first_commit' by ingest; NULL when none applies.
  h.link AS aliased_by
FROM requests_dedup d
LEFT JOIN homes h ON h.cwd = d.cwd;

DROP VIEW obs_usage_events;

-- Observed: every deduplicated request with its repository, as in 035, plus who linked it there (D-115).
CREATE VIEW obs_usage_events AS
SELECT
  d.raw_line_id, d.dedup_key, d.session_id, d.timestamp_utc, d.model,
  CASE WHEN mf.machine_id IS NULL THEN r.repository END AS repository,
  CASE WHEN mf.machine_id IS NULL THEN r.repo_kind ELSE 'other_machine' END AS repo_kind,
  d.input_tokens, d.output_tokens, d.cache_read_tokens,
  d.cache_write_5m_tokens, d.cache_write_1h_tokens, d.cache_write_unsplit_tokens,
  CASE WHEN mf.machine_id IS NULL THEN r.aliased_from END AS aliased_from,
  CASE WHEN mf.machine_id IS NULL THEN r.aliased_by END AS aliased_by,
  -- Where the request's line is, in the canonical raw line order (001), so listing requests in it needs no raw_lines.
  f.id AS source_file_id,
  d.first_run_id,
  d.line_number
FROM requests_dedup d
JOIN request_repositories r ON r.raw_line_id = d.raw_line_id
JOIN source_files f ON f.root = d.root AND f.relative_path = d.relative_path
LEFT JOIN machine_files mf ON mf.source_file_id = f.id;
