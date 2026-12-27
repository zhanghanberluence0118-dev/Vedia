//! A direct subfolder is a shot. Nested generation rounds under that
//! subfolder stay together. Loose files in the parent are reported separately.
use crate::error::VediaError;
use crate::relink::media_files;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct ShotFolders {
    groups: BTreeMap<String, Vec<PathBuf>>,
    loose: usize,
}

pub fn scan(root: &Path) -> Result<ShotFolders, VediaError> {
    let mut groups = BTreeMap::<String, Vec<PathBuf>>::new();
    let mut loose = 0;
    for path in media_files(root, None)? {
        if path.parent() == Some(root) {
            loose += 1;
            continue;
        }
        let name = path
            .strip_prefix(root)
            .ok()
            .and_then(|p| p.iter().next())
            .and_then(|p| p.to_str())
            .ok_or_else(|| VediaError::new("invalid_folder", "无法识别镜头子目录。"))?;
        groups.entry(name.to_owned()).or_default().push(path);
    }
    Ok(ShotFolders { groups, loose })
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn list_shot_folders(folder: String) -> Result<ShotFolders, VediaError> {
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&folder)))
        .await
        .map_err(|e| VediaError::new("folder_scan", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn separate_shots_keep_nested_audio_and_ignore_loose_files() {
        let folder =
            std::env::temp_dir().join(format!("vedia-import-{}", crate::timeutil::new_id()));
        for name in [
            "S1-01/a/v1.mp4",
            "S1-01/voice.flac",
            "S1-02/voice.AAC",
            "loose.mp3",
            "S1-03/notes.md",
        ] {
            let path = folder.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"media").unwrap();
        }
        let result = scan(&folder).unwrap();
        fs::remove_dir_all(&folder).unwrap();
        assert_eq!(result.loose, 1);
        assert_eq!(result.groups.len(), 2);
        assert_eq!(result.groups["S1-01"].len(), 2);
        assert_eq!(result.groups["S1-02"].len(), 1);
    }

    #[test]
    fn reject_deep_or_incomplete_results() {
        let folder =
            std::env::temp_dir().join(format!("vedia-depth-{}", crate::timeutil::new_id()));
        fs::create_dir_all(folder.join("dir/".repeat(17))).unwrap();
        let error = scan(&folder).err().unwrap();
        fs::remove_dir_all(&folder).unwrap();
        assert_eq!(error.code, "folder_limit");
    }
}
