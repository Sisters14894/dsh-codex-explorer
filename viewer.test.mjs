// Viewer pipeline verification against the vendored libraries and real user files.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const V = (name) => new URL('./lib/vendor/' + name, 'file://' + process.cwd().replaceAll('\\', '/') + '/').pathname.slice(1)

// ── 1. SheetJS: parse the user's real workbook with the client's exact options ──
// xlsx.full.min.js is a plain global script (var XLSX), exactly what the
// client's <script> injection produces — evaluate the same way here.
const XLSX = new Function(readFileSync('./lib/vendor/xlsx.full.min.js', 'utf8') + '\nreturn XLSX;')()
const xlsxPath = 'D:/Sis/Documents/vscode/杂项/机械原理课程设计/机械原理期末设计表格汇总.xlsx'
const wb = XLSX.read(readFileSync(xlsxPath), { type: 'buffer', cellDates: false })
console.log('[xlsx] sheets:', wb.SheetNames.join(' | '))
const first = wb.Sheets[wb.SheetNames[0]]
const matrix = XLSX.utils.sheet_to_json(first, { header: 1, raw: false, defval: '' })
console.log('[xlsx] sheet1 rows:', matrix.length, '| cols row1:', (matrix[0] || []).length, '| first row sample:', JSON.stringify((matrix[0] || []).slice(0, 4)))

// ── 2. highlight.js: load the vendored build, highlight like CodeView does ──
const hljs = new Function(readFileSync('./lib/vendor/highlight.min.js', 'utf8') + '\nreturn hljs;')()
const sample = 'async function load(path) {\n  // fetch bytes\n  const res = await fetch(path)\n  return res.status === 200 ? "ok" : null\n}'
const out = hljs.highlight(sample, { language: 'javascript', ignoreIllegals: true }).value
console.log('[hljs] version:', hljs.version, '| javascript recognized:', hljs.getLanguage('javascript') !== undefined)
console.log('[hljs] has keyword span:', out.includes('hljs-keyword'), '| has string span:', out.includes('hljs-string'), '| escapes <:', !out.includes('<script'))
console.log('[hljs] python + yaml known:', hljs.getLanguage('python') !== undefined, hljs.getLanguage('yaml') !== undefined)

// ── 3. JSZip + the user's real docx / pptx structure (the docx-preview input) ──
// Same global-script semantics as the client's <script> injection.
const JSZip = new Function(readFileSync('./lib/vendor/jszip.min.js', 'utf8') + '\nreturn globalThis.JSZip;')()
const docxZip = await JSZip.loadAsync(readFileSync('D:/Sis/Documents/vscode/论文/本科生课程论文模板.docx'))
console.log('[docx] word/document.xml present:', docxZip.file('word/document.xml') !== null, '| media files:', Object.keys(docxZip.files).filter(f => f.startsWith('word/media/')).length)
const doc = await docxZip.file('word/document.xml').async('string')
console.log('[docx] document.xml length:', doc.length, '| has w:p paragraphs:', doc.includes('<w:p '), '| docx-preview UMD global branch:', readFileSync('./lib/vendor/docx-preview.min.js', 'utf8').includes('.docx={},'))

// ── 4. the exact pptx slide-name sort used by PptxView, against the real pptx ──
const pptxZip = await JSZip.loadAsync(readFileSync('D:/Sis/Documents/vscode/srp项目/组会/暑假总结组合（第十二次组会）/暑期工作汇报-组会PPT.pptx'))
const names = Object.keys(pptxZip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => (parseInt(a.replace(/\D+/g, ''), 10) || 0) - (parseInt(b.replace(/\D+/g, ''), 10) || 0))
console.log('[pptx] slides found:', names.length, '| first/last:', names[0], names[names.length - 1])
