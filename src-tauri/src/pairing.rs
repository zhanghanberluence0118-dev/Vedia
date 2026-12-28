//! Filename pairing for short-drama picture/voice batches. No media I/O.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaRole {
    Picture,
    Voice,
    Music,
}

#[derive(Debug, Clone)]
pub struct Pairable {
    pub id: String,
    pub file_name: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairRow {
    pub key: String,
    pub picture_id: Option<String>,
    pub voice_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingResult {
    pub pairs: Vec<PairRow>,
    pub unpaired_ids: Vec<String>,
    pub music_ids: Vec<String>,
}

pub fn file_stem(file_name: &str) -> String {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    match base.rsplit_once('.') {
        Some((stem, _)) => stem.to_string(),
        None => base.to_string(),
    }
}

pub fn classify_media_role(file_name: &str, kind: &str) -> MediaRole {
    if kind == "audio" {
        let stem = file_stem(file_name).to_ascii_lowercase();
        if ["bgm", "music", "ost", "score", "soundtrack", "配乐", "背景音乐", "背景乐"]
            .iter()
            .any(|token| stem.contains(token) || file_name.to_ascii_lowercase().contains(token))
        {
            MediaRole::Music
        } else {
            MediaRole::Voice
        }
    } else {
        MediaRole::Picture
    }
}

fn pad2(value: &str) -> String {
    format!("{:02}", value.parse::<u32>().unwrap_or(0))
}

pub fn pairing_key(file_name: &str) -> String {
    let stem = file_stem(file_name)
        .to_ascii_lowercase()
        .replace(' ', "")
        .replace(['(', ')', '[', ']', '【', '】'], "");

    if let Some((scene, shot)) = capture2(&stem, "scene", "shot") {
        return format!("scene{}-shot{}", pad2(&scene), pad2(&shot));
    }
    if let Some((scene, shot)) = capture_scene_cn(&stem) {
        return format!("scene{}-shot{}", pad2(&scene), pad2(&shot));
    }
    if let Some((ep, shot)) = capture_ep(&stem) {
        return format!("ep{}-{}", pad2(&ep), pad2(&shot));
    }
    if let Some((season, ep)) = capture_sxe(&stem) {
        return format!("s{}e{}", pad2(&season), pad2(&ep));
    }
    if let Some((season, shot)) = capture_s_shot(&stem) {
        return format!("s{}-{}", pad2(&season), pad2(&shot));
    }
    if let Some(num) = capture_shot_word(&stem) {
        return format!("n:{num}");
    }
    if let Some(num) = trailing_number(&stem) {
        return format!("n:{num}");
    }
    let numbers = all_numbers(&stem);
    if !numbers.is_empty() {
        return format!(
            "n:{}",
            numbers
                .iter()
                .map(|n| n.to_string())
                .collect::<Vec<_>>()
                .join("-")
        );
    }
    format!("name:{stem}")
}

fn digits_after<'a>(text: &'a str, start: usize) -> Option<(&'a str, usize)> {
    let rest = &text[start..];
    let len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    if len == 0 {
        None
    } else {
        Some((&rest[..len], start + len))
    }
}

fn skip_sep(text: &str, mut idx: usize) -> usize {
    while idx < text.len() {
        let ch = text[idx..].chars().next().unwrap();
        if ch == '_' || ch == '-' {
            idx += ch.len_utf8();
        } else {
            break;
        }
    }
    idx
}

fn capture2(stem: &str, left: &str, right: &str) -> Option<(String, String)> {
    let pos = stem.find(left)?;
    let mut idx = pos + left.len();
    idx = skip_sep(stem, idx);
    let (a, next) = digits_after(stem, idx)?;
    idx = skip_sep(stem, next);
    if !stem[idx..].starts_with(right) {
        return None;
    }
    idx += right.len();
    idx = skip_sep(stem, idx);
    let (b, _) = digits_after(stem, idx)?;
    Some((a.to_string(), b.to_string()))
}

fn capture_scene_cn(stem: &str) -> Option<(String, String)> {
    let pos = stem.find('场')?;
    let mut idx = pos + '场'.len_utf8();
    idx = skip_sep(stem, idx);
    let (a, next) = digits_after(stem, idx)?;
    idx = skip_sep(stem, next);
    if stem[idx..].starts_with("镜头") {
        idx += "镜头".len();
    } else if stem[idx..].starts_with('镜') {
        idx += '镜'.len_utf8();
    } else {
        return None;
    }
    idx = skip_sep(stem, idx);
    let (b, _) = digits_after(stem, idx)?;
    Some((a.to_string(), b.to_string()))
}

fn capture_ep(stem: &str) -> Option<(String, String)> {
    for token in ["ep", "e"] {
        let mut search = 0;
        while let Some(rel) = stem[search..].find(token) {
            let pos = search + rel;
            let before_ok = pos == 0
                || !stem[..pos]
                    .chars()
                    .last()
                    .is_some_and(|c| c.is_ascii_alphanumeric());
            if before_ok {
                let mut idx = pos + token.len();
                idx = skip_sep(stem, idx);
                if let Some((a, next)) = digits_after(stem, idx) {
                    let sep = skip_sep(stem, next);
                    if sep > next {
                        if let Some((b, _)) = digits_after(stem, sep) {
                            return Some((a.to_string(), b.to_string()));
                        }
                    }
                }
            }
            search = pos + token.len();
        }
    }
    None
}

fn capture_sxe(stem: &str) -> Option<(String, String)> {
    let bytes = stem.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] != b's' {
            continue;
        }
        if i > 0 && bytes[i - 1].is_ascii_alphanumeric() {
            continue;
        }
        if let Some((a, next)) = digits_after(stem, i + 1) {
            if stem[next..].starts_with('e') {
                if let Some((b, _)) = digits_after(stem, next + 1) {
                    return Some((a.to_string(), b.to_string()));
                }
            }
        }
    }
    None
}

fn capture_s_shot(stem: &str) -> Option<(String, String)> {
    let bytes = stem.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] != b's' {
            continue;
        }
        if i > 0 && bytes[i - 1].is_ascii_alphanumeric() {
            continue;
        }
        if let Some((a, next)) = digits_after(stem, i + 1) {
            let sep = skip_sep(stem, next);
            if sep > next {
                if let Some((b, _)) = digits_after(stem, sep) {
                    return Some((a.to_string(), b.to_string()));
                }
            }
        }
    }
    None
}

fn capture_shot_word(stem: &str) -> Option<u32> {
    for token in ["shot", "镜头", "镜"] {
        if let Some(pos) = stem.find(token) {
            let mut idx = pos + token.len();
            idx = skip_sep(stem, idx);
            if let Some((num, _)) = digits_after(stem, idx) {
                return num.parse().ok();
            }
        }
    }
    None
}

fn trailing_number(stem: &str) -> Option<u32> {
    let digits: String = stem
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse().ok()
    }
}

fn all_numbers(stem: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let mut current = String::new();
    for ch in stem.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            if let Ok(n) = current.parse() {
                out.push(n);
            }
            current.clear();
        }
    }
    if !current.is_empty() {
        if let Ok(n) = current.parse() {
            out.push(n);
        }
    }
    out
}

pub fn pair_media_files(items: &[Pairable]) -> PairingResult {
    use std::collections::BTreeMap;
    let mut pictures: BTreeMap<String, Vec<&Pairable>> = BTreeMap::new();
    let mut voices: BTreeMap<String, Vec<&Pairable>> = BTreeMap::new();
    let mut music_ids = Vec::new();

    for item in items {
        match classify_media_role(&item.file_name, &item.kind) {
            MediaRole::Music => music_ids.push(item.id.clone()),
            MediaRole::Voice => voices
                .entry(pairing_key(&item.file_name))
                .or_default()
                .push(item),
            MediaRole::Picture => pictures
                .entry(pairing_key(&item.file_name))
                .or_default()
                .push(item),
        }
    }

    let mut keys: Vec<String> = pictures.keys().chain(voices.keys()).cloned().collect();
    keys.sort();
    keys.dedup();

    let mut pairs = Vec::new();
    let mut unpaired_ids = Vec::new();
    for key in keys {
        let pics = pictures.get(&key).cloned().unwrap_or_default();
        let vos = voices.get(&key).cloned().unwrap_or_default();
        if !pics.is_empty() && !vos.is_empty() {
            pairs.push(PairRow {
                key,
                picture_id: Some(pics[0].id.clone()),
                voice_id: Some(vos[0].id.clone()),
            });
            unpaired_ids.extend(pics.iter().skip(1).map(|item| item.id.clone()));
            unpaired_ids.extend(vos.iter().skip(1).map(|item| item.id.clone()));
        } else {
            unpaired_ids.extend(pics.iter().map(|item| item.id.clone()));
            unpaired_ids.extend(vos.iter().map(|item| item.id.clone()));
        }
    }

    PairingResult {
        pairs,
        unpaired_ids,
        music_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, name: &str, kind: &str) -> Pairable {
        Pairable {
            id: id.into(),
            file_name: name.into(),
            kind: kind.into(),
        }
    }

    #[test]
    fn pairs_common_short_drama_names() {
        assert_eq!(pairing_key("S01_01.mp4"), pairing_key("S01_01.wav"));
        assert_eq!(pairing_key("01.mp4"), pairing_key("01.mp3"));
        assert_eq!(pairing_key("EP01-02.mov"), pairing_key("EP01-02.m4a"));
        assert_eq!(pairing_key("scene1_shot2.mp4"), pairing_key("scene1_shot2.wav"));

        let result = pair_media_files(&[
            item("p1", "S01_01.mp4", "video"),
            item("v1", "S01_01.wav", "audio"),
            item("p2", "01.mp4", "video"),
            item("v2", "01.mp3", "audio"),
            item("p3", "EP01-02.mov", "video"),
            item("v3", "EP01-02.m4a", "audio"),
            item("p4", "scene1_shot2.mp4", "video"),
            item("v4", "scene1_shot2.wav", "audio"),
            item("u1", "orphan.png", "image"),
            item("m1", "片头bgm.wav", "audio"),
        ]);
        assert_eq!(result.pairs.len(), 4);
        assert_eq!(result.unpaired_ids, vec!["u1".to_string()]);
        assert_eq!(result.music_ids, vec!["m1".to_string()]);
    }
}
