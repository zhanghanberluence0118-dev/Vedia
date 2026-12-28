use std::fs;
use vedia_lib::{
    media::{clear_media_cache, list_media_in_dir, media_cache_stats},
    pairing::{pair_media_files, pairing_key, Pairable},
    timeutil::new_id,
};

#[test]
fn lists_folder_media_and_clears_thumbnail_cache() {
    let root = std::env::temp_dir().join(format!("vedia-bin-{}", new_id()));
    let nested = root.join("episode");
    let cache = root.join("thumbs");
    fs::create_dir_all(&nested).unwrap();
    fs::create_dir_all(&cache).unwrap();
    fs::write(nested.join("S01_01.mp4"), b"x").unwrap();
    fs::write(nested.join("S01_01.wav"), b"x").unwrap();
    fs::write(nested.join("notes.txt"), b"x").unwrap();
    fs::write(cache.join("a.jpg"), b"thumb").unwrap();

    let listed = list_media_in_dir(&nested).unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed.iter().any(|path| path.ends_with("S01_01.mp4")));

    let stats = media_cache_stats(&cache);
    assert_eq!(stats.files, 1);
    assert!(stats.bytes > 0);
    let cleared = clear_media_cache(&cache).unwrap();
    assert_eq!(cleared.files, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn pairing_keys_cover_episode_and_numeric_patterns() {
    assert_eq!(pairing_key("S01_01.mp4"), "s01-01");
    assert_eq!(pairing_key("EP01-02.mov"), "ep01-02");
    assert_eq!(pairing_key("scene1_shot2.wav"), "scene01-shot02");
    assert_eq!(pairing_key("01.mp3"), "n:1");
    let result = pair_media_files(&[
        Pairable {
            id: "p".into(),
            file_name: "S01_01.mp4".into(),
            kind: "video".into(),
        },
        Pairable {
            id: "v".into(),
            file_name: "S01_01.wav".into(),
            kind: "audio".into(),
        },
    ]);
    assert_eq!(result.pairs.len(), 1);
    assert_eq!(result.pairs[0].picture_id.as_deref(), Some("p"));
    assert_eq!(result.pairs[0].voice_id.as_deref(), Some("v"));
}
