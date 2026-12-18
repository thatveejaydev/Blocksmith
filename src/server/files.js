import fs from 'node:fs'
import path from 'node:path'
import nodeCrypto from 'node:crypto'
import os from 'node:os'
const home = path.join(os.homedir(), '.blocksmith')
const cache = path.join(home, 'history')
const keyOf = (p) => (path.sep === '\\' ? p.toLowerCase() : p)
const hash = (data) =>
  nodeCrypto.createHash('sha256').update(data).digest('hex')
const id = () => nodeCrypto.randomUUID()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function fail(code, message = code) {
  throw Object.assign(Error(message), { code })
}
function local(p) {
  if (!path.isAbsolute(p) || /^[\\/]{2}/.test(p) || p.slice(2).includes(':'))
    fail('blocked_path', 'Absolute local paths only')
  return path.normalize(p)
}
function inside(parent, p) {
  const rel = path.relative(parent, p)
  return (
    !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
  )
}
function checkPath(folder, p, output = false) {
  p = local(p)
  const test = (f) => {
    if (!folder || !inside(folder, f) || inside(home, f))
      fail(
        'blocked_path',
        p + ' is outside the working directory. Check bb_status for workspace.',
      )
  }
  test(p)
  if (output && fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
    fail('blocked_path', p)
  const real = output
    ? path.join(fs.realpathSync(path.dirname(p)), path.basename(p))
    : fs.realpathSync(p)
  test(local(real))
  return real
}
function read(p, max = 32 * 1024 * 1024) {
  const st = fs.statSync(p)
  if (!st.isFile() || st.size > max)
    fail('unsupported_asset', 'File too large or invalid: ' + p)
  return fs.readFileSync(p)
}
function png(b, name = '') {
  const prefix = name ? `Invalid PNG (${name}): ` : 'Invalid PNG: '
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47)
    fail('invalid_png', prefix + 'bad PNG header')
  const w = b.readUInt32BE(16),
    h = b.readUInt32BE(20)
  if (!w || !h || w * h > 16777216)
    fail('invalid_png', `${prefix}dimensions ${w}x${h} out of bounds`)
  return 'data:image/png;base64,' + b.toString('base64')
}
function parseJson(raw, filePath, reviver) {
  try {
    return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''), reviver)
  } catch (e) {
    if (e instanceof SyntaxError)
      fail(
        'invalid_json',
        `Invalid JSON in ${path.basename(filePath)}: ${e.message}`,
      )
    throw e
  }
}
function clean(model, source, hashes, checked) {
  const format = model.meta?.model_format
  if (!['free', 'bedrock'].includes(format))
    fail(
      'unsupported_format',
      `Unsupported meta.model_format ${JSON.stringify(format)}; expected "free" or "bedrock"`,
    )
  if (!Array.isArray(model.elements))
    fail('unsupported_format', 'Expected top-level elements array')
  for (const k of [
    'backgrounds',
    'skin_model',
    'history',
    'editor_state',
    'animation_controllers',
    'reference_images',
    'export_options',
  ]) {
    if (model[k] && Object.keys(model[k]).length)
      fail('unsupported_asset', `Unsupported project section: ${k}`)
  }
  const deps = [source],
    textures = model.textures || []
  let bytes = 0
  for (const t of textures) {
    const texLabel = t.name || t.uuid || 'unnamed'
    if (t.layers?.length)
      fail('unsupported_asset', `Texture "${texLabel}" uses unsupported layers`)
    const link = t.relative_path || t.path
    let b
    if (link) {
      if (/^[\\/]{2}|^[a-z]+:\/\//i.test(link))
        fail(
          'blocked_path',
          `Texture "${texLabel}" has disallowed path: ${link}`,
        )
      const p = checked(path.resolve(path.dirname(source), link))
      if (!/\.png$/i.test(p))
        fail(
          'unsupported_asset',
          `Texture "${texLabel}" linked file must be .png: ${link}`,
        )
      b = read(p, 16777216)
      deps.push(p)
      hashes.set(p, hash(b))
    } else {
      if (!/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(t.source))
        fail(
          'missing_dependency',
          `Texture "${texLabel}" requires a valid base64 PNG source or linked path`,
        )
      b = Buffer.from(t.source.split(',')[1], 'base64')
    }
    bytes += b.length
    if (bytes > 48 * 1024 * 1024)
      fail('unsupported_asset', 'Texture budget exceeded (48 MiB max)')
    delete t.path
    delete t.relative_path
    t.internal = true
    t.source = png(b, link || texLabel)
  }
  for (const a of model.animations || []) {
    if (
      a.path ||
      a.animators?.effects?.keyframes?.some((k) =>
        k.data_points?.some((p) => p.file),
      )
    )
      fail(
        'unsupported_asset',
        `Animation "${a.name || a.uuid || 'unnamed'}" references external media`,
      )
  }
  const ids = new Map()
  const labeled = [
    ...model.elements.map((e) => ['element', e]),
    ...(model.groups || []).map((g) => ['group', g]),
    ...textures.map((t) => ['texture', t]),
    ...(model.animations || []).map((a) => ['animation', a]),
  ]
  for (const [kind, e] of labeled) {
    const desc = `${kind}${e.name ? ` "${e.name}"` : ''}`
    if (!e.uuid) fail('invalid_project', `Missing uuid on ${desc}`)
    if (ids.has(e.uuid))
      fail(
        'invalid_project',
        `Duplicate uuid "${e.uuid}" on ${desc} (already used by ${ids.get(e.uuid)})`,
      )
    ids.set(e.uuid, desc)
  }
  for (const e of model.elements) {
    const kind = e.type || 'cube'
    if (!['cube', 'mesh'].includes(kind))
      fail(
        'unsupported_asset',
        `Unsupported element type "${kind}" on "${e.name || e.uuid}"`,
      )
    for (const [face, f] of Object.entries(e.faces || {})) {
      if (f.texture != null && f.texture !== false) {
        const index =
          typeof f.texture === 'string' && /^(0|[1-9]\d*)$/.test(f.texture)
            ? Number(f.texture)
            : f.texture
        const valid =
          Number.isInteger(index) && index >= 0 && index < textures.length
        if (!valid) {
          const expected = textures.length
            ? `expected index 0..${textures.length - 1}`
            : 'project has no textures'
          fail(
            'missing_dependency',
            `Element "${e.name || e.uuid}" (${e.uuid}) face "${face}" texture=${JSON.stringify(f.texture)} (${expected})`,
          )
        }
      }
    }
  }
  return deps
}
function candidate(source, checked) {
  const p = checked(source)
  if (!/\.bbmodel$/i.test(p))
    fail('unsupported_format', `Expected .bbmodel file: ${path.basename(p)}`)
  const raw = read(p),
    hashes = new Map([[p, hash(raw)]])
  const model = parseJson(raw, p, (k, v) => {
    if (['__proto__', 'constructor', 'prototype'].includes(k))
      fail('invalid_project', `Disallowed key "${k}" in ${path.basename(p)}`)
    return v
  })
  const deps = clean(model, p, hashes, checked),
    data = JSON.stringify(model)
  const manifest = p + '.blocksmith.json'
  if (fs.existsSync(manifest)) {
    const expected = parseJson(read(checked(manifest), 1024 * 1024), manifest)
    if (!expected || typeof expected !== 'object' || Array.isArray(expected))
      fail(
        'invalid_json',
        `Expected JSON object in manifest ${path.basename(manifest)}`,
      )
    for (const [file, digest] of hashes) {
      const name = path
        .relative(path.dirname(p), file)
        .split(path.sep)
        .join('/')
      if (expected[name] !== digest)
        fail(
          'incomplete_write',
          expected[name]
            ? `Manifest digest mismatch for "${name}" in ${path.basename(manifest)}`
            : `Manifest ${path.basename(manifest)} is missing entry for "${name}"`,
        )
    }
    deps.push(manifest)
  }
  return { source: p, deps, data, digest: hash(data) }
}
async function stable(p, checked) {
  let last
  for (let i = 0; i < 3; i++) {
    try {
      const a = candidate(p, checked)
      await delay(90 * (i + 1))
      if (candidate(p, checked).digest === a.digest) return a
      last = null
    } catch (e) {
      if (
        ![
          'ENOENT',
          'EBUSY',
          'invalid_png',
          'invalid_json',
          'incomplete_write',
        ].includes(e.code)
      )
        throw e
      last = e
      if (i === 2 && e.code === 'ENOENT')
        fail('missing_dependency', e.path || e.message)
      await delay(100)
    }
  }
  if (last) {
    if (last.code === 'EBUSY') fail('busy', last.message || 'File is busy')
    throw last
  }
  fail(
    'incomplete_write',
    `File kept changing during read: ${path.basename(p)}`,
  )
}
function saveHistory(source, data, category, detail = {}) {
  const dir = path.join(cache, hash(keyOf(source)))
  fs.mkdirSync(dir, { recursive: true })
  const digest = hash(data),
    blob = path.join(dir, digest + '.bbmodel'),
    index = path.join(dir, 'index.json')
  const entries = historyFor(source)
  if (!fs.existsSync(blob)) {
    let total = 0
    for (const d of fs.readdirSync(cache))
      for (const f of fs.readdirSync(path.join(cache, d)))
        total += fs.statSync(path.join(cache, d, f)).size
    if (total + Buffer.byteLength(data) > 512 * 1024 * 1024)
      fail('cache_full', 'Clear unneeded backups before refreshing')
    atomic(blob, Buffer.from(data))
  }
  if (hash(fs.readFileSync(blob)) !== digest) fail('recovery_required', blob)
  if (entries[0]?.digest === digest && entries[0].category === category) return
  const { client, preview } = detail
  const model = JSON.parse(data)
  const counts = {
    elements: model.elements?.length || 0,
    textures: model.textures?.length || 0,
    animations: model.animations?.length || 0,
  }
  entries.unshift({
    digest,
    source,
    category,
    time: new Date().toISOString(),
    counts,
    client: typeof client === 'string' ? client.slice(0, 160) : undefined,
    preview:
      typeof preview === 'string' &&
      preview.length < 160000 &&
      preview.startsWith('iVBOR')
        ? preview
        : undefined,
  })
  const removed = []
  while (entries.filter((x) => x.category === 'accepted').length > 20)
    removed.push(
      ...entries.splice(
        entries.findLastIndex((x) => x.category === 'accepted'),
        1,
      ),
    )
  atomic(index, Buffer.from(JSON.stringify(entries)), true)
  for (const e of removed)
    if (!entries.some((x) => x.digest === e.digest))
      fs.rmSync(path.join(dir, e.digest + '.bbmodel'), { force: true })
}
function historyFor(source) {
  const f = path.join(cache, hash(keyOf(source)), 'index.json')
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []
}
function atomic(p, b, overwrite = false) {
  const temp = p + '.' + id() + '.tmp'
  try {
    fs.writeFileSync(temp, b, { flag: 'wx', flush: true })
    if (hash(fs.readFileSync(temp)) !== hash(b)) fail('write_failed')
    if (overwrite) fs.renameSync(temp, p)
    else fs.linkSync(temp, p)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}
function publish(
  checked,
  protectedFiles,
  dest,
  b,
  ext,
  overwrite = false,
  dry = false,
) {
  const p = checked(dest, true)
  if (path.extname(p).toLowerCase() !== ext) fail('unsupported_format')
  if (protectedFiles.some((f) => keyOf(f) === keyOf(p)))
    fail('protected_source')
  if (!overwrite && fs.existsSync(p)) fail('output_exists', p)
  if (!dry) atomic(p, b, overwrite)
  return { path: p, bytes: b.length, sha256: hash(b), dryRun: dry }
}

// A board belongs to one source, even when several models share a folder.
function referenceBoard(checked, source, change, protectedPaths) {
  source = checked(source)
  if (!/\.bbmodel$/i.test(source)) fail('invalid_arguments')
  let dir = path.dirname(source)
  for (const part of ['references', 'model-' + path.parse(source).name]) {
    dir = checked(path.join(dir, part), true)
    if (!fs.existsSync(dir)) {
      if (!change) return { list: [], version: null }
      fs.mkdirSync(dir)
    }
    if (!fs.statSync(dir).isDirectory()) fail('invalid_reference_folder')
  }
  const file = (name) => checked(path.join(dir, name), true)
  const manifest = file('references.json')
  const raw = fs.existsSync(manifest) ? read(manifest, 256 * 1024) : null
  const version = raw && hash(raw)
  if (change && change.version !== version)
    fail(
      'reference_conflict',
      'References changed on disk. Reopen the model before editing.',
    )
  const previous = raw ? parseJson(raw, manifest) : []
  if (!Array.isArray(previous) || previous.length > 8)
    fail('invalid_references')
  const rows = change ? change.list : previous
  if (!Array.isArray(rows) || rows.length > 8) fail('invalid_references')
  const ids = new Set()
  const files = new Map()
  const list = rows.map((row) => {
    const { uuid, name, purposes, notes } = row
    if (
      !/^[0-9a-f-]{36}$/i.test(uuid) ||
      ids.has(uuid) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 60 ||
      !Array.isArray(purposes) ||
      !purposes.length ||
      purposes.length > 24 ||
      purposes.some(
        (p) => typeof p !== 'string' || !p.trim() || p.length > 60,
      ) ||
      typeof notes !== 'string' ||
      notes.length > 1000
    )
      fail('invalid_references')
    ids.add(uuid)
    const incoming = change && row.data !== undefined
    const saved = previous.find((p) => p.uuid === uuid)?.file
    if (!incoming && !/^[a-f0-9]{64}\.png$/.test(saved))
      fail('invalid_references')
    const bytes = incoming
      ? Buffer.from(row.data, 'base64')
      : read(file(saved), 8388608)
    if (bytes.length > 8388608) fail('invalid_png')
    png(bytes)
    const image = hash(bytes) + '.png'
    if (!incoming && image !== saved) fail('invalid_reference_image')
    files.set(image, bytes)
    return {
      uuid,
      name,
      purposes,
      notes,
      ...(change ? { file: image } : { data: bytes.toString('base64') }),
    }
  })
  if (!change) return { list, version }
  for (const [image, bytes] of files) {
    const dest = file(image)
    if (!fs.existsSync(dest)) atomic(dest, bytes)
    else if (!read(dest, 8388608).equals(bytes)) fail('invalid_reference_image')
  }
  const data = Buffer.from(JSON.stringify(list, null, 2))
  atomic(manifest, data, !!raw)
  // Only prune unchanged board-owned images after the new manifest commits.
  for (const row of previous) {
    try {
      if (!/^[a-f0-9]{64}\.png$/.test(row.file) || files.has(row.file)) continue
      const old = file(row.file)
      if (
        !protectedPaths.some((p) => keyOf(p) === keyOf(old)) &&
        hash(read(old, 8388608)) + '.png' === row.file
      )
        fs.unlinkSync(old)
    } catch {
      /* A cleanup failure must not undo a successful save. */
    }
  }
  return { version: hash(data) }
}

function createModel(folder, name, format = 'free') {
  if (!folder) fail('blocked_path', 'Choose a working directory first')
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > 100 ||
    name.trim() !== name ||
    /[<>:"/\\|?*\x00-\x1f]|\.$|\.bbmodel$/i.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ||
    !['free', 'bedrock'].includes(format)
  )
    fail('invalid_arguments', 'Use a plain model name without a file extension')
  const workspace = checkPath(folder, path.join(folder, name), true)
  try {
    fs.mkdirSync(workspace)
  } catch (e) {
    if (e.code === 'EEXIST')
      fail(
        'already_exists',
        'Folder already exists. Open the existing model or choose another name.',
      )
    throw e
  }
  const folders = {}
  try {
    for (const key of ['textures', 'renders', 'exports', 'scripts']) {
      const dir = checkPath(workspace, path.join(workspace, key), true)
      fs.mkdirSync(dir)
      folders[key] = dir
    }
    const source = checkPath(
      workspace,
      path.join(workspace, name + '.bbmodel'),
      true,
    )
    fs.writeFileSync(
      source,
      JSON.stringify({
        meta: { format_version: '5.0', model_format: format, box_uv: false },
        name,
        elements: [],
        outliner: [],
        textures: [],
      }),
      { flag: 'wx' },
    )
    return { workspace, path: source, folders }
  } catch (e) {
    // Only remove empty directories created by this request.
    for (const dir of [...Object.values(folders), workspace]) {
      try {
        fs.rmdirSync(dir)
      } catch {}
    }
    throw e
  }
}

function resolveDirectory(allowed) {
  if (allowed?.length !== 1) return null
  try {
    const real = local(fs.realpathSync(local(allowed[0])))
    if (!inside(home, real) && fs.statSync(real).isDirectory()) return real
  } catch {
    // A moved or inaccessible directory grants no access.
  }
  return null
}
export async function fileRequest({ op, args, allowed, protectedPaths }) {
  // Keep the same boundary across both reads of an asynchronous stability check.
  const folder = resolveDirectory(allowed)
  const checked = (p, output) => checkPath(folder, p, output)
  const [p, data, category] = args
  switch (op) {
    case 'references':
      return referenceBoard(checked, p, data, protectedPaths)
    case 'create':
      return createModel(folder, p, data)
    case 'workspaces':
      if (folder) {
        try {
          fs.accessSync(folder, fs.constants.W_OK)
          return { workspace: folder }
        } catch {}
      }
      return { workspace: null }
    case 'checked':
      return checked(p)
    case 'stable':
      return stable(p, checked)
    case 'accept': {
      const c = candidate(p, checked)
      if (c.digest !== data) fail('incomplete_write')
      saveHistory(p, c.data, 'accepted', args[2])
      return true
    }
    case 'history':
      return historyFor(checked(p, true))
    case 'backup':
      saveHistory(checked(p, true), data, category, args[3])
      return true
    case 'recover': {
      if (!/^[a-f0-9]{64}$/.test(data)) fail('invalid_arguments')
      const b = read(
        path.join(cache, hash(keyOf(checked(p, true))), data + '.bbmodel'),
        96 * 1024 * 1024,
      )
      if (hash(b) !== data) fail('recovery_required')
      return b.toString()
    }
    case 'stamp':
      return args
        .map((f) => {
          const st = fs.statSync(checked(f))
          return [st.size, st.mtimeMs, st.ctimeMs]
        })
        .flat()
        .join('/')
    case 'publish':
      return publish(
        checked,
        protectedPaths,
        p,
        Buffer.from(data, 'base64'),
        ...args.slice(2),
      )
    default:
      fail('invalid_operation')
  }
}
