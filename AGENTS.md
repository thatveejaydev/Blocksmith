# AGENTS.md

Rules for any agent working in this repository. Read this first.

## What this is

Blocksmith is a local MCP server (Node) plus a desktop Blockbench plugin. The server exposes `bb_*` tools; the plugin opens, syncs, inspects, renders and exports native `.bbmodel` projects. It has no generator, AI provider, telemetry or arbitrary-script tool, and none should be added.

## Layout

- `src/server/`: MCP transport (`index.js`, the entry point; never move it), tool schemas (`tools.js`, zod), file service (`files.js`).
- `src/plugin/`: Blockbench plugin sources. Panel assets are in `ui/`.
- `scripts/build.js` concatenates the plugin sources into `dist/blocksmith.js`.
- `test/` contains the unit suite (`unit.js`) and desktop suites (`live.js` and `stress.js`) with their shared `harness.js`.

## Architecture

- Keep MCP transport, tool schemas and project filesystem operations in the server. Reserve server stdout for MCP messages and send diagnostics to stderr.
- Keep Blockbench integration, editor state and rendering in the plugin.
- Keep the server and plugin protocol compatible. Preserve workspace boundaries, validation, conflict detection and recovery mechanisms.
- Edit plugin sources in `src/plugin/`. Never edit the generated `dist/blocksmith.js` directly.

## Hard rules

**Blocksmith is a neutral tool, not a director.** A connected model decides for itself what to build and how: geometry, style, texturing approach, file layout inside the workspace, and which languages or tools to use. Features must never steer, rank or second-guess those choices. Specifically, a feature must not:

- inject creative opinions, presets, templates or "recommended" workflows into tool output or instructions;
- add modes, quotas, step limits, mandatory sequences or approval gates the user didn't configure;
- silently alter, normalize or "fix" what the model wrote. Report problems as facts, such as validation errors or render output, and let the model decide what to do;
- hide information the model needs to judge its own work (status, inspection, renders, errors).

Enforce technical constraints required by Blockbench, file formats, filesystem safety or protocol correctness. Report violations factually without imposing creative preferences.

## Repository development workflow

- Use Node.js 22 or newer and install dependencies with `npm ci`.
- Format changed source files with `npx prettier --write <files>`. The repository's `.prettierrc` sets two spaces, single quotes, no semicolons and trailing commas.
- After changing plugin sources or panel assets, run `npm run build` before desktop tests. Include the regenerated `dist/blocksmith.js` in the changes.
- Add tests for new behavior and regression tests for bug fixes. `npm test` must pass before every commit.
- Run `npm run test:live` and `npm run test:stress` when changing `bridge.js`, `editor.js`, `render.js` or the refresh/history flow. The harness launches desktop Blockbench with a disposable profile and loads the built plugin. Set `BLOCKBENCH_EXE` for a custom executable path.
- Commits use Conventional Commits with an optional scope, e.g. `feat(references): ...`, `fix: ...`, `refactor!: ...`.
- Work on a topic branch. Don't push or commit unless explicitly asked.

## Using Blocksmith as a modeling tool (MCP)

These instructions apply only when creating or editing models through Blocksmith. Repository development follows the workflow above.

- Call `bb_status` (or check the open/create response) before writing files. `workspace` is the only writable directory.
- Start new models with `bb_create`, and open existing ones with `bb_open`.
- Keep one current `.bbmodel` at the returned `path`. Edit it in place and call `bb_refresh` after every write.
- Supporting files go in `textures/`, `renders/`, `exports/` and `scripts/`.
- Follow `referenceBoard.items` as visual guidance, and ask the user when directions conflict.