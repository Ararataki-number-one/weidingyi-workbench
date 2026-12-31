use windows::Win32::{
    Foundation::*,
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

// Installed on the GUI thread, with no borrowed Rust data in the callback.
unsafe extern "system" fn bottom(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    match msg {
        WM_WINDOWPOSCHANGING if lp.0 != 0 => {
            let pos = &mut *(lp.0 as *mut WINDOWPOS);
            if !pos.flags.contains(SWP_NOZORDER) {
                pos.hwndInsertAfter = HWND_BOTTOM;
            }
        }
        WM_SYSCOMMAND if wp.0 as u32 & 0xfff0 == SC_MINIMIZE => return LRESULT(0),
        WM_SIZE if wp.0 as u32 == SIZE_MINIMIZED => {
            let _ = PostMessageW(Some(hwnd), WM_APP + 73, WPARAM(0), LPARAM(0));
        }
        n if n == WM_APP + 73 => {
            if IsIconic(hwnd).as_bool() && IsWindowVisible(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            return LRESULT(0);
        }
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(bottom), id);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}
pub fn pin_to_desktop_layer(hwnd: HWND) -> windows::core::Result<()> {
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            (style | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize),
        );
        SetWindowSubclass(hwnd, Some(bottom), 1, 0).ok()?;
        SetWindowPos(
            hwnd,
            Some(HWND_BOTTOM),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )
    }
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: HWND,
        attr: u32,
        value: *const std::ffi::c_void,
        size: u32,
    ) -> i32;
}
pub fn material(hwnd: HWND, acrylic: bool, dark: bool) {
    // Immersive dark mode, rounded corners, then system backdrop type.
    for (attr, value) in [
        (20, i32::from(dark)),
        (33, 2),
        (38, if acrylic { 3 } else { 2 }),
    ] {
        unsafe {
            let _ = DwmSetWindowAttribute(hwnd, attr, (&value as *const i32).cast(), 4);
        }
    }
}

#[tauri::command]
pub fn set_material(window: tauri::WebviewWindow, acrylic: bool, dark: bool) -> tauri::Result<()> {
    if window.label().starts_with("deskbox-") || window.label() == "spotlight" {
        material(window.hwnd()?, acrylic, dark);
    }
    Ok(())
}

#[link(name = "user32")]
extern "system" {
    fn RegisterHotKey(hwnd: HWND, id: i32, modifiers: u32, vk: u32) -> i32;
    fn UnregisterHotKey(hwnd: HWND, id: i32) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
}
pub struct Hotkeys {
    thread: u32,
    pub unavailable: Vec<&'static str>,
}
impl Drop for Hotkeys {
    fn drop(&mut self) {
        unsafe {
            let _ = PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}
pub fn hotkeys(app: tauri::AppHandle) -> super::Result<Hotkeys> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("desktop-shortcuts".into())
        .spawn(move || unsafe {
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
            let mut registered = Vec::new();
            let mut unavailable = Vec::new();
            for (id, vk, label) in [
                (1, 0x44, "Alt+D"),
                (2, 0x49, "Alt+I"),
                (3, 0x20, "Alt+Space"),
            ] {
                if RegisterHotKey(HWND::default(), id, 0x4001, vk) != 0 {
                    registered.push(id);
                } else {
                    unavailable.push(label);
                }
            }
            if tx
                .send(Hotkeys {
                    thread: GetCurrentThreadId(),
                    unavailable,
                })
                .is_ok()
            {
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    if msg.message == 0x0312 {
                        // WM_HOTKEY
                        let id = msg.wParam.0;
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || super::shortcut(&handle, id));
                    }
                }
            }
            for id in registered {
                let _ = UnregisterHotKey(HWND::default(), id);
            }
        })?;
    Ok(rx.recv()?)
}

// Read the shell's large icon without requiring the Storage feature.
use windows::{core::PCWSTR, Win32::UI::Shell::SHFILEINFOW};
#[link(name = "shell32")]
extern "system" {
    fn SHGetFileInfoW(
        path: PCWSTR,
        attrs: u32,
        info: *mut SHFILEINFOW,
        size: u32,
        flags: u32,
    ) -> usize;
}
pub fn icon_pixels(path: &std::path::Path) -> Option<Vec<u8>> {
    use std::{mem::size_of, os::windows::ffi::OsStrExt};
    use windows::Win32::Graphics::Gdi::*;
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let mut file = SHFILEINFOW::default();
        if SHGetFileInfoW(
            PCWSTR(path.as_ptr()),
            0,
            &mut file,
            size_of::<SHFILEINFOW>() as u32,
            0x100,
        ) == 0
        {
            return None;
        }
        let dc = CreateCompatibleDC(None);
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = 32;
        info.bmiHeader.biHeight = -32;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        let mut bits = std::ptr::null_mut();
        let mut result = None;
        if let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            if !bits.is_null() && !dc.0.is_null() {
                let old = SelectObject(dc, bitmap.into());
                std::ptr::write_bytes(bits.cast::<u8>(), 0, 4096);
                if DrawIconEx(dc, 0, 0, file.hIcon, 32, 32, 0, None, DI_NORMAL).is_ok() {
                    let _ = GdiFlush();
                    let mut pixels = std::slice::from_raw_parts(bits.cast::<u8>(), 4096).to_vec();
                    for p in pixels.chunks_exact_mut(4) {
                        p.swap(0, 2);
                    }
                    if pixels.chunks_exact(4).any(|p| p[3] > 0) {
                        result = Some(pixels);
                    }
                }
                SelectObject(dc, old);
            }
            let _ = DeleteObject(bitmap.into());
        }
        let _ = DeleteDC(dc);
        let _ = DestroyIcon(file.hIcon);
        result
    }
}
