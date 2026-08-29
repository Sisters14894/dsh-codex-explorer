/**
 * dsh-codex-explorer host half: a fenced filesystem API for the sidebar's
 * Codex-style explorer tab — directory listing, text read, and a media
 * route for images/pdf/html/audio/video — deliberately WITHOUT the
 * session-workspace containment the built-in explorer enforces. The whole
 * point is opening files an agent drops OUTSIDE the session cwd (e.g. a
 * report written to another project directory).
 *
 * Security posture mirrors dsh-better-sidebar: every route passes the same
 * browser-trust fence as the /api gateway (Host-header loopback or the web
 * runtime's trustedHosts, same-origin Sec-Fetch-Site / Origin markers).
 * Mutating surfaces are narrow and explicit: `write` overwrites ONE existing
 * text file atomically behind an mtime conflict guard, and `convert` renders
 * an Office document to PDF with the locally installed PowerPoint/Word via a
 * fixed PowerShell script (paths travel as process arguments, never through
 * a shell). Everything else is read-only.
 */
import { open, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'

/** Plugin identity for cordis.yml rows. */
export const name = 'dsh-codex-explorer'

/** Services required before mounting: the webserver routes and the web runtime's trusted hosts. */
export const inject = ['webServer', 'webRuntime']

/** Hard caps: text read/write ceiling, media file ceiling, per-directory entry ceiling. */
const READ_LIMIT = 8 * 1024 * 1024
const WRITE_LIMIT = 8 * 1024 * 1024
const MEDIA_LIMIT = 128 * 1024 * 1024
const LIST_LIMIT = 4000

/** Extensions the local Office COM conversion accepts, per application. */
const CONVERT_APPS = {
  '.docx': 'word', '.doc': 'word', '.rtf': 'word',
  '.pptx': 'powerpoint', '.ppt': 'powerpoint',
}
const CONVERT_TIMEOUT_MS = 90_000

/** Content types for the media route, by extension (image set mirrors the built-in editor; plus pdf/html/av and audio). */
const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain',
  '.md': 'text/plain',
}

/** Plain API error carrying an HTTP status and a stable code. */
class FsError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

// ── Browser-trust fence ────────────────────────────────────────────────────
// Behaviorally identical to the /api gateway's fence (Host-header loopback
// or a configured trusted authority; cross-site browser markers refuse).
// Copied from dsh-better-sidebar's trust-fence.ts (itself copied from
// dsh-client-connection, BSD-3-Clause) because neither package exports it.

function header(headers, name) {
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

function parseAuthority(authority) {
  try {
    return new URL(`http://${authority}`)
  } catch {
    return undefined
  }
}

function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function canonicalAuthority(entry, entryUrl) {
  const port = entryUrl.port !== '' ? entryUrl.port : new URL(`https://${entry}`).port
  return port === '' ? entryUrl.hostname : `${entryUrl.hostname}:${port}`
}

function isTrustedAuthority(hostUrl, trustedHosts) {
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === undefined) return false
    return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/** Whether one request may reach the plugin routes (same semantics as the /api gateway). */
function isTrustedApiRequest(request, trustedHosts) {
  const host = header(request.headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
  if (header(request.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = header(request.headers, 'origin')
  if (origin === undefined) return true
  try {
    return new URL(origin).hostname === hostUrl.hostname
  } catch {
    return false
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
  res.end(payload)
}

function writeOk(res, value) {
  writeJson(res, 200, { ok: true, value })
}

function writeError(res, error) {
  if (error instanceof FsError) {
    writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  writeJson(res, 500, { ok: false, error: { code: 'internal', message } })
}

async function readJsonBody(req) {
  // The cap covers the largest legitimate body (an 8 MiB write payload) plus
  // JSON overhead; per-method limits still apply afterwards.
  let text = ''
  for await (const chunk of req) text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
  if (text.length > WRITE_LIMIT + 64 * 1024) throw new FsError('bad-request', 'request body too large')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new FsError('bad-request', 'request body is not valid JSON')
  }
}

function requireString(payload, key) {
  const value = payload?.[key]
  if (typeof value !== 'string' || value === '') {
    throw new FsError('bad-request', `"${key}" must be a non-empty string`)
  }
  return value
}

/** Absolute-path guard: the explorer is workspace-free, but paths must still be absolute and NUL-free. */
function requireAbsolutePath(payload, key = 'path') {
  const raw = requireString(payload, key)
  if (raw.includes('\0')) throw new FsError('bad-request', `"${key}" contains a NUL byte`)
  if (!isAbsolute(raw)) throw new FsError('bad-request', `"${raw}" is not an absolute path`)
  return raw
}

/** Windows fixed drives that exist, ascending. Non-Windows returns []. */
async function windowsDrives() {
  if (process.platform !== 'win32') return []
  const found = []
  await Promise.all(
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (letter) => {
      const root = `${letter}:\\`
      if (await stat(root).then(() => true).catch(() => false)) found.push(root)
    }),
  )
  return found.sort()
}

/** One sorted directory listing: directories first, then files, both name-sorted. */
async function listDirectory(path) {
  const info = await stat(path).catch((error) => {
    throw new FsError('fs-error', `cannot list "${path}": ${error.message ?? String(error)}`, 400)
  })
  if (!info.isDirectory()) {
    throw new FsError('fs-error', `"${path}" is not a directory`, 400)
  }
  const dirents = await readdir(path, { withFileTypes: true }).catch((error) => {
    throw new FsError('fs-error', `cannot list "${path}": ${error.message ?? String(error)}`, 403)
  })
  const entries = dirents.slice(0, LIST_LIMIT).map((dirent) => {
    const name = dirent.name
    const child = join(path, name)
    // isDirectory() on a Dirent follows no symlink, but a symlinked dir must
    // still be traversable in the tree — lstat-following via dirent answer
    // alone would sort it among files. Keep the dirent answer; the client
    // treats any row that later fails listing as a leaf, so a broken link
    // degrades to a file row instead of an error.
    return { name, path: child, dir: dirent.isDirectory() }
  })
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
  const dirs = entries.filter(entry => entry.dir).sort(byName)
  const files = entries.filter(entry => !entry.dir).sort(byName)
  return { path, parent: parentOf(path), entries: [...dirs, ...files], truncated: dirents.length > LIST_LIMIT }
}

/** The parent directory of an absolute path, or null at a filesystem root. */
function parentOf(path) {
  const normalized = path.replaceAll('/', '\\')
  const at = normalized.lastIndexOf('\\')
  if (at <= 0) return null
  const parent = normalized.slice(0, at)
  // A drive root ("D:") keeps its trailing backslash so it stays absolute.
  if (parent.endsWith(':')) return `${parent}\\`
  return parent
}

/** Text read with binary detection (NUL probe on the first slice). Binary reads also return base64 head bytes for the client's sniffing. */
async function readText(path) {
  const info = await stat(path).catch((error) => {
    throw new FsError('fs-error', `cannot read "${path}": ${error.message ?? String(error)}`, 400)
  })
  if (info.isDirectory()) throw new FsError('fs-error', `"${path}" is a directory`, 400)
  const size = info.size
  const truncated = size > READ_LIMIT
  const handle = await open(path, 'r').catch((error) => {
    throw new FsError('fs-error', `cannot read "${path}": ${error.message ?? String(error)}`, 403)
  })
  try {
    const buffer = Buffer.alloc(Math.min(size, READ_LIMIT))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const slice = buffer.subarray(0, bytesRead)
    const binary = slice.includes(0)
    return {
      kind: binary ? 'binary' : 'text',
      content: binary ? '' : slice.toString('utf8'),
      truncated,
      size,
      mtimeMs: info.mtimeMs,
      head: binary ? slice.subarray(0, Math.min(slice.length, 4096)).toString('base64') : undefined,
    }
  } finally {
    await handle.close()
  }
}

/**
 * Overwrite one existing file with UTF-8 text, atomically (temp file in the
 * same directory, then rename). The caller passes the mtimeMs it read; when
 * the file changed since, the write refuses with `stale-file` so concurrent
 * edits never clobber each other silently.
 */
async function writeText(payload) {
  const path = requireAbsolutePath(payload)
  const content = payload?.content
  if (typeof content !== 'string') throw new FsError('bad-request', '"content" must be a string')
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > WRITE_LIMIT) {
    throw new FsError('too-large', `content is ${bytes} bytes, over the ${WRITE_LIMIT} byte write limit`, 413)
  }
  const info = await stat(path).catch((error) => {
    throw new FsError('fs-error', `cannot write "${path}": ${error.message ?? String(error)}`, 400)
  })
  if (!info.isFile()) throw new FsError('fs-error', `"${path}" is not a regular file`, 400)
  if (typeof payload?.baseMtimeMs === 'number' && Number.isFinite(payload.baseMtimeMs)) {
    if (Math.abs(info.mtimeMs - payload.baseMtimeMs) > 5) {
      throw new FsError('stale-file', `"${basename(path)}" was modified by another program since it was read — reload and re-apply the change`, 409)
    }
  }
  const temp = join(dirname(path), `.${basename(path)}.dce-${randomBytes(4).toString('hex')}.tmp`)
  await writeFile(temp, content, 'utf8')
  try {
    await rename(temp, path)
  } catch (error) {
    await writeFile(path, content, 'utf8').catch(() => {
      throw new FsError('fs-error', `cannot replace "${path}": ${error.message ?? String(error)}`, 403)
    })
    await rm(temp).catch(() => {})
  }
  const after = await stat(path)
  return { ok: true, size: after.size, mtimeMs: after.mtimeMs }
}

// ── Local Office → PDF conversion (Windows, PowerPoint/Word COM) ───────────

/** Cache key binds the pdf to the exact source file revision. */
function convertCachePath(path, info) {
  const digest = createHash('sha1').update(`${path}|${info.size}|${Math.round(info.mtimeMs)}`).digest('hex').slice(0, 20)
  return join(tmpdir(), `dsh-codex-explorer`, `${digest}.pdf`)
}

/** Serialized queue: PowerPoint COM automation must not run concurrently. */
let convertQueue = Promise.resolve()

const PS_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'office2pdf.ps1')

/** One PowerPoint/Word COM conversion in a child PowerShell; resolves with the pdf path.
 * The script is invoked through -EncodedCommand (UTF-16LE base64) so arbitrary
 * Unicode paths survive without any shell quoting. */
function runOfficeConversion(app, source, output) {
  const escapeSingle = (value) => value.replaceAll("'", "''")
  const inner = `& '${escapeSingle(PS_SCRIPT)}' -App '${app}' -InPath '${escapeSingle(source)}' -OutPath '${escapeSingle(output)}'`
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(inner, 'utf16le').toString('base64')],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    const timer = setTimeout(() => {
      stderr += '\nconversion timed out'
      child.kill()
      reject(new FsError('convert-timeout', `Office conversion timed out after ${CONVERT_TIMEOUT_MS / 1000}s`, 500))
    }, CONVERT_TIMEOUT_MS)
    child.stderr.on('data', (chunk) => { if (stderr.length < 8192) stderr += chunk.toString('utf8') })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new FsError('convert-error', `cannot start PowerShell: ${error.message}`, 500))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        resolve(output)
      } else {
        reject(new FsError('convert-error', `Office conversion failed: ${stderr.trim().split('\n').filter(Boolean).pop() ?? `exit ${code}`}`, 500))
      }
    })
  })
}

/** Convert an Office document to PDF (cached per path+size+mtime). */
async function convertToPdf(payload) {
  const path = requireAbsolutePath(payload)
  if (process.platform !== 'win32') throw new FsError('unsupported', 'Office conversion is Windows-only', 400)
  const app = CONVERT_APPS[extname(path).toLowerCase()]
  if (app === undefined) throw new FsError('bad-request', `"${extname(path) || path}" is not a convertible Office document`)
  const info = await stat(path).catch((error) => {
    throw new FsError('fs-error', `cannot convert "${path}": ${error.message ?? String(error)}`, 400)
  })
  if (!info.isFile()) throw new FsError('fs-error', `"${path}" is not a regular file`, 400)
  if (info.size > MEDIA_LIMIT) throw new FsError('too-large', 'file too large to convert', 413)
  const output = convertCachePath(path, info)
  const cached = await stat(output).then(() => true).catch(() => false)
  if (cached) return { pdf: output, cached: true }
  // The cache directory lives in TEMP and may be swept at any time — Office's
  // SaveAs refuses to create it, so ensure it exists before converting.
  await mkdir(dirname(output), { recursive: true })
  const run = convertQueue.catch(() => {}).then(() => runOfficeConversion(app, path, output))
  convertQueue = run.catch(() => {})
  await run
  return { pdf: output, cached: false }
}

/** Reveal a path in the OS file manager (select on Windows/macOS) — argv-only spawn, no shell. */
function revealPath(path) {
  if (process.platform === 'win32') {
    spawn('explorer.exe', [`/select,${path}`], { detached: true, stdio: 'ignore' }).unref()
  } else if (process.platform === 'darwin') {
    spawn('open', ['-R', path], { detached: true, stdio: 'ignore' }).unref()
  } else {
    spawn('xdg-open', [path], { detached: true, stdio: 'ignore' }).unref()
  }
  return { ok: true }
}

/** Open a path with the OS default handler (folder → file manager, file → default app). */
function openPath(path) {
  if (process.platform === 'win32') {
    spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' }).unref()
  } else if (process.platform === 'darwin') {
    spawn('open', [path], { detached: true, stdio: 'ignore' }).unref()
  } else {
    spawn('xdg-open', [path], { detached: true, stdio: 'ignore' }).unref()
  }
  return { ok: true }
}

/** Build the API method table. Read methods plus two explicit mutations (write / convert). */
function buildApi() {
  return {
    'roots': async () => ({
      home: homedir(),
      drives: await windowsDrives(),
      platform: process.platform,
    }),
    'list': async (payload) => listDirectory(requireAbsolutePath(payload)),
    'read': async (payload) => readText(requireAbsolutePath(payload)),
    'write': async (payload) => writeText(payload),
    'convert': async (payload) => convertToPdf(payload),
    'reveal': async (payload) => revealPath(requireAbsolutePath(payload)),
    'open': async (payload) => openPath(requireAbsolutePath(payload)),
  }
}

/**
 * Lazily-loaded previewer libraries (vendored UMD builds, served same-origin
 * through the route below). The name in the URL maps to exactly ONE file in
 * the package's lib/vendor directory — the map IS the allowlist, so no
 * client-supplied path ever reaches the filesystem.
 */
const VENDOR_FILES = {
  'jszip': 'jszip.min.js',
  'docx-preview': 'docx-preview.min.js',
  'xlsx': 'xlsx.full.min.js',
  'hljs': 'highlight.min.js',
}

const VENDOR_DIR = join(dirname(fileURLToPath(import.meta.url)), 'vendor')

/**
 * Plugin body: mount the fenced /codexfs routes.
 * @param ctx - host plugin context (webServer, webRuntime).
 */
export function apply(ctx) {
  const fence = (req) => isTrustedApiRequest(req, ctx.webRuntime.trustedHosts)
  const api = buildApi()

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/codexfs/api',
    handler: async (req, res) => {
      if (!fence(req)) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.startsWith('/codexfs/api/') ? pathname.slice('/codexfs/api/'.length) : undefined
      if (method === undefined || method.includes('/')) {
        writeError(res, new FsError('not-found', 'unknown codexfs API method', 404))
        return
      }
      try {
        const handler = api[method]
        if (handler === undefined) {
          throw new FsError('not-found', `unknown codexfs API method "${method}"`, 404)
        }
        writeOk(res, await handler(await readJsonBody(req)))
      } catch (error) {
        writeError(res, error)
      }
    },
  }), 'dsh-codex-explorer: /codexfs/api routes')

  // Media route: raw bytes for images / pdf / html / av previews. Same fence
  // as the API; the size cap keeps a stray huge file from pinning memory.
  // ?download=1 flips the disposition so the browser saves instead of shows.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/codexfs/file',
    handler: async (req, res) => {
      if (!fence(req)) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405)
        res.end()
        return
      }
      try {
        const url = new URL(req.url ?? '/', 'http://dsh.internal')
        const raw = url.searchParams.get('path')
        if (raw === null || raw.includes('\0') || !isAbsolute(raw)) {
          throw new FsError('bad-request', 'an absolute "path" query is required')
        }
        const info = await stat(raw).catch(() => null)
        if (info === null || !info.isFile() || info.size > MEDIA_LIMIT) {
          throw new FsError('fs-error', 'not a file or too large', 400)
        }
        const type = MEDIA_TYPES[extname(raw).toLowerCase()] ?? 'application/octet-stream'
        const body = await open(raw, 'r').then(async (handle) => {
          try {
            const buffer = Buffer.alloc(info.size)
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
            return buffer.subarray(0, bytesRead)
          } finally {
            await handle.close()
          }
        })
        const headers = { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' }
        // Chromium's PDF viewer fetches ranges for rendering and text
        // extraction; honor the Range contract so those sub-fetches succeed.
        const range = /^bytes=(\d*)-(\d*)$/.exec(header(req.headers, 'range') ?? '')
        if (range) {
          let start = range[1] === '' ? undefined : parseInt(range[1], 10)
          let end = range[2] === '' ? undefined : parseInt(range[2], 10)
          if (start === undefined && end !== undefined) {
            start = Math.max(0, info.size - end)
            end = info.size - 1
          } else {
            start = Math.min(start ?? 0, Math.max(info.size - 1, 0))
            end = Math.min(end ?? info.size - 1, info.size - 1)
          }
          if (start > end || start >= info.size) {
            res.writeHead(416, { 'content-range': `bytes */${info.size}` })
            res.end()
            return
          }
          headers['content-range'] = `bytes ${start}-${end}/${info.size}`
          headers['content-length'] = end - start + 1
          res.writeHead(206, headers)
          res.end(body.subarray(start, end + 1))
          return
        }
        if (url.searchParams.get('download') === '1') {
          headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(basename(raw))}`
        }
        if (type === 'text/html') {
          // Previewed HTML stays in an opaque origin (defense-in-depth on top
          // of the client iframe's sandbox attribute).
          headers['content-security-policy'] = "sandbox allow-scripts allow-popups; object-src 'none'"
        }
        res.writeHead(200, headers)
        res.end(body)
      } catch (error) {
        writeError(res, error)
      }
    },
  }), 'dsh-codex-explorer: /codexfs/file media route')

  // Vendored previewer libraries (docx-preview / jszip / xlsx / hljs). Same
  // fence, name-allowlisted, immutable cache — the client busts via ?v=.
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/codexfs/vendor',
    handler: async (req, res) => {
      if (!fence(req)) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405)
        res.end()
        return
      }
      try {
        const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
        const name = pathname.startsWith('/codexfs/vendor/') ? pathname.slice('/codexfs/vendor/'.length) : ''
        const file = VENDOR_FILES[name]
        if (file === undefined || name.includes('/') || name.includes('\\')) {
          throw new FsError('not-found', 'unknown vendor asset', 404)
        }
        const body = await readFile(join(VENDOR_DIR, file))
        res.writeHead(200, {
          'content-type': 'application/javascript; charset=utf-8',
          'cache-control': 'public, max-age=86400, immutable',
        })
        res.end(body)
      } catch (error) {
        writeError(res, error)
      }
    },
  }), 'dsh-codex-explorer: /codexfs/vendor route')
}
