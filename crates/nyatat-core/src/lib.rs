//! Core vault, indexing, and markdown domain logic for Nyatat.

/// Returns the crate version string.
pub fn core_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
