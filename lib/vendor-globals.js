// Window globals for the vendored viewer libraries, assigned while the
// client bundle executes — in-app loads never fetch the vendor route.
// The jszip copy here is the same module instance docx-preview's UMD
// `require("jszip")` resolves to (esbuild --alias), so both share one zip.
import JSZip from './vendor/jszip.min.js';
import * as docxNs from './vendor/docx-preview.min.js';
import XLSX from './vendor/xlsx.full.min.js';
import hljs from './vendor/highlight.min.js';

globalThis.JSZip = JSZip;
globalThis.docx = docxNs;
globalThis.XLSX = XLSX;
globalThis.hljs = hljs;
