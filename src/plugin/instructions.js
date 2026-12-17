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
