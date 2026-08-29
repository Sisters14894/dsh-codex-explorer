# dsh-codex-explorer

DSH（DeepSeek Harness）桌面端的「Codex 风格资源管理器」插件：在
[dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar)
的右侧工作台里加一个 **资源管理器** 标签页，可以浏览**整块磁盘**（不受会话
工作区围栏限制），打开 agent 写到工作区之外的任何文件——解决
`path "..." is outside workspace` 报错文件无法预览的问题。

## 功能

- **资源管理器标签页**（侧边栏 `+` 菜单里）：
  - 懒加载目录树：整个文件系统随便逛，不局限于会话 cwd；
  - 地址栏回车直达任意绝对路径；驱动器下拉（Windows）；主目录 / 上一级 / 刷新；
  - 行悬停操作：在文件夹中显示（资源管理器定位）、系统默认程序打开、复制路径；
  - 位置记忆：根目录存在标签页 `meta` 里，刷新页面后原地恢复。
- **文件查看器标签页**（从资源管理器点开文件，按路径去重）：
  - **Markdown**：内置渲染器（标题 / setext 下划线标题 / 列表 / 表格 / 代码块 /
    引用 / 任务列表 / 图片 / 链接），代码块按语言语法高亮；所有样式显式声明，
    不受宿主全局样式重置影响；可切换纯文本；
  - **Word (.doc(x)) / PowerPoint (.ppt(x))**：优先调用**本机安装的
    Office（Word / PowerPoint COM）转换为 PDF** 后按原文档版式分页显示——
    效果与在 Office 里打开一致；结果按「路径+大小+mtime」缓存，二次打开秒开；
    本机没有 Office 或转换失败时回退：docx 用
    [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) 内嵌渲染、
    pptx 用逐页文字大纲（懒加载 vendored 库，首次打开才下载）；
  - **Excel (.xlsx / .xlsm / .xls / .csv / .ods)**：[SheetJS](https://sheetjs.com)
    解析，工作表标签切换，前 500 行 × 60 列表格预览；
  - **程序代码**：VSCode 风格查看器——行号栏 + Light+/Dark+ 双主题语法高亮
    （js/ts/py/c/cpp/cs/java/go/rs/sh/ps1/sql/json/yaml/toml/xml/css 等
    40+ 常见语言，跟随系统深浅色），超长文件截断到 8000 行保护页面；
  - 其他文本直接预览（8 MB 截断保护）；图片 / PDF / HTML（沙箱 iframe）/
    音视频直接内嵌；二进制给下载卡片。
- **编辑**（Markdown、程序代码与一切文本文件）：
  - 工具栏「编辑」进入编辑器，`Ctrl+S`（macOS `Cmd+S`）或「保存」写回磁盘，
    `Tab` 插入两个空格，未保存的改动在文件名旁以 ● 标记；
  - 写入走「临时文件 + 原子改名」，带 mtime 冲突检测：文件被外部程序改过时
    拒绝保存并提示重新加载，不会静默覆盖别人的修改；
  - 单文件 8 MB 写入上限；只写已存在的常规文件。
- 全部路由带与 `/api` 网关相同的浏览器信任围栏（loopback Host /
  trustedHosts / 同源标记）。`write`（原子覆盖单个文本文件）与
  `convert`（本机 Office 转 PDF，路径只作为进程参数传递、永不进 shell）
  是仅有的两个变更型操作；vendored 库通过 `/codexfs/vendor/<名称>`
  白名单路由提供（无路径拼接）。

## 安装

### 前置条件

- 已安装 DSH Desktop（或可用 `dsh --profile <name>` 启动的环境），且目标
  profile 的 `dsh.profile.bundles` 里**已包含 `dsh-better-sidebar`**
  （本插件在它的工作台上注册标签页，没有它就没有落点）。
- Node.js ≥ 20、pnpm（没有就 `npm i -g pnpm`）。
- 其余依赖（信任围栏等）由 DSH 宿主自带，无需额外安装。

### 第 0 步：拿到插件

把本仓库 clone（或下载解压）到一个**固定位置**——下一步的 `link:` 依赖会
指向这个路径，之后不要挪动、不要重命名目录：

```powershell
git clone <本仓库地址> D:\plugins\dsh-codex-explorer
# 下载 zip 解压也可以，记住解压后的完整路径即可
```

下文用 `D:\plugins\dsh-codex-explorer` 代称这个路径，请替换成你自己的。

### 第 1 步：登记到 profile

打开 `C:\Users\<你>\.dsh\profiles\<profile>\package.json`（desktop 用户
就是 `...\profiles\desktop\package.json`），改两处。

① `dependencies` 加一行，`link:` 后面换成第 0 步的路径（用正斜杠）：

```jsonc
"dependencies": {
  // …已有插件…
  "dsh-better-sidebar": "^0.16.1",                        // 必须已有
  "dsh-codex-explorer": "link:D:/plugins/dsh-codex-explorer"
}
```

② `dsh.profile.bundles` 数组加一项，放在 `"dsh-better-sidebar"` 之后
（本插件注册标签页依赖它的服务，顺序表达了这层关系）：

```jsonc
"dsh": {
  "profile": {
    "bundles": [
      "…",
      "dsh-better-sidebar",
      "dsh-codex-explorer",
      "…"
    ]
  }
}
```

> 为什么两处都要写：`dependencies` 只负责"把包装进 node_modules"，
> `bundles` 才决定"DSH 启动时加载哪些插件"。只改前者，包躺在磁盘上不生效；
> 只改后者，启动时找不到包，日志会大声报错。

### 第 2 步：安装并重启

```powershell
cd $env:USERPROFILE\.dsh\profiles\<profile>
pnpm install
```

然后重启 DSH Desktop。之后修改插件源码无需重新安装，重启应用即生效
（符号链接直指源码目录）；但新增/删除插件包必须重启才会被识别。

### 第 3 步：验证

右侧面板的 `+` 菜单里出现「**资源管理器**」即安装成功。没出现就查当天
日志 `%APPDATA%\DSH Desktop\logs\`——bundle 未登记、link 路径写错、
补丁格式问题都会在启动时报出明确错误。

### 常见问题

- **`+` 菜单里没有「资源管理器」**：依次检查 bundles 是否登记、
  `pnpm install` 是否成功（`node_modules\dsh-codex-explorer` 应是一个
  指向插件目录的符号链接）、是否重启了应用。
- **挪动或重命名了插件目录**：更新 dependencies 里的 link 路径，重跑
  第 2 步。
- **启动报 `declares no dsh.bundle`**：bundles 登记了但包没装上（链接
  断了），重跑第 2 步。
- **发布到 npm 之后**（目前尚未发布，需从源码安装）：届时一条命令即可
  `dsh plugin --profile desktop add dsh-codex-explorer`，CLI 会自动把包
  追加进 bundles。

## 依赖

- `dsh-better-sidebar >= 0.12.0`（通过其 `ctx.betterSidebar` 服务注册标签页）
- DSH 信任围栏依赖 `webRuntime.trustedHosts`（宿主自带）

## API 一览（服务端，均 POST JSON，`{ok, value}` 信封）

| 方法 | 说明 |
| --- | --- |
| `roots` | 主目录 + Windows 盘符列表 |
| `list` | `{path}` → 目录条目（目录在前，各按名称排序，4000 条截断） |
| `read` | `{path}` → 文本（NUL 探测二进制，返回 base64 head；带 `mtimeMs` 供写冲突检测） |
| `write` | `{path, content, baseMtimeMs}` → 原子覆盖已存在的文本文件（8 MB 上限；mtime 不一致返回 409 `stale-file`） |
| `convert` | `{path}` → doc(x)/ppt(x)/rtf 用本机 Office 转 PDF（按路径+大小+mtime 缓存，串行执行，90 s 超时） |
| `reveal` | `{path}` → 资源管理器定位（win: `explorer /select`） |
| `open` | `{path}` → 系统默认程序打开 |
| `GET /codexfs/file?path=` | 媒体路由（图片 / PDF / HTML / 音视频 / Office 原始字节 / 转换出的 PDF） |
| `GET /codexfs/vendor/<名称>` | vendored 预览库（jszip / docx-preview / xlsx / hljs，白名单） |

> Office 转 PDF 的实际转换由 `lib/office2pdf.ps1` 在子进程 PowerShell 中完成
> （COM 自动化 Word / PowerPoint），需要本机安装 Microsoft Office；WPS 不提供
> 这组 COM 接口，无 Office 时自动回退到内嵌预览。

## vendored 库许可

| 库 | 版本 | 许可 |
| --- | --- | --- |
| jszip | 3.10.1 | MIT / GPL-3.0 双许可 |
| docx-preview | 0.3.5 | Apache-2.0 |
| xlsx (SheetJS CE) | 0.18.5 | Apache-2.0 |
| highlight.js | 11.9.0 | BSD-3-Clause |

## License

MIT
