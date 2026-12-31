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
