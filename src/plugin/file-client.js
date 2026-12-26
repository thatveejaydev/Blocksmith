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
