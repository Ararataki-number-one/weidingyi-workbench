use crate::{
    engine_status::{child_running, EngineStates, EngineStatus},
    hub,
};
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    mem::size_of_val,
    net::TcpStream,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::Mutex,
    thread::sleep,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use weidingyi::{discover_engine_root, discover_engines, engine_enabled};
use windows::{
    core::w,
    Win32::{
        Foundation::{HANDLE, LPARAM, WPARAM},
        System::JobObjects::*,
        UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId, PostMessageW, WM_CLOSE},
    },
};

type Result<T> = std::result::Result<T, String>;

// Each engine and its single-instance activation processes share a private job.
// A preferences window can outlive the process that launched it.
struct Job(OwnedHandle);

impl Job {
    fn new() -> windows::core::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(None, None)?;
            let job = Self(OwnedHandle::from_raw_handle(handle.0));
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                size_of_val(&limits) as u32,
            )?;
            Ok(job)
        }
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.0.as_raw_handle())
    }

    fn attach(&self, child: &Child) -> windows::core::Result<()> {
        unsafe { AssignProcessToJobObject(self.handle(), HANDLE(child.as_raw_handle())) }
    }

    fn terminate(&self) {
        unsafe {
            let _ = TerminateJobObject(self.handle(), 1);
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            while QueryInformationJobObject(
                Some(self.handle()),
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut info).cast(),
                size_of_val(&info) as u32,
                None,
            )
            .is_ok()
                && info.ActiveProcesses != 0
                && Instant::now() < deadline
            {
                sleep(Duration::from_millis(20));
            }
        }
    }
}

struct Engine {
    exe: PathBuf,
    plugins: Option<PathBuf>,
    child: Option<Child>,
    job: Option<Job>,
}

impl Engine {
    fn new(exe: PathBuf, plugins: Option<PathBuf>) -> Self {
        Self {
            exe,
            plugins,
            child: None,
            job: None,
        }
    }

    fn running(&mut self) -> bool {
        child_running(&mut self.child)
    }

    fn status(&mut self) -> EngineStatus {
        EngineStatus {
            running: self.running(),
            installed: self.exe.is_file(),
        }
    }

    fn spawn(&mut self, arg: Option<&str>) -> Result<Child> {
        if !self.exe.is_file() {
            return Err("安装包缺少原生引擎，请重新安装完整版本".into());
        }
        let mut cmd = Command::new(&self.exe);
        cmd.current_dir(self.exe.parent().unwrap())
            .env("WEIDINGYI_MANAGED", "1");
        if let Some(dir) = self.plugins.as_ref().filter(|p| p.is_dir()) {
            cmd.env("WEIDINGYI_BUNDLED_PLUGINS", dir);
        }
        if let Some(arg) = arg {
            cmd.arg(arg);
        }
        if self.job.is_none() {
            self.job = Some(Job::new().map_err(|e| format!("创建引擎作业失败：{e}"))?);
        }
        let mut child = cmd.spawn().map_err(|e| format!("启动原生引擎失败：{e}"))?;
        if let Err(e) = self.job.as_ref().unwrap().attach(&child) {
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("无法托管原生引擎：{e}"));
            }
        }
        Ok(child)
    }

    fn start(&mut self) -> Result<bool> {
        if self.running() {
            return Ok(false);
        }
        self.child = Some(self.spawn(None)?);
        Ok(true)
    }

    fn set_running(&mut self, on: bool) -> Result<()> {
        if on {
            self.start()?;
        } else {
            self.stop();
        }
        Ok(())
    }

    fn activate(&mut self, arg: Option<&str>) -> Result<()> {
        if self.start()? {
            sleep(Duration::from_millis(800));
        }
        let child = self.spawn(arg)?;
        // A fast primary exit can leave the activation process as the new primary.
        if !self.running() {
            self.child = Some(child);
        }
        Ok(())
    }

    fn stop(&mut self) {
        if self.running() && self.plugins.is_some() {
            let pid = self.child.as_ref().unwrap().id();
            unsafe {
                if let Ok(hwnd) = FindWindowW(w!("Island.NotificationIcon"), None) {
                    let mut owner = 0;
                    GetWindowThreadProcessId(hwnd, Some(&mut owner));
                    if owner == pid {
                        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    }
                }
            }
            let deadline = Instant::now() + Duration::from_millis(1500);
            while self.running() && Instant::now() < deadline {
                sleep(
                    Duration::from_millis(25)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
            }
        }
        if let Some(mut child) = self.child.take() {
            if matches!(child.try_wait(), Ok(None)) {
                if let Some(system) = env::var_os("SystemRoot") {
                    let _ = Command::new(Path::new(&system).join("System32/taskkill.exe"))
                        .creation_flags(0x08000000)
                        .args(["/PID", &child.id().to_string(), "/T", "/F"])
                        .status();
                }
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        if let Some(job) = self.job.take() {
            job.terminate();
        }
    }
}

pub struct Engines {
    island: Engine,
    deskbox: Engine,
    widget: PathBuf,
    telemetry: PathBuf,
}

impl Engines {
    pub fn start(app: &AppHandle) -> crate::Result<Self> {
        let resources = app.path().resource_dir()?;
        let mut paths = discover_engines(&resources.join("engines"));
        // Never search the caller's working directory in an installed release.
        if cfg!(debug_assertions) && !paths.has_engine() {
            if let Some(dev) = env::current_dir()
                .ok()
                .and_then(|p| discover_engine_root(&p))
            {
                paths = discover_engines(&dev);
            }
        }
        let mut engines = Self {
            island: Engine::new(paths.island_exe, Some(paths.island_plugins_dir)),
            deskbox: Engine::new(paths.deskbox_exe, None),
            widget: paths.deskbox_widget_pkg,
            telemetry: paths.deskbox_telemetry_pkg,
        };
        let layout = hub::get("state/desktop").unwrap_or_default();
        for (key, engine) in [
            ("island", &mut engines.island),
            ("deskbox", &mut engines.deskbox),
        ] {
            if engine_enabled(&layout, key) && engine.exe.is_file() {
                if let Err(err) = engine.start() {
                    eprintln!("{key}: {err}");
                }
            }
        }
        Ok(engines)
    }

    pub fn states(&mut self) -> EngineStates {
        EngineStates {
            island: self.island.status(),
            deskbox: self.deskbox.status(),
            widget_packaged: self.widget.is_file(),
        }
    }

    pub fn status(&mut self, auto: bool) -> Value {
        let states = self.states();
        json!({
            "mode": "native-engines",
            "island": states.island.running,
            "islandInstalled": states.island.installed,
            "boxes": states.deskbox.running,
            "deskboxInstalled": states.deskbox.installed,
            "widgetPackaged": states.widget_packaged,
            "deskboxWidgets": {
                "workbench": states.widget_packaged,
                "telemetry": self.telemetry.is_file(),
            },
            "auto": auto,
        })
    }

    fn install_widget(&mut self, widget: Widget) -> Result<()> {
        let package = match widget {
            Widget::Workbench => &self.widget,
            Widget::Telemetry => &self.telemetry,
        };
        if !package.is_file() {
            return Err("安装包未包含所选 Undef 桌面小组件".into());
        }
        let file = package.canonicalize().map_err(|e| e.to_string())?;
        let file = file.to_str().ok_or("小组件路径无效")?;
        let file = file.strip_prefix(r"\\?\").unwrap_or(file);
        let mut uri = tauri::Url::parse("deskbox://install-widget").map_err(|e| e.to_string())?;
        uri.query_pairs_mut().append_pair("file", file);
        self.deskbox
            .activate(Some(&uri.as_str().replace('+', "%20")))
    }
}

impl Drop for Engines {
    fn drop(&mut self) {
        self.island.stop();
        self.deskbox.stop();
    }
}

pub fn with_engines<T>(app: &AppHandle, f: impl FnOnce(&mut Engines) -> Result<T>) -> Result<T> {
    let state = app.state::<Mutex<Option<Engines>>>();
    let mut guard = state.lock().map_err(|_| "引擎管理器不可用")?;
    f(guard.as_mut().ok_or("应用正在退出")?)
}

// The Hub replaces the whole desktop document on PUT. Serialize both web and
// tray read/merge/write operations under the same lock, even before main loads.
fn write_layout(patch: Value) -> crate::Result<Value> {
    let current = hub::get("state/desktop")?;
    let next = weidingyi::merge(current, patch);
    let body = serde_json::to_vec(&next)?;
    let mut stream =
        TcpStream::connect_timeout(&([127, 0, 0, 1], 4318).into(), Duration::from_millis(250))?;
    let timeout = Some(Duration::from_secs(2));
    stream.set_write_timeout(timeout)?;
    stream.set_read_timeout(timeout)?;
    write!(
        stream,
        "PUT /api/state/desktop HTTP/1.1\r\nHost: 127.0.0.1:4318\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(&body)?;
    let mut status = String::new();
    BufReader::new(stream.take(512)).read_line(&mut status)?;
    if !status.starts_with("HTTP/1.1 200 ") {
        return Err("Hub 未确认保存桌面设置".into());
    }
    Ok(next)
}

#[tauri::command]
pub async fn save_desktop(app: AppHandle, patch: Value) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        with_engines(&app, |_| write_layout(patch).map_err(|e| e.to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Copy)]
pub enum Widget {
    Workbench,
    Telemetry,
}

#[derive(Clone, Copy)]
pub enum Action {
    ToggleIsland,
    Preferences,
    ToggleBoxes,
    ToggleDeskbox,
    SetDeskbox(bool),
    Settings,
    NewFolder,
    InstallWidget(Widget),
    NewWidget,
    OpenStorage,
    Studio,
}

pub async fn run(app: AppHandle, action: Action) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = with_engines(&app, |engines| {
            let mut patch = Value::Null;
            let result = match action {
                Action::ToggleIsland => {
                    let on = !engines.island.running();
                    patch = json!({"island": on});
                    engines.island.set_running(on)
                }
                Action::Preferences => engines.island.activate(None),
                Action::ToggleBoxes if engines.deskbox.running() => {
                    engines.deskbox.activate(Some("--toggle-widgets"))
                }
                Action::ToggleBoxes | Action::ToggleDeskbox | Action::SetDeskbox(_) => {
                    let on = match action {
                        Action::SetDeskbox(on) => on,
                        Action::ToggleDeskbox => !engines.deskbox.running(),
                        _ => true, // Show widgets when the engine was stopped.
                    };
                    patch = json!({"deskbox": on});
                    engines.deskbox.set_running(on)
                }
                Action::Settings => engines.deskbox.activate(Some("--open-settings")),
                Action::NewFolder => engines.deskbox.activate(Some("--new-folder-mapping")),
                Action::InstallWidget(widget) => engines.install_widget(widget),
                Action::NewWidget => engines.deskbox.activate(Some("--new-widget")),
                Action::OpenStorage => engines.deskbox.activate(Some("--open-storage")),
                Action::Studio => engines.deskbox.activate(Some("deskbox://studio")),
            };
            result?;
            if !patch.is_null() {
                write_layout(json!({"nativeEngines": patch}))
                    .map_err(|e| format!("引擎状态已切换，但启动偏好保存失败：{e}"))?;
            }
            Ok(())
        });
        // Windows toggles check marks optimistically. Reconcile even on a
        // failed spawn or preference write, after releasing the engine lock.
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::sync_engine_menu(&handle);
            let _ = handle.emit_to("main", "native-status", ());
        });
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn toggle_island(app: AppHandle) -> Result<()> {
    run(app, Action::ToggleIsland).await
}

#[tauri::command]
pub async fn open_island_preferences(app: AppHandle) -> Result<()> {
    run(app, Action::Preferences).await
}

#[tauri::command]
pub async fn toggle_deskboxes(app: AppHandle) -> Result<()> {
    run(app, Action::ToggleBoxes).await
}

#[tauri::command]
pub async fn set_deskbox_running(app: AppHandle, enabled: bool) -> Result<()> {
    run(app, Action::SetDeskbox(enabled)).await
}

#[tauri::command]
pub async fn open_deskbox_settings(app: AppHandle) -> Result<()> {
    run(app, Action::Settings).await
}

#[tauri::command]
pub async fn new_deskbox_folder(app: AppHandle) -> Result<()> {
    run(app, Action::NewFolder).await
}

#[tauri::command]
pub async fn install_deskbox_widget(app: AppHandle, widget_id: Option<String>) -> Result<()> {
    let widget = match widget_id.as_deref() {
        None | Some("workbench") => Widget::Workbench,
        Some("telemetry") => Widget::Telemetry,
        _ => return Err("未知的 DeskBox 小组件".into()),
    };
    run(app, Action::InstallWidget(widget)).await
}

#[tauri::command]
pub async fn deskbox_command(app: AppHandle, action: String) -> Result<()> {
    let action = match action.as_str() {
        "studio" => Action::Studio,
        "new-widget" => Action::NewWidget,
        "open-storage" => Action::OpenStorage,
        "open-settings" => Action::Settings,
        "new-folder-mapping" => Action::NewFolder,
        "toggle-widgets" => Action::ToggleBoxes,
        _ => return Err("未知的 DeskBox 操作".into()),
    };
    run(app, action).await
}

#[tauri::command]
pub fn sync_deskboxes() {}
