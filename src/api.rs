use crate::editor::{Editor, ShotPatch};
use crate::error::VediaError;
use crate::follow::TimelinePolicy;
use crate::export::{self, ExportRuntime};
use crate::model::{safe_relative, AssetKind, DerivedStatus, Project, SlotName, TrackKind};
use crate::preview;
use crate::source::AssetSource;
use crate::timeline::{self, PlaceRequest};
use crate::tools::{self, ToolchainView};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path as FsPath;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use tower_http::services::ServeFile;

const INDEX_HTML: &str = include_str!("../ui/index.html");
const APP_JS: &str = include_str!("../ui/app.js");
const APP_CSS: &str = include_str!("../ui/app.css");
const BODY_LIMIT: usize = 2 * 1024 * 1024 * 1024 + 8 * 1024 * 1024;

#[derive(Clone, Serialize)]
pub struct DeriveJob {
    pub asset_id: String,
    pub name: String,
    pub stage: String,
    pub progress: f32,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ImportJob {
    pub id: String,
    pub name: String,
    pub stage: String,
    pub progress: f32,
    pub bytes_done: u64,
    pub error: Option<String>,
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    pub project_id: String,
    #[serde(skip)]
    pub source: AssetSource,
}

pub struct Session {
    pub editor: Option<Editor>,
    pub export_running: bool,
    pub export_message: String,
    pub export_error: Option<String>,
    pub export_output: Option<String>,
    pub export_progress: Arc<AtomicU32>,
    pub export_cancel: Arc<AtomicBool>,
    pub export_pid: Arc<AtomicU32>,
    pub derive_jobs: Vec<DeriveJob>,
    pub derive_workers: usize,
    pub scrub_focus: Option<String>,
    pub import_jobs: Vec<ImportJob>,
    pub import_workers: usize,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            editor: None,
            export_running: false,
            export_message: "还没有导出".into(),
            export_error: None,
            export_output: None,
            export_progress: Arc::new(AtomicU32::new(0)),
            export_cancel: Arc::new(AtomicBool::new(false)),
            export_pid: Arc::new(AtomicU32::new(0)),
            derive_jobs: Vec::new(),
            derive_workers: 0,
            scrub_focus: None,
            import_jobs: Vec::new(),
            import_workers: 0,
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub session: Arc<Mutex<Session>>,
}

pub struct ApiError(pub VediaError);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match self.0.code {
            "not_found" | "no_project" => StatusCode::NOT_FOUND,
            "schema_too_new" | "schema_too_old" => StatusCode::UNPROCESSABLE_ENTITY,
            "ffmpeg_missing" | "encoder_missing" => StatusCode::SERVICE_UNAVAILABLE,
            "timeline_choice" => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        };
        let mut body = json!({
            "error": self.0.message,
            "code": self.0.code,
        });
        if let (Some(obj), Some(extra)) = (
            body.as_object_mut(),
            self.0.details.as_ref().and_then(|details| details.as_object()),
        ) {
            for (key, value) in extra {
                obj.insert(key.clone(), value.clone());
            }
        }
        (status, Json(body)).into_response()
    }
}

impl From<VediaError> for ApiError {
    fn from(err: VediaError) -> Self {
        ApiError(err)
    }
}

pub fn new_state() -> AppState {
    AppState {
        session: Arc::new(Mutex::new(Session::default())),
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/app.js", get(script))
        .route("/app.css", get(style))
        .route("/api/session", get(get_session))
        .route("/api/projects", post(create_project))
        .route("/api/projects/open", post(open_project))
        .route("/api/projects/save", post(save_project))
        .route("/api/projects/restore", post(restore_checkpoint))
        .route("/api/derive/focus", post(focus_derive))
        .route("/api/undo", post(undo))
        .route("/api/redo", post(redo))
        .route("/api/import", post(import_files))
        .route("/api/mock", post(import_mock))
        .route("/api/episodes", post(add_episode))
        .route("/api/episodes/rename", post(rename_episode))
        .route("/api/episodes/activate", post(activate_episode))
        .route("/api/scenes", post(add_scene))
        .route("/api/scenes/rename", post(rename_scene))
        .route("/api/shots", post(add_shot))
        .route("/api/shots/update", post(update_shot))
        .route("/api/shots/move", post(move_shot))
        .route("/api/shots/delete", post(delete_shot))
        .route("/api/versions", post(add_version))
        .route("/api/versions/current", post(set_current_version))
        .route("/api/versions/delete", post(delete_version))
        .route("/api/timeline/place", post(place_clip))
        .route("/api/timeline/place-shot", post(place_shot))
        .route("/api/timeline/assemble", post(assemble))
        .route("/api/assets/replace", post(replace_asset))
        .route("/api/clips/update", post(update_clip))
        .route("/api/clips/split", post(split_clip))
        .route("/api/clips/move", post(move_clip))
        .route("/api/clips/delete", post(delete_clip))
        .route("/api/shots/resolve", post(resolve_duration))
        .route("/api/tracks/mute", post(mute_track))
        .route("/api/subtitles", post(add_cue))
        .route("/api/subtitles/update", post(update_cue))
        .route("/api/subtitles/delete", post(delete_cue))
        .route("/api/subtitles.srt", get(download_srt))
        .route("/api/settings", post(update_settings))
        .route("/api/media/:id", get(media_file))
        .route("/api/derived/:id/:kind", get(derived_file))
        .route("/api/strip/:id/:index", get(strip_frame))
        .route("/api/preview/frame", get(preview_frame))
        .route("/api/jobs/dismiss", post(dismiss_job))
        .route("/api/export", post(start_export))
        .route("/api/export/status", get(export_status))
        .route("/api/export/cancel", post(cancel_export))
        .route("/api/exports/:name", get(download_export))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(state)
}

pub async fn serve() -> Result<(), std::io::Error> {
    let state = new_state();
    let tools = tools::current().view();
    println!("Vedia 0.1.0");
    if tools.ffmpeg_ok {
        println!("FFmpeg：{}", tools.ffmpeg_version);
    }
    for message in &tools.messages {
        println!("! {message}");
    }
    println!(
        "默认导出编码器：{} + {}。不使用 libx264，除非设置了 VEDIA_VIDEO_ENCODER。",
        tools.export_video_encoder, tools.export_audio_encoder
    );
    let port = std::env::var("VEDIA_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(7420);
    let addr = format!("127.0.0.1:{port}");
    let listener = tokio::net::TcpListener::bind(&addr).await.map_err(|err| {
        eprintln!("无法监听 {addr}：{err}");
        err
    })?;
    println!("在浏览器打开 http://{addr}");
    axum::serve(listener, router(state)).await
}

fn clear_export(session: &mut Session) {
    session.export_running = false;
    session.export_message = "还没有导出".into();
    session.export_error = None;
    session.export_output = None;
    session.export_progress.store(0, Ordering::Relaxed);
    session.export_cancel.store(false, Ordering::Relaxed);
}

fn lock(state: &AppState) -> Result<std::sync::MutexGuard<'_, Session>, ApiError> {
    state
        .session
        .lock()
        .map_err(|_| ApiError(VediaError::new("internal", "内部锁失效")))
}

const JOB_PARALLEL: usize = 2;

pub(crate) fn worker_spawn_count(running: usize, limit: usize, queued: usize) -> usize {
    limit.saturating_sub(running).min(queued)
}

fn enqueue_pending(state: &AppState) {
    {
        let Ok(mut session) = state.session.lock() else {
            return;
        };
        let Some(editor) = session.editor.as_ref() else {
            return;
        };
        let pending: Vec<(String, String)> = editor
            .project
            .assets
            .iter()
            .filter(|asset| crate::derive::asset_needs_derived(asset))
            .map(|asset| (asset.id.clone(), asset.original_name.clone()))
            .collect();
        for (asset_id, name) in pending {
            let busy = session.derive_jobs.iter().any(|job| {
                job.asset_id == asset_id && job.stage != "done" && job.stage != "failed"
            });
            if busy {
                continue;
            }
            session.derive_jobs.retain(|job| job.asset_id != asset_id);
            session.derive_jobs.push(DeriveJob {
                asset_id,
                name,
                stage: "queued".into(),
                progress: 0.0,
                error: None,
            });
        }
    }
    kick_workers(state, false);
}

fn kick_workers(state: &AppState, imports: bool) {
    let spawn_n = {
        let Ok(mut session) = state.session.lock() else {
            return;
        };
        if imports {
            let queued = session
                .import_jobs
                .iter()
                .filter(|job| job.stage == "queued")
                .count();
            let n = worker_spawn_count(session.import_workers, JOB_PARALLEL, queued);
            session.import_workers += n;
            n
        } else {
            let queued = session
                .derive_jobs
                .iter()
                .filter(|job| job.stage == "queued")
                .count();
            let n = worker_spawn_count(session.derive_workers, JOB_PARALLEL, queued);
            session.derive_workers += n;
            n
        }
    };
    for _ in 0..spawn_n {
        let state = state.clone();
        if imports {
            tokio::spawn(async move { import_worker(state).await });
        } else {
            tokio::spawn(async move { derive_worker(state).await });
        }
    }
}

async fn import_worker(state: AppState) {
    loop {
        let job = {
            let Ok(mut session) = state.session.lock() else {
                return;
            };
            if let Some(job) = session.import_jobs.iter_mut().find(|job| job.stage == "queued") {
                job.stage = "hashing".into();
                job.progress = 0.02;
                job.clone()
            } else {
                session.import_workers = session.import_workers.saturating_sub(1);
                return;
            }
        };
        let snapshot = {
            let Ok(session) = state.session.lock() else {
                return;
            };
            session.editor.as_ref().map(|editor| {
                (
                    editor.dir.clone(),
                    editor.project.clone(),
                    editor.project.id.clone(),
                )
            })
        };
        let Some((dir, project, open_id)) = snapshot else {
            fail_import(&state, &job.id, "项目已经关闭，这份导入取消了。");
            let _ = std::fs::remove_file(&job.path);
            continue;
        };
        if open_id != job.project_id {
            fail_import(&state, &job.id, "项目已经换过，这份导入取消了。");
            let _ = std::fs::remove_file(&job.path);
            continue;
        }
        let progress_state = state.clone();
        let job_id = job.id.clone();
        let path = job.path.clone();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&job.name)
            .to_string();
        let source = job.source;
        let prepared = tokio::task::spawn_blocking(move || {
            crate::ingest::adopt_staged(
                &dir,
                &project,
                &path,
                &name,
                source,
                &move |done, total| {
                    if let Ok(mut session) = progress_state.session.lock() {
                        if let Some(slot) = session.import_jobs.iter_mut().find(|item| item.id == job_id)
                        {
                            if total > 0 && done >= total {
                                slot.stage = "probing".into();
                                slot.progress = 0.86;
                            } else {
                                slot.stage = "hashing".into();
                                let frac = if total == 0 {
                                    0.1
                                } else {
                                    done as f32 / total as f32
                                };
                                slot.progress = 0.05 + 0.7 * frac;
                            }
                            slot.bytes_done = done;
                        }
                    }
                },
            )
        })
        .await;
        let Ok(mut session) = state.session.lock() else {
            return;
        };
        let same = session
            .editor
            .as_ref()
            .is_some_and(|editor| editor.project.id == job.project_id);
        let outcome = match prepared {
            Ok(Ok(mut draft)) => {
                if !same {
                    if !draft.reused {
                        if let Some(editor) = session.editor.as_ref() {
                            let _ = std::fs::remove_file(editor.dir.join(&draft.asset.relative_path));
                        }
                    }
                    Err("项目已经换过，这份导入取消了。".to_string())
                } else if let Some(editor) = session.editor.as_mut() {
                    if !draft.reused {
                        if let Some(existing) = editor
                            .project
                            .assets
                            .iter()
                            .find(|asset| asset.sha256 == draft.asset.sha256)
                        {
                            let _ = std::fs::remove_file(editor.dir.join(&draft.asset.relative_path));
                            draft.asset = existing.clone();
                            draft.reused = true;
                        }
                    }
                    match editor.commit_import(draft) {
                        Ok(report) => Ok(report.message),
                        Err(err) => Err(err.message),
                    }
                } else {
                    Err("项目已经关闭，这份导入取消了。".to_string())
                }
            }
            Ok(Err(err)) => Err(err.message),
            Err(_) => Err("导入任务中断了。".into()),
        };
        if let Some(slot) = session.import_jobs.iter_mut().find(|item| item.id == job.id) {
            match outcome {
                Ok(_) => {
                    slot.stage = "done".into();
                    slot.progress = 1.0;
                    slot.error = None;
                }
                Err(message) => {
                    slot.stage = "failed".into();
                    slot.error = Some(message);
                }
            }
        }
        session.import_jobs.retain(|item| item.stage != "done");
        drop(session);
        enqueue_pending(&state);
    }
}

fn fail_import(state: &AppState, id: &str, message: &str) {
    if let Ok(mut session) = state.session.lock() {
        if let Some(job) = session.import_jobs.iter_mut().find(|job| job.id == id) {
            job.stage = "failed".into();
            job.error = Some(message.to_string());
        }
    }
}

fn active_timeline_asset_ids(project: &Project) -> Vec<String> {
    let Ok(index) = project.active_index() else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    for track in &project.episodes[index].tracks {
        for clip in &track.clips {
            if let Some(id) = &clip.asset_id {
                if !ids.contains(id) {
                    ids.push(id.clone());
                }
            }
        }
    }
    ids
}

fn scrub_waiters(project: &Project, focus: Option<&str>) -> Vec<String> {
    let mut consider = active_timeline_asset_ids(project);
    if let Some(id) = focus {
        if !consider.iter().any(|item| item == id) {
            consider.push(id.to_string());
        }
    }
    consider
        .into_iter()
        .filter(|id| {
            project.asset(id).is_ok_and(|asset| {
                asset.kind == AssetKind::Video
                    && asset.derived.proxy_status != DerivedStatus::Ready
                    && asset.derived.strip_count == 0
            })
        })
        .collect()
}

pub(crate) fn next_derive_index(
    jobs: &[DeriveJob],
    focus: Option<&str>,
    timeline: &[String],
    waiters: &[String],
) -> Option<usize> {
    let mut best: Option<(u8, u8, usize)> = None;
    for (index, job) in jobs.iter().enumerate() {
        if job.stage != "queued" {
            continue;
        }
        let phase = if waiters.iter().any(|id| id == &job.asset_id) {
            0
        } else {
            1
        };
        let rank = if focus == Some(job.asset_id.as_str()) {
            0
        } else if timeline.iter().any(|id| id == &job.asset_id) {
            1
        } else {
            2
        };
        let key = (phase, rank, index);
        if best.is_none_or(|current| key < current) {
            best = Some(key);
        }
    }
    best.map(|(_, _, index)| index)
}

pub(crate) fn pause_proxy(asset_id: &str, waiters: &[String]) -> bool {
    waiters.iter().any(|id| id == asset_id) && waiters.len() > 1
}

fn pick_derive(session: &Session) -> Option<(usize, bool)> {
    let editor = session.editor.as_ref()?;
    let timeline = active_timeline_asset_ids(&editor.project);
    let waiters = scrub_waiters(&editor.project, session.scrub_focus.as_deref());
    let index = next_derive_index(
        &session.derive_jobs,
        session.scrub_focus.as_deref(),
        &timeline,
        &waiters,
    )?;
    let asset_id = session.derive_jobs[index].asset_id.clone();
    Some((index, pause_proxy(&asset_id, &waiters)))
}

async fn derive_worker(state: AppState) {
    loop {
        let work = {
            let Ok(mut session) = state.session.lock() else {
                return;
            };
            let Some((index, pause_proxy)) = pick_derive(&session) else {
                if session.editor.is_none() {
                    for job in &mut session.derive_jobs {
                        if job.stage == "queued" {
                            job.stage = "failed".into();
                            job.error = Some("项目已经关闭".into());
                        }
                    }
                }
                session.derive_jobs.retain(|job| job.stage != "done");
                session.derive_workers = session.derive_workers.saturating_sub(1);
                return;
            };
            let asset_id = session.derive_jobs[index].asset_id.clone();
            let prepared = session.editor.as_ref().and_then(|editor| {
                let asset = editor.project.asset(&asset_id).ok()?;
                if !crate::derive::asset_needs_derived(asset) {
                    return None;
                }
                Some(WorkItem {
                    project_id: editor.project.id.clone(),
                    asset: asset.clone(),
                    dir: editor.dir.clone(),
                    fps: editor.project.settings.fps.clone(),
                })
            });
            if prepared.is_none() {
                session.derive_jobs[index].stage = if session.editor.is_none() {
                    "failed".into()
                } else {
                    "done".into()
                };
                session.derive_jobs[index].error = if session.editor.is_none() {
                    Some("项目已经关闭".into())
                } else {
                    None
                };
                session.derive_jobs[index].progress = 1.0;
                continue;
            }
            session.derive_jobs[index].stage = "thumbnail".into();
            session.derive_jobs[index].progress = 0.02;
            (prepared.unwrap(), pause_proxy)
        };
        let pause_proxy = work.1;
        let work = work.0;
        let progress_state = state.clone();
        let commit_state = state.clone();
        let asset_id = work.asset.id.clone();
        let project_id = work.project_id.clone();
        let mut asset = work.asset;
        let dir = work.dir;
        let fps = work.fps;
        let progress_id = asset_id.clone();
        let commit_id = asset_id.clone();
        let commit_project = project_id.clone();
        let pause_for_run = pause_proxy;
        let generated = tokio::task::spawn_blocking(move || {
            crate::derive::generate(
                &dir,
                &mut asset,
                &fps,
                pause_for_run,
                &move |stage, frac| {
                    if let Ok(mut session) = progress_state.session.lock() {
                        if let Some(job) = session
                            .derive_jobs
                            .iter_mut()
                            .find(|job| job.asset_id == progress_id)
                        {
                            job.stage = stage.to_string();
                            job.progress = frac;
                        }
                    }
                },
                &move |derived| {
                    if let Ok(mut session) = commit_state.session.lock() {
                        let same_project = session
                            .editor
                            .as_ref()
                            .is_some_and(|editor| editor.project.id == commit_project);
                        if same_project {
                            if let Some(editor) = session.editor.as_mut() {
                                if let Ok(slot) = editor.project.asset_mut(&commit_id) {
                                    slot.derived = derived.clone();
                                }
                                editor.project.updated_at = crate::timeutil::now_iso();
                                let _ = editor.save_file();
                            }
                        }
                    }
                },
            )
            .map(|_| asset.derived)
        })
        .await;
        if let Ok(mut session) = state.session.lock() {
            let same_project = session
                .editor
                .as_ref()
                .is_some_and(|editor| editor.project.id == project_id);
            let mut failure = None;
            let mut hold_proxy = false;
            if same_project {
                if let Ok(derived) = generated.as_ref().map(|inner| inner.as_ref()) {
                    if let Ok(files) = derived {
                        if let Some(editor) = session.editor.as_mut() {
                            if let Ok(slot) = editor.project.asset_mut(&asset_id) {
                                slot.derived = (*files).clone();
                            }
                            let _ = editor.save_file();
                        }
                        failure = derived_failure(files);
                        hold_proxy = pause_proxy
                            && files.strip_count > 0
                            && files.proxy_status == DerivedStatus::Pending;
                    }
                }
            }
            if let Some(job) = session
                .derive_jobs
                .iter_mut()
                .find(|job| job.asset_id == asset_id)
            {
                let crashed = generated.is_err()
                    || generated
                        .as_ref()
                        .ok()
                        .and_then(|inner| inner.as_ref().err())
                        .is_some();
                if crashed {
                    job.stage = "failed".into();
                    job.error = Some(
                        generated
                            .as_ref()
                            .ok()
                            .and_then(|inner| inner.as_ref().err())
                            .map(|err| err.message.clone())
                            .unwrap_or_else(|| "后台生成中断了".into()),
                    );
                } else if let Some(message) = failure {
                    job.stage = "failed".into();
                    job.error = Some(message);
                } else if hold_proxy {
                    job.stage = "queued".into();
                    job.progress = 0.4;
                    job.error = None;
                } else {
                    job.stage = "done".into();
                    job.progress = 1.0;
                    job.error = None;
                }
            }
            session.derive_jobs.retain(|job| job.stage != "done");
        }
    }
}

fn derived_failure(files: &crate::model::DerivedFiles) -> Option<String> {
    use crate::model::DerivedStatus;
    let mut parts = Vec::new();
    if files.thumbnail_status == DerivedStatus::Failed {
        parts.push(
            files
                .thumbnail_error
                .clone()
                .unwrap_or_else(|| "缩略图失败".into()),
        );
    }
    if files.waveform_status == DerivedStatus::Failed {
        parts.push(
            files
                .waveform_error
                .clone()
                .unwrap_or_else(|| "波形失败".into()),
        );
    }
    if files.proxy_status == DerivedStatus::Failed {
        parts.push(
            files
                .proxy_error
                .clone()
                .unwrap_or_else(|| "预览代理失败".into()),
        );
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

struct WorkItem {
    project_id: String,
    asset: crate::model::Asset,
    dir: std::path::PathBuf,
    fps: String,
}

fn suggested_parent() -> String {
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("vedia-projects")
        .display()
        .to_string()
}

fn view(session: &Session, notice: Option<String>) -> Value {
    let progress = if session.export_running {
        session.export_progress.load(Ordering::Relaxed) as f64 / 1000.0
    } else if session.export_output.is_some() && session.export_error.is_none() {
        1.0
    } else {
        session.export_progress.load(Ordering::Relaxed) as f64 / 1000.0
    };
    let (project, dir, undo, redo, timings) = if let Some(editor) = &session.editor {
        (
            Some(&editor.project),
            Some(editor.dir.display().to_string()),
            editor.can_undo(),
            editor.can_redo(),
            timeline::all_timings(&editor.project),
        )
    } else {
        (None, None, false, false, Default::default())
    };
    json!({
        "project": project,
        "project_dir": dir,
        "suggested_parent": suggested_parent(),
        "can_undo": undo,
        "can_redo": redo,
        "checkpoints": session.editor.as_ref().map(|editor| editor.checkpoints()).unwrap_or_default(),
        "shot_timings": timings,
        "review": session.editor.as_ref().map(|editor| crate::review::episode_review(&editor.project, &editor.dir)).unwrap_or_default(),
        "tools": toolchain_json(&tools::current().view()),
        "export": {
            "running": session.export_running,
            "progress": progress,
            "message": session.export_message,
            "error": session.export_error,
            "output_file": session.export_output,
        },
        "derive_jobs": session.derive_jobs,
        "import_jobs": session.import_jobs,
        "notice": notice,
    })
}

fn toolchain_json(tools: &ToolchainView) -> Value {
    serde_json::to_value(tools).unwrap_or(json!({}))
}

fn require<'a>(session: &'a mut Session) -> Result<&'a mut Editor, ApiError> {
    session
        .editor
        .as_mut()
        .ok_or_else(|| VediaError::new("no_project", "还没有打开项目").into())
}

async fn index() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        INDEX_HTML,
    )
        .into_response()
}

async fn script() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        APP_JS,
    )
        .into_response()
}

async fn style() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        APP_CSS,
    )
        .into_response()
}

async fn get_session(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    enqueue_pending(&state);
    let session = lock(&state)?;
    Ok(Json(view(&session, None)))
}

#[derive(Deserialize)]
struct CreateBody {
    name: String,
    parent_dir: Option<String>,
    aspect: Option<String>,
    fps: Option<String>,
}

async fn create_project(
    State(state): State<AppState>,
    Json(body): Json<CreateBody>,
) -> Result<Json<Value>, ApiError> {
    let parent = body
        .parent_dir
        .filter(|dir| !dir.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(suggested_parent()));
    let editor = Editor::create(
        &parent,
        &body.name,
        body.aspect.as_deref().unwrap_or("9:16"),
        body.fps.as_deref().unwrap_or("25/1"),
    )?;
    let mut session = lock(&state)?;
    session.editor = Some(editor);
        session.derive_jobs.clear();
        session.import_jobs.clear();
        clear_export(&mut session);
        Ok(Json(view(&session, Some("项目已创建".into()))))
}

#[derive(Deserialize)]
struct OpenBody {
    path: String,
}

async fn open_project(
    State(state): State<AppState>,
    Json(body): Json<OpenBody>,
) -> Result<Json<Value>, ApiError> {
    let editor = Editor::open(FsPath::new(body.path.trim()))?;
    let body = {
        let mut session = lock(&state)?;
        session.editor = Some(editor);
        session.derive_jobs.clear();
        session.import_jobs.clear();
        clear_export(&mut session);
        view(&session, Some("项目已打开".into()))
    };
    enqueue_pending(&state);
    Ok(Json(body))
}

async fn save_project(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let marked = require(&mut session)?.save_file_marked()?;
    let notice = if marked {
        "已留下一个保存点。"
    } else {
        "项目已经是最新的。"
    };
    Ok(Json(view(&session, Some(notice.into()))))
}

#[derive(Deserialize)]
struct RestoreBody {
    name: String,
}

async fn restore_checkpoint(
    State(state): State<AppState>,
    Json(body): Json<RestoreBody>,
) -> Result<Json<Value>, ApiError> {
    let body = {
        let mut session = lock(&state)?;
        require(&mut session)?.restore_checkpoint(&body.name)?;
        view(
            &session,
            Some("已恢复到这个保存点。刚才的剪辑也留在保存点里。".into()),
        )
    };
    enqueue_pending(&state);
    Ok(Json(body))
}

#[derive(Deserialize)]
struct FocusBody {
    asset_id: Option<String>,
}

async fn focus_derive(
    State(state): State<AppState>,
    Json(body): Json<FocusBody>,
) -> Result<Json<Value>, ApiError> {
    {
        let mut session = lock(&state)?;
        session.scrub_focus = body.asset_id.filter(|id| !id.is_empty());
    }
    kick_workers(&state, false);
    Ok(Json(json!({ "ok": true })))
}

async fn undo(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let body = {
        let mut session = lock(&state)?;
        require(&mut session)?.undo()?;
        view(&session, Some("已撤销".into()))
    };
    enqueue_pending(&state);
    Ok(Json(body))
}

async fn redo(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let body = {
        let mut session = lock(&state)?;
        require(&mut session)?.redo()?;
        view(&session, Some("已重做".into()))
    };
    enqueue_pending(&state);
    Ok(Json(body))
}

async fn import_files(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let (project_id, incoming) = {
        let mut session = lock(&state)?;
        let editor = require(&mut session)?;
        (editor.project.id.clone(), editor.dir.join("media/.incoming"))
    };
    let mut received = 0usize;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| VediaError::new("import_failed", format!("读取上传失败：{err}")))?
    {
        let name = field.file_name().unwrap_or("upload.bin").to_string();
        if name.is_empty() {
            continue;
        }
        received += 1;
        let job_id = crate::timeutil::new_id();
        let staged = incoming.join(&job_id).join(crate::ingest::sanitize_file_name(&name));
        let classified = crate::ingest::classify(&name);
        let limit = classified.as_ref().ok().map(|(kind, _)| crate::ingest::max_bytes(*kind));
        {
            let mut session = lock(&state)?;
            if session
                .editor
                .as_ref()
                .is_none_or(|editor| editor.project.id != project_id)
            {
                return Err(VediaError::new("no_project", "项目已经换过，导入取消了。").into());
            }
            session.import_jobs.push(ImportJob {
                id: job_id.clone(),
                name: name.clone(),
                stage: "receiving".into(),
                progress: 0.0,
                bytes_done: 0,
                error: None,
                path: staged.clone(),
                project_id: project_id.clone(),
                source: AssetSource::LocalImport,
            });
        }
        if let Err(err) = classified {
            let mut field = field;
            while field.chunk().await.ok().flatten().is_some() {}
            fail_import(&state, &job_id, &err.message);
            continue;
        }
        if let Some(parent) = staged.parent() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                fail_import(
                    &state,
                    &job_id,
                    &VediaError::io("创建素材目录", err).message,
                );
                continue;
            }
        }
        let mut file = match std::fs::File::create(&staged) {
            Ok(file) => Some(file),
            Err(err) => {
                fail_import(&state, &job_id, &VediaError::io("保存上传", err).message);
                continue;
            }
        };
        let mut total = 0u64;
        let mut field = field;
        let mut failed = false;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|err| VediaError::new("import_failed", format!("读取上传失败：{err}")))?
        {
            total += chunk.len() as u64;
            if limit.is_some_and(|limit| total > limit) {
                file.take();
                let _ = std::fs::remove_file(&staged);
                fail_import(
                    &state,
                    &job_id,
                    &format!("文件超过这一阶段的上限 {} MB。", limit.unwrap_or(0) / (1024 * 1024)),
                );
                failed = true;
                while field.chunk().await.ok().flatten().is_some() {}
                break;
            }
            let Some(handle) = file.as_mut() else {
                failed = true;
                break;
            };
            if let Err(err) = std::io::Write::write_all(handle, &chunk) {
                file.take();
                let _ = std::fs::remove_file(&staged);
                fail_import(&state, &job_id, &VediaError::io("保存上传", err).message);
                failed = true;
                break;
            }
            if total % (256 * 1024) < chunk.len() as u64 {
                if let Ok(mut session) = state.session.lock() {
                    if let Some(job) = session.import_jobs.iter_mut().find(|job| job.id == job_id) {
                        job.bytes_done = total;
                        job.progress = 0.01;
                    }
                }
            }
        }
        drop(file);
        if failed {
            continue;
        }
        if total == 0 {
            let _ = std::fs::remove_file(&staged);
            fail_import(&state, &job_id, "文件是空的");
            continue;
        }
        if let Ok(mut session) = state.session.lock() {
            if let Some(job) = session.import_jobs.iter_mut().find(|job| job.id == job_id) {
                job.stage = "queued".into();
                job.bytes_done = total;
                job.progress = 0.02;
            }
        }
    }
    if received == 0 {
        return Err(VediaError::new("import_failed", "没有收到文件").into());
    }
    let body = {
        let session = lock(&state)?;
        view(
            &session,
            Some("文件已接收。正在核对和探测，可以继续剪，不必等缩略图或预览代理。".into()),
        )
    };
    kick_workers(&state, true);
    Ok(Json(body))
}

#[derive(Deserialize)]
struct MockBody {
    kind: AssetKind,
    color: Option<String>,
    duration_us: Option<i64>,
    with_audio: Option<bool>,
    label: Option<String>,
}

async fn import_mock(
    State(state): State<AppState>,
    Json(body): Json<MockBody>,
) -> Result<Json<Value>, ApiError> {
    let kind = body.kind;
    let color = body.color.unwrap_or_else(|| "red".into());
    let duration_us = body.duration_us.unwrap_or(3_000_000);
    let with_audio = body.with_audio.unwrap_or(true);
    let label = body.label.unwrap_or_else(|| "测试".into());
    let (project_id, dir, width, height, fps, job_id, staged) = {
        let mut session = lock(&state)?;
        let editor = require(&mut session)?;
        let job_id = crate::timeutil::new_id();
        let ext = crate::ingest::mock_extension(kind);
        let project_id = editor.project.id.clone();
        let dir = editor.dir.clone();
        let width = editor.project.settings.width;
        let height = editor.project.settings.height;
        let fps = editor.project.settings.fps.clone();
        let staged = dir.join(format!(
            "media/.incoming/{job_id}/{}-{}.{}",
            crate::ingest::sanitize_file_name(&color),
            crate::ingest::sanitize_file_name(&label),
            ext
        ));
        session.import_jobs.push(ImportJob {
            id: job_id.clone(),
            name: format!("本地测试 · {color}"),
            stage: "rendering".into(),
            progress: 0.05,
            bytes_done: 0,
            error: None,
            path: staged.clone(),
            project_id: project_id.clone(),
            source: AssetSource::Mock,
        });
        (project_id, dir, width, height, fps, job_id, staged)
    };
    let response = {
        let session = lock(&state)?;
        view(
            &session,
            Some("正在生成本地测试素材。这不是外部生成平台，生成时可以继续剪。".into()),
        )
    };
    let state2 = state.clone();
    tokio::spawn(async move {
        let staged2 = staged.clone();
        let rendered = tokio::task::spawn_blocking(move || {
            if let Some(parent) = staged2.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|err| VediaError::io("创建素材目录", err))?;
            }
            crate::ingest::render_mock_file(
                &staged2,
                kind,
                &color,
                duration_us,
                with_audio,
                width,
                height,
                &fps,
            )
            .map(|_| staged2)
        })
        .await;
        let Ok(mut session) = state2.session.lock() else {
            return;
        };
        let same = session
            .editor
            .as_ref()
            .is_some_and(|editor| editor.project.id == project_id);
        let ready = match rendered {
            Ok(Ok(path)) if same => Ok(path),
            Ok(Ok(_)) => Err("项目已经换过，测试素材取消了。".to_string()),
            Ok(Err(err)) => Err(err.message),
            Err(_) => Err("生成本地测试素材的任务中断了。".into()),
        };
        if let Some(job) = session.import_jobs.iter_mut().find(|job| job.id == job_id) {
            match ready {
                Ok(path) => {
                    job.path = path;
                    job.stage = "queued".into();
                    job.progress = 0.02;
                    job.error = None;
                }
                Err(message) => {
                    job.stage = "failed".into();
                    job.error = Some(message);
                    let _ = std::fs::remove_file(&staged);
                }
            }
        }
        drop(session);
        let _ = dir;
        kick_workers(&state2, true);
    });
    Ok(Json(response))
}

#[derive(Deserialize)]
struct TitleBody {
    title: Option<String>,
    episode_id: Option<String>,
    description: Option<String>,
    scene_id: Option<String>,
}

async fn add_episode(
    State(state): State<AppState>,
    Json(body): Json<TitleBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    require(&mut session)?.add_episode(body.title.as_deref().unwrap_or(""))?;
    Ok(Json(view(&session, Some("已新建一集".into()))))
}

async fn rename_episode(
    State(state): State<AppState>,
    Json(body): Json<TitleBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .episode_id
        .ok_or_else(|| VediaError::new("not_found", "缺少集"))?;
    require(&mut session)?.rename_episode(&id, body.title.as_deref().unwrap_or(""))?;
    Ok(Json(view(&session, None)))
}

#[derive(Deserialize)]
struct IdBody {
    episode_id: Option<String>,
    scene_id: Option<String>,
    shot_id: Option<String>,
    title: Option<String>,
    direction: Option<i32>,
}

async fn activate_episode(
    State(state): State<AppState>,
    Json(body): Json<IdBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .episode_id
        .ok_or_else(|| VediaError::new("not_found", "缺少集"))?;
    require(&mut session)?.set_active_episode(&id)?;
    Ok(Json(view(&session, None)))
}

async fn add_scene(
    State(state): State<AppState>,
    Json(body): Json<TitleBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let episode_id = match body.episode_id {
        Some(id) => id,
        None => require(&mut session)?
            .active_episode_id()
            .ok_or_else(|| VediaError::new("no_episode", "还没有集"))?
            .to_string(),
    };
    require(&mut session)?.add_scene(&episode_id, body.description.as_deref().unwrap_or(""))?;
    Ok(Json(view(&session, Some("已新建一场".into()))))
}

async fn rename_scene(
    State(state): State<AppState>,
    Json(body): Json<TitleBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .scene_id
        .ok_or_else(|| VediaError::new("not_found", "缺少场"))?;
    require(&mut session)?.rename_scene(&id, body.description.as_deref().unwrap_or(""))?;
    Ok(Json(view(&session, None)))
}

async fn add_shot(
    State(state): State<AppState>,
    Json(body): Json<IdBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let scene_id = body
        .scene_id
        .ok_or_else(|| VediaError::new("not_found", "缺少场"))?;
    require(&mut session)?.add_shot(&scene_id, body.title.as_deref().unwrap_or(""))?;
    Ok(Json(view(
        &session,
        Some("已新建镜头。镜头 ID 在替换素材时保持不变。".into()),
    )))
}

async fn update_shot(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let shot_id = body
        .get("shot_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| VediaError::new("not_found", "缺少镜头"))?
        .to_string();
    let patch: ShotPatch = serde_json::from_value(body)
        .map_err(|err| VediaError::new("invalid_project", format!("镜头字段无法读取：{err}")))?;
    let mut session = lock(&state)?;
    require(&mut session)?.update_shot(&shot_id, patch)?;
    Ok(Json(view(&session, None)))
}

async fn move_shot(
    State(state): State<AppState>,
    Json(body): Json<IdBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .shot_id
        .ok_or_else(|| VediaError::new("not_found", "缺少镜头"))?;
    let moved = require(&mut session)?.move_shot(&id, body.direction.unwrap_or(0))?;
    let notice = if moved {
        "已调整镜头顺序。"
    } else {
        "这个镜头已经在这一头。"
    };
    Ok(Json(view(&session, Some(notice.into()))))
}

async fn delete_shot(
    State(state): State<AppState>,
    Json(body): Json<IdBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .shot_id
        .ok_or_else(|| VediaError::new("not_found", "缺少镜头"))?;
    require(&mut session)?.delete_shot(&id)?;
    Ok(Json(view(
        &session,
        Some("已删除镜头。素材版本文件仍留在素材库。".into()),
    )))
}

#[derive(Deserialize)]
struct VersionBody {
    shot_id: String,
    slot: String,
    asset_id: Option<String>,
    version_id: Option<String>,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
    timeline: Option<String>,
}

async fn add_version(
    State(state): State<AppState>,
    Json(body): Json<VersionBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let slot = SlotName::parse(&body.slot)?;
    let asset_id = body
        .asset_id
        .ok_or_else(|| VediaError::new("not_found", "请先选择素材"))?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let (_id, notice) = require(&mut session)?.add_version_followed(
        &body.shot_id,
        slot,
        &asset_id,
        body.source_in_us,
        body.source_out_us,
        policy,
    )?;
    Ok(Json(view(&session, Some(notice))))
}

async fn set_current_version(
    State(state): State<AppState>,
    Json(body): Json<VersionBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let slot = SlotName::parse(&body.slot)?;
    let version_id = body
        .version_id
        .ok_or_else(|| VediaError::new("not_found", "缺少版本"))?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice = require(&mut session)?.set_current_version_followed(
        &body.shot_id,
        slot,
        &version_id,
        policy,
    )?;
    Ok(Json(view(&session, Some(notice))))
}

async fn delete_version(
    State(state): State<AppState>,
    Json(body): Json<VersionBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let slot = SlotName::parse(&body.slot)?;
    let version_id = body
        .version_id
        .ok_or_else(|| VediaError::new("not_found", "缺少版本"))?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice =
        require(&mut session)?.delete_version_followed(&body.shot_id, slot, &version_id, policy)?;
    Ok(Json(view(&session, Some(notice))))
}

#[derive(Deserialize)]
struct PlaceBody {
    asset_id: String,
    track: String,
    timeline_start_us: Option<i64>,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
}

async fn place_clip(
    State(state): State<AppState>,
    Json(body): Json<PlaceBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let track = TrackKind::parse(&body.track)?;
    require(&mut session)?.place(PlaceRequest {
        asset_id: body.asset_id,
        track,
        timeline_start_us: body.timeline_start_us,
        source_in_us: body.source_in_us,
        source_out_us: body.source_out_us,
    })?;
    let notice = if track == TrackKind::Picture {
        "已追加到画面轨末尾。有音轨的视频会同时在原声轨放一条对齐的声音。"
    } else {
        "已放到轨道上。"
    };
    Ok(Json(view(&session, Some(notice.into()))))
}

#[derive(Deserialize)]
struct PlaceShotBody {
    shot_id: String,
    timeline: Option<String>,
}

async fn place_shot(
    State(state): State<AppState>,
    Json(body): Json<PlaceShotBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice = require(&mut session)?.place_shot_followed(&body.shot_id, policy)?;
    Ok(Json(view(&session, Some(notice))))
}

async fn replace_asset(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let (project_id, incoming) = {
        let mut session = lock(&state)?;
        let editor = require(&mut session)?;
        (editor.project.id.clone(), editor.dir.join("media/.incoming"))
    };
    let mut asset_id = None;
    let mut staged: Option<(PathBuf, String)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| VediaError::new("import_failed", format!("读取上传失败：{err}")))?
    {
        if field.name() == Some("asset_id") {
            asset_id = Some(
                field
                    .text()
                    .await
                    .map_err(|err| VediaError::new("import_failed", format!("读取上传失败：{err}")))?,
            );
            continue;
        }
        let name = field.file_name().unwrap_or("upload.bin").to_string();
        if name.is_empty() {
            continue;
        }
        let job_id = crate::timeutil::new_id();
        let path = incoming.join(&job_id).join(crate::ingest::sanitize_file_name(&name));
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| VediaError::io("创建素材目录", err))?;
        }
        let mut file = std::fs::File::create(&path).map_err(|err| VediaError::io("保存上传", err))?;
        let mut field = field;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|err| VediaError::new("import_failed", format!("读取上传失败：{err}")))?
        {
            std::io::Write::write_all(&mut file, &chunk)
                .map_err(|err| VediaError::io("保存上传", err))?;
        }
        staged = Some((path, name));
    }
    let asset_id = asset_id
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| VediaError::new("not_found", "没有指定要换的素材"))?;
    let Some((path, _)) = staged else {
        return Err(VediaError::new("not_found", "没有选择新文件").into());
    };
    let notice = {
        let mut session = lock(&state)?;
        if session
            .editor
            .as_ref()
            .is_none_or(|editor| editor.project.id != project_id)
        {
            let _ = std::fs::remove_file(&path);
            return Err(VediaError::new("no_project", "项目已经换过，没有替换。").into());
        }
        let result = require(&mut session)?.replace_asset_file(&asset_id, &path);
        let _ = std::fs::remove_file(&path);
        result?
    };
    enqueue_pending(&state);
    let session = lock(&state)?;
    Ok(Json(view(&session, Some(notice))))
}

async fn assemble(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    require(&mut session)?.assemble()?;
    Ok(Json(view(
        &session,
        Some("已按镜头顺序重写画面、配音和原声。音效、音乐和字幕保留。".into()),
    )))
}

#[derive(Deserialize)]
struct ClipBody {
    clip_id: String,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
    timeline_start_us: Option<i64>,
    timeline_duration_us: Option<i64>,
    timeline: Option<String>,
}

async fn update_clip(
    State(state): State<AppState>,
    Json(body): Json<ClipBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice = require(&mut session)?.update_clip_followed(
        &body.clip_id,
        body.source_in_us,
        body.source_out_us,
        body.timeline_start_us,
        body.timeline_duration_us,
        policy,
    )?;
    Ok(Json(view(&session, Some(notice))))
}

#[derive(Deserialize)]
struct SplitBody {
    clip_id: String,
    at_us: i64,
    timeline: Option<String>,
}

async fn split_clip(
    State(state): State<AppState>,
    Json(body): Json<SplitBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice = match require(&mut session)?.split_clip_followed(&body.clip_id, body.at_us, policy)? {
        Some(_) => "已在播放头分割片段。跟着画面的原声会一起分开。撤销可以把它合回去。",
        None => "这段声音仍跟着画面，没有分割。",
    };
    Ok(Json(view(&session, Some(notice.into()))))
}

#[derive(Deserialize)]
struct MoveClipBody {
    clip_id: String,
    direction: Option<i32>,
    to_index: Option<usize>,
    timeline: Option<String>,
}

async fn move_clip(
    State(state): State<AppState>,
    Json(body): Json<MoveClipBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let (_moved, notice) = require(&mut session)?.move_clip_followed(
        &body.clip_id,
        body.direction,
        body.to_index,
        policy,
    )?;
    Ok(Json(view(&session, Some(notice))))
}

#[derive(Deserialize)]
struct ResolveBody {
    shot_id: String,
    action: String,
    timeline: Option<String>,
}

#[derive(Deserialize)]
struct DismissBody {
    kind: String,
    id: String,
}

async fn dismiss_job(
    State(state): State<AppState>,
    Json(body): Json<DismissBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    match body.kind.as_str() {
        "import" => session.import_jobs.retain(|job| job.id != body.id),
        "derive" => session.derive_jobs.retain(|job| job.asset_id != body.id),
        _ => {
            return Err(VediaError::new("invalid_action", "只能关掉导入或后台生成的提示。").into());
        }
    }
    Ok(Json(view(&session, None)))
}

async fn resolve_duration(
    State(state): State<AppState>,
    Json(body): Json<ResolveBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let policy = TimelinePolicy::parse(body.timeline.as_deref())?;
    let notice =
        require(&mut session)?.resolve_duration_followed(&body.shot_id, &body.action, policy)?;
    Ok(Json(view(&session, Some(notice))))
}

async fn delete_clip(
    State(state): State<AppState>,
    Json(body): Json<ClipBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let editor = require(&mut session)?;
    let linked = editor.project.episodes.iter().any(|episode| {
        episode.tracks.iter().any(|track| {
            track
                .clips
                .iter()
                .any(|clip| clip.sync_picture_clip_id.as_deref() == Some(body.clip_id.as_str()))
        })
    });
    editor.delete_clip(&body.clip_id)?;
    let notice = if linked {
        "已删除片段。跟着它的原声也去掉了，后面的画面会补上空档。"
    } else {
        "已删除片段。如果这是画面，后面的片段会补上空档。"
    };
    Ok(Json(view(&session, Some(notice.into()))))
}

#[derive(Deserialize)]
struct MuteBody {
    kind: String,
    muted: bool,
}

async fn mute_track(
    State(state): State<AppState>,
    Json(body): Json<MuteBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let kind = TrackKind::parse(&body.kind)?;
    require(&mut session)?.set_track_muted(kind, body.muted)?;
    Ok(Json(view(&session, None)))
}

#[derive(Deserialize)]
struct CueBody {
    cue_id: Option<String>,
    #[serde(default, deserialize_with = "de_opt_us")]
    start_us: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_us")]
    end_us: Option<i64>,
    text: Option<String>,
    shot_id: Option<String>,
}

fn de_opt_us<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    match value {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::Number(number)) => {
            if let Some(int) = number.as_i64() {
                Ok(Some(int))
            } else if let Some(float) = number.as_f64() {
                Ok(Some(float.round() as i64))
            } else {
                Err(serde::de::Error::custom("时间必须是数字"))
            }
        }
        Some(_) => Err(serde::de::Error::custom("时间必须是数字")),
    }
}

async fn add_cue(
    State(state): State<AppState>,
    Json(body): Json<CueBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    require(&mut session)?.add_cue(
        body.start_us.unwrap_or(0),
        body.end_us.unwrap_or(2_000_000),
        body.text.as_deref().unwrap_or(""),
        body.shot_id,
    )?;
    Ok(Json(view(&session, Some("已添加字幕".into()))))
}

async fn update_cue(
    State(state): State<AppState>,
    Json(body): Json<CueBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .cue_id
        .ok_or_else(|| VediaError::new("not_found", "缺少字幕"))?;
    require(&mut session)?.update_cue(&id, body.start_us, body.end_us, body.text)?;
    Ok(Json(view(&session, None)))
}

async fn delete_cue(
    State(state): State<AppState>,
    Json(body): Json<CueBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    let id = body
        .cue_id
        .ok_or_else(|| VediaError::new("not_found", "缺少字幕"))?;
    require(&mut session)?.delete_cue(&id)?;
    Ok(Json(view(&session, None)))
}

async fn download_srt(State(state): State<AppState>) -> Result<Response, ApiError> {
    let session = lock(&state)?;
    let editor = session
        .editor
        .as_ref()
        .ok_or_else(|| VediaError::new("no_project", "还没有打开项目"))?;
    let text = editor.export_srt()?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-subrip; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"subtitles.srt\"",
            ),
        ],
        text,
    )
        .into_response())
}

#[derive(Deserialize)]
struct SettingsBody {
    aspect: Option<String>,
    fps: Option<String>,
}

async fn update_settings(
    State(state): State<AppState>,
    Json(body): Json<SettingsBody>,
) -> Result<Json<Value>, ApiError> {
    let mut session = lock(&state)?;
    require(&mut session)?.update_settings(body.aspect.as_deref(), body.fps.as_deref())?;
    Ok(Json(view(
        &session,
        Some("画幅和帧率已保存，下次导出时使用。".into()),
    )))
}

async fn media_file(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    let path = {
        let session = match lock(&state) {
            Ok(session) => session,
            Err(err) => return err.into_response(),
        };
        let Some(editor) = &session.editor else {
            return ApiError(VediaError::new("no_project", "还没有打开项目")).into_response();
        };
        let Ok(asset) = editor.project.asset(&id) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Ok(rel) = safe_relative(&asset.relative_path) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let full = editor.dir.join(rel);
        if !inside(&editor.dir, &full) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        full
    };
    serve_path(path, request).await
}

async fn strip_frame(
    State(state): State<AppState>,
    Path((id, index)): Path<(String, String)>,
    request: Request,
) -> Response {
    let index: u32 = match index.parse() {
        Ok(index) => index,
        Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    let path = {
        let session = match lock(&state) {
            Ok(session) => session,
            Err(err) => return err.into_response(),
        };
        let Some(editor) = &session.editor else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if editor.project.asset(&id).is_err() {
            return StatusCode::NOT_FOUND.into_response();
        }
        let full = editor
            .dir
            .join("cache/strips")
            .join(&id)
            .join(format!("{index:03}.jpg"));
        if !inside(&editor.dir.join("cache/strips"), &full) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        full
    };
    serve_path(path, request).await
}

async fn derived_file(
    State(state): State<AppState>,
    Path((id, kind)): Path<(String, String)>,
    request: Request,
) -> Response {
    let path = {
        let session = match lock(&state) {
            Ok(session) => session,
            Err(err) => return err.into_response(),
        };
        let Some(editor) = &session.editor else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Ok(asset) = editor.project.asset(&id) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let rel = match kind.as_str() {
            "thumb" => asset.derived.thumbnail.as_deref(),
            "wave" => asset.derived.waveform.as_deref(),
            "proxy" => asset.derived.proxy.as_deref(),
            _ => None,
        };
        let Some(rel) = rel else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Ok(rel) = safe_relative(rel) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let full = editor.dir.join(rel);
        if !inside(&editor.dir, &full) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        full
    };
    serve_path(path, request).await
}

#[derive(Deserialize)]
struct FrameQuery {
    us: i64,
}

async fn preview_frame(State(state): State<AppState>, Query(query): Query<FrameQuery>) -> Response {
    let (project, dir, token) = {
        let session = match lock(&state) {
            Ok(session) => session,
            Err(err) => return err.into_response(),
        };
        let Some(editor) = &session.editor else {
            return ApiError(VediaError::new("no_project", "还没有打开项目")).into_response();
        };
        let token: String = editor
            .project
            .updated_at
            .chars()
            .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
            .collect();
        (editor.project.clone(), editor.dir.clone(), token)
    };
    let us = query.us.max(0);
    let quant = (us / 100_000) * 100_000;
    let (width, height) = preview::scrub_pixels(project.settings.width, project.settings.height);
    let dest = dir
        .join("cache/frames")
        .join(format!("{token}_{quant}_{width}x{height}.jpg"));
    if !dest.is_file() {
        let project2 = project.clone();
        let dir2 = dir.clone();
        let dest2 = dest.clone();
        let generated =
            tokio::task::spawn_blocking(move || preview::write_scrub_frame(&project2, &dir2, us, &dest2))
                .await;
        if let Ok(Err(err)) = generated {
            return ApiError(err).into_response();
        }
        if generated.is_err() {
            return ApiError(VediaError::new("preview_failed", "抽帧任务失败")).into_response();
        }
    }
    serve_path(dest, Request::new(Body::empty())).await
}

#[derive(Deserialize)]
struct ExportBody {
    file_name: Option<String>,
}

async fn start_export(
    State(state): State<AppState>,
    Json(body): Json<ExportBody>,
) -> Result<Json<Value>, ApiError> {
    let name = sanitize_export_name(body.file_name.as_deref().unwrap_or("export.mp4"))?;
    let (project, dir, runtime) = {
        let mut session = lock(&state)?;
        if session.export_running {
            return Err(VediaError::new("export_failed", "已经有一个导出在进行").into());
        }
        let (project, dir) = {
            let editor = session
                .editor
                .as_ref()
                .ok_or_else(|| VediaError::new("no_project", "还没有打开项目"))?;
            (editor.project.clone(), editor.dir.clone())
        };
        session.export_running = true;
        session.export_error = None;
        session.export_output = None;
        session.export_message = "正在导出".into();
        session.export_progress.store(0, Ordering::Relaxed);
        session.export_cancel.store(false, Ordering::Relaxed);
        (
            project,
            dir,
            ExportRuntime {
                cancel: Arc::clone(&session.export_cancel),
                pid: Arc::clone(&session.export_pid),
                progress: Arc::clone(&session.export_progress),
            },
        )
    };
    let output = dir.join("export").join(&name);
    let state2 = state.clone();
    let output_name = name.clone();
    tokio::spawn(async move {
        let result = tokio::task::spawn_blocking(move || {
            export::export_project(&project, &dir, &output, Some(&runtime))
        })
        .await;
        if let Ok(mut session) = state2.session.lock() {
            session.export_running = false;
            match result {
                Ok(Ok(report)) => {
                    session.export_progress.store(1000, Ordering::Relaxed);
                    session.export_output = Some(output_name);
                    session.export_error = None;
                    session.export_message = format!(
                        "已导出 {}（编码器 {}）",
                        report
                            .output_path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("export.mp4"),
                        report.video_encoder
                    );
                }
                Ok(Err(err)) => {
                    session.export_error = Some(err.message);
                    session.export_message = "导出失败".into();
                }
                Err(err) => {
                    session.export_error = Some(err.to_string());
                    session.export_message = "导出失败".into();
                }
            }
        }
    });
    let session = lock(&state)?;
    Ok(Json(view(&session, Some("开始导出".into()))))
}

async fn export_status(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let session = lock(&state)?;
    let value = view(&session, None);
    Ok(Json(value["export"].clone()))
}

async fn cancel_export(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let session = lock(&state)?;
    session.export_cancel.store(true, Ordering::Relaxed);
    let pid = session.export_pid.load(Ordering::Relaxed);
    if pid > 0 {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
    Ok(Json(view(&session, Some("已请求取消导出".into()))))
}

async fn download_export(
    State(state): State<AppState>,
    Path(name): Path<String>,
    request: Request,
) -> Response {
    let path = {
        let session = match lock(&state) {
            Ok(session) => session,
            Err(err) => return err.into_response(),
        };
        let Some(editor) = &session.editor else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Ok(name) = sanitize_export_name(&name) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let full = editor.dir.join("export").join(name);
        if !inside(&editor.dir.join("export"), &full) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        full
    };
    serve_path(path, request).await
}

fn sanitize_export_name(name: &str) -> Result<String, VediaError> {
    let name = name.trim();
    if name.is_empty() {
        return Ok("export.mp4".into());
    }
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err(VediaError::new("invalid_name", "导出文件名不能包含路径"));
    }
    if !name.to_ascii_lowercase().ends_with(".mp4") {
        return Err(VediaError::new("invalid_name", "导出文件必须以 .mp4 结尾"));
    }
    Ok(name.to_string())
}

fn inside(root: &FsPath, file: &FsPath) -> bool {
    let root_can = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    match file.canonicalize() {
        Ok(file) => file.starts_with(&root_can),
        Err(_) => file.starts_with(root) || file.starts_with(&root_can),
    }
}

#[cfg(test)]
mod tests {
    use super::worker_spawn_count;

    #[test]
    fn derive_and_import_each_take_two_slots() {
        assert_eq!(worker_spawn_count(0, 2, 5), 2);
        assert_eq!(worker_spawn_count(1, 2, 4), 1);
        assert_eq!(worker_spawn_count(2, 2, 4), 0);
        assert_eq!(worker_spawn_count(0, 2, 1), 1);
    }

    fn queued(id: &str) -> super::DeriveJob {
        super::DeriveJob {
            asset_id: id.into(),
            name: id.into(),
            stage: "queued".into(),
            progress: 0.0,
            error: None,
        }
    }

    #[test]
    fn derive_prefers_a_strip_on_the_timeline_over_an_earlier_library_job() {
        let jobs = vec![queued("library"), queued("timeline"), queued("focus")];
        let timeline = vec!["timeline".into(), "focus".into()];
        let waiters = vec!["focus".into(), "timeline".into()];
        let index = super::next_derive_index(&jobs, Some("focus"), &timeline, &waiters).unwrap();
        assert_eq!(jobs[index].asset_id, "focus");
        let index = super::next_derive_index(&jobs, None, &["timeline".into()], &["timeline".into()]).unwrap();
        assert_eq!(jobs[index].asset_id, "timeline");
        let index = super::next_derive_index(&jobs, None, &["timeline".into()], &[]).unwrap();
        assert_eq!(jobs[index].asset_id, "timeline");
        assert!(super::pause_proxy("timeline", &waiters));
        assert!(!super::pause_proxy("timeline", &["timeline".into()]));
        assert!(!super::pause_proxy("library", &waiters));
    }
}

async fn serve_path(path: PathBuf, request: Request) -> Response {
    if !path.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match ServeFile::new(path).oneshot(request).await {
        Ok(response) => response.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
