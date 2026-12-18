import { z } from 'zod'
const str = z.string().min(1).max(4096),
  flag = z.boolean().optional()
const project = str.optional(),
  revision = str.optional(),
  watch = flag,
  target = str.optional()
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
export const tools = {
  bb_status: [
    'Connection, workspace, tabs and referenceBoard with guidance and new or changed previews in previewIds order.',
    {},
  ],
  bb_create: [
    'Start each new model here. Creates and opens Name/Name.bbmodel and returns available reference guidance and previews. Edit the returned path in place and refresh. Use the returned folders for supporting files.',
    {
      name: z.string().min(1).max(100),
      format: z.enum(['free', 'bedrock']).optional(),
      watch,
    },
  ],
  bb_open: [
    'Open or refresh an existing absolute .bbmodel path, or focus a handle. Includes reference guidance and new or changed previews. Use bb_create for new models.',
    { path: str.optional(), project, watch },
  ],
  bb_refresh: [
    'Check registered source and PNGs for changes. Includes reference guidance and new or changed previews.',
    { project: str, revision, watch },
  ],
  bb_inspect: [
    'Read project data or diagnostics. Section reference lists image IDs, labels, purposes and notes. Request pixels by target ID for one reference or texture.',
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
        ])
        .optional(),
      target,
      depth: z.int().min(0).optional(),
      cursor: str.optional(),
      limit: z.int().min(1).max(200).optional(),
      pixels: flag,
    },
  ],
  bb_instructions: [
    'Only on user request. List pending selection edits, claim IDs before editing, then complete verified IDs or fail with reason using the returned claim token. Never repeat interrupted work.',
    {
      project,
      revision,
      action: z.enum(['list', 'claim', 'complete', 'fail']).optional(),
      ids: z.array(z.uuid()).min(1).max(100).optional(),
      claim: z.uuid().optional(),
      reason: z.string().trim().min(1).max(500).optional(),
    },
  ],
  bb_render: [
    'Render PNGs in Blockbench. Width and height are per view.',
    {
      project,
      revision,
      views: z.array(view).min(1).max(12).optional(),
      camera: z
        .strictObject({
          position: vec,
          target: vec,
          projection: z.enum(['orthographic', 'perspective']),
          span: z.number().positive().optional(),
          fov: z.number().min(1).max(175).optional(),
        })
        .optional(),
      width: size,
      height: size,
      target,
      animation: str.optional(),
      times: z.array(z.number().nonnegative()).min(1).max(24).optional(),
      background: z
        .string()
        .regex(/^#[a-fA-F0-9]{6}$/)
        .optional(),
      layout: z.enum(['sheet', 'separate']).optional(),
      destination: str.optional(),
    },
  ],
  bb_export: [
    'Compile portable .bbmodel to a new absolute destination.',
    {
      project: str,
      revision,
      destination: str,
      codec: z.literal('bbmodel').optional(),
      overwrite: flag,
      dryRun: flag,
      includeTextures: z.literal(true).optional(),
    },
  ],
}
// Calls that change nothing in the editor or on disk are safe to retry.
export function readOnly(name, args = {}) {
  if (name === 'bb_status' || name === 'bb_inspect') return true
  if (name === 'bb_render') return !args.destination
  if (name === 'bb_export') return !!args.dryRun
  if (name === 'bb_instructions') return (args.action || 'list') === 'list'
  return false
}
export const definitions = Object.entries(tools).map(
  ([name, [description, shape]]) => ({
    name,
    description,
    inputSchema: z.toJSONSchema(z.strictObject(shape)),
  }),
)
export function validate(name, args) {
  if (!Object.hasOwn(tools, name)) throw Error(`Unknown tool: ${name}`)
  return z.strictObject(tools[name][1]).parse(args)
}
