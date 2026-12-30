//! Walk only the folder selected by the editor. Never construct a path
//! from a project-supplied file name, or infer uniqueness from partial results.
use crate::error::VediaError;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn is_media(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp4"
            | "mov"
            | "mkv"
            | "webm"
            | "m4v"
            | "avi"
            | "jpg"
            | "jpeg"
            | "png"
            | "bmp"
            | "webp"
            | "wav"
            | "flac"
            | "mp3"
            | "aac"
            | "m4a"
            | "ogg"
            | "opus"
    )
}

pub(crate) fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes junctions and other reparse points.
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

pub(crate) fn hidden(path: &Path, meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x02 != 0 {
            return true;
        }
    }
    let _ = meta;
    path.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with('.'))
}

pub(crate) fn media_files(
    root: &Path,
    names: Option<&HashSet<String>>,
) -> Result<Vec<PathBuf>, VediaError> {
    let io = |e| VediaError::io("读取素材目录", e);
    let meta = fs::symlink_metadata(root).map_err(io)?;
    if !root.is_absolute() || !meta.is_dir() || link(&meta) {
        return Err(VediaError::new(
            "invalid_folder",
            "请选择实际的素材目录，不能使用符号链接。",
        ));
    }
    let mut dirs = vec![(root.to_owned(), 0)];
    let mut files = Vec::new();
    let mut visited = 0;
    let limit = || {
        VediaError::new(
            "folder_limit",
            "素材目录过大或层级过深，请缩小选择范围后重新扫描。",
        )
    };
    while let Some((dir, depth)) = dirs.pop() {
        if depth > 16 {
            return Err(limit());
        }
        for entry in fs::read_dir(dir).map_err(io)? {
            visited += 1;
            if visited > 50_000 {
                return Err(limit());
            }
            let path = entry.map_err(io)?.path();
            let meta = fs::symlink_metadata(&path).map_err(io)?;
            if link(&meta) || hidden(&path, &meta) {
                continue;
            }
            if meta.is_dir() {
                dirs.push((path, depth + 1));
            } else if meta.is_file() && is_media(&path) {
                let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(|| {
                    VediaError::new("file_name", "素材文件名无法读取，请使用 UTF-8 文件名。")
                })?;
                if names.is_some_and(|wanted| !wanted.contains(name)) {
                    continue;
                }
                if path.to_str().is_none() {
                    return Err(VediaError::new(
                        "file_name",
                        "素材目录名无法读取，请使用 UTF-8 目录名。",
                    ));
                }
                if files.len() >= 5000 {
                    return Err(limit());
                }
                files.push(path);
            }
        }
    }
    files.sort();
    Ok(files)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn find_relink_files(
    folder: String,
    names: Vec<String>,
) -> Result<Vec<PathBuf>, VediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        let wanted = names.into_iter().collect();
        media_files(Path::new(&folder), Some(&wanted))
    })
    .await
    .map_err(|e| VediaError::new("relink_scan", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_both_collisions_without_following_links_or_hidden_folders() {
        let folder =
            std::env::temp_dir().join(format!("vedia-relink-{}", crate::timeutil::new_id()));
        for dir in ["a", "b", ".hidden"] {
            fs::create_dir_all(folder.join(dir)).unwrap();
            fs::write(folder.join(dir).join("雨.mov"), b"media").unwrap();
        }
        fs::write(folder.join("other.mov"), b"other").unwrap();
        fs::write(folder.join("雨.txt"), b"text").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(folder.join("a"), folder.join("alias")).unwrap();
        let wanted = HashSet::from(["雨.mov".into(), "雨.txt".into(), "../other.mov".into()]);
        let found = media_files(&folder, Some(&wanted)).unwrap();
        fs::remove_dir_all(&folder).unwrap();
        assert_eq!(found, [folder.join("a/雨.mov"), folder.join("b/雨.mov")]);
    }
}
