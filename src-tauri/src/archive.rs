//! Consolidate media into a fresh directory. The project is data supplied by
//! the user, not an authorization to read arbitrary source or cache paths.
pub mod browser;

use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::relink::{hidden, is_media, link};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub source: String,
    pub relative: String,
    pub bytes: u64,
    pub reason: Option<String>,
    pub stamp: String,
    pub references: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArchivePlan {
    pub folder: PathBuf,
    pub entries: Vec<Entry>,
    pub bytes: u64,
    pub available: Option<u64>,
    pub unused: usize,
}

#[derive(Serialize)]
pub struct Progress {
    pub bytes: u64,
    pub completed: usize,
    pub name: String,
}

struct Prepared {
    plan: ArchivePlan,
    document: Vec<u8>,
}

fn invalid(message: impl Into<String>) -> VediaError {
    VediaError::new("invalid_archive", message)
}

fn changed() -> VediaError {
    VediaError::new("archive_changed", "素材或目标路径发生了变化，请重新预检。")
}

fn portable_name(text: &str) -> String {
    let mut name = String::new();
    for c in text.chars() {
        if name.len() + c.len_utf8() > 112 {
            break;
        }
        if c.is_control() || "<>:\"/\\|?*".contains(c) {
            name.push('_');
        } else {
            name.push(c);
        }
    }
    let name = name.trim_matches(['.', ' ']);
    if name.is_empty() {
        return "未命名".to_owned();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4
    {
        format!("_{name}")
    } else {
        name.to_owned()
    }
}

fn file_name(asset: &Asset) -> String {
    let file = asset
        .source_path
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(&asset.file_name);
    if let Some((stem, ext)) = file.rsplit_once('.') {
        if ext.len() <= 10 && !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return format!("{}.{}", portable_name(stem), ext);
        }
    }
    portable_name(file)
}

fn destination(parent: &Path, project_name: &str, suffix: &str) -> Result<PathBuf, VediaError> {
    let stem = format!("Vedia - {}", portable_name(project_name));
    for n in 1..=10000 {
        let name = if n == 1 {
            stem.clone()
        } else {
            format!("{stem} ({n})")
        };
        let path = parent.join(format!("{name}{suffix}"));
        match fs::symlink_metadata(&path) {
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(path),
            Err(e) => return Err(VediaError::io("检查目标目录", e)),
        }
    }
    Err(invalid("目标目录中有过多同名工程，请更换目录。"))
}

// Archive preflight and staged MP4 renders share the same volume check.
#[cfg(unix)]
pub(crate) fn available_bytes(parent: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(parent.as_os_str().as_bytes()).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is a live NUL-terminated string and the kernel initializes
    // the caller-owned statvfs structure on success.
    if unsafe { libc::statvfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return None;
    }
    let info = unsafe { info.assume_init() };
    (info.f_bavail as u64).checked_mul(info.f_frsize as u64)
}

#[cfg(windows)]
pub(crate) fn available_bytes(parent: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let path: Vec<_> = parent.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    // SAFETY: The optional outputs may be null. The other two pointers live
    // through this synchronous call and the UTF-16 path is terminated.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn available_bytes(_: &Path) -> Option<u64> {
    None
}

fn references(project: &Project) -> HashSet<&str> {
    let mut ids = HashSet::new();
    for ep in &project.episodes {
        let live = (&ep.scenes, &ep.bgm_clips);
        for (scenes, music) in
            std::iter::once(live).chain(ep.cuts.iter().map(|c| (&c.scenes, &c.bgm_clips)))
        {
            for shot in scenes.iter().flat_map(|s| &s.shots) {
                ids.extend(
                    shot.picture_takes
                        .iter()
                        .chain(&shot.voice_takes)
                        .map(|t| t.asset_id.as_str()),
                );
            }
            ids.extend(music.iter().map(|c| c.asset_id.as_str()));
        }
    }
    ids
}

fn actual_dir(path: &Path) -> Result<PathBuf, VediaError> {
    // On Unix, symlink_metadata("alias/") follows the final link. Check
    // the selected directory itself even if a picker appended "/" or "/.".
    let path: PathBuf = path.components().collect();
    let meta = fs::symlink_metadata(&path).map_err(|e| VediaError::io("读取已选目录", e))?;
    if !path.is_absolute() || !meta.is_dir() || link(&meta) {
        return Err(invalid("请选择实际目录，不能使用符号链接。"));
    }
    path.canonicalize()
        .map_err(|e| VediaError::io("定位已选目录", e))
}

fn stamp(meta: &Metadata) -> String {
    let stamp = format!("{}:{:?}", meta.len(), meta.modified().ok());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{stamp}:{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        )
    }
    #[cfg(not(unix))]
    {
        stamp
    }
}

struct SourceRoot {
    selected: PathBuf,
    canonical: PathBuf,
}

// Do not even stat an arbitrary source before validating the lexical prefix.
// Check each descendant separately to keep links and hidden items out.
fn inspect(path: &Path, roots: &[SourceRoot]) -> Result<Metadata, &'static str> {
    if !path.is_absolute() || !is_media(path) {
        return Err("路径或媒体格式不受支持");
    }
    let root = roots
        .iter()
        .find(|r| path.starts_with(&r.selected))
        .ok_or("在已选来源目录之外")?;
    let tail = path
        .strip_prefix(&root.selected)
        .map_err(|_| "不在来源目录中")?;
    let mut here = root.selected.clone();
    let mut result = None;
    for component in tail.components() {
        let Component::Normal(name) = component else {
            return Err("路径中含有上级目录");
        };
        if name.to_string_lossy().contains(':') {
            return Err("不支持的文件名");
        }
        here.push(name);
        let meta = fs::symlink_metadata(&here).map_err(|_| "找不到文件或无权访问")?;
        if link(&meta) || hidden(&here, &meta) {
            return Err("隐藏项或符号链接");
        }
        result = Some(meta);
    }
    let meta = result.filter(|m| m.is_file()).ok_or("不是普通媒体文件")?;
    let resolved = here.canonicalize().map_err(|_| "无法定位文件")?;
    if !resolved.starts_with(&root.canonical) {
        return Err("实际文件在已选来源目录之外");
    }
    Ok(meta)
}

fn source_roots(folders: &[PathBuf]) -> Result<Vec<SourceRoot>, VediaError> {
    let mut roots = folders
        .iter()
        .map(|path| {
            Ok(SourceRoot {
                canonical: actual_dir(path)?,
                selected: path.clone(),
            })
        })
        .collect::<Result<Vec<_>, VediaError>>()?;
    roots.sort_by_key(|r| std::cmp::Reverse(r.selected.components().count()));
    Ok(roots)
}

fn prepare(project: &Project, roots: &[SourceRoot], parent: &Path) -> Result<Prepared, VediaError> {
    actual_dir(parent)?;
    let folder = destination(parent, &project.name, "")?;
    let referenced = references(project);
    let mut portable = project.clone();
    portable
        .assets
        .retain(|a| referenced.contains(a.id.as_str()));
    let unique: HashSet<_> = portable.assets.iter().map(|a| a.id.as_str()).collect();
    if unique.len() != portable.assets.len() || unique != referenced {
        return Err(invalid("存在缺失或重复的素材编号，请先修复工程引用。"));
    }
    let unused = project.assets.len() - portable.assets.len();
    let mut entries: Vec<Entry> = Vec::new();
    let mut by_path = HashMap::<PathBuf, usize>::new();
    let mut bytes = 0u64;
    for asset in &mut portable.assets {
        let path = PathBuf::from(&asset.source_path);
        let index = if let Some(&existing) = by_path.get(&path) {
            existing
        } else {
            let index = entries.len();
            let (length, stamp, reason) = match inspect(&path, roots) {
                Ok(meta) => (meta.len(), stamp(&meta), None),
                Err(reason) => (0, String::new(), Some(reason.to_owned())),
            };
            let relative = format!("media/{:06}/{}", index + 1, file_name(asset));
            bytes = bytes
                .checked_add(length)
                .ok_or_else(|| invalid("素材总量过大。"))?;
            entries.push(Entry {
                source: asset.source_path.clone(),
                relative,
                bytes: length,
                stamp,
                reason,
                references: 0,
            });
            by_path.insert(path, index);
            index
        };
        let entry = &mut entries[index];
        entry.references += 1;
        asset.source_path = entry.relative.clone();
        // Cache locations supplied by a project are never read or copied.
        asset.thumbnail_path = (asset.kind == AssetKind::Image && entry.reason.is_none())
            .then(|| entry.relative.clone());
    }
    portable.updated_at = crate::timeutil::now_iso();
    let document = serde_json::to_vec_pretty(&portable)
        .map_err(|e| invalid(format!("无法序列化工程，{e}")))?;
    bytes = bytes
        .checked_add(document.len() as u64)
        .ok_or_else(|| invalid("工程总量过大。"))?;
    Ok(Prepared {
        plan: ArchivePlan {
            folder,
            entries,
            bytes,
            unused,
            available: available_bytes(parent),
        },
        document,
    })
}

pub fn plan(
    project: &Project,
    folders: &[PathBuf],
    parent: &Path,
) -> Result<ArchivePlan, VediaError> {
    Ok(prepare(project, &source_roots(folders)?, parent)?.plan)
}

// Roll back only paths created by this operation, deepest first. In
// particular, never recursively remove an externally populated directory.
#[derive(Default)]
struct Created {
    paths: Vec<(PathBuf, bool)>,
}

impl Created {
    fn directory(&mut self, path: &Path) -> Result<(), VediaError> {
        fs::create_dir(path).map_err(|e| VediaError::io("新建便携目录", e))?;
        self.paths.push((path.to_path_buf(), true));
        Ok(())
    }

    fn file(&mut self, path: &Path) -> Result<File, VediaError> {
        let file = File::create_new(path).map_err(|e| VediaError::io("创建便携工程文件", e))?;
        self.paths.push((path.to_path_buf(), false));
        Ok(file)
    }
}

impl Drop for Created {
    fn drop(&mut self) {
        for (path, directory) in self.paths.iter().rev() {
            if *directory {
                let _ = fs::remove_dir(path);
            } else {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn cancelled(flag: &AtomicBool) -> Result<(), VediaError> {
    if flag.load(Ordering::Acquire) {
        Err(VediaError::new("cancelled", "已取消整理，原工程保持不变。"))
    } else {
        Ok(())
    }
}

fn open_source(entry: &Entry, roots: &[SourceRoot]) -> Result<File, VediaError> {
    let path = Path::new(&entry.source);
    let meta = inspect(path, roots).map_err(|_| changed())?;
    if stamp(&meta) != entry.stamp {
        return Err(changed());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options
        .open(path)
        .map_err(|e| VediaError::io("打开原素材", e))?;
    let opened = file.metadata().map_err(|_| changed())?;
    if !opened.is_file() || stamp(&opened) != entry.stamp {
        return Err(changed());
    }
    Ok(file)
}

pub fn write(
    project: &Project,
    folders: &[PathBuf],
    parent: &Path,
    reviewed: &ArchivePlan,
    allow_offline: bool,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<PathBuf, VediaError> {
    cancelled(cancel)?;
    let roots = source_roots(folders)?;
    // Regenerate every path from the project and chosen directories. The
    // reviewed document is used only to detect changes, never to open files.
    let Prepared { plan, document } = prepare(project, &roots, parent)?;
    if plan.entries != reviewed.entries
        || plan.folder != reviewed.folder
        || plan.bytes != reviewed.bytes
    {
        return Err(changed());
    }
    if !allow_offline && plan.entries.iter().any(|entry| entry.reason.is_some()) {
        return Err(invalid("仍有离线素材，请调整来源或明确允许保留离线引用。"));
    }
    if plan.available.is_some_and(|n| n < plan.bytes) {
        return Err(VediaError::new(
            "no_space",
            "目标目录可用空间不足，请更换目标目录。",
        ));
    }
    cancelled(cancel)?;
    let mut created = Created::default();
    created.directory(&plan.folder)?;
    created.directory(&plan.folder.join("media"))?;
    let mut buffer = vec![0u8; 2 * 1024 * 1024];
    let mut bytes = 0u64;
    let mut completed = 0;
    let mut last_update = std::time::Instant::now();
    for entry in plan.entries.iter().filter(|e| e.reason.is_none()) {
        cancelled(cancel)?;
        let mut source = open_source(entry, &roots)?;
        let target = plan.folder.join(&entry.relative);
        created.directory(target.parent().ok_or_else(changed)?)?;
        let mut out = created.file(&target)?;
        let mut remaining = entry.bytes;
        while remaining != 0 {
            cancelled(cancel)?;
            let n = remaining.min(buffer.len() as u64) as usize;
            source
                .read_exact(&mut buffer[..n])
                .map_err(|e| VediaError::io("读取素材", e))?;
            out.write_all(&buffer[..n])
                .map_err(|e| VediaError::io("写入素材副本", e))?;
            remaining -= n as u64;
            bytes += n as u64;
            if last_update.elapsed().as_millis() >= 100 || remaining == 0 {
                progress(Progress {
                    bytes,
                    completed,
                    name: entry.relative.clone(),
                });
                last_update = std::time::Instant::now();
            }
        }
        cancelled(cancel)?;
        out.sync_all()
            .map_err(|e| VediaError::io("保存素材副本", e))?;
        if stamp(&source.metadata().map_err(|_| changed())?) != entry.stamp {
            return Err(changed());
        }
        completed += 1;
    }
    cancelled(cancel)?;
    let output = plan.folder.join("project.vedia.json");
    let mut file = created.file(&output)?;
    file.write_all(&document)
        .and_then(|_| file.sync_all())
        .map_err(|e| VediaError::io("保存便携工程", e))?;
    cancelled(cancel)?;
    created.paths.clear();
    progress(Progress {
        bytes: plan.bytes,
        completed,
        name: "project.vedia.json".into(),
    });
    Ok(output)
}

#[cfg(feature = "desktop")]
use std::sync::{Arc, Mutex};

#[cfg(feature = "desktop")]
#[derive(Default)]
pub struct ArchiveJobs(Mutex<Option<(String, Arc<AtomicBool>)>>);

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn plan_archive(
    project: Project,
    folders: Vec<PathBuf>,
    parent: PathBuf,
) -> Result<ArchivePlan, VediaError> {
    tauri::async_runtime::spawn_blocking(move || plan(&project, &folders, &parent))
        .await
        .map_err(|e| invalid(e.to_string()))?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn cancel_archive(
    jobs: tauri::State<'_, ArchiveJobs>,
    job_id: String,
) -> Result<(), VediaError> {
    let active = jobs.0.lock().map_err(|_| invalid("无法读取整理任务。"))?;
    if let Some((id, flag)) = active.as_ref() {
        if *id == job_id {
            flag.store(true, Ordering::Release);
        }
    }
    Ok(())
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn write_archive(
    project: Project,
    folders: Vec<PathBuf>,
    parent: PathBuf,
    reviewed: ArchivePlan,
    allow_offline: bool,
    job_id: String,
    progress: tauri::ipc::Channel<Progress>,
    jobs: tauri::State<'_, ArchiveJobs>,
) -> Result<PathBuf, VediaError> {
    jobs.run(job_id, move |flag| {
        write(
            &project,
            &folders,
            &parent,
            &reviewed,
            allow_offline,
            flag,
            |event| {
                let _ = progress.send(event);
            },
        )
    })
    .await
}

// Share one cancellable job slot across folder and browser transfers.
#[cfg(feature = "desktop")]
impl ArchiveJobs {
    async fn run<T: Send + 'static>(
        &self,
        job_id: String,
        task: impl FnOnce(&AtomicBool) -> Result<T, VediaError> + Send + 'static,
    ) -> Result<T, VediaError> {
        let flag = Arc::new(AtomicBool::new(false));
        {
            let mut active = self.0.lock().map_err(|_| invalid("无法读取整理任务。"))?;
            if active.is_some() {
                return Err(invalid("已有整理任务正在运行。"));
            }
            *active = Some((job_id, flag.clone()));
        }
        let result = tauri::async_runtime::spawn_blocking(move || task(&flag)).await;
        if let Ok(mut active) = self.0.lock() {
            *active = None;
        }
        result.map_err(|e| invalid(e.to_string()))?
    }
}
