//! Serde checks the v2 field types. Validate the relationships and arithmetic
//! before either the webview (safe integer microseconds) or a native exporter
//! works with those values. No file access here, including for offline edits.
use crate::{
    error::VediaError,
    model::{Asset, AssetKind, BgmClip, Project, Scene, Take, SCHEMA_VERSION},
    timeutil::checked_fps,
};
use std::collections::{HashMap, HashSet};

const MAX_TIME: i64 = (1 << 53) - 1;
type Media<'a> = HashMap<&'a str, &'a Asset>;

fn invalid(place: &str, reason: &str) -> VediaError {
    VediaError::new(
        "invalid_project",
        format!("{place}，{reason}。请检查工程或打开备份。"),
    )
}

fn id(value: &str) -> bool {
    // JavaScript trim() also treats a byte-order mark as whitespace.
    !value
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .is_empty()
        && !value.chars().any(char::is_control)
}

fn unique<'a>(seen: &mut HashSet<&'a str>, value: &'a str, place: &str) -> Result<(), VediaError> {
    if !id(value) || !seen.insert(value) {
        return Err(invalid(place, "编号无效或重复"));
    }
    Ok(())
}

fn time(us: i64) -> bool {
    (0..=MAX_TIME).contains(&us)
}

fn dimensions(w: u32, h: u32) -> bool {
    w > 0 && h > 0 && u64::from(w) * u64::from(h) <= MAX_TIME as u64
}

fn aspect(value: &str) -> bool {
    let valid = |part: &str| {
        let part = part.trim();
        part.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && !part.starts_with('.')
            && !part.ends_with('.')
            && part.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.)
    };
    value
        .split_once(':')
        .is_some_and(|(a, b)| valid(a) && valid(b))
}

pub(super) fn unsupported(version: u32) -> VediaError {
    VediaError::new(
        "unsupported_schema",
        format!("工程版本为 {version}，当前支持版本 {SCHEMA_VERSION}。请保留原文件并使用匹配的 Vedia 打开。"),
    )
}

pub(crate) fn project(p: &Project) -> Result<(), VediaError> {
    if p.schema_version != SCHEMA_VERSION {
        return Err(unsupported(p.schema_version));
    }
    if !p.episodes.iter().any(|ep| ep.id == p.active_episode_id) {
        return Err(VediaError::new("invalid_episode", "工程没有有效的当前集。"));
    }
    if !id(&p.id) {
        return Err(invalid("工程编号", "为空或含有无效字符"));
    }
    let s = &p.settings;
    if !dimensions(s.width, s.height) || !aspect(&s.aspect) {
        return Err(invalid("工程画面", "请使用有效尺寸和 16:9 等画幅比例"));
    }
    if checked_fps(&s.fps).is_none() {
        return Err(invalid("工程帧率", "请使用 25 或 30000/1001 等有效帧率"));
    }
    if s.audio_sample_rate == 0 {
        return Err(invalid("工程音频", "采样率不能为零"));
    }
    if let Some(target) = s.loudness_lufs {
        if target != -14 && target != -16 {
            return Err(invalid("工程响度", "请选择关闭、−14 LUFS 或 −16 LUFS"));
        }
    }
    if let Some(depth) = s.ducking_depth {
        if !depth.is_finite() || !(0.2..=0.7).contains(&depth) {
            return Err(invalid("配乐闪避深度", "应在 20% 到 70% 之间"));
        }
    }
    if let Some(style) = s.subtitle_style.as_deref() {
        if !matches!(
            style,
            "default" | "vertical_stroke" | "cinema_bottom" | "high_contrast"
        ) {
            return Err(invalid("字幕样式", "请选择已提供的预设"));
        }
    }
    let mut media = Media::new();
    for (i, asset) in p.assets.iter().enumerate() {
        let place = format!("第 {} 项素材", i + 1);
        if !id(&asset.id) || media.insert(&asset.id, asset).is_some() {
            return Err(invalid(&place, "编号无效或重复"));
        }
        if !time(asset.duration_us) || asset.duration_us == 0 {
            return Err(invalid(&place, "素材时长无效"));
        }
        if !dimensions(asset.width.unwrap_or(1), asset.height.unwrap_or(1)) {
            return Err(invalid(&place, "画面尺寸无效"));
        }
        if (asset.kind == AssetKind::Audio && !asset.has_audio)
            || (asset.kind == AssetKind::Image && asset.has_audio)
        {
            return Err(invalid(&place, "素材类型与音轨信息不一致"));
        }
    }
    let mut episodes = HashSet::new();
    for (i, episode) in p.episodes.iter().enumerate() {
        let place = format!("第 {} 集", i + 1);
        unique(&mut episodes, &episode.id, &place)?;
        content(&episode.scenes, &episode.bgm_clips, &place, &media)?;
        let mut cuts = HashSet::new();
        for (n, cut) in episode.cuts.iter().enumerate() {
            let label = format!("{place} · 剪辑方案 {}", n + 1);
            unique(&mut cuts, &cut.id, &label)?;
            content(&cut.scenes, &cut.bgm_clips, &label, &media)?;
        }
    }
    Ok(())
}

fn span(
    media: &Media,
    source: &str,
    start: i64,
    end: i64,
    volume: f32,
    sound: bool,
    place: &str,
) -> Result<i64, VediaError> {
    if !id(source) {
        return Err(invalid(place, "素材编号无效"));
    }
    if !time(start) || !time(end) || end <= start {
        return Err(invalid(place, "入点或出点无效，出点应晚于入点"));
    }
    if !(0.0..=2.0).contains(&volume) {
        return Err(invalid(place, "音量应在 0% 到 200% 之间"));
    }
    // Legacy review projects can contain a take referring to a missing
    // asset record. Keep the take for recovery. The export preflight checks
    // that selected media actually exists before it opens an output.
    if let Some(asset) = media.get(source) {
        if (sound && !asset.has_audio) || (!sound && asset.kind == AssetKind::Audio) {
            return Err(invalid(place, "素材与轨道类型不符"));
        }
        if asset.kind != AssetKind::Image && end > asset.duration_us {
            return Err(invalid(place, "出点超出素材时长"));
        }
    }
    Ok(end - start)
}

fn content<'a>(
    scenes: &'a [Scene],
    music: &[BgmClip],
    place: &str,
    media: &Media,
) -> Result<(), VediaError> {
    // A saved cut is a snapshot and intentionally reuses live edit IDs.
    let mut scene_ids = HashSet::new();
    let mut shot_ids = HashSet::new();
    let mut take_ids = HashSet::new();
    let mut mark_ids = HashSet::new();
    let mut duration = 0;
    for (s, scene) in scenes.iter().enumerate() {
        let label = format!("{place} · 第 {} 场", s + 1);
        unique(&mut scene_ids, &scene.id, &label)?;
        for (j, shot) in scene.shots.iter().enumerate() {
            let shot_at = format!("{label} · 第 {} 镜", j + 1);
            unique(&mut shot_ids, &shot.id, &shot_at)?;
            if !time(shot.fallback_duration_us) {
                return Err(invalid(&shot_at, "占位时长无效"));
            }
            if let Some(transition) = &shot.transition_out {
                if transition.kind != "dissolve" && transition.kind != "fade_black" {
                    return Err(invalid(&shot_at, "转场类型无效"));
                }
                if !time(transition.duration_us)
                    || !(200_000..=500_000).contains(&transition.duration_us)
                {
                    return Err(invalid(&shot_at, "转场时长应在 0.2 秒到 0.5 秒之间"));
                }
            }
            let mut track = |takes: &'a [Take], active: Option<&str>, sound: bool| {
                let kind = if sound { "配音" } else { "画面" };
                let mut selected = None;
                for (n, t) in takes.iter().enumerate() {
                    let at = format!("{shot_at} · {kind}版本 {}", n + 1);
                    unique(&mut take_ids, &t.id, &at)?;
                    let length = span(
                        media,
                        &t.asset_id,
                        t.trim_in_us,
                        t.trim_out_us,
                        t.volume,
                        sound,
                        &at,
                    )?;
                    if active == Some(&t.id) {
                        selected = Some(length.max(100_000));
                    }
                }
                if active.is_some() && selected.is_none() {
                    return Err(invalid(&shot_at, &format!("找不到选用的{kind}版本")));
                }
                Ok(selected)
            };
            let picture = track(
                &shot.picture_takes,
                shot.active_picture_id.as_deref(),
                false,
            )?;
            let voice = track(&shot.voice_takes, shot.active_voice_id.as_deref(), true)?;
            duration += picture
                .or(voice)
                .unwrap_or(shot.fallback_duration_us.max(500_000));
            if !time(duration) {
                return Err(invalid(&shot_at, "时间线总时长超出范围"));
            }
            for (n, mark) in shot.review_marks.iter().enumerate() {
                let at = format!("{shot_at} · 批注 {}", n + 1);
                unique(&mut mark_ids, &mark.id, &at)?;
                // Historical anchors can point to deleted versions.
                if !time(mark.offset_us)
                    || !time(mark.picture_in_us)
                    || !time(mark.voice_in_us)
                    || !time(mark.offset_us + mark.picture_in_us.max(mark.voice_in_us))
                {
                    return Err(invalid(&at, "批注位置超出范围"));
                }
            }
        }
    }
    let mut cues = HashSet::new();
    for (i, m) in music.iter().enumerate() {
        let at = format!("{place} · 配乐 {}", i + 1);
        unique(&mut cues, &m.id, &at)?;
        let length = span(
            media,
            &m.asset_id,
            m.trim_in_us,
            m.trim_out_us,
            m.volume,
            true,
            &at,
        )?;
        if !time(m.timeline_start_us)
            || !time(m.timeline_start_us + length)
            || !time(m.fade_in_us)
            || !time(m.fade_out_us)
            || !time(m.fade_in_us + m.fade_out_us)
        {
            return Err(invalid(&at, "配乐位置或淡变时长超出范围"));
        }
    }
    Ok(())
}
