use std::fs;
use vedia_lib::{
    documents::export_document,
    model::{Project, ReviewMark, Shot, Take, TakeRating},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

#[test]
fn review_round_trip_and_retake_handoff() {
    let dir = std::env::temp_dir().join(format!("vedia-review-{}", new_id()));
    let file = dir.join("旧版.json");
    let output = dir.join("重做.csv");
    let mut p = Project::new("审片", "9:16", "25/1");
    save_project_file(&file, &mut p).unwrap();
    assert!(!fs::read_to_string(&file).unwrap().contains("review_marks"));
    let mut p = load_project_file(&file).unwrap();
    let shots = &mut p.episodes[0].scenes[0].shots;
    shots.push(Shot::new(2, "转身"));
    let shot = &mut shots[1];
    shot.picture_takes.push(Take {
        id: "new".into(),
        asset_id: new_id(),
        label: "v2".into(),
        trim_in_us: 400_000,
        trim_out_us: 2_400_000,
        volume: 1.0,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
        origin: None,
    });
    shot.active_picture_id = Some("new".into());
    let mark = ReviewMark {
        id: new_id(),
        category: "人物".into(),
        text: "耳环, 左边\n补拍".into(),
        offset_us: 800_000,
        picture_id: Some("new".into()),
        voice_id: None,
        picture_in_us: 0,
        voice_in_us: 0,
        redo: true,
        resolved: false,
    };
    shot.review_marks = vec![
        ReviewMark {
            id: new_id(),
            picture_id: Some("old".into()),
            text: "=old".into(),
            ..mark.clone()
        },
        ReviewMark {
            id: new_id(),
            resolved: true,
            ..mark.clone()
        },
        ReviewMark {
            id: new_id(),
            redo: false,
            ..mark.clone()
        },
        mark,
    ];
    save_project_file(&file, &mut p).unwrap();
    let mut reopened = load_project_file(&file).unwrap();
    export_document(&reopened, &output, "retakes").unwrap();
    let rows: Vec<_> = csv::Reader::from_path(&output)
        .unwrap()
        .records()
        .map(Result::unwrap)
        .collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(&rows[0][3], "00:00:03,400");
    assert_eq!(&rows[0][4], "待补镜");
    assert_eq!(&rows[0][6], "耳环, 左边\n补拍");
    assert_eq!(&rows[1][3], "00:00:03,800");
    assert_eq!(&rows[1][4], "待复核 · 画面已更换");
    assert_eq!(&rows[1][6], "'=old");
    let previous = fs::read(&output).unwrap();
    reopened.episodes[0].scenes[0].shots[1].review_marks.clear();
    assert_eq!(
        export_document(&reopened, &output, "retakes")
            .unwrap_err()
            .code,
        "empty_retakes"
    );
    assert_eq!(fs::read(&output).unwrap(), previous);
    fs::remove_dir_all(dir).unwrap();
}
