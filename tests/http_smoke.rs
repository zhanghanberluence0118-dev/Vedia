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

fn uuid_suffix() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos()
        .to_string()
}
