use super::*;
use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};
use weidingyi::{clamp_axis, magnetic};
const IDS: [&str; 5] = ["ai", "net", "sys", "timer", "clip"];
pub fn place(w: &WebviewWindow, x: i32, y: i32, width: f64, height: f64) -> tauri::Result<Value> {
    let m = w
        .monitor_from_point(x.into(), y.into())?
        .or(w.primary_monitor()?)
        .ok_or(tauri::Error::WindowNotFound)?;
    let r = m.work_area();
    let s = m.scale_factor();
    let size = PhysicalSize::new(
        ((width * s) as u32).min(r.size.width),
        ((height * s) as u32).min(r.size.height),
    );
    let pos = PhysicalPosition::new(
        clamp_axis(x, r.position.x, r.size.width, size.width),
        clamp_axis(y, r.position.y, r.size.height, size.height),
    );
    w.set_position(pos)?;
    w.set_size(size)?;
    Ok(json!({"x":pos.x,"y":pos.y}))
}
pub fn dock(w: &WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    if let Some(m) = w.primary_monitor()? {
        let s = m.scale_factor();
        let size: PhysicalSize<u32> = LogicalSize::new(width, height).to_physical(s);
        let p = m.position();
        w.set_size(size)?;
        w.set_position(PhysicalPosition::new(
            p.x + (m.size().width as i32 - size.width as i32) / 2,
            p.y + (8. * s) as i32,
        ))?;
        let hwnd = w.hwnd()?;
        let d = (if height <= 56. { height } else { 44. } * s) as i32;
        unsafe {
            use windows::Win32::Graphics::Gdi::*;
            let region =
                CreateRoundRectRgn(0, 0, size.width as i32 + 1, size.height as i32 + 1, d, d);
            if SetWindowRgn(hwnd, Some(region), true) == 0 {
                let _ = DeleteObject(region.into());
            }
        }
    }
    Ok(())
}
#[tauri::command]
pub fn island_set_bounds(window: WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    if window.label() == "island" {
        dock(&window, width.clamp(360., 640.), height.clamp(56., 600.))?
    } else if window.label().starts_with("pill-") {
        let p = window.outer_position()?;
        place(
            &window,
            p.x,
            p.y,
            width.clamp(220., 500.),
            height.clamp(78., 500.),
        )?;
    }
    Ok(())
}
fn pill(app: &AppHandle, id: &str, x: i32, y: i32) -> tauri::Result<Value> {
    if !IDS.contains(&id) {
        return Err(tauri::Error::WindowNotFound);
    }
    let name = format!("pill-{id}");
    let w = match app.get_webview_window(&name) {
        Some(w) => w,
        None => overlay(app, &name, &format!("/desktop-island.html?pill={id}"))
            .inner_size(220., 78.)
            .build()?,
    };
    let pos = place(&w, x, y, 220., 78.)?;
    if app.state::<Ui>().island.load(Ordering::Relaxed) {
        w.show()?
    }
    Ok(pos)
}
pub fn restore(app: &AppHandle, layout: &Value) -> tauri::Result<()> {
    for id in IDS {
        let v = &layout["nativeDetached"][id];
        if let (Some(x), Some(y)) = (v["x"].as_i64(), v["y"].as_i64()) {
            pill(app, id, x as i32, y as i32)?;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn detach_island_pill(
    window: WebviewWindow,
    pill_id: String,
    screen_x: i32,
    screen_y: i32,
) -> tauri::Result<Value> {
    let app = window.app_handle();
    let p = window
        .cursor_position()
        .unwrap_or(PhysicalPosition::new(screen_x.into(), screen_y.into()));
    let scale = window
        .monitor_from_point(p.x, p.y)?
        .map_or(1., |m| m.scale_factor());
    pill(
        app,
        &pill_id,
        (p.x - 110. * scale) as i32,
        (p.y - 39. * scale) as i32,
    )
}
#[tauri::command]
pub fn move_pill_window(
    window: WebviewWindow,
    offset_x: f64,
    offset_y: f64,
) -> tauri::Result<Value> {
    if !window.label().starts_with("pill-") {
        return Err(tauri::Error::WindowNotFound);
    }
    let p = window.cursor_position()?;
    let s = window
        .monitor_from_point(p.x, p.y)?
        .map_or(1., |m| m.scale_factor());
    let x = p.x - offset_x * s;
    let y = p.y - offset_y * s;
    let mut pos = place(&window, x as i32, y as i32, 220., 78.)?;
    let near = window.primary_monitor()?.is_some_and(|m| {
        let center = m.position().x as f64 + m.size().width as f64 / 2.;
        magnetic(
            (x + 110. * s - center) / m.scale_factor(),
            (y - m.position().y as f64) / m.scale_factor(),
        )
    });
    pos["near"] = json!(near);
    window.emit_to("island", "island:magnetic", near)?;
    Ok(pos)
}
#[tauri::command]
pub async fn fuse_island_pill(app: AppHandle, pill_id: String) -> tauri::Result<()> {
    app.emit_to("island", "island:magnetic", false)?;
    if let Some(w) = app.get_webview_window(&format!("pill-{pill_id}")) {
        w.destroy()?
    }
    Ok(())
}
