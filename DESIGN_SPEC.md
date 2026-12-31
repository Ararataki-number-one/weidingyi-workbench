# SymHub Workbench — Architecture & Implementation Specification

> Fusing **SymHost** unified personal AI workbench aesthetics with **NodeLane Island** (dynamic capsule + drag-out dock / drag-back fuse) and **DeskBox** (Win11 real-folder desktop boxes + productivity widgets), built on a **Zero-Fork Sidecar + Thin Adapter** architecture so one person can effortlessly track and adopt upstream updates.

---

## 1. Core Principles
1. **Local-First & Zero-Fork**: Never fork upstream open-source tools. Run them as sidecars or read their documented storage/APIs through isolated thin adapters (`server/adapters/*.mjs`).
2. **Real Live Data**: Every panel must connect to real local data on Windows (`%USERPROFILE%\.codex`, `%USERPROFILE%\.gemini\antigravity`, real Windows telemetry, real local folders, real SQLite FTS5). Zero hardcoded fake sessions or fake metrics.
3. **Minimal Dependencies**: Use Node.js 24 built-in modules (`node:http`, `node:sqlite` with `FTS5`, `node:fs`, `node:child_process`, `node:os`, `node:crypto`, `node:path`) for the server so startup is instant with zero native C++ build friction. Pure modern ESM JavaScript + CSS (no heavy bundler required, instant hot-edit, zero build step breakages).
4. **Security by Default**:
   - Requests from `127.0.0.1` / `::1` are auto-trusted for local desktop & widget use.
   - Remote requests (LAN / Tailscale / mobile phone) require a generated pairing token (via Bearer header, `?token=`, or HttpOnly session cookie after QR-code pairing).
   - Remote destructive actions (Power Sleep/Lock, arbitrary shell execution) require explicit token verification and UI confirmation.

---

## 2. Exact Design System (SymHost Themes & Liquid Glass)

Source reference: SymHost 3-theme palette (`defaultLight` / `obsidianDark` / `warmStudio`) & Liquid Glass chrome primitives.

### Three Live Themes (+ Follow System)
1. **原装极简浅色 (`defaultLight`)**
   - `--canvas: #F5F5F7` | `--sidebar: #FAFAFC` | `--card: #FFFFFF` | `--raised: #F5F5F7`
   - `--ink: #1D1D1F` | `--sub: #6E6E73` | `--line: rgba(0, 0, 0, 0.08)`
   - `--accent: #0071E3` | `--good: #188444` | `--bad: #D70015` | `--warn: #D97706`
2. **曜石深色 (`obsidianDark`)**
   - `--canvas: #0B0F17` | `--sidebar: #0D121C` | `--card: #141C2B` | `--raised: #1A2436`
   - `--ink: #E6EEF8` | `--sub: #94A3B8` | `--line: rgba(148, 163, 184, 0.16)`
   - `--accent: #2997FF` | `--good: #30D158` | `--bad: #FF453A` | `--warn: #F59E0B`
3. **暖砂创作者 (`warmStudio`)**
   - `--canvas: #F6EFE2` | `--sidebar: #ECE2D0` | `--card: #FBF7EF` | `--raised: #EFE6D5`
   - `--ink: #2F2418` | `--sub: #75624C` | `--line: rgba(120, 92, 54, 0.16)`
   - `--accent: #9A5B13` | `--good: #3C7D44` | `--bad: #C92A2A` | `--warn: #B45309`

### Component Vocabulary
- **Bento Card**: `border-radius: 22px`, `padding: 18px`, `border: 0.75px solid var(--line)`, `box-shadow: 0 1px 3px rgba(0,0,0,0.03)`.
- **MetricTile**: Label + icon, `34px` bold rounded tabular numeric value (`font-variant-numeric: tabular-nums`), `5px` height capsule progress bar (`--raised` track, `--accent` fill), muted caption.
- **StatusPill**: Capsule badge with `6px` dot + semibold tabular text on `color-mix(in srgb, tone 12%, transparent)`.
- **Liquid Glass Chrome**: `backdrop-filter: blur(22px) saturate(160%)`, subtle specular top border, pill/circle shapes for buttons, search bar, top Dynamic Island, and mobile `CompactDock`.
- **Responsive Layout**:
  - Wide (`>= 1080px`): 3-Pane Workbench (Left Sidebar `250px` | Center Main Pane | Right Live Inspector `300px`).
  - Medium (`768px–1079px`): 2-Pane (Sidebar + Main, Inspector opens as drawer).
  - Mobile (`< 768px`): Single pane + Liquid Glass top bar + floating bottom `CompactDock` capsule + slide-up drawers.

---

## 3. Fused Desktop Experience (NodeLane Island + DeskBox)

### A. Top Dynamic Island (inspired by `Wy2926/nodelane-island`)
- Lives persistently at the top-center of the Desktop Canvas & Workbench (and has a dedicated standalone `/island.html` overlay route for pinning to the Windows desktop).
- Contains modular interactive **Island Capsules / Pills**:
  1. **AI 动态 (`ai`)**: Active Codex & Antigravity session count + live pulsing dot when a job is running + quick preview of latest AI reply.
  2. **实时网速 (`net`)**: Live ↑ upload / ↓ download throughput (KB/s, MB/s).
  3. **硬件遥测 (`sys`)**: Live CPU% / RAM% compact pill.
  4. **专注计时 (`timer`)**: Click to start/pause/reset Pomodoro or custom timer right inside the island.
  5. **快捷剪贴板 (`clip`)**: Latest synced clipboard snippet count + quick copy/send-to-AI.
- **Click to Expand**: Clicking any pill (or the island) smoothly morphs the capsule into an expanded Liquid Glass panel with detailed controls (e.g., quick-send a prompt to Codex/Antigravity, view live network + CPU sparklines, toggle timer, paste clipboard item).
- **Drag Out to Dock Independently, Drag Back to Fuse (核心交互)**:
  - Each pill supports pointer drag (`pointerdown` / `pointermove` / `pointerup`).
  - Dragging a pill outside the Island threshold (`> 56px` away from the island rect) **detaches** it into an independent floating **Standalone Pill Widget** positioned wherever the user dropped it on the viewport (draggable freely afterwards, with a quick "融合回岛" button too).
  - Dragging a detached widget back near the Top Dynamic Island highlights the island with an attractive magnetic drop-zone glow; releasing **fuses** the pill seamlessly back into the main capsule!
  - State (which pills are docked vs fused, and their `{x, y}` coordinates) persists via `/api/state/desktop` + `localStorage`.

### B. DeskBox-Style Real-Folder Desktop Boxes & Widgets (inspired by `Tianyu199509/DeskBox`)
- Dedicated **桌面盒子 (`desktop`)** view (and standalone `/desktop.html` route) styled with translucent Win11 Fluent / SymHost Bento surfaces:
  - **Real-Folder Boxes**: Directly bound to real directories on disk (defaults: user's `Desktop`, `%USERPROFILE%\.gemini\antigravity\scratch`, and user-configurable custom folder paths).
    - Shows real files & folders with icons, sizes, modified times, instant filter, folder drill-down, create new text/markdown file, open folder in Windows Explorer (`explorer.exe`), and **"用 Codex / Antigravity 在此目录干活"** one-click launcher!
    - Zero proprietary file database: modifying files on disk reflects immediately; removing a box only removes the mapping, never deletes real files.
  - **Synced Productivity Widgets** (shared across Desktop View, Workbench, and Mobile PWA):
    - **双向剪贴板 (`Clipboard`)**: Reads/writes real Windows clipboard (`Get-Clipboard` / `Set-Clipboard`) on demand and keeps history synced to mobile so phone & PC copy-paste seamlessly.
    - **待办清单 (`Todos`)**: Add/toggle/delete todos; any todo has a **"派发给 Codex"** / **"派发给 Antigravity"** button!
    - **速记便签 (`Notes`)**: Markdown quick notes stored in SQLite + FTS5 searchable.
    - **全局快搜 (`Ctrl+K`)**: Unified search across Codex conversations, Antigravity conversations, DeskBox real files, Notes, and Todos.

---

## 4. Backend Architecture (`server/`)

Directory layout inside `weidingyi-workbench/`:

```text
symhub-workbench/
├── DESIGN_SPEC.md
├── package.json
├── upstream-manifest.json
├── start-symhub.cmd
├── server/
│   ├── index.mjs              # HTTP server (default port 4318, 0.0.0.0), SSE /api/events, static + API router
│   ├── config.mjs             # Config loader/saver (data/config.json), env overrides, default folders
│   ├── auth.mjs               # Localhost trust + pairing token + cookie session + QR SVG generator
│   ├── db.mjs                 # node:sqlite + FTS5 unified memory, notes, todos, clipboard, jobs, desktop layout
│   ├── adapters/
│   │   ├── codex.mjs          # Real ~/.codex reader (session_index.jsonl + rollout-*.jsonl) + codex queue/exec runner
│   │   ├── antigravity.mjs    # Real ~/.gemini/antigravity reader (transcript.jsonl + summaries db) + ConversationService HTTP+JSON client
│   │   ├── system.mjs         # Real Windows CPU/RAM/Disk/Net/GPU/Processes collector + optional Glances REST sidecar adapter
│   │   ├── remote.mjs         # Safe Web Terminal/command runner + Windows screenshot capture + Power/Lock + MeshCentral/QuickDesk sidecar bridge
│   │   ├── deskbox.mjs        # Real-folder filesystem box manager + Windows clipboard bridge + Explorer launcher
│   │   └── upstream.mjs       # Upstream release radar + Contract Smoke Tests for every adapter
│   └── tests/
│       └── smoke.test.mjs     # Automated Node test suite (`node --test`) verifying APIs, SQLite FTS5, real adapters, auth
├── web/
│   ├── index.html             # Unified SymHost 3-Pane Workbench + Top Dynamic Island + Mobile CompactDock PWA
│   ├── island.html            # Standalone chromeless Dynamic Island widget route
│   ├── desktop.html           # Standalone DeskBox + Dynamic Island desktop overlay route
│   ├── manifest.webmanifest   # PWA manifest for iOS/iPadOS/Android Add-to-Home-Screen
│   ├── sw.js                  # Lightweight PWA service worker (network-first for API, cache-first shell)
│   ├── css/
│   │   ├── tokens.css         # Exact 3 SymHost themes + Liquid Glass + Bento/MetricTile/StatusPill primitives
│   │   ├── app.css            # 3-pane responsive Workbench + CompactDock + Chat + Remote + Upstream views
│   │   └── island-deskbox.css # Dynamic Island morphing, drag-out standalone pills, magnetic fusion, DeskBox bento boxes
│   └── js/
│       ├── api.js             # Fetch wrapper, auth handling, SSE client, theme manager
│       ├── island.js          # Reusable Dynamic Island engine (expand, drag-out detach, drag-back fuse, timer, live data)
│       ├── deskbox.js         # Reusable DeskBox real-folder boxes + clipboard/todos/notes widgets
│       ├── views.js           # Overview, AI Sessions (Codex + Antigravity), PC & Remote, Upstream Radar, Inspector, Cmd+K Search
│       └── app.js             # Main shell controller & routing
├── integrations/
│   ├── nodelane-island/
│   │   ├── symhub_island.lua  # Ready-to-drop Lua plugin for official Wy2926/nodelane-island polling /api/island/summary
│   │   └── README.md
│   └── deskbox/
│       ├── symhub-widget/
│       │   ├── manifest.json  # Ready-to-use DeskBox custom widget manifest
│       │   └── logic.js       # Polls SymHub local API for AI status & quick dispatch
│       └── README.md
└── scripts/
    ├── phase1-setup.ps1       # Interactive Phase 1 installer/launcher for upstream sidecars (Tailscale, MeshCentral, Glances, DeskBox, NodeLane Island, Farfield, Porta)
    └── launch-desktop-overlay.ps1 # Launches Edge/Chrome app window for standalone Dynamic Island / DeskBox desktop mode
```

---

## 5. Real Data Schemas & API Contracts

### Codex Adapter (`server/adapters/codex.mjs`)
- **Discovery**:
  - Reads `%USERPROFILE%\.codex\session_index.jsonl` (UTF-8 line-by-line JSON `{ id, thread_name, updated_at }`).
  - Scans `%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl` (cached by mtime + size; limit recent 80 sessions by default for fast startup, lazy-load transcript on session open).
  - Extracts from rollout lines:
    - `type === "session_meta"` -> `payload.{id, session_id, cwd, cli_version, model_provider, timestamp, source}`
    - `type === "turn_context"` -> `payload.{cwd, model, effort, approval_policy}`
    - `type === "response_item"` with `payload.type === "message"` -> `payload.role` (`user`/`assistant`/`developer`) and extracted text from `payload.content` (handle both array of `{type, text}` blocks and string; skip noisy system boilerplate if marked `developer` unless toggled).
    - `type === "response_item"` with `payload.type === "custom_tool_call"` / `"function_call"` -> concise tool call summary entry.
    - `type === "event_msg"` -> `payload.type` (`user_message`, `agent_message`, `task_started`, `task_complete`, etc.).
- **Send Message**:
  - `POST /api/ai/send`: `{ provider: "codex", sessionId?: string, cwd?: string, prompt: string, mode?: "queue" | "exec" }`
  - If `sessionId` provided: runs `codex queue <sessionId> <prompt> --resume` (or if `mode === "exec"`, `codex exec resume <sessionId> <prompt>`).
  - If new session: runs `codex exec -C <cwd> --skip-git-repo-check <prompt>`.
  - Spawns child process asynchronously, creates a `jobId` tracked in SQLite + streamed live over SSE (`ai_job_update`), so the UI immediately shows live streaming output and final exit status!

### Antigravity Adapter (`server/adapters/antigravity.mjs`)
- **Discovery**:
  - Scans `%USERPROFILE%\.gemini\antigravity\brain\<id>\.system_generated\logs\transcript.jsonl` (and optionally reads `%USERPROFILE%\.gemini\antigravity\conversation_summaries.db` read-only if present to enrich titles).
  - Parses transcript JSONL lines:
    - `type === "USER_INPUT"` -> user message (`content`, `created_at`, `step_index`)
    - `type === "PLANNER_RESPONSE"` -> assistant response (`content`, `thinking`, `tool_calls`, `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `created_at`)
    - `type === "ERROR_MESSAGE"` -> error note (`error`, `error_code`)
  - Aggregates total `input_tokens`, `output_tokens`, `cache_read_tokens`, latest `model`, and active status (recently updated within 2 min or live `RUN_STATE_RUNNING` from `ConversationService`).
- **Official `ConversationService` Bridge**:
  - If `ANTIGRAVITY_LS_ADDRESS` & `ANTIGRAVITY_CSRF_TOKEN` are set in environment OR saved in local config (`antigravity.lsAddress`, `antigravity.csrfToken`):
    - Calls `POST http://<addr>/product.v1.ConversationService/ListConversations` (with headers `Content-Type: application/json`, `Connect-Protocol-Version: 1`, `x-antigravity-csrf-token: <token>`) to merge live `runState`, `title`, `pinned`, `starred`, `tags`.
    - `POST /api/ai/send` with `{ provider: "antigravity", title?, model?, prompt }` calls `CreateConversation` with `prompt: [{ text: prompt }]` and returns the created conversation ID!
    - Also supports `UpdateConversation` (pin/star/rename/archive).
  - When `ConversationService` is not connected (e.g. Antigravity app closed or token not yet configured), gracefully degrades to read-only local transcript browsing + clearly shows connection status & setup guide in UI (never crashes!).

### Key REST & SSE Endpoints
- `GET /api/health` — Server version, uptime, auth status, LAN/Tailscale URLs.
- `GET /api/auth/pairing` (localhost only) — Returns pairing token, LAN/Tailscale URLs, and inline QR code SVG.
- `POST /api/auth/login` — Exchanges token for HttpOnly cookie.
- `GET /api/events` — SSE stream (`metrics`, `ai_job_update`, `state_update`, `clipboard_update`, `island_update`).
- `GET /api/overview` — Aggregated counts for Bento MetricTiles (active Codex/Antigravity sessions, running jobs, CPU/RAM/Net, DeskBox count, upstream updates available).
- `GET /api/ai/sessions?provider=all|codex|antigravity&q=&limit=50` — Unified sorted list of all AI conversations.
- `GET /api/ai/sessions/:provider/:id` — Full normalized transcript + metadata + token totals.
- `POST /api/ai/send` — Send message / start task on Codex or Antigravity; returns `{ jobId, status }`.
- `GET /api/ai/jobs` & `GET /api/ai/jobs/:jobId` — Live and recent dispatched AI jobs + output logs.
- `GET /api/system/metrics` — Current CPU, RAM, Disks, Net speed (rxBps/txBps), GPU (if available), top processes, uptime, source (`native` or `glances`).
- `GET /api/remote/screenshot` — Captures real Windows primary screen as JPEG (resized cleanly for fast mobile loading).
- `POST /api/remote/exec` — Runs a command in specified `cwd` (timeout-bounded, output captured & logged) for quick mobile terminal control.
- `POST /api/remote/action` — Controlled system actions (`lock`, `open_url`, `media_play_pause`, `media_next`, `volume_mute`, `clipboard_pull`, `clipboard_push`).
- `GET /api/deskbox/boxes` / `POST /api/deskbox/boxes` / `DELETE /api/deskbox/boxes/:id` — Real-folder box mappings.
- `GET /api/deskbox/boxes/:id/files?subpath=` — Lists real files/folders on disk.
- `POST /api/deskbox/open` — Opens a real folder or file in Windows Explorer.
- `POST /api/deskbox/new-file` — Creates a real file/note inside a mapped folder.
- `GET /api/productivity/state` / `POST /api/productivity/todos` / `PATCH /api/productivity/todos/:id` / `DELETE /api/productivity/todos/:id` / `POST /api/productivity/notes` / `DELETE /api/productivity/notes/:id` / `GET /api/productivity/clipboard` / `POST /api/productivity/clipboard` — Synced Todos, Notes, and real Windows Clipboard bridge.
- `GET /api/search?q=` — Unified SQLite FTS5 search across AI sessions, Notes, Todos, and real DeskBox filenames.
- `GET /api/island/summary` — Ultra-fast JSON payload specifically tailored for both the Web Dynamic Island AND external `nodelane-island` Lua / `DeskBox` `.dbxwidget` plugins!
- `GET /api/state/desktop` / `PUT /api/state/desktop` — Persists Dynamic Island docked/fused pills, coordinates, theme preference, and DeskBox box layout.
- `GET /api/upstream/status?refresh=0|1` — Upstream Fusion Radar (local installed version, GitHub latest release, sidecar reachability, update command).
- `POST /api/upstream/smoke-test` — Runs live Contract Smoke Tests across every adapter and returns structured pass/fail report.
- `GET /api/config` / `PUT /api/config` — Safe configuration editor (MeshCentral URL, QuickDesk URL, Glances URL, Antigravity LS address/token, Farfield/Porta URLs, default workspace root).

---

## 6. Acceptance Criteria (QA Gate)
1. `node --test server/tests/smoke.test.mjs` passes 100% with 0 skipped/failed tests.
2. Server starts cleanly on Windows (`node server/index.mjs`) with zero uncaught errors and serves real local Codex & Antigravity sessions, real Windows CPU/RAM/Disk/Net telemetry, real local folders in DeskBox, and real SQLite FTS5 search results.
3. Visual & interactive verification in real Chromium browser:
   - Zero console errors and zero failed network requests (5xx/404).
   - All 3 SymHost themes (`原装极简浅色`, `曜石深色`, `暖砂创作者`) visibly switch palettes cleanly with legible contrast.
   - Top Dynamic Island renders smoothly, expands on click, **dragging a pill out detaches it into a standalone floating widget**, and **dragging it back fuses it into the island** (and persists across reload!).
   - DeskBox view shows real Windows files from mapped directories, supports creating todos/notes, syncing clipboard, and opening AI sessions for a folder.
   - AI Sessions view displays real Codex + Antigravity sessions, opens real transcripts with token/model metadata, and shows working message composer.
   - PC Status & Remote Control view displays live telemetry, real screenshot capture, working terminal command runner, and MeshCentral/QuickDesk embed config.
   - Upstream Radar view shows tracked GitHub projects and live Contract Smoke Test passes.
   - Mobile viewport (`390x844`) cleanly switches to Liquid Glass top bar + floating bottom `CompactDock` with zero horizontal overflow.
