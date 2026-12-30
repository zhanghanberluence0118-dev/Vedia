//! Install the system commands first. The webview subscribes before enabling
//! workbench shortcuts. A reload or explicit detach returns to the system set.
use super::*;
use std::sync::Mutex;
use tauri::{
    menu::{
        AboutMetadata, Menu, MenuItem, MenuItemKind, PredefinedMenuItem as Native, Submenu,
        HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    },
    webview::PageLoadEvent,
    AppHandle, Builder, Emitter, Manager, WebviewWindow, Wry,
};

const MAIN: &str = "main";
const EDIT_ID: &str = "vedia-edit";

#[derive(Default)]
struct Installed {
    mode: Mutex<Option<Mode>>,
    requests: Arc<Requests>,
}

impl Installed {
    fn current(&self) -> Option<Mode> {
        *self.mode.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn append(app: &AppHandle, menu: &Submenu<Wry>, rows: &[Row], mode: Mode) -> tauri::Result<()> {
    for row in rows {
        match row {
            Action(id, title) => menu.append(&MenuItem::with_id(
                app,
                *id,
                title,
                mode.enabled(id),
                accelerator(id),
            )?)?,
            Group(title, rows) => {
                let group = Submenu::new(app, title, true)?;
                append(app, &group, rows, mode)?;
                menu.append(&group)?;
            }
            Separator => menu.append(&Native::separator(app)?)?,
        }
    }
    Ok(())
}

fn quit(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, QUIT, "退出 Vedia", true, accelerator(QUIT))
}

fn close(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, CLOSE, "关闭窗口", true, accelerator(CLOSE))
}

fn application(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let about = AboutMetadata {
        name: Some("Vedia".into()),
        version: Some(app.package_info().version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    Submenu::with_items(
        app,
        "Vedia",
        true,
        &[
            &Native::about(app, Some("关于 Vedia"), Some(about))?,
            &Native::separator(app)?,
            &Native::services(app, Some("服务"))?,
            &Native::separator(app)?,
            &Native::hide(app, Some("隐藏 Vedia"))?,
            &Native::hide_others(app, Some("隐藏其他"))?,
            &Native::show_all(app, Some("显示全部"))?,
            &Native::separator(app)?,
            &quit(app)?,
        ],
    )
}

fn edit(app: &AppHandle, mode: Mode) -> tauri::Result<Submenu<Wry>> {
    let menu = Submenu::with_id(app, EDIT_ID, "编辑", true)?;
    if mode.system_history() {
        menu.append_items(&[
            &Native::undo(app, Some("撤销"))?,
            &Native::redo(app, Some("重做"))?,
        ])?;
    } else {
        append(app, &menu, HISTORY, mode)?;
    }
    menu.append_items(&[
        &Native::separator(app)?,
        &Native::cut(app, Some("剪切"))?,
        &Native::copy(app, Some("拷贝"))?,
        &Native::paste(app, Some("粘贴"))?,
        &Native::paste_and_match_style(app, Some("粘贴并匹配样式"))?,
    ])?;
    if mode.system_history() {
        // Outside a field, Cmd+A selects visible shots in the focused list.
        menu.append(&Native::select_all(app, Some("全选"))?)?;
    }
    if mode.attached() {
        menu.append(&Native::separator(app)?)?;
        append(app, &menu, EDIT, mode)?;
    }
    Ok(menu)
}

fn install(app: &AppHandle, mode: Mode) -> tauri::Result<()> {
    let file = Submenu::new(app, "文件", true)?;
    let view = Submenu::new(app, "显示", true)?;
    // Tauri uses these IDs to set NSApp.windowsMenu and NSApp.helpMenu.
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "窗口",
        true,
        &[
            &Native::minimize(app, Some("最小化"))?,
            &Native::maximize(app, Some("缩放"))?,
            &Native::separator(app)?,
            &Native::bring_all_to_front(app, Some("前置全部窗口"))?,
        ],
    )?;
    let help = Submenu::with_id(app, HELP_SUBMENU_ID, "帮助", true)?;
    if mode.attached() {
        append(app, &file, FILE, mode)?;
        file.append(&Native::separator(app)?)?;
        append(app, &view, VIEW, mode)?;
        view.append(&Native::separator(app)?)?;
        append(app, &help, HELP, mode)?;
    }
    file.append(&close(app)?)?;
    view.append(&Native::fullscreen(app, Some("切换全屏"))?)?;
    let menu = Menu::with_items(app, &[&application(app)?, &file, &edit(app, mode)?])?;
    if mode.attached() {
        let cut = Submenu::new(app, "剪辑", true)?;
        append(app, &cut, CUT, mode)?;
        menu.append(&cut)?;
    }
    menu.append_items(&[&view, &window, &help])?;
    app.set_menu(menu)?;
    Ok(())
}

// A failure creating even the system set (for example its Services menu)
// must not restore Tauri's unguarded Quit or leave stale project shortcuts.
fn minimal(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &Submenu::with_items(app, "Vedia", true, &[&quit(app)?])?,
            &Submenu::with_items(app, "文件", true, &[&close(app)?])?,
            &edit(app, Mode::Detached)?,
        ],
    )?;
    app.set_menu(menu)?;
    Ok(())
}

fn refresh(items: Vec<MenuItemKind<Wry>>, from: Mode, to: Mode) -> tauri::Result<()> {
    for item in items {
        match item {
            MenuItemKind::Submenu(group) => refresh(group.items()?, from, to)?,
            MenuItemKind::MenuItem(action) => {
                let id = action.id().as_ref();
                if from.enabled(id) != to.enabled(id) {
                    action.set_enabled(to.enabled(id))?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn render(app: &AppHandle, previous: Option<Mode>, mode: Mode) -> tauri::Result<()> {
    let (Some(previous), Some(menu)) = (previous, app.menu()) else {
        return install(app, mode);
    };
    if !previous.attached() || !mode.attached() {
        return install(app, mode);
    }
    if previous.system_history() != mode.system_history() {
        // Clearing an accelerator in place leaves its key equivalent on
        // macOS with muda 0.22. Construct the replacement off the menu bar,
        // then remove the old one before attaching its successor.
        let next = edit(app, mode)?;
        let items = menu.items()?;
        let Some((index, MenuItemKind::Submenu(current))) = items
            .iter()
            .enumerate()
            .find(|(_, item)| item.id() == EDIT_ID)
        else {
            return install(app, mode);
        };
        menu.remove(current)?;
        if let Err(error) = menu.insert(&next, index) {
            let _ = menu.insert(current, index);
            return Err(error);
        }
    }
    refresh(menu.items()?, previous, mode)
}

// All AppKit mutations in a transition run in the same main-thread turn.
// Do not hold a state lock while calling a native menu or webview.
fn update(app: &AppHandle, next: Mode) -> bool {
    let state = app.state::<Installed>();
    let applied = reconcile(state.current(), next, |from, to| {
        if let Err(error) = render(app, from, to) {
            eprintln!("Vedia 系统菜单更新失败：{error}");
            to == Mode::Detached && minimal(app).is_ok()
        } else {
            true
        }
    });
    *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = applied;
    applied.is_some_and(Mode::attached)
}

fn request(app: &AppHandle, mode: Mode) -> bool {
    let target = app.clone();
    app.state::<Installed>().requests.submit(
        mode,
        Duration::from_secs(2),
        |task| app.run_on_main_thread(task).is_ok(),
        move |mode| update(&target, mode),
    )
}

#[tauri::command]
pub(crate) fn edit_context(
    window: WebviewWindow,
    typing: bool,
    can_undo: bool,
    can_redo: bool,
    blocked: bool,
    attached: Option<bool>,
) -> bool {
    if window.label() != MAIN {
        return false;
    }
    let mode = Mode::new(
        attached.unwrap_or(true),
        blocked,
        typing,
        can_undo,
        can_redo,
    );
    request(window.app_handle(), mode)
}

pub(crate) fn configure(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .enable_macos_default_menu(false)
        .manage(Installed::default())
        .setup(|app| {
            // A menu failure must never abort application startup.
            app.state::<Installed>().requests.start();
            update(app.handle(), Mode::Detached);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == MAIN && matches!(payload.event(), PageLoadEvent::Started) {
                request(webview.app_handle(), Mode::Detached);
            }
        })
        .on_menu_event(|app, event| {
            let Some(window) = app.get_webview_window(MAIN) else {
                return;
            };
            let mode = app.state::<Installed>().current().unwrap_or(Mode::Detached);
            match route(mode, event.id().as_ref()) {
                Route::RequestClose => {
                    let _ = window.close();
                }
                Route::Emit(id) => {
                    let _ = window.emit_to(MAIN, "vedia:menu", id);
                }
                Route::Ignore => {}
            }
        })
}
