# SymHub widget for DeskBox

Use a current [DeskBox](https://github.com/Tianyu199509/DeskBox#readme) build with Widget Studio and QuickJS. Its [widget contracts](https://github.com/Tianyu199509/DeskBox/blob/main/src/DeskBox/Assets/CustomWidgets/capability-registry.json) put network I/O in the host. The manifest schedules a local Island summary every 15 seconds and an overview every 30 seconds. The offline script formats responses and dispatches a new AI task only when you choose a **Send** button.

1. Start SymHub, then check [the summary](http://127.0.0.1:4318/api/island/summary) and [the overview](http://127.0.0.1:4318/api/overview) on the same PC.
2. In PowerShell, from the repository root, package the two files together. Choose a new output name if the package already exists.

   ```powershell
   Add-Type -AssemblyName System.IO.Compression.FileSystem
   [IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path .\integrations\deskbox\symhub-widget).Path, (Join-Path $PWD 'symhub.dbxwidget'))
   ```

3. In DeskBox import the `.dbxwidget` package, inspect the preview, allow script execution and **LocalNetwork**, and add the widget to the desktop. Leave command execution disabled. The widget uses the Hub's loopback trust. No pairing token is needed.
4. Use **Refresh** to poll on demand. **Workbench** opens the root page once the Wave B frontend is available. To dispatch a task, enter a prompt and choose a provider. This sends the prompt immediately. Codex uses the Hub's configured workspace. Antigravity requires the live bridge.

DeskBox may retain local drafts and cached network responses, including preview text. Avoid sensitive prompts. If the Hub port changes, update both files, keep the loopback address, and repackage.
