// Blocksmith, MIT
(()=>{
'use strict';
const fs = require('fs'),
  path = require('path'),
  nodeCrypto = require('crypto')
const home = path.join(require('os').homedir(), '.blocksmith')
const cache = path.join(home, 'history')
const keyOf = (p) => (path.sep === '\\' ? p.toLowerCase() : p)
const hash = (data) =>
  nodeCrypto.createHash('sha256').update(data).digest('hex')
const id = () => nodeCrypto.randomUUID()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function fail(code, message = code) {
  throw Object.assign(Error(message), { code })
}
// Unsaved tabs have no stable path. Keep their choices local to the tab.
const draftFolders = new WeakMap()
let pendingFolder = null
const folderKey = (source) => 'blocksmith_workspace_' + hash(keyOf(source))
function containsSource(folder, source) {
  const rel = path.relative(folder, source)
  return (
    !!rel &&
    !path.isAbsolute(rel) &&
    rel !== '..' &&
    !rel.startsWith('..' + path.sep)
  )
}
function workingDirectory(tab = Project) {
  if (!tab) return pendingFolder
  const source = tab.save_path
  if (!source) return draftFolders.get(tab) || null
  try {
    local(source)
  } catch {
    return null
  }
  const key = folderKey(source)
  const draft = draftFolders.get(tab)
  if (draft) {
    draftFolders.delete(tab)
    if (containsSource(draft, source)) localStorage.setItem(key, draft)
  }
  const saved = localStorage.getItem(key)
  return saved && containsSource(saved, source) ? saved : path.dirname(source)
}
function chooseDirectory(tab, folder) {
  const selected = local(folder)
  if (tab?.save_path) {
    if (!containsSource(selected, tab.save_path))
      fail(
        'blocked_path',
        'Choose a folder containing this model. Use Save As to move it.',
      )
    localStorage.setItem(folderKey(tab.save_path), selected)
  } else if (tab) draftFolders.set(tab, selected)
  else pendingFolder = selected
  return selected
}
function local(p) {
  if (!path.isAbsolute(p) || /^[\\/]{2}/.test(p) || p.slice(2).includes(':'))
    fail('blocked_path', 'Absolute local paths only')
  return path.normalize(p)
}
function png(b) {
  if (
    b.length < 33 ||
    b.readUInt32BE(0) !== 0x89504e47 ||
    b.readUInt32BE(16) * b.readUInt32BE(20) > 16777216
  )
    fail('invalid_png')
  return 'data:image/png;base64,' + b.toString('base64')
}

const requests = new Map()
function io(op, ...args) {
  return ioAt(workingDirectory(), op, ...args)
}
// File operations that change nothing on disk. Their timeouts are safe to retry.
const readOps = new Set([
  'workspaces',
  'checked',
  'stable',
  'history',
  'recover',
  'stamp',
  'edit',
])
function ioAt(folder, op, ...args) {
  checkpoint()
  if (!online) fail('disconnected')
  const request = id()
  // Answer before the server's own deadline for this call expires.
  const wait = context?.deadline
    ? Math.max(1000, context.deadline - Date.now() - 1000)
    : 15000
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      requests.delete(request)
      const read =
        readOps.has(op) || (op === 'references' && args[1] === undefined)
      reject(
        Object.assign(
          Error(
            read
              ? 'File service timed out. Nothing was changed; retry is safe.'
              : 'File service timed out. The ' +
                  op +
                  ' operation may still complete. Inspect state before retrying.',
          ),
          { code: read ? 'timeout' : 'outcome_unknown' },
        ),
      )
    }, wait)
    requests.set(request, (m) => {
      clearTimeout(timer)
      requests.delete(request)
      if (m.error) reject(Object.assign(Error(m.error.message), m.error))
      else resolve(m.value)
    })
    socket.send(
      JSON.stringify({
        request,
        op,
        args,
        allowed: folder ? [folder] : [],
        protectedPaths: [
          ...[...docs.values()].flatMap((d) => d.deps),
          ...ModelProject.all.map((t) => t.save_path).filter(Boolean),
        ],
      }),
    )
  })
}
const stable = (p) => io('stable', p)
const saveHistory = (...args) => io('backup', ...args)
const publish = (p, b, ...args) =>
  io('publish', p, b.toString('base64'), ...args)

// Compares .bbmodel JSON by UUID. Outlines hold image digests, not pixels, so
// one can be kept per project.
const sortKeys = (v) =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys(v[k])]),
        )
      : v
const canonical = (v) => JSON.stringify(sortKeys(v))
const equal = (a, b) => a === b || canonical(a) === canonical(b)
// Blockbench writes this selection and panel state into the project JSON.
const uiFields = new Set([
  'selected',
  'primary_selected',
  'isOpen',
  'open',
  '_static',
])
const editorFields = new Set([...uiFields, 'uuid', 'children', 'reset'])
const fileFields = new Set(['saved', 'path', 'relative_path', 'internal'])
const listFields = new Set([
  'meta',
  'elements',
  'groups',
  'outliner',
  'textures',
  'animations',
])
function outline(model) {
  const items = new Map(),
    order = { root: [] },
    project = {}
  const textures = model.textures || []
  const put = (kind, record, skip) => {
    const fields = items.get(record.uuid)?.fields || {}
    for (const [k, v] of Object.entries(record))
      if (!editorFields.has(k) && !skip?.has(k)) fields[k] = v
    items.set(record.uuid, { kind, fields })
    return fields
  }
  // Follow the texture itself, not its position in the list.
  const face = (f) => {
    const linked =
      f?.texture != null &&
      f.texture !== false &&
      textures[Number(f.texture)]?.uuid
    return linked ? { ...f, texture: linked } : f
  }
  for (const e of model.elements || []) {
    const fields = put('element', e)
    const faces = Object.entries(e.faces || {}).map(([k, f]) => [k, face(f)])
    if (e.type === 'mesh') fields.faces = Object.fromEntries(faces)
    else {
      delete fields.faces
      for (const [side, f] of faces) fields['faces.' + side] = f
    }
  }
  for (const g of model.groups || []) put('group', g)
  const visit = (list, parent) => {
    order[parent] = list.map((n) => (typeof n === 'string' ? n : n.uuid))
    for (const n of list) {
      if (typeof n !== 'string') {
        put('group', n)
        visit(n.children || [], n.uuid)
      }
      const item = items.get(typeof n === 'string' ? n : n.uuid)
      if (item) item.fields.parent = parent
    }
  }
  visit(model.outliner || [], 'root')
  for (const item of items.values()) item.fields.parent ??= 'root'
  for (const t of textures) {
    const fields = put('texture', t, fileFields)
    if (fields.source) fields.source = hash(fields.source)
  }
  for (const a of model.animations || []) {
    const fields = put('animation', a, fileFields)
    delete fields.animators
    for (const [key, track] of Object.entries(a.animators || {})) {
      if (emptyTrack(track)) continue
      fields['animators.' + key] = {
        ...track,
        keyframes: track.keyframes?.map(({ uuid, ...k }) => k),
      }
    }
  }
  order.textures = textures.map((t) => t.uuid)
  for (const [k, v] of Object.entries(model))
    if (!listFields.has(k)) project[k] = v
  for (const k of ['model_format', 'box_uv'])
    if (model.meta?.[k] !== undefined) project['meta.' + k] = model.meta[k]
  return { items, order, project }
}
// Entering Animate creates empty bone tracks for every unkeyed group.
function emptyTrack(track) {
  return (
    track.type === 'bone' &&
    !track.keyframes?.length &&
    !track.rotation_global &&
    !track.quaternion_interpolation
  )
}
// Generators often assign new UUIDs on every run. Pair such items by a path
// that is unique on both sides, then rename the older outline to match.
function realign(before, after) {
  const paths = ({ items }, other) => {
    const found = new Map()
    for (const [uuid, item] of items) {
      const names = [item.fields.name]
      for (
        let p = item.fields.parent;
        items.has(p) && names.length < 100;
        p = items.get(p).fields.parent
      )
        names.unshift(items.get(p).fields.name)
      const key = JSON.stringify([item.kind, names])
      const list = found.get(key) || []
      found.set(key, [...list, other.items.has(uuid) ? null : uuid])
    }
    return found
  }
  const target = paths(after, before)
  const names = new Map()
  for (const [key, list] of paths(before, after)) {
    const match = target.get(key)
    if (list.length === 1 && match?.length === 1 && list[0] && match[0])
      names.set(list[0], match[0])
  }
  return names
}
function rename(before, names) {
  if (!names.size) return before
  const key = (k) =>
    names.get(k) ||
    (k.startsWith('animators.') && names.has(k.slice(10))
      ? 'animators.' + names.get(k.slice(10))
      : k)
  const deep = (v) =>
    typeof v === 'string'
      ? names.get(v) || v
      : Array.isArray(v)
        ? v.map(deep)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v).map(([k, x]) => [key(k), deep(x)]),
            )
          : v
  return {
    project: before.project,
    order: deep(before.order),
    items: new Map(
      [...before.items].map(([k, item]) => [
        key(k),
        { kind: item.kind, fields: deep(item.fields) },
      ]),
    ),
  }
}
// Siblings count as reordered only when the ones on both sides swapped places.
function sameOrder(a = [], b = []) {
  const left = new Set(a),
    right = new Set(b)
  return equal(
    a.filter((x) => right.has(x)),
    b.filter((x) => left.has(x)),
  )
}
// loadedBefore and loadedAfter are the same revisions as Blockbench loaded
// them. A field that differs only in how the file spells a default is skipped.
function modelDiff(before, after, loadedBefore, loadedAfter) {
  const names = realign(before, after)
  before = rename(before, names)
  if (loadedBefore) loadedBefore = rename(loadedBefore, names)
  const fieldsOf = (a, b, c, d) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (k) =>
        !equal(a[k], b[k]) &&
        !((c || d) && equal(c ? c[k] : a[k], d ? d[k] : b[k])),
    )
  const result = { added: [], removed: [], modified: [], project: [] }
  for (const [uuid, item] of after.items) {
    const old = before.items.get(uuid)
    const info = { uuid, name: item.fields.name, kind: item.kind }
    if (!old) {
      result.added.push(info)
      continue
    }
    const fields = fieldsOf(
      old.fields,
      item.fields,
      loadedBefore?.items.get(uuid)?.fields,
      loadedAfter?.items.get(uuid)?.fields,
    )
    if (!sameOrder(before.order[uuid], after.order[uuid])) fields.push('order')
    if (fields.length) result.modified.push({ ...info, fields })
  }
  for (const [uuid, item] of before.items)
    if (!after.items.has(uuid))
      result.removed.push({ uuid, name: item.fields.name, kind: item.kind })
  result.project = fieldsOf(
    before.project,
    after.project,
    loadedBefore?.project,
    loadedAfter?.project,
  )
  for (const key of ['root', 'textures'])
    if (!sameOrder(before.order[key], after.order[key]))
      result.project.push('order.' + key)
  if (names.size) result.newUuids = names.size
  return result
}
const isEmpty = (diff) =>
  !diff.added.length &&
  !diff.removed.length &&
  !diff.modified.length &&
  !diff.project.length
// Returns the part of an artist's edits that another version does not contain.
function missingEdits(edits, live, next) {
  const keep = (list, test) => list.filter((x) => !test(x))
  const has = (uuid, fields) => {
    const a = live.items.get(uuid),
      b = next.items.get(uuid)
    if (!b) return fields
    return fields.filter((k) =>
      k === 'order'
        ? !sameOrder(live.order[uuid], next.order[uuid])
        : !equal(a.fields[k], b.fields[k]),
    )
  }
  return {
    added: keep(
      edits.added,
      ({ uuid }) =>
        next.items.has(uuid) &&
        !has(uuid, Object.keys(live.items.get(uuid).fields)).length,
    ),
    removed: keep(edits.removed, ({ uuid }) => !next.items.has(uuid)),
    modified: edits.modified
      .map((m) => ({ ...m, fields: has(m.uuid, m.fields) }))
      .filter((m) => m.fields.length),
    project: keep(edits.project, (k) =>
      k.startsWith('order.')
        ? sameOrder(live.order[k.slice(6)], next.order[k.slice(6)])
        : equal(live.project[k], next.project[k]),
    ),
  }
}
// Bounds the response. Totals always cover the full lists.
function reportDiff(diff, max = 50) {
  const lists = ['added', 'removed', 'modified']
  const cut = lists.some((k) => diff[k].length > max)
  return {
    ...diff,
    ...Object.fromEntries(lists.map((k) => [k, diff[k].slice(0, max)])),
    ...(cut
      ? { totals: Object.fromEntries(lists.map((k) => [k, diff[k].length])) }
      : {}),
  }
}
// Two history entries may come from the file or from Blockbench, which writes
// every default. Fields present on one side only are therefore kept apart.
function historyDiff(before, after) {
  const diff = modelDiff(before, after)
  const old = rename(before, realign(before, after))
  for (const m of diff.modified) {
    const a = old.items.get(m.uuid).fields,
      b = after.items.get(m.uuid).fields
    const onlyOne = m.fields.filter(
      (k) => k !== 'order' && Object.hasOwn(a, k) !== Object.hasOwn(b, k),
    )
    if (!onlyOne.length) continue
    m.fields = m.fields.filter((k) => !onlyOne.includes(k))
    m.unspecified = onlyOne
  }
  const oneSided = diff.project.filter(
    (k) =>
      !k.startsWith('order.') &&
      Object.hasOwn(before.project, k) !== Object.hasOwn(after.project, k),
  )
  diff.project = diff.project.filter((k) => !oneSided.includes(k))
  if (oneSided.length) diff.projectUnspecified = oneSided
  diff.modified.sort((a, b) => !a.fields.length - !b.fields.length)
  return diff
}

const docs = new Map()
const current = () => [...docs.values()].find((d) => d.tab === Project)
const allNodes = () => [...Group.all, ...Outliner.elements]
function lineage(n) {
  const names = []
  while (n && typeof n === 'object') {
    names.unshift([n.type || 'group', n.name])
    n = n.parent
  }
  return names
}
function mark(n) {
  return n && { uuid: n.uuid, path: JSON.stringify(lineage(n)) }
}
function match(m, list) {
  if (!m) return
  const same = list.find((n) => n.uuid === m.uuid)
  if (same) return same
  const found = list.filter((n) => JSON.stringify(lineage(n)) === m.path)
  if (found.length === 1) return found[0]
}
function describeCandidate(n) {
  const path =
    n.parent && typeof n.parent === 'object'
      ? lineage(n)
          .map(([, part]) => part)
          .join('/')
      : n.name
  return `${n.uuid}${path ? ` (${path})` : ''}`
}
function unique(name, list) {
  const a = list.filter((n) => n.uuid === name || n.name === name)
  if (a.length === 1) return a[0]
  if (!a.length) fail('unknown_target', `Unknown target: ${name}`)
  const sample = a.slice(0, 3).map(describeCandidate).join(', ')
  const more = a.length > 3 ? ` (+${a.length - 3} more)` : ''
  fail(
    'ambiguous_target',
    `Ambiguous target "${name}" matched ${a.length} items: ${sample}${more}`,
  )
}
function eachGeometryCorner(mesh, fn) {
  if (!mesh?.geometry) return false
  mesh.geometry.computeBoundingBox()
  const b = mesh.geometry.boundingBox
  if (!b || b.isEmpty()) return false
  const v = new THREE.Vector3()
  for (const x of [b.min.x, b.max.x])
    for (const y of [b.min.y, b.max.y])
      for (const z of [b.min.z, b.max.z])
        fn(v.set(x, y, z).applyMatrix4(mesh.matrixWorld))
  return true
}
function geometryBounds(n) {
  const list = Group.all.includes(n)
    ? Outliner.elements.filter((e) => e.isChildOf?.(n))
    : [n]
  const box = new THREE.Box3()
  for (const e of list) {
    if (!e.mesh) continue
    e.mesh.updateWorldMatrix(true, false)
    eachGeometryCorner(e.mesh, (p) => box.expandByPoint(p))
  }
  return box.isEmpty() ? null : [box.min.toArray(), box.max.toArray()]
}
function capture() {
  const v = Preview.selected
  return {
    camera: {
      position: v.camera.position.toArray(),
      target: v.controls.target.toArray(),
      zoom: v.camera.zoom,
      projection: v.camera.isOrthographicCamera
        ? 'orthographic'
        : 'perspective',
    },
    selected: [...Group.multi_selected, ...Outliner.selected].map(mark),
    hidden: allNodes()
      .filter((n) => n.visibility === false)
      .map(mark),
    mode: Modes.selected,
    texture: mark(Texture.selected),
    clip: mark(Animation.selected),
    time: Timeline.time,
    playing: Timeline.playing,
  }
}
function restore(state) {
  const lost = []
  if (state.mode && Modes.selected !== state.mode) state.mode.select()
  const nodes = allNodes()
  for (const m of state.hidden) {
    const n = match(m, nodes)
    if (n) n.visibility = false
    else lost.push('visibility:' + m.uuid)
  }
  Canvas.updateVisibility()
  unselectAll()
  for (const m of state.selected) {
    const n = match(m, nodes)
    if (n) n.select({ ctrlKey: true })
    else lost.push('selection:' + m.uuid)
  }
  const tex = match(state.texture, Texture.all)
  if (tex) tex.select()
  else if (state.texture) lost.push('texture')
  const clip = match(state.clip, Animation.all)
  if (clip) {
    clip.select()
    Timeline.setTime(Math.min(clip.length, state.time))
    if (Modes.animate) Animator.preview()
    if (state.playing && !Timeline.playing) Timeline.start()
  } else if (state.clip) lost.push('animation')
  Preview.selected.loadAnglePreset(state.camera)
  Preview.selected.controls.update()
  return lost
}
function compiled() {
  const m = Codecs.project.compile({
    raw: true,
    bitmaps: true,
    absolute_paths: false,
  })
  for (const t of m.textures) {
    delete t.path
    delete t.relative_path
  }
  return JSON.stringify(m)
}
function fingerprint() {
  const model = JSON.parse(compiled())
  for (const clip of model.animations || [])
    for (const [key, track] of Object.entries(clip.animators || {}))
      if (emptyTrack(track)) delete clip.animators[key]
  return hash(
    JSON.stringify(model, (k, v) => (uiFields.has(k) ? undefined : v)),
  )
}
const liveOutline = () => outline(JSON.parse(compiled()))
function audit(d) {
  if (!d || d.tab !== Project)
    throw Object.assign(
      Error(
        'The project tab is not focused. Focus it with bb_open using its project handle.',
      ),
      { code: 'inactive_project', details: { project: d?.handle } },
    )
  if (Project.save_path !== d.source) fail('source_changed')
  const h = fingerprint()
  if (h !== d.live) {
    d.live = h
    d.revision = id()
  }
  d.dirty =
    h !== d.baseline ||
    !Project.saved ||
    Texture.all.some((t) => !t.saved) ||
    !!Undo.current_save
  return d
}
function summary(d) {
  return {
    project: d.handle,
    path: d.source,
    ...(d.referenceIssue ? { referenceIssue: d.referenceIssue } : {}),
    tab: d.tab.uuid,
    name: d.tab.name,
    revision: d.revision,
    format: d.tab.format.id,
    dirty: d.dirty,
    watch: d.watch,
    paused: d.paused,
    issue: d.issue,
    lastRefresh: d.last,
    counts: d.counts,
    ...(d.protection?.length
      ? {
          protectedGeometry: d.protection.map(({ uuid, name }) => ({
            uuid,
            name,
          })),
        }
      : {}),
  }
}
function failStale(d, revision) {
  throw Object.assign(
    Error(
      `Revision ${revision} is stale. The project is now at ${d.revision}.`,
    ),
    {
      code: 'stale_revision',
      details: { project: d.handle, revision: d.revision },
    },
  )
}
function failUnknownProject(handle) {
  const projects = [...docs.values()].map((d) => ({
    project: d.handle,
    name: d.tab.name,
    path: d.source,
  }))
  throw Object.assign(
    Error(
      (handle
        ? `Unknown project: ${handle}.`
        : 'The focused tab is not a managed project.') +
        (projects.length
          ? ' Managed projects are listed in details. Focus one with bb_open using its project handle.'
          : ' No managed projects are open.'),
    ),
    { code: 'unknown_project', details: { projects } },
  )
}
// Names what blocks a tab replacement, or returns nothing when it is free.
function busyReason() {
  if (Undo.current_save) return 'An edit is in progress in Blockbench'
  if (Project.locked) return 'The project is locked in Blockbench'
  if (Project.EditSession) return 'A Blockbench edit session is active'
}
function guard(d, a) {
  audit(d)
  if (a.revision && a.revision !== d.revision) failStale(d, a.revision)
}
function checkpoint() {
  if (context && (context.cancelled || Date.now() > context.deadline))
    fail('cancelled')
}
// Each tab owns its undo stack. The global Undo follows the focused tab.
const undoOf = (tab) => tab?.undo || (tab === Project ? Undo : null)
// Unknown undo state counts as edited so cleanup never discards artist work.
function editedSince(tab, index) {
  const u = undoOf(tab)
  return !u || !!u.current_save || u.index !== index
}
async function stage(data, source, copy = false, assertReady = () => {}) {
  const m = JSON.parse(data),
    before = Project
  const decoded = await Promise.all(
    (m.textures || []).map(async (t) => {
      const im = new Image()
      im.src = t.source
      await im.decode()
      return im
    }),
  )
  checkpoint()
  if (Project !== before) fail('busy', 'Active tab changed')
  assertReady()
  const prior = new Set(ModelProject.all)
  let tab, undoIndex
  try {
    Codecs.project.load(m, { path: source, no_file: true })
    tab = Project
    if (!tab || prior.has(tab)) fail('load_failed')
    tab.save_path = copy ? '' : source
    if (copy) tab.name += ' (recovered)'
    undoIndex = undoOf(tab)?.index
    await Promise.all(Texture.all.map((t) => t.img.decode()))
    // Check for artist edits first. They decide cleanup whatever fails next.
    if (editedSince(tab, undoIndex)) fail('staging_edited')
    checkpoint()
    if (Project !== tab) fail('busy', 'Active tab changed')
    if (
      Format.id !== m.meta.model_format ||
      Texture.all.length !== decoded.length ||
      Animation.all.length !== (m.animations || []).length ||
      Outliner.elements.length !== m.elements.length
    )
      fail('load_failed')
    for (const [i, im] of decoded.entries()) {
      const t = Texture.all[i]
      if (
        t.error ||
        t.img.naturalWidth !== im.width ||
        t.img.naturalHeight !== im.height ||
        t.img.src !== im.src
      )
        fail('texture_mismatch', t.name)
      t.saved = true
    }
    const elements = new Map(Outliner.elements.map((n) => [n.uuid, n]))
    for (const e of m.elements) {
      const n = elements.get(e.uuid)
      if (!n)
        fail('geometry_mismatch', `Missing element "${e.name}" (${e.uuid})`)
      for (const k of ['origin', 'from', 'to', 'rotation']) {
        if (e[k] && JSON.stringify(n[k]) !== JSON.stringify(e[k]))
          fail(
            'geometry_mismatch',
            `Element "${e.name}" (${e.uuid}) ${k}: expected ${JSON.stringify(e[k])}, got ${JSON.stringify(n[k])}`,
          )
      }
      if (e.type !== 'mesh' && !n.box_uv)
        for (const [side, f] of Object.entries(e.faces || {})) {
          if (
            f.uv &&
            JSON.stringify(n.faces[side]?.uv) !== JSON.stringify(f.uv)
          )
            fail(
              'uv_mismatch',
              `Element "${e.name}" (${e.uuid}) face "${side}" uv: expected ${JSON.stringify(f.uv)}, got ${JSON.stringify(n.faces[side]?.uv)}`,
            )
        }
    }
    for (const clip of m.animations || []) {
      const live = Animation.all.find((x) => x.uuid === clip.uuid)
      if (!live) fail('animation_mismatch', clip.name)
      for (const [key, track] of Object.entries(clip.animators || {})) {
        const keys = live.animators[key]?.keyframes || []
        if (
          track.keyframes?.some(
            (k) =>
              !keys.some((x) => x.channel === k.channel && x.time === k.time),
          )
        )
          fail('animation_mismatch', clip.name)
      }
    }
    tab.saved = !copy
    tab.blocksmithUndo = undoIndex
    return tab
  } catch (e) {
    const created = tab || ModelProject.all.find((t) => !prior.has(t))
    if (created && !prior.has(created)) {
      // Keep an edited staging tab as a detached unsaved copy.
      if (created === tab && editedSince(tab, undoIndex)) {
        created.saved = false
        created.save_path = ''
        e.message += ' Edits in the staging tab were kept as an unsaved copy.'
      } else await created.close(true)
    }
    throw e
  }
}
const conflictDetail =
  'The file lacks these Blockbench edits. It loads once it contains them or the user resolves the conflict in the Blocksmith panel. Saving in Blockbench writes them to the file.'
// Compares unsaved Blockbench work with a file that is about to replace it.
function compareEdits(d, next) {
  if (!d.base || !d.disk) return null
  const live = liveOutline()
  const edits = modelDiff(d.base, live)
  const missing = missingEdits(edits, live, next)
  return {
    live,
    edits,
    missing,
    // A difference the outline cannot name must never count as preserved.
    contained: isEmpty(missing) && (!isEmpty(edits) || d.live === d.baseline),
    report: () => ({
      detail: conflictDetail,
      editorChanges: reportDiff(missing),
      fileChanges: reportDiff(modelDiff(d.disk, next, d.base)),
    }),
  }
}
// The file already matches the tab, normally because the user saved it. Track
// the file as loaded and keep the tab with its undo history.
async function acceptSaved(d, c, source, next, compared, automatic) {
  const previous = d.revision
  Object.assign(d, {
    deps: c.deps,
    digest: c.digest,
    baseline: d.live,
    base: compared.live,
    disk: next,
    dirty: false,
    paused: false,
    issue: null,
    last: new Date().toISOString(),
    counts: countsOf(d.tab),
  })
  d.tab.saved = true
  for (const t of Texture.all) if (t.internal) t.saved = true
  let historyIssue
  try {
    await io('prepare', source, c.digest)
    await io(
      'accept',
      source,
      c.digest,
      snapshotInfo(automatic ? 'Auto refresh' : undefined),
    )
  } catch (e) {
    historyIssue = 'Accepted, but history was not recorded. ' + e.message
  }
  return {
    ...summary(d),
    previous,
    status: 'applied',
    changes: reportDiff(compared.edits),
    ...(historyIssue ? { historyIssue } : {}),
  }
}
const countsOf = (tab) => ({
  elements: tab.elements.length,
  textures: tab.textures.length,
  animations: tab.animations.length,
})
// Embedded textures load as unsaved, so only linked ones say anything here.
function cleanTab(tab) {
  return (
    tab.saved &&
    tab.textures.every((t) => t.saved || t.internal) &&
    !undoOf(tab)?.current_save &&
    !tab.locked &&
    !tab.EditSession
  )
}
async function sync(
  d,
  a,
  source = d?.source,
  backup = false,
  created = null,
  { edit, adopt } = {},
) {
  const automatic = a.automatic
  const ensureRunning = () => {
    checkpoint()
    if (!online || (automatic && (!d.watch || d.paused))) fail('cancelled')
  }
  ensureRunning()
  if (d) guard(d, a)
  const active = Project,
    previous = d?.revision,
    adoptIndex = adopt && undoOf(adopt)?.index
  const c = edit
    ? edit.plan
    : created
      ? await ioAt(created.workspace, 'stable', source)
      : await stable(source)
  checkpoint()
  if (Project !== active) fail('busy', 'Active tab changed')
  let state = adopt && capture(),
    compared,
    next
  if (d) {
    guard(d, a)
    if (a.watch !== undefined) {
      d.watch = a.watch
      d.paused = false
    }
    if (c.digest === d.digest && !backup) {
      d.deps = c.deps
      d.issue = null
      return { ...summary(d), status: 'unchanged' }
    }
    next = outline(JSON.parse(c.data))
    if (d.dirty && !backup) {
      if (!Undo.current_save) compared = compareEdits(d, next)
      if (!compared?.contained) {
        if (edit) fail('conflict', 'Nothing was written. ' + conflictDetail)
        d.issue = 'conflict'
        d.paused = true
        const report = compared?.report()
        await saveHistory(source, c.data, 'incoming', {
          client: actor(context?.client),
        })
        return { ...summary(d), status: 'conflict', ...report }
      }
      const rest = modelDiff(compared.live, next)
      if (!edit && isEmpty(rest) && !rest.newUuids && !busyReason())
        return acceptSaved(d, c, source, next, compared, automatic)
    }
    const blocker = busyReason()
    if (blocker) fail('busy', blocker)
    state = capture()
    if (backup)
      await saveHistory(source, compiled(), 'manual', snapshotInfo('Artist'))
  }
  next ||= outline(JSON.parse(c.data))
  // The file holds every unsaved edit, or the user chose to replace them.
  const replaceDirty = backup || !!compared
  let protection = loadProtection(c.source)
  const checkAdopted = () => {
    if (!cleanTab(adopt) || editedSince(adopt, adoptIndex))
      fail('dirty_project', 'The open tab changed. Save it and open it again.')
  }
  const tab = await stage(c.data, c.source, false, () => {
    ensureRunning()
    if (d) {
      guard(d, { revision: previous })
      if ((d.dirty && !replaceDirty) || Undo.current_save) fail('dirty_project')
      state = capture()
      protection = protectionSnapshot(protection)
      if (protection.length)
        localStorage.setItem(
          protectionKey(c.source),
          JSON.stringify(protection),
        )
    }
    if (adopt) {
      checkAdopted()
      state = capture()
    }
  })
  let committed = false,
    written = false,
    historyIssue
  const live = {}
  const checkStaged = () => {
    ensureRunning()
    if (Project !== tab) fail('busy', 'Active tab changed')
    if (Undo.current_save || !tab.saved || fingerprint() !== live.digest)
      fail('staging_edited')
    checkpoint()
  }
  try {
    checkProtection(protection)
    const lost = state ? restore(state) : []
    live.digest = fingerprint()
    const base = liveOutline()
    if (compared && !isEmpty(missingEdits(compared.edits, compared.live, base)))
      fail('conflict', 'The loaded file would lose unsaved Blockbench edits')
    const changes =
      d?.disk &&
      reportDiff(modelDiff(d.disk, next, compared?.live || d.base, base))
    if (edit) {
      // Everything Blockbench can reject has been checked. Write only now.
      checkStaged()
      await fileOp('commit_edit', source, edit.operations, {
        expected: d.digest,
        base: c.base,
        digest: c.digest,
      })
      written = true
    }
    // Store the snapshot now. It is recorded as accepted only after commit.
    try {
      await io('prepare', source, c.digest)
    } catch (e) {
      // History must not block editing. An older host has no prepare op and
      // records the revision through accept alone.
      if (e.code === 'cache_full')
        historyIssue = 'Applied, but history was not recorded. ' + e.message
      else if (e.code !== 'invalid_operation') throw e
    }
    checkStaged()
    if (d) {
      if (!d.tab.select())
        fail('busy', 'Blockbench could not focus the current project tab')
      guard(d, { revision: previous })
      if ((d.dirty && !replaceDirty) || Undo.current_save) fail('dirty_project')
      if (!tab.select())
        fail('busy', 'Blockbench could not focus the updated project tab')
    }
    if (adopt) checkAdopted()
    const replaced = d?.tab || adopt
    if (replaced) {
      const index = ModelProject.all.indexOf(replaced)
      if (!(await replaced.close(true)))
        fail('busy', 'Blockbench could not close the previous project tab')
      ModelProject.all.splice(ModelProject.all.indexOf(tab), 1)
      ModelProject.all.splice(index, 0, tab)
    }
    if (!d) d = { handle: id(), watch: a.watch || false }
    committed = true
    Object.assign(d, {
      protection,
      tab,
      source: c.source,
      deps: c.deps,
      digest: c.digest,
      baseline: live.digest,
      live: live.digest,
      base,
      disk: next,
      dirty: false,
      paused: false,
      issue: null,
      last: new Date().toISOString(),
      revision: id(),
      counts: countsOf(tab),
    })
    docs.set(d.handle, d)
    if (!active) pendingFolder = null
    if (!previous) {
      try {
        const board = await io('references', d.source)
        d.referenceVersion = board.version
        if (board.list.length) refs.set(d.handle, board.list)
      } catch (e) {
        d.referenceIssue = 'Could not load references. ' + e.message
      }
      if (current() === d) updatePanel(d)
    }
    // The tab is already replaced. A history failure must not undo that.
    if (!historyIssue)
      try {
        await io(
          'accept',
          source,
          c.digest,
          snapshotInfo(automatic ? 'Auto refresh' : undefined),
        )
      } catch (e) {
        historyIssue = 'Applied, but history was not recorded. ' + e.message
      }
    return {
      ...summary(d),
      previous,
      status: previous ? 'applied' : 'opened',
      ...(adopt ? { adopted: true } : {}),
      ...(changes ? { changes } : {}),
      lost,
      ...(historyIssue ? { historyIssue } : {}),
    }
  } catch (e) {
    // A rejected edit never reached the file, so watching can continue.
    if (d && !edit && e.code === 'protected_elements') {
      d.paused = true
      d.issue = e.message
    }
    if (written && !committed)
      throw Object.assign(
        Error(
          'The edit was written to ' +
            source +
            ' but not loaded. ' +
            e.message +
            ' Load it with bb_refresh instead of repeating the edit.',
        ),
        {
          code: 'edit_not_loaded',
          details: { path: source, cause: e.code || 'editor_error' },
        },
      )
    throw e
  } finally {
    if (!committed) {
      const focused = Project
      if (!tab.saved || editedSince(tab, tab.blocksmithUndo)) {
        tab.save_path = ''
        tab.saved = false
      } else await tab.close(true)
      if (focused === tab && active && ModelProject.all.includes(active))
        active.select()
    }
  }
}
// An older host stays alive until its last client exits.
async function fileOp(op, ...args) {
  try {
    return await io(op, ...args)
  } catch (e) {
    if (e.code === 'invalid_operation')
      fail(
        'server_outdated',
        'Restart every MCP client so the current Blocksmith server runs.',
      )
    throw e
  }
}
async function applyEdit(d, a) {
  guard(d, a)
  if (d.dirty) {
    const compared = !Undo.current_save && compareEdits(d, d.disk)
    // Only name edits. The state can also be unsaved without any difference.
    if (!compared || !compared.contained)
      throw Object.assign(Error('Nothing was written. ' + conflictDetail), {
        code: 'conflict',
        details: compared
          ? { editorChanges: reportDiff(compared.missing) }
          : {},
      })
  }
  const operations = a.operations.map((o) =>
    o.op === 'add' ? { uuid: id(), ...o } : o,
  )
  const plan = await fileOp('edit', d.source, operations, d.digest)
  const result = await sync(
    d,
    { revision: d.revision },
    d.source,
    false,
    null,
    {
      edit: { plan, operations },
    },
  )
  return {
    ...result,
    added: operations.flatMap((o, operation) =>
      o.op === 'add' ? [{ operation, uuid: o.uuid }] : [],
    ),
  }
}
// The change is already loaded, so a failed check is reported beside it.
function addReview(d, a, result) {
  if (!['applied', 'unchanged'].includes(result.status)) return result
  const issue = (e) => ({ code: e.code || 'editor_error', message: e.message })
  if (a.diagnostics)
    try {
      result.diagnostics = diagnostics(audit(d), {})
    } catch (e) {
      result.diagnosticsIssue = issue(e)
    }
  if (a.render)
    try {
      audit(d)
      const { images, ...info } = render(a.render)
      result.render = info
      result.images = images
    } catch (e) {
      result.renderIssue = issue(e)
    }
  return result
}
async function historyRequest(d, a) {
  const action = a.action || 'list'
  const entries = await io('history', d.source)
  const short = (e) => e.digest.slice(0, 12)
  if (action === 'list')
    return {
      loaded: d.digest.slice(0, 12),
      total: entries.length,
      revisions: entries.slice(0, a.limit || 50).map((e) => ({
        id: short(e),
        category: e.category,
        time: e.time,
        counts: e.counts,
        client: e.client,
        preview: !!e.preview,
      })),
    }
  const find = (value) => {
    const found = entries.filter((e) => e.digest.startsWith(value))
    if (!found.length) fail('unknown_revision', `Unknown revision: ${value}`)
    if (new Set(found.map((e) => e.digest)).size > 1)
      fail('ambiguous_target', `Revision ${value} matches several entries`)
    return found[0]
  }
  if (!a.from) fail('invalid_arguments', `Supply from for ${action}`)
  const from = find(a.from)
  if (action === 'compare') {
    if (a.destination)
      fail('invalid_arguments', 'destination applies only to restore')
    const to = a.to && find(a.to)
    const load = async (e) =>
      outline(JSON.parse(await io('recover', d.source, e.digest)))
    const before = await load(from)
    const after = to ? await load(to) : d.disk
    const shown = to || entries.find((e) => e.digest === d.digest)
    const pictures = a.pixels ? [from, shown].filter((e) => e?.preview) : []
    return {
      from: short(from),
      to: to ? short(to) : d.digest.slice(0, 12),
      changes: reportDiff(historyDiff(before, after)),
      ...(a.pixels ? { previews: pictures.map(short) } : {}),
      images: pictures.map((e) => e.preview),
    }
  }
  if (!a.destination) fail('invalid_arguments', 'Supply destination')
  if (a.to) fail('invalid_arguments', 'to applies only to compare')
  const data = await io('recover', d.source, from.digest)
  guard(d, {})
  const file = await publish(a.destination, Buffer.from(data), '.bbmodel')
  try {
    return {
      ...(await sync(null, {}, file.path)),
      restored: short(from),
    }
  } catch (e) {
    throw Object.assign(
      Error(
        `Restored ${file.path} but could not open it. ${e.message} Open it with bb_open instead of restoring again.`,
      ),
      {
        code: 'created_not_opened',
        details: { path: file.path, cause: e.code || 'editor_error' },
      },
    )
  }
}
// Takes over a saved tab that Blockbench opened itself.
async function adoptTab(tab, a, source) {
  const before = Project
  if (!cleanTab(tab))
    fail(
      'unmanaged_tab',
      'This model is already open in Blockbench with unsaved changes or an edit in progress. Save or close that tab first.',
    )
  if (!tab.select()) fail('busy', 'Blockbench could not focus the project tab')
  try {
    return await sync(null, a, source, false, null, { adopt: tab })
  } catch (e) {
    if (before !== tab && Project === tab && ModelProject.all.includes(before))
      before.select()
    throw e
  }
}
function sweep() {
  for (const [k, d] of docs)
    if (!ModelProject.all.includes(d.tab) || d.tab.save_path !== d.source) {
      docs.delete(k)
      refs.delete(k)
    }
}
async function dispatch(name, a) {
  sweep()
  if (name === 'bb_status') {
    const folders = await io('workspaces').catch((e) => {
      if (e.code !== 'invalid_operation') throw e
      // An older host can remain alive until the last client exits.
      return {
        workspace: null,
        workspaceIssue:
          'Restart Blocksmith server to verify the working directory',
      }
    })
    const active = current()
    if (active) audit(active)
    const refScope =
      active && refs.has(active.handle) ? active.handle : 'session'
    const refCount = (refs.get(refScope) || []).length
    return {
      connected: true,
      version: '0.0.1',
      blockbench: Blockbench.version,
      workspace: folders.workspace,
      ...(folders.workspaceIssue
        ? { workspaceIssue: folders.workspaceIssue }
        : {}),
      active: active?.handle,
      ...(refCount ? { references: refCount } : {}),
      tabs: [...docs.values()].map(summary),
      unmanaged: ModelProject.all.length - docs.size,
      formats: ['free', 'bedrock'],
      codecs: ['bbmodel'],
    }
  }
  if (name === 'bb_inspect' && a.section === 'reference') return reference(a)
  let d = a.project ? docs.get(a.project) : current()
  if (a.project && !d) failUnknownProject(a.project)
  if (name === 'bb_create') {
    const active = Project
    const workspace = workingDirectory()
    // Only creation can use the parent previously chosen for this model.
    const parent =
      d?.creationRoot && path.dirname(d.source) === workspace
        ? d.creationRoot
        : workspace
    const created = await ioAt(parent, 'create', a.name, a.format || 'free')
    try {
      if (active !== Project) fail('busy', 'Active tab changed')
      if (workspace !== workingDirectory())
        fail('busy', 'Working directory changed')
      const opened = await sync(null, a, created.path, false, created)
      docs.get(opened.project).creationRoot = parent
      return { ...opened, ...created }
    } catch (e) {
      // The files exist now. Report that instead of a retryable error.
      throw Object.assign(
        Error(
          'Created ' +
            created.path +
            ' but could not open it. ' +
            e.message +
            ' Open it with bb_open instead of creating it again.',
        ),
        {
          code: 'created_not_opened',
          details: { ...created, cause: e.code || 'editor_error' },
        },
      )
    }
  }
  if (name === 'bb_open') {
    if (!!a.project === !!a.path)
      fail('invalid_arguments', 'Specify path or project')
    const p = a.path ? await io('checked', a.path) : d.source
    d = [...docs.values()].find((x) => keyOf(x.source) === keyOf(p))
    const open =
      !d &&
      ModelProject.all.find(
        (x) => x.save_path && keyOf(x.save_path) === keyOf(p),
      )
    if (open) return adoptTab(open, a, p)
    if (d && !d.tab.select())
      fail('busy', 'Blockbench could not focus the project tab')
    return sync(d, a, p)
  }
  if (!d) failUnknownProject()
  if (name === 'bb_refresh') {
    if (a.watch === false) d.watch = false
    try {
      return addReview(d, a, await sync(d, a))
    } catch (e) {
      d.issue = e.message
      throw e
    }
  }
  if (name === 'bb_edit') return addReview(d, a, await applyEdit(d, a))
  guard(d, a)
  if (name === 'bb_history') {
    const result = await historyRequest(d, a)
    return { project: d.handle, revision: d.revision, ...result }
  }
  const revision = d.revision
  let result
  if (name === 'bb_instructions') result = instructionRequest(d, a)
  if (name === 'bb_inspect') result = inspect(d, a)
  if (name === 'bb_render') result = render(a)
  if (name === 'bb_export') {
    const data = compiled()
    guard(d, { revision })
    checkpoint()
    result = {
      manifest: [
        await publish(
          a.destination,
          Buffer.from(data),
          '.bbmodel',
          a.overwrite,
          a.dryRun,
        ),
      ],
    }
  }
  if (!result) fail('unknown_tool', `Unsupported tool: ${name}`)
  guard(d, { revision })
  checkpoint()
  if (result?.images && a.destination) {
    if (result.images.length !== 1)
      fail('invalid_arguments', 'Use a sheet for a single destination')
    result.manifest = [
      await publish(
        a.destination,
        Buffer.from(result.images[0], 'base64'),
        '.png',
      ),
    ]
    delete result.images
  }
  return { project: d.handle, revision, ...result }
}
function texturePng(t) {
  const url =
    typeof t.getDataURL === 'function'
      ? t.getDataURL()
      : t.canvas?.toDataURL?.('image/png') || t.source || t.img?.src || ''
  const m = /^data:image\/png;base64,([a-z0-9+/]+=*)$/i.exec(url)
  if (!m)
    fail('render_failed', `Unable to read PNG pixels for texture "${t.name}"`)
  return m[1]
}
function uvLimit(tex) {
  const w =
    (tex &&
      typeof Project.getUVWidth === 'function' &&
      Project.getUVWidth(tex)) ||
    tex?.uv_width ||
    Project.texture_width ||
    0
  const h =
    (tex &&
      typeof Project.getUVHeight === 'function' &&
      Project.getUVHeight(tex)) ||
    tex?.uv_height ||
    Project.texture_height ||
    0
  return [w, h]
}
function diagnostics(d, a) {
  let groups = [...Group.all],
    elements = [...Outliner.elements]
  if (a.target) {
    const n = unique(a.target, allNodes())
    groups = groups.filter((x) => x === n || x.isChildOf?.(n))
    elements = elements.filter((x) => x === n || x.isChildOf?.(n))
  }
  const issues = []
  if (Project.format?.id === 'bedrock') {
    const counts = new Map()
    for (const g of Group.all) counts.set(g.name, (counts.get(g.name) || 0) + 1)
    for (const g of groups) {
      if (counts.get(g.name) > 1)
        issues.push({
          code: 'duplicate_bone_name',
          uuid: g.uuid,
          name: g.name,
        })
    }
  }
  const byUuid = new Map(Texture.all.map((t) => [t.uuid, t]))
  const eps = 1e-4
  for (const e of elements) {
    const isMesh = e.type === 'mesh'
    for (const [face, f] of Object.entries(e.faces || {})) {
      if (isMesh) {
        const raw = Array.isArray(f.vertices) ? f.vertices : []
        const uniq = [...new Set(raw)]
        const pts = uniq
          .map((k) => e.vertices?.[k])
          .filter((p) => Array.isArray(p) && p.length === 3)
        let degenerate = false
        if (raw.length === 2) {
          // Blockbench represents 2-vertex mesh edges as faces.
          degenerate =
            pts.length !== 2 ||
            Math.hypot(
              pts[1][0] - pts[0][0],
              pts[1][1] - pts[0][1],
              pts[1][2] - pts[0][2],
            ) <= 1e-9
        } else if (pts.length < 3) {
          degenerate = true
        } else {
          let area2 = 0,
            maxEdgeSq = 0
          const a0 = pts[0]
          for (let i = 0; i < pts.length; i++) {
            const p = pts[i],
              q = pts[(i + 1) % pts.length]
            const dx = q[0] - p[0],
              dy = q[1] - p[1],
              dz = q[2] - p[2]
            const sq = dx * dx + dy * dy + dz * dz
            if (sq > maxEdgeSq) maxEdgeSq = sq
          }
          for (let i = 1; i + 1 < pts.length; i++) {
            const b = pts[i],
              c = pts[i + 1]
            const abx = b[0] - a0[0],
              aby = b[1] - a0[1],
              abz = b[2] - a0[2]
            const acx = c[0] - a0[0],
              acy = c[1] - a0[1],
              acz = c[2] - a0[2]
            area2 += Math.hypot(
              aby * acz - abz * acy,
              abz * acx - abx * acz,
              abx * acy - aby * acx,
            )
          }
          degenerate = maxEdgeSq <= 1e-12 || area2 <= 1e-6 * maxEdgeSq
        }
        if (degenerate)
          issues.push({
            code: 'degenerate_face',
            uuid: e.uuid,
            name: e.name,
            face,
          })
      }
      // Blockbench uses null for explicitly disabled faces.
      if (f.texture === null) continue
      let tex = null
      if (f.texture !== false && f.texture != null) {
        const index =
          typeof f.texture === 'string' && /^(0|[1-9]\d*)$/.test(f.texture)
            ? Number(f.texture)
            : f.texture
        tex =
          typeof index === 'number'
            ? Texture.all[index]
            : byUuid.get(f.texture) ||
              (typeof f.getTexture === 'function' && f.getTexture()) ||
              null
        if (!tex || typeof tex !== 'object') {
          tex = null
          issues.push({
            code: 'missing_texture',
            uuid: e.uuid,
            name: e.name,
            face,
            texture: f.texture,
          })
        }
      } else if (f.texture === false && typeof f.getTexture === 'function') {
        const resolved = f.getTexture()
        if (resolved && typeof resolved === 'object') tex = resolved
      }
      const [uvW, uvH] = uvLimit(tex)
      if (!(uvW > 0 && uvH > 0)) continue
      if (isMesh) {
        const coords = Object.values(f.uv || {})
        if (
          coords.some(
            (uv) =>
              Array.isArray(uv) &&
              uv.length >= 2 &&
              (uv[0] < -eps ||
                uv[0] > uvW + eps ||
                uv[1] < -eps ||
                uv[1] > uvH + eps),
          )
        )
          issues.push({
            code: 'uv_out_of_bounds',
            uuid: e.uuid,
            name: e.name,
            face,
            bounds: [uvW, uvH],
          })
      } else if (!e.box_uv && Array.isArray(f.uv) && f.uv.length === 4) {
        const [u1, v1, u2, v2] = f.uv
        if (
          u1 < -eps ||
          u1 > uvW + eps ||
          u2 < -eps ||
          u2 > uvW + eps ||
          v1 < -eps ||
          v1 > uvH + eps ||
          v2 < -eps ||
          v2 > uvH + eps
        )
          issues.push({
            code: 'uv_out_of_bounds',
            uuid: e.uuid,
            name: e.name,
            face,
            uv: f.uv,
            bounds: [uvW, uvH],
          })
      }
    }
  }
  const token = hash(
    JSON.stringify([d.revision, 'diagnostics', a.target, issues.length]),
  )
  const [key, start] = a.cursor?.split(':') || [token, '0']
  if (key !== token || !/^\d+$/.test(start)) fail('stale_cursor')
  const end = Number(start) + (a.limit || 50)
  return {
    issues: issues.slice(Number(start), end),
    cursor: end < issues.length ? token + ':' + end : undefined,
  }
}
function inspect(d, a) {
  const section = a.section || 'summary'
  if (section === 'summary') return summary(d)
  if (section === 'diagnostics') return diagnostics(d, a)
  if (section === 'textures' && a.pixels && !a.target)
    fail('invalid_arguments', 'Specify target when requesting texture pixels')
  let list = allNodes()
  if (section === 'selection')
    list = [...Group.multi_selected, ...Outliner.selected]
  if (section === 'textures') list = Texture.all
  if (section === 'animations') list = JSON.parse(compiled()).animations || []
  if (a.target) {
    const n = unique(a.target, list)
    list =
      section === 'hierarchy'
        ? list.filter((x) => x === n || x.isChildOf?.(n))
        : [n]
  }
  if (a.depth !== undefined)
    list = list.filter((n) => lineage(n).length <= a.depth + 1)
  const token = hash(
    JSON.stringify([
      d.revision,
      section,
      a.target,
      a.depth,
      list.map((n) => n.uuid),
    ]),
  )
  const [key, start] = a.cursor?.split(':') || [token, '0']
  if (key !== token || !/^\d+$/.test(start)) fail('stale_cursor')
  const end = Number(start) + (a.limit || 50)
  const slice = list.slice(Number(start), end)
  const items = slice.map((n) => {
    const info = {
      uuid: n.uuid,
      name: n.name,
      type: n.type || 'group',
      path: lineage(n),
    }
    if (section === 'animations') return n
    if (section === 'textures')
      return { uuid: n.uuid, name: n.name, width: n.width, height: n.height }
    if (section === 'hierarchy') return info
    if (section === 'uv')
      return {
        ...info,
        faces:
          n.faces &&
          Object.fromEntries(
            Object.entries(n.faces).map(([k, f]) => [
              k,
              { uv: f.uv, texture: f.texture, rotation: f.rotation },
            ]),
          ),
      }
    n.mesh?.updateWorldMatrix(true, false)
    return {
      ...info,
      origin: n.origin,
      rotation: n.rotation,
      from: n.from,
      to: n.to,
      world: n.mesh?.matrixWorld.toArray(),
      bounds: geometryBounds(n),
      textures: [
        ...new Set(
          Object.values(n.faces || {})
            .map((f) => f.texture)
            .filter(Boolean),
        ),
      ],
    }
  })
  return {
    items,
    cursor: end < list.length ? token + ':' + end : undefined,
    ...(section === 'textures' && a.pixels && slice[0]
      ? { images: [texturePng(slice[0])] }
      : {}),
  }
}

const directions = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
  iso: [1, 0.75, -1],
  iso_back: [-1, 0.75, 1],
}
function viewBasis(dir) {
  const z = new THREE.Vector3(...dir).normalize()
  const right = new THREE.Vector3(0, 1, 0).cross(z).normalize()
  const up = z.clone().cross(right).normalize()
  return {
    dir: z,
    right,
    up,
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  }
}
function render(a) {
  const width = a.width || 768,
    height = a.height || width
  const views = a.views || [a.camera ? 'custom' : 'iso'],
    times = a.times || [null]
  const count = views.length * times.length
  if (count * width * height > 16777216 || count > 32 || (a.camera && a.views))
    fail('invalid_arguments', 'Image budget or camera conflict')
  const part = a.target && unique(a.target, allNodes())
  const clip = a.animation
    ? unique(a.animation, Animation.all)
    : a.times && Animation.selected
  if (a.times && !clip) fail('unknown_animation')
  const saved = capture(),
    v = Preview.selected,
    r = v.renderer
  const originalSize = r.getSize(new THREE.Vector2()),
    ratio = r.getPixelRatio()
  const background = Canvas.scene.background
  const visible = Outliner.elements.map((n) => [n, n.mesh?.visible])
  const images = [],
    frames = []
  const sheet = count > 1 && a.layout !== 'separate'
  const cols = Math.ceil(Math.sqrt(count)),
    canvas = document.createElement('canvas')
  canvas.width = width * cols
  canvas.height = (height + 22) * Math.ceil(count / cols)
  const ctx = canvas.getContext('2d')
  try {
    if (clip) {
      Timeline.pause()
      Modes.options.animate.select()
      clip.select()
    }
    const nodes = Outliner.elements.filter(
      (n) => !part || n === part || n.isChildOf?.(part),
    )
    const box = new THREE.Box3()
    function pose(t) {
      if (clip) {
        Timeline.setTime(t ?? 0)
        Animator.preview()
      }
      Canvas.scene.updateMatrixWorld(true)
      if (part)
        for (const [n] of visible)
          if (n.mesh && !nodes.includes(n)) n.mesh.visible = false
    }
    const projections = new Map()
    if (!a.camera) {
      for (const view of views) {
        if (directions[view] && !projections.has(view))
          projections.set(view, viewBasis(directions[view]))
      }
    }
    for (const t of times) {
      pose(t)
      // Exclude transient child objects such as selection outlines and handles.
      for (const { mesh } of nodes) {
        if (!mesh?.visible || !mesh.geometry) continue
        eachGeometryCorner(mesh, (p) => {
          box.expandByPoint(p)
          for (const proj of projections.values()) {
            const px = p.dot(proj.right),
              py = p.dot(proj.up)
            if (px < proj.minX) proj.minX = px
            if (px > proj.maxX) proj.maxX = px
            if (py < proj.minY) proj.minY = py
            if (py > proj.maxY) proj.maxY = py
          }
        })
      }
    }
    const empty = box.isEmpty()
    const center = empty
        ? new THREE.Vector3()
        : box.getCenter(new THREE.Vector3()),
      diag = empty ? 1 : Math.max(1, box.getSize(new THREE.Vector3()).length()),
      span = Math.max(1, diag * 1.12),
      dist = diag * 2
    r.setPixelRatio(1)
    r.setSize(width, height, false)
    Canvas.scene.background = a.background
      ? new THREE.Color(a.background)
      : null
    for (const view of views)
      for (const time of times) {
        checkpoint()
        pose(time)
        const aspect = width / height
        let cam
        if (view === 'current') {
          cam = v.camera.clone()
          if (cam.isPerspectiveCamera) cam.aspect = aspect
          else {
            cam.right = cam.top * aspect
            cam.left = -cam.right
          }
        } else {
          const opt = a.camera || {}
          let h
          if (a.camera) h = opt.span || span / Math.min(1, aspect)
          else if (empty) h = 1.12 / Math.min(1, aspect)
          else {
            const proj = projections.get(view)
            const cx = center.dot(proj.right),
              cy = center.dot(proj.up)
            const pw =
              Math.max(Math.abs(proj.maxX - cx), Math.abs(proj.minX - cx)) * 2
            const ph =
              Math.max(Math.abs(proj.maxY - cy), Math.abs(proj.minY - cy)) * 2
            h = Math.max(0.01, Math.max(ph, pw / aspect) * 1.12)
          }
          const far = Math.max(100000, dist * 4)
          cam =
            opt.projection === 'perspective'
              ? new THREE.PerspectiveCamera(opt.fov || 45, aspect, 0.01, far)
              : new THREE.OrthographicCamera(
                  (-h * aspect) / 2,
                  (h * aspect) / 2,
                  h / 2,
                  -h / 2,
                  0.01,
                  far,
                )
          if (a.camera) cam.position.fromArray(opt.position)
          else
            cam.position
              .copy(center)
              .addScaledVector(projections.get(view).dir, dist)
          cam.lookAt(opt.target ? new THREE.Vector3(...opt.target) : center)
        }
        cam.updateProjectionMatrix()
        const target =
          a.camera?.target ||
          (view === 'current' ? saved.camera.target : center.toArray())
        const camera = {
          position: cam.position.toArray(),
          target,
          projection: cam.isPerspectiveCamera ? 'perspective' : 'orthographic',
          span: cam.isOrthographicCamera
            ? (cam.top - cam.bottom) / cam.zoom
            : undefined,
          fov: cam.fov,
        }
        Canvas.withoutGizmos(() => r.render(Canvas.scene, cam))
        const i = frames.length
        if (sheet) {
          const x = (i % cols) * width,
            y = Math.floor(i / cols) * (height + 22)
          ctx.drawImage(r.domElement, x, y)
          ctx.fillStyle = '#202126'
          ctx.fillRect(x, y + height, width, 22)
          ctx.fillStyle = 'white'
          ctx.font = '13px sans-serif'
          ctx.fillText(
            view + (time == null ? '' : ' ' + time + 's'),
            x + 5,
            y + height + 16,
          )
        } else images.push(r.domElement.toDataURL().split(',')[1])
        frames.push({ view, time, camera })
      }
    if (sheet) images.push(canvas.toDataURL().split(',')[1])
    if (images.some((i) => !i)) fail('render_failed')
    return {
      images,
      frames,
      bounds: empty ? null : [box.min.toArray(), box.max.toArray()],
      width: sheet ? canvas.width : width,
      height: sheet ? canvas.height : height,
    }
  } finally {
    Canvas.scene.background = background
    r.setPixelRatio(ratio)
    r.setSize(originalSize.x, originalSize.y, false)
    for (const [n, value] of visible) if (n.mesh) n.mesh.visible = value
    if (clip) restore(saved)
    v.render()
  }
}

// Session secrets live only until disconnect. Old claims require artist review.
const instructionOwners = new Map()
const instructionKey = (d) => 'blocksmith_instructions_' + hash(keyOf(d.source))
function readInstructions(d) {
  const rows = JSON.parse(localStorage.getItem(instructionKey(d)) || '[]')
  for (const row of rows) {
    if (
      row.status === 'working' &&
      instructionOwners.get(row.owner) !== row.session
    )
      row.status = 'interrupted'
  }
  return rows
}
function saveInstructions(d, rows) {
  localStorage.setItem(instructionKey(d), JSON.stringify(rows))
  if (ui.handle === d.handle) ui.instructions = rows
}
function selectedNodes() {
  return new Set([...Group.multi_selected, ...Outliner.selected])
}
function selectedTargets() {
  return Array.from(selectedNodes(), ({ uuid, name }) => ({ uuid, name }))
}
function targetLabel(targets) {
  if (!targets.length) return 'Select a group or element'
  return (
    targets[0].name + (targets.length > 1 ? ' +' + (targets.length - 1) : '')
  )
}
function updateInstructions(d) {
  try {
    const nodes = selectedNodes()
    ui.selectionLabel = nodes.size ? targetLabel([...nodes]) : ''
    const locks = new Set(ui.protection.map((r) => r.uuid))
    let covered = 0,
      inherited = false
    for (let node of nodes) {
      while (node && !locks.has(node.uuid)) node = node.parent
      if (node) {
        covered++
        if (!nodes.has(node)) inherited = true
      }
    }
    ui.selectionLock = !covered
      ? ''
      : covered < nodes.size
        ? 'Mixed'
        : inherited
          ? 'Inherited'
          : 'Protected'
    // Reload on tab changes and when a claiming session has left.
    if (
      ui.instructionHandle !== d.handle ||
      ui.instructions.some(
        (r) =>
          r.status === 'working' &&
          instructionOwners.get(r.owner) !== r.session,
      )
    ) {
      ui.instructions = readInstructions(d)
      ui.instructionHandle = d.handle
    }
  } catch (e) {
    ui.instructionError = e.message
  }
}
function instructionRequest(d, a) {
  const action = a.action || 'list'
  const rows = readInstructions(d)
  if (action === 'list' || action === 'claim') {
    const nodes = new Set(allNodes().map((n) => n.uuid))
    const pending = rows
      .filter((r) => r.status === 'pending')
      .map(({ id, text, targets }) => ({
        id,
        text,
        targets,
        missing: targets.filter((t) => !nodes.has(t.uuid)).map((t) => t.uuid),
      }))
    if (action === 'list') return { instructions: pending }
    if (pending.some((r) => a.ids?.includes(r.id) && r.missing.length))
      fail('missing_target', 'Ask the artist to reselect missing targets.')
  }
  const owner = context?.client?.id
  if (!owner) fail('session_disconnected')
  if (!a.ids?.length || new Set(a.ids).size !== a.ids.length)
    fail('invalid_arguments', 'Supply distinct instruction IDs')
  const items = rows.filter((r) => a.ids.includes(r.id))
  if (items.length !== a.ids.length) fail('unknown_instruction')
  if (action === 'claim') {
    if (items.some((r) => r.status !== 'pending'))
      fail('instruction_unavailable')
    if (!instructionOwners.has(owner)) instructionOwners.set(owner, id())
    const claim = id()
    for (const r of items)
      Object.assign(r, {
        status: 'working',
        owner,
        session: instructionOwners.get(owner),
        claim,
      })
    saveInstructions(d, rows)
    return { claim, ids: a.ids }
  }
  if (
    !['complete', 'fail'].includes(action) ||
    !a.claim ||
    (action === 'fail' && !a.reason)
  )
    fail('invalid_arguments', 'Supply claim token and a reason for failures')
  if (
    items.some(
      (r) => r.status !== 'working' || r.owner !== owner || r.claim !== a.claim,
    )
  )
    fail('invalid_claim')
  for (const r of items) {
    r.status = action === 'complete' ? 'completed' : 'failed'
    if (action === 'fail') r.reason = a.reason
    delete r.owner
    delete r.session
    delete r.claim
  }
  saveInstructions(d, rows)
  return { ids: a.ids, status: items[0].status }
}
async function instructionAction(action, item) {
  ui.instructionError = ''
  try {
    const d = current()
    if (!d || ui.handle !== d.handle || context)
      fail('busy', 'Wait for the active project to finish updating.')
    const rows = readInstructions(d)
    if (action === 'copy') {
      await navigator.clipboard.writeText(
        'Use bb_instructions for project ' +
          d.handle +
          ' to list pending instructions. Claim the listed IDs with their project revision before editing. Apply only claimed edits, preserve unrelated work, refresh and verify in Blockbench, then complete successful IDs and fail others with reasons using the claim token.',
      )
      if (ui.handle === d.handle) ui.copiedUntil = Date.now() + 1800
      return
    }
    const i = item ? rows.findIndex((r) => r.id === item.id) : -1
    const row = rows[i]
    if (item && (!row || row.status !== item.status)) fail('stale_instruction')
    if (action === 'delete') {
      if (!confirm('Delete this instruction permanently?')) return
      rows.splice(i, 1)
    } else {
      const targets = ['add', 'retarget'].includes(action)
        ? selectedTargets()
        : row.targets
      if (!targets.length)
        fail('missing_target', 'Select a group or element first.')
      const text = (
        action === 'add' ? ui.draft : action === 'edit' ? ui.editText : row.text
      ).trim()
      if (!text || text.length > 4096)
        fail('invalid_instruction', 'Enter 1 to 4096 characters.')
      const status =
        { archive: 'archived', done: 'completed', interrupt: 'interrupted' }[
          action
        ] || 'pending'
      // Fresh IDs invalidate stale lists and claims after an artist revision.
      const next = { id: id(), text, targets, status }
      if (action === 'add' || action === 'duplicate') rows.push(next)
      else rows[i] = next
    }
    saveInstructions(d, rows)
    if (action === 'add') ui.draft = ''
    ui.editId = ''
  } catch (e) {
    ui.instructionError = e.message
  }
}

const protectionKey = (source) => 'blocksmith_protection_' + hash(keyOf(source))
function loadProtection(source) {
  return JSON.parse(localStorage.getItem(protectionKey(source)) || '[]')
}

// Compare loaded nodes so defaults omitted by a writer normalize identically.
// Include ancestors' transforms without locking unrelated sibling branches.
function protectionSnapshot(roots) {
  if (!roots.length) return []
  const nodes = new Map(allNodes().map((n) => [n.uuid, n]))
  const shape = (n) => [
    n.uuid,
    n.name,
    n.type,
    n.parent?.uuid,
    n.origin,
    n.rotation,
    n.scale,
    n.from,
    n.to,
    n.inflate,
    n.stretch,
    n.rescale,
    n.visibility,
    n.export,
    n.vertices && Object.entries(n.vertices).sort(),
    n.vertices &&
      Object.values(n.faces)
        .map((f) => f.vertices)
        .sort(),
  ]
  return roots.map(({ uuid, name }) => {
    const node = nodes.get(uuid)
    if (!node) fail('protected_elements', 'Missing protected part: ' + name)
    const parts = [],
      stack = [node]
    while (stack.length) {
      const n = stack.pop()
      parts.push(shape(n))
      if (n.children) stack.push(...n.children)
    }
    parts.sort((a, b) => a[0].localeCompare(b[0]))
    for (let p = node.parent; p && typeof p === 'object'; p = p.parent)
      parts.push(shape(p))
    return {
      uuid,
      name: node.name,
      digest: hash(JSON.stringify([Format.id, parts])),
    }
  })
}
function checkProtection(roots) {
  const incoming = protectionSnapshot(roots)
  const changed = roots.filter((r, i) => r.digest !== incoming[i].digest)
  if (changed.length)
    fail(
      'protected_elements',
      'Preserve protected geometry and hierarchy: ' +
        changed.map((r) => r.name).join(', '),
    )
}
function changeProtection(action, uuid) {
  try {
    const d = current()
    const source = Project?.save_path
    if (!source || context || (d && d.source !== source)) fail('busy')
    let roots = loadProtection(source)
    if (action === 'protect') {
      if (!d) fail('unknown_project')
      const selection = new Set([...Group.multi_selected, ...Outliner.selected])
      if (!selection.size) fail('Select a group or element first')
      for (const n of selection) {
        let p = n.parent
        while (p && typeof p === 'object' && !selection.has(p)) p = p.parent
        if (!selection.has(p) && !roots.some((r) => r.uuid === n.uuid))
          roots.push({ uuid: n.uuid, name: n.name })
      }
      roots = protectionSnapshot(roots)
    } else if (action === 'all') roots = []
    else {
      const ids = new Set(uuid ? [uuid] : selectedTargets().map((t) => t.uuid))
      roots = roots.filter((r) => !ids.has(r.uuid))
    }
    localStorage.setItem(protectionKey(source), JSON.stringify(roots))
    if (d) {
      d.protection = roots
      d.revision = id()
    }
    ui.protection = roots
    ui.error = ''
  } catch (e) {
    ui.error = e.message
  }
}

const protectionActions = []
function installProtectionActions() {
  const menus = new Set([Group, Cube, Mesh].map((type) => type.prototype.menu))
  for (const [action, name, icon] of [
    ['protect', 'Protect selection from AI', 'lock'],
    ['unlock', 'Unlock selection for AI', 'lock_open'],
  ]) {
    const item = new Action('blocksmith_' + action, {
      name,
      icon,
      condition: () => !!current() && !context && selectedTargets().length > 0,
      click: () => changeProtection(action),
    })
    protectionActions.push(item)
    for (const menu of menus) menu?.addAction?.(item)
  }
}

const ui = {
  compact: false,
  instructions: [],
  protection: [],
  instructionHandle: '',
  editText: '',
  editId: '',
  draft: '',
  selectionLabel: '',
  selectionLock: '',
  copiedUntil: 0,
  instructionError: '',
  port: Number(localStorage.getItem('blocksmith_port') || 9394),
  status: 'Waiting',
  enabled: true,
  online: false,
  sessions: [],
  active: '',
  last: 0,
  busy: '',
  now: Date.now(),
  events: [],
  error: '',
  notice: '',
  workspace: null,
  watch: false,
  paused: false,
  managed: false,
  history: [],
  historyOpen: false,
  compare: [],
  handle: '',
  project: '',
  stats: [],
  revision: '',
  updated: '',
  issue: '',
  dirty: false,
  scope: 'session',
  pictures: [],
  referenceIssue: '',
  aliases: {},
  blocked: [],
  replacing: null,
}
const blocked = new Set(),
  refs = new Map()
const verbs = {
  bb_instructions: 'Checking instructions',
  bb_create: 'Creating project',
  bb_open: 'Opening project',
  bb_refresh: 'Checking files',
  bb_inspect: 'Inspecting project',
  bb_render: 'Rendering',
  bb_export: 'Exporting',
  bb_status: 'Checking status',
  bb_edit: 'Editing project',
  bb_history: 'Reading history',
}
const outcomes = {
  bb_instructions: 'Accessed instructions',
  bb_create: 'Project created',
  bb_open: 'Project opened',
  bb_refresh: 'Project refreshed',
  bb_inspect: 'Inspected project',
  bb_render: 'Rendered PNG',
  bb_export: 'Exported project',
  bb_status: 'Checked status',
  bb_edit: 'Project edited',
  bb_history: 'Read history',
}
function updateSessions(list) {
  for (const client of referenceDeliveries.keys())
    if (!list.some((c) => c.id === client)) referenceDeliveries.delete(client)
  for (const owner of instructionOwners.keys())
    if (!list.some((c) => c.id === owner)) instructionOwners.delete(owner)
  ui.sessions = list
  if (!list.some((c) => c.id === ui.active)) ui.active = list[0]?.id || ''
}
function clearSessions() {
  updateSessions([])
  ui.busy = ''
}
function sessionAccess(c) {
  if (blocked.has(c.id)) blocked.delete(c.id)
  else {
    blocked.add(c.id)
    instructionOwners.delete(c.id)
    for (const job of jobs.values())
      if (job.client?.id === c.id) job.cancelled = true
  }
  ui.blocked = [...blocked]
}
function modelText(c) {
  if (c.model) return c.model + ' (reported)'
  const alias = ui.aliases[c.id] || c.alias
  return alias ? alias + ' (label)' : 'Not reported'
}
function actor(c) {
  if (!c) return 'Unidentified client'
  const model = c.model || ui.aliases[c.id] || c.alias
  return c.name + (model ? ' / ' + model + (c.model ? '' : ' (label)') : '')
}
function relative(time) {
  if (!time) return 'No activity'
  const sec = Math.max(
    0,
    Math.floor((ui.now - new Date(time).getTime()) / 1000),
  )
  if (sec < 5) return 'Just now'
  if (sec < 60) return sec + 's ago'
  if (sec < 3600) return Math.floor(sec / 60) + 'm ago'
  if (sec < 86400) return Math.floor(sec / 3600) + 'h ago'
  return new Date(time).toLocaleDateString()
}
function logEvent(title, who = 'Artist', error = false) {
  ui.events.unshift({ title, who, time: Date.now(), error })
  ui.events.splice(30)
}
function logCall(m, r, e) {
  const status = r?.status
  let title = outcomes[m.name]
  if (status === 'unchanged') title = 'Checked project · unchanged'
  if (status === 'applied' && m.name !== 'bb_edit') title = 'Project refreshed'
  if (status === 'conflict') title = 'Edit conflict'
  if (r?.restored) title = 'Restored revision'
  if (m.name === 'bb_export' && m.args.dryRun) title = 'Checked export'
  if (e) title = verbs[m.name] + ' · ' + (e.code || 'failed')
  if (
    m.name === 'bb_status' &&
    !e &&
    ui.events[0]?.title === title &&
    ui.events[0].who === actor(m.client)
  )
    ui.events.shift()
  logEvent(title, actor(m.client), !!e || status === 'conflict')
}
function snapshotInfo(client) {
  const info = { client: client || actor(context?.client) }
  try {
    info.preview = render({ width: 240, height: 168, views: ['iso'] }).images[0]
  } catch {
    /* A missing preview must never invalidate a recoverable model. */
  }
  return info
}
function quantity(n, label) {
  return n + ' ' + label + (n === 1 ? '' : 's')
}
function updatePanel(d) {
  ui.workspace = workingDirectory()
  ui.now = Date.now()
  ui.online = online
  ui.status = online
    ? 'Connected'
    : enabled
      ? 'Waiting for server'
      : 'Disconnected'
  ui.enabled = enabled
  ui.watch = !!d?.watch
  ui.paused = !!d?.paused
  ui.managed = !!d
  const handle = d?.handle || ''
  if (ui.handle !== handle) {
    ui.handle = handle
    ui.draft = ''
    ui.copiedUntil = 0
    ui.selectionLabel = ''
    ui.instructionHandle = ''
    ui.editId = ''
    ui.instructionError = ''
    ui.instructions = []
    ui.history = []
    ui.historyOpen = false
    ui.compare = []
    ui.replacing = null
    ui.notice = ''
  }
  ui.project = Project?.name || 'No active project'
  ui.protection =
    d?.protection ||
    (Project?.save_path ? loadProtection(Project.save_path) : [])
  if (d) updateInstructions(d)
  ui.stats = Project
    ? [
        { label: 'Cubes', count: Cube.all.length },
        { label: 'Groups', count: Group.all.length },
        { label: 'Textures', count: Texture.all.length },
        { label: 'Animations', count: Animation.all.length },
      ]
    : []
  const revision = d?.revision?.slice(0, 8) || ''
  if (d && ui.historyOpen && revision !== ui.revision) {
    historyList(d).catch((e) => {
      ui.error = e.message
    })
  }
  ui.revision = revision
  ui.updated = d?.last || ''
  ui.issue = d?.issue || ''
  ui.dirty =
    !!Project &&
    (!Project.saved || Texture.all.some((t) => !t.saved) || !!d?.dirty)
  ui.referenceIssue = d?.referenceIssue || ''
  ui.scope =
    handle && (refs.has(handle) || !refs.has('session')) ? handle : 'session'
  ui.pictures = refs.get(ui.scope) || []
}
function referenceMetadata({ uuid, name, purposes, notes }) {
  return { id: uuid, label: name, purposes, notes }
}
function reference(a) {
  const d = a.project ? docs.get(a.project) : current()
  if (a.project && !d) failUnknownProject(a.project)
  if (d) guard(d, a)
  const scope = d && refs.has(d.handle) ? d.handle : 'session'
  const list = refs.get(scope) || []
  if (!list.length) fail('missing_reference')
  const item = a.target ? unique(a.target, list) : list[0]
  return {
    project: d?.handle,
    revision: d?.revision,
    scope,
    selected: item.uuid,
    references: list.map(referenceMetadata),
    images: a.pixels ? [item.data] : [],
  }
}
// A client sees each open project independently. Closed projects and replaced
// pictures can be collected without retaining their full-resolution data.
const referenceDeliveries = new Map()
const referenceAssets = new WeakMap()
async function referencePreview(pic) {
  const image = new Image()
  image.src = 'data:image/png;base64,' + pic.data
  await image.decode()
  const scale = Math.min(
    1,
    384 / Math.max(image.naturalWidth, image.naturalHeight),
  )
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png').split(',')[1]
}
async function addReferenceContext(result, client) {
  const d = docs.get(result.project || result.active)
  const key = d || refs
  const scope = d && refs.has(d.handle) ? d.handle : 'session'
  const list = refs.get(scope) || []
  let deliveries = referenceDeliveries.get(client)
  const last = deliveries?.get(key)
  if (!list.length && !last) return
  const items = list.map(referenceMetadata)
  const assets = list.map((pic) => {
    if (!referenceAssets.has(pic))
      referenceAssets.set(pic, { digest: hash(pic.data) })
    return referenceAssets.get(pic)
  })
  const version = hash(
    JSON.stringify([scope, items, assets.map((a) => a.digest)]),
  )
  const board = {
    scope,
    version,
    items,
    state: !last
      ? 'initial'
      : last.version === version
        ? 'unchanged'
        : 'changed',
    previewIds: [],
  }
  const sent = new Map()
  const images = []
  for (const [i, pic] of list.entries()) {
    const asset = assets[i]
    if (last?.sent.get(pic.uuid) !== asset.digest) {
      try {
        asset.preview ||= await referencePreview(pic)
        images.push(asset.preview)
        board.previewIds.push(pic.uuid)
      } catch {
        // A broken image should not turn an already committed open into a failure.
        ;(board.unavailable ||= []).push(pic.uuid)
        continue
      }
    }
    sent.set(pic.uuid, asset.digest)
  }
  result.referenceBoard = board
  // Reference previews come first so previewIds keeps matching their order.
  result.images = [...images, ...(result.images || [])]
  if (context?.cancelled || !client || !online) return
  if (!deliveries) referenceDeliveries.set(client, (deliveries = new WeakMap()))
  deliveries.set(key, { version, sent })
}
const referencePurposeGroups = {
  'Form and pose': [
    'Overall silhouette',
    'Proportions',
    'Shape and geometry',
    'Design details',
    'Animation and pose',
  ],
  Appearance: ['Color palette', 'Art style', 'Materials', 'Texture style'],
  Views: [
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
}
const referencePurposes = Object.values(referencePurposeGroups).flat()
async function changeReferences(key, modify) {
  ui.error = ''
  try {
    await enqueue(
      async () => {
        const d = current()
        if (key !== 'session' && d?.handle !== key)
          fail('Active project changed')
        const before = refs.get(key) || []
        const list = [...before]
        modify(list)
        if (list.length > 8) fail('Maximum eight references per scope')
        if (key !== 'session') {
          if (d.referenceIssue) fail(d.referenceIssue)
          const result = await io('references', d.source, {
            version: d.referenceVersion,
            // Metadata edits do not need to retransmit up to 64 MiB of PNGs.
            list: list.map(({ data, ...row }) =>
              before.some((p) => p.uuid === row.uuid && p.data === data)
                ? row
                : { ...row, data },
            ),
          })
          d.referenceVersion = result.version
        }
        if (list.length) refs.set(key, list)
        else refs.delete(key)
        updatePanel(current())
      },
      { deadline: Date.now() + 30000 },
    )
    return true
  } catch (e) {
    ui.error = e.message
    return false
  }
}
function updatePicture(key, uuid, fields) {
  return changeReferences(key, (list) => {
    const index = list.findIndex((p) => p.uuid === uuid)
    if (index < 0) fail('Reference removed')
    list[index] = { ...list[index], ...fields }
  })
}
async function referenceData(file) {
  const limit = 8 * 1024 * 1024
  if (file.size > limit) fail(`${file.name} exceeds 8 MiB`)
  const header = Buffer.from(await file.slice(0, 12).arrayBuffer())
  if (header.subarray(0, 4).toString('hex') === '89504e47') {
    const image = new Image()
    image.src = png(Buffer.from(await file.arrayBuffer()))
    await image.decode()
    return image.src.split(',')[1]
  }
  const signature = header.toString('latin1')
  if (!/^(?:\xff\xd8\xff|GIF8[79]a|BM|RIFF[\s\S]{4}WEBP)/.test(signature))
    fail('Choose a PNG, JPEG, WebP, GIF or BMP image')

  // Decode the first frame and keep the stored board and MCP payloads PNG-only.
  const bitmap = await createImageBitmap(file).catch(() =>
    fail(`Cannot decode ${file.name}`),
  )
  try {
    const canvas = document.createElement('canvas')
    let scale = Math.min(
      1,
      Math.sqrt(16777216 / (bitmap.width * bitmap.height)),
      16384 / Math.max(bitmap.width, bitmap.height),
    )
    while (true) {
      canvas.width = Math.max(1, Math.floor(bitmap.width * scale))
      canvas.height = Math.max(1, Math.floor(bitmap.height * scale))
      canvas
        .getContext('2d')
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      )
      if (!blob) fail(`Cannot convert ${file.name}`)
      if (blob.size <= limit)
        return Buffer.from(await blob.arrayBuffer()).toString('base64')
      scale *= Math.min(0.9, Math.sqrt(limit / blob.size))
    }
  } finally {
    bitmap.close()
  }
}
async function attach(event) {
  const files = Array.from(
    event.target.files || event.dataTransfer?.files || [],
  )
  if (event.target.type === 'file') event.target.value = ''
  const replace = event.dataTransfer ? null : ui.replacing
  ui.replacing = null
  const handle = current()?.handle
  const key = replace?.key || handle || 'session'
  ui.error = ''
  try {
    if (!files.length) return
    const incoming = []
    if (files.length > 8 || (replace && files.length > 1))
      fail('Choose up to eight images or one replacement')
    for (const file of files) {
      incoming.push({
        uuid: id(),
        name:
          file.name
            .replace(/\.(png|jpe?g|webp|gif|bmp)$/i, '')
            .slice(0, 60)
            .trim() || 'Reference',
        purposes: ['General reference'],
        notes: '',
        data: await referenceData(file),
      })
    }
    if (handle !== current()?.handle) fail('Active project changed')
    if (replace)
      return updatePicture(key, replace.id, { data: incoming[0].data })
    return changeReferences(key, (list) => list.push(...incoming))
  } catch (e) {
    ui.error = e.message
  }
}
function removePicture(pic) {
  return changeReferences(ui.scope, (list) => {
    const index = list.findIndex((p) => p.uuid === pic.uuid)
    if (index >= 0) list.splice(index, 1)
  })
}
let viewer, styles
function hideViewer() {
  viewer?.remove()
  viewer = null
}
function showPictures(images) {
  hideViewer()
  const dialog = (viewer = document.createElement('dialog'))
  dialog.className = 'blocksmith-zoom'
  const close = document.createElement('button')
  close.textContent = 'Close'
  close.onclick = hideViewer
  dialog.append(close)
  const row = document.createElement('div')
  for (const item of images) {
    const figure = document.createElement('figure'),
      img = new Image(),
      caption = document.createElement('figcaption')
    img.src = 'data:image/png;base64,' + (item.data || item.preview)
    img.onclick = () => img.classList.toggle('large')
    caption.textContent =
      item.name ||
      new Date(item.time).toLocaleString() +
        ' · ' +
        (item.client || item.category)
    figure.append(img, caption)
    row.append(figure)
  }
  dialog.append(row)
  document.body.append(dialog)
  dialog.onclose = () => dialog.remove()
  dialog.showModal()
}
function compare(item) {
  const i = ui.compare.indexOf(item)
  if (i >= 0) ui.compare.splice(i, 1)
  else ui.compare.push(item)
  if (ui.compare.length === 2) {
    showPictures(ui.compare)
    ui.compare = []
  }
}
async function historyList(d) {
  const items = await io('history', d.source)
  if (current() !== d) return
  ui.history = items
  ui.historyOpen = true
  ui.compare = []
}
async function exportCopy(d, item) {
  const folder = Blockbench.pickDirectory({
    title: 'Choose a destination within the working directory',
    startpath: workingDirectory(),
  })
  if (!folder) return
  const file = path.join(
    folder,
    path.basename(d.source, '.bbmodel') +
      '-' +
      item.digest.slice(0, 10) +
      '.bbmodel',
  )
  const bytes = await io('recover', d.source, item.digest)
  const result = await publish(file, Buffer.from(bytes), '.bbmodel')
  ui.notice = 'Exported ' + result.path
}

let watching = false
function tick() {
  if (context) return
  sweep()
  const d = current()
  updatePanel(d)
  if (!online || !d?.watch || d.paused || watching) return
  watching = true
  enqueue(
    async () => {
      if (!online || !d.watch || d.paused || current() !== d) return
      const stamp = await io('stamp', ...d.deps)
      if (d.stamp === stamp && Date.now() - d.scanned < 10000) return
      d.stamp = stamp
      d.scanned = Date.now()
      const r = await sync(d, { automatic: true })
      if (r.status !== 'unchanged')
        logEvent(
          r.status === 'applied' ? 'Project refreshed' : 'Edit conflict',
          'Auto refresh',
          r.status === 'conflict',
        )
    },
    { deadline: Date.now() + 30000 },
  )
    .catch((e) => {
      d.issue = e.message
      d.stamp = null
    })
    .finally(() => {
      watching = false
    })
}
async function action(which, index) {
  ui.error = ''
  ui.notice = ''
  const d = current()
  if (which === 'connection') {
    if (enabled) stop()
    else {
      localStorage.setItem('blocksmith_port', String(ui.port))
      enabled = true
      connect()
    }
    return
  }
  if (which === 'folder' || which === 'showFolder') {
    try {
      const tab = Project
      const folder = workingDirectory(tab)
      if (which === 'showFolder') {
        if (folder) Filesystem.showFileInFolder(folder)
        return
      }
      const selected = Blockbench.pickDirectory({
        title: 'Choose the working directory for Blocksmith',
        startpath: folder || undefined,
      })
      if (selected && tab === Project) ui.workspace = chooseDirectory(tab, selected)
    } catch (e) {
      ui.error = e.message
    }
    return
  }
  if (!d) return
  if (which === 'pause') {
    d.paused = !d.paused
    d.stamp = null
    return
  }
  if (which === 'watch') {
    d.watch = !d.watch
    d.paused = false
    d.stamp = null
    return
  }
  if (which === 'history') {
    try {
      await historyList(d)
    } catch (e) {
      ui.error = e.message
    }
    return
  }
  if (!online) {
    ui.error = 'Server offline'
    return
  }
  const selected = ui.history[index]
  await enqueue(
    async () => {
      if (d !== current()) fail('busy')
      if (which === 'snapshot') {
        audit(d)
        if (Undo.current_save) fail('busy')
        await saveHistory(
          d.source,
          compiled(),
          'snapshot',
          snapshotInfo('Artist'),
        )
        logEvent('Saved snapshot')
        await historyList(d)
        return
      }
      if (which === 'export') return exportCopy(d, selected)
      if (which === 'incoming')
        return stage((await stable(d.source)).data, d.source, true)
      if (which === 'recover') {
        const item = selected
        if (item.source !== d.source) fail('unknown_project')
        const b = await io('recover', d.source, item.digest)
        return stage(b.toString(), d.source, true)
      }
      if (
        which === 'reload' &&
        !confirm(
          'Back up this model and replace the tab with the current disk version?',
        )
      )
        return
      const result = await sync(d, {}, d.source, which === 'reload')
      logEvent(
        'Refresh \u00b7 ' + result.status,
        'Artist',
        result.status === 'conflict',
      )
      if (ui.historyOpen) await historyList(d)
    },
    { deadline: Date.now() + 30000 },
  ).catch((e) => (ui.error = e.message))
}

function makePanel() {
  styles = Blockbench.addCSS(".blocksmith-dashboard {\r\n  container-type: inline-size;\r\n  padding: 10px 12px;\r\n  overflow: auto;\r\n  overflow-wrap: anywhere;\r\n  color: var(--color-text);\r\n  font-size: 13px;\r\n  line-height: 1.45;\r\n  height: 100%;\r\n  min-height: 0;\r\n}\r\n.blocksmith-dashboard section {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 9px;\r\n  padding: 0;\r\n  border: 0;\r\n}\r\n.blocksmith-dashboard > section {\r\n  padding: 12px 0 0;\r\n}\r\n.blocksmith-dashboard section + section {\r\n  margin-top: 16px;\r\n  padding-top: 14px;\r\n  border-top: 1px solid var(--color-border);\r\n}\r\n.blocksmith-dashboard h4 {\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n  letter-spacing: normal;\r\n  text-transform: none;\r\n  color: var(--color-text);\r\n  margin: 0;\r\n}\r\n.blocksmith-dashboard details {\r\n  margin: 7px 0;\r\n}\r\n.blocksmith-dashboard summary {\r\n  cursor: pointer;\r\n  color: var(--color-accent);\r\n  padding: 3px 0;\r\n}\r\n.blocksmith-dashboard button,\r\n.blocksmith-zoom button {\r\n  padding: 3px 8px;\r\n  min-width: 0;\r\n  height: auto;\r\n  min-height: 26px;\r\n  font-size: 12px;\r\n  border-radius: 4px;\r\n  background: var(--color-button);\r\n  color: var(--color-text);\r\n  cursor: pointer;\r\n}\r\n.blocksmith-dashboard button:hover,\r\n.blocksmith-dashboard button.on,\r\n.blocksmith-zoom button:hover {\r\n  background: var(--color-accent);\r\n  color: var(--color-accent_text);\r\n}\r\n.blocksmith-dashboard button:disabled {\r\n  opacity: 0.45;\r\n}\r\n.blocksmith-dashboard input[hidden] {\r\n  display: none;\r\n}\r\n.blocksmith-dashboard textarea {\r\n  resize: vertical;\r\n  min-height: 48px;\r\n}\r\n.blocksmith-dashboard textarea,\r\n.blocksmith-dashboard input:not([hidden]) {\r\n  display: block;\r\n  width: 100%;\r\n  background: var(--color-back);\r\n  color: var(--color-text);\r\n  margin: 4px 0;\r\n  padding: 4px;\r\n}\r\n.blocksmith-row,\r\n.blocksmith-controls {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 5px;\r\n  flex-wrap: wrap;\r\n}\r\n.blocksmith-row {\r\n  justify-content: space-between;\r\n}\r\n.blocksmith-controls {\r\n  margin: 5px 0;\r\n  gap: 7px;\r\n}\r\n.blocksmith-dashboard section > .blocksmith-controls {\r\n  margin: 0;\r\n}\r\n.blocksmith-pictures:empty {\r\n  display: none;\r\n}\r\n.blocksmith-controls button {\r\n  flex: auto;\r\n}\r\n.blocksmith-grid {\r\n  display: grid;\r\n  grid-template-columns: auto 1fr;\r\n  gap: 3px 14px;\r\n  margin: 6px 0 12px;\r\n}\r\n.blocksmith-grid span,\r\n.blocksmith-meta,\r\n.blocksmith-feed small {\r\n  color: var(--color-subtle_text);\r\n  font-size: 12px;\r\n}\r\n.blocksmith-dashboard .blocksmith-connection button:first-child {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 7px;\r\n  line-height: normal;\r\n}\r\n.blocksmith-dot {\r\n  flex: none;\r\n  width: 8px;\r\n  height: 8px;\r\n  background: var(--color-subtle_text);\r\n  border-radius: 50%;\r\n}\r\n.blocksmith-dot.live {\r\n  background: #52c996;\r\n}\r\n.blocksmith-tag,\r\n.blocksmith-dashboard code {\r\n  font-size: 11px;\r\n  background: var(--color-back);\r\n  padding: 2px 6px;\r\n  border-radius: 5px;\r\n}\r\n.blocksmith-tag.working {\r\n  color: var(--color-accent);\r\n}\r\n.blocksmith-warning {\r\n  color: var(--color-warning);\r\n  font-weight: 600;\r\n}\r\n.blocksmith-card {\r\n  padding: 7px;\r\n  margin: 6px 0;\r\n  background: var(--color-back);\r\n  border-radius: 5px;\r\n}\r\n.blocksmith-dashboard img {\r\n  width: 100%;\r\n  height: 123px;\r\n  object-fit: contain;\r\n  background: var(--color-back);\r\n  border-radius: 4px;\r\n  cursor: zoom-in;\r\n}\r\n.blocksmith-pictures {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(min(265px, 100%), 1fr));\r\n  gap: 7px;\r\n}\r\n.blocksmith-pictures .blocksmith-card {\r\n  display: grid;\r\n  grid-template-columns: 24% minmax(0, 1fr);\r\n  gap: 8px;\r\n  margin: 0;\r\n}\r\n.blocksmith-pictures img { height: 72px; }\r\n.blocksmith-tags {\r\n  display: flex;\r\n  gap: 4px;\r\n  flex-wrap: wrap;\r\n  margin: 4px 0;\r\n}\r\n.blocksmith-tags span {\r\n  font-size: 11px;\r\n  background: var(--color-button);\r\n  padding: 1px 6px;\r\n  border-radius: 9px;\r\n}\r\n.blocksmith-notes {\r\n  display: -webkit-box;\r\n  -webkit-line-clamp: 2;\r\n  -webkit-box-orient: vertical;\r\n  overflow: hidden;\r\n  white-space: pre-wrap;\r\n  font-size: 12px;\r\n}\r\ndialog.blocksmith-zoom.blocksmith-editor {\r\n  box-sizing: border-box;\r\n  width: min(460px, 92vw);\r\n  min-width: 0;\r\n  height: fit-content;\r\n  padding: 18px;\r\n}\r\n.blocksmith-editor h4 {\r\n  font-size: 16px;\r\n}\r\n.blocksmith-editor .blocksmith-controls {\r\n  display: grid;\r\n  grid-template-columns: repeat(2, minmax(0, 1fr));\r\n  margin: 0;\r\n}\r\n.blocksmith-editor .blocksmith-controls button {\r\n  min-height: 30px;\r\n}\r\n.blocksmith-purpose-group {\r\n  border-top: 1px solid var(--color-border);\r\n  padding-top: 6px;\r\n}\r\n.blocksmith-purpose-group > strong {\r\n  display: block;\r\n  font-size: 12px;\r\n  color: var(--color-subtle_text);\r\n  margin-bottom: 3px;\r\n}\r\n.blocksmith-purposes {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(min(184px, 100%), 1fr));\r\n  gap: 1px 16px;\r\n}\r\n.blocksmith-editor .blocksmith-purposes label {\r\n  display: flex;\r\n  align-items: center;\r\n  min-height: 24px;\r\n  gap: 8px;\r\n  cursor: pointer;\r\n}\r\n.blocksmith-dashboard .blocksmith-purposes input[type=\"checkbox\"] {\r\n  appearance: auto;\r\n  accent-color: var(--color-accent);\r\n  min-width: 0;\r\n  width: 16px;\r\n  height: 16px;\r\n  padding: 0;\r\n  margin: 0;\r\n  flex-shrink: 0;\r\n  cursor: pointer;\r\n}\r\n.blocksmith-purposes input[type=\"checkbox\"]::before {\r\n  content: none;\r\n}\r\n.blocksmith-dashboard button.blocksmith-drop {\r\n  width: 100%;\r\n  padding: 9px;\r\n  background: transparent;\r\n  border: 1px dashed var(--color-subtle_text);\r\n}\r\n.blocksmith-feed {\r\n  max-height: none;\r\n  overflow: auto;\r\n}\r\n.blocksmith-feed .blocksmith-row {\r\n  padding: 8px 0;\r\n  border-bottom: 1px solid var(--color-border);\r\n}\r\n/* Blockbench hides native dialogs even after showModal() sets open. */\r\ndialog.blocksmith-zoom[open] {\r\n  display: block;\r\n}\r\ndialog.blocksmith-zoom {\r\n  position: fixed;\r\n  inset: 0;\r\n  margin: auto;\r\n  width: 88vw;\r\n  max-width: 96vw;\r\n  height: auto;\r\n  max-height: 94vh;\r\n  padding: 15px;\r\n  background: var(--color-ui);\r\n  color: var(--color-text);\r\n  border: 1px solid var(--color-border);\r\n  overflow: auto;\r\n}\r\n.blocksmith-zoom::backdrop {\r\n  background: #0009;\r\n}\r\n.blocksmith-zoom > div {\r\n  display: flex;\r\n  gap: 12px;\r\n}\r\n.blocksmith-zoom figure {\r\n  flex: 1;\r\n  min-width: 0;\r\n  text-align: center;\r\n  overflow: auto;\r\n  margin: 8px 0;\r\n}\r\n.blocksmith-zoom img {\r\n  display: block;\r\n  width: 100%;\r\n  max-height: 75vh;\r\n  object-fit: contain;\r\n  cursor: zoom-in;\r\n  image-rendering: pixelated;\r\n}\r\n.blocksmith-zoom img.large {\r\n  width: 200%;\r\n  max-height: none;\r\n  cursor: zoom-out;\r\n}\r\n\r\n.blocksmith-dashboard button.blocksmith-plain,\r\n.blocksmith-tabs button {\r\n  background: transparent;\r\n  padding: 3px 5px;\r\n  box-shadow: none;\r\n  border: 0;\r\n}\r\n.blocksmith-dashboard button.blocksmith-plain:hover {\r\n  background: var(--color-button);\r\n  color: var(--color-text);\r\n}\r\n.blocksmith-dashboard .material-icons {\r\n  font-size: 16px;\r\n  vertical-align: middle;\r\n}\r\n.blocksmith-dashboard .blocksmith-connection button:first-child,\r\n.blocksmith-dashboard .blocksmith-project button:first-child,\r\n.blocksmith-dashboard .blocksmith-sync button:first-child {\r\n  padding-left: 0;\r\n}\r\n.blocksmith-connection .blocksmith-meta {\r\n  margin-left: auto;\r\n}\r\n.blocksmith-project {\r\n  margin-top: 8px;\r\n  border-top: 1px solid var(--color-border);\r\n  padding-top: 10px;\r\n  flex-wrap: nowrap;\r\n}\r\n.blocksmith-stats {\r\n  display: grid;\r\n  grid-template-columns: repeat(3, 1fr) 1.25fr;\r\n  align-items: center;\r\n  padding: 8px 0;\r\n  margin: 8px 0 10px;\r\n  background: var(--color-back);\r\n  border-radius: 5px;\r\n  text-align: center;\r\n  font-size: 11px;\r\n  color: var(--color-subtle_text);\r\n}\r\n.blocksmith-stats strong {\r\n  display: block;\r\n  color: var(--color-text);\r\n  font-size: 14px;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.blocksmith-stats > div + div {\r\n  border-left: 1px solid var(--color-border);\r\n}\r\n@container (max-width: 225px) {\r\n  .blocksmith-stats {\r\n    grid-template-columns: 1fr 1fr;\r\n    row-gap: 8px;\r\n  }\r\n  .blocksmith-stats > div:nth-child(3) {\r\n    border-left: none;\r\n  }\r\n}\r\n.blocksmith-dashboard .blocksmith-project button[aria-label=\"Refresh\"] {\r\n  flex: none;\r\n  white-space: nowrap;\r\n  padding-right: 0;\r\n}\r\n.blocksmith-project button:first-child span {\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.blocksmith-dashboard .blocksmith-project button:first-child {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 5px;\r\n  font-size: 14px;\r\n  font-weight: 600;\r\n  text-align: left;\r\n  white-space: normal;\r\n}\r\n.blocksmith-switch {\r\n  display: inline-block;\r\n  width: 25px;\r\n  padding: 3px;\r\n  border-radius: 12px;\r\n  background: var(--color-button);\r\n  margin-right: 6px;\r\n  vertical-align: middle;\r\n}\r\n.blocksmith-switch::after {\r\n  content: '';\r\n  display: block;\r\n  width: 9px;\r\n  height: 9px;\r\n  background: var(--color-text);\r\n  border-radius: 50%;\r\n}\r\n[aria-checked='true'] > .blocksmith-switch {\r\n  background: var(--color-accent);\r\n}\r\n[aria-checked='true'] > .blocksmith-switch::after {\r\n  margin-left: auto;\r\n  background: var(--color-accent_text);\r\n}\r\n.blocksmith-tabs {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  border-bottom: 1px solid var(--color-border);\r\n  margin: 14px 0 16px;\r\n}\r\n.blocksmith-tabs button {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  gap: 4px;\r\n  flex: 1 0 auto;\r\n  padding: 9px 2px;\r\n  margin-bottom: -1px;\r\n  border-radius: 0;\r\n  text-decoration: none;\r\n}\r\n.blocksmith-dashboard .blocksmith-tabs button:hover {\r\n  color: var(--color-text);\r\n  background: var(--color-button);\r\n  text-decoration: none;\r\n}\r\n.blocksmith-tabs .blocksmith-tag {\r\n  padding: 1px 4px;\r\n  line-height: 1.3;\r\n}\r\n.blocksmith-dashboard .blocksmith-tabs button[aria-pressed='true'] {\r\n  color: var(--color-accent);\r\n  box-shadow: inset 0 -2px currentColor;\r\n  background: transparent;\r\n}\r\n.blocksmith-target {\r\n  flex: 1;\r\n  color: var(--color-accent);\r\n}\r\n.blocksmith-dashboard textarea {\r\n  padding: 8px;\r\n  margin: 10px 0;\r\n  border: 1px solid var(--color-border);\r\n  border-radius: 5px;\r\n}\r\n.blocksmith-dashboard button:focus-visible,\r\n.blocksmith-dashboard textarea:focus {\r\n  outline: 1px solid var(--color-accent);\r\n}\r\n.blocksmith-dashboard button.blocksmith-copy {\r\n  width: 100%;\r\n  padding: 8px;\r\n  margin: 4px 0;\r\n  font-weight: 600;\r\n}\r\n.blocksmith-center {\r\n  text-align: center;\r\n}\r\n.blocksmith-dashboard .blocksmith-empty {\r\n  margin: 16px 0 0;\r\n  padding: 14px 0 0;\r\n  text-align: center;\r\n  border-top: 1px solid var(--color-border);\r\n}\r\n.blocksmith-queue {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n  margin-top: 16px;\r\n}\r\n.blocksmith-dashboard button.blocksmith-history {\r\n  order: 1;\r\n  text-align: left;\r\n  border-top: 1px solid var(--color-border);\r\n  padding-top: 10px;\r\n}\r\n.blocksmith-past {\r\n  order: 2;\r\n}")
  return new Panel('blocksmith', {
    name: 'Blocksmith',
    icon: 'sync',
    resizable: true,
    growable: true,
    default_position: { slot: 'right_bar', height: 525 },
    component: {
      name: 'blocksmith-panel',
      data() {
        const saved = localStorage.getItem('blocksmith_tab')
        return {
          ui,
          purposeGroups: referencePurposeGroups,
          pictureDraft: null,
          tab: ['Project', 'Activity'].includes(saved) ? saved : 'Instruct',
          drawer: '',
          menu: '',
          showPast: false,
        }
      },
      computed: {
        currentTab() {
          return !ui.managed && this.tab === 'Instruct' ? 'Project' : this.tab
        },
        pendingCount() {
          return ui.instructions.filter((r) => r.status === 'pending').length
        },
        pastCount() {
          return ui.instructions.filter((r) =>
            ['completed', 'archived'].includes(r.status),
          ).length
        },
        errors() {
          return ui.events.filter((e) => e.error).length
        },
        activity() {
          const groups = []
          for (const event of ui.events) {
            const last = groups.at(-1)
            if (
              last &&
              last.title === event.title &&
              last.who === event.who &&
              last.error === event.error
            )
              last.count++
            else groups.push({ ...event, count: 1 })
          }
          return groups
        },
        instructionGroups() {
          return Object.entries({
            pending: 'Pending',
            working: 'In progress',
            interrupted: 'Interrupted',
            failed: 'Failed',
            completed: 'Completed',
            archived: 'Archived',
          })
            .map(([status, label]) => ({
              past: ['completed', 'archived'].includes(status),
              status,
              label,
              items: ui.instructions.filter((r) => r.status === status),
            }))
            .filter((g) => g.items.length)
        },
        sessionSummary() {
          const total = ui.sessions.length
          const denied = ui.sessions.filter((c) =>
            ui.blocked.includes(c.id),
          ).length
          return (
            quantity(total, 'session') +
            (denied ? ' (' + denied + ' blocked)' : '')
          )
        },
        active() {
          return ui.sessions.find((c) => c.id === ui.active) || null
        },
      },
      watch: {
        'ui.handle'() {
          this.$refs.pictureEditor?.close()
          this.pictureDraft = null
          this.menu = ''
          this.showPast = false
        },
      },
      methods: {
        switchTab(tab) {
          this.drawer = ''
          this.menu = ''
          this.tab = tab
          localStorage.setItem('blocksmith_tab', tab)
        },
        toggleDrawer(name) {
          this.drawer = this.drawer === name ? '' : name
        },
        toggleProtection() {
          const d = current()
          if (!d || d.handle !== ui.handle) return
          const previous = ui.selectionLock
          updateInstructions(d)
          if (!ui.selectionLabel || previous !== ui.selectionLock) return
          if (previous && previous !== 'Protected')
            return this.switchTab('Project')
          changeProtection(previous ? 'unlock' : 'protect')
          updateInstructions(d)
        },
        addDraft() {
          if (ui.draft.trim() && ui.selectionLabel) instructionAction('add')
        },
        instructionAction,
        changeProtection,
        targetLabel,
        action,
        attach,
        sessionAccess,
        relative,
        modelText,
        compare,
        showPictures,
        removePicture,
        editPicture(pic) {
          this.pictureDraft = {
            key: ui.scope, uuid: pic.uuid, name: pic.name, notes: pic.notes,
            selected: pic.purposes.filter(p => referencePurposes.includes(p)),
            custom: pic.purposes.filter(p => p !== 'General reference' &&
              !referencePurposes.includes(p)).join(', '),
            error: '', saving: false,
          }
          this.$refs.pictureEditor.showModal()
          this.$nextTick(() => this.$refs.pictureName?.focus())
        },
        async savePicture() {
          const draft = this.pictureDraft
          if (!draft || draft.saving) return
          const name = draft.name.trim()
          const custom = draft.custom.split(',').map(p => p.trim()).filter(Boolean)
          const purposes = [...new Set([...draft.selected, ...custom])]
          if (!name) return draft.error = 'Enter a name.'
          if (purposes.length > 24 || purposes.some(p => p.length > 60))
            return draft.error = 'Use up to 24 purposes, each at most 60 characters.'
          draft.saving = true
          const saved = await updatePicture(draft.key, draft.uuid, {
            name, notes: draft.notes.trim(),
            purposes: purposes.length ? purposes : ['General reference'],
          })
          draft.saving = false
          if (draft !== this.pictureDraft) return
          if (saved) this.$refs.pictureEditor.close()
          else draft.error = ui.error
        },
        choose(pic) {
          ui.replacing = pic ? { key: ui.scope, id: pic.uuid } : null
          this.$refs.picker.click()
        },
      },
      template: "<div class=\"blocksmith-dashboard\" @dragover.prevent @drop.prevent=\"attach\">\r\n  <div class=\"blocksmith-row blocksmith-connection\">\r\n    <button\r\n      class=\"blocksmith-plain\"\r\n      :aria-expanded=\"drawer==='sessions'\"\r\n      @click=\"toggleDrawer('sessions')\"\r\n      title=\"Sessions and connection\"\r\n    >\r\n      <i class=\"blocksmith-dot\" :class=\"{live:ui.online}\"></i>{{ui.status}}\r\n    </button>\r\n    <span class=\"blocksmith-meta\">{{ui.busy || (ui.online?'Idle':'Offline')}}</span>\r\n    <button\r\n      class=\"blocksmith-plain\"\r\n      aria-label=\"Settings\"\r\n      title=\"Settings\"\r\n      :aria-expanded=\"drawer==='settings'\"\r\n      @click=\"toggleDrawer('settings')\"\r\n    >\r\n      <i class=\"material-icons\">tune</i>\r\n    </button>\r\n  </div>\r\n  <section v-if=\"drawer==='sessions'\">\r\n    <b>{{sessionSummary}} · {{relative(ui.last)}}</b>\r\n    <div v-for=\"c in ui.sessions\" :key=\"c.id\" class=\"blocksmith-card\">\r\n      <b>{{c.name}}</b> {{c.version}} · {{c.id.slice(0,6)}}\r\n      <div>{{modelText(c)}}</div>\r\n      <input\r\n        v-if=\"!c.model\"\r\n        type=\"text\"\r\n        maxlength=\"60\"\r\n        placeholder=\"Optional model label\"\r\n        :value=\"ui.aliases[c.id] || c.alias\"\r\n        @change=\"$set(ui.aliases,c.id,$event.target.value.trim())\"\r\n      />\r\n      <button @click=\"sessionAccess(c)\">\r\n        {{ui.blocked.includes(c.id)?'Allow session':'Block session'}}\r\n      </button>\r\n    </div>\r\n    <div v-if=\"active\" class=\"blocksmith-grid\">\r\n      <span>Client</span\r\n      ><b\r\n        >{{active.name}} {{active.version}}\r\n        {{ui.blocked.includes(active.id)?'(blocked)':''}}</b\r\n      >\r\n      <span>Model</span><b>{{modelText(active)}}</b>\r\n    </div>\r\n\r\n    <button @click=\"action('connection')\">\r\n      {{ui.enabled?'Disconnect':'Connect'}}\r\n    </button>\r\n  </section>\r\n  <section v-if=\"drawer==='settings'\">\r\n    <h4>Settings</h4>\r\n    <div>Blocksmith 0.0.1 · Port {{ui.port}}</div>\r\n    <input\r\n      v-if=\"!ui.enabled\"\r\n      type=\"number\"\r\n      min=\"1024\"\r\n      max=\"65535\"\r\n      v-model.number=\"ui.port\"\r\n    />\r\n\r\n    <button @click=\"action('connection')\">\r\n      {{ui.enabled?'Disconnect':'Connect'}}\r\n    </button>\r\n  </section>\r\n  <p class=\"blocksmith-warning\" v-if=\"ui.error\">{{ui.error}}</p>\r\n  <p v-if=\"ui.notice\">{{ui.notice}}</p>\r\n  <div class=\"blocksmith-row blocksmith-project\">\r\n    <button\r\n      class=\"blocksmith-plain\"\r\n      @click=\"ui.compact=!ui.compact\"\r\n      :aria-expanded=\"!ui.compact\"\r\n      :title=\"ui.project\"\r\n    >\r\n      <span>{{ui.project}}</span> {{ui.compact?'▸':'▾'}}\r\n    </button>\r\n    <button\r\n      v-if=\"ui.managed\"\r\n      class=\"blocksmith-plain\"\r\n      aria-label=\"Refresh\"\r\n      :title=\"ui.updated ? 'Refresh · Updated ' + ui.updated : 'Refresh'\"\r\n      :disabled=\"!ui.online\"\r\n      @click=\"action('refresh')\"\r\n    >\r\n      <span class=\"blocksmith-meta\" v-if=\"ui.updated\">{{relative(ui.updated)}}</span>\r\n      <i class=\"material-icons\">refresh</i>\r\n    </button>\r\n  </div>\r\n  <div v-if=\"!ui.compact && ui.stats.length\" class=\"blocksmith-stats\">\r\n    <div v-for=\"stat in ui.stats\" :key=\"stat.label\">\r\n      <strong>{{stat.count}}</strong>\r\n      <span>{{stat.label}}</span>\r\n    </div>\r\n  </div>\r\n  <template v-if=\"ui.managed\">\r\n    <div v-show=\"!ui.compact || ui.paused\" class=\"blocksmith-row blocksmith-meta blocksmith-sync\">\r\n      <button\r\n        class=\"blocksmith-plain\"\r\n        role=\"switch\"\r\n        :aria-checked=\"ui.watch\"\r\n        @click=\"action('watch')\"\r\n      >\r\n        <i class=\"blocksmith-switch\"></i>Auto refresh\r\n      </button>\r\n      <button v-if=\"ui.watch||ui.paused\" @click=\"action('pause')\">\r\n        {{ui.paused?'Resume':'Pause'}}\r\n      </button>\r\n    </div>\r\n    <div v-if=\"ui.dirty\" class=\"blocksmith-warning\">Local edits</div>\r\n    <p v-if=\"ui.issue\" class=\"blocksmith-warning\">{{ui.issue}}</p>\r\n    <details :open=\"ui.issue==='conflict'\" v-if=\"ui.issue||ui.dirty\">\r\n      <summary>Resolve changes</summary>\r\n      <div class=\"blocksmith-controls\">\r\n        <button @click=\"ui.paused || action('pause')\">Keep my edits</button\r\n        ><button @click=\"action('incoming')\">Open incoming copy</button\r\n        ><button @click=\"action('reload')\">Back up and reload</button>\r\n      </div>\r\n    </details>\r\n  </template>\r\n  <div v-else class=\"blocksmith-meta\">\r\n    Open through Blocksmith to enable sync and history.\r\n  </div>\r\n\r\n  <div class=\"blocksmith-tabs\">\r\n    <button\r\n      v-for=\"name in ['Instruct','Project','Activity']\"\r\n      :key=\"name\"\r\n      :disabled=\"name==='Instruct'&&!ui.managed\"\r\n      :aria-pressed=\"currentTab===name\"\r\n      @click=\"switchTab(name)\"\r\n    >\r\n      {{name}}\r\n      <span class=\"blocksmith-tag\" v-if=\"name==='Instruct' && pendingCount\"\r\n        >{{pendingCount}}</span\r\n      >\r\n      <span\r\n        class=\"blocksmith-warning blocksmith-tag\"\r\n        v-if=\"name==='Activity' && errors\"\r\n        title=\"Errors in recent activity\"\r\n        >{{errors}}</span\r\n      >\r\n    </button>\r\n  </div>\r\n  <div v-if=\"currentTab==='Instruct'\" @keydown.esc=\"menu=''\">\r\n    <div class=\"blocksmith-row\">\r\n      <template v-if=\"ui.selectionLabel\">\r\n        <span class=\"blocksmith-meta\">Selected</span>\r\n        <b class=\"blocksmith-target\">{{ui.selectionLabel}}</b>\r\n      </template>\r\n      <span v-else class=\"blocksmith-meta\">Select a group or element</span>\r\n      <button\r\n        v-if=\"ui.selectionLabel\"\r\n        class=\"blocksmith-plain\"\r\n        :title=\"ui.selectionLock==='Protected'?'Unlock selection':ui.selectionLock?'Manage protection in Project':'Protect geometry and hierarchy'\"\r\n        @click=\"toggleProtection\"\r\n      >\r\n        <i class=\"material-icons\">{{ui.selectionLock?'lock':'lock_open'}}</i>\r\n        {{ui.selectionLock || 'Protect'}}\r\n      </button>\r\n    </div>\r\n    <textarea\r\n      v-model=\"ui.draft\"\r\n      maxlength=\"4096\"\r\n      rows=\"3\"\r\n      placeholder=\"Describe the change to this selection\"\r\n      aria-label=\"New instruction\"\r\n      @keydown.stop\r\n      @keydown.ctrl.enter.prevent=\"addDraft\"\r\n    ></textarea>\r\n    <div class=\"blocksmith-row\">\r\n      <span class=\"blocksmith-meta\">Ctrl+Enter to add</span>\r\n      <button\r\n        :disabled=\"!ui.draft.trim() || !ui.selectionLabel\"\r\n        @click=\"addDraft\"\r\n      >\r\n        + Add instruction\r\n      </button>\r\n    </div>\r\n    <p v-if=\"ui.instructionError\" class=\"blocksmith-warning\">\r\n      {{ui.instructionError}}\r\n    </p>\r\n    <p v-if=\"!pendingCount\" class=\"blocksmith-meta blocksmith-empty\">\r\n      No pending instructions\r\n    </p>\r\n    <div v-if=\"ui.instructions.length\" class=\"blocksmith-queue\">\r\n      <button\r\n        v-if=\"pastCount\"\r\n        class=\"blocksmith-plain blocksmith-history\"\r\n        :aria-expanded=\"showPast\"\r\n        @click=\"showPast=!showPast\"\r\n      >\r\n        {{showPast?'Hide history':'History'}} · {{pastCount}}\r\n      </button>\r\n      <template v-for=\"g in instructionGroups\">\r\n        <div\r\n          v-if=\"!g.past || showPast\"\r\n          :key=\"g.status\"\r\n          :class=\"{'blocksmith-past':g.past}\"\r\n        >\r\n          <b>{{g.label}} · {{g.items.length}}</b>\r\n          <div class=\"blocksmith-card\" v-for=\"r in g.items\" :key=\"r.id\">\r\n            <div class=\"blocksmith-row\">\r\n              <strong :title=\"r.targets.map(t=>t.name).join(', ')\"\r\n                >{{targetLabel(r.targets)}}</strong\r\n              >\r\n              <div v-if=\"r.status!=='working' && ui.editId!==r.id\">\r\n                <button\r\n                  class=\"blocksmith-plain\"\r\n                  title=\"Edit instruction\"\r\n                  aria-label=\"Edit instruction\"\r\n                  @click=\"menu='';ui.editText=r.text;ui.editId=r.id\"\r\n                >\r\n                  <i class=\"material-icons\">edit</i>\r\n                </button>\r\n                <button\r\n                  class=\"blocksmith-plain\"\r\n                  title=\"More actions\"\r\n                  aria-label=\"More actions\"\r\n                  :aria-expanded=\"menu===r.id\"\r\n                  @click=\"menu=menu===r.id?'':r.id\"\r\n                >\r\n                  •••\r\n                </button>\r\n              </div>\r\n            </div>\r\n            <template v-if=\"ui.editId===r.id && r.status!=='working'\">\r\n              <textarea\r\n                v-model=\"ui.editText\"\r\n                maxlength=\"4096\"\r\n                rows=\"3\"\r\n                @keydown.stop\r\n              ></textarea>\r\n              <button @click=\"instructionAction('edit',r)\">\r\n                Save as pending\r\n              </button>\r\n              <button @click=\"ui.editId=''\">Cancel</button>\r\n            </template>\r\n            <template v-else>\r\n              <div>{{r.text}}</div>\r\n              <div class=\"blocksmith-warning\" v-if=\"r.reason\">{{r.reason}}</div>\r\n              <div v-if=\"r.status==='interrupted'\" class=\"blocksmith-warning\">\r\n                Check the model before retrying.\r\n              </div>\r\n              <button\r\n                v-if=\"r.status==='working'\"\r\n                @click=\"instructionAction('interrupt',r)\"\r\n              >\r\n                Release for review\r\n              </button>\r\n              <div\r\n                v-else-if=\"menu===r.id\"\r\n                class=\"blocksmith-controls\"\r\n                @click=\"menu=''\"\r\n              >\r\n                <button\r\n                  v-if=\"r.status==='interrupted'\"\r\n                  @click=\"instructionAction('done',r)\"\r\n                >\r\n                  Mark complete\r\n                </button>\r\n                <button\r\n                  v-if=\"r.status!=='pending'\"\r\n                  @click=\"instructionAction('reopen',r)\"\r\n                >\r\n                  Reopen\r\n                </button>\r\n                <button\r\n                  v-if=\"r.status==='pending'\"\r\n                  @click=\"instructionAction('retarget',r)\"\r\n                >\r\n                  Use current selection\r\n                </button>\r\n                <button @click=\"instructionAction('duplicate',r)\">\r\n                  Duplicate\r\n                </button>\r\n                <button\r\n                  v-if=\"r.status!=='archived'\"\r\n                  @click=\"instructionAction('archive',r)\"\r\n                >\r\n                  Archive\r\n                </button>\r\n                <button @click=\"instructionAction('delete',r)\">Delete</button>\r\n              </div>\r\n            </template>\r\n          </div>\r\n\r\n          <template v-if=\"g.status==='pending'\">\r\n            <button class=\"on blocksmith-copy\" @click=\"instructionAction('copy')\">\r\n              <i class=\"material-icons\">content_copy</i>\r\n              {{ui.copiedUntil>ui.now?'Copied ✓':'Copy AI prompt'}}\r\n            </button>\r\n            <div class=\"blocksmith-meta blocksmith-center\">\r\n              Paste in your AI chat to start the edits.\r\n            </div>\r\n          </template>\r\n        </div>\r\n      </template>\r\n    </div>\r\n  </div>\r\n  <div v-show=\"currentTab==='Project'\">\r\n    <section v-if=\"ui.managed || ui.protection.length\">\r\n      <div class=\"blocksmith-row\">\r\n        <h4>AI protection</h4>\r\n        <span class=\"blocksmith-meta\">{{ui.protection.length}} protected</span>\r\n      </div>\r\n      <div class=\"blocksmith-meta\">\r\n        Protect geometry and hierarchy, including child parts.\r\n      </div>\r\n      <div class=\"blocksmith-controls\">\r\n        <button v-if=\"ui.managed\" @click=\"changeProtection('protect')\">\r\n          Protect selection\r\n        </button>\r\n        <button v-if=\"ui.protection.length\" @click=\"changeProtection('unlock')\">\r\n          Unlock selection\r\n        </button>\r\n        <button v-if=\"ui.protection.length\" @click=\"changeProtection('all')\">\r\n          Unlock all\r\n        </button>\r\n      </div>\r\n      <div v-for=\"part in ui.protection\" :key=\"part.uuid\" class=\"blocksmith-row\">\r\n        <span :title=\"part.uuid\">{{part.name}}</span>\r\n        <button @click=\"changeProtection('unlock',part.uuid)\">Unlock</button>\r\n      </div>\r\n    </section>\r\n    <section>\r\n      <h4>Working directory</h4>\r\n      <div class=\"blocksmith-card\" v-if=\"ui.workspace\">{{ui.workspace}}</div>\r\n      <div class=\"blocksmith-controls\">\r\n        <button @click=\"action('folder')\">\r\n          {{ui.workspace?'Change folder':'Choose folder'}}\r\n        </button>\r\n        <button v-if=\"ui.workspace\" @click=\"action('showFolder')\">Show in folder</button>\r\n      </div>\r\n    </section>\r\n    <section>\r\n      <div class=\"blocksmith-row\">\r\n        <h4>References</h4>\r\n        <span class=\"blocksmith-meta\"\r\n          >{{ui.scope==='session'?'Shared':'Project'}} ·\r\n          {{ui.pictures.length}}/8</span\r\n        >\r\n      </div>\r\n      <input\r\n        ref=\"picker\"\r\n        hidden\r\n        type=\"file\"\r\n        multiple\r\n        accept=\".png,.jpg,.jpeg,.webp,.gif,.bmp\"\r\n        @change=\"attach\"\r\n      />\r\n      <p v-if=\"ui.referenceIssue\" class=\"blocksmith-warning\">{{ui.referenceIssue}}</p>\r\n      <div class=\"blocksmith-pictures\">\r\n        <div class=\"blocksmith-card\" v-for=\"pic in ui.pictures\" :key=\"pic.uuid\">\r\n          <img\r\n            :src=\"'data:image/png;base64,'+pic.data\"\r\n            @click=\"showPictures([pic])\"\r\n            title=\"Enlarge\"\r\n          />\r\n          <div>\r\n            <strong>{{pic.name}}</strong>\r\n            <div class=\"blocksmith-tags\">\r\n              <span v-for=\"purpose in pic.purposes\" :key=\"purpose\">{{purpose}}</span>\r\n            </div>\r\n            <div v-if=\"pic.notes\" class=\"blocksmith-notes\" :title=\"pic.notes\">{{pic.notes}}</div>\r\n            <div class=\"blocksmith-controls\">\r\n              <button @click=\"editPicture(pic)\">Edit</button>\r\n              <button @click=\"choose(pic)\">Replace</button>\r\n              <button @click=\"removePicture(pic)\">Remove</button>\r\n            </div>\r\n          </div>\r\n        </div>\r\n      </div>\r\n      <dialog ref=\"pictureEditor\" class=\"blocksmith-zoom blocksmith-editor\"\r\n        aria-label=\"Edit reference\" @keydown.stop @close=\"pictureDraft=null\">\r\n        <section v-if=\"pictureDraft\">\r\n          <h4>Edit reference</h4>\r\n          <label>Name\r\n            <input ref=\"pictureName\" v-model=\"pictureDraft.name\" maxlength=\"60\" type=\"text\" />\r\n          </label>\r\n          <div class=\"blocksmith-row\">\r\n            <strong>Purposes</strong>\r\n            <span class=\"blocksmith-meta\">Select any that apply</span>\r\n          </div>\r\n          <div v-for=\"(options, group) in purposeGroups\" :key=\"group\"\r\n            role=\"group\" :aria-label=\"group\" class=\"blocksmith-purpose-group\">\r\n            <strong>{{group}}</strong>\r\n            <div class=\"blocksmith-purposes\">\r\n              <label v-for=\"purpose in options\" :key=\"purpose\">\r\n                <input type=\"checkbox\" :value=\"purpose\" v-model=\"pictureDraft.selected\" />\r\n                {{purpose}}\r\n              </label>\r\n            </div>\r\n          </div>\r\n          <label>Custom purposes\r\n            <input type=\"text\" v-model=\"pictureDraft.custom\" placeholder=\"Head design, Armor details\" />\r\n          </label>\r\n          <span class=\"blocksmith-meta\">Separate custom purposes with commas. Leave all purposes blank for General reference.</span>\r\n          <label>Notes\r\n            <textarea v-model=\"pictureDraft.notes\" maxlength=\"1000\" rows=\"3\"\r\n              placeholder=\"Use the body proportions. Ignore the wheels.\"></textarea>\r\n          </label>\r\n          <p v-if=\"pictureDraft.error\" class=\"blocksmith-warning\">{{pictureDraft.error}}</p>\r\n          <div class=\"blocksmith-controls\">\r\n            <button class=\"on\" :disabled=\"pictureDraft.saving\" @click=\"savePicture\">Save</button>\r\n            <button :disabled=\"pictureDraft.saving\" @click=\"$refs.pictureEditor.close()\">Cancel</button>\r\n          </div>\r\n        </section>\r\n      </dialog>\r\n      <button class=\"blocksmith-drop\" @click=\"choose(null)\"\r\n        title=\"PNG, JPEG, WebP, GIF or BMP · Up to 8 MiB each\">\r\n        {{ui.pictures.length?'Add images':'Drop images or choose files'}}\r\n      </button>\r\n    </section>\r\n    <section v-if=\"ui.managed\">\r\n      <div class=\"blocksmith-row\">\r\n        <h4>Revisions</h4>\r\n        <code>{{ui.revision}}</code>\r\n      </div>\r\n      <div class=\"blocksmith-controls\">\r\n        <button @click=\"ui.historyOpen?ui.historyOpen=false:action('history')\">\r\n          {{ui.historyOpen?'Hide history':'Revision history'}}\r\n        </button>\r\n        <button @click=\"action('snapshot')\" :disabled=\"!ui.online\">\r\n          Snapshot\r\n        </button>\r\n      </div>\r\n      <div v-if=\"ui.historyOpen\">\r\n        <div class=\"blocksmith-meta\" v-if=\"ui.compare.length\">\r\n          Select a second preview to compare.\r\n        </div>\r\n        <div\r\n          v-for=\"(item,i) in ui.history\"\r\n          :key=\"item.time+i\"\r\n          class=\"blocksmith-card\"\r\n        >\r\n          <img\r\n            v-if=\"item.preview\"\r\n            :src=\"'data:image/png;base64,'+item.preview\"\r\n            @click=\"showPictures([item])\"\r\n            title=\"Enlarge\"\r\n          />\r\n          <div class=\"blocksmith-row\">\r\n            <b>{{item.category}}</b\r\n            ><span :title=\"item.time\">{{relative(item.time)}}</span>\r\n          </div>\r\n          <div>{{item.client}}</div>\r\n          <div v-if=\"item.counts\" class=\"blocksmith-meta\">\r\n            {{item.counts.elements}} parts · {{item.counts.textures}} textures\r\n          </div>\r\n          <div class=\"blocksmith-controls\">\r\n            <button @click=\"action('recover',i)\">Open copy</button\r\n            ><button\r\n              v-if=\"item.preview\"\r\n              @click=\"compare(item)\"\r\n              :class=\"{on:ui.compare.includes(item)}\"\r\n            >\r\n              Compare</button\r\n            ><button @click=\"action('export',i)\">Export</button>\r\n          </div>\r\n        </div>\r\n      </div>\r\n    </section>\r\n  </div>\r\n  <div v-if=\"currentTab==='Activity'\">\r\n    <section>\r\n      <div class=\"blocksmith-row\">\r\n        <h4>Activity</h4>\r\n        <button v-if=\"ui.events.length\" @click=\"ui.events=[]\">Clear</button>\r\n      </div>\r\n      <div class=\"blocksmith-meta\" v-if=\"!ui.events.length\">No requests yet</div>\r\n      <div class=\"blocksmith-feed\">\r\n        <div v-for=\"event in activity\" :title=\"event.who\" class=\"blocksmith-row\">\r\n          <span :class=\"{'blocksmith-warning':event.error}\"\r\n            >{{event.title}}<b v-if=\"event.count>1\"> × {{event.count}}</b></span\r\n          ><small>{{relative(event.time)}}</small>\r\n        </div>\r\n      </div>\r\n    </section>\r\n  </div>\r\n</div>",
    },
  })
}

let socket,
  online = false,
  enabled = true,
  retry,
  context,
  queue = Promise.resolve(),
  timer,
  panel
const jobs = new Map()
function enqueue(fn, job) {
  const task = queue.then(async () => {
    context = job
    try {
      checkpoint()
      return await fn()
    } finally {
      context = null
    }
  })
  queue = task.catch(() => {})
  return task
}
function connect() {
  if (!enabled) return
  let key
  try {
    key = fs.readFileSync(path.join(home, 'key'), 'utf8')
  } catch {
    retry = setTimeout(connect, 1500)
    return
  }
  const sign = (s) =>
    nodeCrypto.createHmac('sha256', key).update(s).digest('hex')
  const s = (socket = new WebSocket('ws://127.0.0.1:' + ui.port))
  let verified = false
  s.onclose = () => {
    if (s !== socket) return
    clearSessions()
    online = false
    for (const resolve of requests.values())
      resolve({
        error: {
          message: 'File service disconnected',
          code: 'outcome_unknown',
        },
      })
    for (const j of jobs.values()) j.cancelled = true
    if (enabled) retry = setTimeout(connect, 1200)
  }
  s.onmessage = async (e) => {
    let m
    try {
      m = JSON.parse(e.data)
      if (!verified) {
        if (
          m.version !== 1 ||
          !m.nonce ||
          m.proof !== sign('host:' + m.nonce)
        ) {
          ui.error = 'Incompatible or unpaired server'
          return s.close()
        }
        verified = true
        return s.send(
          JSON.stringify({
            role: 'editor',
            version: 1,
            tools: Object.keys(verbs),
            proof: sign('editor:' + m.nonce),
          }),
        )
      }
      if (m.ready) {
        online = true
        ui.error = m.dashboard
          ? ''
          : 'Restart the Blocksmith MCP server for client details'
        return
      }
      if (m.sessions) return updateSessions(m.sessions)
      if (m.request) return requests.get(m.request)?.(m)
      if (m.cancel) {
        const j = jobs.get(m.cancel)
        if (j) j.cancelled = true
        return
      }
      if (!online || !m.id || !m.deadline) return
      if (blocked.has(m.client?.id))
        fail('session_disconnected', 'Session disconnected in Blockbench')
      jobs.set(m.id, m)
      const result = await enqueue(async () => {
        if (blocked.has(m.client?.id)) fail('session_disconnected')
        ui.busy = verbs[m.name] || m.name
        ui.active = m.client?.id
        ui.last = Date.now()
        try {
          // Give Vue one paint before synchronous editor work.
          await delay(16)
          checkpoint()
          const result = await dispatch(m.name, m.args)
          if (
            [
              'bb_status',
              'bb_open',
              'bb_create',
              'bb_refresh',
              'bb_edit',
            ].includes(m.name)
          )
            await addReferenceContext(result, m.client?.id)
          logCall(m, result)
          return result
        } catch (e) {
          logCall(m, null, e)
          throw e
        } finally {
          ui.busy = ''
          ui.last = Date.now()
        }
      }, m)
      if (s.readyState === 1) s.send(JSON.stringify({ id: m.id, result }))
    } catch (err) {
      const code = err.code || 'editor_error'
      if (s.readyState === 1)
        s.send(
          JSON.stringify({
            id: m?.id,
            result: {
              error: {
                code,
                message: err.message,
                // Retry only errors raised before anything changed.
                retry: ['busy', 'incomplete_write', 'timeout'].includes(code),
                ...(err.details ? { details: err.details } : {}),
              },
            },
          }),
        )
    } finally {
      if (m?.id) jobs.delete(m.id)
    }
  }
}
function stop() {
  clearSessions()
  enabled = false
  online = false
  clearTimeout(retry)
  socket?.close()
  for (const j of jobs.values()) j.cancelled = true
  for (const d of docs.values()) d.watch = false
}
Plugin.register('blocksmith', {
  title: 'Blocksmith',
  author: 'Blocksmith',
  description: 'Local project synchronization, rendering and export.',
  icon: 'sync',
  version: '0.0.1',
  min_version: '5.2.4',
  variant: 'desktop',
  onload() {
    panel = makePanel()
    installProtectionActions()
    connect()
    timer = setInterval(tick, 450)
  },
  onunload() {
    stop()
    for (const item of protectionActions.splice(0)) item.delete()
    clearInterval(timer)
    panel?.delete()
    styles?.delete()
    hideViewer()
  },
})

})();
