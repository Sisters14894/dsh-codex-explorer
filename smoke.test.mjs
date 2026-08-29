import * as mod from './lib/index.js'
import { writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const routes = {}
const ctx = {
  webRuntime: { trustedHosts: [] },
  webServer: { register(route) { routes[route.path] = route.handler } },
  effect(fn) { fn() },
}
mod.apply(ctx)
console.log('mounted routes:', Object.keys(routes).join(', '))

const BS = String.fromCharCode(92)
const dir = ['D:', 'Sis', 'Documents', 'github', 'dsh-codex-explorer'].join(BS)
const file = [dir, 'README.md'].join(BS)
const scratch = join(tmpdir(), 'dsh-codex-explorer-smoke.txt')

function makeRes() {
  return {
    statusCode: 0,
    body: null,
    writeHead(c) { this.statusCode = c },
    end(b) { this.body = b },
  }
}
async function call(method, payload, headers = { host: 'localhost:1234' }) {
  const res = makeRes()
  const req = { method: 'POST', url: `/codexfs/api/${method}`, headers }
  req[Symbol.asyncIterator] = async function* () { yield JSON.stringify(payload) }
  await routes['/codexfs/api'](req, res)
  return res
}

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + label + (detail ? ' — ' + detail : ''))
}

// 1. fence: cross-site refused
let res = await call('list', { path: dir }, { host: 'localhost:1234', 'sec-fetch-site': 'cross-site' })
check('cross-site refused (403)', res.statusCode === 403, `status ${res.statusCode}`)

// 2. list a real directory
res = await call('list', { path: dir })
const listed = JSON.parse(res.body)
check('list ok', listed.ok === true && Array.isArray(listed.value?.entries), `parent ${listed.value?.parent}`)

// 3. read a text file (now also carries mtimeMs for the write guard)
res = await call('read', { path: file })
const read = JSON.parse(res.body)
check('read ok', read.ok === true && read.value?.kind === 'text' && read.value?.content?.startsWith('# dsh'), `size ${read.value?.size}`)
check('read carries finite mtimeMs', typeof read.value?.mtimeMs === 'number' && Number.isFinite(read.value.mtimeMs), String(read.value?.mtimeMs))

// 4. relative path refused
res = await call('list', { path: 'relative/path' })
check('relative path refused (400)', res.statusCode === 400, JSON.parse(res.body).error?.code)

// 5. roots
res = await call('roots', {})
const roots = JSON.parse(res.body)
check('roots ok', roots.ok === true && typeof roots.value?.home === 'string', `platform ${roots.value?.platform}`)

// 6. nonexistent path → fs-error 400, not a crash
res = await call('list', { path: [dir, 'nope-missing'].join(BS) })
check('missing dir status (400)', res.statusCode === 400, JSON.parse(res.body).error?.code)

// 7. media route: absolute path required
const mres = makeRes()
await routes['/codexfs/file']({ method: 'GET', url: `/codexfs/file?path=${encodeURIComponent(file)}`, headers: { host: 'localhost:1234' } }, mres)
check('media route serves md', mres.statusCode === 200 && !!mres.body, `status ${mres.statusCode}`)

// 8. vendor route: known names serve, unknown names 404
for (const name of ['jszip', 'docx-preview', 'xlsx', 'hljs']) {
  const vres = makeRes()
  await routes['/codexfs/vendor']({ method: 'GET', url: `/codexfs/vendor/${name}`, headers: { host: 'localhost:1234' } }, vres)
  const len = vres.body ? vres.body.length : 0
  check(`vendor ${name}`, vres.statusCode === 200 && len > 10000, `${len} bytes`)
}
const vres404 = makeRes()
await routes['/codexfs/vendor']({ method: 'GET', url: '/codexfs/vendor/../../secret', headers: { host: 'localhost:1234' } }, vres404)
check('vendor traversal refused (404)', vres404.statusCode === 404, `status ${vres404.statusCode}`)

// 9. write: atomic replace of an existing scratch file
await writeFile(scratch, 'version-a\n', 'utf8')
res = await call('write', { path: scratch, content: 'version-b\n', baseMtimeMs: undefined })
const wrote = JSON.parse(res.body)
check('write ok envelope', wrote.ok === true && typeof wrote.value?.mtimeMs === 'number', JSON.stringify(wrote.error ?? ''))
const onDisk = await readFile(scratch, 'utf8')
check('write landed on disk', onDisk === 'version-b\n', JSON.stringify(onDisk))

// 10. write: stale mtime guard (409) — file must stay untouched
const freshStat = (await call('read', { path: scratch }))
const fresh = JSON.parse(freshStat.body).value
res = await call('write', { path: scratch, content: 'clobber!\n', baseMtimeMs: fresh.mtimeMs - 9999 })
check('stale write refused (409)', res.statusCode === 409 && JSON.parse(res.body).error?.code === 'stale-file', `status ${res.statusCode}`)
check('refused write left file intact', (await readFile(scratch, 'utf8')) === 'version-b\n')

// 11. write: happy path with the fresh mtime
res = await call('write', { path: scratch, content: 'version-c\n', baseMtimeMs: fresh.mtimeMs })
check('fresh-mtime write ok', JSON.parse(res.body).ok === true && (await readFile(scratch, 'utf8')) === 'version-c\n')

// 12. write: guards — non-string content, missing target, oversized body
res = await call('write', { path: scratch, content: 42 })
check('non-string content refused (400)', res.statusCode === 400, `status ${res.statusCode}`)
res = await call('write', { path: [dir, 'no-such-file.txt'].join(BS), content: 'x' })
check('missing target refused (400)', res.statusCode === 400, `status ${res.statusCode}`)
res = await call('write', { path: scratch, content: 'x'.repeat(8 * 1024 * 1024 + 1) })
check('oversized write refused (413)', res.statusCode === 413, `status ${res.statusCode}`)

// 13. convert: guards (wrong extension / relative path)
res = await call('convert', { path: file })
check('convert rejects non-office ext (400)', res.statusCode === 400, JSON.parse(res.body).error?.code)
res = await call('convert', { path: 'relative.docx' })
check('convert rejects relative path (400)', res.statusCode === 400, `status ${res.statusCode}`)

await rm(scratch, { force: true })

// 14. real Office conversion — opt-in (launches local PowerPoint/Word).
if (process.env.DSH_CONVERT_TEST === '1') {
  const docxReal = 'D:' + BS + ['Sis', 'Documents', 'vscode', '论文', '本科生课程论文模板.docx'].join(BS)
  const t0 = Date.now()
  res = await call('convert', { path: docxReal })
  const converted = JSON.parse(res.body)
  const ms = Date.now() - t0
  check('real docx→pdf conversion', converted.ok === true && converted.value?.pdf?.endsWith('.pdf'), `${ms}ms cached=${converted.value?.cached}`)
  const pdfRes = makeRes()
  await routes['/codexfs/file']({ method: 'GET', url: `/codexfs/file?path=${encodeURIComponent(converted.value?.pdf ?? '')}`, headers: { host: 'localhost:1234' } }, pdfRes)
  const head = pdfRes.body ? pdfRes.body.subarray(0, 5).toString('latin1') : ''
  check('converted pdf served with %PDF header', pdfRes.statusCode === 200 && head === '%PDF-', head)
}

console.log(failures === 0 ? 'PASS: smoke suite clean' : `FAIL: ${failures} smoke failure(s)`)
process.exit(failures === 0 ? 0 : 1)
