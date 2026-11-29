CREATE TABLE IF NOT EXISTS cb_legacy_commands (owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner,kind,id));
CREATE TABLE IF NOT EXISTS cb_migrations (owner TEXT PRIMARY KEY, snapshot_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('copying','verified','failed')));
