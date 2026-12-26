import fs from 'node:fs'
import path from 'node:path'
import nodeCrypto from 'node:crypto'
import os from 'node:os'
import { applyOperations, serialize } from './edit.js'
import {
  formats,
  elementTypes,
  unsupportedSections,
  maxModelBytes,
  maxTextureBytes,
  maxTextureTotal,
  maxTexturePixels,
} from './limits.js'
const home = path.join(os.homedir(), '.blocksmith')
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
function read(p, max = maxModelBytes) {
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
  if (!w || !h || w * h > maxTexturePixels)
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
// Failures that can clear up once a file finishes being written.
const transient = [
  'ENOENT',
  'EBUSY',
  'invalid_png',
  'invalid_json',
  'incomplete_write',
]
const maxProblems = 50
// Collects independent problems so one read reports them all.
function collector() {
  const problems = []
  let total = 0,
    retry = false
  const add = (code, message) => {
    total++
    if (transient.includes(code)) retry = true
    if (code === 'ENOENT') code = 'missing_dependency'
    if (code === 'EBUSY') code = 'busy'
    if (problems.length < maxProblems) problems.push({ code, message })
  }
  return {
    add,
    attempt(fn) {
      try {
        fn()
      } catch (e) {
        add(e.code || 'invalid_project', e.message)
      }
    },
    finish() {
      if (!total) return
      // A busy file must not make permanent problems look retryable.
      const { code, message } =
        problems.find((p) => p.code !== 'busy') || problems[0]
      const more = total - 1
      throw Object.assign(
        Error(
          more
            ? `${message} (+${more} more problem${more > 1 ? 's' : ''})`
            : message,
        ),
        { code, transient: retry },
        more ? { details: { total, problems } } : {},
      )
    },
  }
}
function clean(model, source, hashes, checked) {
  const { add, attempt, finish } = collector()
  const format = model.meta?.model_format
  if (!formats.includes(format))
    add(
      'unsupported_format',
      `Unsupported meta.model_format ${JSON.stringify(format)}; expected "free" or "bedrock"`,
    )
  if (!Array.isArray(model.elements))
    add('unsupported_format', 'Expected top-level elements array')
  // The remaining checks only apply to a supported project layout.
  finish()
  for (const k of unsupportedSections) {
    if (model[k] && Object.keys(model[k]).length)
      add('unsupported_asset', `Unsupported project section: ${k}`)
  }
  const deps = [source],
    textures = model.textures || []
  let bytes = 0
  for (const t of textures) {
    attempt(() => {
      const texLabel = t.name || t.uuid || 'unnamed'
      if (t.layers?.length)
        add(
          'unsupported_asset',
          `Texture "${texLabel}" uses unsupported layers`,
        )
      const link = t.relative_path || t.path
      let b
      if (link) {
        if (/^[\\/]{2}|^[a-z]+:\/\//i.test(link))
          fail(
            'blocked_path',
            `Texture "${texLabel}" has disallowed path: ${link}`,
          )
        try {
          const p = checked(path.resolve(path.dirname(source), link))
          if (!/\.png$/i.test(p))
            fail(
              'unsupported_asset',
              `Texture "${texLabel}" linked file must be .png: ${link}`,
            )
          b = read(p, maxTextureBytes)
          deps.push(p)
          hashes.set(p, hash(b))
        } catch (e) {
          if (e.code === 'ENOENT')
            fail(
              'ENOENT',
              `Texture "${texLabel}" linked file not found: ${e.path || link}`,
            )
          throw e
        }
      } else {
        if (!/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(t.source))
          fail(
            'missing_dependency',
            `Texture "${texLabel}" requires a valid base64 PNG source or linked path`,
          )
        b = Buffer.from(t.source.split(',')[1], 'base64')
      }
      bytes += b.length
      if (bytes > maxTextureTotal)
        fail('unsupported_asset', 'Texture budget exceeded (48 MiB max)')
      delete t.path
      delete t.relative_path
      t.internal = true
      t.source = png(b, link || texLabel)
    })
    // Stop reading files once the budget is spent.
    if (bytes > maxTextureTotal) break
  }
  for (const a of model.animations || [])
    attempt(() => {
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
    })
  const ids = new Map()
  const labeled = [
    ...model.elements.map((e) => ['element', e]),
    ...(model.groups || []).map((g) => ['group', g]),
    ...textures.map((t) => ['texture', t]),
    ...(model.animations || []).map((a) => ['animation', a]),
  ]
  for (const [kind, e] of labeled)
    attempt(() => {
      const desc = `${kind}${e.name ? ` "${e.name}"` : ''}`
      if (!e.uuid) fail('invalid_project', `Missing uuid on ${desc}`)
      if (ids.has(e.uuid))
        fail(
          'invalid_project',
          `Duplicate uuid "${e.uuid}" on ${desc} (already used by ${ids.get(e.uuid)})`,
        )
      ids.set(e.uuid, desc)
    })
  for (const e of model.elements)
    attempt(() => {
      const kind = e.type || 'cube'
      if (!elementTypes.includes(kind))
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
            add(
              'missing_dependency',
              `Element "${e.name || e.uuid}" (${e.uuid}) face "${face}" texture=${JSON.stringify(f.texture)} (${expected})`,
            )
          }
        }
      }
    })
  finish()
  return deps
}
function modelPath(source, checked) {
  const p = checked(source)
  if (!/\.bbmodel$/i.test(p))
    fail('unsupported_format', `Expected .bbmodel file: ${path.basename(p)}`)
  return p
}
function candidate(source, checked) {
  const p = modelPath(source, checked)
  return inspectModel(p, read(p), checked)
}
function inspectModel(p, raw, checked) {
  const hashes = new Map([[p, hash(raw)]])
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
// Builds the edited file in memory. The same inputs always give the same text,
// so the commit can recompute it instead of trusting a payload.
function planEdit(source, checked, operations, expected) {
  const p = modelPath(source, checked)
  if (fs.existsSync(p + '.blocksmith.json'))
    fail(
      'manifest_present',
      `${path.basename(p)} has a manifest that an edit would invalidate. Write the files and manifest directly, then refresh.`,
    )
  const raw = read(p)
  if (inspectModel(p, raw, checked).digest !== expected)
    fail(
      'file_changed',
      'The file on disk differs from the loaded revision. Refresh before editing.',
    )
  const text = serialize(
    applyOperations(parseJson(raw, p), operations),
    raw.toString('utf8'),
  )
  const next = Buffer.from(text)
  if (next.length > maxModelBytes)
    fail('unsupported_asset', 'Edited model exceeds the file size limit')
  return { ...inspectModel(p, next, checked), base: hash(raw), next }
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
      if (!(e.transient ?? transient.includes(e.code))) throw e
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
// History lives in one directory per source: an index plus content-addressed blobs.
let cache = path.join(home, 'history')
let cacheLimit = 512 * 1024 * 1024
let cacheBytes = null
const retention = { accepted: 20, incoming: 10 }
// Blobs no index references are prepared but uncommitted, or left by a crash.
const orphanAge = 60 * 60 * 1000
export function configureHistory({ root, limit } = {}) {
  if (root) cache = root
  if (limit) cacheLimit = limit
  cacheBytes = null
}
const mib = (n) => (n / 1048576).toFixed(1)
const dirFor = (source) => path.join(cache, hash(keyOf(source)))
const blobFor = (dir, digest) => path.join(dir, digest + '.bbmodel')
const list = (dir) => {
  try {
    return fs.readdirSync(dir)
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}
const sizeOf = (f) => fs.statSync(f, { throwIfNoEntry: false })?.size || 0
function measureCache() {
  let total = 0
  for (const d of list(cache))
    if (fs.statSync(path.join(cache, d)).isDirectory())
      for (const f of list(path.join(cache, d)))
        total += sizeOf(path.join(cache, d, f))
  return (cacheBytes = total)
}
function adjust(n) {
  if (cacheBytes != null) cacheBytes += n
}
function readIndex(dir) {
  const f = path.join(dir, 'index.json')
  if (!fs.existsSync(f)) return []
  try {
    const entries = JSON.parse(fs.readFileSync(f, 'utf8'))
    if (Array.isArray(entries)) return entries
  } catch {}
  fail('recovery_required', 'History index is unreadable: ' + f)
}
function writeIndex(dir, entries) {
  const f = path.join(dir, 'index.json')
  const before = sizeOf(f)
  const b = Buffer.from(JSON.stringify(entries))
  atomic(f, b, true)
  adjust(b.length - before)
}
function removeBlob(dir, digest) {
  const f = blobFor(dir, digest)
  const size = sizeOf(f)
  fs.rmSync(f, { force: true })
  adjust(-size)
}
function evict(book, entry) {
  book.entries.splice(book.entries.indexOf(entry), 1)
  writeIndex(book.dir, book.entries)
  if (!book.entries.some((x) => x.digest === entry.digest))
    removeBlob(book.dir, entry.digest)
}
// Free space by dropping stale orphans, then the oldest automatic entries.
// Manual snapshots, the newest entry and the newest accepted revision of each
// source are always kept.
function makeRoom(needed) {
  if ((cacheBytes ?? measureCache()) + needed <= cacheLimit) return
  // The running total can drift when files are archived outside Blocksmith.
  if (measureCache() + needed <= cacheLimit) return
  const books = []
  for (const d of list(cache)) {
    const dir = path.join(cache, d)
    if (!fs.statSync(dir).isDirectory()) continue
    try {
      books.push({ dir, entries: readIndex(dir) })
    } catch {
      // An unreadable index may still reference its blobs. Leave it alone.
    }
  }
  const now = Date.now()
  for (const { dir, entries } of books) {
    const used = new Set(entries.map((e) => e.digest))
    for (const f of list(dir)) {
      const m = /^([a-f0-9]{64})\.bbmodel$/.exec(f)
      const st = m && !used.has(m[1]) && fs.statSync(path.join(dir, f))
      if (st && now - st.mtimeMs > orphanAge) removeBlob(dir, m[1])
    }
  }
  const candidates = []
  for (const book of books) {
    const keep = new Set([
      book.entries[0],
      book.entries.find((e) => e.category === 'accepted'),
    ])
    for (const e of book.entries)
      if (Object.hasOwn(retention, e.category) && !keep.has(e))
        candidates.push([book, e])
  }
  candidates.sort(([, a], [, b]) => Date.parse(a.time) - Date.parse(b.time))
  for (const [book, e] of candidates) {
    if (cacheBytes + needed <= cacheLimit) return
    evict(book, e)
  }
  if (cacheBytes + needed > cacheLimit)
    fail(
      'cache_full',
      `History cache is full (${mib(cacheBytes)} of ${mib(cacheLimit)} MiB used, ${mib(needed)} MiB needed). Only manual snapshots and the latest revision of each model remain. Archive old model folders from ${cache}.`,
    )
}
function storeBlob(source, data) {
  const dir = dirFor(source)
  fs.mkdirSync(dir, { recursive: true })
  const digest = hash(data),
    blob = blobFor(dir, digest)
  if (!fs.existsSync(blob)) {
    const b = Buffer.from(data)
    makeRoom(b.length)
    atomic(blob, b)
    adjust(b.length)
  } else {
    // Refresh the age so orphan cleanup spares a blob that is being reused.
    const now = new Date()
    fs.utimesSync(blob, now, now)
  }
  if (hash(fs.readFileSync(blob)) !== digest) fail('recovery_required', blob)
  return digest
}
function addEntry(source, digest, category, detail = {}) {
  const dir = dirFor(source),
    blob = blobFor(dir, digest)
  const entries = readIndex(dir)
  if (entries[0]?.digest === digest && entries[0].category === category) return
  const data = fs.readFileSync(blob)
  if (hash(data) !== digest) fail('recovery_required', blob)
  const { client, preview } = detail
  const model = JSON.parse(data)
  entries.unshift({
    digest,
    source,
    category,
    time: new Date().toISOString(),
    counts: {
      elements: model.elements?.length || 0,
      textures: model.textures?.length || 0,
      animations: model.animations?.length || 0,
    },
    client: typeof client === 'string' ? client.slice(0, 160) : undefined,
    preview:
      typeof preview === 'string' &&
      preview.length < 160000 &&
      preview.startsWith('iVBOR')
        ? preview
        : undefined,
  })
  const removed = []
  for (const [kind, max] of Object.entries(retention))
    while (entries.filter((x) => x.category === kind).length > max)
      removed.push(
        ...entries.splice(
          entries.findLastIndex((x) => x.category === kind),
          1,
        ),
      )
  writeIndex(dir, entries)
  for (const e of removed)
    if (!entries.some((x) => x.digest === e.digest)) removeBlob(dir, e.digest)
}
function saveHistory(source, data, category, detail) {
  addEntry(source, storeBlob(source, data), category, detail)
}
function historyFor(source) {
  return readIndex(dirFor(source))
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
    !formats.includes(format)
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
    case 'edit': {
      const { next, ...plan } = planEdit(p, checked, data, category)
      return plan
    }
    case 'commit_edit': {
      const { expected, base, digest } = category
      const plan = planEdit(p, checked, data, expected)
      if (plan.base !== base || plan.digest !== digest)
        fail(
          'file_changed',
          'The project files changed during the edit. Refresh before editing.',
        )
      atomic(plan.source, plan.next, true)
      return true
    }
    case 'prepare': {
      // Store the blob before the editor commits. No index entry exists yet.
      const c = candidate(p, checked)
      if (c.digest !== data) fail('incomplete_write')
      storeBlob(p, c.data)
      return true
    }
    case 'accept': {
      checked(p)
      // Older plugins accept before committing and rely on this re-read.
      if (
        !/^[a-f0-9]{64}$/.test(data) ||
        !fs.existsSync(blobFor(dirFor(p), data))
      ) {
        const c = candidate(p, checked)
        if (c.digest !== data) fail('incomplete_write')
        storeBlob(p, c.data)
      }
      addEntry(p, data, 'accepted', args[2])
      return true
    }
    case 'history':
      return historyFor(checked(p, true))
    case 'backup':
      saveHistory(checked(p, true), data, category, args[3])
      return true
    case 'recover': {
      if (!/^[a-f0-9]{64}$/.test(data)) fail('invalid_arguments')
      const b = read(blobFor(dirFor(checked(p, true)), data), 96 * 1024 * 1024)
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
