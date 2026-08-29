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
  - **Markdown**：内置渲染器（标题 / 列表 / 表格 / 代码块 / 引用 / 任务列表 /
    图片 / 链接），图片走插件自己的媒体路由，本地相对路径也能显示；
    可切换纯文本；
  - **Word (.docx)**：[docx-preview](https://github.com/VolodymyrBaydalka/docxjs)
    按文档原样式分页渲染（懒加载 vendored 库，首次打开才下载）；
  - **Excel (.xlsx / .xlsm / .xls / .csv / .ods)**：[SheetJS](https://sheetjs.com)
    解析，工作表标签切换，前 500 行 × 60 列表格预览；
  - **PowerPoint (.pptx)**：基于 JSZip 的简易大纲预览（逐页提取文本框文字，
    至多 80 页；不含图片版式）；旧版二进制 .doc / .ppt 提供下载卡片；
  - **程序代码**：highlight.js 语法高亮（js/ts/py/c/cpp/cs/java/go/rs/sh/ps1/
    sql/json/yaml/toml/xml/css 等 40+ 常见语言，跟随系统深浅色）；
  - 其他文本直接预览（8 MB 截断保护）；图片 / PDF / HTML（沙箱 iframe）/
    音视频直接内嵌；二进制给下载卡片。
- 全部路由带与 `/api` 网关相同的浏览器信任围栏（loopback Host /
  trustedHosts / 同源标记），且**只读**——没有任何写文件的路由。
  vendored 库通过 `/codexfs/vendor/<名称>` 白名单路由提供（无路径拼接）。

## 安装（desktop profile）

### 背景：插件装在哪

DSH 的插件不是独立程序，而是挂在 profile（配置集）下的 npm 包。desktop
profile 位于 `C:\Users\Sis\.dsh\profiles\desktop`，它本身是一个 pnpm 项目：

- `package.json` 的 **`dependencies`** —— 声明装了哪些插件（`pnpm install`
  负责放进 `node_modules`）；
- 同文件里 **`dsh.profile.bundles`** 数组 —— 声明 DSH 启动时真正加载哪些
  插件。**包在 node_modules 里 ≠ 会被加载**，两处都登记才会生效。

### 四步安装

1. **在 profile 的 `package.json` 里登记依赖**（`link:` = 从本地文件夹创建
   符号链接，不从 npm 下载；改插件源码重启即生效，无需发版）：

   ```jsonc
   {
     "dependencies": {
       // …其他插件…
       "dsh-better-sidebar": "^0.16.1",
       "dsh-codex-explorer": "link:D:/Sis/Documents/github/dsh-codex-explorer"
     },
     "dsh": {
       "profile": {
         "bundles": [
           "@deepseek-ai/dsh-base",
           "@deepseek-ai/dsh-web-app",
           "dsh-better-sidebar",
           "dsh-codex-explorer",   // ← 放在 dsh-better-sidebar 之后：
                                   //   本插件注册标签页依赖它的服务
           // …其他插件…
         ]
       }
     }
   }
   ```

2. **安装**（让符号链接落地、更新 lockfile）：

   ```powershell
   cd $env:USERPROFILE\.dsh\profiles\desktop
   pnpm install
   ```

3. **重启 DSH Desktop** —— 插件集合的变化只在启动时被扫描（源码改动可热
   更，但新增/删除包必须重启）。

4. **验证**：侧边栏 `+` 菜单里出现「资源管理器」即成功。排查可看
   `%APPDATA%\DSH Desktop\logs\` 当天日志——bundle 未登记、补丁格式错误
   都会在启动时大声报错。

### 其他 profile

tui / web profile 同理：把上面两处登记加到
`~/.dsh/profiles/<名字>/package.json` 即可。要求该 profile 的 bundles 里
包含 `dsh-better-sidebar`（本插件在其工作台上注册标签页）。

> 注意：本机已经装好，此节仅用于换机 / 重装后重建，或给其他 profile 启用。

## 依赖

- `dsh-better-sidebar >= 0.12.0`（通过其 `ctx.betterSidebar` 服务注册标签页）
- DSH 信任围栏依赖 `webRuntime.trustedHosts`（宿主自带）

## API 一览（服务端，均 POST JSON，`{ok, value}` 信封）

| 方法 | 说明 |
| --- | --- |
| `roots` | 主目录 + Windows 盘符列表 |
| `list` | `{path}` → 目录条目（目录在前，各按名称排序，4000 条截断） |
| `read` | `{path}` → 文本（NUL 探测二进制，返回 base64 head） |
| `reveal` | `{path}` → 资源管理器定位（win: `explorer /select`） |
| `open` | `{path}` → 系统默认程序打开 |
| `GET /codexfs/file?path=` | 媒体路由（图片 / PDF / HTML / 音视频 / Office 原始字节） |
| `GET /codexfs/vendor/<名称>` | vendored 预览库（jszip / docx-preview / xlsx / hljs，白名单） |

## vendored 库许可

| 库 | 版本 | 许可 |
| --- | --- | --- |
| jszip | 3.10.1 | MIT / GPL-3.0 双许可 |
| docx-preview | 0.3.5 | Apache-2.0 |
| xlsx (SheetJS CE) | 0.18.5 | Apache-2.0 |
| highlight.js | 11.9.0 | BSD-3-Clause |

## License

MIT
