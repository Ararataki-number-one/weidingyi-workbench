#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(not(windows))]
fn main() {}
#[cfg(windows)]
mod engine_status;
#[cfg(windows)]
mod engines;
#[cfg(windows)]
mod hub;
#[cfg(windows)]
mod updater;
#[cfg(windows)]
mod win32_desktop;
#[cfg(windows)]
use {
    engines::Action,
    serde_json::{json, Value},
    std::sync::Mutex,
    tauri::{
        menu::{CheckMenuItem, Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
    },
    tauri_plugin_autostart::ManagerExt,
};
#[cfg(windows)]
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[cfg(windows)]
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        if !w.is_maximized().unwrap_or(false) {
            let _ = w.center();
        }
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(windows)]
fn shortcut(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false)
            && w.is_focused().unwrap_or(false)
            && !w.is_minimized().unwrap_or(false)
        {
            let _ = w.hide();
        } else {
            show(app);
        }
    }
}

#[cfg(windows)]
#[tauri::command]
fn open_main_route(app: AppHandle, route: String, cwd: Option<String>) -> tauri::Result<()> {
    show(&app);
    app.emit_to("main", "native-route", json!({"route":route,"cwd":cwd}))
}

#[cfg(windows)]
fn sync_autostart(app: &AppHandle) -> bool {
    let enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let _ = app
        .state::<CheckMenuItem<tauri::Wry>>()
        .set_checked(enabled);
    enabled
}

#[cfg(windows)]
struct EngineMenu {
    island: CheckMenuItem<tauri::Wry>,
    preferences: MenuItem<tauri::Wry>,
    deskbox: CheckMenuItem<tauri::Wry>,
    boxes: MenuItem<tauri::Wry>,
    new_folder: MenuItem<tauri::Wry>,
    settings: MenuItem<tauri::Wry>,
    widget: MenuItem<tauri::Wry>,
}

#[cfg(windows)]
fn sync_engine_menu(app: &AppHandle) {
    // Never wait on the UI thread for an engine stop or a Hub preference write.
    // Release the lock before calling Tauri's main-thread menu APIs.
    let states = {
        let engines = app.state::<Mutex<Option<engines::Engines>>>();
        let Ok(mut guard) = engines.try_lock() else {
            return;
        };
        let Some(engines) = guard.as_mut() else {
            return;
        };
        engines.states()
    };
    let menu = app.state::<EngineMenu>();
    for (item, name, status) in [
        (&menu.island, "灵动岛", states.island),
        (&menu.deskbox, "桌面盒子", states.deskbox),
    ] {
        let _ = item.set_text(status.label(name));
        let _ = item.set_enabled(status.can_toggle());
        let _ = item.set_checked(status.running);
    }
    let _ = menu.preferences.set_enabled(states.island.installed);
    for item in [&menu.boxes, &menu.new_folder, &menu.settings] {
        let _ = item.set_enabled(states.deskbox.installed);
    }
    let _ = menu.widget.set_enabled(states.can_install_widget());
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_status(app: AppHandle) -> std::result::Result<Value, String> {
    let auto = sync_autostart(&app);
    tauri::async_runtime::spawn_blocking(move || {
        engines::with_engines(&app, |e| Ok(e.status(auto)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> std::result::Result<(), String> {
    let a = app.autolaunch();
    let r = if enabled { a.enable() } else { a.disable() };
    sync_autostart(&app);
    let _ = app.emit_to("main", "native-status", ());
    r.map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
fn merge_layout(current: Value, patch: Value) -> Value {
    weidingyi::merge(current, patch)
}

#[cfg(windows)]
fn release<T: Send + 'static>(app: &AppHandle) {
    if let Some(state) = app.try_state::<Mutex<Option<T>>>() {
        let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
        drop(guard.take());
    }
}

#[cfg(windows)]
fn shutdown(app: &AppHandle) {
    release::<engines::Engines>(app);
    release::<hub::Hub>(app);
    release::<win32_desktop::Hotkeys>(app);
}

#[cfg(windows)]
fn tray_action(app: &AppHandle, action: Action) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = engines::run(app.clone(), action).await {
            show(&app);
            let _ = app.emit_to("main", "native-error", err);
        }
    });
}

#[cfg(windows)]
fn setup(app: &mut tauri::App) -> Result<()> {
    let hub = match hub::Hub::start(app.handle()) {
        Ok(hub) => hub,
        Err(err) => {
            use windows::{
                core::{w, HSTRING},
                Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR},
            };
            let message = HSTRING::from(format!("未能启动本机网关。\n{err}"));
            unsafe {
                let _ = MessageBoxW(None, &message, w!("Undef"), MB_ICONERROR);
            }
            app.handle().exit(1);
            return Ok(());
        }
    };
    app.manage(Mutex::new(Some(hub)));
    app.manage(Mutex::new(Some(engines::Engines::start(app.handle())?)));
    let auto = CheckMenuItem::with_id(
        app,
        "auto",
        "开机静默自启",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let item = |id: &str, name: &str| MenuItem::with_id(app, id, name, true, None::<&str>);
    let controls = EngineMenu {
        island: CheckMenuItem::with_id(app, "island", "灵动岛", false, false, None::<&str>)?,
        preferences: item("preferences", "灵动岛：插件商店与偏好设置…")?,
        deskbox: CheckMenuItem::with_id(app, "deskbox", "桌面盒子", false, false, None::<&str>)?,
        boxes: item("boxes", "桌面盒子：显示 / 隐藏")?,
        new_folder: item("new", "桌面盒子：新建文件夹映射…")?,
        settings: item("settings", "桌面盒子：设置与小组件工坊…")?,
        widget: item("widget", "安装 Undef AI 桌面小组件")?,
    };
    let menu = Menu::with_items(
        app,
        &[
            &item("open", "打开 Undef 主工作台")?,
            &controls.island,
            &controls.preferences,
            &controls.deskbox,
            &controls.boxes,
            &controls.new_folder,
            &controls.settings,
            &controls.widget,
            &auto,
            &item("update", "检查更新…")?,
            &item("quit", "退出 Undef")?,
        ],
    )?;
    app.manage(auto);
    app.manage(controls);
    sync_engine_menu(app.handle());
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Undef")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|t, e| match e {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => show(t.app_handle()),
            // Windows opens the menu on button up. Recheck for process exits
            // on button down without a permanent polling timer.
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Down,
                ..
            } => {
                sync_engine_menu(t.app_handle());
                sync_autostart(t.app_handle());
            }
            _ => {}
        })
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "island" => tray_action(app, Action::ToggleIsland),
            "preferences" => tray_action(app, Action::Preferences),
            "deskbox" => tray_action(app, Action::ToggleDeskbox),
            "boxes" => tray_action(app, Action::ToggleBoxes),
            "new" => tray_action(app, Action::NewFolder),
            "settings" => tray_action(app, Action::Settings),
            "widget" => tray_action(app, Action::InstallWidget(engines::Widget::Workbench)),
            "auto" => {
                if let Err(err) =
                    set_autostart(app.clone(), !app.autolaunch().is_enabled().unwrap_or(false))
                {
                    let _ = app.emit_to("main", "native-error", err);
                }
            }
            "update" => {
                show(app);
                let _ = app.emit_to(
                    "main",
                    "native-route",
                    json!({"route":"#settings","action":"check-update"}),
                );
            }
            "quit" => {
                shutdown(app);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    let h = app.handle();
    let url = "http://127.0.0.1:4318/".parse()?;
    let main = WebviewWindowBuilder::new(h, "main", WebviewUrl::External(url))
        .on_navigation(|u| u.origin().ascii_serialization() == "http://127.0.0.1:4318")
        .title("Undef")
        .visible(false)
        .focused(false)
        .inner_size(1200., 800.)
        .center()
        .build()?;
    let w = main.clone();
    main.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = w.hide();
        }
    });
    if !std::env::args().any(|s| s == "--silent") {
        show(h)
    }
    h.manage(Mutex::new(Some(win32_desktop::hotkeys(h.clone())?)));
    Ok(())
}

#[cfg(windows)]
fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--silent")
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            open_main_route,
            win32_desktop::set_titlebar,
            desktop_status,
            set_autostart,
            updater::install_windows_update,
            engines::toggle_island,
            engines::open_island_preferences,
            engines::toggle_deskboxes,
            engines::set_deskbox_running,
            engines::open_deskbox_settings,
            engines::new_deskbox_folder,
            engines::install_deskbox_widget,
            engines::deskbox_command,
            engines::sync_deskboxes,
            engines::save_desktop,
            merge_layout,
        ])
        .setup(setup);
    let app = builder
        .build(tauri::generate_context!())
        .expect("无法初始化 Undef");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            shutdown(app);
        }
    });
}
