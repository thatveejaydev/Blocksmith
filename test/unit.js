import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileRequest } from '../files.js'
import { client } from './client.js'
import { WebSocket } from 'ws'
import { once } from 'node:events'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-unit-'))
const root = path.join(tmp, 'allowed')
fs.mkdirSync(root)
const file = path.join(root, 'file.bbmodel')
const io = (op, ...args) =>
  fileRequest({ op, args, allowed: [root], protectedPaths: [file] })
const model = { meta: { model_format: 'free' }, elements: [] }
fs.writeFileSync(file, JSON.stringify(model))
test('workspace discovery uses only valid grants and skips missing paths', async () => {
  const discover = (allowed) =>
    fileRequest({ op: 'workspaces', args: [], allowed, protectedPaths: [] })
  const empty = { workspace: null, allowedFolders: [] }
  assert.deepEqual(await discover([]), empty)
  const missing = path.join(tmp, 'missing')
  assert.deepEqual(await discover([missing, file, 'relative']), empty)
  const second = path.join(tmp, 'another folder')
  fs.mkdirSync(second)
  const canonical = fs.realpathSync(root)
  assert.deepEqual(await discover([missing, root, root, second]), {
    workspace: canonical,
    allowedFolders: [canonical, fs.realpathSync(second)],
  })
  assert.equal(
    await fileRequest({
      op: 'checked',
      args: [file],
      allowed: [missing, root],
      protectedPaths: [],
    }),
    fs.realpathSync(file),
  )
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
  fs.writeFileSync(file + '.lite.json', '{}')
  await assert.rejects(io('stable', file), { code: 'incomplete_write' })
  fs.writeFileSync(
    file + '.lite.json',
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
    'bb_export',
    'bb_inspect',
    'bb_open',
    'bb_refresh',
    'bb_render',
    'bb_status',
  ])
  const camera = tools.find((t) => t.name === 'bb_render').inputSchema
    .properties.camera.properties
  for (const v of [camera.position, camera.target]) {
    assert.equal(v.items.type, 'number')
    assert.equal(v.minItems, 3)
    assert.equal(v.maxItems, 3)
  }
  const bytes = Buffer.byteLength(JSON.stringify(tools))
  t.diagnostic(bytes + ' bytes')
  assert.ok(bytes < 12288)
  const status = await c.callTool({ name: 'bb_status', arguments: {} })
  assert.equal(JSON.parse(status.content[0].text).connected, false)
  for (const name of ['bb_refresh', 'bb_unknown'])
    assert.ok((await c.callTool({ name, arguments: {} })).isError)
  const s = new WebSocket('ws://127.0.0.1:' + port)
  await once(s, 'message')
  s.send(JSON.stringify({ role: 'peer', version: 1, proof: 'wrong' }))
  await once(s, 'close')
})
