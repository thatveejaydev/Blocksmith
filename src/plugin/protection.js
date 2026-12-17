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
