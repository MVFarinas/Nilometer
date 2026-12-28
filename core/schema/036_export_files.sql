-- 036_export_files: what this machine last wrote to each of its files in the synced folder (D-110, step M26).
--
-- An export used to rewrite the current month's whole file for any new line: about 10 s late in a busy month. It now
-- adds the new lines to the end, and does so only to a file that is byte for byte the one it last wrote. This table
-- is how it knows. A file with no row, or that differs, is written whole again, as before.
CREATE TABLE export_files (
  name          TEXT PRIMARY KEY,  -- derived: the file's name, e.g. logs-2026-12.jsonl.gz
  file_sha256   TEXT NOT NULL,     -- derived: SHA-256 of the file as this machine last wrote it
  last_line_id  INTEGER NOT NULL,  -- derived: the highest raw_lines.id the file covers; later lines are the ones to add
  parts         INTEGER NOT NULL,  -- derived: compressed pieces in the file; joined into one when there are many
  CHECK (length(file_sha256) = 64),
  CHECK (parts >= 1)
) STRICT;
