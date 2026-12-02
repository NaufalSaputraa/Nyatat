//! Core vault, indexing, and markdown domain logic for Nyatat.

pub mod error;
pub mod fs_ops;
pub mod models;

/// Returns the crate version string.
pub fn core_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
