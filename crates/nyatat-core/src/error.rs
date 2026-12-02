use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use thiserror::Error;

/// Unified application error returned across `nyatat-core` and Tauri IPC.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum AppError {
    #[error("{0}")]
    WorkspaceNotOpen(String),

    #[error("{0}")]
    InvalidPath(String),

    #[error("{0}")]
    SymlinkEscape(String),

    #[error("{0}")]
    IgnoredPath(String),

    #[error("{message}")]
    FileTooLarge { message: String, max_bytes: usize },

    #[error("{0}")]
    NotFound(String),

    #[error("{message}")]
    ConflictDetected {
        message: String,
        disk_hash: String,
        disk_content: String,
    },

    #[error("{0}")]
    InvalidLineTask(String),

    #[error("{0}")]
    IoError(String),

    #[error("{0}")]
    DbError(String),

    #[error("{0}")]
    ParseError(String),

    #[error("{0}")]
    AiError(String),

    #[error("{0}")]
    NetworkBlocked(String),
}

fn serialize_simple<S>(serializer: S, code: &str, message: &str) -> Result<S::Ok, S::Error>
where
    S: Serializer,
{
    let mut map = serializer.serialize_map(Some(2))?;
    map.serialize_entry("code", code)?;
    map.serialize_entry("message", message)?;
    map.end()
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        match self {
            Self::WorkspaceNotOpen(msg) => serialize_simple(serializer, "WORKSPACE_NOT_OPEN", msg),
            Self::InvalidPath(msg) => serialize_simple(serializer, "INVALID_PATH", msg),
            Self::SymlinkEscape(msg) => serialize_simple(serializer, "SYMLINK_ESCAPE", msg),
            Self::IgnoredPath(msg) => serialize_simple(serializer, "IGNORED_PATH", msg),
            Self::FileTooLarge { message, max_bytes } => {
                let mut map = serializer.serialize_map(Some(3))?;
                map.serialize_entry("code", "FILE_TOO_LARGE")?;
                map.serialize_entry("message", message)?;
                map.serialize_entry("maxBytes", max_bytes)?;
                map.end()
            }
            Self::NotFound(msg) => serialize_simple(serializer, "NOT_FOUND", msg),
            Self::ConflictDetected {
                message,
                disk_hash,
                disk_content,
            } => {
                let mut map = serializer.serialize_map(Some(4))?;
                map.serialize_entry("code", "CONFLICT_DETECTED")?;
                map.serialize_entry("message", message)?;
                map.serialize_entry("diskHash", disk_hash)?;
                map.serialize_entry("diskContent", disk_content)?;
                map.end()
            }
            Self::InvalidLineTask(msg) => serialize_simple(serializer, "INVALID_LINE_TASK", msg),
            Self::IoError(msg) => serialize_simple(serializer, "IO_ERROR", msg),
            Self::DbError(msg) => serialize_simple(serializer, "DB_ERROR", msg),
            Self::ParseError(msg) => serialize_simple(serializer, "PARSE_ERROR", msg),
            Self::AiError(msg) => serialize_simple(serializer, "AI_ERROR", msg),
            Self::NetworkBlocked(msg) => serialize_simple(serializer, "NETWORK_BLOCKED", msg),
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::IoError(err.to_string())
    }
}
