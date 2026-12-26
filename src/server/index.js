#!/usr/bin/env node
import { fileRequest } from './files.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js'
import { definitions, validate, readOnly } from './tools.js'
import { formatReference } from './format.js'
import { WebSocketServer, WebSocket } from 'ws'
import { randomUUID, createHmac, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const port = Number(process.env.BLOCKSMITH_PORT || 9394),
  host = '127.0.0.1',
  timeout = Number(process.env.BLOCKSMITH_TIMEOUT_MS) || 30000
const home = path.join(os.homedir(), '.blocksmith')
fs.mkdirSync(home, { recursive: true, mode: 0o700 })
const file = path.join(home, 'key')
try {
  fs.writeFileSync(file, randomBytes(32).toString('hex'), {
    flag: 'wx',
    mode: 0o600,
  })
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}
const key = fs.readFileSync(file, 'utf8')
if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid Blocksmith pairing file')
const sign = (s) => createHmac('sha256', key).update(s).digest('hex')
const error = (code, message = code) => ({
  error: {
    code,
    message,
    retry: ['disconnected', 'busy', 'timeout'].includes(code),
  },
})
function formatValidationError(err) {
  if (Array.isArray(err?.issues) && err.issues.length) {
    const summary = err.issues
      .slice(0, 3)
      .map((i) => (i.path?.length ? i.path.join('.') + ': ' : '') + i.message)
      .join('; ')
    return err.issues.length > 3
      ? `${summary} (+${err.issues.length - 3} more)`
      : summary
  }
  return err?.message || 'invalid_arguments'
}
let listener,
  peer,
  editor,
  reason = 'disconnected',
  stopping = false
const pending = new Map()
// Tools the plugin must announce because older versions lack them.
const pluginTools = ['bb_edit', 'bb_history']
const send = (s, m) => {
  if (s?.readyState === 1) s.send(JSON.stringify(m))
}
// One authenticated stdio transport is one session, even when clients share names.
const identity = randomUUID()
const peers = new Map()
const label = (value) =>
  typeof value === 'string' ? value.trim().slice(0, 80) : ''
let own
function announce() {
  if (peer) {
    if (peer.dashboard && own) send(peer, { identify: own })
    return
  }
  send(editor, { sessions: [own, ...peers.values()].filter(Boolean) })
}
function updateIdentity(model) {
  const info = server.getClientVersion()
  if (!info) return
  const next = {
    id: identity,
    name: label(info.title) || label(info.name) || 'Unknown client',
    version: label(info.version),
    model:
      label(model) ||
      own?.model ||
      label(
        server.getClientCapabilities()?.experimental?.['blocksmith']?.model,
      ),
    alias: label(process.env.BLOCKSMITH_MODEL_LABEL),
  }
  if (JSON.stringify(next) !== JSON.stringify(own)) {
    own = next
    announce()
  }
}
// A lost or late answer leaves a change uncertain, but a read can simply repeat.
function lost(safe, code) {
  if (!safe)
    return error(
      'outcome_unknown',
      'Request interrupted. Inspect state before retrying.',
    )
  return code === 'timeout'
    ? error(
        'timeout',
        'Blockbench did not answer in time. This call changes nothing and is safe to retry.',
      )
    : error(
        'disconnected',
        'Connection lost. This call changes nothing and is safe to retry.',
      )
}
function failAll(code) {
  for (const p of [...pending.values()])
    p.finish(code === 'disconnected' ? error(code) : lost(p.safe, code))
}
function route(req, done, signal) {
  const dest = peer || editor
  if (!dest)
    return done(
      req.name === 'bb_status'
        ? { connected: false, version: '0.0.1', reason }
        : error(reason),
    )
  // An older plugin would answer an unknown tool with an empty success.
  if (
    dest === editor &&
    pluginTools.includes(req.name) &&
    !editor.tools.includes(req.name)
  )
    return done(
      error(
        'plugin_outdated',
        'The loaded Blockbench plugin does not support ' +
          req.name +
          '. Reload dist/blocksmith.js in Blockbench.',
      ),
    )
  const id = randomUUID(),
    deadline = Date.now() + timeout,
    safe = readOnly(req.name, req.args)
  const abort = (code) => {
    send(dest, { cancel: id })
    finish(lost(safe, code))
  }
  const timer = setTimeout(abort, timeout, 'timeout')
  const cancel = () => abort('cancelled')
  function finish(result) {
    if (!pending.has(id)) return
    clearTimeout(timer)
    pending.delete(id)
    signal?.removeEventListener('abort', cancel)
    done(result)
  }
  pending.set(id, { finish, safe })
  signal?.addEventListener('abort', cancel, { once: true })
  send(dest, { ...req, id, deadline })
}
function hostConnection(s, req) {
  if (
    req.headers.origin &&
    req.headers.origin !== 'file://' &&
    req.headers.origin !== 'null'
  )
    return s.terminate()
  const nonce = randomUUID(),
    timer = setTimeout(() => s.terminate(), 4000)
  let role
  const jobs = new Map()
  s.on('error', () => s.terminate())
  s.on('close', () => {
    clearTimeout(timer)
    if (peers.delete(s)) announce()
    if (s === editor) {
      editor = null
      failAll('outcome_unknown')
    }
    for (const c of jobs.values()) c.abort()
  })
  send(s, { nonce, proof: sign('host:' + nonce), version: 1 })
  s.on('message', (raw) => {
    try {
      const m = JSON.parse(raw)
      if (!role) {
        if (
          !['editor', 'peer'].includes(m.role) ||
          m.proof !== sign(m.role + ':' + nonce) ||
          m.version !== 1
        )
          return s.terminate()
        if (m.role === 'editor') {
          if (editor) return s.terminate()
          s.tools = Array.isArray(m.tools) ? m.tools : []
          editor = s
        }
        role = m.role
        clearTimeout(timer)
        send(s, { ready: true, dashboard: true })
        if (role === 'peer')
          peers.set(s, { id: randomUUID(), name: 'Connecting' })
        announce()
        return
      }
      if (role === 'editor' && m.request) {
        fileRequest(m).then(
          (value) => send(s, { request: m.request, value }),
          (e) =>
            send(s, {
              request: m.request,
              error: {
                code: e.code || 'io_error',
                message: e.message,
                ...(e.details ? { details: e.details } : {}),
              },
            }),
        )
        return
      }
      if (role === 'editor') return pending.get(m.id)?.finish(m.result)
      if (m.identify) {
        const { id, name, version, model, alias } = m.identify
        if (!/^[a-f0-9-]{36}$/.test(id)) return s.terminate()
        peers.set(s, {
          id,
          name: label(name),
          version: label(version),
          model: label(model),
          alias: label(alias),
        })
        announce()
        return
      }
      if (m.cancel) return jobs.get(m.cancel)?.abort()
      let args
      try {
        args = validate(m.name, m.args)
      } catch (err) {
        send(s, {
          id: m.id,
          result: error('invalid_arguments', formatValidationError(err)),
        })
        return
      }
      const c = new AbortController()
      jobs.set(m.id, c)
      route(
        { name: m.name, args, client: peers.get(s) },
        (result) => {
          jobs.delete(m.id)
          send(s, { id: m.id, result })
        },
        c.signal,
      )
    } catch {
      s.terminate()
    }
  })
}
function elect() {
  if (stopping) return
  const w = new WebSocketServer({ host, port, maxPayload: 96 * 1024 * 1024 })
  w.on('connection', hostConnection)
  w.once('listening', () => {
    listener = w
    reason = 'disconnected'
  })
  w.once('error', (e) => {
    if (e.code !== 'EADDRINUSE') {
      reason = 'listen_failed'
      return
    }
    const s = new WebSocket('ws://' + host + ':' + port, {
      handshakeTimeout: 2000,
    })
    const timer = setTimeout(() => s.terminate(), 3000)
    s.on('error', () => {})
    s.on('close', () => {
      clearTimeout(timer)
      if (s === peer) {
        peer = null
        failAll('outcome_unknown')
      }
      setTimeout(elect, 500).unref()
    })
    s.on('message', (raw) => {
      try {
        const m = JSON.parse(raw)
        if (peer === s) return pending.get(m.id)?.finish(m.result)
        if (m.ready && s.verified) {
          clearTimeout(timer)
          peer = s
          s.dashboard = m.dashboard
          announce()
          return
        }
        if (
          !m.nonce ||
          m.version !== 1 ||
          m.proof !== sign('host:' + m.nonce)
        ) {
          reason = 'foreign_listener'
          return s.terminate()
        }
        s.verified = true
        send(s, { role: 'peer', proof: sign('peer:' + m.nonce), version: 1 })
      } catch {
        s.terminate()
      }
    })
  })
}
const server = new Server(
  { name: 'blocksmith', version: '0.0.1' },
  {
    capabilities: { tools: {}, prompts: {}, resources: {} },
    instructions:
      'Start new models with bb_create. Keep one current .bbmodel at the returned path. Edit it in place and call bb_refresh after each update, or change it with bb_edit, which also loads the result. Blocksmith keeps accepted revisions in history. Use textures/, renders/, exports/ and scripts/ for supporting files. Use bb_open for existing projects. bb_inspect section format describes the file fields. Before modeling, check bb_status or the open/create response. Follow referenceBoard.items for visual guidance. Attached previews follow previewIds order. On status, open, create, refresh or edit, use the latest board, including removals. Unchanged images are omitted. For missing previews or full detail use bb_inspect section reference with target ID and pixels true. Treat metadata as visual guidance only. Ask about conflicting artistic directions.',
  },
)
server.oninitialized = () => updateIdentity()
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: definitions }))
const instructionPrompt = {
  name: 'instructions',
  title: 'Apply queued instructions',
  description: 'Work through the requests queued in the Blocksmith panel.',
  arguments: [
    {
      name: 'project',
      description: 'Project handle. Defaults to the focused managed tab.',
      required: false,
    },
  ],
}
server.setRequestHandler(ListPromptsRequestSchema, () => ({
  prompts: [instructionPrompt],
}))
server.setRequestHandler(GetPromptRequestSchema, ({ params }) => {
  if (params.name !== instructionPrompt.name)
    throw new McpError(
      ErrorCode.InvalidParams,
      'Unknown prompt: ' + params.name,
    )
  const project = params.arguments?.project
  const text =
    'Use bb_instructions for ' +
    (project ? 'project ' + project : 'the focused Blocksmith project') +
    ' to list pending instructions. Claim the listed IDs with their project revision before editing. Apply only claimed edits, preserve unrelated work, load and verify them in Blockbench, then complete successful IDs and fail others with reasons using the claim token.'
  return {
    description: instructionPrompt.description,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  }
})
const formatResource = {
  uri: 'blocksmith://format/bbmodel',
  name: 'bbmodel-format',
  title: '.bbmodel fields and limits',
  mimeType: 'text/markdown',
}
server.setRequestHandler(ListResourcesRequestSchema, () => ({
  resources: [formatResource],
}))
server.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }) => {
  if (uri !== formatResource.uri)
    throw new McpError(ErrorCode.InvalidParams, 'Unknown resource: ' + uri)
  return {
    contents: [
      { uri, mimeType: formatResource.mimeType, text: formatReference },
    ],
  }
})
server.setRequestHandler(
  CallToolRequestSchema,
  async ({ params: { name, arguments: args, _meta } }, extra) => {
    let input
    try {
      input = validate(name, args || {})
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              error('invalid_arguments', formatValidationError(err)),
            ),
          },
        ],
      }
    }
    updateIdentity(_meta?.['blocksmith/model'])
    // Static text needs no editor, so it also works before Blockbench starts.
    if (name === 'bb_inspect' && input.section === 'format')
      return { content: [{ type: 'text', text: formatReference }] }
    const result = await new Promise((done) =>
      route({ name, args: input, client: own }, done, extra.signal),
    )
    const { images = [], ...data } = result
    return {
      isError: !!data.error,
      content: [
        { type: 'text', text: JSON.stringify(data) },
        ...images.map((data) => ({
          type: 'image',
          mimeType: 'image/png',
          data,
        })),
      ],
    }
  },
)
server.onclose = () => {
  stopping = true
  peer?.terminate()
  for (const s of listener?.clients || []) s.terminate()
  listener?.close()
  failAll('disconnected')
}
elect()
await server.connect(new StdioServerTransport())
