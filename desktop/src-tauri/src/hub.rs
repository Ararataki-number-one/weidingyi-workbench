use crate::Result;
use serde_json::Value;
use std::{
    env,
    io::{Read, Write},
    net::TcpStream,
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command},
    thread::sleep,
    time::{Duration, Instant},
};
use tauri::Manager;
const HIDDEN: u32 = 0x08000000;
pub fn get(path: &str) -> Result<Value> {
    request(path, Instant::now() + Duration::from_secs(2))
}
fn request(path: &str, deadline: Instant) -> Result<Value> {
    let remaining = || {
        deadline
            .checked_duration_since(Instant::now())
            .ok_or("请求超时")
    };
    let mut s = TcpStream::connect_timeout(
        &([127, 0, 0, 1], 4318).into(),
        Duration::from_millis(250).min(remaining()?),
    )?;
    s.set_write_timeout(Some(remaining()?))?;
    write!(
        s,
        "GET /api/{path} HTTP/1.1\r\nHost: 127.0.0.1:4318\r\nConnection: close\r\n\r\n"
    )?;
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        s.set_read_timeout(Some(remaining()?))?;
        let n = s.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > 4194304 {
            return Err("网关响应过大".into());
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
    let buf = String::from_utf8(bytes)?;
    let (head, body) = buf.split_once("\r\n\r\n").ok_or("Hub 响应异常")?;
    if !head.starts_with("HTTP/1.1 200 ") {
        return Err("Hub 请求失败".into());
    }
    Ok(serde_json::from_str(body)?)
}
fn ready(deadline: Instant) -> bool {
    request("health", deadline).is_ok_and(|v| {
        matches!(v["name"].as_str(), Some("Undef" | "未定义")) && v["auth"]["local"] == true
    })
}
pub struct Hub(pub Option<Child>);
impl Hub {
    pub fn start(app: &tauri::AppHandle) -> Result<Self> {
        if ready(Instant::now() + Duration::from_secs(1)) {
            return Ok(Self(None));
        }
        let root = app
            .path()
            .resource_dir()
            .ok()
            .and_then(|p| weidingyi::discover(&p))
            .or_else(|| {
                env::current_dir()
                    .ok()
                    .filter(|_| cfg!(debug_assertions))
                    .and_then(|p| weidingyi::discover(&p))
            })
            .ok_or("缺少工作台资源")?;
        let data = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("缺少用户数据目录")?)
            .join("WeidingyiWorkbench/data");
        std::fs::create_dir_all(&data)?;
        let path = env::var_os("PATH").unwrap_or_default();
        let node = env::split_paths(&path)
            .filter(|p| p.is_absolute())
            .chain(env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("nodejs")))
            .map(|p| p.join("node.exe"))
            .find(|p| p.is_file())
            .ok_or("请安装 Node.js 24 或更高版本")?;
        let mut hub = Self(Some(
            Command::new(node)
                .current_dir(root)
                .arg("server/index.mjs")
                .env("SYMHUB_DATA_DIR", data)
                .creation_flags(HIDDEN)
                .spawn()?,
        ));
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if hub.0.as_mut().unwrap().try_wait()?.is_some() {
                break;
            }
            if ready(deadline) {
                return Ok(hub);
            }
            sleep(
                Duration::from_millis(120).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
        Err("网关未就绪，请检查 Node.js 24 和端口 4318".into())
    }
}
impl Drop for Hub {
    fn drop(&mut self) {
        if let Some(c) = self.0.as_mut() {
            if matches!(c.try_wait(), Ok(None)) {
                let cmd = PathBuf::from(env::var_os("SystemRoot").unwrap_or_default())
                    .join("System32/taskkill.exe");
                let _ = Command::new(cmd)
                    .creation_flags(HIDDEN)
                    .args(["/PID", &c.id().to_string(), "/T", "/F"])
                    .status();
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}
