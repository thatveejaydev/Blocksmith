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
let roots = JSON.parse(localStorage.getItem('blocksmith_roots') || '[]')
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
  checkpoint()
  if (!online) fail('disconnected')
  const request = id()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      requests.delete(request)
      reject(Error('File service timed out'))
    }, 15000)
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
        allowed: roots,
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
