//! Lightweight local `.vedia.json` crash snapshots. Media files are never copied.
use crate::error::VediaError;
use crate::model::Project;
use crate::project_io::load_project_file;
use crate::timeutil::{new_id, now_iso};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_SNAPSHOTS: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotInfo {
    pub id: String,
    pub path: String,
    pub created_at: String,
    pub project_id: String,
    pub project_name: String,
    pub bytes: u64,
}

pub fn snapshot_dir(root: &Path, project_id: &str) -> PathBuf {
    root.join(sanitize_id(project_id))
}

fn sanitize_id(id: &str) -> String {
    let clean: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "project".into()
    } else {
        clean
    }
}

pub fn write_snapshot(root: &Path, project: &Project) -> Result<SnapshotInfo, VediaError> {
    let dir = snapshot_dir(root, &project.id);
    fs::create_dir_all(&dir).map_err(|e| VediaError::io("创建快照目录", e))?;
    let stamp = now_iso().replace([':', '.'], "-");
    let id = format!("{stamp}-{}", new_id());
    let path = dir.join(format!("{id}.vedia.json"));
    let mut copy = project.clone();
    crate::project_io::save_project_file(&path, &mut copy)?;
    rotate_snapshots(&dir)?;
    snapshot_info(&path, project)
}

pub fn list_snapshots(root: &Path, project_id: &str) -> Result<Vec<SnapshotInfo>, VediaError> {
    let dir = snapshot_dir(root, project_id);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| VediaError::io("读取快照目录", e))? {
        let entry = entry.map_err(|e| VediaError::io("读取快照目录", e))?;
        let path = entry.path();
        if !is_snapshot_file(&path) {
            continue;
        }
        if let Ok(project) = load_project_file(&path) {
            items.push(snapshot_info(&path, &project)?);
        }
    }
    items.sort_by(|a, b| {
        snapshot_mtime(Path::new(&b.path))
            .cmp(&snapshot_mtime(Path::new(&a.path)))
            .then(b.id.cmp(&a.id))
    });
    Ok(items)
}

pub fn restore_snapshot(path: &Path) -> Result<Project, VediaError> {
    if !is_snapshot_file(path) {
        return Err(VediaError::new("invalid_snapshot", "请选择有效的工程快照文件。"));
    }
    load_project_file(path)
}

pub fn clear_snapshots(root: &Path, project_id: &str) -> Result<usize, VediaError> {
    let dir = snapshot_dir(root, project_id);
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut removed = 0;
    for entry in fs::read_dir(&dir).map_err(|e| VediaError::io("读取快照目录", e))? {
        let entry = entry.map_err(|e| VediaError::io("读取快照目录", e))?;
        let path = entry.path();
        if is_snapshot_file(&path) {
            fs::remove_file(&path).map_err(|e| VediaError::io("删除快照", e))?;
            removed += 1;
        }
    }
    let _ = fs::remove_dir(&dir);
    Ok(removed)
}

pub fn rotate_snapshots(dir: &Path) -> Result<(), VediaError> {
    if !dir.is_dir() {
        return Ok(());
    }
    let mut files: Vec<_> = fs::read_dir(dir)
        .map_err(|e| VediaError::io("读取快照目录", e))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| is_snapshot_file(p))
        .collect();
    files.sort_by_key(|p| {
        fs::metadata(p)
            .and_then(|m| m.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
    });
    while files.len() > MAX_SNAPSHOTS {
        let oldest = files.remove(0);
        fs::remove_file(&oldest).map_err(|e| VediaError::io("轮转淘汰旧快照", e))?;
    }
    Ok(())
}

fn is_snapshot_file(path: &Path) -> bool {
    path.is_file()
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(".vedia.json"))
}

fn snapshot_mtime(path: &Path) -> std::time::SystemTime {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
}

fn snapshot_info(path: &Path, project: &Project) -> Result<SnapshotInfo, VediaError> {
    let meta = fs::metadata(path).map_err(|e| VediaError::io("读取快照信息", e))?;
    let created_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| {
            chrono::DateTime::<chrono::Utc>::from_timestamp(d.as_secs() as i64, d.subsec_nanos())
        })
        .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_else(now_iso);
    Ok(SnapshotInfo {
        id: path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("snapshot")
            .trim_end_matches(".vedia")
            .to_string(),
        path: path.to_string_lossy().into_owned(),
        created_at,
        project_id: project.id.clone(),
        project_name: project.name.clone(),
        bytes: meta.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Project;

    #[test]
    fn keeps_only_five_json_snapshots_and_never_copies_media() {
        let root = std::env::temp_dir().join(format!("vedia-snap-{}", new_id()));
        let mut project = Project::new("快照", "9:16", "25/1");
        for i in 0..7 {
            project.name = format!("快照 {i}");
            write_snapshot(&root, &project).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        let listed = list_snapshots(&root, &project.id).unwrap();
        assert_eq!(listed.len(), MAX_SNAPSHOTS);
        assert!(listed.iter().all(|s| s.path.ends_with(".vedia.json")));
        assert!(listed.iter().all(|s| s.bytes < 64_000));
        let restored = restore_snapshot(Path::new(&listed[0].path)).unwrap();
        assert_eq!(restored.schema_version, 2);
        assert_eq!(clear_snapshots(&root, &project.id).unwrap(), MAX_SNAPSHOTS);
        assert!(list_snapshots(&root, &project.id).unwrap().is_empty());
        let _ = fs::remove_dir_all(root);
    }
}
