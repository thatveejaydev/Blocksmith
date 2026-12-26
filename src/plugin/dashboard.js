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
