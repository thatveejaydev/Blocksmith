# Blocksmith Lite 0.2.1

Standalone local MCP server and desktop plugin for Blockbench. The artist or assistant authors files in any language. Lite opens, synchronizes, inspects, renders and exports native projects. There is no generator, AI provider, creative workflow, mode switch, telemetry or arbitrary script tool.

## Install on Windows

1. Keep the folder in a fixed location. Use Node.js 22 or newer. Run `npm ci` in this folder for a fresh install. The ZIP includes the built plugin. Run `npm run build` after changing plugin sources.
2. Add a separate stdio MCP server named `blocksmith-lite`. Use `node` and one argument, the absolute path to src/server/index.js. Adjust the path below if the folder moved. Start the client so the server creates its per-user pairing key.
3. In desktop Blockbench, open Plugins, choose Load Plugin from File and select `dist/blocksmith_lite.js`. Use the **Blocksmith Lite** panel to allow the folder containing your projects and outputs. Access starts with no allowed folders. Only allow trusted local folders.
4. Check `bb_status` for a connection. Open a .bbmodel through Lite. Existing unrelated tabs are left alone. To use an already open unmanaged file, save your work and close that tab first. For a clean AI comparison, leave the original Blocksmith server disabled in that client.

```json
{
  "mcpServers": {
    "blocksmith-lite": {
      "command": "node",
      "args": ["C:/Users/omiso/Desktop/blocksmith-lite/src/server/index.js"]
    }
  }
}
```

The default loopback port is 9394. To change it, set LITE_PORT in the client environment, disconnect in the panel, enter the same port and reconnect. A second client shares the host. Pairing uses a challenge signed with a key under %USERPROFILE%/.blocksmith-lite. Keep that directory private. Anyone running as your user can potentially access that key. Never put it in an MCP prompt or project. The editor and assistant are trusted local applications.

## Project layout

- `src/server/index.js` starts the MCP server. Keep this path in client configurations.
- `src/server/` contains the MCP transport, tool schemas and file service.
- `src/plugin/` contains the Blockbench integration, with panel assets in `ui/`.
- `scripts/build.js` assembles the plugin. Run `npm run build` to regenerate `dist/blocksmith_lite.js`.
- `test/` contains the unit, live and stress tests. Run `npm test` for the unit suite.

## Workspace discovery

Call bb_status before choosing where to generate files. A connected 0.2.1 plugin returns **workspace**, the first allowed directory passing the local write-access check, and **allowedFolders**, all currently accessible directory grants in panel order. Paths are absolute and canonical. Missing directories are skipped. The write check is advisory and does not guarantee a later save will succeed.

Create a fresh subfolder there for the model, its linked PNGs, renders and exports. Discovery does not grant access or create folders. A null workspace means there is no verified destination. If the list is empty, allow a project folder in the Lite panel. Disconnected sessions do not advertise cached grants.

When upgrading, save work and restart Blockbench and all clients sharing the Lite server. An older plugin may omit both fields. An older server may return a workspaceIssue through the new plugin.

## Artist dashboard

**Upgrade from 0.1.0.** Keep the same registration and installed file path. Save open work before reloading the plugin or restarting Blockbench. Restart the MCP clients so the server that owns the port also runs 0.2.1. Plugin reloads clear in-memory project handles and references. Reopen saved files through Lite to manage them again.

The panel remembers the last tab. **Instruct** holds the selection and queue. **Project** contains AI protection, references, snapshots and revision history. **Activity** groups consecutive matching requests by caller and shows the error count. Click the project name to collapse details or the sliders icon to manage allowed folders.

- **Sessions** opens when you click the connection status and shows the last caller, client name and version, recent activity and a short session ID. Expand the list to label or block a session. Blocking denies its editor calls until allowed again and leaves the transport available for other clients. A new process gets a new session ID. Disconnect stops all bridge access. Idle means no Lite request is executing. The panel cannot observe work done outside Blockbench.
- **Model** is client-reported only if the client provides a model string in its experimental blocksmith-lite capability under model, or tool call metadata under blocksmith-lite/model. These are optional Lite conventions. Without this information, the panel says Not reported. Set a manual label in the session list or supply LITE_MODEL_LABEL in the stdio environment. Labels are marked and do not verify the underlying model.
- **References** accepts up to eight PNGs per scope, up to 8 MiB each. Add images without a managed tab to share them across the session. Images added on a managed tab are scoped to its logical project and take precedence. Click to enlarge, edit labels inline, replace or remove. Images are in memory only. Use bb_inspect with section reference for the list and pass target as an ID or unique label plus pixels true for one image. Omit target for the first image.
- **History** records counts, client labels and isometric preview images where available. Compare two previews, export to an allowed folder, or open a recovered copy without overwriting the live project. Preview framing is automatic per version. Earlier history entries can lack thumbnails. Snapshot saves the live project including unsaved edits to the local recovery store. Manual snapshots remain until archived or removed. History metadata stays on disk. The activity list keeps the last 30 events in memory.
- **Appearance** follows the Blockbench theme. Use the settings section for allowed folders and connection details.

## AI protection

In a managed tab, select a group or element and choose **Protect selection** in the Lite panel or **Protect selection from AI** in the outliner context menu. Protected groups include their descendants. Use **Unlock selection**, unlock an individual entry, or **Unlock all** in the panel. To release an inherited lock, unlock its parent entry.

Lite compares incoming geometry, names, parent relationships and ancestor transforms before accepting a replacement tab. Keep UUIDs stable. A conflict rejects the entire refresh and pauses watching. Correct the source file or unlock the affected parts, then resume watching. Project summaries list protected roots under `protectedGeometry`. There is no MCP unlock command.

Locks are local to Blockbench and keyed by source path. They cannot prevent external writes to disk or protect copies at other paths. Manual editing remains available. After manually changing a protected part, select it and protect it again to update the stored comparison before closing. If the saved file no longer matches on reopen, open it directly in Blockbench, unlock the affected entries in Lite, then close and reopen through Lite. Textures, UVs and animation tracks are outside the scope of these locks.

## Select & Instruct

Reload the built plugin and restart MCP clients to pick up the new tool. Open a managed project, select groups or elements in Blockbench, type a change and click **Add instruction** or press **Ctrl+Enter**. Each entry captures the selection at that moment. Use the pencil to edit or the three-dot menu for other actions. Completed and archived entries appear under **History**. Queue more changes, then click **Copy AI prompt** and paste it into your AI chat. Adding an instruction alone starts no AI work.

The queue lives in Blockbench local storage, keyed by the project source path. It stays out of model exports. Moving the file starts a separate queue. Completed and failed entries stay out of pending requests until you reopen or edit them. If an element disappears, select its replacement and choose **Use current selection**.

When a claiming session disconnects, check **Interrupted** before marking work complete or reopening it. If the agent stopped but its session remains connected, **Release for review** invalidates its claim. This does not stop an agent from writing files. Check the model before retrying relative edits.

## MCP tools

| Tool | Use |
| --- | --- |
| bb_status | Connection, workspace, allowed folders, managed tabs, handles, revisions, watch and dirty status. Inactive tabs show their last audited state. |
| bb_open | Supply path or project. A known path checks disk again. Optional watch defaults off on first open. |
| bb_refresh | Supply project and optionally revision or watch. Returns unchanged, applied or conflict. |
| bb_instructions | On manual request, list pending entries on the active managed project. Use action `claim` with `ids` and the listed revision before editing. After verifying the result, send `complete` or `fail` with the returned `claim` token and the corresponding IDs. Include a reason for failures. |
| bb_inspect | Read summary, hierarchy, selection, transforms, uv, textures, animations or reference. Use pixels to request the attached PNG. Page with limit and cursor. |
| bb_render | Render the live tab. Supply views, camera, width, height, background, target UUID or unique name, animation and times as needed. Use layout separate for multiple inline PNGs. A destination accepts one image or sheet. |
| bb_export | Compile the active managed project as a portable .bbmodel. Supply project and destination. dryRun checks the destination. overwrite is explicit and cannot target a managed source. |

Use bb_open with a handle to focus before operating on an inactive project. For read calls, omitting project uses the current managed tab. Revisions identify editor content. A stale revision fails. Rendering shows the editor's accepted state, which can differ from disk during a conflict or when watching is disabled. To check the latest disk data, refresh first. A timeout or disconnect during publication can leave an uncertain outcome. Inspect the destination before retrying.

## Sync and recovery

The server reads a native JSON .bbmodel and its linked or embedded PNGs twice, checks paths, and embeds approved images before Blockbench loads them. Linked paths take precedence. The live tab uses internal bitmaps, so native saving can embed them. Watch checks the active tab on a 450 ms interval and periodically rechecks content. It resumes checking a managed tab when selected. Inactive watches do not switch your tab. Pause suspends automatic updates. Disconnect disables watching. A brief server failover leaves panel intent intact.

Optional multi-file consistency uses a sibling named `robot.bbmodel.lite.json` for `robot.bbmodel`. Write it last as a JSON map of relative filenames to lowercase SHA-256 hex digests of the exact file bytes, including the model and every linked PNG. Use forward slashes. Otherwise independent stable reads cannot guarantee a single generation.

Lite stages a new tab, checks decoded textures, geometry and animation data, then replaces the clean tab. The logical handle stays stable. The native tab UUID and undo stack change. A temporary tab may be visible. Keep manual edits pauses watching. Open incoming copy leaves the original alone. Back up and reload records the editor version before replacing it. History opens a previous snapshot as an unsaved copy. Save recovered copies to a new path. Export valuable edits separately before attempting recovery.

History lives in %USERPROFILE%/.blocksmith-lite/history. Each source has a hashed directory with an index and portable files. If the original is missing, locate its path in index.json and open a copy of the matching digest.bbmodel. The cache targets 512 MiB and retains up to 20 accepted entries per source plus manual and incoming backups. Archive old histories when full. Lite cannot recover external changes it never observed.

## Disable or remove

Disconnect, remove the separate MCP registration and uninstall Blocksmith Lite from Plugins. Remove its allowed folders through the panel before uninstalling if desired. With all clients stopped, optionally archive and remove the private .blocksmith-lite directory. Doing so discards backups and the pairing key. The original Blocksmith setup is independent.

See [verification and limits](VERIFICATION.md) before using the preview with important work.
