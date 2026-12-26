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
