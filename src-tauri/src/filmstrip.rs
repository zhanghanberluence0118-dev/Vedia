//! A single compressed contact sheet per visible trim. No cache files and no
//! remote/playlist inputs. Failure must leave normal thumbnail playback intact.
use crate::{error::VediaError, media::resolve_binary, timeutil::us_to_ffmpeg};
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn unavailable() -> VediaError {
    VediaError::new("filmstrip", "当前素材无法生成胶片预览")
}

pub fn sheet(path: &Path, start: i64, end: i64) -> Result<Vec<u8>, VediaError> {
    if start < 0
        || end <= start
        || !(100_000..=60_000_000).contains(&(end - start))
        || !path.is_absolute()
        || !path.is_file()
        || !matches!(
            path.extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
            "mov" | "mp4" | "m4v" | "mkv" | "webm" | "avi"
        )
    {
        return Err(unavailable());
    }
    let ffmpeg = resolve_binary("ffmpeg").ok_or_else(unavailable)?;
    let span = end - start;
    let filters=format!("setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=8000000/{span},scale=128:72:force_original_aspect_ratio=decrease,pad=128:72:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=8x1");
    let mut child = Command::new(ffmpeg)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,matroska,webm,avi",
            "-ss",
            &us_to_ffmpeg(start),
            "-t",
            &us_to_ffmpeg(span),
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:v:0",
            "-an",
            "-vf",
            &filters,
            "-frames:v",
            "1",
            "-threads",
            "1",
            "-c:v",
            "mjpeg",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| unavailable())?;
    let pipe = child.stdout.take().unwrap();
    let mut data = Vec::new();
    let result = std::thread::scope(|scope| {
        scope.spawn(|| {
            let _ = pipe.take(512 * 1024).read_to_end(&mut data);
        });
        let now = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if now.elapsed() < Duration::from_secs(12) => {
                    std::thread::sleep(Duration::from_millis(40))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
            }
        }
    });
    if result && data.starts_with(&[0xff, 0xd8]) && data.ends_with(&[0xff, 0xd9]) {
        Ok(data)
    } else {
        Err(unavailable())
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn preview_sheet(
    path: String,
    start_us: i64,
    end_us: i64,
) -> Result<tauri::ipc::Response, VediaError> {
    let bytes =
        tauri::async_runtime::spawn_blocking(move || sheet(Path::new(&path), start_us, end_us))
            .await
            .map_err(|_| unavailable())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_sheet_has_eight_cells_and_creates_no_files() {
        let dir = std::env::temp_dir().join(crate::timeutil::new_id());
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("雨夜 1.mp4");
        assert!(Command::new(resolve_binary("ffmpeg").unwrap())
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=128x72:r=25:d=2",
                "-c:v",
                "mpeg4"
            ])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let bytes = sheet(&path, 400000, 1600000).unwrap();
        assert!(bytes
            .windows(9)
            .any(|b| b[..2] == [0xff, 0xc0] && b[5..9] == [0, 72, 4, 0]));
        assert!(sheet(&path, -1, 100000).is_err());
        assert!(sheet(&path, 1, 1).is_err());
        assert!(sheet(&path, 0, 61000000).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap()
    }
}
