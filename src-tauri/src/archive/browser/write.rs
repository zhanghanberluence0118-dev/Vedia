use super::{
    cancelled, changed, document, invalid, no_space, paths,
    stage::Stage,
    thumbnail,
    zip::{Budget, Writer},
    ArchivePlan, AssetKind, Job, Progress, Project, VediaError, Written, MANIFEST,
};
use crate::{
    archive::{
        actual_dir, available_bytes, destination, inspect, open_source, references, source_roots,
        stamp, Entry, SourceRoot,
    },
    media::resolve_binary,
};
use std::{
    collections::HashMap,
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

struct Prepared {
    plan: ArchivePlan,
    project: Project,
    // Indices of all records sharing each original, in plan order.
    records: Vec<Vec<usize>>,
    budget: Budget,
}

fn inspect_entry(
    entry: &mut Entry,
    roots: &[SourceRoot],
    kind: AssetKind,
) -> Result<(), &'static str> {
    let path = Path::new(&entry.source);
    let meta = inspect(path, roots)?;
    if paths::kind(&entry.source) != Some(kind) {
        return Err("文件后缀与素材类型不符");
    }
    if meta.len() == 0 {
        return Err("原文件为空");
    }
    entry.bytes = meta.len();
    entry.stamp = stamp(&meta);
    Ok(())
}

fn check_header(entry: &Entry, roots: &[SourceRoot]) -> Result<(), &'static str> {
    let mut file = open_source(entry, roots).map_err(|_| "无法打开原件或文件已发生变化")?;
    let mut data = [0; 16];
    let head = &mut data[..entry.bytes.min(16) as usize];
    file.read_exact(head).map_err(|_| "原件不完整或无法读取")?;
    paths::content(&entry.relative, head).map_err(|_| "内容与类型不符，或浏览器不支持此格式")?;
    Ok(())
}

fn prepare(
    project: &Project,
    roots: &[SourceRoot],
    parent: &Path,
    cancel: &AtomicBool,
) -> Result<Prepared, VediaError> {
    let folder = destination(parent, &paths::stem(&project.name), ".vedia.zip")?;
    let used = references(project);
    let mut copy = project.clone();
    copy.assets.retain(|a| used.contains(a.id.as_str()));
    let unused = project.assets.len() - copy.assets.len();
    crate::project_io::validate_project(&copy)?;
    document::portable(&mut copy, true, cancel)?;
    let mut entries: Vec<Entry> = Vec::new();
    let mut records: Vec<Vec<usize>> = Vec::new();
    let mut indices = HashMap::<PathBuf, usize>::new();
    for (i, asset) in copy.assets.iter_mut().enumerate() {
        cancelled(cancel)?;
        let path = Path::new(&asset.source_path);
        let index = if let Some(&previous) = indices.get(path) {
            if paths::kind(&entries[previous].relative) != Some(asset.kind) {
                return Err(invalid(format!(
                    "第 {} 项素材与另一项引用同一原件，但类型不同。",
                    i + 1
                )));
            }
            previous
        } else {
            let index = entries.len();
            let ext = if paths::kind(&asset.source_path) == Some(asset.kind) {
                path.extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase()
            } else {
                // A missing/conflicting extension will block writing. Keep a
                // safe review name even for a malformed or offline path.
                match asset.kind {
                    AssetKind::Image => "png",
                    AssetKind::Video => "mp4",
                    AssetKind::Audio => "wav",
                }
                .to_owned()
            };
            let relative = paths::media(index + 1, &asset.file_name, &ext);
            paths::checked_key(&relative)?;
            let mut entry = Entry {
                source: asset.source_path.clone(),
                relative,
                stamp: String::new(),
                bytes: 0,
                references: 0,
                reason: None,
            };
            entry.reason = inspect_entry(&mut entry, roots, asset.kind)
                .err()
                .map(str::to_owned);
            entries.push(entry);
            records.push(Vec::new());
            indices.insert(path.to_owned(), index);
            index
        };
        let entry = &mut entries[index];
        entry.references += 1;
        records[index].push(i);
        asset.source_path = entry.relative.clone();
        asset.thumbnail_path = (asset.kind == AssetKind::Image).then(|| entry.relative.clone());
    }
    let mut budget = Budget::new(document::serialize(&copy)?.len() as u64)?;
    for entry in &entries {
        budget = budget.add(&entry.relative, entry.bytes, 0)?;
    }
    let plan = ArchivePlan {
        folder,
        entries,
        bytes: budget.bytes,
        available: available_bytes(parent),
        unused,
    };
    Ok(Prepared {
        plan,
        project: copy,
        records,
        budget,
    })
}

pub fn plan(
    project: &Project,
    folders: &[PathBuf],
    parent: &Path,
) -> Result<ArchivePlan, VediaError> {
    let roots = source_roots(folders)?;
    let mut plan = prepare(
        project,
        &roots,
        &actual_dir(parent)?,
        &AtomicBool::new(false),
    )?
    .plan;
    // Reject oversized documents, files and directories before reading
    // original bytes. On write, the streaming copy verifies the same header.
    for entry in &mut plan.entries {
        if entry.reason.is_none() {
            entry.reason = check_header(entry, &roots).err().map(str::to_owned);
        }
    }
    Ok(plan)
}

pub fn write(
    project: &Project,
    folders: &[PathBuf],
    parent: &Path,
    reviewed: &ArchivePlan,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<Written, VediaError> {
    cancelled(cancel)?;
    let roots = source_roots(folders)?;
    let parent = actual_dir(parent)?;
    // A reviewed plan is a comparison token, never an instruction about
    // which paths to read. Always recompute the scope and file identities.
    let Prepared {
        plan,
        mut project,
        records,
        mut budget,
    } = prepare(project, &roots, &parent, cancel)?;
    if plan.folder != reviewed.folder
        || plan.entries != reviewed.entries
        || plan.bytes != reviewed.bytes
        || plan.unused != reviewed.unused
    {
        return Err(changed());
    }
    if plan.entries.iter().any(|e| e.reason.is_some()) {
        return Err(invalid(
            "工程包需要全部原件，请检查媒体格式并重新选择来源目录。",
        ));
    }
    let available = plan.available.unwrap_or(u64::MAX);
    if available < plan.bytes {
        return Err(no_space());
    }
    cancelled(cancel)?;
    let mut stage = Stage::new(&parent)?;
    let mut writer = Writer::new(stage.create("package.zip")?, &project.updated_at);
    let total = plan.entries.iter().map(|entry| entry.bytes).sum();
    let mut job = Job::new(cancel, &mut progress, total, plan.entries.len());
    let ffmpeg = resolve_binary("ffmpeg");
    let (mut thumbnails, mut skipped) = (0, 0);
    for (i, (entry, refs)) in plan.entries.iter().zip(&records).enumerate() {
        cancelled(cancel)?;
        let mut file = open_source(entry, &roots)?;
        let format = writer.media(&mut file, &entry.relative, entry.bytes, &mut job)?;
        let kind = project.assets[refs[0]].kind;
        if kind != AssetKind::Image {
            let name = format!("media/thumbnails/{:06}.png", i + 1);
            // Each compact JSON null becomes a quoted ASCII path.
            let extra = ((name.len() + 2 - 4) * refs.len()) as u64;
            let preview = ffmpeg
                .as_ref()
                .filter(|_| {
                    budget
                        .add(&name, 1, extra)
                        .is_ok_and(|minimum| minimum.bytes <= available)
                })
                .and_then(|bin| thumbnail::generate(bin, &mut file, kind, format, cancel))
                .and_then(|png| {
                    budget
                        .add(&name, png.len() as u64, extra)
                        .ok()
                        .map(|next| (png, next))
                })
                .filter(|(_, next)| next.bytes <= available);
            cancelled(cancel)?;
            if let Some((png, next)) = preview {
                writer.bytes(&name, &png, cancel)?;
                for &index in refs {
                    project.assets[index].thumbnail_path = Some(name.clone());
                }
                budget = next;
                thumbnails += 1;
            } else {
                skipped += 1;
            }
        }
        if stamp(&file.metadata().map_err(|_| changed())?) != entry.stamp {
            return Err(changed());
        }
        job.completed += 1;
    }
    cancelled(cancel)?;
    let data = document::serialize(&project)?;
    if data.len() as u64 != budget.manifest {
        return Err(changed());
    }
    writer.bytes(MANIFEST, &data, cancel)?;
    let output = writer.finish(budget, cancel)?;
    stage.seal(&output)?;
    drop(output);
    for entry in &plan.entries {
        cancelled(cancel)?;
        let now = inspect(Path::new(&entry.source), &roots).map_err(|_| changed())?;
        if stamp(&now) != entry.stamp {
            return Err(changed());
        }
    }
    stage.publish_file(&plan.folder, cancel)?;
    job.finish();
    Ok(Written {
        path: plan.folder,
        thumbnails,
        skipped,
    })
}
