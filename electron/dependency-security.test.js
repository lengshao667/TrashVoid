const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const builder = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [require.resolve('electron-builder')] }))
const resolve = name => require(require.resolve(name, { paths: [builder] }))

test('Resolved dependency graph contains the selected security fixes rather than vulnerable reused packages', async () => {
  const yaml = resolve('js-yaml'), semver = resolve('semver')
  const lock = yaml.load(await fs.readFile(path.join(__dirname, '../pnpm-lock.yaml'), 'utf8'))
  const thresholds = { ejs: '3.1.10', 'js-yaml': '4.3.2', 'source-map-js': '1.2.2', tar: '7.5.21', 'builder-util-runtime': '9.7.0', undici: '7.30.1', 'fast-uri': '3.1.9' }
  for (const key of Object.keys(lock.packages)) {
    const at = key.lastIndexOf('@'), name = key.slice(0, at), version = key.slice(at + 1)
    assert.notEqual(name, 'sprintf-js', 'The unpatched formatting dependency must not return')
    if (thresholds[name]) assert.ok(semver.gte(version, thresholds[name]), key)
    if (name === '@xmldom/xmldom' && semver.major(version) === 0 && semver.minor(version) === 9) assert.ok(semver.gte(version, '0.9.12'), key)
    if (name === 'brace-expansion') {
      const min = { 1: '1.1.21', 2: '2.1.7', 5: '5.0.12' }[semver.major(version)]
      assert.ok(min && semver.gte(version, min), key)
    }
  }
  const metadata = JSON.parse(await fs.readFile(path.join(__dirname, '../package.json'), 'utf8'))
  assert.equal(metadata.dependencies['element-plus'], '2.14.4')
  assert.equal(metadata.dependencies['@element-plus/icons-vue'], '2.3.2')
  assert.equal(metadata.devDependencies.electron, '44.9.1')
  assert.equal(metadata.devDependencies.vite, '6.4.4')
  assert.equal((await fs.readFile(path.join(__dirname, '../node_modules/electron/dist/version'), 'utf8')).trim(), '44.9.1')
})

test('Patched Vue rejects CR attribute names and the actual builder template/metadata parsers remain compatible', async () => {
  const { createSSRApp, h } = require('vue')
  const renderer = require(require.resolve('@vue/server-renderer', { paths: [path.dirname(require.resolve('vue/package.json'))] }))
  const html = await renderer.renderToString(createSSRApp({ render: () => h('div', { 'fixture\ronfocus': 'fixture', title: '<&>' }, 'safe') }))
  assert.doesNotMatch(html, /onfocus/); assert.match(html, /safe/); assert.match(html, /&lt;/)
  const plist = resolve('plist'), data = { name: 'fixture <&>', count: 2, enabled: true, items: ['a', 'b'] }
  assert.deepEqual(plist.parse(plist.build(data)), data)
  assert.equal(resolve('ejs').render('Hello <%= name %>', { name: '<fixture>' }), 'Hello &lt;fixture&gt;')
})

test('Full delivery requires proxy compatibility evidence for the overridden build dependency', () => {
  const { requiredCheckSteps } = require('../scripts/release-check.cjs')
  assert.ok(requiredCheckSteps('full').includes('dependency-proxy'))
})

test('Normal local builds explicitly refuse signing while signed builds require an intentional override', async () => {
  const metadata = JSON.parse(await fs.readFile(path.join(__dirname, '../package.json'), 'utf8'))
  assert.equal(metadata.build.win.signExecutable, false)
  assert.equal(metadata.build.win.signAndEditExecutable, false)
  assert.match(metadata.scripts['dist:signed'], /--config\.win\.signExecutable=true/)
  const verifier = await fs.readFile(path.join(__dirname, '../scripts/verify-setup-content.cjs'), 'utf8')
  assert.match(verifier, /toolsets\/7zip\.js.*getPath7za/u)
  assert.doesNotMatch(verifier, /require\.resolve\('7zip-bin'/)
})
