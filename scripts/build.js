import fs from 'node:fs'
const code = [
  'file-client',
  'editor',
  'render',
  'instructions',
  'protection',
  'dashboard',
  'ui/panel',
  'bridge',
]
  .map((f) => fs.readFileSync('src/plugin/' + f + '.js', 'utf8'))
  .join('\n')
  .replace('__PANEL_HTML__', () =>
    JSON.stringify(fs.readFileSync('src/plugin/ui/panel.html', 'utf8').trim()),
  )
  .replace('__PANEL_CSS__', () =>
    JSON.stringify(fs.readFileSync('src/plugin/ui/panel.css', 'utf8').trim()),
  )
fs.mkdirSync('dist', { recursive: true })
fs.writeFileSync(
  'dist/blocksmith_lite.js',
  "// Blocksmith Lite, MIT\n(()=>{\n'use strict';\n" + code + '\n})();\n',
)
