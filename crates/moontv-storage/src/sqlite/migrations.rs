#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SqliteMigration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

const MIGRATIONS: &[SqliteMigration] = &[
    SqliteMigration {
        version: 1,
        name: "init_desktop_foundation",
        sql: include_str!("migrations/0001_init.sql"),
    },
    SqliteMigration {
        version: 2,
        name: "profile_sync_local_ops",
        sql: include_str!("migrations/0002_profile_sync_local_ops.sql"),
    },
    SqliteMigration {
        version: 3,
        name: "profile_sync_worker_state",
        sql: include_str!("migrations/0003_profile_sync_worker_state.sql"),
    },
    SqliteMigration {
        version: 4,
        name: "download_pack_entries",
        sql: include_str!("migrations/0004_download_pack_entries.sql"),
    },
];

pub fn all() -> &'static [SqliteMigration] {
    MIGRATIONS
}

pub fn latest_version() -> i64 {
    MIGRATIONS
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}
