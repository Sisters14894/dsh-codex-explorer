// Client bundle entry (esbuild → classic-script compatible IIFE):
// 1. assign the vendored viewer libraries as window globals,
// 2. then register the plugin client.
import './vendor-globals.js';
import * as pptxLib from './pptx-lib.es.js';
window.pptxRenderer = pptxLib;
import './client.js';
