-- 034_price_updates: rates for prompts over a model's threshold, and the price table's update setting (D-107, D-108).
--
-- Claude Haiku 5.5 charges a whole request more once its prompt passes 100,000 tokens, counting cache reads and
-- writes. 007 could only report such a request as unpriced; these columns hold the published higher rates. The
-- view is recreated rather than editing 007, which existing databases have applied. Views that read request_costs
-- resolve it by name, so they need no change.

ALTER TABLE prices ADD COLUMN long_context_input_per_mtok REAL; -- source: pricing page, input over standard_rate_max_input_tokens; NULL when not published
ALTER TABLE prices ADD COLUMN long_context_output_per_mtok REAL; -- source: pricing page, output over the threshold
ALTER TABLE prices ADD COLUMN long_context_cache_write_5m_per_mtok REAL; -- source: pricing page, 5-minute cache writes over the threshold
ALTER TABLE prices ADD COLUMN long_context_cache_write_1h_per_mtok REAL; -- source: pricing page, 1-hour cache writes over the threshold
ALTER TABLE prices ADD COLUMN long_context_cache_read_per_mtok REAL; -- source: pricing page, cache hits and refreshes over the threshold

-- One row once the user has turned automatic price updates on or off, or checked for one. No row means off.
CREATE TABLE price_updates (
  id             INTEGER PRIMARY KEY CHECK (id = 1), -- derived: always 1, so there is only one setting
  automatic      INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1)), -- source: user entry, `nilometer prices auto on|off`
  last_check_utc TEXT -- derived: ISO-8601 UTC time of the last attempt to download the price table; NULL before the first
) STRICT;

DROP VIEW request_costs;

-- Projected: each deduplicated request at API list price, or NULL cost with the reason it can't be priced. As in 007,
-- plus the over-threshold rates.
CREATE VIEW request_costs AS
WITH matched AS (
  SELECT
    d.*,
    r.service_tier,
    r.inference_geo,
    substr(d.timestamp_utc, 1, 10) AS day_utc,
    d.input_tokens + d.cache_read_tokens + COALESCE(d.cache_write_5m_tokens, 0)
      + COALESCE(d.cache_write_1h_tokens, 0) + COALESCE(d.cache_write_unsplit_tokens, 0) AS total_input_tokens,
    (SELECT p.effective_from FROM prices p
       WHERE p.model_id = d.model AND p.effective_from <= substr(d.timestamp_utc, 1, 10)
       ORDER BY p.effective_from DESC LIMIT 1) AS price_effective_from
  FROM requests_dedup d
  JOIN requests r ON r.raw_line_id = d.raw_line_id
),
rated AS (
  SELECT
    m.*,
    p.verified_on,
    p.standard_rate_max_input_tokens,
    CASE
      WHEN m.timestamp_utc IS NULL THEN 'unparsed_timestamp'
      WHEN p.model_id IS NULL THEN 'no_price_row'
      WHEN m.speed = 'fast' AND p.fast_input_per_mtok IS NULL THEN 'fast_rate_unknown'
      WHEN m.service_tier IS NOT NULL AND m.service_tier <> 'standard' THEN 'service_tier_not_standard'
      WHEN p.standard_rate_max_input_tokens IS NOT NULL
           AND m.total_input_tokens > p.standard_rate_max_input_tokens
           -- Fast mode over the threshold has no published rate either, so it isn't guessed from the two.
           AND (p.long_context_input_per_mtok IS NULL OR m.speed = 'fast') THEN 'long_context_rate_unverified'
      ELSE NULL
    END AS unpriced_reason,
    CASE WHEN m.speed = 'fast' THEN p.fast_input_per_mtok
         WHEN m.total_input_tokens > p.standard_rate_max_input_tokens THEN p.long_context_input_per_mtok
         ELSE p.input_per_mtok END AS rate_input,
    CASE WHEN m.speed = 'fast' THEN p.fast_output_per_mtok
         WHEN m.total_input_tokens > p.standard_rate_max_input_tokens THEN p.long_context_output_per_mtok
         ELSE p.output_per_mtok END AS rate_output,
    CASE WHEN m.speed = 'fast' THEN p.fast_cache_write_5m_per_mtok
         WHEN m.total_input_tokens > p.standard_rate_max_input_tokens THEN p.long_context_cache_write_5m_per_mtok
         ELSE p.cache_write_5m_per_mtok END AS rate_write_5m,
    CASE WHEN m.speed = 'fast' THEN p.fast_cache_write_1h_per_mtok
         WHEN m.total_input_tokens > p.standard_rate_max_input_tokens THEN p.long_context_cache_write_1h_per_mtok
         ELSE p.cache_write_1h_per_mtok END AS rate_write_1h,
    CASE WHEN m.speed = 'fast' THEN p.fast_cache_read_per_mtok
         WHEN m.total_input_tokens > p.standard_rate_max_input_tokens THEN p.long_context_cache_read_per_mtok
         ELSE p.cache_read_per_mtok END AS rate_read,
    CASE WHEN m.inference_geo = 'us' THEN 1.1 ELSE 1.0 END AS geo_multiplier
  FROM matched m
  LEFT JOIN prices p ON p.model_id = m.model AND p.effective_from = m.price_effective_from
)
SELECT
  raw_line_id, dedup_key, model, day_utc, timestamp_utc, speed, service_tier, inference_geo,
  input_tokens, output_tokens, cache_read_tokens,
  cache_write_5m_tokens, cache_write_1h_tokens, cache_write_unsplit_tokens,
  unpriced_reason,
  price_effective_from,
  verified_on,
  -- 1 when unsplit cache writes were priced at the 5-minute rate, so the cost is a lower bound.
  CASE WHEN unpriced_reason IS NULL AND cache_write_unsplit_tokens > 0 THEN 1 ELSE 0 END AS is_lower_bound,
  CASE WHEN unpriced_reason IS NULL THEN input_tokens * rate_input * geo_multiplier / 1e6 END AS input_usd,
  CASE WHEN unpriced_reason IS NULL THEN output_tokens * rate_output * geo_multiplier / 1e6 END AS output_usd,
  CASE WHEN unpriced_reason IS NULL THEN cache_read_tokens * rate_read * geo_multiplier / 1e6 END AS cache_read_usd,
  CASE WHEN unpriced_reason IS NULL
       THEN (COALESCE(cache_write_5m_tokens, 0) + COALESCE(cache_write_unsplit_tokens, 0)) * rate_write_5m * geo_multiplier / 1e6 END AS cache_write_5m_usd,
  CASE WHEN unpriced_reason IS NULL THEN COALESCE(cache_write_1h_tokens, 0) * rate_write_1h * geo_multiplier / 1e6 END AS cache_write_1h_usd,
  CASE WHEN unpriced_reason IS NULL THEN
    (input_tokens * rate_input + output_tokens * rate_output + cache_read_tokens * rate_read
     + (COALESCE(cache_write_5m_tokens, 0) + COALESCE(cache_write_unsplit_tokens, 0)) * rate_write_5m
     + COALESCE(cache_write_1h_tokens, 0) * rate_write_1h) * geo_multiplier / 1e6
  END AS total_usd
FROM rated;
