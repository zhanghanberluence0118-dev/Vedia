//! The same portable namespace as src/lib/portablePaths.ts. Never interpret
//! a ZIP name as a platform path before checking both of its spellings.
use super::{invalid, AssetKind, VediaError, MANIFEST};
use icu_normalizer::ComposingNormalizer;
use icu_properties::{
    props::{BidiControl, DefaultIgnorableCodePoint},
    CodePointSetData,
};

pub(super) const MAX_NAME: usize = 512;

pub(super) fn kind(name: &str) -> Option<AssetKind> {
    let ext = name.rsplit_once('.')?.1.to_lowercase();
    match ext.as_str() {
        "mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi" | "mpg" | "mpeg" | "ogv" | "m2ts"
        | "mts" => Some(AssetKind::Video),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif" | "gif" | "heic" | "heif" | "tif"
        | "tiff" => Some(AssetKind::Image),
        "wav" | "mp3" | "m4a" | "aac" | "flac" | "ogg" | "opus" | "weba" | "aif" | "aiff"
        | "oga" | "caf" => Some(AssetKind::Audio),
        _ => None,
    }
}

fn forbidden(c: char) -> bool {
    c.is_control()
        || CodePointSetData::new::<BidiControl>().contains(c)
        || "<>:\"/\\|?*%#\u{2028}\u{2029}\u{200b}\u{2215}\u{feff}".contains(c)
}

fn reserved(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (stem.len() == 4
        && (stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.as_bytes()[3].is_ascii_digit())
}

/// Return a collision key only. Files are stored with their original bytes.
pub(super) fn checked_key(path: &str) -> Result<String, VediaError> {
    if path == MANIFEST {
        return Ok(path.to_ascii_uppercase());
    }
    if path.len() > MAX_NAME || !path.starts_with("media/") || path.split('/').count() > 8 {
        return Err(invalid("工程包包含超出素材目录的文件，或路径过长。"));
    }
    let ignorable = CodePointSetData::new::<DefaultIgnorableCodePoint>();
    let mut key = String::new();
    for part in path.split('/') {
        let folded: String = ComposingNormalizer::new_nfkc()
            .normalize(part)
            .chars()
            .filter(|&c| !ignorable.contains(c))
            .collect();
        if part.len() > 220
            || folded.is_empty()
            || part.chars().any(forbidden)
            || folded.chars().any(forbidden)
            || folded.starts_with('.')
            || folded.ends_with(['.', ' '])
            || reserved(&folded)
        {
            return Err(invalid("工程包包含不安全的素材路径、字符或保留文件名。"));
        }
        if !key.is_empty() {
            key.push('/');
        }
        key.push_str(&folded.to_uppercase());
    }
    if kind(path).is_none() {
        return Err(invalid("工程包包含不支持的素材格式。"));
    }
    Ok(key)
}

pub(super) fn stem(text: &str) -> String {
    let mut out = String::new();
    for c in ComposingNormalizer::new_nfc().normalize(text).chars() {
        let ch = if forbidden(c)
            || ComposingNormalizer::new_nfkc()
                .normalize(c.encode_utf8(&mut [0; 4]))
                .chars()
                .any(forbidden)
        {
            '_'
        } else {
            c
        };
        if out.len() + ch.len_utf8() > 112 {
            break;
        }
        out.push(ch);
    }
    let out = out.trim_matches(['.', ' ']);
    if out.is_empty() {
        "未命名".into()
    } else {
        out.to_owned()
    }
}

pub(super) fn media(index: usize, name: &str, ext: &str) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or("");
    let base = file.rsplit_once('.').map_or(file, |(s, _)| s);
    format!("media/{index:06}-{}.{ext}", stem(base))
}

/// Mirror browserMediaProbe.mediaSource and choose a fixed FFmpeg demuxer.
/// Neither end should pass a playlist or a web link to a media decoder.
pub(super) fn content(name: &str, data: &[u8]) -> Result<&'static str, VediaError> {
    let iso = matches!(
        data.get(4..8),
        Some(b"ftyp" | b"moov" | b"wide" | b"free" | b"mdat" | b"skip")
    );
    let riff = data.starts_with(b"RIFF");
    let tag = data.get(8..12);
    match kind(name) {
        Some(AssetKind::Image)
            if data.starts_with(b"\x89PNG\r\n\x1a\n")
                || data.starts_with(b"\xff\xd8\xff")
                || (riff && tag == Some(b"WEBP"))
                || data.starts_with(b"BM") =>
        {
            Ok("image")
        }
        Some(AssetKind::Video | AssetKind::Audio) if iso => Ok("mov"),
        Some(AssetKind::Video) if data.starts_with(b"\x1aE\xdf\xa3") => Ok("matroska"),
        Some(AssetKind::Video) if riff && tag == Some(b"AVI ") => Ok("avi"),
        Some(AssetKind::Audio) if (riff || data.starts_with(b"RF64")) && tag == Some(b"WAVE") => {
            Ok("wav")
        }
        Some(AssetKind::Audio) if data.starts_with(b"OggS") => Ok("ogg"),
        Some(AssetKind::Audio) if data.starts_with(b"fLaC") => Ok("flac"),
        Some(AssetKind::Audio)
            if data.starts_with(b"ID3")
                || (data.first() == Some(&255) && data.get(1).is_some_and(|b| b & 224 == 224)) =>
        {
            Ok(if name.to_ascii_lowercase().ends_with(".aac") {
                "aac"
            } else {
                "mp3"
            })
        }
        _ => Err(invalid(format!(
            "「{name}」的内容与素材类型不符，请检查原文件或转换为浏览器支持的格式。"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_portable_aliases_and_device_names() {
        for path in [
            "/media/a.jpg",
            "media//a.jpg",
            "media/../a.mp4",
            "media/a/b/c/d/e/f/g/h.jpg",
            "media/ c./a.png",
            "media/a\\a.png",
            "media/\u{202e}x.jpg",
            "media/x\u{2069}.mp4",
            "media/x%2f.png",
            "media/ＣＯＮ.jpg",
            "media/ＣＯＮＩＮ＄ .foo.jpg",
            "media/COM¹.mp4",
            "media/ＬＰＴ0/a.wav",
            "media/\u{fe0f}.env.jpg",
            "media/\u{200d}/a.jpg",
            "media/．．/a.jpg",
            "media/dir ／file.jpg",
            "media/.x.jpg",
            "media/x.svg",
            "media/a.m3u8",
        ] {
            assert!(checked_key(path).is_err(), "accepted {path:?}");
        }
        assert_eq!(
            checked_key("media/Café-🧑‍💻.png").unwrap(),
            checked_key("media/ＣＡＦＥ\u{301}-🧑💻.PNG").unwrap()
        );
        assert!(checked_key(&format!("media/{}.png", "a".repeat(217))).is_err());
        let path = media(7, "a\\雨／夕:灯.mp4", "mov");
        assert_eq!(path, "media/000007-雨_夕_灯.mov");
        checked_key(&path).unwrap();
    }
}
