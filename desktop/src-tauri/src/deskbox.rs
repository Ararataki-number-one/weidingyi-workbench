use super::*;
use std::{
    collections::HashSet,
    os::windows::ffi::OsStrExt,
    path::{Component, Path},
};
use windows::{
    core::PCWSTR,
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

fn boxes() -> Result<Vec<Value>> {
    Ok(hub::get("deskbox/boxes")?["boxes"]
        .as_array()
        .ok_or("无法读取映射")?
        .clone())
}
pub fn sync(app: &AppHandle, layout: &Value) -> Result<()> {
    let mut items = boxes()?;
    if layout["nativeWidgets"] != false {
        items.push(json!({"id":"widget-productivity"}))
    }
    let mut names = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let id = item["id"].as_str().ok_or("缺少盒子 ID")?;
        let b = &layout["nativeBoxes"][id];
        if b["enabled"] == false
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            continue;
        }
        let label = format!("deskbox-{id}");
        names.insert(label.clone());
        if let Some(w) = app.get_webview_window(&label) {
            w.emit_to(label.clone(), "native-refresh", ())?;
            continue;
        }
        let kind = if id == "widget-productivity" {
            "widgets"
        } else {
            "folder"
        };
        let width = b["width"].as_f64().unwrap_or(330.).clamp(260., 2400.);
        let height = if b["collapsed"] == true {
            44.
        } else {
            b["height"].as_f64().unwrap_or(304.).clamp(180., 1800.)
        };
        let w = overlay(
            app,
            &label,
            &format!("/desktop-box.html?id={id}&kind={kind}"),
        )
        .resizable(true)
        .min_inner_size(260., 44.)
        .minimizable(false)
        .maximizable(false)
        .inner_size(width, height)
        .build()?;
        let m = w.primary_monitor()?.ok_or("缺少显示器")?;
        let s = m.scale_factor();
        let r = m.work_area();
        let cols = ((r.size.width as f64 / s - 16.) / 346.).floor().max(1.) as usize;
        let x = b["x"]
            .as_i64()
            .map(|n| n as i32)
            .unwrap_or(r.position.x + ((16 + 346 * (i % cols)) as f64 * s) as i32);
        let y = b["y"]
            .as_i64()
            .map(|n| n as i32)
            .unwrap_or(r.position.y + ((78 + 320 * (i / cols)) as f64 * s) as i32);
        island::place(&w, x, y, width, height)?;
        let app = app.clone();
        w.clone().run_on_main_thread(move || {
            if let Ok(hwnd) = w.hwnd() {
                if win32_desktop::pin_to_desktop_layer(hwnd).is_ok()
                    && app.state::<Ui>().boxes.load(Ordering::Relaxed)
                {
                    let _ = w.show();
                }
            }
        })?;
    }
    for (name, w) in app.webview_windows() {
        if name.starts_with("deskbox-") && !names.contains(&name) {
            w.destroy()?
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn sync_deskboxes(app: AppHandle) -> std::result::Result<(), String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    hub::get("state/desktop")
        .and_then(|v| sync(&app, &v))
        .map_err(|e| e.to_string())
}

fn open(window: &WebviewWindow, relative: &str) -> Result<()> {
    let id = window.label().strip_prefix("deskbox-").ok_or("无效窗口")?;
    let folder = boxes()?
        .into_iter()
        .find(|v| v["id"] == id)
        .ok_or("映射已移除")?;
    let base = Path::new(folder["path"].as_str().ok_or("无效目录")?);
    if relative.contains(':')
        || relative.contains('\0')
        || Path::new(relative)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("无效路径".into());
    }
    let root = base.canonicalize()?;
    let file = root.join(relative).canonicalize()?;
    if !file.starts_with(&root) || !file.is_file() {
        return Err("文件越界或不存在".into());
    }
    let ext = file
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "json"
            | "csv"
            | "log"
            | "pdf"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "docx"
            | "xlsx"
            | "pptx"
            | "mp3"
            | "wav"
            | "mp4"
            | "mov"
            | "rs"
            | "toml"
    ) {
        return Err("请在资源管理器中打开此文件".into());
    }
    let path: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
    let result =
        unsafe { ShellExecuteW(None, None, PCWSTR(path.as_ptr()), None, None, SW_SHOWNORMAL) };
    if result.0 as isize <= 32 {
        return Err("未找到默认应用".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn open_box_file(
    window: WebviewWindow,
    relative: String,
) -> std::result::Result<(), String> {
    open(&window, &relative).map_err(|e| e.to_string())
}
