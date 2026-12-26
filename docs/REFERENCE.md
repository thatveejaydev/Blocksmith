# Blocksmith technical reference

Detailed behavior of the server, plugin and sync. For an overview, see the [README](../README.md).

Standalone local MCP server and desktop plugin for Blockbench. The artist or assistant authors files in any language. Blocksmith opens, synchronizes, inspects, renders and exports native projects. There is no generator, AI provider, creative workflow, mode switch, telemetry or arbitrary script tool.

## Install on Windows

1. Keep the folder in a fixed location. Use Node.js 22 or newer. Run `npm ci` in this folder for a fresh install. The ZIP includes the built plugin. Run `npm run build` after changing plugin sources.
2. Add a stdio MCP server named `blocksmith`. Use `node` and one argument, the absolute path to src/server/index.js. Adjust the path below if the folder moved. Start the client so the server creates its per-user pairing key.
3. In desktop Blockbench, open Plugins, choose Load Plugin from File and select `dist/blocksmith.js`. Open **Blocksmith → Project → Working directory**. Choose a trusted local folder if no model is saved.
4. Check `bb_status` for a connection. Open a .bbmodel through Blocksmith. Existing unrelated tabs are left alone. Opening a saved file that already has a tab takes over that tab: Blocksmith reloads it from disk in the same position and its undo history is cleared. A tab with unsaved changes is refused with `unmanaged_tab`.

```json
{
  "mcpServers": {
    "blocksmith": {
      "command": "node",
      "args": ["D:/003_PROGRAMMING/mc_projects/blocksmith/src/server/index.js"]
    }
  }
}
```

The default loopback port is 9394. To change it, set BLOCKSMITH_PORT in the client environment, disconnect in the panel, enter the same port and reconnect. A second client shares the host. Pairing uses a challenge signed with a key under %USERPROFILE%/.blocksmith. Keep that directory private. Anyone running as your user can potentially access that key. Never put it in an MCP prompt or project. The editor and assistant are trusted local applications.

## Project layout

- `src/server/index.js` starts the MCP server. Keep this path in client configurations.
- `src/server/` contains the MCP transport, tool schemas and file service.
- `src/plugin/` contains the Blockbench integration, with panel assets in `ui/`.
- `scripts/build.js` assembles the plugin. Run `npm run build` to regenerate `dist/blocksmith.js`.
- `test/` contains the unit, live, workflow and stress tests. Run `npm test` for the unit suite. `npm run test:live`, `npm run test:workflow` and `npm run test:stress` need desktop Blockbench.

## Working directory

Each saved project defaults to the folder containing its model. **Change folder** lets you select a parent directory if textures or exports need to live alongside the model folder. Blocksmith remembers the choice by model path. Use Save As to move a model. Switching tabs changes which directory Blocksmith can access, including its subfolders. Projects stored together share access to that folder.

For an unsaved tab, choose a folder and save the model inside it to keep that choice. With no tab open, choose a folder to open your first model through MCP. Previous global folder settings are ignored.

Call bb_status before generating files. **workspace** is the active working directory after a local write check, or null if no writable directory is available. Choose a parent directory such as Models and call bb_create with a name such as Jeep. Blocksmith creates and opens Models/Jeep/Jeep.bbmodel and makes Models/Jeep the working directory. Creating another model from that managed tab places it alongside Jeep. After closing and reopening a model, check the working directory before creating another one.

Use the returned **path** for every edit and call bb_refresh after writing. Keep one current .bbmodel and use Project → History for accepted revisions and manual snapshots. Put linked images in textures/, previews and frames in renders/, deliverables in exports/ and generation code in scripts/. External tools must follow these paths themselves. Blocksmith leaves existing files in place and refuses to reuse an existing folder.

After upgrading, restart Blockbench and all clients sharing the Blocksmith server.

## Artist dashboard

Save open work before reloading the plugin or restarting Blockbench. Restart the MCP clients so the server that owns the port also runs 0.0.1. Plugin reloads clear project handles and shared session references. Reopen saved files through Blocksmith to manage them again.

The panel remembers the last tab. **Instruct** holds the selection and queue. **Project** contains AI protection, the working directory, references, snapshots and revision history. **Activity** groups consecutive matching requests by caller and shows the error count. Click the project name to collapse details or the sliders icon to manage connection settings.

- **Sessions** opens when you click the connection status and shows the last caller, client name and version, recent activity and a short session ID. Expand the list to label or block a session. Blocking denies its editor calls until allowed again and leaves the transport available for other clients. A new process gets a new session ID. Disconnect stops all bridge access. Idle means no Blocksmith request is executing. The panel cannot observe work done outside Blockbench.
- **Model** is client-reported only if the client provides a model string in its experimental blocksmith capability under model, or tool call metadata under blocksmith/model. These are optional Blocksmith conventions. Without this information, the panel says Not reported. Set a manual label in the session list or supply BLOCKSMITH_MODEL_LABEL in the stdio environment. Labels are marked and do not verify the underlying model.
- **References** accepts up to eight PNG, JPEG, WebP, GIF or BMP images per board, up to 8 MiB each. Non-PNG images are saved as PNG copies using the first frame and scaled down if needed to fit the storage limits. Click a thumbnail to enlarge it. Choose **Edit** to rename it, select multiple purposes, enter comma-separated custom purposes and add optional notes. With no purposes selected, the image is a general reference. Replacing an image keeps its ID and guidance.
- Images added without a managed tab are shared for the session only. Adding an image to a managed project creates a separate board that takes precedence. While connected, Blocksmith saves changes beside the model, for example in `references/model-Jeep/references.json` and PNG copies for `Jeep.bbmodel`. Reopening through Blocksmith restores the board. Keep the references folder with the model when moving it. If you rename the model, rename its board directory too.
- **Automatic reference context** is included in bb_status, bb_open, bb_create, bb_refresh and bb_edit. Each connected MCP client receives the active board for the requested project, including shared references when they apply. The first response with references includes PNG previews up to 384 pixels on the longest side. Each attachment corresponds to the ID at the same position in `referenceBoard.previewIds`.
- `referenceBoard.items` lists IDs, labels, purposes and notes. Its `version` tracks both the images and their guidance. The board state is `initial`, `changed` or `unchanged` for that connection and open project. Edits appear on the next call. Only new or replaced images need previews. Removing the last reference returns an empty list unless a shared board takes over. A new MCP connection or reopened project gets previews again.
- Use bb_inspect with section reference to list guidance on demand. Pass target as an ID or unique label plus pixels true for the stored PNG, including when a new conversation reuses an existing connection. Omit target for the first image. If a preview fails, its ID appears in `referenceBoard.unavailable` and Blocksmith retries it on the next call.
- **History** records counts, client labels and isometric preview images where available. Compare two previews, export within the working directory, or open a recovered copy without overwriting the live project. Preview framing is automatic per version. Earlier history entries can lack thumbnails. Snapshot saves the live project including unsaved edits to the local recovery store. Manual snapshots remain until archived or removed. History metadata stays on disk. The activity list keeps the last 30 events in memory.
- **Appearance** follows the Blockbench theme. Use the settings section for connection details.

## AI protection

In a managed tab, select a group or element and choose **Protect selection** in the Blocksmith panel or **Protect selection from AI** in the outliner context menu. Protected groups include their descendants. Use **Unlock selection**, unlock an individual entry, or **Unlock all** in the panel. To release an inherited lock, unlock its parent entry.

Blocksmith compares incoming geometry, names, parent relationships and ancestor transforms before accepting a replacement tab. Keep UUIDs stable. A conflict rejects the entire refresh and pauses watching. Correct the source file or unlock the affected parts, then resume watching. Project summaries list protected roots under `protectedGeometry`. There is no MCP unlock command.

Locks are local to Blockbench and keyed by source path. They cannot prevent external writes to disk or protect copies at other paths. Manual editing remains available. After manually changing a protected part, select it and protect it again to update the stored comparison before closing. If the saved file no longer matches on reopen, open it directly in Blockbench, unlock the affected entries in Blocksmith, then close and reopen through Blocksmith. Textures, UVs and animation tracks are outside the scope of these locks.

## Select & Instruct

Reload the built plugin and restart MCP clients to pick up the new tool. Open a managed project, select groups or elements in Blockbench, type a change and click **Add instruction** or press **Ctrl+Enter**. Each entry captures the selection at that moment. Use the pencil to edit or the three-dot menu for other actions. Completed and archived entries appear under **History**. Queue more changes, then run the `instructions` MCP prompt from your AI app, or click **Copy AI prompt** and paste it into your AI chat. The prompt takes an optional project handle and defaults to the focused project. Adding an instruction alone starts no AI work.

The queue lives in Blockbench local storage, keyed by the project source path. It stays out of model exports. Moving the file starts a separate queue. Completed and failed entries stay out of pending requests until you reopen or edit them. If an element disappears, select its replacement and choose **Use current selection**.

When a claiming session disconnects, check **Interrupted** before marking work complete or reopening it. If the agent stopped but its session remains connected, **Release for review** invalidates its claim. This does not stop an agent from writing files. Check the model before retrying relative edits.

## MCP tools

| Tool            | Use                                                                                                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bb_status       | Connection, active working directory, managed tabs, handles, revisions, watch and dirty status. Inactive tabs show their last audited state.                                                                                                                                                 |
| bb_create       | Supply a name without an extension, optional format (free or bedrock) and optional watch. Returns the opened project, source path, workspace and supporting folders.                                                                                                                         |
| bb_open         | Supply path or project. A known path checks disk again. Optional watch defaults off on first open.                                                                                                                                                                                           |
| bb_refresh      | Supply project and optionally revision or watch. Returns unchanged, applied or conflict, with the changes. Optional diagnostics and render run after loading.                                                                                                                                |
| bb_edit         | Apply add, update, move, delete and project operations to the .bbmodel file and load the result.                                                                                                                                                                                             |
| bb_history      | List or compare recorded revisions, or restore one to a new .bbmodel file and open it.                                                                                                                                                                                                       |
| bb_instructions | On manual request, list pending entries on the active managed project. Use action `claim` with `ids` and the listed revision before editing. After verifying the result, send `complete` or `fail` with the returned `claim` token and the corresponding IDs. Include a reason for failures. |
| bb_inspect      | Read summary, hierarchy, selection, transforms, uv, textures, animations, reference, diagnostics or format. The format section describes .bbmodel fields and limits and works without Blockbench. Use pixels to request the attached PNG. Page with limit and cursor.                        |
| bb_render       | Render the live tab. Supply views, camera, width, height, background, target UUID or unique name, animation and times as needed. Use layout separate for multiple inline PNGs. A destination accepts one image or sheet.                                                                     |
| bb_export       | Compile the active managed project as a portable .bbmodel. Supply project and destination. dryRun checks the destination. overwrite is explicit and cannot target a managed source.                                                                                                          |

Use bb_open with a handle to focus before operating on an inactive project. For read calls, omitting project uses the current managed tab. Revisions identify editor content. A stale revision fails and returns the current one in `details`. An unknown project handle returns the managed projects. Rendering shows the editor's accepted state, which can differ from disk during a conflict or when watching is disabled. To check the latest disk data, refresh first. A timeout or disconnect during a call that changes state returns outcome_unknown. Inspect the project or destination before retrying. Read-only calls (status, inspect, render without destination, export dryRun and listing instructions) return timeout or disconnected with retry true instead. If bb_create makes the files but cannot open them, it returns created_not_opened with the created path in details; open that path with bb_open rather than creating it again.

### Changes, conflicts and combined checks

An applied refresh or edit returns `changes` with the `added`, `removed` and `modified` items, their changed `fields`, and changed `project` fields. Lists stop at 50 items and `totals` then gives the full counts. Items are matched by UUID, or by a unique path if a script regenerated the UUIDs, which `newUuids` counts.

bb_refresh and bb_edit accept `diagnostics` and `render`. Both run after the change has loaded, so a problem with them is reported as `diagnosticsIssue` or `renderIssue` and does not undo the change. They are skipped on a conflict. Render images follow any reference previews.

When Blockbench has unsaved edits, a refresh compares them with the file:

- If the file matches the tab, for example after saving in Blockbench, the file is accepted. The tab and its undo history stay.
- If the file contains every edit, it loads normally.
- Otherwise the status is `conflict`. `editorChanges` lists the edits the file lacks and `fileChanges` lists what the file changed. Nothing loads until the file contains those edits or the artist resolves the conflict in the panel.

### Editing with bb_edit

Operations run in order on the file's own JSON, so linked textures stay linked and the indentation is kept. All of them succeed or nothing is written.

- `add` takes a `kind` (cube, mesh, group, texture or animation) and native fields in `data`. Generated UUIDs are returned in `added`.
- `update` merges objects in `data` and replaces arrays, null and other values. `remove` deletes dotted field paths.
- `move` changes the parent or position. Coordinates are not adjusted.
- `delete` removes an element, an animation, or a group with its contents. Textures cannot be deleted because that would shift face indices.
- `project` changes top-level fields such as `resolution`.

Validation, staging and geometry locks are checked before the file is written. An edit is refused with `file_changed` if the file differs from the loaded revision, with `conflict` if Blockbench has unsaved edits, and with `manifest_present` if the model uses a manifest. `edit_not_loaded` means the file was written but could not be loaded afterwards; use bb_refresh instead of repeating the edit.

### History

bb_history `list` returns revision IDs, categories, times and counts. `compare` reports the changes between two revisions, or from one revision to the loaded file. Blockbench snapshots spell out default values that files often omit, so fields present on one side only are listed separately as `unspecified` and `projectUnspecified`. `restore` writes the revision to a new file with its textures embedded and opens it as a separate project. The current model is not changed.

### Prompt and resource

The server offers the `instructions` prompt and the `blocksmith://format/bbmodel` resource, which holds the same text as the bb_inspect format section.

## Sync and recovery

The server reads a native JSON .bbmodel and its linked or embedded PNGs twice, checks paths, and embeds approved images before Blockbench loads them. Linked paths take precedence. When a file has several validation problems, the error reports the first one and lists up to 50 in `details.problems` with the full count in `details.total`. The live tab uses internal bitmaps, so native saving can embed them. Watch checks the active tab on a 450 ms interval and periodically rechecks content. It resumes checking a managed tab when selected. Inactive watches do not switch your tab. Pause suspends automatic updates. Disconnect disables watching. A brief server failover leaves panel intent intact.

Optional multi-file consistency uses a sibling named `robot.bbmodel.blocksmith.json` for `robot.bbmodel`. Write it last as a JSON map of relative filenames to lowercase SHA-256 hex digests of the exact file bytes, including the model and every linked PNG. Use forward slashes. Otherwise independent stable reads cannot guarantee a single generation.

Blocksmith stages a new tab, checks decoded textures, geometry and animation data, then replaces the clean tab. The logical handle stays stable. The native tab UUID and undo stack change. A temporary tab may be visible. Keep manual edits pauses watching. Open incoming copy leaves the original alone. Back up and reload records the editor version before replacing it. History opens a previous snapshot as an unsaved copy. Save recovered copies to a new path. Export valuable edits separately before attempting recovery.

History lives in %USERPROFILE%/.blocksmith/history. Each source has a hashed directory with an index and portable files. If the original is missing, locate its path in index.json and open a copy of the matching digest.bbmodel. The cache targets 512 MiB and retains up to 20 accepted and 10 incoming entries per source plus manual snapshots. When it fills, Blocksmith removes the oldest automatic entries across all models first. It always keeps manual snapshots, the newest entry and the newest accepted revision of each model. If only those remain, refreshes still apply and report historyIssue; archive old model folders from the history directory. A revision is recorded as accepted only after its tab replaces the previous one. If history cannot be written after that, the refresh still applies and reports historyIssue. Blocksmith cannot recover external changes it never observed.

## Disable or remove

Disconnect, remove the MCP registration and uninstall Blocksmith from Plugins. With all clients stopped, optionally archive and remove the private .blocksmith directory. Doing so discards backups and the pairing key.
