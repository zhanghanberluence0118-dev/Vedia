//! Dimensions are display pixels. FFmpeg applies the input display matrix
//! (including mirrored EXIF orientations) before our video filters. Its
//! scale filter in 7.1 fits the *coded* raster, so fitting it and then
//! dropping SAR stretches anamorphic material. Use DAR after autorotation.
use crate::model::AssetKind;
use serde_json::Value;

/// Match FFmpeg's V:0 selector. A cover or contact sheet can be larger than
/// the movie, and its dimensions and colour tags don't describe playback.
pub(super) fn video_stream(probe: &Value) -> Option<&Value> {
    probe["streams"].as_array()?.iter().find(|stream| {
        stream["codec_type"] == "video"
            && ["attached_pic", "timed_thumbnails", "still_image"]
                .iter()
                .all(|key| stream["disposition"][key] != 1)
    })
}

fn rotation(value: &Value) -> Option<i64> {
    value["side_data_list"]
        .as_array()?
        .iter()
        .find_map(|entry| entry["rotation"].as_i64())
}

pub(super) fn display_size(probe: &Value, kind: AssetKind) -> Option<(u32, u32)> {
    let stream = video_stream(probe)?;
    let mut width = u32::try_from(stream["width"].as_u64()?).ok()?;
    let mut height = u32::try_from(stream["height"].as_u64()?).ok()?;
    if width == 0 || height == 0 {
        return None;
    }
    // Keep at least one pixel per source sample in both axes. Derive the
    // square-pixel dimensions before rotating, just like the preview scaler.
    // Still-image density tags describe printing. Both webviews ignore them.
    if let Some((a, b)) = stream["sample_aspect_ratio"]
        .as_str()
        .and_then(|ratio| ratio.split_once(':'))
        .and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.parse::<u32>().ok()?)))
        .filter(|&(a, b)| kind == AssetKind::Video && a != 0 && b != 0 && a != b)
    {
        let (axis, num, den) = if a > b {
            (&mut width, a, b)
        } else {
            (&mut height, b, a)
        };
        *axis = u32::try_from(
            (u64::from(*axis) * u64::from(num) + u64::from(den) / 2) / u64::from(den),
        )
        .ok()?;
    }
    // MOV stores the matrix on a stream. For a photograph FFmpeg only
    // exposes it after decoding the first image, on the frame itself.
    let angle = rotation(stream).or_else(|| rotation(&probe["frames"][0]));
    if angle.is_some_and(|degrees| degrees.rem_euclid(180) == 90) {
        std::mem::swap(&mut width, &mut height);
    }
    Some((width, height))
}

/// Fit inside an even, fixed canvas. Round each side to the nearest pair
/// of pixels for 4:2:0 and keep both sides nonzero for very narrow frames.
pub(crate) fn canvas(width: u32, height: u32, conversion: &str) -> String {
    format!(
        "scale='max(2,round(min({width},{height}*dar)/2)*2)':'max(2,round(min({height},{width}/dar)/2)*2)'{conversion},setsar=1,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2"
    )
}

/// Physically square pixels avoid depending on webview or JPEG SAR support.
/// Small, odd sources are rounded down to avoid gratuitous upscaling.
pub(crate) fn preview(edge: u32) -> String {
    format!(
        "scale='max(2,trunc(min(min({edge},{edge}*dar),max(iw,ih*dar))/2)*2)':'max(2,trunc(min(min({edge},{edge}/dar),max(ih,iw/dar))/2)*2)',setsar=1"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn covers_and_alternate_tracks_do_not_override_the_selected_picture() {
        let mut probe = json!({"streams":[
            {"codec_type":"video", "width":430, "height":260, "disposition":{"attached_pic":1}},
            {"codec_type":"audio"},
            {"codec_type":"video", "width":320, "height":180, "sample_aspect_ratio":"3:4",
             "side_data_list":[{"rotation":90}]},
            {"codec_type":"video", "width":1920, "height":1080},
        ]});
        assert_eq!(display_size(&probe, AssetKind::Video), Some((240, 320)));
        probe["streams"][2]["sample_aspect_ratio"] = json!("0:1");
        assert_eq!(display_size(&probe, AssetKind::Video), Some((180, 320)));
        probe["streams"].as_array_mut().unwrap().truncate(2);
        assert!(video_stream(&probe).is_none());
    }
}
