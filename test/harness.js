import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blocksmith-'))
export async function launch() {
  const profile = path.join(root, 'profile')
  const proc = spawn(
    process.env.BLOCKBENCH_EXE ||
      path.join(process.env.LOCALAPPDATA, 'Programs/Blockbench/Blockbench.exe'),
    ['--remote-debugging-port=0', '--user-data-dir=' + profile],
    { stdio: 'ignore' },
  )
  process.on('exit', () => {
    if (proc.pid && proc.exitCode === null)
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'])
  })
  setTimeout(() => process.exit(2), 240000).unref()
  let page
  for (let i = 0; i < 100 && !page; i++) {
    await wait(300)
    try {
      const port = parseInt(
        fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8'),
      )
      page = (
        await (await fetch('http://127.0.0.1:' + port + '/json')).json()
      ).find((t) => t.type === 'page' && t.url.includes('index.html'))
    } catch {}
  }
  if (!page) throw Error('No disposable Blockbench page at ' + profile)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r) => socket.once('open', r))
  let id = 0
  const run = (expression) =>
    new Promise((resolve, reject) => {
      const n = ++id
      function handle(m) {
        const d = JSON.parse(m)
        if (d.id !== n) return
        socket.off('message', handle)
        const e = d.result?.exceptionDetails
        if (e || d.error)
          reject(
            Error(e?.exception?.description || JSON.stringify(d.error || e)),
          )
        else resolve(d.result.result.value)
      }
      socket.on('message', handle)
      socket.send(
        JSON.stringify({
          id: n,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      )
    })
  run.escape = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      socket.send(JSON.stringify({
        id: ++id,
        method: 'Input.dispatchKeyEvent',
        params: { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      }))
    }
    await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))')
  }
  // Capture only the Blocksmith panel in this disposable profile for layout checks.
  run.capturePanel = async () => {
    const clip = await run(
      "(()=>{const r=document.querySelector('.blocksmith-dashboard').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()",
    )
    if (!clip.width || !clip.height) throw Error('Panel not visible')
    const n = ++id
    await new Promise((resolve, reject) => {
      function save(message) {
        const d = JSON.parse(message)
        if (d.id !== n) return
        socket.off('message', save)
        if (d.error) return reject(Error(d.error.message))
        fs.writeFileSync(
          path.join(root, 'dashboard.png'),
          Buffer.from(d.result.data, 'base64'),
        )
        resolve()
      }
      socket.on('message', save)
      socket.send(
        JSON.stringify({
          id: n,
          method: 'Page.captureScreenshot',
          params: { format: 'png', clip },
        }),
      )
    })
  }
  for (let i = 0; i < 60; i++) {
    if (
      await run(
        "typeof Formats!='undefined'&&!!Formats.bedrock&&!!Preview.selected",
      )
    )
      return run
    await wait(300)
  }
  throw Error('Blockbench not ready')
}
