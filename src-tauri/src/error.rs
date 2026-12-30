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
        use std::io::ErrorKind::*;
        let next = match err.kind() {
            NotFound => "找不到文件或目录。请确认所在磁盘已连接，文件仍在原处。",
            PermissionDenied | ReadOnlyFilesystem => "请检查访问权限，或选择有读写权限的位置。",
            AlreadyExists => "已有同名文件或目录，请换一个名称。",
            InvalidFilename => "请缩短文件路径或修改文件名。",
            IsADirectory | NotADirectory => "所选位置的类型不符，请重新选择文件或文件夹。",
            StorageFull | QuotaExceeded | FileTooLarge => {
                "空间不足或文件超出存储限制，请腾出空间或换一个磁盘。"
            }
            UnexpectedEof | InvalidData => "文件可能不完整，请检查原件后重试。",
            TimedOut => "操作超时，请稍后重试。",
            Interrupted | WouldBlock => "操作中断，请重试。",
            BrokenPipe => "媒体工具已停止，请检查原片和磁盘可用空间后重试。",
            _ => "请检查文件位置、访问权限和可用空间后重试。",
        };
        Self::new("io_error", format!("无法{action}。{next}"))
    }
}

impl fmt::Display for VediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for VediaError {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Error, ErrorKind};

    #[test]
    fn local_file_errors_keep_the_operation_and_give_a_recovery_step() {
        for (kind, hint) in [
            (ErrorKind::NotFound, "原处"),
            (ErrorKind::PermissionDenied, "权限"),
            (ErrorKind::InvalidFilename, "路径"),
            (ErrorKind::AlreadyExists, "同名"),
            (ErrorKind::StorageFull, "腾出空间"),
            (ErrorKind::UnexpectedEof, "检查原件"),
            (ErrorKind::BrokenPipe, "媒体工具"),
            (ErrorKind::Other, "重试"),
        ] {
            let error = VediaError::io("保存便携工程", Error::new(kind, "OS detail"));
            assert_eq!(error.code, "io_error");
            assert!(error.message.starts_with("无法保存便携工程。"));
            assert!(error.message.contains(hint), "{error}");
            assert!(!error.message.contains("OS detail"));
        }
    }
}
