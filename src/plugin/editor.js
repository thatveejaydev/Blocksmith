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
async function sync(d, a, source = d?.source, backup = false, created = null) {
  const automatic = a.automatic
  const ensureRunning = () => {
    checkpoint()
    if (!online || (automatic && (!d.watch || d.paused))) fail('cancelled')
  }
  ensureRunning()
  if (d) guard(d, a)
  const active = Project,
    previous = d?.revision
  const c = created
    ? await ioAt(created.workspace, 'stable', source)
    : await stable(source)
  checkpoint()
  if (Project !== active) fail('busy', 'Active tab changed')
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
    const blocker = busyReason()
    if (blocker) fail('busy', blocker)
    state = capture()
    if (backup)
      await saveHistory(source, compiled(), 'manual', snapshotInfo('Artist'))
  }
  let protection = loadProtection(c.source)
  const tab = await stage(c.data, c.source, false, () => {
    ensureRunning()
    if (d) {
      guard(d, { revision: previous })
      if ((d.dirty && !backup) || Undo.current_save) fail('dirty_project')
      state = capture()
      protection = protectionSnapshot(protection)
      if (protection.length)
        localStorage.setItem(
          protectionKey(c.source),
          JSON.stringify(protection),
        )
    }
  })
  let committed = false,
    historyIssue
  try {
    checkProtection(protection)
    const lost = state ? restore(state) : []
    const live = fingerprint()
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
    ensureRunning()
    if (Project !== tab) fail('busy', 'Active tab changed')
    if (Undo.current_save || !tab.saved || fingerprint() !== live)
      fail('staging_edited')
    checkpoint()
    if (d) {
      if (!d.tab.select())
        fail('busy', 'Blockbench could not focus the current project tab')
      guard(d, { revision: previous })
      if ((d.dirty && !backup) || Undo.current_save) fail('dirty_project')
      if (!tab.select())
        fail('busy', 'Blockbench could not focus the updated project tab')
    }
    if (d) {
      const index = ModelProject.all.indexOf(d.tab)
      if (!(await d.tab.close(true)))
        fail('busy', 'Blockbench could not close the previous project tab')
      ModelProject.all.splice(ModelProject.all.indexOf(tab), 1)
      ModelProject.all.splice(index, 0, tab)
    } else d = { handle: id(), watch: a.watch || false }
    committed = true
    Object.assign(d, {
      protection,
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
      lost,
      ...(historyIssue ? { historyIssue } : {}),
    }
  } catch (e) {
    if (d && e.code === 'protected_elements') {
      d.paused = true
      d.issue = e.message
    }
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
    if (
      !d &&
      ModelProject.all.some(
        (x) => x.save_path && keyOf(x.save_path) === keyOf(p),
      )
    )
      fail(
        'unmanaged_tab',
        'Close the existing tab before opening through Blocksmith',
      )
    if (d && !d.tab.select())
      fail('busy', 'Blockbench could not focus the project tab')
    return sync(d, a, p)
  }
  if (!d) failUnknownProject()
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
