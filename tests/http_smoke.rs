use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use std::fs;
use tower::ServiceExt;
use vedia::api::{new_state, router};

#[tokio::test]
async fn homepage_and_create_project() {
    let parent = std::env::temp_dir().join(format!("vedia-http-{}", uuid_suffix()));
    let _ = fs::remove_dir_all(&parent);
    fs::create_dir_all(&parent).unwrap();
    let app = router(new_state());
    let response = app
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let html = String::from_utf8(bytes.to_vec()).unwrap();
    assert!(html.contains("Vedia"));
    assert!(html.contains("不连接外部生成平台"));

    let app = router(new_state());
    let body = serde_json::json!({
        "name": "竖屏试播",
        "parent_dir": parent,
        "aspect": "9:16",
        "fps": "25/1"
    });
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/projects")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{:?}", response.status());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(value["project"]["schema_version"], 1);
    assert_eq!(value["project"]["settings"]["width"], 1080);
    assert_eq!(value["project"]["settings"]["height"], 1920);
    assert_eq!(value["project"]["timebase"], "1000000/1");
    assert_eq!(
        value["project"]["episodes"][0]["tracks"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    let dir = value["project_dir"].as_str().unwrap();
    assert!(std::path::Path::new(dir).join("project.json").is_file());
    let _ = fs::remove_dir_all(&parent);
    let _ = fs::remove_dir_all(dir);
}

#[tokio::test]
async fn import_returns_while_probe_is_still_queued() {
    let parent = std::env::temp_dir().join(format!("vedia-import-{}", uuid_suffix()));
    let _ = fs::remove_dir_all(&parent);
    fs::create_dir_all(&parent).unwrap();
    let sample = parent.join("clip.mp4");
    let status = std::process::Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=320x180:r=25:d=1",
            "-c:v",
            "mpeg4",
            "-q:v",
            "8",
            "-an",
        ])
        .arg(&sample)
        .status()
        .unwrap();
    assert!(status.success());
    let state = new_state();
    let app = router(state);
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/projects")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&serde_json::json!({
                        "name": "导入",
                        "parent_dir": parent,
                        "aspect": "16:9",
                        "fps": "25/1"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::OK);
    let bytes = fs::read(&sample).unwrap();
    let mut body = Vec::new();
    body.extend(b"------vedia\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.mp4\"\r\nContent-Type: video/mp4\r\n\r\n");
    body.extend(&bytes);
    body.extend(b"\r\n------vedia--\r\n");
    let imported = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/import")
                .header("content-type", "multipart/form-data; boundary=----vedia")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(imported.status(), StatusCode::OK);
    let payload: serde_json::Value =
        serde_json::from_slice(&imported.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(payload["project"].is_object(), "导入时编辑器还在");
    assert!(payload["project"]["assets"].as_array().unwrap().is_empty());
    let job = &payload["import_jobs"][0];
    assert_eq!(job["name"], "clip.mp4");
    assert_eq!(job["stage"], "queued");
    let mut seen = false;
    for _ in 0..40 {
        let session = app
            .clone()
            .oneshot(Request::builder().uri("/api/session").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_slice(&session.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let assets = value["project"]["assets"].as_array().unwrap();
        if assets.len() == 1 {
            assert_eq!(assets[0]["derived"]["proxy_status"], "pending");
            seen = true;
            break;
        }
        let failed = value["import_jobs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|job| job["stage"] == "failed");
        assert!(!failed, "{value}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(seen, "探测完成后素材进入素材库");
    let junk = parent.join("notes.mp4");
    fs::write(&junk, b"not really a video").unwrap();
    let mut body = Vec::new();
    body.extend(b"------vedia\r\nContent-Disposition: form-data; name=\"file\"; filename=\"notes.mp4\"\r\nContent-Type: video/mp4\r\n\r\n");
    body.extend(fs::read(&junk).unwrap());
    body.extend(b"\r\n------vedia--\r\n");
    let rejected = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/import")
                .header("content-type", "multipart/form-data; boundary=----vedia")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::OK);
    let mut failed_message = String::new();
    for _ in 0..40 {
        let session = app
            .clone()
            .oneshot(Request::builder().uri("/api/session").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_slice(&session.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(value["project"]["assets"].as_array().unwrap().len(), 1);
        if let Some(job) = value["import_jobs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|job| job["name"] == "notes.mp4" && job["stage"] == "failed")
        {
            failed_message = job["error"].as_str().unwrap_or("").to_string();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(
        failed_message.contains("无法读取") || failed_message.contains("探测") || failed_message.contains("视频"),
        "{failed_message}"
    );
    let _ = fs::remove_dir_all(&parent);
}

fn uuid_suffix() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos()
        .to_string()
}
