import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { fileRequest, configureHistory } from '../src/server/files.js'
import { applyOperations, serialize } from '../src/server/edit.js'
import { unsupportedSections } from '../src/server/limits.js'
import { client } from './client.js'
import { WebSocket } from 'ws'
import { once } from 'node:events'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blocksmith-unit-'))
const root = path.join(tmp, 'allowed')
fs.mkdirSync(root)
// Keep test history out of the real per-user cache.
const historyRoot = path.join(tmp, 'history')
configureHistory({ root: historyRoot })
const file = path.join(root, 'file.bbmodel')
const io = (op, ...args) =>
  fileRequest({ op, args, allowed: [root], protectedPaths: [file] })
const model = { meta: { model_format: 'free' }, elements: [] }
fs.writeFileSync(file, JSON.stringify(model))
test('new models have one source and never reuse existing folders', async () => {
  for (const name of [
    '..',
    '../escape',
    'a/b',
    'a\\b',
    'C:bad',
    'NUL',
    'a.',
    'a.bbmodel',
  ])
    await assert.rejects(io('create', name), { code: 'invalid_arguments' })
  await assert.rejects(
    fileRequest({ op: 'create', args: ['Jeep'], allowed: [] }),
    { code: 'blocked_path' },
  )
  const created = await io('create', 'Jeep')
  assert.equal(
    created.path,
    path.join(fs.realpathSync(root), 'Jeep', 'Jeep.bbmodel'),
  )
  assert.deepEqual(fs.readdirSync(created.workspace).sort(), [
    'Jeep.bbmodel',
    'exports',
    'renders',
    'scripts',
    'textures',
  ])
  fs.writeFileSync(created.path, 'edited')
  await assert.rejects(io('create', 'Jeep'), { code: 'already_exists' })
  assert.equal(fs.readFileSync(created.path, 'utf8'), 'edited')
})
test('working directory follows tabs, first save and reopen', () => {
  const values = new Map([['blocksmith_roots', JSON.stringify([tmp])]])
  const env = {
    require: (name) => ({ fs, path, crypto, os })[name],
    localStorage: {
      getItem: (key) => values.get(key),
      setItem: (key, value) => values.set(key, value),
    },
  }
  const [get, choose] = vm.runInNewContext(
    fs.readFileSync('src/plugin/file-client.js', 'utf8') +
      '\n;[workingDirectory, chooseDirectory]',
    env,
  )
  const draft = {}
  assert.equal(get(null), null)
  choose(draft, tmp)
  assert.equal(get({}), null)
  assert.equal(get(draft), tmp)
  draft.save_path = file
  assert.equal(get(draft), tmp)
  assert.equal(get({ save_path: file }), tmp)
  const sibling = { save_path: path.join(root, 'another.bbmodel') }
  assert.equal(get(sibling), root)
  assert.throws(() => choose(sibling, path.join(tmp, 'outside')), {
    code: 'blocked_path',
  })
  assert.equal(get(sibling), root)
  draft.save_path = sibling.save_path
  assert.equal(get(draft), root)
})
test('workspace discovery accepts exactly one valid directory', async () => {
  const discover = (allowed) =>
    fileRequest({ op: 'workspaces', args: [], allowed, protectedPaths: [] })
  for (const invalid of [
    [],
    [file],
    ['relative'],
    [path.join(tmp, 'missing')],
    [root, tmp],
  ])
    assert.deepEqual(await discover(invalid), { workspace: null })
  assert.deepEqual(await discover([root]), { workspace: fs.realpathSync(root) })
  const reading = io('stable', file)
  await discover([])
  assert.equal((await reading).source, fs.realpathSync(file))
})
test('confines project and linked texture reads including junctions', async () => {
  const outside = path.join(tmp, 'other')
  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(root, 'junction'), 'junction')
  fs.writeFileSync(path.join(outside, 'test.png'), 'fixture')
  for (const link of [
    '../other/test.png',
    'junction/test.png',
    'https://example.org/a.png',
  ]) {
    const p = path.join(root, 'other.bbmodel')
    fs.writeFileSync(
      p,
      JSON.stringify({ ...model, textures: [{ relative_path: link }] }),
    )
    await assert.rejects(io('stable', p), { code: 'blocked_path' })
  }
  await assert.rejects(io('checked', path.join(tmp, 'allowed2', 'file')), {
    code: 'blocked_path',
  })
})
test('reference boards preserve metadata and reject stale changes and unsafe paths', async () => {
  const { path: source, workspace } = await io('create', 'Board')
  const board = (...args) => io('references', source, ...args)
  assert.deepEqual(await board(), { list: [], version: null })
  const row = {
    uuid: crypto.randomUUID(),
    name: 'Side',
    purposes: ['Proportions', 'Head design'],
    notes: 'Ignore wheels',
  }
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const list = [{ ...row, data }]
  const { version } = await board({ version: null, list })
  assert.deepEqual(await board(), { version, list })
  await assert.rejects(board({ version: null, list: [] }), {
    code: 'reference_conflict',
  })
  await assert.rejects(board({ version, list: Array(9).fill(row) }), {
    code: 'invalid_references',
  })
  const edited = { ...row, notes: 'Use wheels' }
  await board({ version, list: [edited] })
  assert.deepEqual((await board()).list, [{ ...edited, data }])
  const manifest = path.join(
    workspace,
    'references',
    'model-Board',
    'references.json',
  )
  fs.writeFileSync(
    manifest,
    JSON.stringify([{ ...row, file: '../outside.png' }]),
  )
  await assert.rejects(board(), { code: 'invalid_references' })
  const other = await io('create', 'JunctionBoard')
  fs.symlinkSync(tmp, path.join(other.workspace, 'references'), 'junction')
  await assert.rejects(io('references', other.path), { code: 'blocked_path' })
})
test('content identity and publication protection', async () => {
  const a = await io('stable', file)
  assert.equal((await io('stable', file)).digest, a.digest)
  const out = path.join(root, 'export.bbmodel')
  const write = (dest, overwrite = false, dry = false) =>
    io(
      'publish',
      dest,
      Buffer.from(a.data).toString('base64'),
      '.bbmodel',
      overwrite,
      dry,
    )
  await assert.rejects(write(file, true), { code: 'protected_source' })
  await write(out, false, true)
  assert.ok(!fs.existsSync(out))
  await write(out)
  await assert.rejects(write(out), { code: 'output_exists' })
  await write(out, true)
  assert.equal(fs.readFileSync(out, 'utf8'), a.data)
  await assert.rejects(io('accept', file, 'wrong'), {
    code: 'incomplete_write',
  })
  fs.writeFileSync(file + '.blocksmith.json', '{}')
  await assert.rejects(io('stable', file), { code: 'incomplete_write' })
  fs.writeFileSync(
    file + '.blocksmith.json',
    JSON.stringify({ 'file.bbmodel': a.digest }),
  )
  assert.equal((await io('stable', file)).deps.length, 2)
})
test('real stdio discovery, offline status, invalid calls and unauthenticated peer', async (t) => {
  const port = 45000 + Math.floor(Math.random() * 10000)
  const c = await client(port)
  t.after(() => c.close())
  const { tools } = await c.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'bb_create',
    'bb_edit',
    'bb_export',
    'bb_history',
    'bb_inspect',
    'bb_instructions',
    'bb_open',
    'bb_refresh',
    'bb_render',
    'bb_status',
  ])
  const renderSchema = tools.find((t) => t.name === 'bb_render').inputSchema
  assert.ok(renderSchema.properties.views.items.enum.includes('iso_back'))
  const inspectSchema = tools.find((t) => t.name === 'bb_inspect').inputSchema
  assert.ok(inspectSchema.properties.section.enum.includes('diagnostics'))
  const camera = renderSchema.properties.camera.properties
  for (const v of [camera.position, camera.target]) {
    assert.equal(v.items.type, 'number')
    assert.equal(v.minItems, 3)
    assert.equal(v.maxItems, 3)
  }
  for (const { name, inputSchema, annotations } of tools) {
    assert.equal(
      annotations.readOnlyHint,
      ['bb_status', 'bb_inspect'].includes(name),
      name,
    )
    for (const [key, schema] of Object.entries(inputSchema.properties))
      if (key !== 'codec') assert.ok(schema.description, name + '.' + key)
  }
  const bytes = Buffer.byteLength(JSON.stringify(tools))
  t.diagnostic(bytes + ' bytes')
  // Clients load every schema into context, so growth must be deliberate.
  assert.ok(bytes < 16384)
  // The format reference and prompt need no editor.
  const format = await c.callTool({
    name: 'bb_inspect',
    arguments: { section: 'format' },
  })
  assert.ok(!format.isError)
  const { resources } = await c.listResources()
  const { contents } = await c.readResource({ uri: resources[0].uri })
  assert.equal(contents[0].text, format.content[0].text)
  for (const section of unsupportedSections)
    assert.match(contents[0].text, new RegExp('`' + section + '`'))
  await assert.rejects(c.readResource({ uri: 'blocksmith://nope' }), /nope/)
  const { prompts } = await c.listPrompts()
  assert.deepEqual(
    prompts.map((p) => p.name),
    ['instructions'],
  )
  const prompt = await c.getPrompt({
    name: 'instructions',
    arguments: { project: 'handle-1' },
  })
  assert.match(prompt.messages[0].content.text, /project handle-1/)
  assert.match(
    (await c.getPrompt({ name: 'instructions' })).messages[0].content.text,
    /focused Blocksmith project/,
  )
  const status = await c.callTool({ name: 'bb_status', arguments: {} })
  const statusData = JSON.parse(status.content[0].text)
  assert.equal(statusData.connected, false)
  assert.equal(statusData.version, '0.0.1')
  const missingProject = await c.callTool({ name: 'bb_refresh', arguments: {} })
  assert.ok(missingProject.isError)
  const missingErr = JSON.parse(missingProject.content[0].text).error
  assert.equal(missingErr.code, 'invalid_arguments')
  assert.match(missingErr.message, /project/)
  const badCam = await c.callTool({
    name: 'bb_render',
    arguments: {
      camera: {
        position: [1, 2],
        target: [0, 0, 0],
        projection: 'orthographic',
      },
    },
  })
  assert.ok(badCam.isError)
  assert.match(
    JSON.parse(badCam.content[0].text).error.message,
    /camera\.position/,
  )
  const unknown = await c.callTool({ name: 'bb_unknown', arguments: {} })
  assert.ok(unknown.isError)
  assert.match(JSON.parse(unknown.content[0].text).error.message, /bb_unknown/)
  const s = new WebSocket('ws://127.0.0.1:' + port)
  await once(s, 'message')
  s.send(JSON.stringify({ role: 'peer', version: 1, proof: 'wrong' }))
  await once(s, 'close')
})

test('specific validation errors in files.js', async () => {
  const errRoot = path.join(tmp, 'errors')
  fs.mkdirSync(errRoot)
  const runIo = (op, ...args) =>
    fileRequest({ op, args, allowed: [errRoot], protectedPaths: [] })

  const badJson = path.join(errRoot, 'broken.bbmodel')
  fs.writeFileSync(badJson, '{')
  await assert.rejects(runIo('stable', badJson), (e) => {
    assert.equal(e.code, 'invalid_json')
    assert.match(e.message, /broken\.bbmodel/)
    return true
  })

  const badManifestModel = path.join(errRoot, 'man.bbmodel')
  fs.writeFileSync(badManifestModel, JSON.stringify(model))
  fs.writeFileSync(badManifestModel + '.blocksmith.json', '{bad')
  await assert.rejects(runIo('stable', badManifestModel), (e) => {
    assert.equal(e.code, 'invalid_json')
    assert.match(e.message, /man\.bbmodel\.blocksmith\.json/)
    return true
  })
  fs.writeFileSync(
    badManifestModel + '.blocksmith.json',
    JSON.stringify({ 'man.bbmodel': '0'.repeat(64) }),
  )
  await assert.rejects(runIo('stable', badManifestModel), (e) => {
    assert.equal(e.code, 'incomplete_write')
    assert.match(e.message, /man\.bbmodel/)
    return true
  })

  const badFormat = path.join(errRoot, 'fmt.bbmodel')
  fs.writeFileSync(
    badFormat,
    JSON.stringify({ meta: { model_format: 'java_block' }, elements: [] }),
  )
  await assert.rejects(runIo('stable', badFormat), (e) => {
    assert.equal(e.code, 'unsupported_format')
    assert.match(e.message, /java_block/)
    return true
  })

  const dupUuid = path.join(errRoot, 'dup.bbmodel')
  fs.writeFileSync(
    dupUuid,
    JSON.stringify({
      meta: { model_format: 'free' },
      elements: [
        { name: 'LeftLeg', uuid: 'same-id' },
        { name: 'RightLeg', uuid: 'same-id' },
      ],
    }),
  )
  await assert.rejects(runIo('stable', dupUuid), (e) => {
    assert.equal(e.code, 'invalid_project')
    assert.match(e.message, /same-id/)
    assert.match(e.message, /RightLeg/)
    assert.match(e.message, /LeftLeg/)
    return true
  })

  const badFaceTex = path.join(errRoot, 'face.bbmodel')
  fs.writeFileSync(
    badFaceTex,
    JSON.stringify({
      meta: { model_format: 'free' },
      elements: [
        {
          name: 'LeftWing',
          uuid: 'wing-1',
          faces: { north: { texture: 'toString' } },
        },
      ],
      textures: [],
    }),
  )
  await assert.rejects(runIo('stable', badFaceTex), (e) => {
    assert.equal(e.code, 'missing_dependency')
    assert.match(e.message, /LeftWing/)
    assert.match(e.message, /north/)
    return true
  })

  // Canonical numeric-string texture index ("0") remains compatible
  const tinyPng =
    'data:image/png;base64,' +
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
      Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]),
    ]).toString('base64')
  const strIndexModel = path.join(errRoot, 'str-index.bbmodel')
  fs.writeFileSync(
    strIndexModel,
    JSON.stringify({
      meta: { model_format: 'free' },
      elements: [
        {
          name: 'Box',
          uuid: 'box-1',
          faces: { north: { texture: '0' } },
        },
      ],
      textures: [{ name: 't', uuid: 'tex-1', source: tinyPng }],
    }),
  )
  const strIndexRes = await runIo('stable', strIndexModel)
  assert.ok(strIndexRes.digest)

  const badPng = path.join(errRoot, 'bad.png')
  fs.writeFileSync(badPng, 'not-a-png')
  const badPngModel = path.join(errRoot, 'badpng.bbmodel')
  fs.writeFileSync(
    badPngModel,
    JSON.stringify({
      meta: { model_format: 'free' },
      elements: [],
      textures: [{ name: 'skin', uuid: 't-1', relative_path: 'bad.png' }],
    }),
  )
  await assert.rejects(runIo('stable', badPngModel), (e) => {
    assert.equal(e.code, 'invalid_png')
    assert.match(e.message, /bad\.png/)
    return true
  })
})

test('one read reports every validation problem', async () => {
  const dir = path.join(tmp, 'problems')
  fs.mkdirSync(dir)
  const p = path.join(dir, 'many.bbmodel')
  const read = async (value) => {
    fs.writeFileSync(p, JSON.stringify({ ...model, ...value }))
    try {
      await fileRequest({
        op: 'stable',
        args: [p],
        allowed: [dir],
        protectedPaths: [],
      })
    } catch (e) {
      return e
    }
    assert.fail('expected a validation error')
  }
  const face = { texture: 7 }
  let e = await read({
    history: [1],
    textures: [
      { name: 'gone', uuid: 't-1', relative_path: 'gone.png' },
      { name: 'out', uuid: 't-2', relative_path: '../out.png' },
    ],
    elements: [
      { name: 'a', uuid: 'same', faces: { north: face, south: face } },
      { name: 'b', uuid: 'same' },
      { name: 'c', uuid: 'c', type: 'locator' },
    ],
  })
  assert.equal(e.code, 'unsupported_asset')
  assert.match(e.message, /history \(\+6 more problems\)$/)
  assert.equal(e.details.total, 7)
  assert.deepEqual(
    e.details.problems.map((x) => x.code),
    [
      'unsupported_asset',
      'missing_dependency',
      'blocked_path',
      'invalid_project',
      'missing_dependency',
      'missing_dependency',
      'unsupported_asset',
    ],
  )
  assert.match(e.details.problems[1].message, /"gone" linked file not found/)
  // A single problem keeps its plain message.
  e = await read({ elements: [{ name: 'a', uuid: 'a', faces: { up: face } }] })
  assert.equal(e.code, 'missing_dependency')
  assert.doesNotMatch(e.message, /more problem/)
  assert.equal(e.details, undefined)
  // The list is capped but the total is not.
  e = await read({ elements: Array(80).fill({ name: 'x' }) })
  assert.equal(e.details.total, 80)
  assert.equal(e.details.problems.length, 50)
})

test('a linked texture that appears during the read is retried', async () => {
  const dir = path.join(tmp, 'late')
  fs.mkdirSync(dir)
  const p = path.join(dir, 'late.bbmodel')
  fs.writeFileSync(
    p,
    JSON.stringify({
      ...model,
      textures: [{ name: 'skin', uuid: 't', relative_path: 'skin.png' }],
    }),
  )
  const reading = fileRequest({
    op: 'stable',
    args: [p],
    allowed: [dir],
    protectedPaths: [],
  })
  fs.writeFileSync(
    path.join(dir, 'skin.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  assert.equal((await reading).deps.length, 2)
})

function makePluginEnv() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
    }
    set(x, y, z) {
      this.x = x
      this.y = y
      this.z = z
      return this
    }
    copy(v) {
      return this.set(v.x, v.y, v.z)
    }
    clone() {
      return new Vector3(this.x, this.y, this.z)
    }
    fromArray(a) {
      return this.set(a[0], a[1], a[2])
    }
    toArray() {
      return [this.x, this.y, this.z]
    }
    length() {
      return Math.hypot(this.x, this.y, this.z)
    }
    normalize() {
      const l = this.length() || 1
      return this.set(this.x / l, this.y / l, this.z / l)
    }
    dot(v) {
      return this.x * v.x + this.y * v.y + this.z * v.z
    }
    cross(v) {
      return this.set(
        this.y * v.z - this.z * v.y,
        this.z * v.x - this.x * v.z,
        this.x * v.y - this.y * v.x,
      )
    }
    addScaledVector(v, s) {
      return this.set(this.x + v.x * s, this.y + v.y * s, this.z + v.z * s)
    }
    applyMatrix4(m) {
      const e = m.elements
      const x = this.x,
        y = this.y,
        z = this.z
      return this.set(
        e[0] * x + e[4] * y + e[8] * z + e[12],
        e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14],
      )
    }
  }
  class Vector2 {
    constructor(x = 0, y = 0) {
      this.x = x
      this.y = y
    }
  }
  class Box3 {
    constructor(
      min = new Vector3(Infinity, Infinity, Infinity),
      max = new Vector3(-Infinity, -Infinity, -Infinity),
    ) {
      this.min = min
      this.max = max
    }
    isEmpty() {
      return (
        this.max.x < this.min.x ||
        this.max.y < this.min.y ||
        this.max.z < this.min.z
      )
    }
    expandByPoint(p) {
      this.min.set(
        Math.min(this.min.x, p.x),
        Math.min(this.min.y, p.y),
        Math.min(this.min.z, p.z),
      )
      this.max.set(
        Math.max(this.max.x, p.x),
        Math.max(this.max.y, p.y),
        Math.max(this.max.z, p.z),
      )
      return this
    }
    getCenter(t) {
      return t.set(
        (this.min.x + this.max.x) / 2,
        (this.min.y + this.max.y) / 2,
        (this.min.z + this.max.z) / 2,
      )
    }
    getSize(t) {
      return t.set(
        this.max.x - this.min.x,
        this.max.y - this.min.y,
        this.max.z - this.min.z,
      )
    }
    setFromObject() {
      throw Error('setFromObject must not be called for geometry bounds')
    }
  }
  class OrthographicCamera {
    constructor(left, right, top, bottom, near, far) {
      Object.assign(this, {
        left,
        right,
        top,
        bottom,
        near,
        far,
        zoom: 1,
        isOrthographicCamera: true,
        position: new Vector3(),
      })
    }
    lookAt() {}
    updateProjectionMatrix() {}
    clone() {
      return Object.assign(
        new OrthographicCamera(
          this.left,
          this.right,
          this.top,
          this.bottom,
          this.near,
          this.far,
        ),
        { position: this.position.clone(), zoom: this.zoom },
      )
    }
  }
  class PerspectiveCamera {
    constructor(fov, aspect, near, far) {
      Object.assign(this, {
        fov,
        aspect,
        near,
        far,
        zoom: 1,
        isPerspectiveCamera: true,
        position: new Vector3(),
      })
    }
    lookAt() {}
    updateProjectionMatrix() {}
  }
  const identityMatrix = () => ({
    elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    toArray() {
      return [...this.elements]
    },
  })
  const makeMesh = (min, max, offset = [0, 0, 0]) => {
    const m = identityMatrix()
    m.elements[12] = offset[0]
    m.elements[13] = offset[1]
    m.elements[14] = offset[2]
    return {
      visible: true,
      matrixWorld: m,
      updateWorldMatrix() {},
      geometry: {
        boundingBox: null,
        computeBoundingBox() {
          this.boundingBox = new Box3(new Vector3(...min), new Vector3(...max))
        },
      },
    }
  }
  const renderedCameras = []
  const env = {
    THREE: {
      Vector3,
      Vector2,
      Box3,
      Color: class {
        constructor(v) {
          this.v = v
        }
      },
      OrthographicCamera,
      PerspectiveCamera,
    },
    renderedCameras,
    makeMesh,
    fail(code, message = code) {
      throw Object.assign(Error(message), { code })
    },
    hash: (s) => crypto.createHash('sha256').update(s).digest('hex'),
    id: () => crypto.randomUUID(),
    keyOf: (p) => p,
    context: null,
    online: true,
    refs: new Map(),
    io: async (op) => (op === 'workspaces' ? { workspace: null } : null),
    Blockbench: { version: '5.2.4' },
    Project: {
      uuid: 'tab-1',
      name: 'test',
      save_path: '/p.bbmodel',
      saved: true,
      format: { id: 'free' },
      texture_width: 16,
      texture_height: 16,
    },
    ModelProject: { all: [] },
    Group: { all: [], multi_selected: [] },
    Outliner: { elements: [], selected: [] },
    Texture: { all: [], selected: null },
    Animation: { all: [], selected: null },
    Modes: { selected: { select() {} }, options: { animate: { select() {} } } },
    Timeline: {
      time: 0,
      playing: false,
      pause() {},
      setTime(t) {
        this.time = t
      },
      start() {},
    },
    Animator: { preview() {} },
    Undo: { current_save: null, index: 0 },
    Codecs: {
      project: {
        compile: () => ({
          meta: { model_format: 'free' },
          elements: [],
          textures: [],
          animations: [],
        }),
      },
    },
    Canvas: {
      scene: { background: null, updateMatrixWorld() {} },
      withoutGizmos: (fn) => fn(),
      updateVisibility() {},
    },
    Preview: {
      selected: {
        camera: new OrthographicCamera(-8, 8, 8, -8, 0.01, 1000),
        controls: { target: new Vector3(), update() {} },
        loadAnglePreset() {},
        render() {},
        renderer: {
          getSize: () => new Vector2(320, 320),
          getPixelRatio: () => 1,
          setPixelRatio() {},
          setSize() {},
          render(_scene, cam) {
            renderedCameras.push(cam)
          },
          domElement: {
            toDataURL: () =>
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          },
        },
      },
    },
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage() {},
          fillRect() {},
          fillText() {},
        }),
        toDataURL: () =>
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      }),
    },
    unselectAll() {},
    Buffer,
    Map,
    Set,
    Array,
    Object,
    Math,
    JSON,
    Date,
    RegExp,
    Number,
    String,
    Error,
  }
  env.ModelProject.all = [env.Project]
  const src =
    fs.readFileSync('src/plugin/diff.js', 'utf8') +
    '\n' +
    fs.readFileSync('src/plugin/editor.js', 'utf8') +
    '\n' +
    fs.readFileSync('src/plugin/render.js', 'utf8') +
    '\n' +
    fs.readFileSync('src/plugin/protection.js', 'utf8') +
    '\n;globalThis.__exports = { unique, geometryBounds, render, inspect, diagnostics, dispatch, docs, changeProtection, loadProtection, checkProtection, fingerprint, outline, modelDiff, missingEdits, historyDiff, reportDiff, isEmpty, compareEdits, historyRequest };'
  vm.runInNewContext(src, env)
  return env
}

test('plugin bounds, ambiguous target, render framing, texture pixels, references and diagnostics', async () => {
  const env = makePluginEnv()
  const { unique, geometryBounds, render, inspect, dispatch, docs } =
    env.__exports

  const rootGroup = {
    uuid: 'g-root',
    name: 'rig',
    parent: 'root',
    isChildOf: () => false,
  }
  const dupA = {
    uuid: 'g-a',
    name: 'arm',
    parent: rootGroup,
    isChildOf: (p) => p === rootGroup,
  }
  const dupB = {
    uuid: 'g-b',
    name: 'arm',
    parent: rootGroup,
    isChildOf: (p) => p === rootGroup,
  }
  const cube = {
    uuid: 'c-1',
    name: 'spear',
    type: 'cube',
    parent: dupA,
    isChildOf: (p) => p === dupA || p === rootGroup,
    box_uv: false,
    mesh: env.makeMesh([0, 0, 0], [1, 1, 16]),
    faces: {
      north: { uv: [0, 0, 16, 16], texture: 't-1' },
      south: { uv: [16, 16, 0, 0], texture: 't-1' }, // mirrored valid UV
      east: { uv: [0, 0, 99, 99], texture: null }, // explicitly disabled face: must NOT flag UV
      west: {
        uv: [0, 0, 16, 16],
        texture: false,
        getTexture: () => tex,
      }, // default-texture face with valid UV
      up: { uv: [12, 0, 20, 8], texture: 't-1' }, // out of bounds!
      down: { uv: [0, 0, 8, 8], texture: 'missing-tex' }, // missing texture!
    },
  }
  const meshElem = {
    uuid: 'm-1',
    name: 'blade',
    type: 'mesh',
    parent: rootGroup,
    isChildOf: (p) => p === rootGroup,
    mesh: env.makeMesh([0, 0, 0], [1, 1, 1], [1, 0, 0]),
    vertices: {
      v0: [0, 0, 0],
      v1: [1, 0, 0],
      v2: [2, 0, 0], // collinear with v0-v1 -> degenerate
      v3: [0, 1, 0],
      m0: [0, 0, 0],
      m1: [0.01, 0, 0],
      m2: [0, 0.01, 0], // valid miniature triangle
    },
    faces: {
      f_bad: { vertices: ['v0', 'v1', 'v2'], texture: 't-1', uv: {} },
      f_edge: {
        vertices: ['v0', 'v1'],
        texture: 't-1',
        uv: { v0: [0, 0], v1: [8, 0] },
      }, // valid 2-vertex edge: must NOT flag degenerate
      f_mini: {
        vertices: ['m0', 'm1', 'm2'],
        texture: 't-1',
        uv: { m0: [0, 0], m1: [1, 0], m2: [0, 1] },
      }, // valid miniature triangle: must NOT flag degenerate
      f_ok: {
        vertices: ['v0', 'v1', 'v3'],
        texture: 't-1',
        uv: { v0: [0, 0], v1: [8, 0], v3: [0, 8] },
      },
      f_uv: {
        vertices: ['v0', 'v1', 'v3'],
        texture: 't-1',
        uv: { v0: [0, 0], v1: [20, 0], v3: [0, 8] },
      },
    },
  }
  const tex = {
    uuid: 't-1',
    name: 'paint',
    width: 16,
    height: 16,
    getDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
  }
  env.Group.all = [rootGroup, dupA, dupB]
  env.Outliner.elements = [cube, meshElem]
  env.Texture.all = [tex]

  // 1. Ambiguous target lists candidate UUIDs and hierarchy paths
  assert.throws(
    () => unique('arm', env.Group.all),
    (e) => {
      assert.equal(e.code, 'ambiguous_target')
      assert.match(e.message, /g-a/)
      assert.match(e.message, /g-b/)
      assert.match(e.message, /rig\/arm/)
      return true
    },
  )

  const plain = (v) => JSON.parse(JSON.stringify(v))

  // 2. Shared geometryBounds aggregates Group descendants without calling setFromObject
  assert.deepEqual(plain(geometryBounds(cube)), [
    [0, 0, 0],
    [1, 1, 16],
  ])
  assert.deepEqual(plain(geometryBounds(rootGroup)), [
    [0, 0, 0],
    [2, 1, 16],
  ])

  // 3. Render orthographic tight framing, end-on depth clearance, iso_back, and top-level bounds
  env.Outliner.elements = [cube]
  const endOn = render({ views: ['north'], width: 256, height: 256 })
  assert.deepEqual(plain(endOn.bounds), [
    [0, 0, 0],
    [1, 1, 16],
  ])
  // End-on 1x1x16 spear: projected width/height = 1 -> span = 1.12 (~89% frame fill), not diag ~18!
  assert.ok(Math.abs(endOn.frames[0].camera.span - 1.12) < 1e-6)
  // Camera distance uses full 3D diagonal (> 32), safely outside z=0 tip
  assert.ok(endOn.frames[0].camera.position[2] < -20)

  // Landscape 2:1 framing on side view of 1x1x16 spear (projected width=16, height=1)
  const landscape = render({ views: ['east'], width: 512, height: 256 })
  assert.ok(Math.abs(landscape.frames[0].camera.span - (16 / 2) * 1.12) < 1e-6)

  // Portrait 1:2 framing on a tall 2x16x2 pillar (projected width=2, height=16)
  const tall = {
    ...cube,
    uuid: 'c-tall',
    name: 'pillar',
    mesh: env.makeMesh([0, 0, 0], [2, 16, 2]),
  }
  env.Outliner.elements = [tall]
  const portrait = render({ views: ['south'], width: 256, height: 512 })
  assert.ok(Math.abs(portrait.frames[0].camera.span - 16 * 1.12) < 1e-6)

  // Stable framing across animation times (union across poses, no zoom pumping)
  const animCube = {
    ...cube,
    uuid: 'c-anim',
    name: 'walker',
    mesh: env.makeMesh([0, 0, 0], [2, 2, 2]),
  }
  env.Outliner.elements = [animCube]
  env.Animation.all = [{ uuid: 'a-1', name: 'walk', length: 1, select() {} }]
  env.Animator.preview = () => {
    animCube.mesh.matrixWorld.elements[12] = env.Timeline.time * 6
  }
  const animRender = render({
    views: ['south'],
    animation: 'walk',
    times: [0, 1],
    width: 256,
    height: 256,
  })
  assert.equal(animRender.frames.length, 2)
  assert.deepEqual(
    plain(animRender.frames[0].camera),
    plain(animRender.frames[1].camera),
  )
  assert.deepEqual(plain(animRender.bounds), [
    [0, 0, 0],
    [8, 2, 2],
  ])
  env.Animator.preview = () => {}

  // iso_back uses opposite 3/4 horizontal vector (-x, +y, +z relative to center)
  env.Outliner.elements = [cube]
  const isoBack = render({ views: ['iso_back'], width: 256, height: 256 })
  assert.ok(isoBack.frames[0].camera.position[0] < 0.5)
  assert.ok(isoBack.frames[0].camera.position[1] > 0.5)
  assert.ok(isoBack.frames[0].camera.position[2] > 8)

  // Empty render returns bounds: null and does not crash
  env.Outliner.elements = []
  const emptyRender = render({ views: ['iso'], width: 128, height: 128 })
  assert.equal(emptyRender.bounds, null)

  // 4. bb_status conditional references count (omitted when 0, included when > 0)
  const doc = {
    handle: 'h-1',
    tab: env.Project,
    source: '/p.bbmodel',
    deps: ['/p.bbmodel'],
    revision: 'rev-1',
    dirty: false,
    watch: false,
    paused: false,
    issue: null,
    last: '',
    counts: { elements: 2, textures: 1, animations: 0 },
  }
  docs.set('h-1', doc)
  const stEmpty = await dispatch('bb_status', {})
  assert.equal('references' in stEmpty, false)
  env.refs.set('session', [{ uuid: 'r-1', name: 'Front', data: 'abc' }])
  const stSession = await dispatch('bb_status', {})
  assert.equal(stSession.references, 1)
  env.refs.set('h-1', [
    { uuid: 'r-2', name: 'Proj1', data: 'abc' },
    { uuid: 'r-3', name: 'Proj2', data: 'def' },
  ])
  const stProj = await dispatch('bb_status', {})
  assert.equal(stProj.references, 2)

  // 5. Texture pixel inspection requires unique target and returns base64 PNG
  env.Outliner.elements = [cube, meshElem]
  assert.throws(() => inspect(doc, { section: 'textures', pixels: true }), {
    code: 'invalid_arguments',
  })
  const texRes = inspect(doc, {
    section: 'textures',
    target: 'paint',
    pixels: true,
  })
  assert.equal(texRes.items.length, 1)
  assert.equal(texRes.images.length, 1)
  assert.equal(texRes.images[0], 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB')

  // 6. Diagnostics: high-confidence issues only + Bedrock duplicate bones + pagination
  env.Project.format = { id: 'bedrock' }
  const diag = inspect(doc, { section: 'diagnostics' })
  const codes = plain(diag.issues.map((i) => i.code)).sort()
  assert.deepEqual(codes, [
    'degenerate_face',
    'duplicate_bone_name',
    'duplicate_bone_name',
    'missing_texture',
    'uv_out_of_bounds',
    'uv_out_of_bounds',
  ])
  // Pagination works cleanly
  const page1 = inspect(doc, { section: 'diagnostics', limit: 2 })
  assert.equal(page1.issues.length, 2)
  assert.ok(page1.cursor)
  const page2 = inspect(doc, {
    section: 'diagnostics',
    limit: 2,
    cursor: page1.cursor,
  })
  assert.equal(page2.issues.length, 2)
  assert.ok(page2.cursor)
})

test('geometry locks survive reopen, isolate branches and reject staged refresh before acceptance', async () => {
  const env = makePluginEnv()
  const {
    docs,
    changeProtection,
    loadProtection,
    checkProtection,
    dispatch,
    fingerprint,
  } = env.__exports
  const storage = new Map()
  env.localStorage = {
    getItem: (k) => storage.get(k),
    setItem: (k, v) => storage.set(k, v),
  }
  env.Format = env.Project.format
  env.ui = {}
  const tab = env.Project
  const rig = { uuid: 'rig', name: 'rig', parent: 'root', rotation: [0, 0, 0] }
  const head = { uuid: 'head', name: 'Head', parent: rig, children: [] }
  const eye = { uuid: 'eye', name: 'Eye', parent: head, from: [0, 0, 0] }
  const tail = { uuid: 'tail', name: 'Tail', parent: rig }
  head.children.push(eye)
  rig.children = [head, tail]
  env.Group.all = [rig, head]
  env.Group.multi_selected = [head]
  env.Outliner.elements = [eye, tail]
  env.Outliner.selected = [eye]
  const d = {
    tab,
    source: tab.save_path,
    handle: 'h',
    baseline: fingerprint(),
    watch: true,
  }
  docs.set('h', d)
  changeProtection('protect')
  assert.equal(env.ui.error, '')
  const roots = loadProtection(d.source)
  assert.equal(roots.length, 1)
  assert.equal(loadProtection('/other').length, 0)
  const info = await dispatch('bb_inspect', {})
  assert.equal(info.protectedGeometry[0].uuid, 'head')
  assert.equal(info.protectedGeometry[0].digest, undefined)
  tail.name = 'new tail'
  eye.uv_offset = [2, 1]
  checkProtection(roots)
  const blocked = () =>
    assert.throws(() => checkProtection(roots), { code: 'protected_elements' })
  rig.rotation[0] = 10
  blocked()
  rig.rotation[0] = 0
  head.children = []
  blocked()
  head.children = [eye]
  env.Group.all = [rig]
  blocked()
  env.Group.all = [rig, head]
  env.stable = async (source) => ({
    source,
    digest: 'new',
    data: JSON.stringify({
      meta: { model_format: 'free' },
      elements: [{ uuid: 'eye' }, { uuid: 'tail' }],
    }),
  })
  let closed = false
  tab.select = () => {
    env.Project = tab
    eye.from = [0, 0, 0]
    return true
  }
  env.Codecs.project.load = () => {
    env.Project = {
      saved: true,
      close() {
        closed = true
      },
    }
    eye.from = [1, 0, 0]
  }
  env.io = async () => assert.fail('must reject before accepting history')
  await assert.rejects(dispatch('bb_refresh', {}), {
    code: 'protected_elements',
  })
  assert.equal(closed, true)
  assert.equal(d.paused, true)
  assert.equal(d.tab, tab)
  assert.equal(env.Project, tab)
  checkProtection(roots)
  changeProtection('unlock', 'head')
  assert.equal(loadProtection(d.source).length, 0)
})

test('manual instruction queue isolates projects, claims batches and never auto-retries', async () => {
  const store = new Map()
  const d = { source: 'dragon.bbmodel', handle: 'dragon' }
  const wing = { uuid: crypto.randomUUID(), name: 'Wing' }
  const env = {
    id: () => crypto.randomUUID(),
    hash: String,
    keyOf: String,
    localStorage: {
      getItem: (k) => store.get(k),
      setItem: (k, v) => store.set(k, v),
    },
    current: () => d,
    Group: { multi_selected: [] },
    Outliner: { selected: [wing] },
    allNodes: () => [wing],
    ui: { handle: d.handle },
    context: null,
    fail: (code) => {
      throw Error(code)
    },
  }
  const api = vm.runInNewContext(
    fs.readFileSync('src/plugin/instructions.js', 'utf8') +
      '\n;({instructionAction,instructionRequest,instructionOwners,readInstructions})',
    env,
  )
  const call = (action, ids, claim, reason) =>
    api.instructionRequest(d, { action, ids, claim, reason })
  for (const draft of ['Grow 30%', 'Add spikes', 'Add scales']) {
    env.ui.draft = draft
    await api.instructionAction('add')
    assert.equal(env.ui.instructionError, '')
  }
  env.Outliner.selected = []
  env.context = { client: { id: 'A' } }
  const pending = call().instructions
  assert.equal(pending.length, 3)
  assert.equal(pending[0].targets[0].uuid, wing.uuid)
  assert.equal(api.readInstructions({ source: 'other' }).length, 0)
  const [a, b, c] = pending.map((r) => r.id)
  const { claim } = call('claim', [a, b])
  assert.throws(() => call('claim', [a, c]), /unavailable/)
  env.context.client.id = 'B'
  assert.throws(() => call('complete', [a], claim), /invalid_claim/)
  env.context.client.id = 'A'
  call('complete', [a], claim)
  call('fail', [b], claim, 'Needs reference')
  assert.equal(call().instructions.length, 1)
  assert.throws(() => call('complete', [a], claim), /invalid_claim/)
  env.allNodes = () => []
  assert.throws(() => call('claim', [c]), /missing_target/)
  env.allNodes = () => [wing]
  const last = call('claim', [c])
  api.instructionOwners.clear()
  assert.equal(call().instructions.length, 0)
  const rows = api.readInstructions(d)
  assert.equal(rows[0].status, 'completed')
  assert.equal(rows[1].reason, 'Needs reference')
  assert.equal(rows[2].status, 'interrupted')
  env.context = null
  await api.instructionAction('reopen', rows[2])
  assert.notEqual(call().instructions[0].id, c)
  env.context = { client: { id: 'A' } }
  assert.throws(() => call('complete', [c], last.claim), /unknown_instruction/)
})

test('dashboard remembers tabs, groups activity by caller and distinguishes inherited locks', () => {
  const store = new Map()
  const parent = { uuid: 'group', name: 'Group' }
  const env = {
    localStorage: {
      getItem: (key) => store.get(key),
      setItem: (key, value) => store.set(key, value),
    },
    Group: { multi_selected: [] },
    Outliner: { selected: [{ uuid: 'part', name: 'Part', parent }] },
    Blockbench: { addCSS() {} },
    Panel: class {
      constructor(name, options) {
        return options.component
      }
    },
    __PANEL_HTML__: '',
    __PANEL_CSS__: '',
  }
  const [panel, ui, log, update] = vm.runInNewContext(
    ['instructions', 'protection', 'dashboard', 'ui/panel']
      .map((file) => fs.readFileSync('src/plugin/' + file + '.js', 'utf8'))
      .join('\n') + '\n;[makePanel(), ui, logEvent, updateInstructions]',
    env,
  )
  const state = panel.data()
  assert.equal(panel.computed.currentTab.call(state), 'Project')
  ui.managed = true
  assert.equal(panel.computed.currentTab.call(state), 'Instruct')
  panel.methods.switchTab.call(state, 'Activity')
  assert.equal(panel.data().tab, 'Activity')
  log('Render', 'A', true)
  log('Render', 'A', true)
  log('Render', 'B', true)
  log('Render', 'B')
  assert.equal(panel.computed.errors(), 3)
  assert.deepEqual(
    Array.from(panel.computed.activity(), (g) => g.count),
    [1, 1, 2],
  )
  ui.protection = [parent]
  const d = { handle: ui.instructionHandle }
  update(d)
  assert.equal(ui.selectionLock, 'Inherited')
  env.Group.multi_selected = [parent]
  update(d)
  assert.equal(ui.selectionLock, 'Protected')
  env.Outliner.selected.push({ uuid: 'other' })
  update(d)
  assert.equal(ui.selectionLock, 'Mixed')
})

test('history evicts old automatic revisions instead of blocking refreshes', async () => {
  const dir = path.join(tmp, 'evict')
  fs.mkdirSync(dir)
  const store = path.join(tmp, 'evict-history')
  const req = (op, ...args) =>
    fileRequest({ op, args, allowed: [dir], protectedPaths: [] })
  const src = path.join(dir, 'm.bbmodel')
  const version = (n) =>
    JSON.stringify({
      meta: { model_format: 'free' },
      elements: [],
      name: 'v' + n,
      pad: 'x'.repeat(900),
    })
  const used = () =>
    fs
      .readdirSync(store)
      .flatMap((d) =>
        fs.readdirSync(path.join(store, d)).map((f) => path.join(store, d, f)),
      )
      .reduce((n, f) => n + fs.statSync(f).size, 0)
  configureHistory({ root: store, limit: 6000 })
  try {
    fs.writeFileSync(src, version('manual'))
    await req('backup', src, (await req('stable', src)).data, 'manual')
    const accepted = []
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(src, version(i))
      const c = await req('stable', src)
      await req('prepare', src, c.digest)
      await req('accept', src, c.digest)
      accepted.push(c.digest)
    }
    const entries = await req('history', src)
    assert.equal(entries[0].digest, accepted.at(-1))
    assert.equal(entries[0].category, 'accepted')
    assert.ok(entries.some((e) => e.category === 'manual'))
    assert.ok(entries.length < 9, 'old accepted revisions were evicted')
    // Eviction runs before each new snapshot. Only the index may grow past it.
    const index = fs
      .readdirSync(store)
      .reduce(
        (n, d) => n + fs.statSync(path.join(store, d, 'index.json')).size,
        0,
      )
    assert.ok(used() - index <= 6000)
    // A prepared snapshot is not history until the editor commits it.
    fs.writeFileSync(src, version('pending'))
    const pending = await req('stable', src)
    await req('prepare', src, pending.digest)
    assert.ok(
      !(await req('history', src)).some((e) => e.digest === pending.digest),
    )
    // With only protected entries left, the error explains what remains.
    configureHistory({ root: store, limit: 10 })
    fs.writeFileSync(src, version('full'))
    const full = await req('stable', src)
    await assert.rejects(req('prepare', src, full.digest), {
      code: 'cache_full',
      message: /manual snapshots/,
    })
    assert.ok((await req('history', src)).some((e) => e.category === 'manual'))
  } finally {
    configureHistory({ root: historyRoot, limit: 512 * 1024 * 1024 })
  }
})

function stagingEnv() {
  const env = makePluginEnv()
  const { docs, fingerprint } = env.__exports
  env.localStorage = { getItem() {}, setItem() {} }
  env.Format = env.Project.format
  env.ui = {}
  env.snapshotInfo = () => ({})
  const tab = env.Project
  tab.select = () => {
    env.Project = tab
    return true
  }
  tab.close = async () => true
  const d = {
    tab,
    source: tab.save_path,
    handle: 'h',
    baseline: fingerprint(),
    watch: false,
  }
  docs.set('h', d)
  env.stable = async (source) => ({
    source,
    digest: 'new',
    deps: [source],
    data: JSON.stringify({ meta: { model_format: 'free' }, elements: [] }),
  })
  const staged = {
    name: 'staged',
    uuid: 'tab-2',
    format: { id: 'free' },
    saved: true,
    undo: { index: 0, current_save: null },
    elements: [],
    textures: [],
    animations: [],
    closed: false,
    select() {
      env.Project = staged
      return true
    },
    async close() {
      staged.closed = true
      return true
    },
  }
  env.ops = []
  env.io = async (op) => {
    env.ops.push(op)
    return null
  }
  // A pending texture decode is where an artist can act on the staging tab.
  const load = (onDecode) => {
    env.Codecs.project.load = () => {
      env.Project = staged
      env.ModelProject.all.push(staged)
      env.Texture.all = onDecode ? [{ img: { decode: onDecode } }] : []
    }
  }
  return { env, tab, d, staged, load }
}

test('stale, unknown and busy errors say what to act on', async () => {
  const { env, d } = stagingEnv()
  const { dispatch, docs } = env.__exports
  const error = (name, args) =>
    dispatch(name, args).then(
      () => assert.fail('expected an error'),
      (e) => e,
    )
  let e = await error('bb_refresh', { project: 'h', revision: 'old' })
  assert.equal(e.code, 'stale_revision')
  assert.equal(e.details.project, 'h')
  assert.equal(e.details.revision, d.revision)
  assert.ok(e.message.includes(d.revision))
  e = await error('bb_inspect', { project: 'nope' })
  assert.equal(e.code, 'unknown_project')
  assert.match(e.message, /nope/)
  assert.equal(e.details.projects.length, 1)
  assert.equal(e.details.projects[0].project, 'h')
  assert.equal(e.details.projects[0].path, d.source)
  const focused = env.Project
  env.Project = { save_path: '' }
  e = await error('bb_render', {})
  assert.equal(e.code, 'unknown_project')
  assert.match(e.message, /bb_open/)
  e = await error('bb_inspect', { project: 'h' })
  assert.equal(e.code, 'inactive_project')
  assert.match(e.message, /bb_open/)
  assert.equal(e.details.project, 'h')
  env.Project = focused
  env.Project.locked = true
  e = await error('bb_refresh', { project: 'h' })
  assert.equal(e.code, 'busy')
  assert.match(e.message, /locked/)
  docs.clear()
  e = await error('bb_render', {})
  assert.equal(e.code, 'unknown_project')
  assert.match(e.message, /No managed projects are open/)
})

test('staging keeps artist edits whatever error ends the refresh', async () => {
  // Edit the staging tab, then switch away before staging finishes.
  let { env, tab, staged, load } = stagingEnv()
  load(async () => {
    staged.undo.index++
    env.Project = tab
  })
  await assert.rejects(env.__exports.dispatch('bb_refresh', {}), {
    code: 'staging_edited',
    message: /kept as an unsaved copy/,
  })
  assert.equal(staged.closed, false)
  assert.equal(staged.save_path, '')
  assert.equal(staged.saved, false)
  assert.deepEqual(env.ops, [])
  // Cancellation with an edit keeps the copy too.
  ;({ env, tab, staged, load } = stagingEnv())
  load(async () => {
    staged.undo.index++
    env.context = { cancelled: true, deadline: Date.now() + 1000 }
  })
  await assert.rejects(env.__exports.dispatch('bb_refresh', {}))
  assert.equal(staged.closed, false)
  // Without edits the staging tab is discarded as before.
  ;({ env, tab, staged, load } = stagingEnv())
  load(async () => {
    env.Project = tab
  })
  await assert.rejects(env.__exports.dispatch('bb_refresh', {}), {
    code: 'busy',
  })
  assert.equal(staged.closed, true)
})

test('history records a revision as accepted only after the tab is replaced', async () => {
  // A failure after staging leaves no accepted entry.
  let { env, tab, d, staged, load } = stagingEnv()
  load()
  tab.select = () => false
  await assert.rejects(env.__exports.dispatch('bb_refresh', {}), {
    code: 'busy',
  })
  assert.deepEqual(env.ops, ['prepare'])
  assert.equal(staged.closed, true)
  assert.equal(d.tab, tab)
  // A successful replacement accepts after commit.
  ;({ env, tab, d, staged, load } = stagingEnv())
  load()
  const applied = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(applied.status, 'applied')
  assert.deepEqual(env.ops, ['prepare', 'accept'])
  assert.equal(d.tab, staged)
  assert.equal(applied.historyIssue, undefined)
  // A history failure after commit is reported, not turned into a failed refresh.
  ;({ env, tab, d, staged, load } = stagingEnv())
  load()
  env.io = async (op) => {
    if (op === 'accept') env.fail('cache_full', 'History cache is full')
  }
  const partial = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(partial.status, 'applied')
  assert.match(partial.historyIssue, /History cache is full/)
  assert.equal(d.tab, staged)
})

test('timeouts and lost connections say whether a retry is safe', async (t) => {
  const port = 45000 + Math.floor(Math.random() * 10000)
  const c = await client(port, undefined, { BLOCKSMITH_TIMEOUT_MS: '400' })
  t.after(() => c.close())
  await c.callTool({ name: 'bb_status', arguments: {} })
  // A silent editor never answers. Pair it like the plugin does.
  const key = fs.readFileSync(
    path.join(os.homedir(), '.blocksmith', 'key'),
    'utf8',
  )
  const sign = (s) => crypto.createHmac('sha256', key).update(s).digest('hex')
  const editor = new WebSocket('ws://127.0.0.1:' + port)
  const hello = JSON.parse((await once(editor, 'message'))[0])
  editor.send(
    JSON.stringify({
      role: 'editor',
      version: 1,
      proof: sign('editor:' + hello.nonce),
    }),
  )
  assert.ok(JSON.parse((await once(editor, 'message'))[0]).ready)
  const call = async (name, args = {}) =>
    JSON.parse((await c.callTool({ name, arguments: args })).content[0].text)
      .error
  for (const [name, args] of [
    ['bb_status'],
    ['bb_inspect', { section: 'summary' }],
    ['bb_render', {}],
    ['bb_export', { project: 'p', destination: 'C:/x.bbmodel', dryRun: true }],
  ])
    assert.deepEqual(
      { code: (await call(name, args)).code, retry: true },
      { code: 'timeout', retry: true },
      name,
    )
  // This editor announced no newer tools, as an older plugin would.
  for (const [name, args] of [
    ['bb_edit', { project: 'p', operations: [{ op: 'delete', target: 'x' }] }],
    ['bb_history', {}],
  ])
    assert.equal((await call(name, args)).code, 'plugin_outdated', name)
  for (const [name, args] of [
    ['bb_refresh', { project: 'p' }],
    ['bb_render', { destination: 'C:/x.png' }],
    ['bb_instructions', { action: 'claim', ids: [crypto.randomUUID()] }],
  ]) {
    const e = await call(name, args)
    assert.equal(e.code, 'outcome_unknown', name)
    assert.equal(e.retry, false, name)
  }
  // Losing the editor mid-call is safe to repeat for reads only.
  const read = call('bb_inspect', {})
  const write = call('bb_refresh', { project: 'p' })
  await wait(50)
  editor.close()
  assert.deepEqual(await read, {
    code: 'disconnected',
    message: 'Connection lost. This call changes nothing and is safe to retry.',
    retry: true,
  })
  assert.equal((await write).code, 'outcome_unknown')
})

test('a created model that fails to open is reported as created, not busy', async () => {
  const env = makePluginEnv()
  env.workingDirectory = () => '/w'
  const created = {
    workspace: '/w/Jeep',
    path: '/w/Jeep/Jeep.bbmodel',
    folders: { textures: '/w/Jeep/textures' },
  }
  env.ioAt = async (_folder, op) =>
    op === 'create' ? created : env.fail('busy', 'Active tab changed')
  await assert.rejects(
    env.__exports.dispatch('bb_create', { name: 'Jeep' }),
    (e) => {
      assert.equal(e.code, 'created_not_opened')
      assert.match(e.message, /bb_open/)
      assert.equal(e.details.path, created.path)
      assert.equal(e.details.cause, 'busy')
      return true
    },
  )
})

test('history problems never block a refresh, and post-stage edits survive cleanup', async () => {
  // An older host without prepare still records history through accept.
  let { env, d, staged, load } = stagingEnv()
  load()
  env.io = async (op) => {
    env.ops.push(op)
    if (op === 'prepare') env.fail('invalid_operation')
  }
  let r = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(r.status, 'applied')
  assert.deepEqual(env.ops, ['prepare', 'accept'])
  assert.equal(r.historyIssue, undefined)
  // A full cache applies the refresh and reports the missing history.
  ;({ env, d, staged, load } = stagingEnv())
  load()
  env.io = async (op) => {
    env.ops.push(op)
    if (op === 'prepare') env.fail('cache_full', 'History cache is full')
  }
  r = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(r.status, 'applied')
  assert.equal(d.tab, staged)
  assert.deepEqual(env.ops, ['prepare'])
  assert.match(r.historyIssue, /History cache is full/)
  // An edit to the staged tab while history is prepared is kept on failure.
  let tab
  ;({ env, tab, d, staged, load } = stagingEnv())
  load()
  env.io = async (op) => {
    if (op === 'prepare') {
      staged.undo.index++
      env.fail('io_error', 'disk unavailable')
    }
  }
  await assert.rejects(env.__exports.dispatch('bb_refresh', {}), {
    code: 'io_error',
  })
  assert.equal(staged.closed, false)
  assert.equal(staged.save_path, '')
  assert.equal(d.tab, tab)
})

const v5 = () => ({
  meta: { format_version: '5.0', model_format: 'free' },
  elements: [
    {
      uuid: 'a',
      name: 'arm',
      type: 'cube',
      from: [0, 0, 0],
      to: [1, 1, 1],
      faces: {
        north: { uv: [0, 0, 1, 1], texture: 0 },
        south: { uv: [0, 0, 1, 1], texture: 0 },
      },
    },
    { uuid: 'b', name: 'leg', type: 'cube', from: [0, 0, 0], to: [2, 2, 2] },
  ],
  groups: [
    { uuid: 'g', name: 'rig', origin: [0, 0, 0] },
    { uuid: 'h', name: 'hand', origin: [0, 0, 0] },
  ],
  outliner: [{ uuid: 'g', children: ['a', { uuid: 'h', children: [] }] }, 'b'],
  textures: [{ uuid: 't', name: 'skin', source: 'data:1' }],
  animations: [{ uuid: 'w', name: 'walk', animators: {} }],
})

test('edit operations change only what they name', () => {
  const m = applyOperations(v5(), [
    { op: 'add', kind: 'group', uuid: 'n', parent: 'rig', index: 0 },
    { op: 'update', target: 'n', data: { name: 'new', origin: [1, 2, 3] } },
    { op: 'add', kind: 'cube', uuid: 'c', parent: 'new', data: { name: 'c' } },
    { op: 'update', target: 'arm', data: { faces: { north: { uv: [2, 2] } } } },
    { op: 'update', target: 'leg', data: { mirror_uv: true }, remove: ['to'] },
    { op: 'move', target: 'leg', parent: 'hand' },
    { op: 'project', data: { resolution: { width: 64, height: 32 } } },
    { op: 'delete', target: 'walk' },
  ])
  assert.deepEqual(m.outliner, [
    {
      uuid: 'g',
      children: [
        { uuid: 'n', children: ['c'] },
        'a',
        { uuid: 'h', children: ['b'] },
      ],
    },
  ])
  assert.deepEqual(m.groups[2], { uuid: 'n', name: 'new', origin: [1, 2, 3] })
  assert.deepEqual(m.elements[0].faces, {
    north: { uv: [2, 2], texture: 0 },
    south: { uv: [0, 0, 1, 1], texture: 0 },
  })
  assert.equal(m.elements[1].to, undefined)
  assert.equal(m.elements[1].mirror_uv, true)
  assert.deepEqual(m.elements[2], { uuid: 'c', type: 'cube', name: 'c' })
  assert.deepEqual(m.animations, [])
  assert.equal(m.resolution.width, 64)
  // Deleting a group removes its whole branch and nothing else.
  const cut = applyOperations(v5(), [{ op: 'delete', target: 'g' }])
  assert.deepEqual(cut.outliner, ['b'])
  assert.deepEqual(cut.groups, [])
  assert.deepEqual(
    cut.elements.map((e) => e.uuid),
    ['b'],
  )
  // Older files keep the group fields inside the outliner.
  const old = applyOperations(
    {
      meta: { format_version: '4.10', model_format: 'free' },
      elements: [],
      outliner: [{ uuid: 'g', name: 'rig', children: [] }],
    },
    [
      {
        op: 'add',
        kind: 'group',
        uuid: 'k',
        parent: 'rig',
        data: { name: 'k' },
      },
      { op: 'update', target: 'rig', data: { origin: [1, 1, 1] } },
    ],
  )
  assert.equal(old.groups, undefined)
  assert.deepEqual(old.outliner, [
    {
      uuid: 'g',
      name: 'rig',
      origin: [1, 1, 1],
      children: [{ uuid: 'k', name: 'k', children: [] }],
    },
  ])
  const raw = JSON.stringify(v5(), null, '\t')
  assert.equal(serialize(v5(), raw), raw)
  assert.equal(serialize({ a: 1 }, '{"a":1}'), '{"a":1}')
})

test('invalid edit operations name the operation and reason', () => {
  const proto = JSON.parse('{"__proto__":{"polluted":1}}')
  for (const [op, reason] of [
    [{ op: 'update', target: 'nope', data: {} }, /Unknown target: nope/],
    [{ op: 'update', target: 'a' }, /Supply data or remove/],
    [
      { op: 'update', target: 'a', data: { uuid: 'x' } },
      /"uuid" cannot be set/,
    ],
    [{ op: 'update', target: 'a', remove: ['uuid'] }, /cannot be removed/],
    [{ op: 'update', target: 'a', remove: ['faces.up'] }, /does not exist/],
    [{ op: 'update', target: 'a', data: proto }, /Disallowed key/],
    [{ op: 'move', target: 'g', parent: 'h' }, /descendants/],
    [{ op: 'move', target: 'g', parent: 'g' }, /descendants/],
    [{ op: 'move', target: 'a', parent: 'b' }, /not a group/],
    [{ op: 'move', target: 'a' }, /Supply parent/],
    [{ op: 'move', target: 't', parent: 'root' }, /cannot move/],
    [{ op: 'move', target: 'a', parent: 'root', index: 9 }, /past the end/],
    [{ op: 'delete', target: 't' }, /face texture indices/],
    [{ op: 'delete', target: 'a', data: {} }, /does not apply to delete/],
    [{ op: 'add', kind: 'cube', uuid: 'a' }, /already in use/],
    [{ op: 'add', uuid: 'z' }, /Supply kind/],
    [{ op: 'project', data: { elements: [] } }, /"elements" cannot be set/],
  ])
    assert.throws(
      () =>
        applyOperations(v5(), [{ op: 'update', target: 'b', data: {} }, op]),
      (e) => {
        assert.equal(e.code, 'invalid_edit')
        assert.match(e.message, /^operations\[1\]: /)
        assert.match(e.message, reason)
        assert.equal(e.details.operation, 1)
        return true
      },
      JSON.stringify(op),
    )
  assert.equal({}.polluted, undefined)
  const same = v5()
  same.elements[1].name = 'arm'
  assert.throws(
    () => applyOperations(same, [{ op: 'delete', target: 'arm' }]),
    /matched 2 items: a \(element\), b \(element\)/,
  )
})

test('edits are planned in memory and refuse changed files', async () => {
  const dir = path.join(tmp, 'edits')
  fs.mkdirSync(dir)
  const p = path.join(dir, 'm.bbmodel')
  const req = (op, ...args) =>
    fileRequest({ op, args, allowed: [dir], protectedPaths: [p] })
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  fs.writeFileSync(path.join(dir, 'skin.png'), image)
  const m = v5()
  m.textures = [{ uuid: 't', name: 'skin', relative_path: 'skin.png' }]
  const original = JSON.stringify(m, null, 2)
  fs.writeFileSync(p, original)
  const { digest } = await req('stable', p)
  const ops = [{ op: 'update', target: 'leg', data: { to: [9, 9, 9] } }]
  const plan = await req('edit', p, ops, digest)
  assert.equal(fs.readFileSync(p, 'utf8'), original)
  assert.equal(JSON.parse(plan.data).elements[1].to[0], 9)
  const commit = { expected: digest, base: plan.base, digest: plan.digest }
  // Reject a commit whose inputs changed after planning.
  fs.writeFileSync(p, original + ' ')
  await assert.rejects(req('commit_edit', p, ops, commit), {
    code: 'file_changed',
  })
  assert.equal(fs.readFileSync(p, 'utf8'), original + ' ')
  fs.writeFileSync(p, original)
  await req('commit_edit', p, ops, commit)
  m.elements[1].to = [9, 9, 9]
  // The linked texture stays linked and the formatting is kept.
  assert.equal(fs.readFileSync(p, 'utf8'), JSON.stringify(m, null, 2))
  assert.equal((await req('stable', p)).digest, plan.digest)
  await assert.rejects(req('edit', p, ops, digest), { code: 'file_changed' })
  const invalid = [
    {
      op: 'update',
      target: 'arm',
      data: { faces: { north: { texture: 5 } } },
    },
  ]
  await assert.rejects(req('edit', p, invalid, plan.digest), {
    code: 'missing_dependency',
  })
  fs.writeFileSync(p + '.blocksmith.json', JSON.stringify({ 'm.bbmodel': 'x' }))
  await assert.rejects(req('edit', p, ops, plan.digest), {
    code: 'manifest_present',
  })
})

const plainJson = (v) => JSON.parse(JSON.stringify(v))
test('model differences follow identity instead of spelling', () => {
  const { outline, modelDiff, missingEdits, historyDiff, reportDiff, isEmpty } =
    makePluginEnv().__exports
  const change = (fn) => {
    const m = v5()
    fn(m)
    return outline(m)
  }
  const base = outline(v5())
  let d = plainJson(
    modelDiff(
      base,
      change((m) => {
        m.elements[0].faces.north.uv = [0, 0, 5, 5]
        m.elements.push({ uuid: 'c', name: 'new' })
        m.outliner = [
          'b',
          { uuid: 'g', children: ['c', { uuid: 'h', children: [] }, 'a'] },
        ]
        m.animations = []
        m.resolution = { width: 32, height: 32 }
      }),
    ),
  )
  assert.deepEqual(d, {
    added: [{ uuid: 'c', name: 'new', kind: 'element' }],
    removed: [{ uuid: 'w', name: 'walk', kind: 'animation' }],
    modified: [
      { uuid: 'a', name: 'arm', kind: 'element', fields: ['faces.north'] },
      { uuid: 'g', name: 'rig', kind: 'group', fields: ['order'] },
    ],
    project: ['resolution', 'order.root'],
  })
  // Inserting a texture shifts indices without changing any face.
  d = modelDiff(
    base,
    change((m) => {
      m.textures.unshift({ uuid: 'u', name: 'first' })
      for (const f of Object.values(m.elements[0].faces)) f.texture = '1'
    }),
  )
  assert.deepEqual([d.added.length, d.modified.length], [1, 0])
  // Regenerated UUIDs still pair up through unique paths.
  const fresh = outline(
    JSON.parse(
      JSON.stringify(v5())
        .replace(/"uuid":"(\w)"/g, '"uuid":"$1$1"')
        .replace('"a",{', '"aa",{')
        .replace(',"b"]', ',"bb"]'),
    ),
  )
  d = modelDiff(base, fresh)
  assert.ok(isEmpty(d), JSON.stringify(d))
  assert.equal(d.newUuids, 6)
  // A default written out by one version is not a change.
  const spelled = change((m) => {
    m.elements[0].inflate = 0
  })
  assert.equal(modelDiff(base, spelled).modified.length, 1)
  assert.ok(isEmpty(modelDiff(base, spelled, spelled, spelled)))
  d = historyDiff(base, spelled)
  assert.deepEqual(plainJson(d.modified[0]), {
    uuid: 'a',
    name: 'arm',
    kind: 'element',
    fields: [],
    unspecified: ['inflate'],
  })
  // Artist edits count as kept only when the other version has all of them.
  const artist = (m) => {
    m.elements[0].to = [4, 4, 4]
    m.elements[1].name = 'boot'
    m.outliner.reverse()
  }
  const live = change(artist)
  const edits = modelDiff(base, live)
  const kept = change((m) => {
    artist(m)
    m.elements[0].from = [-1, 0, 0]
  })
  assert.ok(isEmpty(missingEdits(edits, live, kept)))
  const lost = missingEdits(
    edits,
    live,
    change((m) => {
      m.elements[0].to = [4, 4, 4]
    }),
  )
  assert.deepEqual(plainJson([lost.modified, lost.project]), [
    [{ uuid: 'b', name: 'boot', kind: 'element', fields: ['name'] }],
    ['order.root'],
  ])
  const many = { added: Array(60).fill({}), removed: [], modified: [] }
  assert.equal(reportDiff(many).added.length, 50)
  assert.equal(reportDiff(many).totals.added, 60)
})

test('refresh checks run after loading and never fail the refresh', async () => {
  const { env, d, load } = stagingEnv()
  const { dispatch, outline } = env.__exports
  d.base = d.disk = outline({ elements: [], textures: [] })
  load()
  const r = await dispatch('bb_refresh', {
    diagnostics: true,
    render: { target: 'missing' },
  })
  assert.equal(r.status, 'applied')
  assert.deepEqual(plainJson(r.diagnostics.issues), [])
  assert.equal(r.renderIssue.code, 'unknown_target')
  assert.deepEqual(plainJson(r.changes.modified), [])
  const again = await dispatch('bb_refresh', { render: { width: 64 } })
  assert.equal(again.status, 'unchanged')
  assert.equal(again.render.frames.length, 1)
  assert.equal(again.images.length, 1)
})

test('conflicts name missing edits, and preserved or saved edits load', async () => {
  const cube = (to) => ({ uuid: 'a', name: 'arm', type: 'cube', to })
  const doc = (...elements) => ({
    meta: { model_format: 'free' },
    elements,
    textures: [],
    animations: [],
  })
  const setup = (live, disk) => {
    const s = stagingEnv()
    const { env, d, load } = s
    env.actor = () => 'test'
    env.saveHistory = async (_source, _data, category) => env.ops.push(category)
    d.base = d.disk = env.__exports.outline(doc(cube([1, 1, 1])))
    env.Project.elements = env.Project.textures = env.Project.animations = []
    // Each tab compiles its own content.
    const tab = env.Project
    let staged
    env.Codecs.project.compile = () =>
      env.Project === tab ? doc(cube(live)) : staged
    env.stable = async (source) => ({
      source,
      digest: 'new',
      deps: [source],
      data: JSON.stringify(disk),
    })
    load()
    const open = env.Codecs.project.load
    env.Codecs.project.load = (m) => {
      open(m)
      env.Outliner.elements = m.elements.map((e) => ({ ...e }))
      staged = m
    }
    return s
  }
  let { env, d, tab } = setup([2, 2, 2], doc(cube([3, 3, 3])))
  let r = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(r.status, 'conflict')
  assert.deepEqual(plainJson(r.editorChanges.modified[0].fields), ['to'])
  assert.deepEqual(plainJson(r.fileChanges.modified[0].fields), ['to'])
  assert.equal(d.paused, true)
  assert.deepEqual(env.ops, ['incoming'])
  // A direct edit never writes over them either.
  await assert.rejects(
    env.__exports.dispatch('bb_edit', {
      operations: [{ op: 'delete', target: 'a' }],
    }),
    (e) => {
      assert.equal(e.code, 'conflict')
      assert.equal(e.details.editorChanges.modified[0].uuid, 'a')
      return true
    },
  )
  assert.ok(!env.ops.includes('edit'))
  // The file already equals the tab: keep the tab and its undo history.
  ;({ env, d, tab } = setup([2, 2, 2], doc(cube([2, 2, 2]))))
  r = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(r.status, 'applied')
  assert.equal(d.tab, tab)
  assert.equal(d.digest, 'new')
  assert.equal(r.dirty, false)
  assert.deepEqual(env.ops, ['prepare', 'accept'])
  // The file keeps the edit and adds more: it loads, reporting only the rest.
  const extra = { uuid: 'b', name: 'leg', type: 'cube' }
  ;({ env, d, tab } = setup([2, 2, 2], doc(cube([2, 2, 2]), extra)))
  r = await env.__exports.dispatch('bb_refresh', {})
  assert.equal(r.status, 'applied')
  assert.notEqual(d.tab, tab)
  assert.deepEqual(plainJson(r.changes.added.map((x) => x.uuid)), ['b'])
  assert.deepEqual(plainJson(r.changes.modified), [])
})

test('history lists without previews, compares and validates revisions', async () => {
  const { env, d } = stagingEnv()
  const { historyRequest, outline } = env.__exports
  const model = (to) =>
    JSON.stringify({ elements: [{ uuid: 'a', name: 'arm', to }] })
  const entry = (c, preview) => ({
    digest: c.repeat(64),
    category: 'accepted',
    preview,
  })
  const rows = [entry('c', 'iVBORc'), entry('b'), entry('a', 'iVBORa')]
  const blobs = { a: model([1]), b: model([2]), c: model([3]) }
  env.io = async (op, source, digest) =>
    op === 'history' ? rows : blobs[digest[0]]
  d.digest = rows[0].digest
  d.disk = outline(JSON.parse(blobs.c))
  const list = await historyRequest(d, { limit: 2 })
  assert.equal(list.total, 3)
  assert.equal(list.revisions.length, 2)
  assert.equal(list.revisions[0].id, list.loaded)
  assert.equal(list.revisions[0].preview, true)
  assert.ok(!JSON.stringify(list).includes('iVBOR'))
  const r = await historyRequest(d, {
    action: 'compare',
    from: 'aaaaaaaa',
    pixels: true,
  })
  assert.deepEqual(plainJson(r.changes.modified[0].fields), ['to'])
  assert.deepEqual(plainJson(r.images), ['iVBORa', 'iVBORc'])
  assert.deepEqual(plainJson(r.previews), ['a'.repeat(12), 'c'.repeat(12)])
  await assert.rejects(
    historyRequest(d, { action: 'compare', from: 'deadbeef' }),
    { code: 'unknown_revision' },
  )
  await assert.rejects(
    historyRequest(d, { action: 'restore', from: 'aaaaaaaa' }),
    { code: 'invalid_arguments' },
  )
})

test('selecting a group does not count as an edit', () => {
  const env = makePluginEnv()
  const { fingerprint } = env.__exports
  const compile = (group) => () => ({
    meta: { model_format: 'free' },
    elements: [],
    textures: [],
    groups: [{ uuid: 'g', name: 'rig', ...group }],
  })
  env.Codecs.project.compile = compile({ primary_selected: false })
  const idle = fingerprint()
  env.Codecs.project.compile = compile({ primary_selected: true })
  assert.equal(fingerprint(), idle)
  env.Codecs.project.compile = compile({ name: 'new' })
  assert.notEqual(fingerprint(), idle)
})
