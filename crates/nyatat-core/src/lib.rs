//! Core vault, indexing, and markdown domain logic for Nyatat.

pub mod db;
pub mod error;
pub mod fs_ops;
pub mod importer;
pub mod integrations;
pub mod models;
pub mod parser;
pub mod smart_input;
pub mod snapshots;

/// Returns the crate version string.
pub fn core_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
