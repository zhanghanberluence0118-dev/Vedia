//! The desktop menu forwards commands, never editor state or synthetic key
//! presses. Keep its keyboard ownership and dispatch policy testable without
//! AppKit. The webview still checks the current selection before executing.
#[cfg(all(feature = "desktop", target_os = "macos"))]
pub(crate) mod macos;

use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, OnceLock,
    },
    thread::{self, ThreadId},
    time::{Duration, Instant},
};

const QUIT: &str = "vedia-quit";
const CLOSE: &str = "vedia-close";

enum Row {
    Action(&'static str, &'static str),
    Group(&'static str, &'static [Row]),
    Separator,
}
use Row::*;

const FILE: &[Row] = &[
    Action("project-new", "新建工程"),
    Action("project-open", "打开工程…"),
    Separator,
    Action("project-save", "保存"),
    Action("project-save-as", "另存为…"),
    Separator,
    Group(
        "导入",
        &[
            Action("import-script", "导入分镜表…"),
            Action("import-board", "拆分分镜图…"),
            Action("import-folders", "从文件夹导入…"),
        ],
    ),
    Action("manage-media", "管理素材…"),
    Action("archive-project", "打包工程…"),
    Group(
        "导出",
        &[
            Action("export-video", "导出 MP4…"),
            Separator,
            Action("export-fcpxml", "导出 FCPXML…"),
            Action("export-jianying", "导出剪映草稿…"),
            Separator,
            Action("export-srt", "导出字幕 SRT…"),
            Action("export-csv", "导出分镜表 CSV…"),
        ],
    ),
];
const HISTORY: &[Row] = &[Action("undo", "撤销剪辑"), Action("redo", "重做剪辑")];
const EDIT: &[Row] = &[Action("search-shots", "查找分镜…")];
const CUT: &[Row] = &[
    Action("split", "分割镜头"),
    Action("join", "合并连续片段"),
    Action("trim", "精修剪切点…"),
    Separator,
    Action("duplicate", "复制所选镜头"),
    Action("remove", "删除所选镜头…"),
    Separator,
    Action("mark-in", "设置入点"),
    Action("mark-out", "设置出点"),
    Action("mark-clear", "清除入点和出点"),
    Action("play-marked", "循环播放标记区间"),
    Separator,
    Action("review-note", "添加审片批注…"),
];
const VIEW: &[Row] = &[
    Action("workspace-cut", "剪辑工作区"),
    Action("workspace-select", "选片工作区"),
    Action("workspace-review", "审片工作区"),
    Separator,
    Action("toggle-sidebar", "显示或隐藏分镜列表"),
    Action("toggle-inspector", "显示或隐藏检查器"),
    Action("toggle-timeline", "显示或隐藏时间线"),
    Action("workspace-reset", "还原工作区布局"),
    Separator,
    Action("cinema", "切换专注预览"),
];
const HELP: &[Row] = &[
    Action("palette", "搜索命令…"),
    Action("shortcuts", "键盘快捷键…"),
];

fn contains(rows: &[Row], id: &str) -> bool {
    rows.iter().any(|row| match row {
        Action(name, _) => *name == id,
        Group(_, items) => contains(items, id),
        Separator => false,
    })
}

// Single-key timeline controls and all other editor shortcuts stay in the
// webview. Never install an app-wide shortcut for an unmodified character.
fn accelerator(id: &str) -> Option<&'static str> {
    Some(match id {
        QUIT => "Cmd+Q",
        CLOSE => "Cmd+W",
        "project-new" => "Cmd+N",
        "project-open" => "Cmd+O",
        "project-save" => "Cmd+S",
        "project-save-as" => "Cmd+Shift+S",
        "export-video" => "Cmd+E",
        "undo" => "Cmd+Z",
        "redo" => "Cmd+Shift+Z",
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Detached,
    Blocked,
    Text,
    Project { undo: bool, redo: bool },
}

impl Mode {
    fn new(attached: bool, blocked: bool, typing: bool, undo: bool, redo: bool) -> Self {
        if !attached {
            Self::Detached
        } else if blocked {
            // A native save panel may be editing text outside the webview.
            Self::Blocked
        } else if typing {
            Self::Text
        } else {
            Self::Project { undo, redo }
        }
    }

    fn attached(self) -> bool {
        self != Self::Detached
    }

    fn system_history(self) -> bool {
        !matches!(self, Self::Project { .. })
    }

    fn enabled(self, id: &str) -> bool {
        match id {
            QUIT | CLOSE => true,
            "undo" => matches!(self, Self::Project { undo: true, .. }),
            "redo" => matches!(self, Self::Project { redo: true, .. }),
            _ => {
                matches!(self, Self::Text | Self::Project { .. })
                    && [FILE, EDIT, CUT, VIEW, HELP]
                        .iter()
                        .any(|rows| contains(rows, id))
            }
        }
    }
}

// Always keep the close path independent of the JS menu listener. macOS's
// predefined Quit invokes terminate: and skips the window's save guard.
#[derive(Debug, PartialEq, Eq)]
enum Route<'a> {
    RequestClose,
    Emit(&'a str),
    Ignore,
}

fn route(mode: Mode, id: &str) -> Route<'_> {
    match id {
        QUIT | CLOSE => Route::RequestClose,
        _ if mode.enabled(id) => Route::Emit(id),
        _ => Route::Ignore,
    }
}

// No repeated UI work on keystrokes. A failed activation or partial update
// restores the system menu and leaves editor shortcuts with the webview.
fn reconcile(
    previous: Option<Mode>,
    next: Mode,
    mut render: impl FnMut(Option<Mode>, Mode) -> bool,
) -> Option<Mode> {
    if previous == Some(next) || render(previous, next) {
        Some(next)
    } else if next.attached() && render(None, Mode::Detached) {
        Some(Mode::Detached)
    } else {
        None
    }
}

// The usual WKWebView IPC path is already on the UI thread. Record it at
// setup, so that even a runtime that queues run_on_main_thread unconditionally
// never makes the UI wait on itself. Only off-thread callers await a reply.
#[derive(Default)]
struct Requests {
    main: OnceLock<ThreadId>,
    latest: AtomicU64,
}

type Task = Box<dyn FnOnce() + Send>;

impl Requests {
    fn start(&self) {
        let _ = self.main.set(thread::current().id());
    }

    fn submit(
        self: &Arc<Self>,
        mode: Mode,
        wait: Duration,
        dispatch: impl Fn(Task) -> bool,
        apply: impl Fn(Mode) -> bool + Clone + Send + 'static,
    ) -> bool {
        let request = self.latest.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let Some(main) = self.main.get() else {
            return false;
        };
        if *main == thread::current().id() {
            return apply(mode);
        }

        let start = Instant::now();
        let (tx, rx) = mpsc::sync_channel(1);
        let pending = self.clone();
        let commit = apply.clone();
        if !dispatch(Box::new(move || {
            if pending.latest.load(Ordering::Relaxed) == request {
                let next = if start.elapsed() < wait {
                    mode
                } else {
                    Mode::Detached
                };
                let _ = tx.try_send(commit(next));
            }
        })) || !mode.attached()
        {
            return false;
        }
        match rx.recv_timeout(wait.saturating_sub(start.elapsed())) {
            Ok(ready) => ready,
            Err(_) => {
                // A native update may have started just before the deadline.
                // Give keys back to JS unless a later edit or reload won.
                let pending = self.clone();
                dispatch(Box::new(move || {
                    if pending.latest.load(Ordering::Relaxed) == request {
                        apply(Mode::Detached);
                    }
                }));
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn collect(items: &[Row], ids: &mut HashSet<&'static str>) {
        assert!(!matches!(items.first(), None | Some(Separator)));
        assert!(!matches!(items.last(), Some(Separator)));
        for row in items {
            match row {
                Action(id, name) => {
                    assert!(!name.is_empty());
                    assert!(ids.insert(id), "duplicate {id}");
                }
                Group(title, rows) => {
                    assert!(!title.is_empty());
                    collect(rows, ids);
                }
                Separator => {}
            }
        }
    }

    #[test]
    fn command_ids_are_unique_and_shortcuts_leave_typing_and_transport_alone() {
        let mut ids = HashSet::new();
        for items in [FILE, HISTORY, EDIT, CUT, VIEW, HELP] {
            collect(items, &mut ids);
        }
        let active = Mode::Project {
            undo: true,
            redo: true,
        };
        let mut keys = HashSet::new();
        for id in ids {
            assert_eq!(route(active, id), Route::Emit(id));
            assert_eq!(route(Mode::Blocked, id), Route::Ignore);
            assert_eq!(route(Mode::Detached, id), Route::Ignore);
            if let Some(key) = accelerator(id) {
                assert!(keys.insert(key), "duplicate {key}");
            }
        }
        assert_eq!(
            keys,
            HashSet::from([
                "Cmd+N",
                "Cmd+O",
                "Cmd+S",
                "Cmd+Shift+S",
                "Cmd+E",
                "Cmd+Z",
                "Cmd+Shift+Z"
            ])
        );
        assert_eq!(route(active, "other-plugin"), Route::Ignore);
        assert_eq!(route(active, "copy"), Route::Ignore);
    }

    #[test]
    fn system_text_history_and_project_history_never_share_a_shortcut() {
        for bits in 0..32 {
            let flag = |mask| bits & mask != 0;
            let mode = Mode::new(flag(1), flag(2), flag(4), flag(8), flag(16));
            let project = flag(1) && !flag(2) && !flag(4);
            assert_eq!(mode.attached(), flag(1));
            assert_eq!(mode.system_history(), !project);
            assert_eq!(mode.enabled("undo"), project && flag(8));
            assert_eq!(mode.enabled("redo"), project && flag(16));
            assert_eq!(mode.enabled("project-save"), flag(1) && !flag(2));
            for (id, shortcut) in [(QUIT, "Cmd+Q"), (CLOSE, "Cmd+W")] {
                assert_eq!(accelerator(id), Some(shortcut));
                assert_eq!(route(mode, id), Route::RequestClose);
            }
        }
    }

    #[test]
    fn listener_lifecycle_is_idempotent_and_failed_updates_restore_the_fallback() {
        let initial = reconcile(None, Mode::Detached, |_, _| true);
        let active = reconcile(initial, Mode::Text, |_, _| true);
        assert_eq!(
            reconcile(active, Mode::Text, |_, _| panic!("unnecessary update")),
            active
        );
        let mut calls = vec![];
        let fallback = reconcile(active, Mode::Blocked, |from, to| {
            calls.push((from, to));
            to == Mode::Detached
        });
        assert_eq!(calls, [(active, Mode::Blocked), (None, Mode::Detached)]);
        assert_eq!(fallback, initial);
        assert_eq!(reconcile(active, Mode::Detached, |_, _| true), initial);
        assert_eq!(reconcile(initial, Mode::Text, |_, _| false), None);
        assert_eq!(reconcile(None, Mode::Text, |_, _| true), active);
    }

    #[test]
    fn the_ui_never_waits_and_worker_updates_are_acknowledged() {
        let requests = Arc::new(Requests::default());
        let direct = |_: Task| panic!("main thread must not dispatch to itself");
        assert!(!requests.submit(Mode::Text, Duration::ZERO, direct, Mode::attached));
        requests.start();
        assert!(requests.submit(Mode::Text, Duration::ZERO, direct, Mode::attached));
        let (tx, rx) = mpsc::channel::<Task>();
        let worker = thread::spawn(move || {
            requests.submit(
                Mode::Text,
                Duration::from_secs(5),
                |task| tx.send(task).is_ok(),
                Mode::attached,
            )
        });
        rx.recv_timeout(Duration::from_secs(5)).unwrap()();
        assert!(worker.join().unwrap());
    }

    #[test]
    fn delayed_requests_cannot_restore_shortcuts_after_expiry_or_reload() {
        for superseded in [false, true] {
            let requests = Arc::new(Requests::default());
            requests.start();
            let remote = requests.clone();
            let (tx, rx) = mpsc::channel::<Task>();
            let (applied, results) = mpsc::channel();
            let worker = thread::spawn(move || {
                remote.submit(
                    Mode::Text,
                    Duration::ZERO,
                    |task| tx.send(task).is_ok(),
                    move |mode| {
                        applied.send(mode).unwrap();
                        mode.attached()
                    },
                )
            });
            assert!(!worker.join().unwrap());
            if superseded {
                assert!(!requests.submit(
                    Mode::Detached,
                    Duration::ZERO,
                    |_| unreachable!(),
                    Mode::attached,
                ));
            }
            for task in rx {
                task();
            }
            let modes = results.into_iter().collect::<Vec<_>>();
            assert_eq!(modes.is_empty(), superseded);
            assert!(modes.iter().all(|mode| *mode == Mode::Detached));
        }
    }
}
