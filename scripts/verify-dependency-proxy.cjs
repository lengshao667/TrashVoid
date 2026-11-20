// All endpoints and generated credentials are isolated fixtures, never real services.
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const assert = require('node:assert/strict')
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-dependency-proxy-'))
  const openssl = process.env.TV_TEST_OPENSSL || (process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl')
  const key = path.join(root, 'fixture.key'), cert = path.join(root, 'fixture.crt')
  await promisify(execFile)(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], { windowsHide: true })
  let directCalls = 0, proxyCalls = 0, connects = 0
  const sockets = new Set(), watch = server => server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  const direct = watch(http.createServer((_request, response) => { directCalls++; response.end('direct') }))
  const secure = watch(https.createServer({ key: await fs.readFile(key), cert: await fs.readFile(cert) }, (_request, response) => response.end('tls-proxied')))
  const proxy = watch(http.createServer((request, response) => {
    assert.match(request.url, /^http:\/\/example\.invalid\//)
    proxyCalls++; response.end('http-proxied')
  }))
  proxy.on('connect', (_request, socket, head) => {
    connects++
    const upstream = net.connect(secure.address().port, '127.0.0.1')
    sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream))
    upstream.once('connect', () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); socket.pipe(upstream); upstream.pipe(socket) })
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy())
  })
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let child
  try {
    await Promise.all([listen(direct), listen(secure), listen(proxy)])
    const builder = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [require.resolve('electron-builder')] }))
    const getEntry = require.resolve('@electron/get', { paths: [builder] })
    const code = `const assert=require('node:assert/strict'),http=require('node:http'),https=require('node:https');
      require(${JSON.stringify(getEntry)}).initializeProxy();
      const read=(client,url,options={})=>new Promise((resolve,reject)=>{const request=client.get(url,options,response=>{let text='';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve(text));});request.on('error',reject);request.setTimeout(5000,()=>request.destroy(Error('Fixture timed out')))});
      (async()=>{assert.equal(await read(http,'http://example.invalid/fixture'),'http-proxied');
        assert.equal(await read(https,'https://localhost:${secure.address().port}/fixture'),'tls-proxied');
        global.GLOBAL_AGENT.NO_PROXY='127.0.0.1';
        assert.equal(await read(http,'http://127.0.0.1:${direct.address().port}/fixture'),'direct');
        console.log('proxy-compatible');})().catch(error=>{console.error(error.message);process.exitCode=1});`
    // The fixture installs its own proxy through GLOBAL_AGENT_*. Ambient system proxy
    // variables (or NODE_USE_ENV_PROXY) would send the child's calls somewhere else, so
    // they are removed here instead of being read as part of the dependency's behaviour.
    const env = { ...process.env, GLOBAL_AGENT_HTTP_PROXY: 'http://127.0.0.1:' + proxy.address().port,
      GLOBAL_AGENT_HTTPS_PROXY: 'http://127.0.0.1:' + proxy.address().port, GLOBAL_AGENT_NO_PROXY: '', NO_PROXY: '', no_proxy: '', NODE_EXTRA_CA_CERTS: cert }
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) delete env[name]
    child = spawn(process.execPath, ['-e', code], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', errors = ''
    child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { errors += data })
    const timer = setTimeout(() => child.kill(), 15000)
    try {
      const exitCode = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject) })
      assert.equal(exitCode, 0, errors); assert.match(output, /proxy-compatible/)
    } finally { clearTimeout(timer) }
    assert.equal(proxyCalls, 1); assert.equal(connects, 1); assert.equal(directCalls, 1)
    console.log(JSON.stringify({ passed: true, externalRequests: 0, actualDependencyCaller: '@electron/get.initializeProxy', checks: ['HTTP proxy', 'HTTPS CONNECT proxy', 'NO_PROXY direct connection'], output: root }))
  } finally {
    child?.kill()
    for (const socket of sockets) socket.destroy()
    await Promise.all([direct, secure, proxy].map(server => new Promise(resolve => server.close(resolve))))
    // Only our generated local test private key is retired; certificate is not installed anywhere.
    await fs.unlink(key).catch(() => {})
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
