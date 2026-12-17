import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
export async function client(port, model) {
  const c = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: model
        ? { experimental: { 'blocksmith-lite': { model } } }
        : {},
    },
  )
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/server/index.js'],
      env: { ...process.env, LITE_PORT: String(port) },
      stderr: 'inherit',
    }),
  )
  return c
}
