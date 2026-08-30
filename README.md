# dsh-codex-explorer

DSH Desktop 的资源管理器插件。在
[dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 的工作台里
加一个「资源管理器」标签页，把浏览范围从会话工作区放开到整个文件系统，
可以直接打开、预览和编辑 agent 写在工作区之外的文件——那些会报
`path "..." is outside workspace` 的文件，不用再另开窗口找。

## 功能

### 资源管理器

- 目录树懒加载，可浏览整个文件系统，不受会话 cwd 限制
- 地址栏直达任意绝对路径；Windows 盘符下拉，主目录 / 上一级 / 刷新
- 行悬停操作：在文件夹中显示、用系统默认程序打开、复制路径
- 上次浏览的位置存在标签页 meta 里，重启后原地恢复

### 文件预览

从资源管理器点开文件即开预览标签页，按路径去重：

| 类型 | 处理方式 |
| --- | --- |
| Markdown | 内置渲染器：标题、列表、表格、代码块、引用、任务列表、图片、链接；代码块语法高亮；可切换纯文本 |
| Word (.docx) | [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) 按文档原样式分页渲染 |
| PowerPoint (.pptx) | [@aiden0z/pptx-renderer](https://github.com/aiden0z/pptx-renderer) 渲染真实幻灯片版式：背景、形状、文本框、图片、表格、图表、SmartArt |
| Excel (.xlsx / .xlsm / .xls / .csv / .ods) | [SheetJS](https://sheetjs.com) 解析，工作表标签切换 |
| 程序代码 | 行号栏 + 语法高亮，40+ 常见语言，深浅色跟随系统 |
| 图片 / PDF / 音视频 | 直接内嵌，媒体路由支持 Range 请求 |
| HTML | 沙箱 iframe 预览 |
| 其他文本 | 直接预览；二进制给下载按钮 |

Office 渲染引擎全部随客户端包内置，打开文件没有额外网络请求，机器上也不需要装
Office。超长内容有截断保护（代码 8000 行、表格 500 行 × 60 列），不会拖垮页面。

### 编辑

Markdown、代码和一切文本文件都能改。工具栏进编辑器，`Ctrl+S`（macOS `Cmd+S`）
保存，`Tab` 插入两个空格，未保存的改动在文件名旁以 ● 标记。

写入走临时文件 + 原子改名，并带 mtime 冲突检测：文件被外部程序改过就拒绝保存、
提示重新加载，不会静默覆盖别人的修改。单文件上限 8 MB，只写已存在的常规文件。

## 安装

### 前置条件

- 已安装 DSH Desktop（或任意能 `dsh --profile <name>` 启动的环境），且目标
  profile 的 bundles 里已有 [dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar)
  ——本插件在它的工作台上注册标签页，没有它就没有落点

### 从 npm 安装（推荐）

```powershell
dsh plugin --profile desktop add dsh-codex-explorer
```

CLI 会自动装包并把插件追加进 bundles。重启 DSH Desktop，侧边栏 `+` 菜单里出现
「资源管理器」就是装好了。没出现的话查当天日志 `%APPDATA%\DSH Desktop\logs\`，
启动日志会给出明确错误。

### 从源码安装（开发方式）

想改插件源码或抢先试用未发布的功能时，用 `link:` 依赖直指本地目录。需要
Node.js ≥ 20 和 pnpm：

1. clone 到一个固定位置。下一步的 `link:` 依赖会指向这个路径，装好后不要挪动或
   重命名目录。下文以 `D:\plugins\dsh-codex-explorer` 为例。

   ```powershell
   git clone <本仓库地址> D:\plugins\dsh-codex-explorer
   ```

2. 打开 `C:\Users\<你>\.dsh\profiles\<profile>\package.json`（desktop 用户是
   `...\profiles\desktop\package.json`），改两处。

   `dependencies` 加一行，`link:` 后面换成你的路径（用正斜杠）：

   ```jsonc
   "dependencies": {
     // …已有插件…
     "dsh-better-sidebar": "^0.16.1",
     "dsh-codex-explorer": "link:D:/plugins/dsh-codex-explorer"
   }
   ```

   `dsh.profile.bundles` 数组加一项，放在 `dsh-better-sidebar` 之后
   （标签页注册依赖它的服务）：

   ```jsonc
   "bundles": [
     // …
     "dsh-better-sidebar",
     "dsh-codex-explorer"
   ]
   ```

   前者只负责把链接装进 node_modules，后者才决定 DSH 启动时加载哪些插件，
   两处缺一不可。

3. 安装并重启：

   ```powershell
   cd $env:USERPROFILE\.dsh\profiles\<profile>
   pnpm install
   ```

   重启 DSH Desktop。之后改插件源码不用重装，重启应用即生效（符号链接直指
   源码目录）；新增或删除插件包才需要重跑 `pnpm install` 并重启。

4. 侧边栏 `+` 菜单里出现「资源管理器」就是装好了。没出现的话查当天日志
   `%APPDATA%\DSH Desktop\logs\`，bundle 未登记、link 路径写错都会在启动时报出
   明确错误。

### 常见问题

- **菜单里没有「资源管理器」**：依次检查 bundles 是否登记、`pnpm install` 是否
  成功（`node_modules\dsh-codex-explorer` 应是一个指向插件目录的符号链接）、
  是否重启了应用。
- **挪动或重命名了插件目录**：更新 dependencies 里的 link 路径，重跑安装。
- **启动报 `declares no dsh.bundle`**：bundles 登记了但包没装上（链接断了），
  重跑 `pnpm install`。

## 安全

- 全部路由带与 `/api` 网关相同的浏览器信任围栏（loopback Host / trustedHosts /
  同源标记）。
- `write` 是唯一的变更型接口：原子覆盖单个已存在的文本文件，mtime 不一致返回
  409 `stale-file`，不会覆盖外部修改。
- 文件路径不经过 shell；vendored 库路由按名称白名单提供，无路径拼接。

## 服务端 API

均 POST JSON，`{ok, value}` 信封：

| 方法 | 说明 |
| --- | --- |
| `roots` | 主目录 + Windows 盘符列表 |
| `list` | `{path}` → 目录条目，目录在前，各按名称排序，4000 条截断 |
| `read` | `{path}` → 文本内容，NUL 探测二进制（返回 base64 head）；带 `mtimeMs` 供写冲突检测 |
| `write` | `{path, content, baseMtimeMs}` → 原子覆盖已存在的文本文件，8 MB 上限 |
| `reveal` | `{path}` → 在资源管理器中定位（Windows: `explorer /select`） |
| `open` | `{path}` → 系统默认程序打开 |
| `GET /codexfs/file?path=` | 媒体路由：图片 / PDF / HTML / 音视频 / Office 原始字节，支持 Range |
| `GET /codexfs/vendor/<名称>` | vendored 预览库后备路由（名称白名单） |

## 致谢

预览能力来自这些库（已随客户端包打包）：

| 库 | 版本 | 许可 |
| --- | --- | --- |
| [@aiden0z/pptx-renderer](https://github.com/aiden0z/pptx-renderer) | 1.2.4 | Apache-2.0 |
| [jszip](https://stuk.github.io/jszip/) | 3.10.1 | MIT / GPL-3.0 双许可 |
| [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) | 0.4.0 | Apache-2.0 |
| [SheetJS CE](https://sheetjs.com) | 0.18.5 | Apache-2.0 |
| [highlight.js](https://highlightjs.org) | 11.9.0 | BSD-3-Clause |

## License

[MIT](LICENSE)
