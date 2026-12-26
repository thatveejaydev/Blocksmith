import { z } from 'zod'
import { formats, elementTypes } from './limits.js'
const str = z.string().min(1).max(4096),
  flag = z.boolean().optional()
const project = str
    .optional()
    .describe(
      'Project handle. Defaults to the focused managed tab. Must be the focused tab; use bb_open to switch.',
    ),
  handle = str.describe(
    'Project handle from bb_status, bb_open or bb_create. Must be the focused tab; use bb_open to switch.',
  ),
  revision = str
    .optional()
    .describe('Expected revision. Fails with stale_revision if it differs.'),
  watch = flag.describe(
    'Refresh automatically when source files change. Omit to keep the current setting, initially off.',
  )
const vec = z.array(z.number()).length(3)
const view = z.enum([
  'current',
  'iso',
  'iso_back',
  'north',
  'south',
  'east',
  'west',
  'top',
  'bottom',
])
const size = z.int().min(32).max(2048).optional()
// Optional checks that run after a refresh or edit loads.
const review = {
  diagnostics: flag.describe('Include the diagnostics section of bb_inspect.'),
  render: z
    .strictObject({
      views: z.array(view).min(1).max(12).optional(),
      width: size,
      height: size,
      target: str.optional(),
      animation: str.optional(),
      times: z.array(z.number().nonnegative()).min(1).max(24).optional(),
      background: z
        .string()
        .regex(/^#[a-fA-F0-9]{6}$/)
        .optional(),
    })
    .optional()
    .describe(
      'Attach a render, with these bb_render options. Its image follows any reference previews.',
    ),
}
const revisionId = z.string().regex(/^[a-f0-9]{8,64}$/)
// Tools whose every call leaves the editor and disk unchanged.
const alwaysReadOnly = ['bb_status', 'bb_inspect']
export const tools = {
  bb_status: [
    'Connection, workspace, tabs and referenceBoard with guidance and new or changed previews in previewIds order.',
    {},
  ],
  bb_create: [
    'Start each new model here. Creates and opens Name/Name.bbmodel and returns available reference guidance and previews. Edit the returned path in place and refresh. Use the returned folders for supporting files.',
    {
      name: z
        .string()
        .min(1)
        .max(100)
        .describe('Folder and file name, without path or extension.'),
      format: z
        .enum(formats)
        .optional()
        .describe('Blockbench format. Default free.'),
      watch,
    },
  ],
  bb_open: [
    'Open or refresh an existing absolute .bbmodel path, or focus a handle. A saved tab already open in Blockbench is taken over. Includes reference guidance and new or changed previews. Use bb_create for new models.',
    {
      path: str
        .optional()
        .describe(
          'Absolute .bbmodel path in the workspace. Supply either path or project.',
        ),
      project: str
        .optional()
        .describe(
          'Handle to focus and refresh. Supply either path or project.',
        ),
      watch,
    },
  ],
  bb_refresh: [
    'Check registered source and PNGs for changes and report what changed. A conflict lists Blockbench edits the file lacks. Nothing loads until the file contains them or the user resolves it. Includes reference guidance and new or changed previews.',
    { project: handle, revision, watch, ...review },
  ],
  bb_edit: [
    'Apply operations to the .bbmodel file in order and load the result. All succeed or none are written. An alternative to editing the file directly. Fields are native .bbmodel fields; see bb_inspect section format.',
    {
      project: handle,
      revision,
      operations: z
        .array(
          z.strictObject({
            op: z
              .enum(['add', 'update', 'move', 'delete', 'project'])
              .describe(
                'delete includes group contents. project changes top-level fields such as resolution.',
              ),
            kind: z
              .enum([...elementTypes, 'group', 'texture', 'animation'])
              .optional()
              .describe('For add.'),
            uuid: z
              .uuid()
              .optional()
              .describe('For add. Generated and returned if omitted.'),
            target: str
              .optional()
              .describe(
                'UUID or unique name, for update, move and delete. Textures cannot be deleted.',
              ),
            parent: str
              .optional()
              .describe(
                'Group UUID, unique name or root, for add and move. Moving keeps coordinates unchanged.',
              ),
            index: z
              .int()
              .min(0)
              .optional()
              .describe('Position among the siblings. Default last.'),
            data: z
              .record(z.string(), z.unknown())
              .optional()
              .describe(
                'Fields to set. Objects merge; arrays and null replace.',
              ),
            remove: z
              .array(str)
              .min(1)
              .max(100)
              .optional()
              .describe(
                'Dotted field paths to delete, for update and project.',
              ),
          }),
        )
        .min(1)
        .max(500)
        .describe('Later operations see the results of earlier ones.'),
      ...review,
    },
  ],
  bb_inspect: [
    'Read project data or diagnostics. Section reference lists image IDs, labels, purposes and notes. Section format describes .bbmodel fields and limits, and works without Blockbench. Request pixels by target ID for one reference or texture.',
    {
      project,
      revision,
      section: z
        .enum([
          'summary',
          'selection',
          'hierarchy',
          'transforms',
          'uv',
          'textures',
          'animations',
          'reference',
          'diagnostics',
          'format',
        ])
        .optional()
        .describe('Default summary.'),
      target: str
        .optional()
        .describe(
          'UUID or unique name of a node, texture, animation or reference, matching the section.',
        ),
      depth: z
        .int()
        .min(0)
        .optional()
        .describe(
          'Deepest outliner level to list, counted from 0 at the root.',
        ),
      cursor: str
        .optional()
        .describe('Cursor from the previous page. Repeat its other arguments.'),
      limit: z
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('Items per page. Default 50.'),
      pixels: flag.describe(
        'Attach the PNG for section textures (target required) or reference.',
      ),
    },
  ],
  bb_history: [
    'List or compare recorded revisions of the focused project, or restore one as a new model file.',
    {
      project,
      revision,
      action: z
        .enum(['list', 'compare', 'restore'])
        .optional()
        .describe('Default list, newest first.'),
      from: revisionId
        .optional()
        .describe('Revision ID from list. Required for compare and restore.'),
      to: revisionId
        .optional()
        .describe('For compare. Default is the loaded file revision.'),
      pixels: flag.describe('For compare. Attach stored previews.'),
      limit: z
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('For list. Default 50.'),
      destination: str
        .optional()
        .describe(
          'For restore. New absolute .bbmodel path in the workspace, in an existing folder. It opens as a separate project.',
        ),
    },
  ],
  bb_instructions: [
    'Only on user request. List pending selection edits, claim IDs before editing, then complete verified IDs or fail with reason using the returned claim token. Never repeat interrupted work.',
    {
      project,
      revision,
      action: z
        .enum(['list', 'claim', 'complete', 'fail'])
        .optional()
        .describe('Default list.'),
      ids: z
        .array(z.uuid())
        .min(1)
        .max(100)
        .optional()
        .describe('Instruction IDs. Required except for list.'),
      claim: z
        .uuid()
        .optional()
        .describe('Token returned by claim. Required for complete and fail.'),
      reason: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .optional()
        .describe('Required for fail.'),
    },
  ],
  bb_render: [
    'Render PNGs in Blockbench. Width and height are per view.',
    {
      project,
      revision,
      views: z
        .array(view)
        .min(1)
        .max(12)
        .optional()
        .describe(
          'Auto-framed views, or current for the viewport camera. Default iso. Cannot be combined with camera. Views times times: at most 32 images and 16777216 pixels in total.',
        ),
      camera: z
        .strictObject({
          position: vec.describe('World coordinates.'),
          target: vec.describe('World point to look at.'),
          projection: z.enum(['orthographic', 'perspective']),
          span: z
            .number()
            .positive()
            .optional()
            .describe(
              'Orthographic view height in model units. Default fits the model.',
            ),
          fov: z
            .number()
            .min(1)
            .max(175)
            .optional()
            .describe('Perspective vertical angle in degrees. Default 45.'),
        })
        .optional()
        .describe('Custom camera, instead of views.'),
      width: size.describe('Pixels. Default 768.'),
      height: size.describe('Pixels. Defaults to width.'),
      target: str
        .optional()
        .describe('UUID or unique name of the only group or element to show.'),
      animation: str
        .optional()
        .describe('UUID or unique name of the animation to pose.'),
      times: z
        .array(z.number().nonnegative())
        .min(1)
        .max(24)
        .optional()
        .describe(
          'Animation times in seconds. Each view renders once per time. Uses the selected animation if animation is omitted.',
        ),
      background: z
        .string()
        .regex(/^#[a-fA-F0-9]{6}$/)
        .optional()
        .describe('Solid color as #RRGGBB. Default none.'),
      layout: z
        .enum(['sheet', 'separate'])
        .optional()
        .describe('How to return multiple images. Default sheet.'),
      destination: str
        .optional()
        .describe(
          'New absolute .png path in the workspace, in an existing folder. Saves one image or sheet there instead of returning it.',
        ),
    },
  ],
  bb_export: [
    'Compile portable .bbmodel to a new absolute destination.',
    {
      project: handle,
      revision,
      destination: str.describe(
        'Absolute .bbmodel path in the workspace, in an existing folder.',
      ),
      codec: z.literal('bbmodel').optional(),
      overwrite: flag.describe(
        'Replace an existing file. Open project sources are always refused.',
      ),
      dryRun: flag.describe('Check the destination without writing.'),
      includeTextures: z
        .literal(true)
        .optional()
        .describe('Textures are always embedded.'),
    },
  ],
}
// Calls that change nothing in the editor or on disk are safe to retry.
export function readOnly(name, args = {}) {
  if (alwaysReadOnly.includes(name)) return true
  if (name === 'bb_render') return !args.destination
  if (name === 'bb_export') return !!args.dryRun
  if (name === 'bb_history') return args.action !== 'restore'
  if (name === 'bb_instructions') return (args.action || 'list') === 'list'
  return false
}
export const definitions = Object.entries(tools).map(
  ([name, [description, shape]]) => ({
    name,
    description,
    inputSchema: z.toJSONSchema(z.strictObject(shape)),
    // Tools that write only for some arguments are not marked read-only.
    annotations: { readOnlyHint: alwaysReadOnly.includes(name) },
  }),
)
export function validate(name, args) {
  if (!Object.hasOwn(tools, name)) throw Error(`Unknown tool: ${name}`)
  return z.strictObject(tools[name][1]).parse(args)
}
