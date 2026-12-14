//! Where a media file came from.
//!
//! Phase 1 ingests local files and, optionally, a mock clip rendered on this
//! machine with FFmpeg's `lavfi` sources. External generation platforms are
//! not called. The nullable fields on [`crate::model::Asset`]
//! (`external_provider`, `external_job_id`, `external_asset_id`) and the
//! [`AssetSource::Generated`] variant are reserved so a future result can be
//! copied into the project and attached as a new slot version.

use crate::error::VediaError;
use crate::model::Asset;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetSource {
    LocalImport,
    Mock,
    /// Reserved. No phase-1 path constructs this value.
    Generated,
}

/// A future generation request. Phase 1 does not fill this in from the UI
/// and does not send it anywhere.
#[derive(Debug, Clone)]
pub struct GenerationTaskRequest {
    pub shot_id: String,
    pub slot: String,
    pub prompt: String,
    pub provider: Option<String>,
    pub external_job_id: Option<String>,
}

/// Extension point. Implementors must land a file inside the project before
/// it can become an asset version. Phase 1 only ships the local and mock ids.
pub trait MediaSource {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
}

pub struct LocalFileSource;

impl MediaSource for LocalFileSource {
    fn id(&self) -> &'static str {
        "local_import"
    }
    fn label(&self) -> &'static str {
        "本地文件"
    }
}

pub struct MockLavfiSource;

impl MediaSource for MockLavfiSource {
    fn id(&self) -> &'static str {
        "mock"
    }
    fn label(&self) -> &'static str {
        "本机测试素材"
    }
}

pub fn phase1_source_ids() -> Vec<&'static str> {
    vec![LocalFileSource.id(), MockLavfiSource.id()]
}

/// Always fails. Kept so a later phase can replace this function without
/// changing the asset / version path. It does not open a network connection
/// and does not read or store credentials.
pub fn submit_generation_task(_request: GenerationTaskRequest) -> Result<Asset, VediaError> {
    Err(VediaError::new(
        "generation_not_connected",
        "外部生成平台还没有连接。第一阶段不发起生成请求，也不保存平台密钥。以后的生成结果应先落成项目内的文件，再作为镜头槽位的新版本，不覆盖旧版本。",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserved_source_round_trips_but_is_not_submitted() {
        let parsed: AssetSource = serde_json::from_str("\"generated\"").unwrap();
        assert_eq!(parsed, AssetSource::Generated);
        let err = submit_generation_task(GenerationTaskRequest {
            shot_id: "shot".into(),
            slot: "picture".into(),
            prompt: "a street at night".into(),
            provider: Some("unconnected".into()),
            external_job_id: None,
        })
        .unwrap_err();
        assert_eq!(err.code, "generation_not_connected");
        assert_eq!(phase1_source_ids(), vec!["local_import", "mock"]);
    }
}
