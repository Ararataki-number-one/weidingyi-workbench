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
    let enabled = |kind: &str| {
        layout["nativeKinds"][kind].as_bool().unwrap_or_else(|| {
            kind == "folder"
                || (matches!(kind, "notes" | "todo") && layout["nativeWidgets"] != false)
        })
    };
    let mut items = Vec::new();
    if enabled("folder") {
        for (i, folder) in boxes()?.into_iter().enumerate() {
            let Some(id) = folder["id"].as_str() else {
                continue;
            };
            if !layout["nativeBoxes"][id]["enabled"].as_bool().unwrap_or(
                i == 0
                    || layout["nativeBoxes"][id].is_object()
                    || !matches!(id, "scratch" | "documents"),
            ) {
                continue;
            }
            items.push((id.to_owned(), "folder"));
        }
    }
    for kind in ["notes", "music", "weather", "todo"] {
        if enabled(kind) {
            items.push((format!("widget-{kind}"), kind));
        }
    }
    let monitor = app.primary_monitor()?.ok_or("缺少显示器")?;
    let s = monitor.scale_factor();
    let r = monitor.work_area();
    let available = r.size.height as f64 / s - 28.;
    let width_dip = r.size.width as f64 / s;
    let cols = ((width_dip - 12.) / 326.).floor().max(1.) as usize;
    let mut offsets = vec![14.; cols];
    let mut folders = 0;
    let mut names = HashSet::new();
    for (id, kind) in items {
        let id = id.as_str();
        let b = &layout["nativeBoxes"][id];
        if !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            continue;
        }
        let label = format!("deskbox-{id}");
        names.insert(label.clone());
        let col = match kind {
            "folder" => {
                folders += 1;
                if folders == 1 {
                    0
                } else {
                    (2 + (folders - 2) / 2) % cols
                }
            }
            "notes" => 0,
            _ => 1 % cols,
        };
        let standard = ((width_dip - 12.) / cols as f64 - 14.).min(344.);
        let width = b["width"].as_f64().unwrap_or(standard).clamp(260., 2400.);
        let media_height = if enabled("music") { 162. } else { 0. };
        let weather_height = if enabled("weather") {
            (available - media_height - 194.).clamp(268., 336.) + 14.
        } else {
            0.
        };
        let natural = match kind {
            "music" => 148.,
            "weather" => weather_height - 14.,
            "todo" => (available - media_height - weather_height).min(520.),
            "notes" => ((available - 14.) * 0.55).min(460.),
            _ => ((available - 14.) * 0.45).min(360.),
        };
        let height = if b["collapsed"] == true {
            44.
        } else {
            b["height"].as_f64().unwrap_or(natural).clamp(138., 1800.)
        };
        let x = r.position.x
            + ((width_dip - 14. - width - (standard + 14.) * col as f64) * s).round() as i32;
        let y = r.position.y + (offsets[col] * s).round() as i32;
        offsets[col] += height + 14.;
        if let Some(w) = app.get_webview_window(&label) {
            if b["x"].is_null() {
                island::place(&w, x, y, width, height)?;
            }
            w.emit_to(label.clone(), "native-refresh", ())?;
            continue;
        }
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
        let x = b["x"].as_i64().map_or(x, |v| v as i32);
        let y = b["y"].as_i64().map_or(y, |v| v as i32);
        island::place(&w, x, y, width, height)?;
        win32_desktop::material(w.hwnd()?, layout["nativeMaterial"] == "acrylic", true);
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
    execute(&file)
}
fn execute(file: &Path) -> Result<()> {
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

use std::path::PathBuf;
static APPS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn shortcuts(root: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() && depth > 0 {
            shortcuts(&path, depth - 1, out);
        } else if kind.is_file()
            && path
                .extension()
                .and_then(|x| x.to_str())
                .is_some_and(|x| x.eq_ignore_ascii_case("lnk"))
        {
            out.push(path);
        }
    }
}
#[tauri::command]
pub async fn list_apps(window: WebviewWindow) -> Vec<String> {
    if window.label() != "spotlight" {
        return vec![];
    }
    let mut paths = Vec::new();
    for base in ["APPDATA", "ProgramData"]
        .into_iter()
        .filter_map(std::env::var_os)
    {
        shortcuts(
            &PathBuf::from(base).join("Microsoft/Windows/Start Menu/Programs"),
            6,
            &mut paths,
        );
    }
    let title = |p: &PathBuf| {
        p.file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    };
    paths.sort_by_cached_key(|p| title(p).to_lowercase());
    paths.dedup_by(|a, b| title(a) == title(b));
    let names = paths.iter().map(title).collect();
    if let Ok(mut apps) = APPS.lock() {
        *apps = paths;
    }
    names
}
#[tauri::command]
pub async fn launch_app(
    window: WebviewWindow,
    index: usize,
    name: String,
) -> std::result::Result<(), String> {
    if window.label() != "spotlight" {
        return Err("无效窗口".into());
    }
    let path = APPS
        .lock()
        .map_err(|_| "无法读取应用")?
        .get(index)
        .cloned()
        .ok_or("请刷新应用")?;
    if !path.is_file() || path.file_stem().unwrap_or_default().to_string_lossy() != name.as_str() {
        return Err("快捷方式已变更".into());
    }
    execute(&path).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn shell_icons(window: WebviewWindow, keys: Vec<String>) -> Vec<Option<Vec<u8>>> {
    if keys.len() > 24 {
        return vec![];
    }
    let paths: Vec<Option<PathBuf>> = if window.label() == "spotlight" {
        let Ok(apps) = APPS.lock() else { return vec![] };
        keys.iter()
            .map(|k| apps.get(k.parse::<usize>().ok()?).cloned())
            .collect()
    } else if let Some(id) = window.label().strip_prefix("deskbox-") {
        let root = boxes()
            .ok()
            .and_then(|v| v.into_iter().find(|v| v["id"] == id))
            .and_then(|v| Path::new(v["path"].as_str()?).canonicalize().ok());
        let Some(root) = root else { return vec![] };
        keys.iter()
            .map(|k| {
                if k.contains(':')
                    || Path::new(k)
                        .components()
                        .any(|c| !matches!(c, Component::Normal(_)))
                {
                    return None;
                }
                let p = root.join(k).canonicalize().ok()?;
                p.starts_with(&root).then_some(p)
            })
            .collect()
    } else {
        return vec![];
    };
    paths
        .iter()
        .map(|p| win32_desktop::icon_pixels(p.as_ref()?))
        .collect()
}
