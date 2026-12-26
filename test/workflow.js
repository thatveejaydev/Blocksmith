// Desktop checks for direct edits, conflicts, open tabs and history.
import { launch, root, wait } from './harness.js'
import { client } from './client.js'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const run = await launch()
const port = 40000 + Math.floor(Math.random() * 5000)
const c = await client(port)
async function call(name, args = {}, error) {
  const out = await c.callTool({ name: 'bb_' + name, arguments: args })
  const data = JSON.parse(out.content[0].text)
  if (error)
    assert.equal(data.error?.code, error, JSON.stringify(data).slice(0, 2000))
  else if (out.isError) throw Error(JSON.stringify(data))
  return { ...data, images: out.content.slice(1) }
}
await run(`(async()=>{
 localStorage.setItem('blocksmith_port','${port}')
 await new Plugin().loadFromFile({path:${JSON.stringify(path.resolve('dist/blocksmith.js'))}},false)
})()`)
for (let i = 0; i < 40; i++) {
  if ((await call('status')).connected) break
  await wait(250)
}
const panel = 'Interface.Panels.blocksmith.inside_vue'
await run(
  `(async()=>{const old=Blockbench.pickDirectory;try{Blockbench.pickDirectory=()=>${JSON.stringify(root)};await ${panel}.action('folder')}finally{Blockbench.pickDirectory=old}})()`,
)
const png = (color) =>
  run(
    `(()=>{const c=document.createElement('canvas');c.width=c.height=16;const x=c.getContext('2d');x.fillStyle='${color}';x.fillRect(0,0,16,16);return c.toDataURL().split(',')[1]})()`,
  )
const width = (image) => Buffer.from(image.data, 'base64').readUInt32BE(16)
const bot = await call('create', { name: 'Bot' })
const { project, path: file, folders } = bot
const disk = () => fs.readFileSync(file, 'utf8')
fs.writeFileSync(
  path.join(folders.textures, 'skin.png'),
  Buffer.from(await png('red'), 'base64'),
)
await run(
  `${panel}.attach({target:{files:[new File([Uint8Array.from(atob('${await png('blue')}'),c=>c.charCodeAt(0))],'Front.png',{type:'image/png'})]}})`,
)

const face = { uv: [0, 0, 16, 16], texture: 0 }
const sides = ['north', 'south', 'east', 'west', 'up', 'down']
const faces = Object.fromEntries(sides.map((s) => [s, face]))
const built = await call('edit', {
  project,
  operations: [
    { op: 'project', data: { resolution: { width: 16, height: 16 } } },
    {
      op: 'add',
      kind: 'texture',
      data: { name: 'skin', relative_path: 'textures/skin.png' },
    },
    { op: 'add', kind: 'group', data: { name: 'body', origin: [0, 4, 0] } },
    { op: 'add', kind: 'group', parent: 'body', data: { name: 'head' } },
    {
      op: 'add',
      kind: 'cube',
      parent: 'body',
      data: { name: 'torso', from: [-4, 0, -2], to: [4, 8, 2], faces },
    },
    {
      op: 'add',
      kind: 'cube',
      parent: 'head',
      data: { name: 'skull', from: [-2, 8, -2], to: [2, 12, 2], faces },
    },
    {
      op: 'add',
      kind: 'mesh',
      data: {
        name: 'fin',
        origin: [0, 0, 6],
        vertices: { a: [0, 0, 0], b: [4, 0, 0], c: [0, 4, 0] },
        faces: {
          f: {
            vertices: ['a', 'b', 'c'],
            uv: { a: [0, 0], b: [8, 0], c: [0, 8] },
            texture: 0,
          },
        },
      },
    },
  ],
  diagnostics: true,
  render: { views: ['iso', 'north'], width: 256 },
})
assert.equal(built.status, 'applied', JSON.stringify(built))
assert.equal(built.added.length, 6)
assert.equal(built.changes.added.length, 6)
assert.deepEqual(built.changes.modified, [])
assert.deepEqual(built.diagnostics.issues, [])
assert.equal(built.renderIssue, undefined)
assert.equal(built.render.frames.length, 2)
// The new reference preview comes first and the render sheet follows it.
assert.equal(built.referenceBoard.previewIds.length, 1)
assert.deepEqual(built.images.map(width), [16, 512])
assert.equal(
  JSON.parse(disk()).textures[0].relative_path,
  'textures/skin.png',
  'linked textures stay linked',
)
const [, body, head, torso, skull] = built.added.map((a) => a.uuid)
await call('edit', {
  project,
  operations: [
    {
      op: 'add',
      kind: 'animation',
      data: {
        name: 'nod',
        length: 1,
        loop: 'once',
        animators: {
          [head]: {
            name: 'head',
            type: 'bone',
            keyframes: [
              {
                channel: 'rotation',
                time: 0.5,
                interpolation: 'linear',
                data_points: [{ x: 20, y: 0, z: 0 }],
              },
            ],
          },
        },
      },
    },
  ],
})
const small = await call('edit', {
  project,
  operations: [{ op: 'update', target: 'torso', data: { to: [4, 9, 2] } }],
})
assert.deepEqual(small.changes, {
  added: [],
  removed: [],
  modified: [{ uuid: torso, name: 'torso', kind: 'element', fields: ['to'] }],
  project: [],
})
assert.equal(small.images.length, 0)
const checked = await call('refresh', {
  project,
  diagnostics: true,
  render: { width: 128, animation: 'nod', times: [0, 0.5] },
})
assert.equal(checked.status, 'unchanged')
assert.deepEqual(checked.images.map(width), [256])
assert.equal((await call('status')).tabs[0].dirty, false)
console.log('direct edits and combined checks passed')

// Rejected edits leave the file untouched.
let bytes = disk()
await run(
  `Group.all.find(g=>g.name==='head').select();${panel}.changeProtection('protect');true`,
)
// Selecting a group must not look like an unsaved edit.
assert.equal((await call('status')).tabs[0].dirty, false)
await call(
  'edit',
  {
    project,
    operations: [{ op: 'update', target: 'skull', data: { to: [3, 12, 2] } }],
  },
  'protected_elements',
)
await call(
  'edit',
  {
    project,
    operations: [
      { op: 'update', target: 'torso', data: { name: 'x' } },
      { op: 'delete', target: 'missing' },
    ],
  },
  'invalid_edit',
)
assert.equal(disk(), bytes)
const untouched = (await call('status')).tabs[0]
assert.deepEqual([untouched.issue, untouched.paused], [null, false])
const editTorso = (x) =>
  run(
    `(()=>{const e=Outliner.elements.find(e=>e.name==='torso');Undo.initEdit({elements:[e]});e.to[0]=${x};Canvas.updateView({elements:[e],element_aspects:{geometry:true,transform:true}});Undo.finishEdit('Resize');return [Project.saved,Undo.index]})()`,
  )
assert.deepEqual(await editTorso(6), [false, 1])
const refused = await call(
  'edit',
  {
    project,
    operations: [{ op: 'update', target: 'fin', data: { name: 'tail' } }],
  },
  'conflict',
)
assert.deepEqual(refused.error.details.editorChanges.modified, [
  { uuid: torso, name: 'torso', kind: 'element', fields: ['to'] },
])
assert.equal(disk(), bytes)
console.log('rejected edits left the file unchanged')

// A conflict names both sides. Merging the artist's edit resolves it.
const m = JSON.parse(disk())
const fin = m.elements.find((e) => e.name === 'fin')
fin.origin = [0, 0, 8]
fs.writeFileSync(file, JSON.stringify(m))
const conflict = await call('refresh', { project, render: {} })
assert.equal(conflict.status, 'conflict')
assert.equal(conflict.render, undefined)
assert.deepEqual(
  conflict.editorChanges.modified.map((x) => [x.name, x.fields]),
  [['torso', ['to']]],
)
assert.deepEqual(
  conflict.fileChanges.modified.map((x) => [x.name, x.fields]),
  [['fin', ['origin']]],
)
assert.equal(
  await run('Outliner.elements.find(e=>e.uuid=="' + torso + '").to[0]'),
  6,
)
m.elements.find((e) => e.name === 'torso').to[0] = 6
fs.writeFileSync(file, JSON.stringify(m))
const merged = await call('refresh', { project })
assert.equal(merged.status, 'applied', JSON.stringify(merged))
assert.deepEqual(
  merged.changes.modified.map((x) => x.name),
  ['fin'],
)
assert.equal(merged.dirty, false)
assert.equal(merged.paused, false)

// Saving in Blockbench is accepted without replacing the tab.
await editTorso(7)
const tab = await run('Project.uuid')
await run('BarItems.save_project.trigger();true')
for (let i = 0; i < 20 && !(await run('Project.saved')); i++) await wait(100)
assert.ok(await run('Project.saved'))
const saved = await call('refresh', { project })
assert.equal(saved.status, 'applied', JSON.stringify(saved))
assert.deepEqual(
  saved.changes.modified.map((x) => [x.name, x.fields]),
  [['torso', ['to']]],
)
assert.equal(saved.dirty, false)
assert.deepEqual(await run('[Project.uuid,Undo.index]'), [tab, 1])
const after = await call('edit', {
  project,
  operations: [{ op: 'update', target: 'torso', data: { to: [7, 10, 2] } }],
})
assert.deepEqual(
  after.changes.modified.map((x) => [x.name, x.fields]),
  [['torso', ['to']]],
)
assert.deepEqual(after.changes.project, [])
console.log('conflicts, merges and saved edits passed')

// History.
const list = await call('history', { project })
assert.equal(list.revisions[0].id, list.loaded)
assert.ok(list.total >= 6)
const previous = list.revisions[1].id
const compared = await call('history', {
  project,
  action: 'compare',
  from: previous,
  pixels: true,
})
assert.deepEqual(
  compared.changes.modified.map((x) => [x.name, x.fields]),
  [['torso', ['to']]],
)
assert.equal(compared.images.length, 2)
const destination = path.join(path.dirname(file), 'Bot-old.bbmodel')
const restored = await call('history', {
  project,
  action: 'restore',
  from: previous,
  destination,
})
assert.equal(restored.status, 'opened')
assert.notEqual(restored.project, project)
assert.equal(await run('Outliner.elements.find(e=>e.name=="torso").to[1]'), 9)
await call('open', { project })
await call(
  'history',
  { project, action: 'restore', from: previous, destination },
  'protected_source',
)
console.log('history passed')

// A group with contents and animation keys can be deleted.
await run(`${panel}.changeProtection('all');true`)
const trimmed = await call('edit', {
  project,
  operations: [{ op: 'delete', target: head }],
})
assert.deepEqual(
  trimmed.changes.removed.map((x) => x.uuid).sort(),
  [head, skull].sort(),
)
assert.ok(body)

// Saved tabs opened by Blockbench are taken over in place.
const native = path.join(path.dirname(file), 'Native.bbmodel')
fs.copyFileSync(destination, native)
const openNative = () =>
  run(
    `(async()=>{Codecs.project.load(${fs.readFileSync(native, 'utf8')},{path:${JSON.stringify(native)}});Project.save_path=${JSON.stringify(native)};Project.saved=true;await new Promise(r=>setTimeout(r,300));return [Project.uuid,ModelProject.all.length,ModelProject.all.indexOf(Project)]})()`,
  )
let [, count, index] = await openNative()
await editTorso(5)
await call('open', { path: native }, 'unmanaged_tab')
assert.equal(await run('ModelProject.all.length'), count)
await run('Undo.undo();Project.saved=true;true')
const adopted = await call('open', { path: native })
assert.equal(adopted.status, 'opened')
assert.equal(adopted.adopted, true)
assert.deepEqual(
  await run('[ModelProject.all.length,ModelProject.all.indexOf(Project)]'),
  [count, index],
)
// A lock saved for that path still applies when the tab is taken over.
await run(
  `Outliner.elements.find(e=>e.name==='skull').select();${panel}.changeProtection('protect');true`,
)
await run('Project.close(true)')
const changed = JSON.parse(fs.readFileSync(native, 'utf8'))
changed.elements.find((e) => e.name === 'skull').to[0] += 1
fs.writeFileSync(native, JSON.stringify(changed))
const [kept] = await openNative()
await call('open', { path: native }, 'protected_elements')
assert.equal(await run('Project.uuid'), kept)
console.log('open tab takeover passed')
await c.close()
process.exit()
