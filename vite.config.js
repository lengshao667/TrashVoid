import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { PRODUCTION_CSP, DEVELOPMENT_CSP } = require('./electron/desktop-security.js')
const { sourceVersion } = require('./scripts/source-version.cjs')

const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
const buildId = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/\D/g, '')
let rendererSourceStamp

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [vue(), { name: 'desktop-content-security', transformIndexHtml(html) {
    return { html, tags: [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: command === 'build' ? PRODUCTION_CSP : DEVELOPMENT_CSP }, injectTo: 'head-prepend' }] }
  } }, { name: 'verified-ui-source', apply: 'build', buildStart() { rendererSourceStamp = sourceVersion() }, generateBundle() {
    if (sourceVersion() !== rendererSourceStamp) throw Error('构建期间界面源码发生变化，请重新构建。')
    this.emitFile({ type: 'asset', fileName: 'source-version.json', source: JSON.stringify({ sourceVersion: rendererSourceStamp, buildId, version }) })
  } }],
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_ID__: JSON.stringify(buildId) },
  build: {
    rollupOptions: {
      // The low-disk reminder is its own small page so it can open as a card
      // without booting the whole app shell.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        'space-alert': fileURLToPath(new URL('./space-alert.html', import.meta.url))
      }
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false
  }
}))
