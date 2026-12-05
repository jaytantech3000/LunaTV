CREATE TABLE IF NOT EXISTS download_pack_entries (
    url_hash TEXT PRIMARY KEY NOT NULL,
    url TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    offset_bytes INTEGER NOT NULL,
    length_bytes INTEGER NOT NULL,
    status INTEGER NOT NULL,
    content_type TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_download_pack_entries_pack_id
    ON download_pack_entries (pack_id);
