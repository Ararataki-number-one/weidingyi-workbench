# SymHub for NodeLane Island

Start SymHub on this PC and check [the summary](http://127.0.0.1:4318/api/island/summary). The plugin uses the [NodeLane HTTP API](https://github.com/Wy2926/nodelane-island/blob/main/docs/plugin-api/http.md) in host 0.4.2 or newer. Every two seconds it requests that address directly, without a proxy, redirect, or pairing token. It shows active sessions and download speed. Expand it for running jobs, both network directions, CPU, RAM and **Open Workbench**. The button opens the local root URL in the default browser once Wave B supplies the page.

## Install

For a release host, use the official [packaging guide](https://github.com/Wy2926/nodelane-island-plugin/blob/main/docs/guide/publish.md) to obtain or build `island-cli.exe`. With the CLI on PATH, run the following from the repository root in PowerShell. The CLI uses a local signing identity and can create it in Windows Credential Manager.

```powershell
island-cli.exe pack .\integrations\nodelane-island\symhub_island.lua --output .\symhub-island.island
island-cli.exe verify .\symhub-island.island
```

After both checks succeed, drag the verified package onto the Island and approve import. No store upload is needed. For a Debug or dev-tools host, exit the running instance from the tray and run `island.exe --dev-plugins .\integrations\nodelane-island` directly instead.

If the badge says **Hub offline**, check the summary link and reload the plugin. If you changed the Hub port, update the `hub` constant and rebuild. Keep the loopback address. The plugin uses LuaJIT FFI only to open this fixed URL. It never sends a prompt or displays a clipboard preview.
