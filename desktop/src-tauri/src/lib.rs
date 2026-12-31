use serde_json::{json, Value};
use std::path::{Path, PathBuf};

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
                "nativeBoxes" | "nativeDetached" | "nativeKinds" | "nativeTasks"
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
