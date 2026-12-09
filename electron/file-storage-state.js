const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { storageContext } = require('./cloud-storage')

// File.GetAttributes reads Windows metadata, not the file body. Inspect ancestors
// from the root down before opening a child or enumerating a virtual directory.
const PROBE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies @('System.dll', 'System.Core.dll', 'System.Xml.dll', 'System.Runtime.Serialization.dll') -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Threading.Tasks;
using System.Text;
using System.Runtime.Serialization.Json;
public sealed class TvStorageAttributeRequest {
  public long id;
  public string[] paths;
  public bool siblings;
}
public sealed class TvStorageAttributeResponse {
  public long id;
  public TvStorageAttributeRow[] rows;
}
public sealed class TvStorageAttributeRow {
  public string state = "local";
  public int attributes;
  public int errorCode;
}
public static class TvStorageAttributeProbe {
  public static void Serve() {
    var input = new DataContractJsonSerializer(typeof(TvStorageAttributeRequest));
    var output = new DataContractJsonSerializer(typeof(TvStorageAttributeResponse));
    string line;
    while ((line = Console.ReadLine()) != null) {
      try {
        TvStorageAttributeRequest request;
        using (var stream = new MemoryStream(Encoding.UTF8.GetBytes(line))) request = (TvStorageAttributeRequest)input.ReadObject(stream);
        if (request.paths == null || request.paths.Length == 0 || request.paths.Length > 128) throw new ArgumentException();
        var response = new TvStorageAttributeResponse { id = request.id, rows = request.siblings ? ReadSiblings(request.paths) : Read(request.paths) };
        using (var stream = new MemoryStream()) {
          output.WriteObject(stream, response);
          Console.WriteLine(Encoding.UTF8.GetString(stream.ToArray()));
        }
      } catch { Console.WriteLine("{}"); }
    }
  }
  public static TvStorageAttributeRow[] ReadSiblings(string[] targets) {
    string parent = Path.GetDirectoryName(Path.GetFullPath(targets[0]));
    for (int i = 0; i < targets.Length; i++) {
      if (!String.Equals(parent, Path.GetDirectoryName(Path.GetFullPath(targets[i])), StringComparison.Ordinal)) throw new ArgumentException();
    }
    // This fresh parent walk belongs only to this bounded metadata batch, never
    // a cached verdict. Directories are checked again before their enumeration.
    var parentState = Read(new string[] { parent })[0];
    var rows = new TvStorageAttributeRow[targets.Length];
    if (parentState.state != "local") {
      for (int i = 0; i < rows.Length; i++) rows[i] = parentState;
      return rows;
    }
    Parallel.For(0, targets.Length, new ParallelOptions { MaxDegreeOfParallelism = 8 }, i => {
      var row = new TvStorageAttributeRow(); rows[i] = row;
      try {
        row.attributes = (int)File.GetAttributes(targets[i]);
        if ((row.attributes & 0x541000) != 0) row.state = "offline";
        else if ((row.attributes & 0x400) != 0) row.state = "reparse";
      } catch (Exception error) {
        while (error.InnerException != null) error = error.InnerException;
        row.state = "unreadable"; row.errorCode = error.HResult & 0xffff;
      }
    });
    return rows;
  }
  public static TvStorageAttributeRow[] Read(string[] targets) {
    var rows = new TvStorageAttributeRow[targets.Length];
    // Per-call deduplication of ancestor directories and drive types only; never cached across calls.
    var driveNet = targets.Length > 1 ? new ConcurrentDictionary<string, bool>(StringComparer.OrdinalIgnoreCase) : null;
    var dirAttrs = targets.Length > 1 ? new ConcurrentDictionary<string, int>(StringComparer.OrdinalIgnoreCase) : null;
    Parallel.For(0, targets.Length, new ParallelOptions { MaxDegreeOfParallelism = 8 }, i => {
      var row = new TvStorageAttributeRow(); rows[i] = row;
      try {
        var ancestors = new List<string>();
        string current = Path.GetFullPath(targets[i]);
        string root = Path.GetPathRoot(current);
        bool isNet = driveNet != null
          ? driveNet.GetOrAdd(root, r => new DriveInfo(r).DriveType == DriveType.Network)
          : new DriveInfo(root).DriveType == DriveType.Network;
        if (isNet) { row.state = "network"; return; }
        while (!String.IsNullOrEmpty(current)) {
          ancestors.Add(current);
          string parent = Path.GetDirectoryName(current);
          if (String.IsNullOrEmpty(parent) || parent == current) break;
          current = parent;
        }
        for (int j = ancestors.Count - 1; j >= 0; j--) {
          int attr;
          if (j > 0 && dirAttrs != null) {
            if (!dirAttrs.TryGetValue(ancestors[j], out attr)) {
              attr = (int)File.GetAttributes(ancestors[j]);
              dirAttrs.TryAdd(ancestors[j], attr);
            }
          } else {
            attr = (int)File.GetAttributes(ancestors[j]);
          }
          row.attributes = attr;
          if ((attr & 0x541000) != 0) { row.state = "offline"; break; }
          if ((attr & 0x400) != 0) { row.state = "reparse"; break; }
        }
      } catch (Exception error) {
        while (error.InnerException != null) error = error.InnerException;
        row.state = "unreadable"; row.errorCode = error.HResult & 0xffff;
      }
    });
    return rows;
  }
}
'@
[TvStorageAttributeProbe]::Serve()
`

function compiledProbe() {
  try {
    const match = PROBE_SCRIPT.match(/Add-Type -ReferencedAssemblies [^\n]+ -TypeDefinition @'\n([\s\S]*?)\n'@/)
    const record = JSON.parse(fs.readFileSync(path.join(__dirname, 'storage-probe-precompiled.json'), 'utf8'))
    const hash = value => createHash('sha256').update(value).digest('hex')
    if (!match || record.kind !== 'TV-storage-probe-assembly-v1' || record.sourceSha256 !== hash(match[1]) || typeof record.assembly !== 'string' || record.assembly.length > 1024 * 1024) return null
    const bytes = Buffer.from(record.assembly, 'base64')
    if (!bytes.length || bytes.toString('base64') !== record.assembly || hash(bytes) !== record.assemblySha256) return null
    const script = PROBE_SCRIPT.replace(match[0], `try { [Reflection.Assembly]::Load([Convert]::FromBase64String([Console]::ReadLine())) | Out-Null } catch {\n${match[0]}\n}`)
    return { script, assembly: record.assembly }
  } catch { return null }
}

let helper, output = '', requestId = 0, idleTimer
const requests = new Map()
function referenceHelper(value) {
  for (const stream of [helper, helper?.stdin, helper?.stdout, helper?.stderr]) stream?.[value ? 'ref' : 'unref']?.()
}
function stopHelper(error) {
  clearTimeout(idleTimer)
  const child = helper; helper = null; output = ''
  for (const request of requests.values()) { clearTimeout(request.timer); request.reject(error) }
  requests.clear()
  child?.stdin.end()
  child?.kill()
}
function startHelper() {
  if (helper) return
  const compiled = compiledProbe()
  const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(compiled?.script || PROBE_SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  helper = child
  child.stdout.setEncoding('utf8')
  child.stderr.resume()
  child.stdout.on('data', chunk => {
    if (helper !== child) return
    output += chunk
    if (output.length > 256 * 1024) { stopHelper(new Error('文件属性检查返回异常。')); return }
    let newline
    while ((newline = output.indexOf('\n')) >= 0) {
      const line = output.slice(0, newline); output = output.slice(newline + 1)
      let response
      try { response = JSON.parse(line) } catch { stopHelper(new Error('文件属性检查返回异常。')); return }
      const request = requests.get(response.id)
      if (!request || !Array.isArray(response.rows) || response.rows.length !== request.count) {
        stopHelper(new Error('文件属性检查返回异常。')); return
      }
      requests.delete(response.id); clearTimeout(request.timer); request.resolve(response.rows)
    }
    if (!requests.size) {
      referenceHelper(false)
      idleTimer = setTimeout(() => stopHelper(new Error('文件属性检查已结束。')), 60000)
      idleTimer.unref()
    }
  })
  const failed = () => { if (helper === child) stopHelper(new Error('无法检查 Windows 文件属性。')) }
  child.on('error', failed); child.on('close', failed); child.stdin.on('error', failed)
  if (compiled) child.stdin.write(compiled.assembly + '\n')
}
async function readWindowsPathStates(paths, { siblings = false } = {}) {
  if (process.platform !== 'win32') return paths.map(() => ({ state: 'local' }))
  if (!Array.isArray(paths) || !paths.length || paths.length > 128 || paths.some(target => typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0'))) {
    throw new Error('文件属性检查路径无效。')
  }
  if (siblings && paths.some(target => path.dirname(path.resolve(target)) !== path.dirname(path.resolve(paths[0])))) throw Error('批量属性检查只能包含同一文件夹中的文件。')
  clearTimeout(idleTimer); startHelper(); referenceHelper(true)
  const id = ++requestId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stopHelper(new Error('Windows 文件属性检查超时。')), 6000)
    requests.set(id, { count: paths.length, resolve, reject, timer })
    helper.stdin.write(JSON.stringify({ id, paths, siblings }) + '\n')
  })
}

function storageFailure(error) {
  const code = error?.code
  if (['EACCES', 'EPERM'].includes(code)) return '当前账户没有权限读取或处理这个位置，本次没有操作。'
  if (['ENOENT', 'ENOTDIR', 'ENODEV', 'ENXIO', 'EIO'].includes(code)) return '这个位置已不存在，或磁盘已断开。请确认磁盘连接后重新扫描。'
  if (code === 'EBUSY') return '文件正在使用，本次没有操作。请关闭相关软件后再试。'
  return error?.storageMessage || '无法确认这个位置的文件状态，本次没有操作。请稍后重新扫描。'
}
function stateDecision(row) {
  if (row?.state === 'network') {
    const context = storageContext('\\\\server\\share')
    return { allowed: false, context, code: 'ESTORAGE', message: context.result }
  }
  if (row?.state === 'local' && Number.isInteger(row.attributes)) {
    if (row.attributes & 0x541000) row = { ...row, state: 'offline' }
    else if (row.attributes & 0x400) row = { ...row, state: 'reparse' }
  }
  if (row?.state === 'local' && Number.isInteger(row.attributes ?? 0)) return { allowed: true }
  if (row?.state === 'offline') {
    const message = '这项内容可能未完整下载到本机，请在网盘或对应存储服务中处理；TV 不会下载或删除它。'
    return { allowed: false, code: 'ESTORAGE', message, context: {
      kind: 'cloud-data', what: '这是按需存储的文件或目录，可能有内容尚未下载到本机。',
      result: message, preserve: true, confidence: 0.99, source: 'windows-file-attributes',
      evidence: ['Windows 标记为离线、按需存储或需要从远端读取的内容']
    } }
  }
  if (row?.state === 'reparse') return { allowed: false, code: 'ESTORAGE', message: '路径包含目录链接或其他特殊链接，不在这里读取内容或直接清理。', context: {
    kind: 'unknown', what: '这是带特殊链接标记的文件或目录，可能连接到其他位置。',
    result: '为避免操作到其他位置，TV 不读取内容或直接清理。', preserve: true, confidence: 0.99,
    source: 'windows-file-attributes', evidence: ['Windows 特殊链接标记；未把它当作普通文件']
  } }
  const code = [2, 3].includes(row?.errorCode) ? 'ENOENT' : row?.errorCode === 5 ? 'EACCES'
    : [21, 55, 1117, 1167].includes(row?.errorCode) ? 'ENODEV' : [32, 33].includes(row?.errorCode) ? 'EBUSY' : 'ESTORAGE'
  return { allowed: false, code, message: storageFailure({ code }) }
}
async function inspectStoragePath(target, { reader = readWindowsPathStates } = {}) {
  const context = storageContext(target)
  if (context) return { allowed: false, context, code: 'ESTORAGE', message: context.result }
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) return stateDecision(null)
  const key = path.resolve(target)
  // Reuse the native process, never a previous "local" verdict: directory
  // enumeration can also fetch remote data after an attribute change.
  try { return stateDecision((await reader([key]))[0]) } catch { return stateDecision(null) }
}
async function assertLocalStoragePath(target, options) {
  const decision = await inspectStoragePath(target, options)
  if (!decision.allowed) throw Object.assign(new Error(decision.message), { code: decision.code, storageMessage: decision.message })
}

async function inspectStoragePaths(targets, { reader = readWindowsPathStates } = {}) {
  const results = new Array(targets.length)
  const pending = []
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index]
    const context = storageContext(target)
    if (context) { results[index] = { allowed: false, context, code: 'ESTORAGE', message: context.result }; continue }
    if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) { results[index] = stateDecision(null); continue }
    pending.push({ index, key: path.resolve(target) })
  }
  for (let offset = 0; offset < pending.length; offset += 128) {
    const chunk = pending.slice(offset, offset + 128)
    let rows = null
    try { rows = await reader(chunk.map(item => item.key)) } catch { rows = null }
    for (let i = 0; i < chunk.length; i += 1) {
      results[chunk[i].index] = stateDecision(rows?.[i] ?? null)
    }
  }
  return results
}

function warmupStorageProbe() {
  if (process.platform !== 'win32') return
  clearTimeout(idleTimer)
  startHelper()
  if (!requests.size) {
    referenceHelper(false)
    idleTimer = setTimeout(() => stopHelper(new Error('文件属性检查已结束。')), 60000)
    idleTimer.unref()
  }
}
const readWindowsSiblingStates = paths => readWindowsPathStates(paths, { siblings: true })
module.exports = { inspectStoragePath, inspectStoragePaths, assertLocalStoragePath, storageFailure, readWindowsPathStates, readWindowsSiblingStates, stateDecision, warmupStorageProbe,
  closeStorageProbe: () => stopHelper(new Error('文件属性检查已结束。')) }
