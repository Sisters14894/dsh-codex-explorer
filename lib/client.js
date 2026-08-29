/**
 * dsh-codex-explorer client half: a Codex-style explorer tab for the
 * BetterSidebar workbench. Registers two tab types through the
 * `ctx.betterSidebar` service:
 *
 * - `codex-explorer:explorer` — a lazy directory tree over the WHOLE
 *   filesystem (no session-workspace fence), with an address bar, drive
 *   picker, home/up/refresh, per-row reveal/open actions, and position
 *   persistence through the tab's `meta`.
 * - `codex-explorer:file` — a hidden viewer tab for files opened from the
 *   explorer: text, Markdown (built-in renderer, DOM-built so no
 *   innerHTML/XSS surface), images, PDF, HTML sandbox preview, A/V, and a
 *   download card for anything binary.
 *
 * All data comes from the plugin's own /codexfs routes; externals are the
 * runtime's static module table only (react).
 */
window.__ModuleLoader__.load({
	id: "dsh-codex-explorer",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var react = require("react");
		var h = react.createElement;

		// ── Shared helpers ──────────────────────────────────────────────────

		/** Bilingual label from the live locale snapshot (zh family → the zh string). */
		function tOf(ctx, zh, en) {
			try {
				var active = ctx.locale && ctx.locale.getSnapshot ? ctx.locale.getSnapshot().active : "en";
				return typeof active === "string" && active.startsWith("zh") ? zh : en;
			} catch (_e) {
				return en;
			}
		}

		/** POST one /codexfs/api method; throws on the error envelope or HTTP failure. */
		async function api(method, payload) {
			var res = await fetch("/codexfs/api/" + method, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload || {}),
			});
			var json = null;
			try {
				json = await res.json();
			} catch (_e) {
				/* fall through to the status check */
			}
			if (!res.ok || !json || json.ok !== true) {
				var message = json && json.error && json.error.message ? json.error.message : "HTTP " + res.status;
				throw new Error(message);
			}
			return json.value;
		}

		/** The media URL for an absolute path (images/pdf/html/av previews). */
		function fileUrl(path, download) {
			return "/codexfs/file?path=" + encodeURIComponent(path) + (download ? "&download=1" : "");
		}

		/** Join a maybe-relative link target onto the markdown file's directory. */
		function resolveLinkTarget(target, baseDir) {
			if (/^(https?:|data:|blob:|mailto:)/i.test(target)) return { kind: "remote", url: target };
			if (/^[A-Za-z]:[\\/]/.test(target) || target.startsWith("/") || target.startsWith("\\\\")) {
				return { kind: "local", path: target.replaceAll("/", "\\") };
			}
			var base = (baseDir || "").replace(/[\\/]+$/, "");
			return { kind: "local", path: (base ? base + "\\" : "") + target.replaceAll("/", "\\") };
		}

		function formatBytes(n) {
			if (typeof n !== "number" || !isFinite(n)) return "";
			if (n < 1024) return n + " B";
			var units = ["KB", "MB", "GB", "TB"];
			var value = n;
			for (var i = 0; i < units.length; i++) {
				value = value / 1024;
				if (value < 1024 || i === units.length - 1) return value >= 100 ? Math.round(value) + " " + units[i] : value.toFixed(1) + " " + units[i];
			}
			return n + " B";
		}

		function baseName(path) {
			var at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
			return at === -1 ? path : path.slice(at + 1);
		}

		/** The drive prefix of a Windows path ('D:'), or '' elsewhere. */
		function driveOf(path) {
			var match = /^[A-Za-z]:/.exec(path);
			return match ? match[0].toUpperCase() : "";
		}

		var IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"];
		var AUDIO_EXTS = ["mp3", "wav", "ogg", "flac", "m4a"];
		var VIDEO_EXTS = ["mp4", "webm", "mov", "mkv"];
		var MARKDOWN_EXTS = ["md", "markdown", "mdown", "mkd"];
		// Office 三件套（新格式；旧 .doc/.ppt 是二进制格式，落到下载卡片并提示）
		var DOCX_EXTS = ["docx"];
		var XLSX_EXTS = ["xlsx", "xlsm", "xls", "csv", "ods"];
		var PPTX_EXTS = ["pptx"];
		// 代码/配置文件 → highlight.js 语言（common 包内的语言名）
		var CODE_LANGS = {
			js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
			ts: "typescript", tsx: "typescript", mts: "typescript",
			py: "python", pyw: "python", rb: "ruby", php: "php", swift: "swift",
			c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hxx: "cpp",
			cs: "csharp", java: "java", go: "go", rs: "rust", kt: "kotlin", kts: "kotlin",
			lua: "lua", pl: "perl", pm: "perl", r: "r", dart: "dart", vb: "vbnet",
			sh: "bash", bash: "bash", zsh: "bash", fish: "bash", bat: "bat", cmd: "bat", ps1: "powershell", psm1: "powershell",
			sql: "sql", xml: "xml", svg: "xml", xaml: "xml", csproj: "xml", plist: "xml",
			html: "xml", htm: "xml", md: "markdown", markdown: "markdown",
			css: "css", scss: "scss", less: "less",
			json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", cfg: "ini", conf: "ini",
			mak: "makefile", mk: "makefile", diff: "diff", patch: "diff", gradle: "groovy",
		};
		var extOf = function (path) {
			var at = path.lastIndexOf(".");
			if (at === -1) return "";
			var ext = path.slice(at + 1).toLowerCase();
			return ext.indexOf("/") !== -1 || ext.indexOf("\\") !== -1 ? "" : ext;
		};
		var PLUGIN_VERSION = "0.3.0";

		/** The plugin's own fenced vendor route (name-allowlisted server side). */
		function vendorUrl(name) {
			return "/codexfs/vendor/" + name + "?v=" + PLUGIN_VERSION;
		}

		/** Inject a classic <script> once; concurrent callers share the promise. */
		var scriptPromises = {};
		function loadScript(name) {
			var existing = scriptPromises[name];
			if (existing) return existing;
			existing = new Promise(function (resolve, reject) {
				var el = document.createElement("script");
				el.src = vendorUrl(name);
				el.async = true;
				el.addEventListener("load", function () { resolve(); }, { once: true });
				el.addEventListener("error", function () {
					delete scriptPromises[name];
					reject(new Error("脚本加载失败: " + name));
				}, { once: true });
				document.head.append(el);
			});
			scriptPromises[name] = existing;
			return existing;
		}

		/** Fetch a file's raw bytes as an ArrayBuffer through the media route. */
		function fetchBuffer(path) {
			return fetch(fileUrl(path)).then(function (res) {
				if (!res.ok) throw new Error("HTTP " + res.status);
				return res.arrayBuffer();
			});
		}

		// ── Icons (inline SVG, no react-icons dependency) ───────────────────

		function svg(paths, size, filled) {
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: filled ? "currentColor" : "none",
					stroke: filled ? "none" : "currentColor",
					strokeWidth: 2,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": true,
				},
				paths,
			);
		}
		function pathEl(d) {
			return h("path", { d });
		}
		var icons = {
			folder: function (size) {
				return svg([pathEl("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z")], size, true);
			},
			folderOpen: function (size) {
				return svg([pathEl("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H6.5L4 19H5a2 2 0 0 1-2-2z"), pathEl("M6.7 10.5h14.1a1 1 0 0 1 .97 1.24l-1.9 7.5a1 1 0 0 1-.97.76H4a1 1 0 0 1-.97-1.24l1.9-7.5a1 1 0 0 1 .97-.76z")], size);
			},
			file: function (size) {
				return svg([pathEl("M6 3h8l4 4v14H6z"), pathEl("M14 3v4h4")], size);
			},
			chevron: function (size) {
				return svg([pathEl("M9 6l6 6-6 6")], size);
			},
			home: function (size) {
				return svg([pathEl("M3 11l9-8 9 8"), pathEl("M5 10v10h5v-6h4v6h5V10")], size);
			},
			up: function (size) {
				return svg([pathEl("M12 19V5"), pathEl("M5 12l7-7 7 7")], size);
			},
			refresh: function (size) {
				return svg([pathEl("M21 12a9 9 0 1 1-2.64-6.36"), pathEl("M21 3v6h-6")], size);
			},
			reveal: function (size) {
				return svg([pathEl("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"), pathEl("M10 13h4")], size);
			},
			external: function (size) {
				return svg([pathEl("M14 4h6v6"), pathEl("M20 4l-9 9"), pathEl("M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5")], size);
			},
			copy: function (size) {
				return svg([pathEl("M9 9h11v11H9z"), pathEl("M5 15H4V4h11v1")], size);
			},
			download: function (size) {
				return svg([pathEl("M12 3v12"), pathEl("M7 10l5 5 5-5"), pathEl("M4 19h16")], size);
			},
			dot: function (size) {
				return svg([h("circle", { cx: 12, cy: 12, r: 4 })], size, true);
			},
		};

		// ── Markdown renderer (DOM-built; never innerHTML) ──────────────────

		var INLINE_PATTERN = [
			"(?<img>!\\[(?<ialt>[^\\]]*)\\]\\((?<iurl>[^)\\s]+)(?:\\s+\"[^\"]*\")?\\))",
			"(?<link>\\[(?<ltext>[^\\]]+)\\]\\((?<lurl>[^)\\s]+)(?:\\s+\"[^\"]*\")?\\))",
			"(?<code>`(?<cbody>[^`\\n]+)`)",
			"(?<bold>\\*\\*(?<bbody>[\\s\\S]*?\\S)\\*\\*)",
			"(?<strike>~~(?<sbody>[\\s\\S]*?\\S)~~)",
			"(?<italic>\\*(?<ibody>[^*\\n]*?\\S)\\*)",
			"(?<auto><(?<aurl>https?:\\/\\/[^>\\s]+)>)",
		].join("|");

		// Safety fuse: pathological input must cost memory, never the page.
		var INLINE_OUTPUT_CAP = 8000;

		function mdInline(src, baseDir, keyPrefix) {
			var out = [];
			if (typeof src !== "string" || src === "") return out;
			// A FRESH regex per call: this function recurses (bold/italic/link
			// bodies re-enter it), and a shared /g regex's lastIndex would be
			// reset by the inner call — the outer loop then re-matches the same
			// token forever and freezes the renderer.
			var re = new RegExp(INLINE_PATTERN, "g");
			var last = 0;
			var match;
			var key = 0;
			var pushText = function (text) {
				if (text) out.push(text);
			};
			while ((match = re.exec(src)) !== null) {
				if (match.index > last) pushText(src.slice(last, match.index));
				last = match.index + match[0].length;
				var g = match.groups;
				var keyHere = keyPrefix + "-" + key++;
				if (g.img !== undefined) {
					out.push(h(MdImage, { key: keyHere, target: g.iurl, alt: g.ialt, baseDir }));
				} else if (g.link !== undefined) {
					var resolved = resolveLinkTarget(g.lurl, baseDir);
					if (resolved.kind === "remote") {
						out.push(h("a", { key: keyHere, href: resolved.url, target: "_blank", rel: "noreferrer noopener", class: "dce-md-link" }, mdInline(g.ltext, baseDir, keyHere)));
					} else {
						out.push(h("span", { key: keyHere, class: "dce-md-link dce-md-link-local", title: resolved.path }, mdInline(g.ltext, baseDir, keyHere)));
					}
				} else if (g.code !== undefined) {
					out.push(h("code", { key: keyHere, class: "dce-md-code-inline" }, g.cbody));
				} else if (g.bold !== undefined) {
					out.push(h("strong", { key: keyHere }, mdInline(g.bbody, baseDir, keyHere)));
				} else if (g.strike !== undefined) {
					out.push(h("del", { key: keyHere }, mdInline(g.sbody, baseDir, keyHere)));
				} else if (g.italic !== undefined) {
					out.push(h("em", { key: keyHere }, mdInline(g.ibody, baseDir, keyHere)));
				} else if (g.auto !== undefined) {
					out.push(h("a", { key: keyHere, href: g.aurl, target: "_blank", rel: "noreferrer noopener", class: "dce-md-link" }, g.aurl));
				}
				if (out.length > INLINE_OUTPUT_CAP) {
					out.push("…");
					break;
				}
			}
			if (last < src.length) pushText(src.slice(last));
			return out;
		}

		/** An <img> that degrades to an alt placeholder when the file is missing/unreadable. */
		function MdImage(props) {
			var _a = react.useState(false), broken = _a[0], setBroken = _a[1];
			if (broken) return h("span", { class: "dce-md-img-broken", title: props.target }, "🖼 " + (props.alt || props.target));
			var resolved = resolveLinkTarget(props.target, props.baseDir);
			var src = resolved.kind === "local" ? fileUrl(resolved.path) : resolved.url;
			return h("img", { class: "dce-md-img", src, alt: props.alt || "", title: resolved.kind === "local" ? resolved.path : resolved.url, onError: function () { setBroken(true); } });
		}

		function splitCells(row) {
			var line = row.trim();
			if (line.startsWith("|")) line = line.slice(1);
			if (line.endsWith("|")) line = line.slice(0, -1);
			return line.split(/(?<!\\)\|/).map(function (cell) { return cell.trim().replaceAll("\\|", "|"); });
		}

		/** Fence info language → highlight.js language (first word of the info string). */
		var FENCE_LANGS = Object.assign({}, CODE_LANGS, { python3: "python", shell: "bash", console: "bash", golang: "go", json5: "json", docker: "dockerfile" });

		/** Highlighted fenced code block for markdown (plain <pre> when unknown). */
		function MdCodeBlock(props) {
			var lang = FENCE_LANGS[String(props.lang || "").toLowerCase()];
			var result = useHighlightedHtml(props.code, lang);
			var body = result[1]
				? h("code", { class: "hljs", dangerouslySetInnerHTML: { __html: result[1] } })
				: props.code;
			return h("pre", { key: props.key, class: "dce-md-pre" }, body);
		}

		function mdBlocks(lines, baseDir, keyPrefix) {
			var out = [];
			var i = 0;
			var key = 0;
			var nextKey = function () { return keyPrefix + "b" + key++; };
			while (i < lines.length) {
				if (out.length > 4000) {
					out.push(h("p", { key: nextKey(), class: "dce-md-p" }, "…"));
					break;
				}
				var line = lines[i];
				if (line.trim() === "") {
					i++;
					continue;
				}
				// Fenced code block.
				var fence = /^\s*(```|~~~)\s*(\S*)\s*$/.exec(line);
				if (fence) {
					var closing = new RegExp("^\\s*" + fence[1] + "\\s*$");
					var body = [];
					i++;
					while (i < lines.length && !closing.test(lines[i])) {
						body.push(lines[i]);
						i++;
					}
					i++; // consume the closing fence (or run off the end)
					out.push(h(MdCodeBlock, { key: nextKey(), code: body.join("\n"), lang: fence[2] || "" }));
					continue;
				}
				// Heading.
				var heading = /^(#{1,6})\s+(.*)$/.exec(line);
				if (heading) {
					var tag = "h" + heading[1].length;
					out.push(h(tag, { key: nextKey(), class: "dce-md-h" }, mdInline(heading[2].replace(/\s+#+\s*$/, ""), baseDir, nextKey())));
					i++;
					continue;
				}
				// Horizontal rule.
				if (/^\s{0,3}((?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/.test(line)) {
					out.push(h("hr", { key: nextKey(), class: "dce-md-hr" }));
					i++;
					continue;
				}
				// Blockquote.
				if (/^\s*>/.test(line)) {
					var quoted = [];
					while (i < lines.length && /^\s*>/.test(lines[i])) {
						quoted.push(lines[i].replace(/^\s*>\s?/, ""));
						i++;
					}
					out.push(h("blockquote", { key: nextKey(), class: "dce-md-quote" }, mdBlocks(quoted, baseDir, nextKey())));
					continue;
				}
				// Table (header row + |---| separator).
				if (line.indexOf("|") !== -1 && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf("-") !== -1) {
					var headCells = splitCells(lines[i]);
					var aligns = splitCells(lines[i + 1]).map(function (cell) {
						if (/^:-+:$/.test(cell)) return "center";
						if (/^-+:$/.test(cell)) return "right";
						return "left";
					});
					i += 2;
					var rows = [];
					while (i < lines.length && lines[i].indexOf("|") !== -1 && lines[i].trim() !== "") {
						rows.push(splitCells(lines[i]));
						i++;
					}
					out.push(
						h(
							"table",
							{ key: nextKey(), class: "dce-md-table" },
							h(
								"thead",
								null,
								h(
									"tr",
									null,
									headCells.map(function (cell, ci) {
										return h("th", { key: ci, style: { textAlign: aligns[ci] || "left" } }, mdInline(cell, baseDir, nextKey()));
									}),
								),
							),
							h(
								"tbody",
								null,
								rows.map(function (row, ri) {
									return h(
										"tr",
										{ key: ri },
										headCells.map(function (_cell, ci) {
											return h("td", { key: ci, style: { textAlign: aligns[ci] || "left" } }, mdInline(row[ci] || "", baseDir, nextKey()));
										}),
									);
								}),
							),
						),
					);
					continue;
				}
				// List (unordered / ordered / task, with 2-space indent nesting).
				var listItem = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
				if (listItem) {
					var items = [];
					while (i < lines.length) {
						var itemMatch = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i]);
						if (itemMatch === null) break;
						items.push({ indent: itemMatch[1].length, ordered: /\d/.test(itemMatch[2][0]), marker: itemMatch[2], text: itemMatch[3] });
						i++;
					}
					var renderLevel = function (start, indent, listKey) {
						var ordered = items[start].ordered;
						var children = [];
						var index = start;
						while (index < items.length && items[index].indent >= indent) {
							if (items[index].indent > indent) {
								var next = renderLevel(index, items[index].indent, listKey + "n" + index);
								children.push(next.element);
								index = next.index;
								continue;
							}
							var item = items[index];
							var task = /^\[( |x|X)\]\s+(.*)$/.exec(item.text);
							var content;
							if (task) {
								content = [
									h("input", { key: "cb", type: "checkbox", disabled: true, checked: task[1].toLowerCase() === "x", class: "dce-md-task" }),
									h("span", { key: "t", class: task[1].toLowerCase() === "x" ? "dce-md-task-done" : undefined }, mdInline(task[2], baseDir, listKey + "i" + index)),
								];
							} else {
								content = mdInline(item.text, baseDir, listKey + "i" + index);
							}
							children.push(h("li", { key: listKey + "l" + index }, content));
							index++;
						}
						return { element: h(ordered ? "ol" : "ul", { key: listKey, class: "dce-md-list" }, children), index };
					};
					out.push(renderLevel(0, items[0].indent, nextKey()).element);
					continue;
				}
				// Paragraph: plain lines until a blank line, a block start, or a
				// setext underline (= underlines to h1, - to h2).
				var paragraph = [line];
				i++;
				var setextLevel = 0;
				while (i < lines.length && lines[i].trim() !== "" && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[i]) && !/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(lines[i])) {
					var setext = /^\s{0,3}(=+|-+)\s*$/.exec(lines[i]);
					if (setext) {
						setextLevel = setext[1][0] === "=" ? 1 : 2;
						i++;
						break;
					}
					paragraph.push(lines[i]);
					i++;
				}
				if (setextLevel > 0) {
					var setextTag = "h" + setextLevel;
					out.push(
						h(setextTag, { key: nextKey(), class: "dce-md-h" }, mdInline(paragraph.join(" "), baseDir, nextKey())),
					);
					continue;
				}
				out.push(
					h(
						"p",
						{ key: nextKey(), class: "dce-md-p" },
						paragraph.flatMap(function (text, pi) {
							var nodes = mdInline(text, baseDir, nextKey() + "p" + pi);
							return pi === 0 ? nodes : [h("br", { key: nextKey() + "br" + pi })].concat(nodes);
						}),
					),
				);
			}
			return out;
		}

		function MarkdownView(props) {
			var lines = String(props.src || "").replace(/\r\n?/g, "\n").split("\n");
			return h("div", { class: "dce-md" }, mdBlocks(lines, props.baseDir, "md"));
		}

		// ── Office & code viewers ───────────────────────────────────────────

		/** Shared async-viewer shell: busy / error / ready slots around a body. */
		function AsyncViewerBody(props) {
			if (props.phase === "error") {
				return h(
					"div",
					{ class: "dce-file-status dce-file-status-error" },
					h("div", null, props.error || props.t("预览失败", "Preview failed")),
					props.fallback,
				);
			}
			if (props.phase !== "ready") {
				return h("div", { class: "dce-file-status" }, props.t("加载预览组件…", "Loading preview…"));
			}
			return props.children;
		}

		/** Shared highlight.js hook: returns [phase, html]; html is hljs-escaped output or null. */
		function useHighlightedHtml(code, lang) {
			var _a = react.useState("loading"), phase = _a[0], setPhase = _a[1];
			var _b = react.useState(null), html = _b[0], setHtml = _b[1];
			react.useEffect(
				function () {
					if (!lang) {
						setHtml(null);
						setPhase("ready");
						return;
					}
					var cancelled = false;
					loadScript("hljs")
						.then(function () {
							if (cancelled) return;
							var hljs = window.hljs;
							try {
								if (hljs && hljs.getLanguage(lang)) {
									setHtml(hljs.highlight(code, { language: lang, ignoreIllegals: true }).value);
								} else {
									setHtml(null);
								}
							} catch (_e) {
								setHtml(null);
							}
							setPhase("ready");
						})
						.catch(function () {
							if (!cancelled) setPhase("ready");
						});
					return function () {
						cancelled = true;
					};
				},
				[code, lang],
			);
			return [phase, html];
		}

		/** Display cap for the code viewer: pathological files cost lines, never the tab. */
		var CODE_VIEW_LINE_CAP = 8000;

		/** Source-code view like an editor: line-number gutter + highlight.js theme colors. */
		function CodeView(props) {
			var code = String(props.content || "");
			var allLines = code.split("\n");
			var truncatedLines = allLines.length > CODE_VIEW_LINE_CAP;
			var shownCode = truncatedLines ? allLines.slice(0, CODE_VIEW_LINE_CAP).join("\n") : code;
			var lang = CODE_LANGS[props.ext];
			var result = useHighlightedHtml(shownCode, lang);
			var gutter = [];
			for (var n = 1; n <= allLines.length && n <= CODE_VIEW_LINE_CAP; n++) gutter.push(n);
			return h(
				"div",
				{ class: "dce-codewrap" },
				truncatedLines
					? h("div", { class: "dce-truncated" }, props.t("仅显示前 " + CODE_VIEW_LINE_CAP + " 行（共 " + allLines.length + " 行）", "Showing first " + CODE_VIEW_LINE_CAP + " of " + allLines.length + " lines"))
					: null,
				h(
					"div",
					{ class: "dce-code-scroll" },
					h(
						"div",
						{ class: "dce-code-inner" },
						h("pre", { class: "dce-gutter", "aria-hidden": true }, gutter.join("\n")),
						h(
							"pre",
							{ class: "dce-text dce-code" },
							result[1]
								? h("code", { class: "hljs", dangerouslySetInnerHTML: { __html: result[1] } })
								: shownCode,
						),
					),
				),
			);
		}

		// ── Office → PDF conversion (local PowerPoint/Word via the host API) ─

		/** Shared shell: convert the Office file to PDF with the local app, show it;
		 * on any failure fall back to the built-in embedded preview (with the
		 * conversion error shown, so failures are never silent). */
		function OfficePdfGate(props) {
			var t = props.t;
			var _a = react.useState("converting"), phase = _a[0], setPhase = _a[1];
			var _b = react.useState(null), pdfPath = _b[0], setPdfPath = _b[1];
			var _c = react.useState(null), convertError = _c[0], setConvertError = _c[1];
			react.useEffect(
				function () {
					var cancelled = false;
					setPhase("converting");
					setPdfPath(null);
					setConvertError(null);
					api("convert", { path: props.path })
						.then(function (value) {
							if (cancelled) return;
							setPdfPath(value.pdf);
							setPhase("ready");
						})
						.catch(function (caught) {
							if (!cancelled) {
								setConvertError(String(caught.message || caught));
								setPhase("fallback");
							}
						});
					return function () {
						cancelled = true;
					};
				},
				[props.path],
			);
			if (phase === "fallback") {
				return h(
					"div",
					{ class: "dce-root dce-fallback-wrap" },
					convertError
						? h("div", { class: "dce-error-strip" }, t("本机 Office 转 PDF 失败，已回退到内嵌预览：", "Local Office→PDF failed, fell back to the embedded preview:") + " " + convertError)
						: null,
					props.fallback,
				);
			}
			if (phase === "ready") {
				return h("iframe", { class: "dce-file-frame", src: fileUrl(pdfPath), title: baseName(props.path) });
			}
			return h(
				"div",
				{ class: "dce-file-status" },
				h("div", null, t("正在调用本机 Office 将其转换为 PDF…", "Converting to PDF with the local Office app…")),
				h("div", { class: "dce-row-dim" }, baseName(props.path)),
			);
		}

		/** Word (.docx) via docx-preview; renders into a plain DOM container. */
		function DocxEmbeddedView(props) {
			var t = props.t;
			var _a = react.useState("loading"), phase = _a[0], setPhase = _a[1];
			var _b = react.useState(null), error = _b[0], setError = _b[1];
			var containerRef = react.useRef(null);
			react.useEffect(
				function () {
					var cancelled = false;
					var container = null;
					setPhase("loading");
					setError(null);
					loadScript("jszip")
						.then(function () { return loadScript("docx-preview"); })
						.then(function () { return fetchBuffer(props.path); })
						.then(function (buffer) {
							if (cancelled || !containerRef.current) return;
							container = containerRef.current;
							container.textContent = "";
							return window.docx.renderAsync(buffer, container, null, { inWrapper: true, ignoreLastRenderedPageBreak: true }).then(function () {
								if (!cancelled) setPhase("ready");
							});
						})
						.catch(function (caught) {
							if (!cancelled) {
								setError(String(caught.message || caught));
								setPhase("error");
							}
						});
					return function () {
						cancelled = true;
						if (container !== null) container.textContent = "";
					};
				},
				[props.path],
			);
			return h(
				AsyncViewerBody,
				{ phase, error, t, fallback: h("a", { class: "dce-btn dce-btn-link", href: fileUrl(props.path, true), download: baseName(props.path) }, icons.download(13), " ", t("下载", "Download")) },
				h("div", { class: "dce-office-scroll" }, h("div", { class: "dce-docx", ref: containerRef })),
			);
		}

		/** Excel/CSV/ODS via SheetJS: sheet tabs + first rows as a text table. */
		function XlsxView(props) {
			var t = props.t;
			var MAX_ROWS = 500;
			var MAX_COLS = 60;
			var _a = react.useState("loading"), phase = _a[0], setPhase = _a[1];
			var _b = react.useState(null), error = _b[0], setError = _b[1];
			var _c = react.useState(null), book = _c[0], setBook = _c[1];
			var _d = react.useState(""), current = _d[0], setCurrent = _d[1];
			react.useEffect(
				function () {
					var cancelled = false;
					setPhase("loading");
					setError(null);
					setBook(null);
					loadScript("xlsx")
						.then(function () { return fetchBuffer(props.path); })
						.then(function (buffer) {
							if (cancelled) return;
							var wb = window.XLSX.read(buffer, { type: "array", cellDates: false });
							var first = wb.SheetNames[0] || "";
							setBook(wb);
							setCurrent(first);
							setPhase("ready");
						})
						.catch(function (caught) {
							if (!cancelled) {
								setError(String(caught.message || caught));
								setPhase("error");
							}
						});
					return function () {
						cancelled = true;
					};
				},
				[props.path],
			);
			var table = null;
			if (phase === "ready" && book !== null && current !== "") {
				var sheet = book.Sheets[current];
				if (sheet === undefined) {
					table = h("div", { class: "dce-file-status" }, t("空工作表", "Empty sheet"));
				} else {
					var matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
					var shown = matrix.slice(0, MAX_ROWS);
					var truncated = matrix.length > MAX_ROWS || (matrix[0] && matrix[0].length > MAX_COLS);
					table = h(
						"div",
						{ class: "dce-office-scroll" },
						truncated ? h("div", { class: "dce-truncated" }, t("仅显示前 " + MAX_ROWS + " 行 × " + MAX_COLS + " 列", "Showing first " + MAX_ROWS + " rows × " + MAX_COLS + " cols")) : null,
						h(
							"table",
							{ class: "dce-sheet" },
							h(
								"tbody",
								null,
								shown.map(function (row, ri) {
									return h(
										"tr",
										{ key: ri },
										h("td", { class: "dce-sheet-head" }, String(ri + 1)),
										row.slice(0, MAX_COLS).map(function (cell, ci) {
											return h("td", { key: ci }, String(cell));
										}),
									);
								}),
							),
						),
					);
				}
			}
			return h(
				AsyncViewerBody,
				{ phase, error, t, fallback: h("a", { class: "dce-btn dce-btn-link", href: fileUrl(props.path, true), download: baseName(props.path) }, icons.download(13), " ", t("下载", "Download")) },
				h(
					"div",
					{ class: "dce-sheet-root" },
					phase === "ready" && book !== null && book.SheetNames.length > 1
						? h(
								"div",
								{ class: "dce-sheet-tabs" },
								book.SheetNames.map(function (name) {
									return h(
										"button",
										{
											key: name,
											class: "dce-btn" + (name === current ? " dce-sheet-tab-active" : ""),
											onClick: function () { setCurrent(name); },
										},
										name,
									);
								}),
							)
						: null,
					table,
				),
			);
		}

		/** PowerPoint (.pptx) outline preview: per-slide text runs via JSZip. */
		function PptxEmbeddedView(props) {
			var t = props.t;
			var MAX_SLIDES = 80;
			var _a = react.useState("loading"), phase = _a[0], setPhase = _a[1];
			var _b = react.useState(null), error = _b[0], setError = _b[1];
			var _c = react.useState(null), slides = _c[0], setSlides = _c[1];
			react.useEffect(
				function () {
					var cancelled = false;
					setPhase("loading");
					setError(null);
					setSlides(null);
					loadScript("jszip")
						.then(function () { return fetchBuffer(props.path); })
						.then(function (buffer) { return window.JSZip.loadAsync(buffer); })
						.then(async function (zip) {
							var names = Object.keys(zip.files)
								.filter(function (name) { return /^ppt\/slides\/slide\d+\.xml$/.test(name); })
								.sort(function (a, b) {
									return (parseInt(a.replace(/\D+/g, ""), 10) || 0) - (parseInt(b.replace(/\D+/g, ""), 10) || 0);
								});
							var parser = new DOMParser();
							var out = [];
							for (var i = 0; i < names.length && i < MAX_SLIDES; i++) {
								var xml = await zip.file(names[i]).async("string");
								var doc = parser.parseFromString(xml, "application/xml");
								var paragraphs = [];
								var pNodes = doc.getElementsByTagName("a:p");
								for (var pi = 0; pi < pNodes.length; pi++) {
									var runs = pNodes[pi].getElementsByTagName("a:t");
									var line = "";
									for (var ri = 0; ri < runs.length; ri++) line += runs[ri].textContent || "";
									if (line.trim() !== "") paragraphs.push(line.trim());
								}
								out.push({ index: i + 1, lines: paragraphs });
							}
							if (cancelled) return;
							setSlides(out);
							setPhase("ready");
						})
						.catch(function (caught) {
							if (!cancelled) {
								setError(String(caught.message || caught));
								setPhase("error");
							}
						});
					return function () {
						cancelled = true;
					};
				},
				[props.path],
			);
			var total = slides === null ? 0 : slides.length;
			return h(
				AsyncViewerBody,
				{ phase, error, t, fallback: h("a", { class: "dce-btn dce-btn-link", href: fileUrl(props.path, true), download: baseName(props.path) }, icons.download(13), " ", t("下载", "Download")) },
				h(
					"div",
					{ class: "dce-office-scroll" },
					slides === null
						? null
						: h(
								"div",
								{ class: "dce-slides" },
								h("div", { class: "dce-truncated" }, t("简易文字大纲（本机 Office 转换不可用时的回退）· 共 " + total + " 页", "Outline fallback (local Office conversion unavailable) · " + total + " slides")),
								slides.map(function (slide) {
									return h(
										"div",
										{ key: slide.index, class: "dce-slide" },
										h("div", { class: "dce-slide-num" }, t("幻灯片 " + slide.index, "Slide " + slide.index)),
										slide.lines.length === 0
											? h("div", { class: "dce-slide-line dce-row-dim" }, t("（无文本）", "(no text)"))
											: slide.lines.map(function (line, li) {
												return h("div", { key: li, class: "dce-slide-line" }, line);
											}),
									);
								}),
							),
				),
			);
		}

		// ── Explorer tab ────────────────────────────────────────────────────

		function ExplorerView(props) {
			var ctx = props.ctx;
			var scope = props.scope;
			var tab = props.tab;
			var service = ctx.betterSidebar;
			var t = function (zh, en) { return tOf(ctx, zh, en); };

			var _a = react.useState(null), rootsInfo = _a[0], setRootsInfo = _a[1];
			var _b = react.useState(null), root = _b[0], setRoot = _b[1];
			var _c = react.useState({}), children = _c[0], setChildren = _c[1]; // path → entries[]
			var _d = react.useState({}), listingMeta = _d[0], setListingMeta = _d[1]; // path → {truncated}
			var _e = react.useState({}), expandedMap = _e[0], setExpandedMap = _e[1]; // path → true
			var _f = react.useState({}), loadingMap = _f[0], setLoadingMap = _f[1]; // path → true
			var _g = react.useState({}), errorMap = _g[0], setErrorMap = _g[1]; // path → message
			var _h = react.useState(""), input = _h[0], setInput = _h[1];
			var _i = react.useState(null), loadError = _i[0], setLoadError = _i[1];
			var initialRef = react.useRef(false);

			var loadDir = react.useCallback(
				function (target) {
					setLoadingMap(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[target, true]])); });
					return api("list", { path: target })
						.then(function (value) {
							setChildren(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[target, value.entries]])); });
							setListingMeta(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[target, { truncated: value.truncated === true }]])); });
							setErrorMap(function (prev) {
								var next = Object.assign({}, prev);
								delete next[target];
								return next;
							});
							setLoadError(null);
						})
						.catch(function (error) {
							setErrorMap(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[target, String(error.message || error)]])); });
						})
						.finally(function () {
							setLoadingMap(function (prev) {
								var next = Object.assign({}, prev);
								delete next[target];
								return next;
							});
						});
				},
				[],
			);

			/** Navigate the tree root (address bar / up / home / drive) and persist it in the tab meta. */
			var navigate = react.useCallback(
				function (target) {
					if (!target) return;
					var normalized = target.replaceAll("/", "\\");
					setRoot(normalized);
					setInput(normalized);
					if (service && service.updateTab) service.updateTab(tab.id, { meta: { root: normalized } });
					loadDir(normalized).then(function () {
						setExpandedMap(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[normalized, true]])); });
					});
				},
				[tab.id, service, loadDir],
			);

			// First mount: resolve roots, then the initial root (persisted meta → session cwd → home).
			react.useEffect(function () {
				if (initialRef.current) return;
				initialRef.current = true;
				var cancelled = false;
				api("roots", {})
					.then(function (info) {
						if (cancelled) return;
						setRootsInfo(info);
						var candidate = (tab.meta && tab.meta.root) || scope.cwd || info.home;
						var attempt = function (target) {
							return api("list", { path: target }).then(function (value) {
								return { target, entries: value.entries, truncated: value.truncated === true };
							});
						};
						attempt(candidate)
							.catch(function () {
								if (candidate !== info.home) return attempt(info.home);
								throw new Error("home unreadable");
							})
							.then(function (first) {
								if (cancelled) return;
								setRootsInfo(info);
								setRoot(first.target);
								setInput(first.target);
								setChildren(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[first.target, first.entries]])); });
								setListingMeta(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[first.target, { truncated: first.truncated }]])); });
								setExpandedMap(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[first.target, true]])); });
							})
							.catch(function (error) {
								if (!cancelled) setLoadError(String(error.message || error));
							});
					})
					.catch(function (error) {
						if (!cancelled) setLoadError(String(error.message || error));
					});
				return function () {
					cancelled = true;
				};
			}, []);

			var toggle = react.useCallback(
				function (entry) {
					if (!entry.dir) {
						service.openTab({ type: "codex-explorer:file", title: entry.name, path: entry.path, id: "codex-explorer:file:" + entry.path });
						return;
					}
					var isOpen = expandedMap[entry.path] === true;
					if (isOpen) {
						setExpandedMap(function (prev) {
							var next = Object.assign({}, prev);
							delete next[entry.path];
							return next;
						});
					} else {
						setExpandedMap(function (prev) { return Object.assign({}, prev, (0, Object.fromEntries)([[entry.path, true]])); });
						if (children[entry.path] === undefined) loadDir(entry.path);
					}
				},
				[expandedMap, children, loadDir, service],
			);

			var refresh = react.useCallback(
				function () {
					var targets = [root].concat(
						Object.keys(expandedMap).filter(function (path) { return path !== root && expandedMap[path] === true; }),
					);
					setChildren({});
					Promise.all(targets.map(function (target) { return loadDir(target); })).catch(function () {});
				},
				[root, expandedMap, loadDir],
			);

			var reveal = function (path) {
				api("reveal", { path }).catch(function (error) { setLoadError(String(error.message || error)); });
			};
			var openExternal = function (path) {
				api("open", { path }).catch(function (error) { setLoadError(String(error.message || error)); });
			};
			var copyPath = function (path) {
				if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(path).catch(function () {});
			};

			var parentOfPath = function (path) {
				var normalized = path.replaceAll("/", "\\");
				var at = normalized.lastIndexOf("\\");
				if (at <= 0) return null;
				var parent = normalized.slice(0, at);
				return parent.endsWith(":") ? parent + "\\" : parent;
			};

			/** One tree row (recursive). */
			var renderRow = function (entry, depth, key) {
				var isOpen = expandedMap[entry.path] === true;
				var kids = children[entry.path];
				var loading = loadingMap[entry.path] === true;
				var error = errorMap[entry.path];
				var rowChildren = [];
				if (isOpen) {
					if (error !== undefined) {
						rowChildren.push(h("div", { key: "err", class: "dce-row dce-row-error", style: { paddingLeft: 8 + (depth + 1) * 16 } }, error));
					} else if (loading && kids === undefined) {
						rowChildren.push(h("div", { key: "load", class: "dce-row dce-row-dim", style: { paddingLeft: 8 + (depth + 1) * 16 } }, t("加载中…", "Loading…")));
					} else if (kids !== undefined) {
						for (var ki = 0; ki < kids.length; ki++) {
							rowChildren.push(renderRow(kids[ki], depth + 1, key + "c" + ki));
						}
						if (listingMeta[entry.path] && listingMeta[entry.path].truncated) {
							rowChildren.push(h("div", { key: "trunc", class: "dce-row dce-row-dim", style: { paddingLeft: 8 + (depth + 1) * 16 } }, t("条目过多，已截断", "Too many entries, truncated")));
						}
					}
				}
				return h(
					"div",
					{ key },
					h(
						"div",
						{
							class: "dce-row" + (entry.dir ? " dce-row-dir" : ""),
							style: { paddingLeft: 8 + depth * 16 },
							onClick: function () { toggle(entry); },
							title: entry.path,
						},
						h("span", { class: "dce-chevron" + (entry.dir && isOpen ? " dce-chevron-open" : "") }, entry.dir ? icons.chevron(12) : null),
						h("span", { class: "dce-icon" }, entry.dir ? (isOpen ? icons.folderOpen(14) : icons.folder(14)) : icons.file(14)),
						h("span", { class: "dce-name" }, entry.name),
						h(
							"span",
							{ class: "dce-row-actions", onClick: function (event) { event.stopPropagation(); } },
							h("button", { class: "dce-mini", title: t("在文件夹中显示", "Reveal in folder"), onClick: function () { reveal(entry.path); } }, icons.reveal(13)),
							h("button", { class: "dce-mini", title: t("系统默认程序打开", "Open with default app"), onClick: function () { openExternal(entry.path); } }, icons.external(13)),
							h("button", { class: "dce-mini", title: t("复制路径", "Copy path"), onClick: function () { copyPath(entry.path); } }, icons.copy(13)),
						),
					),
					rowChildren,
				);
			};

			var rootEntries = root !== null ? children[root] : undefined;
			var currentDrive = root !== null ? driveOf(root) : "";
			var inputInvalid = input.trim() !== "" && root !== null && input.replaceAll("/", "\\") !== root;

			return h(
				"div",
				{ class: "dce-root" },
				h(
					"div",
					{ class: "dce-toolbar" },
					rootsInfo && rootsInfo.drives && rootsInfo.drives.length > 0
						? h(
								"select",
								{
									class: "dce-drive",
									value: currentDrive,
									title: t("选择驱动器", "Pick drive"),
									onChange: function (event) { navigate(event.target.value + "\\"); },
								},
								rootsInfo.drives.map(function (drive) {
									var letter = drive.replace("\\", "");
									return h("option", { key: drive, value: letter }, letter);
								}),
							)
						: null,
					h("button", { class: "dce-btn", title: t("主目录", "Home"), onClick: function () { rootsInfo && navigate(rootsInfo.home); } }, icons.home(14)),
					h("button", { class: "dce-btn", title: t("上一级", "Up"), disabled: root === null || parentOfPath(root) === null, onClick: function () { var parent = parentOfPath(root); if (parent !== null) navigate(parent); } }, icons.up(14)),
					h("input", {
						class: "dce-address" + (inputInvalid ? " dce-address-dirty" : ""),
						value: input,
						spellCheck: false,
						placeholder: t("输入绝对路径，回车跳转", "Absolute path, Enter to jump"),
						onChange: function (event) { setInput(event.target.value); },
						onKeyDown: function (event) {
							if (event.key === "Enter" && input.trim() !== "") {
								navigate(input.trim());
								event.currentTarget.blur();
							} else if (event.key === "Escape") {
								setInput(root || "");
								event.currentTarget.blur();
							}
						},
					}),
					h("button", { class: "dce-btn", title: t("刷新", "Refresh"), onClick: refresh }, icons.refresh(14)),
				),
				loadError !== null ? h("div", { class: "dce-error-strip" }, loadError) : null,
				h(
					"div",
					{ class: "dce-tree" },
					root === null && loadError === null
						? h("div", { class: "dce-row dce-row-dim" }, t("加载中…", "Loading…"))
						: rootEntries === undefined && root !== null
							? h("div", { class: "dce-row dce-row-dim" }, loadingMap[root] === true ? t("加载中…", "Loading…") : (errorMap[root] || ""))
							: rootEntries !== undefined
								? (rootEntries.length === 0
										? h("div", { class: "dce-row dce-row-dim" }, t("空目录", "Empty folder"))
										: rootEntries.map(function (entry, index) { return renderRow(entry, 0, "r" + index); }))
								: null,
				),
				h(
					"div",
					{ class: "dce-status" },
					h("span", { class: "dce-status-path", title: root || "" }, root || ""),
					rootEntries !== undefined
						? h("span", null, " · " + t(rootEntries.length + " 项", rootEntries.length + " items"))
						: null,
				),
			);
		}

		// ── File viewer tab ─────────────────────────────────────────────────

		function FileView(props) {
			var ctx = props.ctx;
			var tab = props.tab;
			var path = tab.path || "";
			var t = function (zh, en) { return tOf(ctx, zh, en); };
			var ext = extOf(path);

			var _a = react.useState("loading"), phase = _a[0], setPhase = _a[1]; // loading | ready | error
			var _b = react.useState(null), data = _b[0], setData = _b[1]; // read() value
			var _b2 = react.useState(null), error = _b2[0], setError = _b2[1];
			var _c = react.useState(false), rawMode = _c[0], setRawMode = _c[1];
			// Editor state (md / code / plain text files).
			var _c2 = react.useState(false), editing = _c2[0], setEditing = _c2[1];
			var _d = react.useState(""), draft = _d[0], setDraft = _d[1];
			var _e = react.useState(false), saving = _e[0], setSaving = _e[1];
			var _f = react.useState(null), saveError = _f[0], setSaveError = _f[1];

			react.useEffect(
				function () {
					var cancelled = false;
					setPhase("loading");
					setError(null);
					setData(null);
					setRawMode(false);
					setEditing(false);
					setDraft("");
					setSaveError(null);
					var isMedia = IMAGE_EXTS.indexOf(ext) !== -1 || ext === "pdf" || ext === "html" || ext === "htm" || AUDIO_EXTS.indexOf(ext) !== -1 || VIDEO_EXTS.indexOf(ext) !== -1
					|| DOCX_EXTS.indexOf(ext) !== -1 || XLSX_EXTS.indexOf(ext) !== -1 || PPTX_EXTS.indexOf(ext) !== -1;
					if (isMedia) {
						setPhase("ready");
						return function () {
							cancelled = true;
						};
					}
					api("read", { path })
						.then(function (value) {
							if (cancelled) return;
							setData(value);
							setPhase("ready");
						})
						.catch(function (caught) {
							if (cancelled) return;
							setError(String(caught.message || caught));
							setPhase("error");
						});
					return function () {
						cancelled = true;
					};
				},
				[path],
			);

			var reveal = function () {
				api("reveal", { path }).catch(function () {});
			};
			var openExternal = function () {
				api("open", { path }).catch(function () {});
			};
			var copyPath = function () {
				if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(path).catch(function () {});
			};

			// Text files up to the read limit are editable; truncated ones are not
			// (the client only holds a prefix of the bytes).
			var isTextFile = data !== null && data.kind === "text" && data.truncated !== true;
			var dirty = editing && draft !== (data ? data.content : "");
			var startEdit = function () {
				setDraft(data ? data.content : "");
				setSaveError(null);
				setEditing(true);
			};
			var cancelEdit = function () {
				setEditing(false);
				setDraft("");
				setSaveError(null);
			};
			var saveEdit = function () {
				if (saving || !dirty) return;
				setSaving(true);
				setSaveError(null);
				api("write", { path, content: draft, baseMtimeMs: data ? data.mtimeMs : undefined })
					.then(function () {
						// Re-read so the on-disk state, mtime guard and preview resync.
						return api("read", { path }).then(function (fresh) {
							if (fresh.kind === "text") setData(fresh);
						});
					})
					.then(function () {
						setSaving(false);
					})
					.catch(function (caught) {
						setSaving(false);
						setSaveError(String(caught.message || caught));
					});
			};
			var editorKeyDown = function (event) {
				if ((event.ctrlKey || event.metaKey) && (event.key === "s" || event.key === "S")) {
					event.preventDefault();
					saveEdit();
					return;
				}
				if (event.key === "Tab") {
					event.preventDefault();
					var el = event.currentTarget;
					var at = el.selectionStart;
					var next = draft.slice(0, at) + "  " + draft.slice(el.selectionEnd);
					setDraft(next);
					setTimeout(function () { el.setSelectionRange(at + 2, at + 2); }, 0);
				}
			};

			var body = null;
			if (phase === "loading") {
				body = h("div", { class: "dce-file-status" }, t("加载中…", "Loading…"));
			} else if (phase === "error") {
				body = h("div", { class: "dce-file-status dce-file-status-error" }, error || t("读取失败", "Read failed"));
			} else if (IMAGE_EXTS.indexOf(ext) !== -1) {
				body = h("div", { class: "dce-file-center" }, h("img", { class: "dce-file-img", src: fileUrl(path), alt: baseName(path) }));
			} else if (ext === "pdf" || ext === "html" || ext === "htm") {
				body = h("iframe", {
					class: "dce-file-frame",
					src: fileUrl(path),
					title: baseName(path),
					sandbox: ext === "pdf" ? undefined : "allow-scripts allow-modals allow-popups",
				});
			} else if (VIDEO_EXTS.indexOf(ext) !== -1) {
				body = h("div", { class: "dce-file-center" }, h("video", { class: "dce-file-av", src: fileUrl(path), controls: true }));
			} else if (AUDIO_EXTS.indexOf(ext) !== -1) {
				body = h("div", { class: "dce-file-center" }, h("audio", { src: fileUrl(path), controls: true }));
			} else if (DOCX_EXTS.indexOf(ext) !== -1 || ext === "doc") {
				body = h(OfficePdfGate, { path, t, fallback: h(DocxEmbeddedView, { path, t }) });
			} else if (XLSX_EXTS.indexOf(ext) !== -1) {
				body = h(XlsxView, { path, t });
			} else if (PPTX_EXTS.indexOf(ext) !== -1 || ext === "ppt") {
				body = h(OfficePdfGate, { path, t, fallback: h(PptxEmbeddedView, { path, t }) });
			} else if (data && data.kind === "binary") {
				body = h(
					"div",
					{ class: "dce-file-status" },
					h("div", null, t("二进制文件", "Binary file") + " · " + formatBytes(data.size)),
					ext === "pptm" || ext === "docm"
						? h("div", { class: "dce-row-dim" }, t("含宏的 Office 格式不做内嵌转换，请下载后用 WPS / Office 打开", "Macro-enabled Office format: download and open with WPS / Office"))
						: null,
					h(
						"div",
						{ class: "dce-file-actions" },
						h("a", { class: "dce-btn dce-btn-link", href: fileUrl(path, true), download: baseName(path) }, icons.download(13), " ", t("下载", "Download")),
					),
				);
			} else if (data && data.kind === "text") {
				if (editing) {
					body = h("textarea", {
						class: "dce-editor",
						value: draft,
						spellCheck: false,
						placeholder: t("文件内容为空，直接输入即可", "This file is empty — start typing"),
						onChange: function (event) { setDraft(event.target.value); },
						onKeyDown: editorKeyDown,
					});
				} else {
					var isMarkdown = MARKDOWN_EXTS.indexOf(ext) !== -1 && !rawMode;
					body = h(
						"div",
						{ class: "dce-file-body" + (isMarkdown ? " dce-file-body-md" : "") },
						data.truncated
							? h("div", { class: "dce-truncated" }, t("文件过大，仅显示前 " + formatBytes(data.content.length) + "（完整 " + formatBytes(data.size) + "）", "Truncated to first " + formatBytes(data.content.length) + " of " + formatBytes(data.size)))
							: null,
						isMarkdown
							? h(MarkdownView, { src: data.content, baseDir: path.replace(/[\\/][^\\/]+$/, "") })
							: CODE_LANGS[ext] !== undefined
								? h(CodeView, { content: data.content, ext, t })
								: h("pre", { class: "dce-text" }, data.content),
					);
				}
			} else {
				body = h("div", { class: "dce-file-status" }, t("无法预览该文件", "No preview available"));
			}

			var isMarkdown = MARKDOWN_EXTS.indexOf(ext) !== -1;

			return h(
				"div",
				{ class: "dce-root dce-file-root" },
				h(
					"div",
					{ class: "dce-toolbar" },
					h("span", { class: "dce-file-path", title: path }, baseName(path) + (dirty ? " ●" : "")),
					data && typeof data.size === "number" ? h("span", { class: "dce-file-size" }, formatBytes(data.size)) : null,
					h("span", { class: "dce-spacer" }),
					isTextFile
						? (editing
							? [
								h("button", { key: "save", class: "dce-btn", disabled: !dirty || saving, title: t("保存（Ctrl+S）", "Save (Ctrl+S)"), onClick: saveEdit }, saving ? t("保存中…", "Saving…") : t("保存", "Save")),
								dirty ? h("button", { key: "cancel", class: "dce-btn", disabled: saving, onClick: cancelEdit }, t("放弃", "Discard")) : null,
							]
							: [
								isMarkdown ? h("button", { key: "raw", class: "dce-btn", onClick: function () { setRawMode(function (prev) { return !prev; }); } }, rawMode ? t("渲染", "Render") : t("纯文本", "Raw")) : null,
								h("button", { key: "edit", class: "dce-btn", onClick: startEdit }, t("编辑", "Edit")),
							])
						: null,
					h("button", { class: "dce-mini", title: t("复制路径", "Copy path"), onClick: copyPath }, icons.copy(13)),
					h("button", { class: "dce-mini", title: t("在文件夹中显示", "Reveal in folder"), onClick: reveal }, icons.reveal(13)),
					h("button", { class: "dce-mini", title: t("系统默认程序打开", "Open with default app"), onClick: openExternal }, icons.external(13)),
				),
				saveError !== null
					? h(
						"div",
						{ class: "dce-error-strip" },
						h("span", null, saveError),
						h(
							"button",
							{ class: "dce-btn", onClick: function () { cancelEdit(); }, style: { marginLeft: 8 } },
							t("放弃更改", "Discard changes"),
						),
					)
					: null,
				body,
			);
		}

		// ── Styles ──────────────────────────────────────────────────────────

		var CSS = [
			".dce-root{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;font-size:12.5px;line-height:1.5;}",
			".dce-toolbar{display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));flex:none;}",
			".dce-drive{max-width:64px;padding:2px 4px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));border-radius:6px;background:transparent;color:inherit;font:inherit;}",
			".dce-btn{display:inline-flex;align-items:center;gap:4px;padding:3px 7px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap;}",
			".dce-btn:hover{background:var(--dsw-alias-fill-hover,rgba(127,127,127,.14));}",
			".dce-btn:disabled{opacity:.4;cursor:default;}",
			".dce-btn-link{text-decoration:none;}",
			".dce-address{flex:1;min-width:0;padding:3px 8px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));border-radius:6px;background:transparent;color:inherit;font:inherit;}",
			".dce-address:focus{outline:none;border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary,#888));}",
			".dce-address-dirty{border-style:dashed;}",
			".dce-tree{flex:1;min-height:0;overflow:auto;padding:4px 0;user-select:none;}",
			".dce-row{display:flex;align-items:center;gap:4px;padding-right:8px;padding-top:2px;padding-bottom:2px;cursor:pointer;white-space:nowrap;position:relative;}",
			".dce-row:hover{background:var(--dsw-alias-fill-hover,rgba(127,127,127,.14));}",
			".dce-row:hover .dce-row-actions{visibility:visible;}",
			".dce-row-dir .dce-name{font-weight:500;}",
			".dce-row-dim{opacity:.55;cursor:default;}",
			".dce-row-error{color:#c0392b;cursor:default;white-space:normal;}",
			".dce-chevron{display:inline-flex;width:12px;flex:none;opacity:.7;transform:rotate(0deg);transition:transform .12s;}",
			".dce-chevron-open{transform:rotate(90deg);}",
			".dce-icon{display:inline-flex;flex:none;opacity:.85;}",
			".dce-name{overflow:hidden;text-overflow:ellipsis;}",
			".dce-row-actions{margin-left:auto;display:inline-flex;gap:2px;visibility:hidden;flex:none;}",
			".dce-mini{display:inline-flex;align-items:center;padding:2px;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer;opacity:.75;}",
			".dce-mini:hover{background:var(--dsw-alias-fill-hover,rgba(127,127,127,.2));opacity:1;}",
			".dce-status{flex:none;display:flex;gap:4px;align-items:center;padding:3px 10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));opacity:.65;white-space:nowrap;}",
			".dce-status-path{overflow:hidden;text-overflow:ellipsis;direction:rtl;text-align:left;}",
			".dce-error-strip{flex:none;padding:4px 10px;background:rgba(192,57,43,.12);color:#c0392b;white-space:normal;}",
			".dce-file-root{font-size:13px;}",
			".dce-file-path{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
			".dce-file-size{opacity:.6;flex:none;}",
			".dce-spacer{flex:1;}",
			".dce-file-body{flex:1;min-height:0;overflow:auto;}",
			".dce-file-body-md{padding:16px 20px;}",
			".dce-file-center{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto;padding:12px;}",
			".dce-file-img{max-width:100%;max-height:100%;object-fit:contain;}",
			".dce-file-av{max-width:100%;max-height:100%;}",
			".dce-file-frame{flex:1;min-height:0;width:100%;height:100%;border:0;background:#fff;}",
			".dce-file-status{flex:1;display:flex;flex-direction:column;gap:10px;align-items:center;justify-content:center;opacity:.8;padding:20px;text-align:center;}",
			".dce-file-status-error{color:#c0392b;opacity:1;}",
			".dce-file-actions{display:flex;gap:8px;}",
			".dce-truncated{flex:none;padding:4px 10px;background:var(--dsw-alias-fill-hover,rgba(127,127,127,.14));opacity:.85;}",
			".dce-text{margin:0;padding:12px 16px;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:12px;white-space:pre-wrap;word-break:break-word;tab-size:4;}",
			// Markdown surface — every rule is explicit because the host app ships
			// global resets (list-style:none, margin:0, font-size:inherit …) that
			// would otherwise strip the outline structure.
			".dce-md{max-width:860px;margin:0 auto;color:var(--dsw-alias-label-primary,#1f2328);font-size:14px;line-height:1.75;word-break:break-word;}",
			".dce-md .dce-md-h{margin:1.25em 0 .5em;line-height:1.35;font-weight:650;}",
			".dce-md h1.dce-md-h{font-size:1.7em;font-weight:700;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));padding-bottom:.25em;}",
			".dce-md h2.dce-md-h{font-size:1.4em;font-weight:650;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));padding-bottom:.2em;}",
			".dce-md h3.dce-md-h{font-size:1.2em;font-weight:650;}",
			".dce-md h4.dce-md-h{font-size:1.08em;font-weight:650;}",
			".dce-md h5.dce-md-h,.dce-md h6.dce-md-h{font-size:1em;font-weight:650;opacity:.92;}",
			".dce-md .dce-md-p{margin:.6em 0;white-space:pre-wrap;word-break:break-word;}",
			".dce-md ul.dce-md-list{list-style:disc outside;margin:.4em 0;padding-left:1.7em;}",
			".dce-md ol.dce-md-list{list-style:decimal outside;margin:.4em 0;padding-left:1.8em;}",
			".dce-md ul .dce-md-list,.dce-md ol .dce-md-list{margin:.15em 0;}",
			".dce-md .dce-md-list li{display:list-item;margin:.2em 0;}",
			".dce-md .dce-md-list li::marker{color:var(--dsw-alias-label-secondary,currentColor);}",
			".dce-md strong,.dce-md b{font-weight:700;}",
			".dce-md em,.dce-md i{font-style:italic;}",
			".dce-md del{text-decoration:line-through;}",
			".dce-md .dce-md-task{margin-right:.45em;vertical-align:middle;}",
			".dce-md .dce-md-task-done{text-decoration:line-through;opacity:.6;}",
			".dce-md .dce-md-quote{margin:.6em 0;padding:.2em 1em;border-left:3px solid var(--dsw-alias-border-l1,rgba(127,127,127,.4));opacity:.9;}",
			".dce-md .dce-md-hr{border:0;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.35));margin:1.4em 0;}",
			".dce-md .dce-md-pre{background:var(--dsw-alias-fill-tertiary,rgba(127,127,127,.12));border-radius:8px;padding:10px 12px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:12px;line-height:1.6;white-space:pre;}",
			".dce-md .dce-md-code-inline{background:var(--dsw-alias-fill-tertiary,rgba(127,127,127,.12));border-radius:4px;padding:.1em .4em;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:.92em;}",
			".dce-md .dce-md-table{border-collapse:collapse;margin:.8em 0;max-width:100%;display:block;overflow:auto;}",
			".dce-md .dce-md-table th,.dce-md .dce-md-table td{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.35));padding:4px 10px;text-align:left;}",
			".dce-md .dce-md-table th{background:var(--dsw-alias-fill-tertiary,rgba(127,127,127,.1));font-weight:650;}",
			".dce-md .dce-md-link{color:var(--dsw-alias-brand-primary,#4a9eff);text-decoration:none;}",
			".dce-md .dce-md-link:hover{text-decoration:underline;}",
			".dce-md .dce-md-link-local{cursor:help;}",
			".dce-md .dce-md-img{max-width:100%;border-radius:6px;}",
			".dce-md .dce-md-img-broken{opacity:.7;font-size:.9em;}",
			// office & code preview surfaces
			".dce-office-scroll{flex:1;min-height:0;overflow:auto;padding:12px;}",
			".dce-docx .docx-wrapper{background:var(--dsw-alias-bg-overlay,transparent);padding:8px 0;gap:8px;box-shadow:none;}",
			".dce-docx .docx-wrapper > section.docx{box-shadow:0 1px 6px rgba(0,0,0,.18);margin-bottom:14px;}",
			".dce-sheet-root{flex:1;min-height:0;display:flex;flex-direction:column;}",
			".dce-sheet-tabs{flex:none;display:flex;gap:4px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));}",
			".dce-sheet-tab-active{background:var(--dsw-alias-fill-tertiary,rgba(127,127,127,.18));font-weight:600;}",
			".dce-sheet{border-collapse:collapse;font-size:12px;}",
			".dce-sheet td{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));padding:2px 8px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
			".dce-sheet .dce-sheet-head{background:var(--dsw-alias-fill-tertiary,rgba(127,127,127,.12));opacity:.7;text-align:right;min-width:2.2em;}",
			".dce-slides{display:flex;flex-direction:column;gap:10px;max-width:860px;margin:0 auto;}",
			".dce-slide{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));border-radius:8px;padding:10px 14px;}",
			".dce-slide-num{font-size:11px;opacity:.6;margin-bottom:4px;}",
			".dce-slide-line{white-space:pre-wrap;word-break:break-word;}",
			// VSCode-style code surface: editor gutter + syntax theme (Light+ / Dark+).
			".dce-codewrap{flex:1;min-height:0;display:flex;flex-direction:column;}",
			".dce-fallback-wrap{flex:1;min-height:0;}",
			".dce-code-scroll{flex:1;min-height:0;overflow:auto;background:var(--dsw-alias-bg-primary,transparent);}",
			".dce-code-inner{display:inline-flex;align-items:flex-start;min-width:100%;padding:10px 0;}",
			".dce-gutter{flex:none;margin:0;padding:0 12px 0 16px;min-width:3.2em;text-align:right;user-select:none;color:var(--dsw-alias-label-tertiary,#a0a6ad);font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:12px;line-height:1.6;white-space:pre;}",
			".dce-code{margin:0;padding:0 16px 0 8px;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:12px;line-height:1.6;white-space:pre;word-break:normal;tab-size:4;color:var(--dsw-alias-label-primary,#24292e);}",
			".dce-code .hljs-keyword,.dce-code .hljs-selector-tag,.dce-code .hljs-literal,.dce-code .hljs-section,.dce-code .hljs-doctag,.dce-code .hljs-name,.dce-code .hljs-tag{color:#0000ff;}",
			".dce-code .hljs-string,.dce-code .hljs-regexp,.dce-code .hljs-addition,.dce-code .hljs-attribute,.dce-code .hljs-meta .hljs-string{color:#a31515;}",
			".dce-code .hljs-number,.dce-code .hljs-symbol,.dce-code .hljs-bullet,.dce-code .hljs-link{color:#098658;}",
			".dce-code .hljs-comment,.dce-code .hljs-quote,.dce-code .hljs-deletion{color:#008000;font-style:italic;}",
			".dce-code .hljs-title,.dce-code .hljs-title.function_{color:#795e26;}",
			".dce-code .hljs-type,.dce-code .hljs-class .hljs-title,.dce-code .hljs-title.class_,.dce-code .hljs-built_in{color:#267f99;}",
			".dce-code .hljs-variable,.dce-code .hljs-template-variable,.dce-code .hljs-property,.dce-code .hljs-params{color:#001080;}",
			".dce-code .hljs-attr,.dce-code .hljs-attribute{color:#e50000;}",
			".dce-code .hljs-meta,.dce-code .hljs-selector-id,.dce-code .hljs-selector-class{color:#af00db;}",
			".dce-code .hljs-emphasis{font-style:italic;}",
			".dce-code .hljs-strong{font-weight:700;}",
			"@media (prefers-color-scheme: dark){",
			".dce-code .hljs-keyword,.dce-code .hljs-selector-tag,.dce-code .hljs-literal,.dce-code .hljs-section,.dce-code .hljs-doctag,.dce-code .hljs-name,.dce-code .hljs-tag{color:#569cd6;}",
			".dce-code .hljs-string,.dce-code .hljs-regexp,.dce-code .hljs-addition,.dce-code .hljs-attribute,.dce-code .hljs-meta .hljs-string{color:#ce9178;}",
			".dce-code .hljs-number,.dce-code .hljs-symbol,.dce-code .hljs-bullet,.dce-code .hljs-link{color:#b5cea8;}",
			".dce-code .hljs-comment,.dce-code .hljs-quote,.dce-code .hljs-deletion{color:#6a9955;font-style:italic;}",
			".dce-code .hljs-title,.dce-code .hljs-title.function_{color:#dcdcaa;}",
			".dce-code .hljs-type,.dce-code .hljs-class .hljs-title,.dce-code .hljs-title.class_,.dce-code .hljs-built_in{color:#4ec9b0;}",
			".dce-code .hljs-variable,.dce-code .hljs-template-variable,.dce-code .hljs-property,.dce-code .hljs-params{color:#9cdcfe;}",
			".dce-code .hljs-attr,.dce-code .hljs-attribute{color:#9cdcfe;}",
			".dce-code .hljs-meta,.dce-code .hljs-selector-id,.dce-code .hljs-selector-class{color:#c586c0;}",
			"}",
			// Plain-text editor (md / code editing).
			".dce-editor{flex:1;min-height:0;width:100%;resize:none;border:0;outline:none;padding:12px 16px;background:transparent;color:inherit;font-family:ui-monospace,SFMono-Regular,Consolas,'Cascadia Mono',Menlo,monospace;font-size:12.5px;line-height:1.6;white-space:pre;overflow:auto;tab-size:4;}",
		].join("\n");

		// ── Plugin body ─────────────────────────────────────────────────────

		/** Client services required before mounting (betterSidebar publishes the tab registry). */
		exports.inject = ["betterSidebar", "locale"];

		/**
		 * Client plugin body.
		 * @param ctx - the client cordis context (betterSidebar, locale).
		 */
		exports.apply = function apply(ctx) {
			// Styles: one <style> owned by this plugin (the module system's
			// claimStyles tags it for HMR bookkeeping); removed on disposal.
			ctx.effect(function () {
				var el = document.createElement("style");
				el.textContent = CSS;
				document.head.append(el);
				return function () {
					el.remove();
				};
			}, "dsh-codex-explorer: styles");

			// Register both tab types; the disposers run on fiber disposal, so
			// re-activation (HMR) re-registers cleanly.
			ctx.effect(function () {
				var offExplorer = ctx.betterSidebar.registerTab({
					id: "codex-explorer:explorer",
					title: function () { return tOf(ctx, "资源管理器", "Explorer"); },
					icon: function (size) { return icons.folder(size); },
					order: 90,
					single: true,
					component: ExplorerView,
				});
				var offFile = ctx.betterSidebar.registerTab({
					id: "codex-explorer:file",
					title: function () { return tOf(ctx, "文件", "File"); },
					icon: function (size) { return icons.file(size); },
					order: 91,
					hidden: true,
					dedupeKey: function (tab) { return tab.path; },
					component: FileView,
				});
				return function () {
					offExplorer();
					offFile();
				};
			}, "dsh-codex-explorer: tabs");
		};

		// Test seam (ignored by the client runtime, which reads apply/inject only):
		// lets the regression harness exercise the markdown renderer directly.
		exports.__internals = { mdBlocks, mdInline };

		return module.exports;
	},
});
