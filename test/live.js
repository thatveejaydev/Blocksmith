import { launch, root, wait } from './harness.js'
import { client } from './client.js'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
const run = await launch()
const port = 20000 + Math.floor(Math.random() * 20000)
let c = await client(port)
async function call(name, args = {}, error) {
  const out = await c.callTool({ name: 'bb_' + name, arguments: args })
  const data = JSON.parse(out.content[0].text)
  if (error) assert.equal(data.error?.code, error)
  else if (out.isError) throw Error(JSON.stringify(data))
  return {
    ...data,
    images: out.content.slice(1).map((i) => Buffer.from(i.data, 'base64')),
  }
}
const plugin = path.resolve('dist/blocksmith.js')
console.log(
  root,
  await run(`(async()=>{
 localStorage.setItem('blocksmith_port','${port}')
 await new Plugin().loadFromFile({path:${JSON.stringify(plugin)}},false)
 return [Blockbench.version,!!Interface.Panels.blocksmith]
})()`),
)
for (let i = 0; i < 20; i++) {
  if ((await call('status')).connected) break
  await wait(250)
}
assert.ok((await call('status')).connected)
const panel = 'Interface.Panels.blocksmith.inside_vue'
const file = path.join(root, '車 test.bbmodel')
assert.equal((await call('status')).workspace, null)
await call('open', { path: file }, 'blocked_path')
const other = path.join(root, 'other folder')
fs.mkdirSync(other)
async function allow(folder) {
  await run(
    `(async()=>{const old=Blockbench.pickDirectory;try{Blockbench.pickDirectory=()=>${JSON.stringify(folder)};await ${panel}.action('folder')}finally{Blockbench.pickDirectory=old}})()`,
  )
}
await allow(other)
assert.equal(await run(panel + '.ui.error'), '')
assert.equal((await call('status')).workspace, fs.realpathSync(other))
await allow(root)
assert.equal((await call('status')).workspace, fs.realpathSync(root))
assert.equal(
  await run(
    `(async()=>{const api=Filesystem, old=api.showFileInFolder;let shown;try{api.showFileInFolder=p=>shown=p;await ${panel}.action('showFolder');return shown}finally{api.showFileInFolder=old}})()`,
  ),
  root,
)
console.log('workspace discovery passed')
const colors = await run(
  `['red','green','blue'].map(color=>{const c=document.createElement('canvas');c.width=c.height=16;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,16,16);return c.toDataURL()})`,
)
await run(`(async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 512
  const blob = await new Promise(resolve => canvas.toBlob(resolve))
  return ${panel}.attach({ target: { files: [new File([blob], 'Shared.png', { type: 'image/png' })] } })
})()`)
const starter = await call('create', { name: 'Starter' })
assert.equal(starter.referenceBoard.scope, 'session')
assert.equal(starter.referenceBoard.items[0].label, 'Shared')
assert.equal(starter.images[0].readUInt32BE(16), 384)
assert.equal(starter.images[0].readUInt32BE(20), 192)
assert.equal((await call('status')).images.length, 0)
await run(`${panel}.removePicture(${panel}.ui.pictures[0])`)
const cleared = await call('status')
assert.equal(cleared.referenceBoard.state, 'changed')
assert.deepEqual(cleared.referenceBoard.items, [])
await run('Project.close(true)')
await allow(root)
const stableIDs = Array.from({ length: 6 }, uuid)
function write(i, linked = false, format = 'free') {
  const [g, e, t, a, g2, g3] =
    i % 2 ? stableIDs : Array.from({ length: 6 }, uuid)
  const texture = {
    name: 'paint.png',
    uuid: t,
    source: colors[i % 3],
    width: 16,
    height: 16,
    internal: true,
  }
  if (linked) {
    delete texture.source
    texture.relative_path = 'paint.png'
    fs.writeFileSync(
      path.join(root, 'paint.png'),
      Buffer.from(colors[i % 3].split(',')[1], 'base64'),
    )
  }
  const m = {
    meta: { format_version: '5.0', model_format: format, box_uv: false },
    resolution: { width: 16, height: 16 },
    elements: [
      {
        name: 'door',
        type: 'cube',
        uuid: e,
        origin: [0, 0, 0],
        from: [0, 0, 0],
        to: [4 + i, 8, 3],
        faces: Object.fromEntries(
          ['north', 'south', 'east', 'west', 'up', 'down'].map((f) => [
            f,
            { uv: [0, 0, 16, 16], texture: 0 },
          ]),
        ),
      },
    ],
    groups: [g, g2, g3].map((uuid, j) => ({
      uuid,
      name: j ? 'dup' : 'hinge',
      origin: [0, 0, 0],
    })),
    outliner: [
      { uuid: g, children: [e] },
      { uuid: g2, children: [] },
      { uuid: g3, children: [] },
    ],
    textures: [texture],
    animations: [
      {
        uuid: a,
        name: 'swing',
        length: 1,
        loop: 'once',
        animators: {
          [g]: {
            name: 'hinge',
            type: 'bone',
            keyframes: [0, 1].map((time) => ({
              uuid: uuid(),
              channel: 'rotation',
              time,
              interpolation: 'linear',
              data_points: [{ x: 0, y: time * (30 + i), z: 0 }],
            })),
          },
        },
      },
    ],
  }
  fs.writeFileSync(file, JSON.stringify(m))
}
write(1)
const opened = await call('open', { path: file })
assert.equal((await call('status')).workspace, fs.realpathSync(root))
const nested = path.join(other, 'nested.bbmodel')
fs.copyFileSync(file, nested)
const nestedTab = await call('open', { path: nested })
assert.equal((await call('status')).workspace, fs.realpathSync(other))
await call('open', { path: file }, 'blocked_path')
await allow(root)
await call('open', { project: opened.project })
await allow(other)
assert.equal((await call('status')).workspace, fs.realpathSync(root))
await call('open', { project: nestedTab.project })
assert.equal((await call('status')).workspace, fs.realpathSync(root))
await allow(other)
await run('Project.close(true)')
await call('open', { project: opened.project })
assert.equal((await call('status')).workspace, fs.realpathSync(root))
// Staging cleanup reads each tab's own undo stack, even when unfocused.
assert.ok(
  await run(
    "typeof Project.undo?.index==='number'&&Project.undo===Undo&&ModelProject.all.every(t=>typeof t.undo?.index==='number')",
  ),
  'tabs expose their own undo stack',
)
console.log('opened', opened.counts)
const { project, revision } = opened
assert.ok(project)
const shot = async (name) => {
  const r = await call('render', { project, width: 320 })
  assert.equal(r.images[0].readUInt32BE(16), 320)
  fs.writeFileSync(path.join(root, name + '.png'), r.images[0])
  return r.images[0]
}
const before = await shot('before')
await run('Outliner.elements[0].select();true')
assert.equal(
  (await call('inspect', { project, section: 'selection' })).items[0].name,
  'door',
)
for (let i = 2; i <= 1 + Number(process.env.UPDATES || 10); i++) {
  write(i)
  const r = await call('refresh', { project })
  assert.equal(r.status, 'applied', JSON.stringify(r))
  assert.deepEqual(
    await run(
      '[ModelProject.all.length,Outliner.elements[0].to[0],Outliner.selected.length]',
    ),
    [1, i + 4, 1],
  )
}
console.log('reloads passed', process.env.UPDATES || 10)
assert.notDeepEqual(before, await shot('after'))
const originalFrame = (await call('render', { project, width: 320 })).frames[0]
const stale = await call('render', { project, revision }, 'stale_revision')
assert.ok(stale.error.details.revision)
assert.notEqual(stale.error.details.revision, revision)
// Validation details must survive the server, plugin and client round trip.
const invalid = path.join(root, 'invalid.bbmodel')
fs.writeFileSync(
  invalid,
  JSON.stringify({
    meta: { model_format: 'free' },
    elements: [
      {
        name: 'box',
        uuid: uuid(),
        faces: { north: { texture: 5 }, south: { texture: 6 } },
      },
    ],
  }),
)
const rejected = await call('open', { path: invalid }, 'missing_dependency')
assert.equal(rejected.error.details.total, 2)
assert.equal(rejected.error.details.problems.length, 2)
assert.equal((await call('refresh', { project })).status, 'unchanged')
const poses = await call('render', {
  project,
  width: 256,
  animation: 'swing',
  times: [0, 1],
})
fs.writeFileSync(path.join(root, 'poses.png'), poses.images[0])
const destination = path.join(root, 'export.bbmodel')
await call('export', { project, destination })
await call('export', { project, destination }, 'output_exists')
await call(
  'export',
  { project, destination: file, overwrite: true },
  'protected_source',
)
fs.writeFileSync(file, '{')
await call('refresh', { project }, 'invalid_json')
write(15, true)
const linked = await call('refresh', { project, watch: true })
assert.equal(linked.status, 'applied')
fs.writeFileSync(
  path.join(root, 'paint.png'),
  Buffer.from(colors[1].split(',')[1], 'base64'),
)
let latest
for (let i = 0; i < 20; i++) {
  await wait(300)
  latest = (await call('status')).tabs[0]
  if (latest.revision !== linked.revision) break
}
assert.notEqual(latest.revision, linked.revision, JSON.stringify(latest))
assert.equal(await run('Texture.all[0].ctx.getImageData(0,0,1,1).data[1]'), 128)
await run(
  "Texture.all[0].ctx.fillStyle='orange';Texture.all[0].ctx.fillRect(0,0,3,3);Texture.all[0].updateChangesAfterEdit();true",
)
write(16)
assert.equal((await call('refresh', { project })).status, 'conflict')
assert.equal(await run('Texture.all[0].ctx.getImageData(0,0,1,1).data[1]'), 165)
console.log('paint protected')
const reopened = await call('open', { path: destination })
assert.deepEqual(reopened.counts, opened.counts)
await run('Outliner.elements[0].select();true')
const reimage = await shotFor(reopened.project)
fs.writeFileSync(path.join(root, 'reopened.png'), reimage)
assert.deepEqual(
  (await call('render', { project: reopened.project, width: 320 })).frames[0],
  originalFrame,
)
assert.ok(reimage.equals(fs.readFileSync(path.join(root, 'after.png'))))
async function shotFor(project) {
  return (await call('render', { project, width: 320 })).images[0]
}
const peer = await client(port, 'test-model')
const first = c
c = peer
await wait(700)
assert.equal((await call('status')).tabs.length, 2)
const sessions = await run(panel + '.ui.sessions')
assert.equal(sessions.length, 2)
assert.equal(sessions[0].model, '')
assert.equal(sessions[1].model, 'test-model')
const toggle = () => run(panel + '.sessionAccess(' + panel + '.ui.sessions[1])')
await toggle()
await call('status', {}, 'session_disconnected')
assert.equal(
  JSON.parse(
    (await first.callTool({ name: 'bb_status', arguments: {} })).content[0]
      .text,
  ).connected,
  true,
)
await toggle()
await call('status')
console.log('session control passed')
await first.close()
await wait(3200)
assert.equal((await call('status')).active, reopened.project)
console.log('host failover passed')
await run(panel + ".toggleDrawer('sessions')")

assert.ok(
  await run(
    "document.querySelector('.blocksmith-dashboard').innerText.includes('test-model')",
  ),
)
await run(panel + ".switchTab('Project')")
const attach = async (names) =>
  run(
    `${panel}.attach({target:{files:${JSON.stringify(names)}.map((name,i)=>new File([Uint8Array.from(atob(${JSON.stringify(colors)}[i].split(',')[1]),c=>c.charCodeAt(0))],name+'.png',{type:'image/png'}))}})`,
  )
await attach(['Front', 'Side'])
const meta = await call('inspect', { section: 'reference' })
assert.equal(meta.references.length, 2)
assert.deepEqual(meta.references[1].purposes, ['General reference'])
const initial = await call('status')
assert.equal(initial.referenceBoard.state, 'initial')
assert.deepEqual(initial.referenceBoard.items, meta.references)
assert.deepEqual(
  initial.referenceBoard.previewIds,
  meta.references.map((r) => r.id),
)
assert.equal(initial.images.length, 2)
const repeat = await call('open', { project: reopened.project })
assert.equal(repeat.referenceBoard.state, 'unchanged')
assert.equal(repeat.images.length, 0)
const observer = await client(port, 'observer')
try {
  await wait(600)
  const seen = await observer.callTool({ name: 'bb_status', arguments: {} })
  assert.equal(seen.content.filter((part) => part.type === 'image').length, 2)
} finally {
  await observer.close()
}
// A hidden modal still accepts programmatic clicks while blocking the entire app.
const editSide = async () => {
  await run(
    `document.querySelectorAll('.blocksmith-pictures .blocksmith-card')[1].querySelector('button').click();true`,
  )
  assert.ok(
    await run(`(() => {
    const dialog = document.querySelector('.blocksmith-editor[open]')
    if (!dialog || !dialog.contains(document.activeElement)) return false
    const box = dialog.getBoundingClientRect()
    const footer = dialog.querySelector('.blocksmith-controls').getBoundingClientRect()
    if (Math.abs(box.top + box.bottom - innerHeight) > 2 || box.bottom - footer.bottom > 24)
      return false
    for (const checkbox of dialog.querySelectorAll('input[type=checkbox]')) {
      const mark = checkbox.getBoundingClientRect()
      const label = checkbox.parentElement.getBoundingClientRect()
      if (Math.abs(mark.top + mark.bottom - label.top - label.bottom) > 2 ||
          mark.width !== mark.height || mark.left !== label.left) return false
    }
    return [...dialog.querySelectorAll('button, input[type=text], textarea')].every(el => {
      const r = el.getBoundingClientRect()
      return r.width && r.height && document.elementFromPoint(r.x+r.width/2, r.y+r.height/2) === el
    })
  })()`),
    'Reference editor must be visible, focused and interactive',
  )
}
const editorClosed = async () => {
  await wait(100)
  assert.ok(
    await run(
      `!document.querySelector('.blocksmith-editor[open]') && !${panel}.pictureDraft`,
    ),
  )
}
await editSide()
await run(
  "document.querySelector('.blocksmith-editor button:last-child').click();true",
)
await editorClosed()
await editSide()
await run.escape()
await editorClosed()
await editSide()
await run(`document.querySelector('.blocksmith-purposes input').click();true`)
const views = '.blocksmith-purpose-group[aria-label="Views"] input'
assert.deepEqual(
  await run(`[...document.querySelectorAll('${views}')].map(el => el.value)`),
  [
    'Front view',
    'Back view',
    'Left view',
    'Right view',
    'Top view',
    'Bottom view',
    'Front three-quarter view',
    'Rear three-quarter view',
    'Side view',
    'Isometric view',
  ],
)
await run(`document.querySelector('${views}[value="Top view"]').click();true`)
await run(`Object.assign(${panel}.pictureDraft, {
  name:'Side', custom:'Head design, Armor details', notes:'Ignore the wheels.'
});document.querySelector('.blocksmith-editor button.on').click();true`)
await editorClosed()
const edited = (await call('inspect', { section: 'reference' })).references[1]
assert.deepEqual(edited.purposes, [
  'Overall silhouette',
  'Top view',
  'Head design',
  'Armor details',
])
assert.equal(edited.notes, 'Ignore the wheels.')
const guidance = await call('status')
assert.equal(guidance.referenceBoard.state, 'changed')
assert.notEqual(guidance.referenceBoard.version, initial.referenceBoard.version)
assert.deepEqual(guidance.referenceBoard.items[1], edited)
assert.equal(guidance.images.length, 0)
assert.equal(meta.images.length, 0)
assert.equal(
  (
    await call('inspect', {
      section: 'reference',
      target: 'Side',
      pixels: true,
    })
  ).images[0].toString('base64'),
  colors[1].split(',')[1],
)
await run(`${panel}.removePicture(${panel}.ui.pictures[0])`)
assert.equal(await run(panel + '.ui.pictures.length'), 1)
const reduced = await call('status')
assert.equal(reduced.images.length, 0)
assert.deepEqual(reduced.referenceBoard.items, [edited])
assert.equal(reduced.referenceBoard.state, 'changed')
console.log('reference controls passed')
if (process.env.BLOCKSMITH_CAPTURE) await run.capturePanel()
await run(panel + ".action('snapshot')")
assert.equal(await run(panel + '.ui.history[0].category'), 'snapshot')
assert.ok(
  await run(
    panel +
      '.ui.history.slice(0,2).every(i=>i.preview && i.counts.elements===1)',
  ),
)
await run(
  `${panel}.compare(${panel}.ui.history[0]);${panel}.compare(${panel}.ui.history[1]);true`,
)
assert.equal(
  await run("document.querySelectorAll('dialog.blocksmith-zoom img').length"),
  2,
)
await run(
  "document.querySelector('dialog.blocksmith-zoom button').click();true",
)
console.log('snapshots and comparison passed')
await run(panel + ".action('history')")
await wait(200)
assert.ok(await run(panel + '.ui.history.length'))
await run(panel + ".action('recover',0)")
await wait(750)
assert.deepEqual(
  await run(
    '[Project.save_path,Project.saved,Outliner.elements.length,ModelProject.all.length]',
  ),
  ['', false, 1, 3],
)
console.log('recovery copy passed')
await call('open', { project: reopened.project })
const view = () =>
  run(
    '[...Preview.selected.camera.position.toArray(),...Preview.selected.controls.target.toArray(),Preview.selected.camera.zoom,Timeline.time,Modes.selected.id]',
  )
await run(
  'Modes.options.animate.select();Animation.all[0].select();Timeline.setTime(.5);Animator.preview();true',
)
const savedView = await view()
const model = JSON.parse(fs.readFileSync(destination, 'utf8'))
model.elements[0].to[0] += 3
fs.writeFileSync(destination, JSON.stringify(model))
const updated = await call('refresh', { project: reopened.project })
assert.equal(updated.status, 'applied', JSON.stringify(updated))
const newView = await view()
assert.ok(
  newView.every((v, i) =>
    typeof v === 'number'
      ? Math.abs(v - savedView[i]) < 0.0001
      : v === savedView[i],
  ),
  JSON.stringify({ savedView, newView }),
)
console.log('animation state passed')
await run('Project.close(true)')
await call('open', { project })
await call('inspect', { section: 'reference' }, 'missing_reference')
const reopenedBoard = await call('open', { path: destination })
assert.deepEqual(reopenedBoard.referenceBoard.items, [edited])
assert.equal(reopenedBoard.images.length, 1)
const restored = await call('inspect', { section: 'reference', pixels: true })
assert.deepEqual(restored.references, [edited])
assert.equal(restored.images[0].toString('base64'), colors[1].split(',')[1])
await run(
  `${panel}.ui.replacing={key:${panel}.ui.scope,id:${panel}.ui.pictures[0].uuid};true`,
)
await attach(['Replacement'])
const changed = await call('refresh', { project: reopenedBoard.project })
assert.equal(changed.referenceBoard.state, 'changed')
assert.deepEqual(changed.referenceBoard.previewIds, [edited.id])
assert.equal(changed.images.length, 1)
assert.equal((await call('status')).images.length, 0)
const replaced = await call('inspect', { section: 'reference', pixels: true })
assert.deepEqual(replaced.references, [edited])
assert.equal(replaced.images[0].toString('base64'), colors[0].split(',')[1])
await run(`(async () => {
  const panel = ${panel}
  const canvas = document.createElement('canvas')
  canvas.width = 12
  canvas.height = 9
  const file = (name, data) => new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name)
  const jpeg = file('Photo.JPG', canvas.toDataURL('image/jpeg').split(',')[1])
  const webp = file('Detail.webp', canvas.toDataURL('image/webp').split(',')[1])
  const gif = file('Pose.gif', 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==')
  const bmp = file('Shape.bmp', 'Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==')
  panel.ui.replacing = {key:panel.ui.scope, id:panel.ui.pictures[0].uuid}
  await panel.attach({target:{files:[jpeg]}})
  if (panel.ui.error) throw Error(panel.ui.error)
  await panel.attach({target:{}, dataTransfer:{files:[webp, gif, bmp]}})
  if (panel.ui.error) throw Error(panel.ui.error)
})()`)
const mixed = await call('status')
assert.deepEqual(mixed.referenceBoard.items[0], edited)
assert.deepEqual(
  mixed.referenceBoard.items.map((r) => r.label),
  ['Side', 'Detail', 'Pose', 'Shape'],
)
assert.equal(mixed.images.length, 4)
for (const image of mixed.images)
  assert.equal(image.subarray(1, 4).toString(), 'PNG')
assert.equal(mixed.images[0].readUInt32BE(16), 12)
console.log('reference board persistence and image formats passed')

write(18, false, 'bedrock')
const bedrock = path.join(root, 'bedrock.bbmodel')
fs.copyFileSync(file, bedrock)
assert.equal((await call('open', { path: bedrock })).format, 'bedrock')
for (const source of process.argv.slice(2)) {
  const p = path.join(root, path.basename(path.dirname(source)) + '.bbmodel')
  fs.copyFileSync(source, p)
  // Only copy local sibling PNGs explicitly linked by the supplied test file.
  for (const t of JSON.parse(fs.readFileSync(source, 'utf8')).textures || []) {
    const name = t.relative_path
    if (
      !name ||
      path.basename(name) !== name ||
      !/\.png$/i.test(name) ||
      name.includes(':')
    )
      continue
    const input = path.join(path.dirname(source), name)
    if (!fs.lstatSync(input).isFile())
      throw Error('Expected regular PNG fixture')
    fs.copyFileSync(input, path.join(root, name), fs.constants.COPYFILE_EXCL)
  }
  const start = performance.now()
  const real = await call('open', { path: p })
  const img = await shotFor(real.project)
  fs.writeFileSync(p + '.png', img)
  if (process.env.BLOCKSMITH_CAPTURE) {
    await wait(600)
    await run.capturePanel()
  }
  console.log(
    path.basename(p),
    real.counts,
    Math.round(performance.now() - start),
    'ms',
  )
}
const jeep = await call('create', { name: 'Jeep' })
assert.equal(
  jeep.path,
  path.join(fs.realpathSync(root), 'Jeep', 'Jeep.bbmodel'),
)
assert.equal((await call('status')).workspace, jeep.workspace)
await call('create', { name: 'Jeep' }, 'already_exists')
const truck = await call('create', { name: 'Truck', format: 'bedrock' })
assert.equal(truck.format, 'bedrock')
assert.equal(truck.workspace, path.join(fs.realpathSync(root), 'Truck'))
await call('open', { path: jeep.path }, 'blocked_path')
console.log('dedicated model folders passed')
await c.close()
process.exit()
