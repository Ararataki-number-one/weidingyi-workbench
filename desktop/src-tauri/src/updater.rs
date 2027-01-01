use crate::{engines, hub};
use std::{
    env,
    fs::OpenOptions,
    io::{self, Read, Write},
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};

const CREATE_NO_WINDOW: u32 = 0x08000000;
const FILE_SHARE_READ: u32 = 1;

// Keep paths out of PowerShell source, including quotes and metacharacters.
const APPLY_UPDATE: &str = r#"
$ErrorActionPreference = 'Stop'
$oldPid = [int]$env:WDY_OLD_PID
$installer = $env:WDY_INSTALLER
$exePath = $env:WDY_EXE
$old = Get-Process -Id $oldPid
$null = $old.Handle
$package = [IO.File]::Open($installer, 'Open', 'Read', 'Read')
try {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $actual = [BitConverter]::ToString($hash.ComputeHash($package)).Replace('-', '')
    } finally {
        $hash.Dispose()
    }
    if ($actual -ne $env:WDY_SHA256) {
        [Console]::Out.WriteLine('STALE')
        return
    }
    [Console]::Out.WriteLine('READY')
    if ([Console]::In.ReadLine() -ne 'GO') { return }

    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!$old.WaitForExit(100)) {
        if ($timer.ElapsedMilliseconds -ge 15000) {
            if (!$old.HasExited) { Stop-Process -InputObject $old -Force }
            $old.WaitForExit()
            break
        }
    }

    try {
        Start-Process -FilePath $installer -ArgumentList '/S' -Wait -WindowStyle Hidden
    } finally {
        Start-Sleep -Milliseconds 800
        $defaultExe = Join-Path $env:LOCALAPPDATA 'Undef\weidingyi.exe'
        if (Test-Path -LiteralPath $defaultExe -PathType Leaf) {
            $exePath = $defaultExe
        }
        if (Test-Path -LiteralPath $exePath -PathType Leaf) {
            Start-Process -FilePath $exePath -WorkingDirectory ([IO.Path]::GetDirectoryName($exePath))
        }
    }
} finally {
    $package.Dispose()
    $old.Dispose()
}
"#;

// Windows PowerShell expects Base64 of UTF-16LE for -EncodedCommand.
fn encoded_command(script: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut result = String::new();
    for chunk in bytes.chunks(3) {
        let mut block = [0u8; 4];
        block[1..=chunk.len()].copy_from_slice(chunk);
        let bits = u32::from_be_bytes(block);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            result.push(if i <= chunk.len() {
                ALPHABET[((bits >> shift) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    result
}

// On READY the helper owns the file lock and waits on stdin. Closing the
// pipe without sending GO cancels the update without touching the desktop.
fn prepare_update(installer: &Path, sha256: &str) -> io::Result<Child> {
    // Windows PowerShell 5.1 requires an ordinary drive path, not a verbatim path.
    let path = installer
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .filter(|s| Path::new(s).is_absolute())
        .ok_or_else(|| io::Error::other("安装包必须位于本地磁盘"))?;
    let exe = env::current_exe().or_else(|err| {
        env::var_os("LOCALAPPDATA")
            .map(|dir| PathBuf::from(dir).join(r"Undef\weidingyi.exe"))
            .ok_or(err)
    })?;
    let system =
        PathBuf::from(env::var_os("SystemRoot").ok_or_else(|| io::Error::other("找不到系统目录"))?)
            .join("System32");

    // Keep the file read-only until the helper has its own open handle.
    let _package = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(installer)?;
    if Path::new(path).canonicalize()?.as_path() != installer {
        return Err(io::Error::other("安装包路径已变化"));
    }
    let mut child = Command::new(system.join(r"WindowsPowerShell\v1.0\powershell.exe"))
        .current_dir(&system)
        // DETACHED_PROCESS breaks Windows PowerShell's redirected console
        // streams. The helper must receive GO before the desktop can exit.
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-EncodedCommand",
        ])
        .arg(encoded_command(APPLY_UPDATE))
        .env("WDY_OLD_PID", std::process::id().to_string())
        .env("WDY_INSTALLER", path)
        .env("WDY_SHA256", sha256)
        .env("WDY_EXE", exe)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;

    // A failed or stalled helper must never shut down the running app.
    let mut stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::Builder::new().spawn(move || {
        let mut reply = [0; 5];
        if stdout.read_exact(&mut reply).is_ok() {
            let _ = tx.send(reply);
        }
    })?;
    match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(reply) if &reply == b"READY" => Ok(child),
        Ok(reply) if &reply == b"STALE" => {
            // Allow the helper's finally block to release the file for retry.
            let _ = child.wait();
            Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "安装包 SHA-256 不匹配，请重新下载",
            ))
        }
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            Err(io::Error::other("更新进程未就绪"))
        }
    }
}

fn launch(installer: &Path, sha256: &str) -> io::Result<()> {
    let mut helper = prepare_update(installer, sha256)?;
    // Drop our handles after GO. Child does not terminate the process on
    // drop, so the helper can wait for this desktop process to exit.
    helper.stdin.take().unwrap().write_all(b"GO\n")
}

#[tauri::command]
pub fn install_windows_update(
    app: AppHandle,
    installer_path: String,
) -> std::result::Result<(), String> {
    let state = app.state::<Mutex<Option<hub::Hub>>>();
    let mut guard = state.try_lock().map_err(|_| "更新正在进行中")?;
    if guard.is_none() {
        return Err("应用正在退出".into());
    }
    // Only accept the Hub's verified download, never a digest supplied by the webview.
    let status = hub::get("updater/status").map_err(|err| format!("无法读取更新状态：{err}"))?;
    if status["status"] != "ready"
        || status["sha256Verified"] != true
        || status["filePath"].as_str() != Some(installer_path.as_str())
    {
        return Err("安装包尚未通过校验，请重新检查更新".into());
    }
    let sha256 = status["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("安装包缺少有效的 SHA-256 摘要")?;
    let allowed_dir = std::env::temp_dir().join("WeidingyiUpdate");
    let installer = weidingyi::validate_installer_path(Path::new(&installer_path), &allowed_dir)?;
    launch(&installer, sha256).map_err(|err| format!("无法启动更新程序：{err}"))?;
    // READY and GO succeeded. Release both engine trees before the Hub and NSIS.
    crate::release::<engines::Engines>(&app);
    let hub = guard.take();
    drop(guard);
    drop(hub);
    app.exit(0);
    Ok(())
}

#[test]
fn powershell_encoding_handles_unicode_and_padding() {
    assert_eq!(encoded_command("A"), "QQA=");
    assert_eq!(encoded_command("AB"), "QQBCAA==");
    assert_eq!(encoded_command("未定义"), "KmeaW0lO");
}

#[test]
fn windows_powershell_verifies_and_locks_the_package_before_go() -> io::Result<()> {
    const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let path = env::temp_dir().join(format!("Undef 验证 &'[{}].bin", std::process::id()));
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?
        .write_all(b"abc")?;
    let path = path.canonicalize()?;
    let mut helper = prepare_update(&path, ABC_SHA256)?;
    assert!(helper.try_wait()?.is_none());
    // At this point Rust's original read handle has already been dropped.
    let locked = OpenOptions::new().write(true).open(&path).unwrap_err();
    assert_eq!(locked.raw_os_error(), Some(32)); // ERROR_SHARING_VIOLATION
    drop(helper.stdin.take()); // EOF only. Never authorize installation.
    assert!(helper.wait()?.success());

    // Same length, different digest. STALE must be distinct from a broken pipe.
    std::fs::write(&path, b"abd")?;
    let mismatch = prepare_update(&path, ABC_SHA256).unwrap_err();
    std::fs::remove_file(path)?;
    assert_eq!(mismatch.kind(), io::ErrorKind::InvalidData);
    Ok(())
}
