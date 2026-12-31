use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
    },
};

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
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Hotkeys {
    fn drop(&mut self) {
        if unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) }.is_ok() {
            if let Some(worker) = self.worker.take() {
                let _ = worker.join();
            }
        }
    }
}

pub fn hotkeys(app: tauri::AppHandle) -> super::Result<Hotkeys> {
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::Builder::new()
        .name("desktop-shortcuts".into())
        .spawn(move || unsafe {
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
            // MOD_NOREPEAT | MOD_ALT, VK_SPACE
            let registered = RegisterHotKey(HWND::default(), 1, 0x4001, 0x20) != 0;
            if !registered {
                eprintln!("Alt+Space 已被占用");
            }
            if tx.send(GetCurrentThreadId()).is_ok() {
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    if registered && msg.message == WM_HOTKEY && msg.wParam.0 == 1 {
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || super::shortcut(&handle));
                    }
                }
            }
            if registered {
                let _ = UnregisterHotKey(HWND::default(), 1);
            }
        })?;
    Ok(Hotkeys {
        thread: rx.recv()?,
        worker: Some(worker),
    })
}
