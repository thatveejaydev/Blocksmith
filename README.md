<div align="center">

# Blocksmith

<img src="https://img.shields.io/badge/MCP-server-7c3aed" alt="MCP server">
<img src="https://img.shields.io/badge/Blockbench-5.2.4%2B-1e88e5" alt="Blockbench 5.2.4+">
<img src="https://img.shields.io/badge/Node-22%2B-339933" alt="Node 22+">
<img src="https://img.shields.io/badge/version-0.0.1-orange" alt="Version 0.0.1">
<a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-97ca00" alt="License MIT"></a>

**Let your AI assistant build Blockbench models, while you stay in control.**

</div>

Blocksmith connects your AI assistant to [Blockbench](https://www.blockbench.net) through [MCP](https://modelcontextprotocol.io). Ask it to create, texture and animate models, then watch the results appear in Blockbench.

You can protect individual parts, provide reference images, request changes and recover earlier revisions. Your assistant chooses how to build the model.

## Gallery

Made with an AI assistant through Blocksmith.

|                                                      Cinderforge                                                      |                                                         Ironwood Roadster                                                         |
| :-------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------: |
| <img src="docs/gallery/cinderforge.png" alt="Cinderforge, a rusty furnace-powered mech with a drill arm" width="380"> | <img src="docs/gallery/ironwood-roadster.png" alt="Ironwood Roadster, a wooden steam-powered car with spoked wheels" width="480"> |

## Why Blocksmith?

- **Creative freedom.** Your assistant writes native `.bbmodel` files and textures directly, using whatever tools or scripts it has available.
- **Visual feedback.** The assistant can inspect model details, render different angles and check animation frames as it works.
- **Control over changes.** Blocksmith checks incoming edits against protected geometry before loading them. You can compare revisions and open recovered copies.
- **Local operation.** The server and plugin run on your computer. Blocksmith has no accounts, telemetry, built-in AI or tool for running arbitrary code inside Blockbench.

## Requirements

- [Blockbench](https://www.blockbench.net) desktop app, version 5.2.4 or newer. The web version can't run the plugin.
- [Node.js](https://nodejs.org) 22 or newer.
- An AI app that supports MCP over stdio and can write local files. Grant it access to your model folder so it can edit models and textures.
- Windows is the tested platform. Other systems may work.

## Installation

1. **Download Blocksmith** and keep the folder somewhere permanent. Open a terminal in that folder and run:

   ```sh
   npm ci
   ```

2. **Add Blocksmith to your AI app.** Add an MCP server named `blocksmith` that runs `node` with the full path to `src/server/index.js`. For example, in Claude Desktop's `claude_desktop_config.json`:

   ```json
   {
     "mcpServers": {
       "blocksmith": {
         "command": "node",
         "args": ["C:/path/to/blocksmith/src/server/index.js"]
       }
     }
   }
   ```

   In Claude Code you can run `claude mcp add blocksmith -- node C:/path/to/blocksmith/src/server/index.js` instead. Restart the AI app afterwards.

3. **Install the Blockbench plugin.** In Blockbench, open **File → Plugins → Load Plugin from File** and choose `dist/blocksmith.js`.

4. **Choose a working folder.** In the Blocksmith panel, open **Project → Working directory** and choose a folder for your models, for example `Documents/Models`.

5. **Check that it works.** Ask your AI: _"Check the Blocksmith status."_ It should report a connection and a writable workspace.

## Quick start

Ask your assistant to build a lantern.

> Create a new Blocksmith model called Lantern: a small iron hanging lantern with a glowing core. Render it from a few angles when you're done.

Then try:

- _"Make the handle thicker."_
- Lock the parts you like, then ask for changes to the rest.
- Add a reference image to the board and ask the AI to match its colors.
- Select a few parts, queue an instruction, then run the `instructions` prompt or paste the copied one into the chat.

Each model gets its own folder:

```text
Models/
└── Lantern/
    ├── Lantern.bbmodel   the model
    ├── textures/         texture images
    ├── renders/          pictures and animation frames
    ├── exports/          finished copies
    └── scripts/          any code the AI used to build the model
```

## Features

### Select & Instruct

Each queued request records which parts you selected. Apps that support MCP prompts can start the queue with the `instructions` prompt, for example `/mcp__blocksmith__instructions` in Claude Code. In other apps, copy the prompt from the panel into your AI chat. The assistant can mark each request complete or explain why it failed.

### Geometry locks

Locks protect individual elements and entire groups, including their descendants. Blocksmith rejects an update if it changes a protected part's shape, name, placement or hierarchy. Only you can release locks in Blockbench.

Locks apply when Blocksmith loads changes. Textures, UVs and animations remain editable, and external tools can still write to disk.

### Live sync

After each change, the assistant sees which parts were added, removed or modified, and can request a render and diagnostics in the same step. Auto refresh watches the active project's files and loads changes that pass validation. A lock conflict pauses automatic updates and leaves the live model intact.

### References

The reference board holds up to eight images with labels and notes about color, shape, style or other details. Blocksmith shares these notes and image previews with connected assistants. Project boards are saved beside the model. References added without a managed project last only for the session.

### History and snapshots

Revision history lets you compare available previews and open earlier versions as unsaved copies. Your assistant can list and compare revisions, or restore one as a separate model file. Blocksmith keeps up to 20 accepted revisions per model. Older revisions may expire sooner under the shared 512 MiB storage limit.

Manual snapshots include unsaved edits and are exempt from automatic cleanup.

### Renders

Your assistant can render the model from preset views or a custom camera, focus on one part and capture animation frames. It can save the images in the project's `renders/` folder.

### Artist dashboard

The dashboard shows connected sessions, recent requests and errors. You can name or block individual sessions or disconnect all sessions at once.

## How it works

```mermaid
flowchart LR
    You([You]) -- chat --> AI[AI assistant<br/>Claude, Cursor, ...]
    AI -- bb_* tools --> Server[Blocksmith server<br/>runs on your computer]
    AI -- writes --> Files[(Model folder<br/>.bbmodel, textures, scripts)]
    Server -- checks files --> Files
    Server <-- private local link --> Plugin[Blocksmith plugin<br/>inside Blockbench]
    Plugin --> BB[Your Blockbench project]
    Plugin -- pictures, details --> Server
    You -- locks, references,<br/>instructions --> Plugin
```

The assistant creates or opens a project through Blocksmith, then edits the model with its own file tools or with `bb_edit`. It needs its own tools to create texture files. Blocksmith validates the files and loads accepted changes into Blockbench. The assistant can then inspect or render the live project to check the result.

See the [technical reference](docs/REFERENCE.md) for the complete MCP tool list and details on sync and recovery.

## FAQ

**Does Blocksmith include an AI?**
No. Blocksmith connects the AI you already use to Blockbench. It never calls an AI service itself.

**Which AI models can I use?**
You can use a cloud-hosted or local model that can call tools through an AI app that supports MCP over stdio. Blocksmith can edit model files itself. To create texture files or run scripts, the app needs its own file-writing tools and permission to write to your local model folder.

**Who decides how the model is built?**
You set the creative direction. Your assistant chooses how to build, texture and animate the model. Blocksmith checks changes, loads them into Blockbench and provides inspection data and renders so the assistant can review its work.

**What determines the quality of the results?**
A more capable AI model can help with complex shapes, proportions and textures. A model with vision can also compare renders with your reference images and spot details to refine. Clear prompts, useful references and feedback across several revisions all influence the final result.

**Does it cost anything?**
Blocksmith is free and open source under the MIT license. Your AI app may have its own costs.

**Can the AI break or delete my model?**
A rejected refresh leaves the live tab intact, even if the file on disk has changed. Blocksmith limits its own file operations to the working folder. Your assistant's other tools have their own permissions. Keep separate backups of valuable projects.

**Is my data sent anywhere?**
Blocksmith sends model details, reference previews and renders to your connected AI app. Depending on its settings, the app may share these with its provider.

**Can I keep editing in Blockbench while the AI works?**
Yes. Blocksmith won't overwrite unsaved edits you made by hand. It tells the assistant which edits its file lacks, and loads the file once it contains them. Saving in Blockbench also writes your edits to the file. Otherwise, the panel shows a **Resolve changes** section where you can keep your edits, open the AI's version as a separate copy, or back up your version and load the new one.

**What model formats are supported?**
New models can be Generic (free) or Bedrock. Blocksmith opens compatible native `.bbmodel`, and `bb_export` saves portable `.bbmodel` copies. For other formats, export from Blockbench as usual.

**Can I use it with a model I already have?**
Yes. Ask the AI to open it with Blocksmith. If the model is already open in Blockbench, save it first. Blocksmith then reloads that tab and manages it, which clears its undo history.

**Can several AI sessions connect at once?**
Yes. They share one connection, and the dashboard shows each session so you can name or block it.

**Something stopped working. What should I try?**
Restart Blockbench and your AI app, then ask the AI to check the Blocksmith status. After updating Blocksmith, always restart both.

## Uninstalling

Click **Disconnect** in the Blocksmith panel, remove `blocksmith` from your AI app's MCP settings and uninstall the plugin from Blockbench. To erase local history and the pairing key, delete the `.blocksmith` folder in your user folder.

## Learn more

- [Technical reference](docs/REFERENCE.md): working folders, sync and recovery, history storage, the reference board and tool details.

---

Blocksmith is an independent project and is not affiliated with or endorsed by the Blockbench team.

## License

[MIT](LICENSE) © 2026 Vee Jay
