-- 0009: local source archives.
--
-- A self-hosted instance should be able to index source without a Git host,
-- a personal access token or outbound network access. An uploaded snapshot is
-- stored as plain text rows (no binary blobs), and the pipeline reads it
-- through the same Provider contract the Git hosts implement.
--
-- source_archives keeps one row per repository: the newest upload replaces the
-- previous snapshot. source_archive_files holds the extracted text files that
-- the index pipeline reads. Both tables are deleted when the repository is
-- deleted.

CREATE TABLE IF NOT EXISTS source_archives (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_source_archives_repo ON source_archives (repository_id, created_at);

CREATE TABLE IF NOT EXISTS source_archive_files (
  archive_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  sha TEXT NOT NULL,
  size INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (archive_id, path)
);
CREATE INDEX IF NOT EXISTS idx_source_archive_files_repo ON source_archive_files (repository_id, path);
