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
}
function updateSessions(list) {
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
  if (status === 'applied') title = 'Project refreshed'
  if (status === 'conflict') title = 'Edit conflict'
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
  ui.protection = d?.protection || (Project?.save_path ? loadProtection(Project.save_path) : [])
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
  ui.scope = handle && refs.has(handle) ? handle : 'session'
  ui.pictures = refs.get(ui.scope) || []
}
function reference(a) {
  const d = a.project ? docs.get(a.project) : current()
  if (a.project && !d) fail('unknown_project')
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
    references: list.map(({ uuid, name }) => ({ id: uuid, label: name })),
    images: a.pixels ? [item.data] : [],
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
      fail('Choose up to eight PNGs or one replacement')
    for (const file of files) {
      if (file.type !== 'image/png' || file.size > 8388608)
        fail('Choose a PNG under 8 MiB')
      const image = new Image()
      image.src = png(Buffer.from(await file.arrayBuffer()))
      await image.decode()
      incoming.push({
        uuid: id(),
        name: file.name.replace(/\.png$/i, '').slice(0, 60),
        data: image.src.split(',')[1],
      })
    }
    if (handle !== current()?.handle) fail('Active project changed')
    const list = [...(refs.get(key) || [])]
    if (replace) {
      const item = list.find((i) => i.uuid === replace.id)
      if (!item) fail('Reference removed')
      item.data = incoming[0].data
    } else list.push(...incoming)
    if (list.length > 8) fail('Maximum eight references per scope')
    refs.set(key, list)
    updatePanel(current())
  } catch (e) {
    ui.error = e.message
  }
}
function removePicture(pic) {
  const list = refs.get(ui.scope)?.filter((x) => x !== pic) || []
  if (list.length) refs.set(ui.scope, list)
  else refs.delete(ui.scope)
  updatePanel(current())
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
