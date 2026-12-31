#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(not(windows))]
fn main() {}
#[cfg(windows)]
mod deskbox;
#[cfg(windows)]
mod hub;
#[cfg(windows)]
mod island;
#[cfg(windows)]
mod win32_desktop;
#[cfg(windows)]
use {
    serde_json::{json, Value},
    std::sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    tauri::{
        menu::{CheckMenuItem, Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    },
    tauri_plugin_autostart::ManagerExt,
};
#[cfg(windows)]
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
#[cfg(windows)]
struct Ui {
    island: AtomicBool,
    boxes: AtomicBool,
    auto: CheckMenuItem<tauri::Wry>,
}
#[cfg(windows)]
fn window<'a>(
    app: &'a AppHandle,
    label: &str,
    path: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let url = format!("http://127.0.0.1:4318{path}").parse().unwrap();
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .on_navigation(|u| u.origin().ascii_serialization() == "http://127.0.0.1:4318")
        .title("未定义")
        .visible(false)
        .focused(false)
}
#[cfg(windows)]
fn overlay<'a>(
    app: &'a AppHandle,
    label: &str,
    path: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    window(app, label, path)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(!label.starts_with("deskbox-"))
        .resizable(false)
}
#[cfg(windows)]
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
#[cfg(windows)]
#[tauri::command]
fn open_main_route(app: AppHandle, route: String, cwd: Option<String>) -> tauri::Result<()> {
    show(&app);
    app.emit_to("main", "native-route", json!({"route":route,"cwd":cwd}))
}
#[cfg(windows)]
#[tauri::command]
fn desktop_status(app: AppHandle) -> tauri::Result<Value> {
    let ui = app.state::<Ui>();
    let auto = app.autolaunch().is_enabled().unwrap_or(false);
    ui.auto.set_checked(auto)?;
    Ok(
        json!({"island":ui.island.load(Ordering::Relaxed),"boxes":ui.boxes.load(Ordering::Relaxed),"auto":auto}),
    )
}
#[cfg(windows)]
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> std::result::Result<(), String> {
    let a = app.autolaunch();
    let r = if enabled { a.enable() } else { a.disable() };
    let _ = desktop_status(app.clone());
    let _ = app.emit_to("main", "native-status", ());
    r.map_err(|e| e.to_string())
}
#[cfg(windows)]
fn toggle(app: &AppHandle, island: bool) -> tauri::Result<()> {
    let ui = app.state::<Ui>();
    let visible = !(if island { &ui.island } else { &ui.boxes }).fetch_xor(true, Ordering::Relaxed);
    for (name, w) in app.webview_windows() {
        if (island && (name == "island" || name.starts_with("pill-")))
            || (!island && name.starts_with("deskbox-"))
        {
            if visible {
                w.show()?
            } else {
                w.hide()?
            }
        }
    }
    app.emit_to("main", "native-status", ())
}
#[cfg(windows)]
#[tauri::command]
fn toggle_island(app: AppHandle) -> tauri::Result<()> {
    toggle(&app, true)
}
#[cfg(windows)]
#[tauri::command]
fn toggle_deskboxes(app: AppHandle) -> tauri::Result<()> {
    toggle(&app, false)
}
#[cfg(windows)]
#[tauri::command]
fn merge_layout(current: Value, patch: Value) -> Value {
    weidingyi::merge(current, patch)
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
                let _ = MessageBoxW(None, &message, w!("未定义"), MB_ICONERROR);
            }
            app.handle().exit(1);
            return Ok(());
        }
    };
    app.manage(Mutex::new(Some(hub)));
    let auto = CheckMenuItem::with_id(
        app,
        "auto",
        "开机静默自启",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let item = |id: &str, name: &str| MenuItem::with_id(app, id, name, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[
            &item("open", "打开「未定义」主工作台")?,
            &item("island", "显示 / 隐藏 屏幕顶部灵动岛")?,
            &item("boxes", "显示 / 隐藏 桌面整理盒子")?,
            &item("new", "新建桌面文件夹盒子…")?,
            &auto,
            &item("quit", "退出 未定义")?,
        ],
    )?;
    app.manage(Ui {
        island: true.into(),
        boxes: true.into(),
        auto,
    });
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("未定义")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|t, e| {
            if matches!(
                e,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show(t.app_handle())
            }
        })
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "island" => {
                let _ = toggle(app, true);
            }
            "boxes" => {
                let _ = toggle(app, false);
            }
            "new" => {
                let _ = open_main_route(app.clone(), "#desktop".into(), None);
            }
            "auto" => {
                let _ = set_autostart(app.clone(), !app.autolaunch().is_enabled().unwrap_or(false));
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    let h = app.handle();
    let main = window(h, "main", "/")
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
    let island = overlay(h, "island", "/desktop-island.html")
        .inner_size(500., 56.)
        .build()?;
    island::dock(&island, 500., 56.)?;
    island.show()?;
    let layout = hub::get("state/desktop").unwrap_or_default();
    island::restore(h, &layout)?;
    deskbox::sync(h, &layout)?;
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
            desktop_status,
            set_autostart,
            toggle_island,
            toggle_deskboxes,
            merge_layout,
            island::island_set_bounds,
            island::detach_island_pill,
            island::move_pill_window,
            island::fuse_island_pill,
            deskbox::sync_deskboxes,
            deskbox::open_box_file
        ])
        .setup(setup);
    let app = builder
        .build(tauri::generate_context!())
        .expect("无法初始化未定义");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(h) = app.try_state::<Mutex<Option<hub::Hub>>>() {
                h.lock().unwrap().take();
            }
        }
    });
}
