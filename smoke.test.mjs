import * as mod from './lib/index.js'

const routes = {}
const ctx = {
  webRuntime: { trustedHosts: [] },
  webServer: { register(route) { routes[route.path] = route.handler } },
  effect(fn) { fn() },
}
mod.apply(ctx)
console.log('mounted routes:', Object.keys(routes).join(', '))

const BS = String.fromCharCode(92)
const dir = ['D:', 'Baidu', 'github', 'dsh-codex-explorer'].join(BS)
const file = [dir, 'README.md'].join(BS)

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

// 1. fence: cross-site refused
let res = await call('list', { path: dir }, { host: 'localhost:1234', 'sec-fetch-site': 'cross-site' })
console.log('cross-site status (want 403):', res.statusCode)

// 2. list a real directory
res = await call('list', { path: dir })
const listed = JSON.parse(res.body)
console.log('list ok:', listed.ok, '| parent:', listed.value?.parent, '| entries:', listed.value?.entries?.map(e => `${e.name}${e.dir ? '/' : ''}`).join(' '))

// 3. read a text file
res = await call('read', { path: file })
const read = JSON.parse(res.body)
console.log('read ok:', read.ok, '| kind:', read.value?.kind, '| starts with "# dsh":', read.value?.content?.startsWith('# dsh'), '| size:', read.value?.size)

// 4. relative path refused
res = await call('list', { path: 'relative/path' })
console.log('relative status (want 400):', res.statusCode, JSON.parse(res.body).error?.code)

// 5. roots
res = await call('roots', {})
const roots = JSON.parse(res.body)
console.log('roots ok:', roots.ok, '| home:', roots.value?.home, '| drives:', roots.value?.drives?.join(' '), '| platform:', roots.value?.platform)

// 6. nonexistent path → fs-error 400, not a crash
res = await call('list', { path: [dir, 'nope-missing'].join(BS) })
console.log('missing dir status (want 400):', res.statusCode, JSON.parse(res.body).error?.code)

// 7. media route: absolute path required
const mres = makeRes()
await routes['/codexfs/file']({ method: 'GET', url: `/codexfs/file?path=${encodeURIComponent(file)}`, headers: { host: 'localhost:1234' } }, mres)
console.log('media status for .md (want 200 text/plain):', mres.statusCode, mres.body ? 'has body' : 'no body')

// 8. vendor route: known names serve, unknown names 404
for (const name of ['jszip', 'docx-preview', 'xlsx', 'hljs']) {
  const vres = makeRes()
  await routes['/codexfs/vendor']({ method: 'GET', url: `/codexfs/vendor/${name}`, headers: { host: 'localhost:1234' } }, vres)
  const len = vres.body ? vres.body.length : 0
  console.log(`vendor ${name}:`, vres.statusCode, len, 'bytes', len > 10000 ? 'OK' : 'TOO SMALL')
}
const vres404 = makeRes()
await routes['/codexfs/vendor']({ method: 'GET', url: '/codexfs/vendor/../../secret', headers: { host: 'localhost:1234' } }, vres404)
console.log('vendor traversal status (want 404):', vres404.statusCode)
