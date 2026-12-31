# Third-Party Notices & Upstream Source Attribution

**Undef**（`weidingyi-workbench`）是一款遵循 **GNU General Public License v3.0 only (`GPL-3.0-only`)** 的开源个人 AI 工作台桌面与移动一体化系统。

本项目的 Windows 一体化安装包从以下上游开源项目的真实源码直接编译集成，完整保留各原作者的版权与许可声明，所有改动均以清晰补丁文件存放在 `patches/` 目录中：

---

## 1. NodeLane Island (`upstream/nodelane-island`)
- **Upstream Repository**: https://github.com/Wy2926/nodelane-island
- **Author**: `@Wy2926` & NodeLane Island contributors
- **License**: GNU General Public License v3.0 (`GPL-3.0`)
- **Pinned Upstream Commit**: `42838f5f20d0fd08c755d756cc468be1f1998cd7`
- **Corresponding Modifications (`patches/nodelane-island.patch`)**:
  1. `crates/island-win/src/notification_icon/shell.rs`: When launched by Undef with `WEIDINGYI_MANAGED=1`, skips registering a duplicate Windows notification-area tray icon while preserving the hidden notification message window, single-instance preferences activation, and `.island` import handling.
  2. `crates/island-script/src/supervisor.rs`: Allows `RuntimePaths::installed()` to load bundled first-party Lua plugins from the `WEIDINGYI_BUNDLED_PLUGINS` directory alongside official installed packages.

---

## 2. DeskBox (`upstream/deskbox`)
- **Upstream Repository**: https://github.com/Tianyu199509/DeskBox
- **Copyright**: Copyright © 2026 Tianyu Zhu (朱天雨)
- **License**: GNU General Public License v3.0 only (`GPL-3.0-only`)
- **Pinned Upstream Commit**: `b0adc5e4668f7beeb51de2b0c88ae8c3ec97c194`
- **Corresponding Modifications (`patches/deskbox.patch`)**:
  1. `src/DeskBox/App.Tray.cs`: Extends `IsTrayIconHiddenByUserSetting()` so that when launched by Undef with `WEIDINGYI_MANAGED=1`, DeskBox hides its duplicate notification-area tray icon while retaining its hidden tray host window, global hotkeys (`Alt+D`), and CLI/protocol controls (`--open-settings`, `--toggle-widgets`, `--new-folder-mapping`, `deskbox://`).

---

## 3. SymHost (`Mukicheung/SymHost`)
- **Upstream Repository**: https://github.com/Mukicheung/SymHost
- **Copyright**: Copyright © 2026 Muki (`@Mukicheung`)
- **License**: MIT License
- **Usage**: Visual design tokens, three live themes (`default-light`, `obsidian-dark`, `warm-studio`), Cockpit web console layout, and mobile liquid-glass design language adapted into the Undef main workbench and independent Android client.

---

## Complete Corresponding Source Code

All upstream submodules are pinned in `.gitmodules`, and all patches are tracked in `patches/`. To reproduce the exact source tree:

```bash
git clone --recursive https://github.com/Ararataki-number-one/weidingyi-workbench.git
git -C upstream/nodelane-island apply ../../patches/nodelane-island.patch
git -C upstream/deskbox apply ../../patches/deskbox.patch
```
