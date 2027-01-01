use std::process::Child;

// A transient query error is not proof of exit. Retain the handle rather
// than starting a second instance or abandoning a managed process on stop.
pub fn child_running(child: &mut Option<Child>) -> bool {
    let Some(process) = child.as_mut() else {
        return false;
    };
    if matches!(process.try_wait(), Ok(Some(_))) {
        *child = None;
        return false;
    }
    true
}

#[derive(Clone, Copy)]
pub struct EngineStatus {
    pub running: bool,
    pub installed: bool,
}

impl EngineStatus {
    pub fn label(self, name: &str) -> String {
        let state = if self.running {
            "运行中（点击停用）"
        } else if self.installed {
            "已停止（点击启动）"
        } else {
            "未安装"
        };
        format!("{name}：{state}")
    }

    pub fn can_toggle(self) -> bool {
        // A moved executable must not prevent stopping the managed process.
        self.running || self.installed
    }
}

pub struct EngineStates {
    pub island: EngineStatus,
    pub deskbox: EngineStatus,
    pub widget_packaged: bool,
}

impl EngineStates {
    pub fn can_install_widget(&self) -> bool {
        self.deskbox.installed && self.widget_packaged
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn managed_child_exit_clears_the_running_state() {
        // Run only this test in a second process. The pipe makes the live
        // and exited checks deterministic without starting either engine.
        const CHILD: &str = "UNDEF_TRAY_TEST_PIPE";
        if std::env::var_os(CHILD).is_some() {
            std::io::copy(&mut std::io::stdin(), &mut std::io::sink()).unwrap();
            return;
        }
        let mut child = Some(
            Command::new(std::env::current_exe().unwrap())
                .arg("managed_child_exit_clears_the_running_state")
                .env(CHILD, "1")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        assert!(child_running(&mut child));
        // wait closes the child's stdin first, signalling EOF.
        assert!(child.as_mut().unwrap().wait().unwrap().success());
        assert!(!child_running(&mut child));
        assert!(child.is_none());
        assert!(!child_running(&mut child));
    }

    #[test]
    fn menu_tracks_the_process_even_if_the_executable_disappears() {
        for installed in [true, false] {
            let mut status = EngineStatus {
                running: true,
                installed,
            };
            assert_eq!(status.label("灵动岛"), "灵动岛：运行中（点击停用）");
            assert!(status.can_toggle());
            status.running = false;
            assert_eq!(status.can_toggle(), installed);
            assert_eq!(
                status.label("灵动岛"),
                if installed {
                    "灵动岛：已停止（点击启动）"
                } else {
                    "灵动岛：未安装"
                }
            );
        }
    }

    #[test]
    fn widget_requires_deskbox_and_the_package_but_can_start_a_stopped_engine() {
        let mut states = EngineStates {
            island: EngineStatus {
                installed: true,
                running: true,
            },
            deskbox: EngineStatus {
                installed: true,
                running: false,
            },
            widget_packaged: true,
        };
        assert!(states.can_install_widget());
        states.widget_packaged = false;
        assert!(!states.can_install_widget());
        states.widget_packaged = true;
        states.deskbox.installed = false;
        assert!(!states.can_install_widget());
        assert!(states.island.can_toggle());
    }
}
