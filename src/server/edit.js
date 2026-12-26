// Applies structured operations to parsed .bbmodel JSON without touching disk.
const forbidden = ['__proto__', 'constructor', 'prototype']
const structural = [
  'meta',
  'elements',
  'groups',
  'outliner',
  'textures',
  'animations',
]
function fail(message) {
  throw Object.assign(Error(message), { code: 'invalid_edit' })
}
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
// Objects merge, everything else replaces. Null is a value, not a deletion.
function merge(target, data) {
  for (const [key, value] of Object.entries(data)) {
    if (forbidden.includes(key)) fail(`Disallowed key "${key}"`)
    if (isObject(value)) {
      if (!isObject(target[key])) target[key] = {}
      merge(target[key], value)
    } else target[key] = value
  }
  return target
}
function removeFields(record, paths, locked) {
  for (const field of paths) {
    const parts = field.split('.')
    if (locked.includes(parts[0])) fail(`Field "${field}" cannot be removed`)
    let owner = record
    for (const part of parts.slice(0, -1))
      owner =
        isObject(owner) && Object.hasOwn(owner, part) ? owner[part] : undefined
    if (!isObject(owner) || !Object.hasOwn(owner, parts.at(-1)))
      fail(`Field "${field}" does not exist`)
    delete owner[parts.at(-1)]
  }
}
const uuidOf = (entry) => (typeof entry === 'string' ? entry : entry?.uuid)
function* walk(list, parent = null) {
  for (const entry of list) {
    yield { entry, list, parent }
    if (isObject(entry)) yield* walk((entry.children ||= []), entry)
  }
}
export function applyOperations(model, operations) {
  if (!Array.isArray(model.elements)) fail('Expected top-level elements array')
  for (const key of ['outliner', 'textures', 'animations'])
    if (model[key] !== undefined && !Array.isArray(model[key]))
      fail(`Expected ${key} to be an array`)
  model.outliner ||= []
  const nodes = () => [...walk(model.outliner)]
  const groupNodes = () => nodes().filter((n) => isObject(n.entry))
  // Format 5.0 keeps group records in groups. Older files keep them inline.
  const separate = () =>
    Array.isArray(model.groups) ||
    (parseInt(model.meta?.format_version) >= 5 &&
      groupNodes().every((n) => n.entry.name === undefined))
  function records() {
    const listed = model.groups || []
    const known = new Set(listed.map((g) => g.uuid))
    return [
      ...model.elements.map((record) => ({ kind: 'element', record })),
      ...listed.map((record) => ({ kind: 'group', record })),
      ...groupNodes()
        .filter((n) => !known.has(n.entry.uuid))
        .map((n) => ({ kind: 'group', record: n.entry })),
      ...(model.textures || []).map((record) => ({ kind: 'texture', record })),
      ...(model.animations || []).map((record) => ({
        kind: 'animation',
        record,
      })),
    ]
  }
  function resolve(target) {
    if (!target) fail('Supply target')
    const all = records()
    let found = all.filter((r) => r.record.uuid === target)
    if (!found.length) found = all.filter((r) => r.record.name === target)
    if (found.length === 1) return found[0]
    if (!found.length) fail(`Unknown target: ${target}`)
    fail(
      `Ambiguous target "${target}" matched ${found.length} items: ` +
        found
          .slice(0, 5)
          .map((r) => `${r.record.uuid} (${r.kind})`)
          .join(', '),
    )
  }
  // Validates the destination before anything is detached.
  function destination(parent, moving) {
    if (parent === undefined || parent === 'root') return model.outliner
    const { kind, record } = resolve(parent)
    if (kind !== 'group') fail(`Parent "${parent}" is not a group`)
    const at = groupNodes().find((n) => n.entry.uuid === record.uuid)
    if (!at) fail(`Group "${parent}" is missing from the outliner`)
    if (
      moving &&
      (moving === at.entry ||
        [...walk(moving.children)].some((n) => n.entry === at.entry))
    )
      fail('A group cannot be moved into itself or its descendants')
    return at.entry.children
  }
  function insert(list, entry, index = list.length) {
    if (index > list.length)
      fail(`Index ${index} is past the end of the ${list.length} children`)
    list.splice(index, 0, entry)
  }
  const data = (op, reserved) => {
    if (op.data === undefined) return {}
    for (const key of reserved)
      if (Object.hasOwn(op.data, key))
        fail(`Field "${key}" cannot be set through data`)
    return op.data
  }
  const actions = {
    add(op) {
      const { kind, uuid } = op
      if (!kind) fail('Supply kind')
      if (records().some((r) => r.record.uuid === uuid))
        fail(`UUID already in use: ${uuid}`)
      const fields = data(op, ['uuid', 'children', 'parent', 'type'])
      if (kind === 'texture' || kind === 'animation') {
        if (op.parent !== undefined || op.index !== undefined)
          fail(`A ${kind} has no parent or index`)
        ;(model[kind + 's'] ||= []).push(merge({ uuid }, fields))
        return
      }
      const list = destination(op.parent)
      if (kind === 'group') {
        if (separate()) {
          insert(list, { uuid, children: [] }, op.index)
          ;(model.groups ||= []).push(merge({ uuid }, fields))
        } else insert(list, merge({ uuid, children: [] }, fields), op.index)
        return
      }
      insert(list, uuid, op.index)
      model.elements.push(merge({ uuid, type: kind }, fields))
    },
    update(op) {
      const { record } = resolve(op.target)
      const reserved = ['uuid', 'children', 'parent']
      if (!op.data && !op.remove) fail('Supply data or remove')
      merge(record, data(op, reserved))
      removeFields(record, op.remove || [], reserved)
    },
    move(op) {
      const { kind, record } = resolve(op.target)
      if (!['element', 'group'].includes(kind)) fail(`A ${kind} cannot move`)
      if (op.parent === undefined) fail('Supply parent, or root')
      const at = nodes().find((n) => uuidOf(n.entry) === record.uuid)
      const list = destination(op.parent, kind === 'group' ? at?.entry : null)
      if (at) at.list.splice(at.list.indexOf(at.entry), 1)
      insert(list, at ? at.entry : record.uuid, op.index)
    },
    delete(op) {
      const { kind, record } = resolve(op.target)
      if (kind === 'texture')
        fail('Deleting a texture would shift the face texture indices')
      if (kind === 'animation') {
        model.animations.splice(model.animations.indexOf(record), 1)
        return
      }
      const at = nodes().find((n) => uuidOf(n.entry) === record.uuid)
      const gone = new Set([record.uuid])
      if (at) {
        if (isObject(at.entry))
          for (const n of walk(at.entry.children)) gone.add(uuidOf(n.entry))
        at.list.splice(at.list.indexOf(at.entry), 1)
      }
      model.elements = model.elements.filter((e) => !gone.has(e.uuid))
      if (model.groups)
        model.groups = model.groups.filter((g) => !gone.has(g.uuid))
    },
    project(op) {
      if (!op.data && !op.remove) fail('Supply data or remove')
      merge(model, data(op, structural))
      removeFields(model, op.remove || [], structural)
    },
  }
  const allowed = {
    add: ['kind', 'uuid', 'parent', 'index', 'data'],
    update: ['target', 'data', 'remove'],
    move: ['target', 'parent', 'index'],
    delete: ['target'],
    project: ['data', 'remove'],
  }
  for (const [i, op] of operations.entries())
    try {
      if (!Object.hasOwn(allowed, op.op)) fail(`Unknown op "${op.op}"`)
      const extra = Object.keys(op).find(
        (k) => k !== 'op' && op[k] !== undefined && !allowed[op.op].includes(k),
      )
      if (extra) fail(`"${extra}" does not apply to ${op.op}`)
      actions[op.op](op)
    } catch (e) {
      e.message = `operations[${i}]: ${e.message}`
      e.details = { operation: i }
      throw e
    }
  return model
}
// Keep the file's own indentation so unrelated lines stay comparable.
export function serialize(model, raw) {
  const indent = /^\uFEFF?\s*\{\r?\n([ \t]+)"/.exec(raw)?.[1]
  return JSON.stringify(model, null, indent)
}
