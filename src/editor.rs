use crate::derive;
use crate::error::VediaError;
use crate::follow::{self, TimelinePolicy};
use crate::export::{self, ExportReport, ExportRuntime};
use crate::ingest::{self, PreparedImport};
use crate::model::{
    apply_aspect, apply_fps, new_episode, new_scene, new_shot, parse_project_json,
    validate_project, AssetKind, AudioMode, Clip, Project, Shot, SlotName, SubtitleCue, TrackKind,
    SCHEMA_VERSION,
};
use crate::source::AssetSource;
use crate::subtitles::to_srt;
use crate::timeline::{self, PlaceRequest};
use crate::timeutil::{self, now_iso, TIMEBASE};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const UNDO_LIMIT: usize = 50;
const HISTORY_KEEP: usize = 8;
const HISTORY_GAP_SECS: u64 = 20;

pub struct Editor {
    pub project: Project,
    pub dir: PathBuf,
    undo: Vec<String>,
    redo: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Checkpoint {
    pub name: String,
    pub saved_at: String,
}

#[derive(Debug, Clone)]
pub struct ImportReport {
    pub asset_id: String,
    pub reused: bool,
    pub cues_added: usize,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShotPatch {
    pub title: Option<String>,
    pub picture_description: Option<String>,
    pub dialogue_text: Option<String>,
    pub audio_mode: Option<AudioMode>,
    pub duration_locked: Option<bool>,
    pub manual_duration_us: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MockRequest {
    pub kind: AssetKind,
    pub color: String,
    pub duration_us: i64,
    pub with_audio: bool,
    pub label: String,
}

impl Editor {
    pub fn create(parent: &Path, name: &str, aspect: &str, fps: &str) -> Result<Self, VediaError> {
        let name = name.trim();
        if name.is_empty() || name.len() > 80 {
            return Err(VediaError::new(
                "invalid_name",
                "项目名称不能为空，且不超过 80 个字符",
            ));
        }
        fs::create_dir_all(parent).map_err(|err| VediaError::io("创建项目目录", err))?;
        let id = timeutil::new_id();
        let mut folder = sanitize_folder(name);
        let mut dest = parent.join(&folder);
        if dest.exists() {
            folder = format!("{folder}-{}", &id[..8]);
            dest = parent.join(folder);
        }
        fs::create_dir_all(&dest).map_err(|err| VediaError::io("创建项目目录", err))?;
        for sub in [
            "media",
            "cache/thumbs",
            "cache/waves",
            "cache/proxies",
            "cache/frames",
            "cache/strips",
            "export",
        ] {
            fs::create_dir_all(dest.join(sub))
                .map_err(|err| VediaError::io("创建项目目录", err))?;
        }
        let mut settings = crate::model::ProjectSettings {
            width: 1080,
            height: 1920,
            aspect: "9:16".into(),
            fps: "25/1".into(),
            audio_sample_rate: 48000,
            audio_channels: 2,
        };
        apply_aspect(&mut settings, aspect)?;
        apply_fps(&mut settings, fps)?;
        let episode = new_episode(1, "第 1 集");
        let active = episode.id.clone();
        let now = now_iso();
        let project = Project {
            schema_version: SCHEMA_VERSION,
            id,
            name: name.to_string(),
            created_at: now.clone(),
            updated_at: now,
            timebase: TIMEBASE.to_string(),
            settings,
            assets: Vec::new(),
            episodes: vec![episode],
            active_episode_id: Some(active),
        };
        validate_project(&project)?;
        let editor = Editor {
            project,
            dir: dest,
            undo: Vec::new(),
            redo: Vec::new(),
        };
        editor.save_file()?;
        Ok(editor)
    }

    pub fn open(path: &Path) -> Result<Self, VediaError> {
        let (dir, file) = if path.file_name().and_then(|name| name.to_str()) == Some("project.json")
        {
            let dir = path
                .parent()
                .ok_or_else(|| VediaError::new("not_found", "项目路径无效"))?
                .to_path_buf();
            (dir, path.to_path_buf())
        } else {
            (path.to_path_buf(), path.join("project.json"))
        };
        let text = fs::read_to_string(&file).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                VediaError::new("not_found", format!("找不到项目文件 {}", file.display()))
            } else {
                VediaError::io("读取项目", err)
            }
        })?;
        let project = parse_project_json(&text)?;
        Ok(Editor {
            project,
            dir,
            undo: Vec::new(),
            redo: Vec::new(),
        })
    }

    pub fn save_file(&self) -> Result<(), VediaError> {
        self.record_history(false)?;
        self.write_project()
    }

    /// The save button. Keeps a checkpoint even inside the automatic gap,
    /// unless this file is already the newest checkpoint.
    pub fn save_file_marked(&self) -> Result<bool, VediaError> {
        let before = self.checkpoint_files().len();
        self.record_history(true)?;
        let wrote = self.checkpoint_files().len() > before;
        self.write_project()?;
        Ok(wrote)
    }

    pub fn checkpoints(&self) -> Vec<Checkpoint> {
        self.checkpoint_files()
            .into_iter()
            .map(|name| Checkpoint {
                saved_at: saved_at_from_name(&name),
                name,
            })
            .collect()
    }

    pub fn restore_checkpoint(&mut self, name: &str) -> Result<(), VediaError> {
        let path = self.checkpoint_path(name)?;
        if !path.is_file() {
            return Err(VediaError::new("not_found", "找不到这个保存点"));
        }
        let text = fs::read_to_string(&path).map_err(|err| VediaError::io("读取保存点", err))?;
        let project = parse_project_json(&text)?;
        validate_project(&project)?;
        if project.id != self.project.id {
            return Err(VediaError::new("invalid_project", "这份保存点不是当前项目"));
        }
        self.record_history(true)?;
        self.project = project;
        self.undo.clear();
        self.redo.clear();
        self.write_project()
    }

    fn write_project(&self) -> Result<(), VediaError> {
        let text = serde_json::to_string_pretty(&self.project)
            .map_err(|err| VediaError::new("invalid_project", format!("无法序列化项目：{err}")))?;
        let path = self.dir.join("project.json");
        fs::write(&path, text + "\n").map_err(|err| VediaError::io("保存项目", err))?;
        Ok(())
    }

    fn history_dir(&self) -> PathBuf {
        self.dir.join("history")
    }

    fn checkpoint_files(&self) -> Vec<String> {
        let mut names = Vec::new();
        let Ok(entries) = fs::read_dir(self.history_dir()) else {
            return names;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if checkpoint_name_ok(&name) && entry.path().is_file() {
                names.push(name);
            }
        }
        names.sort();
        names
    }

    fn checkpoint_path(&self, name: &str) -> Result<PathBuf, VediaError> {
        if !checkpoint_name_ok(name) {
            return Err(VediaError::new("invalid_name", "保存点无效"));
        }
        Ok(self.history_dir().join(name))
    }

    fn record_history(&self, force: bool) -> Result<(), VediaError> {
        let current = self.dir.join("project.json");
        if !current.is_file() {
            return Ok(());
        }
        let dir = self.history_dir();
        fs::create_dir_all(&dir).map_err(|err| VediaError::io("创建保存点目录", err))?;
        let existing = self.checkpoint_files();
        if let Some(latest) = existing.last() {
            let latest_path = dir.join(latest);
            let same = fs::read(&current).ok() == fs::read(&latest_path).ok();
            if same {
                return Ok(());
            }
            if !force {
                if let Ok(modified) = latest_path.metadata().and_then(|meta| meta.modified()) {
                    if let Ok(age) = SystemTime::now().duration_since(modified) {
                        if age.as_secs() < HISTORY_GAP_SECS {
                            return Ok(());
                        }
                    }
                }
            }
        }
        let mut millis = Utc::now().timestamp_millis();
        let mut name = format!("project-{millis}.json");
        while dir.join(&name).exists() {
            millis += 1;
            name = format!("project-{millis}.json");
        }
        fs::copy(&current, dir.join(&name)).map_err(|err| VediaError::io("留下保存点", err))?;
        let mut names = self.checkpoint_files();
        while names.len() > HISTORY_KEEP {
            let old = names.remove(0);
            let _ = fs::remove_file(dir.join(old));
        }
        Ok(())
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn undo(&mut self) -> Result<(), VediaError> {
        let snap = self
            .undo
            .pop()
            .ok_or_else(|| VediaError::new("no_undo", "没有可撤销的操作"))?;
        let current = serde_json::to_string(&self.project)
            .map_err(|err| VediaError::new("invalid_project", err.to_string()))?;
        self.project = parse_project_json(&snap)?;
        self.redo.push(current);
        self.save_file()?;
        Ok(())
    }

    pub fn redo(&mut self) -> Result<(), VediaError> {
        let snap = self
            .redo
            .pop()
            .ok_or_else(|| VediaError::new("no_redo", "没有可重做的操作"))?;
        let current = serde_json::to_string(&self.project)
            .map_err(|err| VediaError::new("invalid_project", err.to_string()))?;
        self.project = parse_project_json(&snap)?;
        self.undo.push(current);
        if self.undo.len() > UNDO_LIMIT {
            self.undo.remove(0);
        }
        self.save_file()?;
        Ok(())
    }

    fn mutate<T>(
        &mut self,
        f: impl FnOnce(&mut Project) -> Result<T, VediaError>,
    ) -> Result<T, VediaError> {
        let backup = self.project.clone();
        let snap = serde_json::to_string(&backup)
            .map_err(|err| VediaError::new("invalid_project", err.to_string()))?;
        match f(&mut self.project) {
            Ok(value) => {
                if let Err(err) = validate_project(&self.project) {
                    self.project = backup;
                    return Err(err);
                }
                timeline::sync_following_cues(&backup, &mut self.project);
                self.project.updated_at = now_iso();
                self.undo.push(snap);
                if self.undo.len() > UNDO_LIMIT {
                    self.undo.remove(0);
                }
                self.redo.clear();
                if let Err(err) = self.save_file() {
                    self.project = backup;
                    self.undo.pop();
                    return Err(err);
                }
                Ok(value)
            }
            Err(err) => {
                self.project = backup;
                Err(err)
            }
        }
    }

    pub fn import_path(
        &mut self,
        path: &Path,
        source: AssetSource,
    ) -> Result<ImportReport, VediaError> {
        let fps = self.project.settings.fps.clone();
        let prepared = ingest::prepare(&self.dir, &self.project, path, source, &fps)?;
        self.commit_import(prepared)
    }

    pub(crate) fn commit_import(&mut self, prepared: PreparedImport) -> Result<ImportReport, VediaError> {
        if prepared.reused && prepared.cues.is_empty() {
            return Ok(ImportReport {
                asset_id: prepared.asset.id,
                reused: true,
                cues_added: 0,
                message: "已有相同内容，复用项目内副本。没有重复复制文件。".into(),
            });
        }
        let cues_added = prepared.cues.len();
        let asset_id = prepared.asset.id.clone();
        let reused = prepared.reused;
        let cues = prepared.cues.clone();
        let asset = prepared.asset.clone();
        self.mutate(|project| {
            if !reused {
                project.assets.push(asset.clone());
            }
            if !cues.is_empty() {
                let index = project.active_index()?;
                project.episodes[index].subtitles.extend(cues.clone());
            }
            Ok(())
        })?;
        let mut message = if reused {
            format!("已复用项目内副本，并向当前集字幕轨写入 {cues_added} 条。")
        } else if cues_added > 0 {
            format!("字幕已复制进项目，并写入当前集字幕轨 {cues_added} 条。字幕不进入镜头槽位。")
        } else {
            "已复制进项目素材库。导入和放到时间线是分开的两步。".to_string()
        };
        if !reused && derive::asset_needs_derived(&asset) {
            message.push_str(" 缩略图、波形和预览代理在后台生成，导入不会等它们做完。");
        }
        Ok(ImportReport {
            asset_id,
            reused,
            cues_added,
            message,
        })
    }

    pub fn import_mock(&mut self, request: MockRequest) -> Result<ImportReport, VediaError> {
        let ext = ingest::mock_extension(request.kind);
        let label = if request.label.trim().is_empty() {
            "mock".to_string()
        } else {
            request.label.trim().to_string()
        };
        let tmp = std::env::temp_dir().join(format!("vedia-mock-{}.{}", timeutil::new_id(), ext));
        let width = self.project.settings.width;
        let height = self.project.settings.height;
        let fps = self.project.settings.fps.clone();
        ingest::render_mock_file(
            &tmp,
            request.kind,
            &request.color,
            request.duration_us,
            request.with_audio,
            width,
            height,
            &fps,
        )?;
        let renamed = tmp.with_file_name(format!("{}-{label}.{ext}", timeutil::new_id()));
        fs::rename(&tmp, &renamed).map_err(|err| VediaError::io("准备测试素材", err))?;
        let result = self.import_path(&renamed, AssetSource::Mock);
        let _ = fs::remove_file(&renamed);
        let mut report = result?;
        if !report.reused {
            report.message = format!(
                "已用本机 FFmpeg 生成测试素材并复制进项目。这不是外部生成平台。{}",
                report.message
            );
        }
        Ok(report)
    }

    pub fn set_active_episode(&mut self, episode_id: &str) -> Result<(), VediaError> {
        self.mutate(|project| {
            if !project
                .episodes
                .iter()
                .any(|episode| episode.id == episode_id)
            {
                return Err(VediaError::new("not_found", "集不存在"));
            }
            project.active_episode_id = Some(episode_id.to_string());
            Ok(())
        })
    }

    pub fn add_episode(&mut self, title: &str) -> Result<String, VediaError> {
        self.mutate(|project| {
            let number = project.episodes.len() as u32 + 1;
            let title = if title.trim().is_empty() {
                format!("第 {number} 集")
            } else {
                title.trim().to_string()
            };
            let episode = new_episode(number, &title);
            let id = episode.id.clone();
            project.episodes.push(episode);
            project.active_episode_id = Some(id.clone());
            Ok(id)
        })
    }

    pub fn rename_episode(&mut self, episode_id: &str, title: &str) -> Result<(), VediaError> {
        self.mutate(|project| {
            let episode = project
                .episodes
                .iter_mut()
                .find(|episode| episode.id == episode_id)
                .ok_or_else(|| VediaError::new("not_found", "集不存在"))?;
            episode.title = title.trim().to_string();
            Ok(())
        })
    }

    pub fn add_scene(&mut self, episode_id: &str, description: &str) -> Result<String, VediaError> {
        self.mutate(|project| {
            let episode = project
                .episodes
                .iter_mut()
                .find(|episode| episode.id == episode_id)
                .ok_or_else(|| VediaError::new("not_found", "集不存在"))?;
            let number = episode.scenes.len() as u32 + 1;
            let description = if description.trim().is_empty() {
                format!("第 {number} 场")
            } else {
                description.trim().to_string()
            };
            let scene = new_scene(number, &description);
            let id = scene.id.clone();
            episode.scenes.push(scene);
            Ok(id)
        })
    }

    pub fn rename_scene(&mut self, scene_id: &str, description: &str) -> Result<(), VediaError> {
        self.mutate(|project| {
            let (e, s) = project.scene_location(scene_id)?;
            project.episodes[e].scenes[s].description = description.trim().to_string();
            Ok(())
        })
    }

    pub fn add_shot(&mut self, scene_id: &str, title: &str) -> Result<String, VediaError> {
        self.mutate(|project| {
            let (e, s) = project.scene_location(scene_id)?;
            let number = project.episodes[e].scenes[s].shots.len() as u32 + 1;
            let title = if title.trim().is_empty() {
                format!("镜头 {number}")
            } else {
                title.trim().to_string()
            };
            let shot = new_shot(number, &title);
            let id = shot.id.clone();
            project.episodes[e].scenes[s].shots.push(shot);
            Ok(id)
        })
    }

    pub fn update_shot(&mut self, shot_id: &str, patch: ShotPatch) -> Result<(), VediaError> {
        self.mutate(|project| {
            if let Some(us) = patch.manual_duration_us {
                if us <= 0 {
                    return Err(VediaError::new("invalid_trim", "手动时长必须大于 0"));
                }
            }
            let mut preset_manual = None;
            if patch.duration_locked == Some(true) && patch.manual_duration_us.is_none() {
                let shot = project.shot(shot_id)?.clone();
                if shot.manual_duration_us.is_none() {
                    let mut unlocked = shot;
                    unlocked.duration_locked = false;
                    preset_manual = Some(timeline::shot_timing(project, &unlocked).duration_us);
                }
            }
            {
                let shot = project.shot_mut(shot_id)?;
                if let Some(title) = patch.title.clone() {
                    shot.title = title.trim().to_string();
                }
                if let Some(text) = patch.picture_description.clone() {
                    shot.picture_description = text;
                }
                if let Some(text) = patch.dialogue_text.clone() {
                    shot.dialogue_text = text;
                }
                if let Some(mode) = patch.audio_mode {
                    shot.audio_mode = mode;
                }
                if let Some(us) = patch.manual_duration_us {
                    shot.manual_duration_us = Some(us);
                    shot.duration_locked = true;
                }
                if let Some(locked) = patch.duration_locked {
                    if locked {
                        if let Some(us) = preset_manual {
                            shot.manual_duration_us = Some(us);
                        }
                    }
                    shot.duration_locked = locked;
                }
            }
            timeline::sync_shot_flags(project, shot_id)?;
            Ok(())
        })
    }

    pub fn move_shot(&mut self, shot_id: &str, direction: i32) -> Result<bool, VediaError> {
        let (e, s, h) = self.project.shot_location(shot_id)?;
        let len = self.project.episodes[e].scenes[s].shots.len();
        let next = h as i32 + direction;
        if next < 0 || next >= len as i32 || direction == 0 {
            return Ok(false);
        }
        self.mutate(|project| {
            let shots = &mut project.episodes[e].scenes[s].shots;
            shots.swap(h, next as usize);
            for (index, shot) in shots.iter_mut().enumerate() {
                shot.number = index as u32 + 1;
            }
            Ok(true)
        })
    }

    pub fn delete_shot(&mut self, shot_id: &str) -> Result<(), VediaError> {
        self.mutate(|project| {
            let (e, s, h) = project.shot_location(shot_id)?;
            for track in &mut project.episodes[e].tracks {
                track
                    .clips
                    .retain(|clip| clip.shot_id.as_deref() != Some(shot_id));
            }
            timeline::ripple_picture(&mut project.episodes[e]);
            timeline::resync_linked(&mut project.episodes[e])?;
            project.episodes[e].scenes[s].shots.remove(h);
            for (index, shot) in project.episodes[e].scenes[s].shots.iter_mut().enumerate() {
                shot.number = index as u32 + 1;
            }
            Ok(())
        })
    }

    pub fn add_version(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        asset_id: &str,
        source_in_us: Option<i64>,
        source_out_us: Option<i64>,
    ) -> Result<String, VediaError> {
        self.add_version_followed(
            shot_id,
            slot,
            asset_id,
            source_in_us,
            source_out_us,
            TimelinePolicy::Auto,
        )
        .map(|(id, _notice)| id)
    }

    pub fn add_version_followed(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        asset_id: &str,
        source_in_us: Option<i64>,
        source_out_us: Option<i64>,
        policy: TimelinePolicy,
    ) -> Result<(String, String), VediaError> {
        self.commit_followed(
            shot_id,
            policy,
            "已加入新版本，并设为当前。",
            "按新版本更新这一镜",
            |project| add_version_to(project, shot_id, slot, asset_id, source_in_us, source_out_us),
        )
    }

    pub fn set_current_version(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        version_id: &str,
    ) -> Result<(), VediaError> {
        self.set_current_version_followed(shot_id, slot, version_id, TimelinePolicy::Auto)
            .map(|_| ())
    }

    pub fn set_current_version_followed(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        version_id: &str,
        policy: TimelinePolicy,
    ) -> Result<String, VediaError> {
        if self
            .project
            .shot(shot_id)?
            .slot(slot)
            .current_version_id
            .as_deref()
            == Some(version_id)
        {
            return Ok("本来就是当前版本。".into());
        }
        let (_unit, notice) = self.commit_followed(shot_id, policy, "已切换当前版本。", "按新版本更新这一镜", |project| {
            {
                let shot = project.shot_mut(shot_id)?;
                {
                    let slot = shot.slot_mut(slot);
                    if !slot.versions.iter().any(|version| version.id == version_id) {
                        return Err(VediaError::new("not_found", "这个版本不在该槽位里"));
                    }
                    slot.current_version_id = Some(version_id.to_string());
                }
                shot.duration_acknowledged = false;
            }
            timeline::sync_shot_flags(project, shot_id)?;
            Ok(())
        })?;
        Ok(notice)
    }

    pub fn delete_version(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        version_id: &str,
    ) -> Result<(), VediaError> {
        self.delete_version_followed(shot_id, slot, version_id, TimelinePolicy::Auto)
            .map(|_| ())
    }

    pub fn delete_version_followed(
        &mut self,
        shot_id: &str,
        slot: SlotName,
        version_id: &str,
        policy: TimelinePolicy,
    ) -> Result<String, VediaError> {
        let (_unit, notice) = self.commit_followed(shot_id, policy, "已删除这个版本。", "按剩下的版本更新这一镜", |project| {
            {
                let shot = project.shot_mut(shot_id)?;
                {
                    let slot = shot.slot_mut(slot);
                    let before = slot.versions.len();
                    slot.versions.retain(|version| version.id != version_id);
                    if slot.versions.len() == before {
                        return Err(VediaError::new("not_found", "版本不存在"));
                    }
                    if slot.current_version_id.as_deref() == Some(version_id) {
                        slot.current_version_id =
                            slot.versions.last().map(|version| version.id.clone());
                    }
                }
                shot.duration_acknowledged = false;
            }
            timeline::sync_shot_flags(project, shot_id)?;
            Ok(())
        })?;
        Ok(notice)
    }

    pub fn place(&mut self, request: PlaceRequest) -> Result<String, VediaError> {
        self.mutate(|project| timeline::place_clip(project, request))
    }

    pub fn update_clip(
        &mut self,
        clip_id: &str,
        source_in_us: Option<i64>,
        source_out_us: Option<i64>,
        timeline_start_us: Option<i64>,
        timeline_duration_us: Option<i64>,
    ) -> Result<(), VediaError> {
        self.update_clip_followed(
            clip_id,
            source_in_us,
            source_out_us,
            timeline_start_us,
            timeline_duration_us,
            TimelinePolicy::Auto,
        )
        .map(|_| ())
    }

    pub fn update_clip_followed(
        &mut self,
        clip_id: &str,
        source_in_us: Option<i64>,
        source_out_us: Option<i64>,
        timeline_start_us: Option<i64>,
        timeline_duration_us: Option<i64>,
        policy: TimelinePolicy,
    ) -> Result<String, VediaError> {
        let (kind, clip) = find_active_clip(&self.project, clip_id)?;
        let linked = clip.sync_picture_clip_id.is_some();
        let changed = clip_fields_differ(
            &clip,
            source_in_us,
            source_out_us,
            timeline_start_us,
            timeline_duration_us,
        );
        if linked && changed {
            match policy {
                TimelinePolicy::Auto => return Err(unlink_choice()),
                TimelinePolicy::Keep => {
                    return Ok("这段声音仍跟着画面，没有改。".into());
                }
                TimelinePolicy::Apply => {
                    self.mutate(|project| {
                        timeline::patch_clip(
                            project,
                            clip_id,
                            source_in_us,
                            source_out_us,
                            timeline_start_us,
                            timeline_duration_us,
                            true,
                        )
                    })?;
                    return Ok("已解开跟随，并改了这段声音。之后它不再跟着画面移动或修剪。".into());
                }
            }
        }
        self.mutate(|project| {
            timeline::patch_clip(
                project,
                clip_id,
                source_in_us,
                source_out_us,
                timeline_start_us,
                timeline_duration_us,
                false,
            )
        })?;
        let only_start = timeline_start_us.is_some()
            && source_in_us.is_none()
            && source_out_us.is_none()
            && timeline_duration_us.is_none();
        let notice = if kind == TrackKind::Picture {
            "已修剪画面。跟着它的原声会一起改。"
        } else if only_start {
            "已移动这段。"
        } else {
            "已修剪。"
        };
        Ok(notice.into())
    }

    pub fn split_clip(&mut self, clip_id: &str, at_us: i64) -> Result<String, VediaError> {
        match self.split_clip_followed(clip_id, at_us, TimelinePolicy::Auto)? {
            Some(id) => Ok(id),
            None => Err(VediaError::new("kept", "没有分割")),
        }
    }

    pub fn split_clip_followed(
        &mut self,
        clip_id: &str,
        at_us: i64,
        policy: TimelinePolicy,
    ) -> Result<Option<String>, VediaError> {
        let (kind, clip) = find_active_clip(&self.project, clip_id)?;
        if kind != TrackKind::Picture && clip.sync_picture_clip_id.is_some() {
            match policy {
                TimelinePolicy::Auto => return Err(unlink_choice()),
                TimelinePolicy::Keep => return Ok(None),
                TimelinePolicy::Apply => {}
            }
        }
        let id = self.mutate(|project| timeline::split_clip(project, clip_id, at_us))?;
        Ok(Some(id))
    }

    pub fn move_clip(&mut self, clip_id: &str, direction: i32) -> Result<bool, VediaError> {
        Ok(self
            .move_clip_followed(clip_id, Some(direction), None, TimelinePolicy::Auto)?
            .0)
    }

    pub fn move_clip_to(&mut self, clip_id: &str, to_index: usize) -> Result<bool, VediaError> {
        Ok(self
            .move_clip_followed(clip_id, None, Some(to_index), TimelinePolicy::Auto)?
            .0)
    }

    pub fn move_clip_followed(
        &mut self,
        clip_id: &str,
        direction: Option<i32>,
        to_index: Option<usize>,
        policy: TimelinePolicy,
    ) -> Result<(bool, String), VediaError> {
        let (kind, from, to, touches) = audio_move_span(&self.project, clip_id, direction, to_index)?;
        if from == to {
            return Ok((false, "已经在这一头，没有移动。".into()));
        }
        if kind != TrackKind::Picture && touches {
            match policy {
                TimelinePolicy::Auto => return Err(unlink_choice()),
                TimelinePolicy::Keep => {
                    return Ok((false, "这些声音仍跟着画面，没有改顺序。".into()));
                }
                TimelinePolicy::Apply => {}
            }
        }
        let moved = if let Some(index) = to_index {
            self.mutate(|project| timeline::move_clip_to(project, clip_id, index))?
        } else {
            self.mutate(|project| timeline::move_clip(project, clip_id, direction.unwrap_or(0)))?
        };
        let notice = if !moved {
            "已经在这一头，没有移动。"
        } else if kind != TrackKind::Picture && touches {
            "已改顺序，并解开了被挪动声音和画面的跟随。"
        } else if kind == TrackKind::Picture {
            "已调整画面顺序。跟着的原声会一起过去。"
        } else {
            "已调整片段顺序。"
        };
        Ok((moved, notice.into()))
    }

    pub fn delete_clip(&mut self, clip_id: &str) -> Result<(), VediaError> {
        self.mutate(|project| timeline::delete_clip(project, clip_id))
    }

    pub fn resolve_duration(&mut self, shot_id: &str, action: &str) -> Result<(), VediaError> {
        self.resolve_duration_followed(shot_id, action, TimelinePolicy::Auto)
            .map(|_| ())
    }

    pub fn resolve_duration_followed(
        &mut self,
        shot_id: &str,
        action: &str,
        policy: TimelinePolicy,
    ) -> Result<String, VediaError> {
        let verb = if action == "accept" {
            "已确认保持现状。"
        } else {
            "已把较长的一条收到和另一条一样长。"
        };
        self.commit_followed(shot_id, policy, verb, "按这个时长更新这一镜", |project| {
            timeline::resolve_duration(project, shot_id, action)
        })
        .map(|(_unit, notice)| notice)
    }

    /// Hash and probe a file that is already inside the project tree, then commit it.
    /// The HTTP import path does this off the request thread.
    pub fn commit_staged(
        &mut self,
        path: &Path,
        original_name: &str,
        source: AssetSource,
    ) -> Result<ImportReport, VediaError> {
        let prepared = ingest::adopt_staged(
            &self.dir,
            &self.project,
            path,
            original_name,
            source,
            &|_, _| {},
        )?;
        self.commit_import(prepared)
    }

    fn commit_followed<T>(
        &mut self,
        shot_id: &str,
        policy: TimelinePolicy,
        verb: &str,
        apply_label: &str,
        change: impl Fn(&mut Project) -> Result<T, VediaError>,
    ) -> Result<(T, String), VediaError> {
        if policy == TimelinePolicy::Keep {
            let on_timeline = follow::shot_on_timeline(&self.project, shot_id);
            let value = self.mutate(|project| change(project))?;
            let notice = if on_timeline {
                format!("{verb}时间线保持你剪过的样子。")
            } else {
                format!("{verb}时间线上还没有这一镜。")
            };
            return Ok((value, notice));
        }
        let plan = {
            let before = self.project.clone();
            let mut changed = before.clone();
            change(&mut changed)?;
            follow::plan(&before, &changed, shot_id, apply_label)?
        };
        match plan {
            follow::Plan::Idle { notice } => {
                let value = self.mutate(|project| change(project))?;
                Ok((value, format!("{verb}{notice}")))
            }
            follow::Plan::Ask(choice) if policy == TimelinePolicy::Auto => Err(choice_error(choice)),
            follow::Plan::Apply | follow::Plan::Ask(_) => {
                let (value, effect) = self.mutate(|project| {
                    let value = change(project)?;
                    let effect = follow::retarget(project, shot_id)?;
                    Ok((value, effect))
                })?;
                let mut notice = format!("{verb}{}", effect.notice);
                for line in &effect.pushed {
                    notice.push_str(line);
                }
                Ok((value, notice))
            }
        }
    }

    /// Runs thumbnail, waveform, strip, and proxy work that import left pending.
    /// The HTTP server does this in the background; tests call it directly.
    pub fn finish_pending_derived(&mut self) -> Result<(), VediaError> {
        let fps = self.project.settings.fps.clone();
        let ids: Vec<String> = self
            .project
            .assets
            .iter()
            .filter(|asset| derive::asset_needs_derived(asset))
            .map(|asset| asset.id.clone())
            .collect();
        for id in &ids {
            let mut asset = self.project.asset(id)?.clone();
            derive::generate(&self.dir, &mut asset, &fps, false, &|_, _| {}, &|_| {})?;
            if let Ok(slot) = self.project.asset_mut(id) {
                slot.derived = asset.derived;
            }
        }
        if !ids.is_empty() {
            self.project.updated_at = now_iso();
            self.save_file()?;
        }
        Ok(())
    }

    pub fn set_track_muted(&mut self, kind: TrackKind, muted: bool) -> Result<(), VediaError> {
        self.mutate(|project| timeline::set_track_muted(project, kind, muted))
    }

    pub fn assemble(&mut self) -> Result<(), VediaError> {
        self.mutate(timeline::assemble_active)
    }

    /// Put one shot on the timeline without rewriting the other shots.
    /// A placeholder that is already there goes through the usual confirm step.
    pub fn place_shot_followed(
        &mut self,
        shot_id: &str,
        policy: TimelinePolicy,
    ) -> Result<String, VediaError> {
        let shot = self.project.shot(shot_id)?.clone();
        let Some(version) = shot.slots.picture.current() else {
            return Err(VediaError::new("no_picture", "这一镜还没有画面，不能放到时间线上。"));
        };
        let asset = self.project.asset(&version.asset_id)?;
        if !matches!(asset.kind, crate::model::AssetKind::Video | crate::model::AssetKind::Image) {
            return Err(VediaError::new("no_picture", "这一镜的画面不是视频或图片。"));
        }
        if follow::shot_on_timeline(&self.project, shot_id) {
            return self
                .commit_followed(
                    shot_id,
                    policy,
                    "已按这一镜更新时间线。",
                    "按这一镜更新时间线",
                    |_project| Ok(()),
                )
                .map(|(_value, notice): ((), String)| notice);
        }
        self.mutate(|project| timeline::append_shot(project, shot_id))
    }

    /// Point an existing asset at a new local file. Versions and clips keep the same id.
    pub fn replace_asset_file(&mut self, asset_id: &str, source: &Path) -> Result<String, VediaError> {
        let existing = self.project.asset(asset_id)?.clone();
        let original_name = source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("media")
            .to_string();
        let (kind, _) = ingest::classify(&original_name)?;
        if kind != existing.kind {
            return Err(VediaError::new(
                "wrong_kind",
                "新文件的类型和原来的不一样，没有替换。",
            ));
        }
        let meta = fs::metadata(source).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                VediaError::new("not_found", "找不到要换上的文件")
            } else {
                VediaError::io("读取文件", err)
            }
        })?;
        ingest::check_size(kind, meta.len())?;
        let rel = format!(
            "media/{asset_id}/{}",
            ingest::sanitize_file_name(&original_name)
        );
        let dest = self.dir.join(&rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|err| VediaError::io("创建素材目录", err))?;
        }
        fs::copy(source, &dest).map_err(|err| VediaError::io("放入项目", err))?;
        let sha = match ingest::hash_file(&dest) {
            Ok(sha) => sha,
            Err(err) => {
                let _ = fs::remove_file(&dest);
                return Err(err);
            }
        };
        let probe = if matches!(kind, crate::model::AssetKind::Subtitle) {
            None
        } else {
            match crate::probe::probe_file(&dest) {
                Ok(probe) => Some(probe),
                Err(err) => {
                    let _ = fs::remove_file(&dest);
                    return Err(err);
                }
            }
        };
        let old_rel = existing.relative_path.clone();
        let duration = probe.as_ref().and_then(|probe| probe.duration_us);
        let mut clamped = false;
        let result = self.mutate(|project| {
            let asset = project.asset_mut(asset_id)?;
            asset.relative_path = rel.clone();
            asset.original_name = original_name.clone();
            asset.bytes = meta.len();
            asset.sha256 = sha.clone();
            asset.probe = probe.clone();
            asset.source = crate::source::AssetSource::LocalImport;
            derive::mark_pending(asset);
            if let Some(duration) = duration {
                clamped = clamp_asset_range(project, asset_id, duration)?;
            }
            Ok(())
        });
        if result.is_err() {
            let _ = fs::remove_file(&dest);
            return result.map(|_| String::new());
        }
        if old_rel != rel {
            let _ = fs::remove_file(self.dir.join(old_rel));
        }
        let mut notice = "已换上新文件。镜头、版本和时间线上的引用还是原来的。".to_string();
        if clamped {
            notice.push_str("新文件更短，出点已收到文件结尾。");
        }
        Ok(notice)
    }

    pub fn add_cue(
        &mut self,
        start_us: i64,
        end_us: i64,
        text: &str,
        shot_id: Option<String>,
    ) -> Result<String, VediaError> {
        if end_us <= start_us {
            return Err(VediaError::new(
                "invalid_trim",
                "字幕结束时间必须晚于开始时间",
            ));
        }
        if text.trim().is_empty() {
            return Err(VediaError::new("invalid_subtitle", "字幕文本不能为空"));
        }
        self.mutate(|project| {
            let cue = SubtitleCue {
                id: timeutil::new_id(),
                start_us,
                end_us,
                text: text.trim().to_string(),
                shot_id: shot_id.clone(),
                follows_shot: shot_id.is_some(),
            };
            let id = cue.id.clone();
            let index = project.active_index()?;
            project.episodes[index].subtitles.push(cue);
            Ok(id)
        })
    }

    pub fn update_cue(
        &mut self,
        cue_id: &str,
        start_us: Option<i64>,
        end_us: Option<i64>,
        text: Option<String>,
    ) -> Result<(), VediaError> {
        self.mutate(|project| {
            let index = project.active_index()?;
            let cue = project.episodes[index]
                .subtitles
                .iter_mut()
                .find(|cue| cue.id == cue_id)
                .ok_or_else(|| VediaError::new("not_found", "字幕不存在"))?;
            if start_us.is_some() || end_us.is_some() {
                cue.follows_shot = false;
            }
            if let Some(start) = start_us {
                cue.start_us = start;
            }
            if let Some(end) = end_us {
                cue.end_us = end;
            }
            if let Some(text) = text {
                if text.trim().is_empty() {
                    return Err(VediaError::new("invalid_subtitle", "字幕文本不能为空"));
                }
                cue.text = text.trim().to_string();
            }
            if cue.end_us <= cue.start_us {
                return Err(VediaError::new(
                    "invalid_trim",
                    "字幕结束时间必须晚于开始时间",
                ));
            }
            Ok(())
        })
    }

    pub fn delete_cue(&mut self, cue_id: &str) -> Result<(), VediaError> {
        self.mutate(|project| {
            let index = project.active_index()?;
            let before = project.episodes[index].subtitles.len();
            project.episodes[index]
                .subtitles
                .retain(|cue| cue.id != cue_id);
            if project.episodes[index].subtitles.len() == before {
                return Err(VediaError::new("not_found", "字幕不存在"));
            }
            Ok(())
        })
    }

    pub fn export_srt(&self) -> Result<String, VediaError> {
        let index = self.project.active_index()?;
        Ok(to_srt(&self.project.episodes[index].subtitles))
    }

    pub fn update_settings(
        &mut self,
        aspect: Option<&str>,
        fps: Option<&str>,
    ) -> Result<(), VediaError> {
        self.mutate(|project| {
            if let Some(aspect) = aspect {
                apply_aspect(&mut project.settings, aspect)?;
            }
            if let Some(fps) = fps {
                apply_fps(&mut project.settings, fps)?;
            }
            Ok(())
        })
    }

    pub fn export_video(
        &self,
        output: &Path,
        runtime: Option<&ExportRuntime>,
    ) -> Result<ExportReport, VediaError> {
        export::export_project(&self.project, &self.dir, output, runtime)
    }

    pub fn active_episode_id(&self) -> Option<&str> {
        self.project.active_episode_id.as_deref()
    }

    pub fn shots(&self) -> Vec<&Shot> {
        self.project
            .episodes
            .iter()
            .flat_map(|episode| episode.scenes.iter().flat_map(|scene| scene.shots.iter()))
            .collect()
    }
}

fn find_active_clip(project: &Project, clip_id: &str) -> Result<(TrackKind, Clip), VediaError> {
    let episode = &project.episodes[project.active_index()?];
    for track in &episode.tracks {
        if let Some(clip) = track.clips.iter().find(|clip| clip.id == clip_id) {
            return Ok((track.kind, clip.clone()));
        }
    }
    Err(VediaError::new("not_found", "片段不存在"))
}

fn clip_fields_differ(
    clip: &Clip,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
    timeline_start_us: Option<i64>,
    timeline_duration_us: Option<i64>,
) -> bool {
    let inn = source_in_us.unwrap_or(clip.source_in_us);
    let out = source_out_us.unwrap_or(clip.source_out_us);
    if (inn - clip.source_in_us).abs() > 1_000 || (out - clip.source_out_us).abs() > 1_000 {
        return true;
    }
    if timeline_start_us.is_some_and(|start| (start.max(0) - clip.timeline_start_us).abs() > 1_000) {
        return true;
    }
    timeline_duration_us.is_some_and(|dur| (dur - clip.timeline_duration_us).abs() > 1_000)
}

fn audio_move_span(
    project: &Project,
    clip_id: &str,
    direction: Option<i32>,
    to_index: Option<usize>,
) -> Result<(TrackKind, usize, usize, bool), VediaError> {
    let (kind, _) = find_active_clip(project, clip_id)?;
    let episode = &project.episodes[project.active_index()?];
    let mut clips = episode.track(kind)?.clips.clone();
    clips.sort_by_key(|clip| (clip.timeline_start_us, clip.id.clone()));
    let from = clips
        .iter()
        .position(|clip| clip.id == clip_id)
        .unwrap_or(0);
    let to = if let Some(index) = to_index {
        index.min(clips.len().saturating_sub(1))
    } else {
        let next = from as i32 + direction.unwrap_or(0);
        if direction.unwrap_or(0) == 0 || next < 0 || next >= clips.len() as i32 {
            from
        } else {
            next as usize
        }
    };
    let lo = from.min(to);
    let hi = from.max(to).min(clips.len().saturating_sub(1));
    let touches = kind != TrackKind::Picture
        && !clips.is_empty()
        && clips[lo..=hi]
            .iter()
            .any(|clip| clip.sync_picture_clip_id.is_some());
    Ok((kind, from, to, touches))
}

fn unlink_choice() -> VediaError {
    choice_error(follow::TimelineChoice {
        summary: "这段声音跟着画面。".into(),
        changes: vec![
            "改入点、出点、分割或顺序之后，被改到的声音就不再跟着画面移动、修剪和删除。".into(),
            "如果旁边一段也被挤开，而且它本来跟着画面，会一起解开。".into(),
            "画面上已经剪过的内容会保留。".into(),
        ],
        apply_label: "解开跟随并修改".into(),
        keep_label: "保持跟随，不改这段声音".into(),
    })
}

fn choice_error(choice: follow::TimelineChoice) -> VediaError {
    let details = serde_json::json!({
        "summary": choice.summary,
        "changes": choice.changes,
        "apply_label": choice.apply_label,
        "keep_label": choice.keep_label,
    });
    VediaError::new("timeline_choice", choice.summary).with_details(details)
}

fn add_version_to(
    project: &mut Project,
    shot_id: &str,
    slot: SlotName,
    asset_id: &str,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
) -> Result<String, VediaError> {
    let asset = project.asset(asset_id)?.clone();
    match slot {
        SlotName::Picture if !matches!(asset.kind, AssetKind::Video | AssetKind::Image) => {
            return Err(VediaError::new("wrong_kind", "画面槽位只接受视频或图片"));
        }
        SlotName::Voice | SlotName::Original
            if !asset.probe.as_ref().is_some_and(|probe| probe.has_audio) =>
        {
            return Err(VediaError::new(
                "wrong_kind",
                "这个素材没有音轨，不能作为配音或原声",
            ));
        }
        _ => {}
    }
    let inn = source_in_us.unwrap_or(0);
    if let Some(out) = source_out_us {
        timeline::check_source_range(&asset, inn, out)?;
    }
    let count = project.shot(shot_id)?.slot(slot).versions.len() + 1;
    let id = timeutil::new_id();
    let version = crate::model::AssetVersion {
        id: id.clone(),
        asset_id: asset_id.to_string(),
        label: format!("v{count}"),
        source_in_us: inn,
        source_out_us,
        created_at: now_iso(),
        note: String::new(),
    };
    {
        let shot = project.shot_mut(shot_id)?;
        {
            let slot = shot.slot_mut(slot);
            slot.versions.push(version);
            slot.current_version_id = Some(id.clone());
        }
        shot.duration_acknowledged = false;
    }
    timeline::sync_shot_flags(project, shot_id)?;
    Ok(id)
}

fn clamp_asset_range(project: &mut Project, asset_id: &str, duration: i64) -> Result<bool, VediaError> {
    let frame = timeutil::frame_duration_us(&project.settings.fps).max(1);
    if duration < frame {
        return Err(VediaError::new("invalid_trim", "新文件太短，没有替换。"));
    }
    let mut clamped = false;
    for episode in &mut project.episodes {
        for scene in &mut episode.scenes {
            for shot in &mut scene.shots {
                for slot in [
                    &mut shot.slots.picture,
                    &mut shot.slots.voice,
                    &mut shot.slots.original,
                ] {
                    for version in &mut slot.versions {
                        if version.asset_id != asset_id {
                            continue;
                        }
                        if version.source_in_us >= duration {
                            version.source_in_us = 0;
                        }
                        if version.source_out_us.is_some_and(|out| out > duration) {
                            version.source_out_us = Some(duration);
                            clamped = true;
                        }
                    }
                }
            }
        }
        let mut picture_changed = false;
        for track in &mut episode.tracks {
            let kind = track.kind;
            for clip in &mut track.clips {
                if clip.asset_id.as_deref() != Some(asset_id) {
                    continue;
                }
                if clip.source_in_us >= duration {
                    clip.source_in_us = 0;
                }
                if clip.source_out_us > duration {
                    clip.source_out_us = duration;
                    clamped = true;
                }
                let span = (clip.source_out_us - clip.source_in_us).max(frame);
                clip.source_out_us = clip.source_in_us + span;
                if !clip.hold_last_frame {
                    if kind == TrackKind::Picture && clip.timeline_duration_us != span {
                        picture_changed = true;
                    }
                    clip.timeline_duration_us = span;
                } else if clip.timeline_duration_us < span {
                    clip.timeline_duration_us = span;
                    if kind == TrackKind::Picture {
                        picture_changed = true;
                    }
                }
            }
        }
        if picture_changed {
            timeline::ripple_picture(episode);
            timeline::resync_linked(episode)?;
        }
    }
    Ok(clamped)
}

fn checkpoint_name_ok(name: &str) -> bool {
    let Some(stem) = name.strip_prefix("project-") else {
        return false;
    };
    let Some(digits) = stem.strip_suffix(".json") else {
        return false;
    };
    digits.len() == 13 && digits.chars().all(|ch| ch.is_ascii_digit())
}

fn saved_at_from_name(name: &str) -> String {
    let digits = name
        .trim_start_matches("project-")
        .trim_end_matches(".json");
    let millis = digits.parse::<i64>().unwrap_or(0);
    DateTime::from_timestamp_millis(millis)
        .map(|time| time.to_rfc3339_opts(SecondsFormat::Secs, true))
        .unwrap_or_else(|| Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn sanitize_folder(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | '\0' | ':' => '-',
            _ => ch,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() {
        "vedia-project".to_string()
    } else {
        cleaned.chars().take(80).collect()
    }
}
