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
function unique(name, list) {
  const a = list.filter((n) => n.uuid === name || n.name === name)
  if (a.length !== 1)
    fail(a.length ? 'ambiguous_target' : 'unknown_target', name)
  return a[0]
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
  // Entering Animate creates empty bone tracks for every unkeyed group.
  for (const clip of model.animations || [])
    for (const [key, track] of Object.entries(clip.animators || {})) {
      if (
        track.type === 'bone' &&
        !track.keyframes?.length &&
        !track.rotation_global &&
        !track.quaternion_interpolation
      )
        delete clip.animators[key]
    }
  return hash(
    JSON.stringify(model, (k, v) =>
      ['selected', 'isOpen', 'open'].includes(k) ? undefined : v,
    ),
  )
}
function audit(d) {
  if (!d || d.tab !== Project)
    fail('inactive_project', 'Focus the managed tab first')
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
  }
}
function guard(d, a) {
  audit(d)
  if (a.revision && a.revision !== d.revision) fail('stale_revision')
}
function checkpoint() {
  if (context && (context.cancelled || Date.now() > context.deadline))
    fail('cancelled')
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
  let tab
  try {
    Codecs.project.load(m, { path: source, no_file: true })
    tab = Project
    if (!tab || prior.has(tab)) fail('load_failed')
    tab.save_path = copy ? '' : source
    if (copy) tab.name += ' (recovered)'
    const undoIndex = Undo.index
    await Promise.all(Texture.all.map((t) => t.img.decode()))
    checkpoint()
    if (Project !== tab) fail('busy', 'Active tab changed')
    if (Undo.current_save || Undo.index !== undoIndex) fail('staging_edited')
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
      if (
        !n ||
        ['origin', 'from', 'to', 'rotation'].some(
          (k) => e[k] && JSON.stringify(n[k]) !== JSON.stringify(e[k]),
        )
      )
        fail('geometry_mismatch', e.name)
      if (e.type !== 'mesh' && !n.box_uv)
        for (const [side, f] of Object.entries(e.faces || {})) {
          if (
            f.uv &&
            JSON.stringify(n.faces[side]?.uv) !== JSON.stringify(f.uv)
          )
            fail('uv_mismatch', e.name)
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
    return tab
  } catch (e) {
    const created = tab || ModelProject.all.find((t) => !prior.has(t))
    if (created && !prior.has(created)) {
      if (e.code === 'staging_edited') {
        created.saved = false
        created.save_path = ''
      } else await created.close(true)
    }
    throw e
  }
}
async function sync(d, a, source = d?.source, backup = false) {
  const automatic = a.automatic
  const ensureRunning = () => {
    checkpoint()
    if (!online || (automatic && (!d.watch || d.paused))) fail('cancelled')
  }
  ensureRunning()
  if (d) guard(d, a)
  const active = Project,
    previous = d?.revision
  const c = await stable(source)
  checkpoint()
  if (Project !== active) fail('busy')
  let state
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
    if (d.dirty && !backup) {
      d.issue = 'conflict'
      d.paused = true
      await saveHistory(source, c.data, 'incoming', {
        client: actor(context?.client),
      })
      return { ...summary(d), status: 'conflict' }
    }
    if (Undo.current_save || Project.locked || Project.EditSession) fail('busy')
    state = capture()
    if (backup)
      await saveHistory(source, compiled(), 'manual', snapshotInfo('Artist'))
  }
  const tab = await stage(c.data, c.source, false, () => {
    ensureRunning()
    if (d) {
      guard(d, { revision: previous })
      if ((d.dirty && !backup) || Undo.current_save) fail('dirty_project')
      state = capture()
    }
  })
  let committed = false
  try {
    const lost = state ? restore(state) : []
    const live = fingerprint()
    await io(
      'accept',
      source,
      c.digest,
      snapshotInfo(automatic ? 'Auto refresh' : undefined),
    )
    ensureRunning()
    if (Project !== tab) fail('busy')
    if (Undo.current_save || !tab.saved || fingerprint() !== live)
      fail('staging_edited')
    checkpoint()
    if (d) {
      if (!d.tab.select()) fail('busy')
      guard(d, { revision: previous })
      if ((d.dirty && !backup) || Undo.current_save) fail('dirty_project')
      if (!tab.select()) fail('busy')
    }
    if (d) {
      const index = ModelProject.all.indexOf(d.tab)
      if (!(await d.tab.close(true))) fail('busy')
      ModelProject.all.splice(ModelProject.all.indexOf(tab), 1)
      ModelProject.all.splice(index, 0, tab)
    } else d = { handle: id(), watch: a.watch || false }
    committed = true
    Object.assign(d, {
      tab,
      source: c.source,
      deps: c.deps,
      digest: c.digest,
      baseline: live,
      live,
      dirty: false,
      paused: false,
      issue: null,
      last: new Date().toISOString(),
      revision: id(),
      counts: {
        elements: tab.elements.length,
        textures: tab.textures.length,
        animations: tab.animations.length,
      },
    })
    docs.set(d.handle, d)
    return {
      ...summary(d),
      previous,
      status: previous ? 'applied' : 'opened',
      lost,
    }
  } finally {
    if (!committed) {
      const focused = Project
      if (!tab.saved || (tab === Project && Undo.current_save)) {
        tab.save_path = ''
        tab.saved = false
      } else await tab.close(true)
      if (focused === tab && active && ModelProject.all.includes(active))
        active.select()
    }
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
      // A 0.2.0 host can remain alive until the last client exits.
      return {
        workspace: null,
        allowedFolders: [...roots],
        workspaceIssue: 'Restart Lite server to verify folders',
      }
    })
    if (current()) audit(current())
    return {
      connected: true,
      version: '0.2.1',
      blockbench: Blockbench.version,
      ...folders,
      active: current()?.handle,
      tabs: [...docs.values()].map(summary),
      unmanaged: ModelProject.all.length - docs.size,
      formats: ['free', 'bedrock'],
      codecs: ['bbmodel'],
    }
  }
  if (name === 'bb_inspect' && a.section === 'reference') return reference(a)
  let d = a.project ? docs.get(a.project) : current()
  if (a.project && !d) fail('unknown_project')
  if (name === 'bb_open') {
    if (!!a.project === !!a.path)
      fail('invalid_arguments', 'Specify path or project')
    const p = a.path ? await io('checked', a.path) : d.source
    d = [...docs.values()].find((x) => keyOf(x.source) === keyOf(p))
    if (
      !d &&
      ModelProject.all.some(
        (x) => x.save_path && keyOf(x.save_path) === keyOf(p),
      )
    )
      fail(
        'unmanaged_tab',
        'Close the existing tab before opening through Lite',
      )
    if (d && !d.tab.select()) fail('busy')
    return sync(d, a, p)
  }
  if (!d) fail('unknown_project')
  if (name === 'bb_refresh') {
    if (a.watch === false) d.watch = false
    try {
      return await sync(d, a)
    } catch (e) {
      d.issue = e.message
      throw e
    }
  }
  guard(d, a)
  const revision = d.revision
  let result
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
function inspect(d, a) {
  const section = a.section || 'summary'
  if (section === 'summary') return summary(d)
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
  const items = list.slice(Number(start), end).map((n) => {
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
    n.mesh?.updateWorldMatrix(true, true)
    const box = n.mesh && new THREE.Box3().setFromObject(n.mesh)
    return {
      ...info,
      origin: n.origin,
      rotation: n.rotation,
      from: n.from,
      to: n.to,
      world: n.mesh?.matrixWorld.toArray(),
      bounds:
        box && !box.isEmpty() ? [box.min.toArray(), box.max.toArray()] : null,
      textures: [
        ...new Set(
          Object.values(n.faces || {})
            .map((f) => f.texture)
            .filter(Boolean),
        ),
      ],
    }
  })
  return { items, cursor: end < list.length ? token + ':' + end : undefined }
}
