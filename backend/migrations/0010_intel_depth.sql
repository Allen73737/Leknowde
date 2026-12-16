-- 0010: depth features — monorepo path scope and offline advisory imports.
--
-- path_scope lets one repository checkout be indexed as a logical project
-- rooted at a subdirectory. Empty means the repository root, preserving the
-- existing behaviour for every already-connected repository.
--
-- osv_advisories holds operator-imported, dated advisory records. Matching
-- against lockfiles is deterministic; the import is explicit so LeKnowde never
-- implies a live vulnerability feed it does not have.

ALTER TABLE repositories ADD COLUMN path_scope TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS osv_advisories (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  advisory_id TEXT NOT NULL DEFAULT '',
  ecosystem TEXT NOT NULL DEFAULT '',
  package_name TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'medium',
  affected_versions TEXT NOT NULL DEFAULT '',
  fixed_version TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'osv-import',
  imported_by TEXT NOT NULL DEFAULT '',
  imported_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_osv_advisories_org ON osv_advisories (organization_id, package_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_osv_advisories_unique ON osv_advisories (organization_id, advisory_id, ecosystem, package_name);
