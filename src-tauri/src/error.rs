use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Serialize)]
pub struct VediaError {
    pub code: String,
    pub message: String,
}

impl VediaError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn io(action: &str, err: std::io::Error) -> Self {
        Self::new("io_error", format!("{action} 失败：{err}"))
    }
}

impl fmt::Display for VediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for VediaError {}
