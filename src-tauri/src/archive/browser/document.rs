//! Extra browser constraints on top of the desktop v2 project validator.
use super::{cancelled, invalid, AssetKind, Project, VediaError, MAX_MANIFEST};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Timelike};
use std::{collections::HashMap, sync::atomic::AtomicBool};

pub(super) fn check_size(len: u64) -> Result<(), VediaError> {
    if !(1..=MAX_MANIFEST).contains(&len) {
        return Err(invalid("工程说明为空或超过 32 MiB，请拆分后再保存。"));
    }
    Ok(())
}

pub(super) fn serialize(project: &Project) -> Result<Vec<u8>, VediaError> {
    let data = serde_json::to_vec(project).map_err(|_| invalid("工程说明无法保存。"))?;
    check_size(data.len() as u64)?;
    Ok(data)
}

pub(super) fn parse(data: &[u8], cancel: &AtomicBool) -> Result<Project, VediaError> {
    check_size(data.len() as u64)?;
    if data.starts_with(b"\xef\xbb\xbf") || std::str::from_utf8(data).is_err() {
        return Err(invalid("工程说明需要不含字节顺序标记的 UTF-8 文本。"));
    }
    // Serde can skip unknown fields. Apply the browser's nesting limit to
    // those too, without building a second in-memory copy of a large project.
    let (mut level, mut quoted, mut escape) = (0usize, false, false);
    for chunk in data.chunks(super::BLOCK) {
        cancelled(cancel)?;
        for &b in chunk {
            match b {
                _ if escape => escape = false,
                b'\\' if quoted => escape = true,
                b'"' => quoted = !quoted,
                b'{' | b'[' if !quoted => {
                    level += 1;
                    if level > 127 {
                        return Err(invalid("工程数据嵌套过深，请检查工程说明。"));
                    }
                }
                b'}' | b']' if !quoted => level = level.saturating_sub(1),
                _ => {}
            }
        }
    }
    let mut project = crate::project_io::decode_project(data)?;
    portable(&mut project, false, cancel)?;
    Ok(project)
}

fn date(s: &str) -> bool {
    // RFC 3339 leap seconds cannot be loaded by JavaScript Date.parse.
    DateTime::parse_from_rfc3339(s).is_ok_and(|d| d.nanosecond() < 1_000_000_000)
        || NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
        || NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
            .is_ok_and(|d| d.nanosecond() < 1_000_000_000)
}

fn text(s: &str) -> bool {
    !s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .is_empty()
        && !s.chars().any(|c| c.is_ascii_control())
}

pub(super) fn portable(
    p: &mut Project,
    extend_stills: bool,
    cancel: &AtomicBool,
) -> Result<(), VediaError> {
    if !date(&p.created_at) || !date(&p.updated_at) {
        return Err(invalid("工程的创建时间或更新时间无效。"));
    }
    if !text(&p.settings.fps) || !text(&p.settings.aspect) {
        return Err(invalid("工程帧率或画幅包含无效字符。"));
    }
    let mut sources = HashMap::new();
    for (i, asset) in p.assets.iter_mut().enumerate() {
        if !text(&asset.file_name) {
            return Err(invalid(format!(
                "第 {} 项素材文件名为空或包含无效字符。",
                i + 1
            )));
        }
        sources.insert(asset.id.clone(), asset);
    }
    let mut clip = |id: &str, out: i64, audio: bool, label: &str| -> Result<(), VediaError> {
        let source = sources
            .get_mut(id)
            .ok_or_else(|| invalid(format!("{label}，未登记对应素材，请重新连接原件。")))?;
        if audio && source.kind != AssetKind::Audio {
            return Err(invalid(format!(
                "{label}，浏览器的配音和配乐需使用独立音频文件。"
            )));
        }
        if out > source.duration_us {
            if extend_stills && source.kind == AssetKind::Image {
                // The desktop can hold a still indefinitely. Extend only the
                // copy's media duration, never trim any take or stored cut.
                source.duration_us = out;
            } else {
                return Err(invalid(format!("{label}，出点超过素材时长。")));
            }
        }
        Ok(())
    };
    for (i, episode) in p.episodes.iter().enumerate() {
        let label = format!("第 {} 集", i + 1);
        if episode.number == 0 {
            return Err(invalid(format!("{label}，集号应为正整数。")));
        }
        let live = (label.clone(), &episode.scenes, &episode.bgm_clips);
        let cuts = episode.cuts.iter().enumerate().map(|(n, cut)| {
            (
                format!("{label} · 剪辑方案 {}", n + 1),
                &cut.scenes,
                &cut.bgm_clips,
            )
        });
        for (n, (at, scenes, music)) in std::iter::once(live).chain(cuts).enumerate() {
            cancelled(cancel)?;
            if n > 0 {
                let cut = &episode.cuts[n - 1];
                if !text(&cut.name) || !date(&cut.created_at) {
                    return Err(invalid(format!("{at}，方案名称或创建时间无效。")));
                }
            }
            for (i, scene) in scenes.iter().enumerate() {
                let at = format!("{at} · 第 {} 场", i + 1);
                if scene.number == 0 {
                    return Err(invalid(format!("{at}，场号应为正整数。")));
                }
                for (j, shot) in scene.shots.iter().enumerate() {
                    let at = format!("{at} · 第 {} 镜", j + 1);
                    if shot.number == 0 {
                        return Err(invalid(format!("{at}，镜号应为正整数。")));
                    }
                    for m in &shot.review_marks {
                        if !text(&m.category)
                            || m.picture_id.as_deref().is_some_and(|t| !text(t))
                            || m.voice_id.as_deref().is_some_and(|t| !text(t))
                        {
                            return Err(invalid(format!("{at}，批注分类或版本编号无效。")));
                        }
                    }
                    for (takes, name, audio) in [
                        (&shot.picture_takes, "画面", false),
                        (&shot.voice_takes, "配音", true),
                    ] {
                        for (k, take) in takes.iter().enumerate() {
                            let label = format!("{at} · {name}版本 {}", k + 1);
                            if !date(&take.created_at) {
                                return Err(invalid(format!("{label}，版本创建时间无效。")));
                            }
                            clip(&take.asset_id, take.trim_out_us, audio, &label)?;
                        }
                    }
                }
            }
            for (k, cue) in music.iter().enumerate() {
                clip(
                    &cue.asset_id,
                    cue.trim_out_us,
                    true,
                    &format!("{at} · 配乐 {}", k + 1),
                )?;
            }
        }
    }
    Ok(())
}
