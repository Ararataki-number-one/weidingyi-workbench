use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};

pub fn validate_installer_path(
    candidate: &Path,
    allowed_dir: &Path,
) -> Result<PathBuf, &'static str> {
    fn valid_name(path: &Path) -> bool {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("weidingyi-desktop-setup") && !name.contains(':'))
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    }

    let dir = allowed_dir
        .symlink_metadata()
        .map_err(|_| "更新目录不存在")?;
    if !dir.is_dir() {
        return Err("更新目录无效");
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        // A junction could redirect the entire trusted update directory.
        if dir.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("更新目录不能是重解析点");
        }
    }
    let root = allowed_dir.canonicalize().map_err(|_| "无法解析更新目录")?;
    if !valid_name(candidate)
        || candidate.components().any(|c| c == Component::ParentDir)
        || !candidate.symlink_metadata().is_ok_and(|m| m.is_file())
    {
        return Err("安装包路径或文件名无效");
    }
    let file = candidate.canonicalize().map_err(|_| "无法解析安装包路径")?;
    if file == root || !file.starts_with(&root) || !file.is_file() || !valid_name(&file) {
        return Err("安装包必须位于更新目录内");
    }
    Ok(file)
}

pub fn discover(base: &Path) -> Option<PathBuf> {
    base.ancestors()
        .find(|p| {
            [
                "server/index.mjs",
                "web/index.html",
                "package.json",
                "upstream-manifest.json",
            ]
            .iter()
            .all(|f| p.join(f).is_file())
        })
        .map(Path::to_owned)
}
pub struct EnginePaths {
    pub island_exe: PathBuf,
    pub island_plugins_dir: PathBuf,
    pub deskbox_exe: PathBuf,
    pub deskbox_widget_pkg: PathBuf,
    pub deskbox_telemetry_pkg: PathBuf,
}

pub fn discover_engine_root(base: &Path) -> Option<PathBuf> {
    std::iter::once(base.join("engines"))
        .chain(
            base.ancestors()
                .map(|dir| dir.join("desktop/src-tauri/engines")),
        )
        .find(|root| discover_engines(root).has_engine())
}

impl EnginePaths {
    pub fn has_engine(&self) -> bool {
        self.island_exe.is_file() || self.deskbox_exe.is_file()
    }
}

pub fn discover_engines(root: &Path) -> EnginePaths {
    EnginePaths {
        island_exe: root.join("island/island.exe"),
        island_plugins_dir: root.join("island/bundled-plugins"),
        deskbox_exe: root.join("deskbox/DeskBox.exe"),
        deskbox_widget_pkg: root.join("deskbox/weidingyi-workbench.dbxwidget"),
        deskbox_telemetry_pkg: root.join("deskbox/weidingyi-telemetry.dbxwidget"),
    }
}

pub fn engine_enabled(layout: &Value, key: &str) -> bool {
    layout["nativeEngines"][key].as_bool().unwrap_or(true)
}

pub fn magnetic(dx: f64, top: f64) -> bool {
    dx.abs() < 260. && top.abs() < 96.
}
pub fn clamp_axis(at: i32, start: i32, length: u32, size: u32) -> i32 {
    at.clamp(
        start,
        start.saturating_add_unsigned(length.saturating_sub(size)),
    )
}
// null removes one entry without touching other modules or web preferences.
pub fn merge(mut current: Value, patch: Value) -> Value {
    if !current.is_object() {
        current = json!({})
    }
    if let Some(fields) = patch.as_object() {
        for (key, v) in fields {
            if matches!(
                key.as_str(),
                "nativeBoxes" | "nativeDetached" | "nativeKinds" | "nativeTasks" | "nativeEngines"
            ) {
                if !current[key].is_object() {
                    current[key] = json!({})
                }
                let dest = current[key].as_object_mut().unwrap();
                if let Some(items) = v.as_object() {
                    for (id, item) in items {
                        if item.is_null() {
                            dest.remove(id);
                        } else {
                            dest.insert(id.clone(), item.clone());
                        }
                    }
                }
            } else {
                current[key] = v.clone();
            }
        }
    }
    current
}
#[cfg(test)]
mod tests {
    use super::*;

    fn with_update_dir(test: impl FnOnce(&Path)) {
        let root = std::env::temp_dir().join(format!(
            "wd-update-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir(&root).unwrap();
        let dir = root.join("updates");
        std::fs::create_dir(&dir).unwrap();
        test(&dir);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn installer_accepts_setup_and_returns_canonical_path() {
        with_update_dir(|dir| {
            let file = dir.join("weidingyi-desktop-setup-0.4.0.ExE");
            std::fs::write(&file, b"").unwrap();
            assert_eq!(
                validate_installer_path(&file, dir),
                Ok(file.canonicalize().unwrap())
            );
        });
    }

    #[test]
    fn installer_rejects_wrong_names_and_non_files() {
        with_update_dir(|dir| {
            for name in ["weidingyi-desktop-setup.exe.cmd", "other.exe"] {
                let file = dir.join(name);
                std::fs::write(&file, b"").unwrap();
                assert!(validate_installer_path(&file, dir).is_err());
            }
            let file = dir.join("weidingyi-desktop-setup.exe");
            assert!(validate_installer_path(&file, dir).is_err());
            std::fs::create_dir(&file).unwrap();
            assert!(validate_installer_path(&file, dir).is_err());
        });
    }

    #[test]
    fn installer_rejects_sibling_and_traversal() {
        with_update_dir(|dir| {
            let sibling = dir.with_file_name("updates-other");
            std::fs::create_dir(&sibling).unwrap();
            let name = "weidingyi-desktop-setup.exe";
            let file = sibling.join(name);
            std::fs::write(&file, b"").unwrap();
            assert!(validate_installer_path(&file, dir).is_err());
            assert!(
                validate_installer_path(&dir.join("../updates-other").join(name), dir).is_err()
            );
            assert!(validate_installer_path(&file, &dir.join("missing")).is_err());
        });
    }

    #[test]
    fn discover_engines_prefers_packaged_files_and_handles_partial_installs() {
        with_update_dir(|base| {
            let dev = base.join("desktop/src-tauri/engines");
            let resources = base.join("target/debug");
            assert!(discover_engine_root(&resources).is_none());
            std::fs::create_dir_all(dev.join("deskbox")).unwrap();
            std::fs::write(dev.join("deskbox/DeskBox.exe"), b"").unwrap();
            std::fs::create_dir_all(resources.join("engines")).unwrap();
            std::fs::write(resources.join("engines/.gitkeep"), b"").unwrap();
            assert_eq!(discover_engine_root(&resources), Some(dev));
            let root = resources.join("engines");
            std::fs::create_dir_all(root.join("island/bundled-plugins")).unwrap();
            std::fs::write(root.join("island/island.exe"), b"").unwrap();
            assert_eq!(discover_engine_root(&resources), Some(root.clone()));
            let paths = discover_engines(&root);
            assert!(paths.island_exe.is_file());
            assert!(paths.island_plugins_dir.is_dir());
            assert!(!paths.deskbox_exe.is_file());
            std::fs::create_dir(root.join("deskbox")).unwrap();
            std::fs::write(root.join("deskbox/DeskBox.exe"), b"").unwrap();
            assert!(paths.deskbox_exe.is_file());
            assert!(!paths.deskbox_widget_pkg.is_file());
            std::fs::write(root.join("deskbox/weidingyi-workbench.dbxwidget"), b"").unwrap();
            assert!(paths.deskbox_widget_pkg.is_file());
            assert!(!paths.deskbox_telemetry_pkg.is_file());
            std::fs::write(root.join("deskbox/weidingyi-telemetry.dbxwidget"), b"").unwrap();
            assert!(paths.deskbox_telemetry_pkg.is_file());
        });
    }

    #[test]
    fn engine_preferences_are_independent_and_default_on() {
        assert!(engine_enabled(&Value::Null, "island"));
        assert!(engine_enabled(
            &json!({"nativeEngines":{"deskbox":null}}),
            "deskbox"
        ));
        let layout = merge(
            json!({"nativeEngines":{"deskbox":false},"theme":"system"}),
            json!({"nativeEngines":{"island":false}}),
        );
        assert!(!engine_enabled(&layout, "island"));
        assert!(!engine_enabled(&layout, "deskbox"));
        assert_eq!(layout["theme"], "system");
    }

    #[test]
    fn magnet() {
        assert!(magnetic(-259., 95.));
        assert!(!magnetic(260., 8.));
        assert!(!magnetic(0., -96.));
    }
    #[test]
    fn bounds() {
        assert_eq!(clamp_axis(50, -1920, 1920, 220), -220);
        assert_eq!(clamp_axis(-9, 0, 42, 60), 0);
    }
    #[test]
    fn resources() {
        let p = std::env::temp_dir().join(format!("wd-test-{}", std::process::id()));
        std::fs::create_dir(&p).unwrap();
        for f in [
            "server/index.mjs",
            "web/index.html",
            "package.json",
            "upstream-manifest.json",
        ] {
            let file = p.join(f);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "").unwrap();
        }
        assert_eq!(discover(&p.join("desktop/src-tauri")), Some(p.clone()));
        std::fs::remove_dir_all(p).unwrap();
    }
    #[test]
    fn layout() {
        assert_eq!(
            merge(
                json!({"theme":"system","nativeDetached":{"ai":1,"net":2}}),
                json!({"nativeDetached":{"ai":null,"sys":3}})
            ),
            json!({"theme":"system","nativeDetached":{"net":2,"sys":3}})
        );
    }
}
