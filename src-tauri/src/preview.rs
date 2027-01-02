//! Local, disposable playback copies. The project and all exporters continue
//! to refer to the original; no cache paths are written into a project.
use crate::{
    error::VediaError,
    jobs::History,
    media::{
        geometry, infer_kind, inspect_mp4, proxy_audio_filter, resolve_binary, run_encoder,
        source_stamp, with_encoder, H264Encoder,
    },
    model::AssetKind,
    relink::{is_media, link},
    timeutil::new_id,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant, SystemTime},
};

const LIMIT_BYTES: u64 = 256 * 1024 * 1024;
const LIMIT_FILES: usize = 32;
const LONG_EDGE: u32 = 960;

#[derive(Debug, Serialize)]
pub struct PreviewProxy {
    pub source_path: PathBuf,
    pub preview_path: PathBuf,
    pub reused: bool,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct PreviewCacheStatus {
    pub files: usize,
    pub bytes: u64,
    pub limit_bytes: u64,
    pub limit_files: usize,
}

fn cache_error() -> VediaError {
    VediaError::new(
        "preview_cache",
        "无法读写预览缓存。请检查可用空间和文件夹权限。",
    )
}

fn too_large() -> VediaError {
    VediaError::new(
        "preview_large",
        "这段视频超出预览缓存容量，请使用原片播放。",
    )
}

fn failed() -> VediaError {
    VediaError::new(
        "preview_failed",
        "无法生成轻量预览。请检查原片是否完整，再试一次。",
    )
}

fn busy() -> VediaError {
    VediaError::new("preview_busy", "正在处理其他预览任务，请稍后重试。")
}

// Only explicit local video files. The demuxer whitelist below also rejects
// remote references and playlists disguised as video files.
fn source_key(path: &Path) -> Result<u64, VediaError> {
    if !path.is_absolute() || !is_media(path) || infer_kind(path) != AssetKind::Video {
        return Err(VediaError::new(
            "preview_unsupported",
            "请选择本机的视频文件。",
        ));
    }
    let missing = || VediaError::new("file_not_found", "找不到原片，请在素材管理中重新连接。");
    let meta = path.metadata().map_err(|_| missing())?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(failed());
    }
    // Include the pixel and audio timing profile revision. Older files stay eligible
    // for normal eviction but cannot be returned for a new request.
    const PROFILE: u64 = u64::from_be_bytes(*b"square03");
    source_stamp(path, &meta)
        .map(|stamp| stamp ^ PROFILE)
        .map_err(|_| missing())
}

struct Entry {
    path: PathBuf,
    key: u64,
    expected_bytes: u64,
    bytes: u64,
    modified: SystemTime,
}

// A fresh URL for each encode avoids serving a previously failed movie from
// the WebView cache. The recorded length lets us detect truncated cache hits.
fn parse_entry(name: &str) -> Option<(u64, u64)> {
    let stem = name.strip_prefix("vedia-v1-")?.strip_suffix(".mp4")?;
    let (key, rest) = stem.split_once('-')?;
    let (bytes, id) = rest.split_once('-')?;
    if key.len() != 16 || uuid::Uuid::parse_str(id).is_err() {
        return None;
    }
    Some((u64::from_str_radix(key, 16).ok()?, bytes.parse().ok()?))
}

fn entries(dir: &Path, clean_stale: bool) -> Result<Vec<Entry>, VediaError> {
    if !dir.is_absolute() {
        return Err(cache_error());
    }
    match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Ok(meta) if meta.is_dir() && !link(&meta) => {}
        _ => return Err(cache_error()),
    }
    let mut files = Vec::new();
    for item in fs::read_dir(dir).map_err(|_| cache_error())? {
        let item = item.map_err(|_| cache_error())?;
        let path = item.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let meta = match item.metadata() {
            // The status command can overlap an atomic publish or eviction.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(cache_error()),
            Ok(meta) => meta,
        };
        if !meta.is_file() || link(&meta) {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some((key, expected_bytes)) = parse_entry(name) {
            files.push(Entry {
                path,
                key,
                expected_bytes,
                bytes: meta.len(),
                modified,
            });
        } else if clean_stale
            && name
                .strip_prefix(".vedia-building-")
                .and_then(|s| s.strip_suffix(".mp4"))
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            && modified
                .elapsed()
                .is_ok_and(|age| age > Duration::from_secs(86_400))
        {
            // A previous process may have quit without running its Drop guard.
            let _ = fs::remove_file(path);
        }
    }
    Ok(files)
}

pub fn cache_status(dir: &Path) -> Result<PreviewCacheStatus, VediaError> {
    let files = entries(dir, false)?;
    Ok(PreviewCacheStatus {
        files: files.len(),
        bytes: files.iter().map(|f| f.bytes).sum(),
        limit_bytes: LIMIT_BYTES,
        limit_files: LIMIT_FILES,
    })
}

// Reserve the new movie's place before publishing it. Never evict a freshly
// created over-budget entry and return a path to a file that no longer exists.
fn reserve(dir: &Path, key: u64, bytes: u64) -> Result<(), VediaError> {
    let budget = LIMIT_BYTES.checked_sub(bytes).ok_or_else(too_large)?;
    let mut files = entries(dir, true)?;
    let mut total: u64 = files.iter().map(|f| f.bytes).sum();
    let mut count = files.len();
    let keep = |f: &Entry| f.key != key && f.bytes == f.expected_bytes;
    files.sort_by_key(|f| (keep(f), f.modified));
    for file in files {
        if keep(&file) && total <= budget && count < LIMIT_FILES {
            break;
        }
        fs::remove_file(file.path).map_err(|_| cache_error())?;
        total -= file.bytes;
        count -= 1;
    }
    Ok(())
}

struct Staged(PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn encode(
    source: &Path,
    stage: &Path,
    audio: Option<&str>,
    cancel: &AtomicBool,
) -> Result<(), VediaError> {
    let ffmpeg = resolve_binary("ffmpeg")
        .ok_or_else(|| VediaError::new("ffmpeg_missing", "找不到预览工具，请检查桌面版安装。"))?;
    with_encoder(&ffmpeg, stage, |encoder| {
        check_cancel(cancel)?;
        encode_once(&ffmpeg, encoder, source, stage, audio, cancel)
    })
    .map(|_| ())
    .map_err(|error| {
        if error.code == "cancelled" || error.code.starts_with("preview_") {
            error
        } else {
            failed()
        }
    })
}

fn encode_once(
    ffmpeg: &Path,
    encoder: H264Encoder,
    source: &Path,
    stage: &Path,
    audio: Option<&str>,
    cancel: &AtomicBool,
) -> Result<(), VediaError> {
    let scale = format!("{},format=yuv420p", geometry::preview(LONG_EDGE));
    // Keep the source presentation clock, including VFR and leading audio.
    // Short GOPs and no reordered frames make individual seeks inexpensive.
    let mut args = vec![
        "-nostdin",
        "-v",
        "error",
        "-n",
        "-xerror",
        "-threads",
        "2",
        "-filter_threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,matroska,webm,avi",
        "-i",
        source.to_str().ok_or_else(failed)?,
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-vf",
        &scale,
        "-fps_mode:v",
        "passthrough",
        "-enc_time_base:v",
        "-1",
        "-c:v",
        encoder.name(),
        "-g:v",
        "12",
        "-bf:v",
        "0",
    ];
    if encoder != H264Encoder::X264 {
        args.extend_from_slice(encoder.acceleration());
        args.extend(["-b:v", "1600k"]);
    } else {
        args.extend(["-threads:v", "2", "-preset", "veryfast", "-crf", "24"]);
    }
    if let Some(filter) = audio {
        args.extend(["-af", filter]);
    }
    args.extend([
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-b:a",
        "128k",
        // Preserve sub-millisecond edit-list offsets on the sample clock.
        "-movie_timescale",
        "48000",
        "-movflags",
        "+faststart",
        "-abort_on",
        "empty_output_stream",
        stage.to_str().ok_or_else(cache_error)?,
    ]);
    let args: Vec<_> = args.into_iter().map(str::to_owned).collect();
    let mut last_growth = Instant::now();
    let mut size = 0;
    let check = || {
        check_cancel(cancel)?;
        let current = stage.metadata().map_or(0, |meta| meta.len());
        if current > LIMIT_BYTES {
            return Err(too_large());
        }
        if size != current {
            size = current;
            last_growth = Instant::now();
        } else if last_growth.elapsed() > Duration::from_secs(120) {
            return Err(VediaError::new(
                "preview_stalled",
                "预览生成已停止，请检查原片后重试。",
            ));
        }
        Ok(())
    };
    run_encoder(ffmpeg, &args, None, 0, check, &|_| {})
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), VediaError> {
    if cancel.load(Ordering::Acquire) {
        return Err(VediaError::new("cancelled", "已取消生成轻量预览。"));
    }
    Ok(())
}

fn valid_proxy(path: &Path) -> bool {
    inspect_mp4(path).is_ok_and(|video| {
        [video.width, video.height]
            .into_iter()
            .all(|n| n > 0 && n <= LONG_EDGE && n % 2 == 0)
    })
}

// Registration precedes spawn_blocking so a quick cut can cancel a queued
// transcode. Only the writer gate is held while FFmpeg is running.
#[derive(Clone, Default)]
pub struct PreviewJobs(Arc<Pool>);

#[derive(Default)]
struct Pool {
    ready: Condvar,
    active: Mutex<Active>,
}

#[derive(Default)]
struct Active {
    history: History,
    writing: bool,
    clearing: bool,
    flags: HashMap<String, Arc<AtomicBool>>,
}

// Do not leave a cancelled request blocking a worker (or occupying one of
// the 16 slots) for the rest of an unrelated, possibly very long render.
struct Writer<'a>(&'a Pool);

impl Pool {
    fn writer(&self, cancel: &AtomicBool) -> Result<Writer<'_>, VediaError> {
        let active = self.active.lock().map_err(|_| busy())?;
        let mut active = self
            .ready
            .wait_while(active, |a| a.writing && !cancel.load(Ordering::Acquire))
            .map_err(|_| busy())?;
        check_cancel(cancel)?;
        active.writing = true;
        Ok(Writer(self))
    }
}

impl Drop for Writer<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            active.writing = false;
            self.0.ready.notify_all();
        }
    }
}

pub struct PreviewTask {
    jobs: PreviewJobs,
    id: String,
    cancel: Arc<AtomicBool>,
}

impl PreviewJobs {
    pub fn begin(&self, id: String) -> Result<PreviewTask, VediaError> {
        let mut active = self.0.active.lock().map_err(|_| busy())?;
        if active.history.cancelled_early(&id) {
            return Err(VediaError::new("cancelled", "已取消生成轻量预览。"));
        }
        if active.clearing || active.flags.contains_key(&id) || active.flags.len() >= 16 {
            return Err(busy());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        active.flags.insert(id.clone(), cancel.clone());
        Ok(PreviewTask {
            jobs: self.clone(),
            id,
            cancel,
        })
    }

    pub fn cancel(&self, id: &str) -> Result<(), VediaError> {
        let mut active = self.0.active.lock().map_err(|_| busy())?;
        if let Some(flag) = active.flags.get(id) {
            flag.store(true, Ordering::Release);
            self.0.ready.notify_all();
        } else {
            active.history.cancel_idle(id);
        }
        Ok(())
    }

    pub fn clear(&self, dir: &Path) -> Result<PreviewCacheStatus, VediaError> {
        {
            let mut active = self.0.active.lock().map_err(|_| busy())?;
            if active.clearing {
                return Err(busy());
            }
            active.clearing = true;
            for flag in active.flags.values() {
                flag.store(true, Ordering::Release);
            }
            self.0.ready.notify_all();
        }
        let result = (|| {
            let _writer = self.0.writer(&AtomicBool::new(false))?;
            for file in entries(dir, true)? {
                fs::remove_file(file.path).map_err(|_| cache_error())?;
            }
            cache_status(dir)
        })();
        self.0.active.lock().map_err(|_| busy())?.clearing = false;
        result
    }
}

impl Drop for PreviewTask {
    fn drop(&mut self) {
        if let Ok(mut active) = self.jobs.0.active.lock() {
            active.flags.remove(&self.id);
            active.history.finished(&self.id);
        }
    }
}

impl PreviewTask {
    pub fn prepare(
        self,
        source: &Path,
        dir: &Path,
        refresh: bool,
    ) -> Result<PreviewProxy, VediaError> {
        let _writer = self.jobs.0.writer(&self.cancel)?;
        let key = source_key(source)?;
        let check_source = || {
            check_cancel(&self.cancel)?;
            if source_key(source)? != key {
                return Err(VediaError::new(
                    "preview_changed",
                    "原片有变动，请重新生成轻量预览。",
                ));
            }
            Ok(())
        };
        let files = entries(dir, false)?;
        if let Ok(cache) = dir.canonicalize() {
            if source
                .canonicalize()
                .is_ok_and(|path| path.starts_with(cache))
            {
                return Err(VediaError::new(
                    "preview_unsupported",
                    "请选择缓存目录以外的原片。",
                ));
            }
        }
        let ffprobe = resolve_binary("ffprobe").ok_or_else(|| {
            VediaError::new("ffprobe_missing", "找不到预览检查工具，请检查桌面版安装。")
        })?;
        if !refresh {
            if let Some(hit) = files.into_iter().find(|file| {
                file.key == key
                    && file.bytes == file.expected_bytes
                    && file.bytes <= LIMIT_BYTES
                    && valid_proxy(&file.path)
            }) {
                check_source()?;
                // Windows rejects timestamp updates on a read-only handle.
                let _ = fs::OpenOptions::new()
                    .write(true)
                    .open(&hit.path)
                    .and_then(|file| file.set_modified(SystemTime::now()));
                return Ok(PreviewProxy {
                    source_path: source.to_owned(),
                    preview_path: hit.path,
                    bytes: hit.bytes,
                    reused: true,
                });
            }
        }
        fs::create_dir_all(dir).map_err(|_| cache_error())?;
        let id = new_id();
        let stage = Staged(dir.join(format!(".vedia-building-{id}.mp4")));
        let audio = proxy_audio_filter(&ffprobe, source, &self.cancel)?;
        encode(source, &stage.0, audio.as_deref(), &self.cancel)?;
        check_cancel(&self.cancel)?;
        if !valid_proxy(&stage.0) {
            return Err(failed());
        }
        check_source()?;
        let bytes = stage.0.metadata().map_err(|_| cache_error())?.len();
        reserve(dir, key, bytes)?;
        check_cancel(&self.cancel)?;
        let preview_path = dir.join(format!("vedia-v1-{key:016x}-{bytes}-{id}.mp4"));
        fs::rename(&stage.0, &preview_path).map_err(|_| cache_error())?;
        Ok(PreviewProxy {
            source_path: source.to_owned(),
            preview_path,
            bytes,
            reused: false,
        })
    }
}

#[cfg(feature = "desktop")]
fn preview_dir(app: &tauri::AppHandle) -> Result<PathBuf, VediaError> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|_| cache_error())?
        .join("preview"))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn prepare_preview_proxy_cmd(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, PreviewJobs>,
    path: PathBuf,
    job_id: String,
    refresh: bool,
) -> Result<PreviewProxy, VediaError> {
    let dir = preview_dir(&app)?;
    let task = jobs.begin(job_id)?;
    tauri::async_runtime::spawn_blocking(move || task.prepare(&path, &dir, refresh))
        .await
        .map_err(|_| failed())?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn cancel_preview_proxy_cmd(
    jobs: tauri::State<'_, PreviewJobs>,
    job_id: String,
) -> Result<(), VediaError> {
    jobs.cancel(&job_id)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn preview_cache_status_cmd(
    app: tauri::AppHandle,
) -> Result<PreviewCacheStatus, VediaError> {
    let dir = preview_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || cache_status(&dir))
        .await
        .map_err(|_| cache_error())?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn clear_preview_cache_cmd(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, PreviewJobs>,
) -> Result<PreviewCacheStatus, VediaError> {
    let dir = preview_dir(&app)?;
    let jobs = jobs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || jobs.clear(&dir))
        .await
        .map_err(|_| cache_error())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_early_preview_cancel_never_reaches_the_encoder() {
        let jobs = PreviewJobs::default();
        jobs.cancel("pending").unwrap();
        assert_eq!(
            jobs.begin("pending".into()).err().unwrap().code,
            "cancelled"
        );
        assert!(jobs.begin("next".into()).is_ok());
    }

    #[test]
    fn cancelling_a_queued_preview_does_not_wait_for_another_encode() {
        let jobs = PreviewJobs::default();
        let held = jobs.0.writer(&AtomicBool::new(false)).unwrap();
        let request = jobs.begin("next".into()).unwrap();
        let (started, ready) = std::sync::mpsc::channel();
        let (finished, result) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            started.send(()).unwrap();
            let error = request
                .prepare(Path::new("unused"), Path::new("unused"), false)
                .unwrap_err();
            finished.send(error.code).unwrap();
        });
        ready.recv().unwrap();
        jobs.cancel("next").unwrap();
        let cancelled = result.recv_timeout(Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
        assert_eq!(cancelled, "cancelled");
        // The slot must be reusable before dropping a different task.
        jobs.begin("next".into()).unwrap();
        drop(held);
    }

    #[test]
    fn evict_oldest_only_when_the_new_entry_fits() {
        let dir = std::env::temp_dir().join(new_id());
        fs::create_dir(&dir).unwrap();
        let paths: Vec<_> = (0..LIMIT_FILES)
            .map(|i| {
                let path = dir.join(format!("vedia-v1-{i:016x}-3-{}.mp4", new_id()));
                let file = fs::File::create_new(&path).unwrap();
                file.set_len(3).unwrap();
                file.set_modified(
                    SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000 + i as u64),
                )
                .unwrap();
                path
            })
            .collect();
        let key = u64::MAX;
        let error = reserve(&dir, key, LIMIT_BYTES + 1).unwrap_err();
        assert_eq!(error.code, "preview_large");
        assert_eq!(cache_status(&dir).unwrap().files, LIMIT_FILES);
        // The first proxy was most recently played.
        fs::OpenOptions::new()
            .write(true)
            .open(&paths[0])
            .unwrap()
            .set_modified(SystemTime::now())
            .unwrap();
        reserve(&dir, key, 3).unwrap();
        assert!(paths[0].exists() && !paths[1].exists());
        assert_eq!(cache_status(&dir).unwrap().files, LIMIT_FILES - 1);
        reserve(&dir, key, LIMIT_BYTES - 4).unwrap();
        assert_eq!(cache_status(&dir).unwrap().bytes, 3);
        assert!(paths[0].exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
