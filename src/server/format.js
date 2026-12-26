import {
  formats,
  elementTypes,
  unsupportedSections,
  maxModelBytes,
  maxTextureBytes,
  maxTextureTotal,
  maxTexturePixels,
} from './limits.js'
const mib = (n) => n / 1048576 + ' MiB'
const code = (list) => list.map((x) => '`' + x + '`').join(', ')
// Describes fields and limits only. It must not suggest what or how to model.
export const formatReference = `# .bbmodel fields accepted by Blocksmith

A .bbmodel file is one UTF-8 JSON object. Fields marked required are checked on every open, refresh and edit. Blockbench fills in defaults for omitted optional fields.

## Top level

- \`meta\`: \`format_version\` ("5.0"), \`model_format\` (required: ${code(formats)}), \`box_uv\` (project default).
- \`name\`: string.
- \`resolution\`: \`{ width, height }\`, the project UV size.
- \`elements\`: required array.
- \`groups\`: array of group records (format 5.0).
- \`outliner\`: hierarchy. Entries are element UUID strings or \`{ uuid, children: [...] }\` for groups. Files older than 5.0 store the group fields inline here instead of in \`groups\`.
- \`textures\`, \`animations\`: arrays.
- Rejected when non-empty: ${code(unsupportedSections)}.

Every element, group, texture and animation requires a \`uuid\` that is unique across all four lists.

## Coordinates

Y is up and north is -Z. Element and group \`origin\` values and cube \`from\`/\`to\` values are in model space, not relative to the parent. Mesh vertices are relative to the mesh \`origin\`. \`rotation\` is [x, y, z] in degrees around \`origin\`, applied in ZYX Euler order. In Bedrock geometry 16 units are one block.

## Elements

Supported \`type\` values: ${code(elementTypes)}. A missing \`type\` means cube. The bedrock format has no mesh support in Blockbench.

- Common: \`uuid\`, \`name\`, \`type\`, \`origin\`, \`rotation\`, \`color\` (marker index), \`visibility\`, \`export\`, \`locked\`.
- Cube: \`from\`, \`to\`, \`inflate\`, \`box_uv\`, \`uv_offset\` ([u, v], box UV only), \`mirror_uv\`, \`autouv\` (0 off, 1 on, 2 relative), \`faces\`.
- Cube \`faces\` keys: \`north\`, \`south\`, \`east\`, \`west\`, \`up\`, \`down\`. Each has \`uv\` [u1, v1, u2, v2], \`texture\` and \`rotation\` (0, 90, 180 or 270). Reversed UV coordinates mirror the face.
- Mesh: \`vertices\` maps vertex keys to [x, y, z]. \`faces\` maps face keys to \`{ vertices: [keys], uv: { key: [u, v] }, texture }\`. Two vertices form an edge; three or four form a face.

\`texture\` is a zero-based index into \`textures\`. \`null\` disables the face. An index outside the array is rejected.

## Groups

\`uuid\`, \`name\`, \`origin\`, \`rotation\`, \`color\`, \`visibility\`, \`export\`. Bone animations target groups by UUID.

## Textures

- \`uuid\`, \`name\`, and either \`relative_path\` (a .png path relative to the model file) or \`source\` (\`data:image/png;base64,...\`). A linked path takes precedence.
- \`uv_width\`, \`uv_height\`: UV size of this texture. The free format uses it per texture; bedrock uses the project \`resolution\`.
- UV units are independent of the pixel size. Coordinates run from 0 to the UV size, with the origin at the top left.
- PNG only, no layers, at most ${maxTexturePixels} pixels and ${mib(maxTextureBytes)} per linked file. All textures together: ${mib(maxTextureTotal)}. The .bbmodel file: ${mib(maxModelBytes)}.

## Animations

- \`uuid\`, \`name\`, \`length\` (seconds), \`loop\` (\`once\`, \`hold\` or \`loop\`), \`snapping\` (steps per second), \`animators\`.
- \`animators\` maps group UUIDs to \`{ name, type: "bone", keyframes: [...] }\`.
- Keyframe: \`uuid\`, \`channel\` (\`rotation\`, \`position\` or \`scale\`), \`time\` (seconds), \`interpolation\` (\`linear\`, \`catmullrom\`, \`bezier\` or \`step\`), \`data_points\` ([{ x, y, z }], numbers or Molang strings).
- External animation files and sound or particle files are rejected.
`
