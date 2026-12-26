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
