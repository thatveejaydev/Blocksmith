import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
export async function client(port, model, env = {}) {
  const c = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: model
        ? { experimental: { blocksmith: { model } } }
        : {},
    },
  )
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/server/index.js'],
      env: { ...process.env, ...env, BLOCKSMITH_PORT: String(port) },
      stderr: 'inherit',
    }),
  )
  return c
}
