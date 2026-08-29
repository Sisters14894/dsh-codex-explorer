// Markdown renderer regression test: loads the REAL client bundle in a fake
// browser shell and runs mdBlocks against the user's actual 大纲.md plus
// adversarial inline-token inputs. With the pre-0.2.1 shared-/g-regex bug any
// of these froze the renderer (infinite re-match after the recursive inner
// call reset lastIndex) — the watchdog turns a regression back into a failure.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const WATCHDOG_MS = 10000
const watchdog = setTimeout(() => {
  console.error('FAIL: markdown render hung (watchdog ' + WATCHDOG_MS + 'ms)')
  process.exit(42)
}, WATCHDOG_MS)
watchdog.unref()

// Capture the bundle's factory instead of letting it register twice.
let captured = null
globalThis.window = { __ModuleLoader__: { load: (handoff) => { captured = handoff } } }
globalThis.document = undefined // nothing in the factory body touches DOM at load time

// The factory requires "react"; resolve it from the profile's hoisted tree.
const profileRequire = createRequire('C:/Users/Sis/.dsh/profiles/desktop/node_modules/dsh-better-sidebar/package.json')
const react = profileRequire('react')
console.log('[shell] react', react.version, 'loaded')

await import('./lib/client.js')
if (!captured) throw new Error('bundle never registered via __ModuleLoader__.load')
const exportsObj = captured.factory((spec) => {
  if (spec === 'react') return react
  throw new Error('unexpected require: ' + spec)
})

const { mdBlocks, mdInline } = exportsObj.__internals
console.log('[shell] internals exported:', typeof mdBlocks === 'function' && typeof mdInline === 'function')

// 1. The user's actual outline file (previously froze the renderer).
const outline = readFileSync('D:/Sis/Documents/vscode/srp项目/组会/暑假总结组合（第十二次组会）/大纲.md', 'utf8')
const t0 = process.hrtime.bigint()
const outlineBlocks = mdBlocks(outline.replace(/\r\n?/g, '\n').split('\n'), 'D:/x', 't')
const outlineMs = Number(process.hrtime.bigint() - t0) / 1e6
console.log('[real 大纲.md]', outline.length, 'chars →', outlineBlocks.length, 'blocks in', outlineMs.toFixed(1), 'ms')
if (outlineMs > 2000 || outlineBlocks.length === 0) { console.error('FAIL: real file render abnormal'); process.exit(1) }

// 2. Adversarial: repeated inline tokens (worst case for the old shared regex).
const nasty = Array.from({ length: 300 }, (_, i) =>
  `第${i}行 **加粗** *斜体* ~~删除~~ \`代码\` [链接](https://example.com) ![图](./x.png) <https://a.b>`,
).join('\n')
const t1 = process.hrtime.bigint()
const nastyBlocks = mdBlocks(nasty.split('\n'), 'D:/x', 'n')
const nastyMs = Number(process.hrtime.bigint() - t1) / 1e6
console.log('[nasty 300-line inline storm] →', nastyBlocks.length, 'blocks in', nastyMs.toFixed(1), 'ms')
if (nastyMs > 2000 || nastyBlocks.length === 0) { console.error('FAIL: nasty input render abnormal'); process.exit(1) }

// 3. Structural sanity of one inline line: bold + italic + code in one paragraph.
const nodes = mdInline('a **b** `c` *d*', 'D:/x', 's')
console.log('[inline] nodes:', nodes.length, '| has strong:', nodes.some(n => n && n.type === 'strong'), '| has code:', nodes.some(n => n && n.type === 'code'), '| has em:', nodes.some(n => n && n.type === 'em'))
if (nodes.length < 6) { console.error('FAIL: inline parse lost tokens'); process.exit(1) }

// 4. Setext headings: text underlined with = (h1) or - (h2).
const setext = mdBlocks(['Title line', '======', 'Body text', '---', 'after'].join('\n').split('\n'), 'D:/x', 'x')
const kinds = setext.map(b => b.type)
console.log('[setext] kinds:', kinds.join(','))
if (!(kinds.includes('h1') && kinds.includes('h2') && kinds.includes('p'))) {
  console.error('FAIL: setext headings not parsed: ' + kinds.join(','))
  process.exit(1)
}

// 5. Fenced code block keeps its body verbatim (highlighting is async client-side).
const fenced = mdBlocks(['```python', 'def f():', '  return "x<y"', '```'].join('\n').split('\n'), 'D:/x', 'f')
const fenceEl = fenced[0]
const fenceText = JSON.stringify(fenceEl)
console.log('[fence] component:', typeof fenceEl.type === 'function' ? 'MdCodeBlock' : fenceEl.type, '| keeps body:', fenceText.includes('def f():'))
if (typeof fenceEl.type !== 'function' || !fenceText.includes('def f():')) { console.error('FAIL: fence body lost'); process.exit(1) }

// 6. Nested list with markers survives (the CSS keeps list-style explicit).
const nested = mdBlocks(['- a', '  - a1', '- b'].join('\n').split('\n'), 'D:/x', 'n')
const nestedText = JSON.stringify(nested)
console.log('[nested list] ul count:', (nestedText.match(/"ul"/g) || []).length, '| items:', (nestedText.match(/"li"/g) || []).length)
if ((nestedText.match(/"li"/g) || []).length < 3) { console.error('FAIL: nested list lost items'); process.exit(1) }

console.log('PASS: markdown renderer regression clean')
