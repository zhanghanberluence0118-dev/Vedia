use std::fmt;

#[derive(Debug)]
pub struct VediaError {
    pub code: &'static str,
    pub message: String,
    pub details: Option<serde_json::Value>,
}

impl VediaError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn io(action: &str, err: std::io::Error) -> Self {
        if err.kind() == std::io::ErrorKind::NotFound && (action == "ffmpeg" || action == "ffprobe")
        {
            return missing_tool(action);
        }
        Self::new("io", format!("{action}：{err}"))
    }
}

pub fn missing_tool(bin: &str) -> VediaError {
    VediaError::new(
        "ffmpeg_missing",
        format!(
            "找不到可执行文件 {bin}。请安装 FFmpeg，并确保 `{bin}` 在 PATH 中。Vedia 只把 FFmpeg 当作外部程序调用，仓库里没有 FFmpeg 源码，也不使用 ffmpeg.wasm。"
        ),
    )
}

impl fmt::Display for VediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for VediaError {}
