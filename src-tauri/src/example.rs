//! The example is a real project. Exporters and future saved edits need local
//! sources that still exist after relaunching or moving the .app bundle.
//! Only packaged, known assets can be copied. This command has no path or
//! content argument from the webview. Example names deserialize from a closed list.
use crate::error::VediaError;
use crate::model::{Project, SCHEMA_VERSION};
use crate::relink::link;
use crate::timeutil::new_id;
use std::{fs, path::Path};

const MANIFEST: &str = "project.vedia.json";
#[derive(Default, Debug, Copy, Clone, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Example {
    #[default]
    LastTrain,
    LateTide,
}

impl Example {
    #[cfg(any(feature = "desktop", test))]
    fn source(self) -> &'static str {
        match self {
            Self::LastTrain => "last-train",
            Self::LateTide => "late-tide",
        }
    }
    fn storage(self) -> &'static str {
        match self {
            Self::LastTrain => "LastTrain",
            Self::LateTide => "LateTide",
        }
    }
    fn media(self) -> &'static [&'static str] {
        match self {
            Self::LateTide => &[
                "still1.png",
                "still2.png",
                "still3.png",
                "still4.png",
                "still5.png",
                "still6.png",
                "still7.png",
                "still8.png",
                "surf.wav",
                "cabin.wav",
                "surf.png",
                "cabin.png",
            ],
            Self::LastTrain => &[
                "1.mp4", "2.mp4", "3.mp4", "4.mp4", "5.mp4", "6.mp4", "7.mp4", "1.jpg", "2.jpg",
                "3.jpg", "4.jpg", "5.jpg", "6.jpg", "7.jpg", "rain.wav", "tick.wav", "rail.wav",
                "rain.png", "tick.png", "rail.png",
            ],
        }
    }
}

fn missing() -> VediaError {
    VediaError::new("example_missing", "示例素材不完整，请重新安装 Vedia。")
}
fn io(error: std::io::Error) -> VediaError {
    VediaError::io("准备示例素材", error)
}

fn valid(name: &str, bytes: &[u8]) -> bool {
    match name.rsplit_once('.').map(|p| p.1) {
        Some("mp4") => bytes.get(4..8) == Some(&b"ftyp"[..]),
        Some("wav") => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(&b"WAVE"[..]),
        Some("jpg") => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        Some("png") => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        _ => false,
    }
}

fn matches_files(dir: &Path, files: &[(&str, Vec<u8>)]) -> bool {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && !link(&m)) {
        return false;
    }
    files.iter().all(|(name, bytes)| {
        let path = dir.join(name);
        fs::symlink_metadata(&path)
            .is_ok_and(|m| m.is_file() && !link(&m) && m.len() == bytes.len() as u64)
            && fs::read(&path).is_ok_and(|contents| &contents == bytes)
    })
}

/// Reuse a byte-identical copy across editing sessions. If someone modified
/// a copy referenced by another project, keep that entire directory intact.
pub fn prepare(
    data_dir: &Path,
    example: Example,
    read: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<Project, VediaError> {
    let manifest = read(MANIFEST).ok_or_else(missing)?;
    let mut project: Project = serde_json::from_slice(&manifest).map_err(|_| missing())?;
    if project.schema_version != SCHEMA_VERSION
        || project.assets.len() != 10
        || project.episodes.is_empty()
    {
        return Err(missing());
    }
    let filename = |raw: &str| -> Result<&'static str, VediaError> {
        let name = raw.strip_prefix("media/").ok_or_else(missing)?;
        example
            .media()
            .iter()
            .copied()
            .find(|&known| known == name)
            .ok_or_else(missing)
    };
    for a in &project.assets {
        filename(&a.source_path)?;
        filename(a.thumbnail_path.as_deref().ok_or_else(missing)?)?;
    }
    let mut files = Vec::with_capacity(example.media().len());
    for &name in example.media() {
        let data = read(&format!("media/{name}"))
            .filter(|b| valid(name, b))
            .ok_or_else(missing)?;
        files.push((name, data));
    }
    fs::create_dir_all(data_dir).map_err(io)?;
    let mut location = None;
    for generation in 1..=32 {
        let dir = data_dir.join(format!("Vedia-{}-v1-{generation}", example.storage()));
        match fs::symlink_metadata(&dir) {
            Ok(_) if matches_files(&dir, &files) => {}
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let stage = data_dir.join(format!(".vedia-example-{}", new_id()));
                fs::create_dir(&stage).map_err(io)?;
                let publish = (|| {
                    for (name, data) in &files {
                        fs::write(stage.join(name), data)?;
                    }
                    fs::rename(&stage, &dir)
                })();
                if let Err(e) = publish {
                    let _ = fs::remove_dir_all(stage);
                    // A second window may have published the same template.
                    if !matches_files(&dir, &files) {
                        return Err(io(e));
                    }
                }
            }
            Err(e) => return Err(io(e)),
        }
        location = Some(dir);
        break;
    }
    let dir = location.ok_or_else(|| {
        VediaError::new(
            "example_busy",
            "本机有多份已修改的示例素材，请检查应用数据目录。",
        )
    })?;
    let resolve = |s: &str| {
        dir.join(filename(s)?)
            .into_os_string()
            .into_string()
            .map_err(|_| missing())
    };
    for a in &mut project.assets {
        a.source_path = resolve(&a.source_path)?;
        a.thumbnail_path = a.thumbnail_path.as_deref().map(resolve).transpose()?;
    }
    Ok(project)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn open_example_project(
    app: tauri::AppHandle,
    example: Option<Example>,
) -> Result<Project, VediaError> {
    use tauri::Manager;
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| VediaError::new("example_path", "找不到 Vedia 的应用数据目录。"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let resolver = app.asset_resolver();
        let example = example.unwrap_or_default();
        prepare(&data_dir, example, |name| {
            let path = format!("samples/{}/{name}", example.source());
            #[cfg(debug_assertions)]
            if let Ok(bytes) = fs::read(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../public")
                    .join(&path),
            ) {
                return Some(bytes);
            }
            resolver.get(path).map(|a| a.bytes)
        })
    })
    .await
    .map_err(|e| VediaError::new("example_open", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(std::path::PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn sample(name: &str) -> Option<Vec<u8>> {
        read(Example::LastTrain, name)
    }
    fn read(example: Example, name: &str) -> Option<Vec<u8>> {
        fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../public/samples")
                .join(example.source())
                .join(name),
        )
        .ok()
    }
    fn temp() -> Temp {
        Temp(std::env::temp_dir().join(format!("vedia-example-test-{}", new_id())))
    }

    #[test]
    fn real_template_is_reusable_without_replacing_edited_media() {
        let temp = temp();
        let project = prepare(&temp.0, Example::LastTrain, sample).unwrap();
        assert_eq!(project.episodes[0].scenes[0].shots.len(), 4);
        assert_eq!(project.assets.len(), 10);
        for asset in &project.assets {
            assert!(Path::new(&asset.source_path).is_file());
            assert!(Path::new(asset.thumbnail_path.as_ref().unwrap()).is_file());
        }
        let first = &project.assets[0].source_path;
        assert_eq!(
            prepare(&temp.0, Example::LastTrain, sample).unwrap().assets[0].source_path,
            *first
        );
        let mut redirected = fs::read(first).unwrap();
        redirected[128] ^= 1;
        fs::write(first, &redirected).unwrap();
        assert_ne!(
            prepare(&temp.0, Example::LastTrain, sample).unwrap().assets[0].source_path,
            *first
        );
        assert_eq!(fs::read(first).unwrap(), redirected);
        assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
    }
    #[test]
    fn samples_use_separate_directories_and_closed_resource_lists() {
        let temp = temp();
        let tide = Example::LateTide;
        let project = prepare(&temp.0, tide, |name| read(tide, name)).unwrap();
        assert_eq!(project.name, "晚潮");
        assert_eq!(project.assets.len(), 10);
        let shot = &project.episodes[0].scenes[0].shots[1];
        assert_eq!(shot.title, "车窗倒影");
        assert_eq!(shot.picture_takes.len(), 2);
        for asset in &project.assets {
            assert!(Path::new(&asset.source_path).is_file());
        }
        let dir = Path::new(&project.assets[0].source_path).parent().unwrap();
        assert_eq!(fs::read_dir(dir).unwrap().count(), 12);
        let train = prepare(&temp.0, Example::LastTrain, sample).unwrap();
        assert_ne!(
            Path::new(&train.assets[0].source_path).parent().unwrap(),
            dir
        );
        assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
        assert_eq!(
            prepare(&temp.0, tide, sample).unwrap_err().code,
            "example_missing"
        );
        assert!(serde_json::from_str::<Example>(r#""../../private""#).is_err());
        assert!(matches!(
            serde_json::from_str::<Example>(r#""late-tide""#).unwrap(),
            Example::LateTide
        ));
    }

    #[test]
    fn incomplete_or_unexpected_resources_are_rejected_before_writing() {
        let temp = temp();
        for bad in [MANIFEST, "media/rail.wav", "media/7.jpg", "media/1.mp4"] {
            let read = |name: &str| {
                if name == bad {
                    Some(b"<html>missing</html>".to_vec())
                } else {
                    sample(name)
                }
            };
            assert_eq!(
                prepare(&temp.0, Example::LastTrain, read).unwrap_err().code,
                "example_missing"
            );
            assert!(!temp.0.exists());
        }
        let mut invalid: Project = serde_json::from_slice(&sample(MANIFEST).unwrap()).unwrap();
        invalid.assets[0].source_path = "media/../private".to_owned();
        assert_eq!(
            prepare(&temp.0, Example::LastTrain, |_| serde_json::to_vec(
                &invalid
            )
            .ok())
            .unwrap_err()
            .code,
            "example_missing"
        );
        assert!(!temp.0.exists());
    }
}
