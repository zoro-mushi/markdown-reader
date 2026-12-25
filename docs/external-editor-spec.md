# 外部编辑器联动与行号级直达功能规范

> 状态：已实现 · 目标基线：`v0.4.0` 之后（2026-12-25）
> 关联文档：[当前版本规范](../SPEC.md) · [阅读体验审查与推进清单](reader-improvements.md)

本规范定义「鎏页 · 本地 Markdown 阅读器」中**可选外部编辑器联动与源码行号级直达**的设计约束、配置模型、接口契约、安全边界与验收标准，用于指导后续实现与回归测试。

---

## 1. 背景、核心定位与非目标

### 1.1 设计初衷

用户在沉浸阅读、复习批注或核对技术手册时，常遇到需要顺手修正笔误、补充段落或微调代码片段的场景。与其在阅读器内强行引入一套容易破坏批注锚点与只读安全边界的编辑器，不如提供一条**可控、可关闭、精确到源码行号**的外部编辑器跳转通道，让「沉浸阅读与学习消化（鎏页）」和「专业编辑（VS Code / Cursor / Typora 等）」形成轻量闭环。

### 1.2 架构铁律（Invariants）

1. **源文件严格只读**：Markdown 源文件始终是唯一正文来源；服务端**不新增**任何改写、创建、重命名、删除用户 Markdown 源文件的 API，`POST` 请求体硬上限继续维持 `32 KB`（见 [`server.js`](../server.js#L47)）。
2. **零构建与零新增依赖**：保持无打包器（无 Vite / Webpack）的原生 Node.js 22 + 浏览器原生 ES Modules / CSS 技术栈，`package.json` 不增加任何第三方依赖。
3. **默认关闭（Opt-in）**：未显式配置外部编辑器时，所有外部编辑相关的按钮、菜单项、浮动栏动作与 `Ctrl/⌘ + K` 命令**完全隐藏（`hidden`）且不注册**，对纯阅读用户保持零视觉干扰与原有键盘焦点顺序。
4. **配置与 Web 界面读写隔离（安全红线）**：外部编辑器命令只能由本机配置文件、环境变量或 CLI 启动参数声明；**严禁**通过 Web 界面或任何 HTTP `POST` 接口修改可执行程序路径或参数模板，彻底阻断本机其他进程通过 `GET /api/bootstrap` 获取会话 token 后篡改命令实现任意命令执行（RCE）的路径。

### 1.3 明确非目标（Non-Goals）

- 不内置源码编辑器、分栏预览编辑器或所见即所得（WYSIWYG）编辑器；
- 不支持在阅读器内勾选 GFM 任务列表（`- [ ]`）写回源文件；
- **不在正文阅读区（`#article`）的 H1–H6 标题、段落、表格或代码块上增加悬停或常驻“编辑”按钮**，确保正文排版与专注阅读体验零劣化。

---

## 2. 外部配置模型与优先级

### 2.1 解析优先级

扩展 [`lib/config.js`](../lib/config.js) 的 [`resolveRuntimeConfig`](../lib/config.js#L159-L244)，沿用统一优先级：

```text
CLI 参数（--editor） > 环境变量（READER_EDITOR） > 应用目录 reader.config.json > 系统用户级 config.json > 默认值（未启用 / none）
```

> 说明：若 `config.json` 与 `reader.config.json` 同时存在，沿用现有规则由 `reader.config.json` 覆盖用户级配置。

### 2.2 支持的配置取值形态

#### 1. 显式关闭 / 默认未启用

- 取值为缺省、`null`、`""`（空字符串）或 `"none"`（大小写不敏感）。
- CLI 传入 `--editor none` 或环境变量设置 `READER_EDITOR=none` 时，可显式覆盖并关闭低优先级配置文件中的编辑器设置。

#### 2. 内置预设标识（字符串，大小写不敏感）

| 预设值（含别名） | 展示名称 `label` | `supportsLine` | 行号参数模板 `args` | 文档级参数 `argsWithoutLine` | 跨平台可执行文件解析策略 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `vscode` / `code` | `VS Code` | `true` | `["-g", "{file}:{line}:{column}"]` | `["{file}"]` | Windows 优先解析 `Code.exe`（见第 4.3 节防 `.cmd` 注入设计）；macOS 查找 `PATH` 中 `code` 或 `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`；Linux 查找 `PATH` 中 `code` |
| `cursor` | `Cursor` | `true` | `["-g", "{file}:{line}:{column}"]` | `["{file}"]` | Windows 解析 `%LOCALAPPDATA%\Programs\cursor\Cursor.exe` 等标准安装路径或从 `cursor.cmd` 反推 `Cursor.exe`；macOS 查找 `PATH` 中 `cursor` 或 `/Applications/Cursor.app/Contents/Resources/app/bin/cursor`；Linux 查找 `PATH` 中 `cursor` |
| `zed` | `Zed` | `true` | `["{file}:{line}:{column}"]` | `["{file}"]` | 查找 `PATH` 中 `zed` 或 macOS `/Applications/Zed.app/Contents/MacOS/cli` |
| `sublime` / `subl` | `Sublime Text` | `true` | `["{file}:{line}:{column}"]` | `["{file}"]` | 查找 `PATH` 中 `subl` 或平台标准安装目录下的 `subl.exe` / `subl` |
| `notepad++` | `Notepad++` | `true` | `["-n{line}", "-c{column}", "{file}"]` | `["{file}"]` | Windows 查找 `PATH` 或 `%ProgramFiles%\Notepad++\notepad++.exe` |
| `typora` | `Typora` | `false` | `["{file}"]` | `["{file}"]` | 查找 `PATH` 或各平台标准安装路径（macOS 可使用 `open -a Typora {file}` 或二进制路径，Windows `Typora.exe`） |
| `obsidian` | `Obsidian` | `false` | — | — | 通过系统 URI 协议打开 `obsidian://open?path=<encodeURIComponent(realPath)>`（要求目标文件位于已打开或已登记的 Obsidian Vault 内） |
| `system` | `系统默认应用` | `false` | — | — | 调用操作系统默认 `.md` 文件关联打开（见第 4.3 节安全唤起实现） |

#### 3. 自定义可执行文件路径（字符串，非内置预设名）

- 适用于 CLI `--editor <可执行文件路径>`、`READER_EDITOR=<路径>` 或配置文件 `"editor": "<路径>"`。
- 支持 `~/` 家目录展开与相对路径解析（配置文件内相对配置文件所在目录，CLI / 环境变量相对 `cwd`）。
- 若可执行文件基名（去掉 `.exe` 后转小写）匹配已知预设（`code`、`cursor`、`zed`、`subl` / `sublime_text`、`notepad++`、`typora`），自动继承该预设的 `label`、`supportsLine` 与行号参数协议。
- 未匹配已知预设时，默认 `supportsLine: false`，按 `["{file}"]` 文档级打开。

#### 4. 结构化自定义配置（JSON 对象，仅限 `config.json` / `reader.config.json`）

```json
{
  "editor": {
    "label": "Neovide",
    "command": "C:\\Program Files\\Neovide\\neovide.exe",
    "args": ["+{line}", "{file}"],
    "argsWithoutLine": ["{file}"]
  }
}
```

字段校验规则（在 [`loadConfigFile`](../lib/config.js#L126-L157) 启动阶段完成，失败则直接报错退出）：

- `command`：必填非空字符串，不得包含 `\0`、`\r`、`\n`；在 Windows 上若指向 `.cmd` / `.bat` 脚本，直接报错并提示填写实际 `.exe` 可执行文件路径（原因见第 4.3 节）。
- `args`：可选非空字符串数组（默认 `["{file}"]`）；数组内所有元素必须为字符串，且至少有一个元素包含 `{file}` 占位符，否则拒绝加载。
- `argsWithoutLine`：可选非空字符串数组，所有元素必须为字符串且至少包含一个 `{file}` 占位符；当请求未携带 `line` 时优先使用，未提供时回退使用 `args`（此时 `{line}` 与 `{column}` 均代入 `1`）。
- `supportsLine`：自动推导——当 `args` 中任一元素包含 `{line}` 占位符时为 `true`，否则为 `false`。
- `label`：可选展示名称（裁剪首尾空白后长度 1–32 字符；缺省取 `command` 文件名去扩展名）。
- 仅允许替换占位符 `{file}`、`{line}`、`{column}`，不进行环境变量展开或 Shell 解释。

### 2.3 启动器与配置命令同步

扩展 [`scripts/launcher.mjs`](../scripts/launcher.mjs)：

- `npm run config:show` 与 `npm run status` 新增输出行：
  - 未配置：`外部编辑器：未启用`
  - 已配置：`外部编辑器：<label>（支持行号直达 / 仅文档级打开，来源：cli|env|config）`
- `npm run config:init` 默认生成的 `config.json` **不主动开启编辑器**（保持默认关闭）；同时支持可选 `--editor <preset>` 参数在初始化时写入。
- `--help` 输出补充 `--editor <预设|路径|none>` 说明。

---

## 3. 源码行号精确映射与块内定位协议

### 3.1 服务端解析期行号注入

在 [`lib/markdown.js`](../lib/markdown.js) 的 [`renderMarkdown`](../lib/markdown.js#L63-L123) 中利用 `markdown-it` 原生 `token.map`（0-based `[startLine, endLine)`）输出精确的 **1-based** 源码行号。

#### 1. BOM 与 YAML Front Matter 行偏移补偿

- 剥离首字符 `\uFEFF`（BOM）不改变文件行号；
- 剥离 YAML Front Matter（见 [`lib/markdown.js` 第 66–70 行](../lib/markdown.js#L66-L70)）时，统计被剥离片段中的换行符数量：

```js
const frontLines = front ? (front[0].match(/\n/g) || []).length : 0;
```

- 对任意带有效 `token.map` 的 token，计算磁盘原文件中的 1-based 行号区间：
  - `startLine = frontLines + token.map[0] + 1`
  - `endLine = Math.max(startLine, frontLines + token.map[1])`

（兼容 LF `\n` 与 CRLF `\r\n` 行尾，因为二者均以单一 `\n` 计数。）

#### 2. 各语法结构的 DOM 属性与元数据输出

| 语法结构（token 类型） | DOM 属性 / 返回字段 | 约束说明 |
| :--- | :--- | :--- |
| 章节标题（`heading_open`） | 写入 `data-line="<startLine>"`；`headings[]` 每项扩展为 `{ id, text, level, line: startLine }` | 保留原有 `id` 与 `data-block="h-<n>"` 不变，供 `#toc` 直接消费 `heading.line` |
| 常规块级节点（`paragraph_open`、`list_item_open`、`table_open`、`blockquote_open`、`hr`） | 写入 `data-line="<startLine>"` 与 `data-line-end="<endLine>"` | 保持既有 `data-block` 编号规则不变 |
| 表格行（`tr_open`） | 写入 `data-line="<startLine>"` | 借助 GFM 表格解析器提供的行级 `token.map`，长表格中定位直达具体数据行而非表头；仅写在 `<tr>` 上，不改动 `<td>` / `<th>` 属性顺序，确保既有表格测试零影响 |
| 代码块（非 Mermaid `fence` / 缩进 `code_block`） | 外层 `<div class="code-block" ...>` 写入 `data-line="<startLine>"`、`data-line-end="<endLine>"`、`data-code-offset="<1\|0>"` | 围栏代码块首行为 ```` ```lang ````，故 `data-code-offset="1"`；缩进代码块无围栏头行，故 `data-code-offset="0"` |
| Mermaid 图表（`fence` 且 `info === 'mermaid'`） | 外层 `<figure class="diagram" ...>` 写入 `data-line="<startLine>"` | **严禁**在 `.diagram` 上添加 `data-block`（守护 [`tests/reader.test.js` 第 65 行](../tests/reader.test.js#L65) 的非批注块约束） |
| 独立数学公式块（`math_block`、`math_block_eqno`） | 若 `token.map` 存在，在 `<section data-block="m-<n>" ...>` 写入 `data-line="<startLine>"`、`data-line-end="<endLine>"` | `markdown-it-texmath` 未提供 `token.map` 时静默跳过，不输出无效 `NaN` |

### 3.2 前端行号解析优先级与块内子行精算

1. **代码块内精确到行与列**：
   - 当选区或批注/挖空位于 `.code-block[data-line]` 的 `<code>` 内时，提取 `<code>` 起点至目标起点之间的纯文本片段 `prefixText`：
     - `subLines = (prefixText.match(/\n/g) || []).length`
     - `rawLine = Number(block.dataset.line) + Number(block.dataset.codeOffset || 0) + subLines`
     - `line = block.dataset.lineEnd ? Math.min(Number(block.dataset.lineEnd), rawLine) : rawLine`
     - `column = prefixText.length - prefixText.lastIndexOf('\n')`（1-based 列号）
2. **多行软换行段落 / 列表项内子行偏移**：
   - `markdown-it` 在默认 `breaks: false` 下会保留段落内软换行符 `\n`。对普通 `[data-line]` 块，复用 [`readingEntries`](../public/app.js#L282-L302) 扫描块起点至目标偏移前的**非原子普通文本节点**中的 `\n` 计数 `subLines`（跳过行内公式等原子节点内部可能存在的换行干扰），计算：
     - `rawLine = Number(block.dataset.line) + subLines`
     - `line = block.dataset.lineEnd ? Math.min(Number(block.dataset.lineEnd), rawLine) : rawLine`
   - 若选区位于表格单元格内，优先向上匹配最近含 `data-line` 的 `<tr>` 而非外层 `<table>`。
3. **当前阅读视口位置行号（全局打开入口使用）**：
   - 若 `#reading-pane` 处于文首未滚动状态（`pane.scrollTop <= 8`），直接取 `line = 1`（便于查看文件头或 YAML Front Matter）；
   - 否则沿用 [`readingPosition`](../public/reading-position.js#L28-L51) 的视口顶部基准线（`paneTop + 20px`），定位当前阅读区域首个可见 `[data-line]` 节点并读取其 `data-line`。

---

## 4. 服务端 HTTP 接口、安全边界与跨平台无 Shell 唤起

### 4.1 脱敏能力发现字段

- `GET /api/bootstrap` 新增只读脱敏对象：

```json
{
  "editor": {
    "enabled": true,
    "label": "VS Code",
    "supportsLine": true
  }
}
```

> 安全约束：**严禁**在 `/api/bootstrap` 响应中下发 `command` 绝对路径、`args` 或 `argsWithoutLine` 参数模板。未配置时返回 `{ "enabled": false, "label": "", "supportsLine": false }`。

- `GET /api/health` 仅增加布尔字段 `editorEnabled: boolean`，不暴露任何宿主路径信息。

### 4.2 唤起接口契约：`POST /api/system/open-editor`

#### 前置校验

- 沿用现有 [`server.js`](../server.js#L39-L49) 的全部校验：
  - `Host === 127.0.0.1:<port>` 与同源 `Origin` 校验；
  - `X-Reader-Token` 会话令牌校验；
  - `Content-Type: application/json`；
  - 请求体大小上限 `32768` 字节（`413`）。
- 若 `!editor.enabled`，立即返回 `403 { "error": "当前未配置外部编辑器" }`。

#### 请求载荷与强类型校验

```json
{ "id": "doc-uuid", "line": 128, "column": 1 }
```

- `id`：必填非空字符串，且必须存在于 `library.files`；**完全忽略并丢弃**请求体中任何多余字段（如伪造的 `path`、`file`、`command`、`args`）。
- `line`：可选；若传入（`!== undefined && !== null`），必须满足 `Number.isInteger(line) && line >= 1 && line <= 1_000_000`，否则返回 `400 { "error": "行号格式无效" }`。
- `column`：可选；若传入（`!== undefined && !== null`），必须满足 `Number.isInteger(column) && column >= 1 && column <= 100_000`，缺省为 `1`；否则返回 `400 { "error": "列号格式无效" }`。

#### 真实路径二次沙箱校验

1. 通过 `const file = library.files.get(id)` 获取已登记文档记录（不存在返回 `404` 或 `400`，与现有 `reveal-document` 行为一致）。
2. 调用 `const real = await library.allowedPath(file.path)`（内部经 `fs.realpath` 与 `isInside(root.path, real)` 验证目标未通过符号链接逃逸已注册根目录）。
3. 调用 `const stat = await fs.stat(real)` 校验 `stat.isFile() === true`。

#### 响应格式

- 成功：`200 { "ok": true, "label": "VS Code", "lineApplied": true }`（其中 `lineApplied` 仅在 `editor.supportsLine && Number.isInteger(line)` 时为 `true`）。
- 启动失败（如 `ENOENT` 未找到编辑器）：`400 { "error": "无法启动 <label>，请确认编辑器已安装或检查 editor 配置" }`。

### 4.3 跨平台安全子进程启动（零 Shell 注入设计）

在 [`lib/desktop.js`](../lib/desktop.js) 中新增 `openInExternalEditor(library, editorConfig, { id, line, column })`：

1. **禁止 Shell 解析**：所有 `child_process.spawn` 调用必须保持 `shell: false`（默认值），仅通过参数数组传递逐项替换 `{file}`、`{line}`、`{column}` 后的参数，保证路径含空格、`&`、`|`、`;`、`$()`、反引号、括号、引号或中文时 **100% 零命令注入风险**。
2. **Windows 下 Node.js 22 `.cmd` 兼容性专项处理（CVE-2024-27980 防护）**：
   - Node.js 22 在 `shell: false` 下直接 `spawn('code.cmd', ...)` 会抛出 `EINVAL`，而开启 `shell: true` 会引入 `cmd.exe` 元字符注入隐患。
   - 因此，内置 `vscode` / `cursor` 预设在 Windows 上**禁止**调用 `.cmd` 包装脚本：
     - 若在 `PATH` 中定位到 `<InstallDir>\bin\code.cmd`（或 `cursor.cmd`），自动向上解析同安装目录的 `<InstallDir>\Code.exe`（或 `Cursor.exe`）；
     - 若同时存在 `<InstallDir>\resources\app\out\cli.js`，优先以环境变量 `ELECTRON_RUN_AS_NODE=1` 执行 `spawn(codeExe, [cliJs, '-g', `${real}:${line}:${column}`], { shell: false, detached: true, windowsHide: true, stdio: 'ignore' })`，无黑框直接复用现有编辑器窗口（若 `cli.js` 不存在，则回退直接传参给 `Code.exe`）；
     - 若未在 `PATH` 中找到，继续探测 `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`、`%ProgramFiles%\Microsoft VS Code\Code.exe`（Cursor 同理）等标准安装路径。
3. **`obsidian` 预设**：
   - 构造 `obsidian://open?path=${encodeURIComponent(real)}` URI，通过下述跨平台安全唤起器交给操作系统处理（不传递命令行行号参数）。
4. **`system` 预设的跨平台零注入打开**：
   - macOS：`spawn('open', [real], { detached: true, stdio: 'ignore' })`
   - Linux：`spawn('xdg-open', [real], { detached: true, stdio: 'ignore' })`
   - Windows：禁止 `cmd.exe /c start`；采用 `rundll32.exe` 传参 `['url.dll,FileProtocolHandler', real]`，或使用 PowerShell 传参 `['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:READER_OPEN_TARGET']`（将 `real` 放入子进程独立环境变量 `READER_OPEN_TARGET`，命令行零路径拼接）。
5. **进程生命周期处理**：监听 `child.once('spawn', ...)` 后调用 `child.unref()` 立即返回响应；监听 `child.once('error', ...)` 转换为可读错误并拒绝 Promise，防止未捕获错误导致服务进程崩溃。

---

## 5. 前端交互入口规范

所有入口**仅在 `model.editor?.enabled === true` 时渲染或显示**，并统一复用客户端辅助函数 `openInEditor({ id, line, column })`：

- 内置 `300 ms` 防连点节流，避免快速双击拉起多个编辑器窗口；
- 成功后弹出轻提示 Toast：
  - 支持行号且携带 `line`：`已在 <label> 中打开（第 <line> 行）`
  - 文档级打开：`已在 <label> 中打开文档`
- 失败时弹出 Toast 展示服务端返回的 `error.message`。

### 5.1 全局与当前阅读位置入口

1. **`Ctrl/⌘ + K` 快捷操作面板**（[`public/commands.js`](../public/commands.js)）：
   - 当 `model.current` 存在且 `model.editor?.enabled` 为真时，添加命令项：
     - 支持行号：`在 <label> 中编辑当前位置`，右侧 `detail` 动态显示 `第 <N> 行`；
     - 仅文档级：`在 <label> 中打开当前文档`。
2. **右侧栏底部文件工具区 `#file-tools`**（[`public/index.html` 第 104–108 行](../public/index.html#L104-L108)）：
   - 在 `#quick-reveal` 旁新增 `#quick-edit`（文案 `在 <label> 中打开`），点击携带当前视口行号跳转。
3. **文档信息菜单弹窗 `#doc-dialog`**（[`public/index.html` 第 162–173 行](../public/index.html#L162-L173)）：
   - 在 `#reveal-file` 上方新增 `#open-editor`（文案 `在 <label> 中打开`），触发成功后自动关闭 `#doc-dialog`。
4. **收藏与最近阅读列表的更多菜单**（[`public/favorites.js` 第 93–98 行](../public/favorites.js#L93-L98)）：
   - 在「打开所在文件夹」旁新增 `在 <label> 中打开`；
   - 若目标文件正是当前打开文档（`file.id === model.current?.id`），携带当前视口行号；否则不传 `line`（文档级打开）。

### 5.2 选中文本浮动工具栏入口

- 在 `#selection-toolbar`（[`public/index.html` 第 178 行](../public/index.html#L178)）的「挖空」按钮右侧新增分隔线与按钮 `[data-selection-action="edit"]`：
  - 文案：`外部编辑`；
  - `aria-label` / `title`：`在 <label> 中跳转到此行`（不支持行号时为 `在 <label> 中打开此文档`）。
- **状态互斥保护**：
  - 处于「重新关联原文」修复模式（`document.body.classList.contains('repairing')`）或挖空复习模式（`model.review.active === true`）时，强制隐藏该按钮；
  - 保持现有浮动栏唤起边界不变（不在点击已高亮标记时重复弹出浮动栏，已标记文本通过下方 5.3 节“卡片联动”跳转）；
  - 点击「外部编辑」后清除选区、收起浮动栏，并按第 3.2 节算法计算选区起始行与列后唤起外部编辑器。

### 5.3 右侧目录（TOC）与批注/挖空卡片联动

1. **章节目录 `#toc`**（[`public/app.js` 第 738–749 行](../public/app.js#L738-L749)）：
   - 启用外部编辑器时，每条目录项包裹或内嵌右侧附属图标按钮 `.toc-edit-btn`（`title="在 <label> 中编辑此章节"`，`aria-label` 同义），鼠标悬停该行或键盘 Tab 聚焦时显现，点击直达 `heading.line`。
   - **布局防抖约束**：必须为按钮预留固定槽位（或采用 Grid / 绝对定位覆盖且预留右侧内边距），严禁悬停时挤压标题文字导致换行或宽度跳变（对齐 [docs/reader-improvements.md F1](reader-improvements.md#L78) 验收标准）。
2. **批注与挖空卡片 `#annotation-list` / `#cloze-list`**（[`public/reading-panel.js` 第 188–227 行](../public/reading-panel.js#L188-L227)）：
   - 仅在**非复习模式**（`!model.review.active`，避免复习期跳出源码剧透挖空答案）且**记录已定位**（`record.__resolved === true`）时，在 `.annotation-card-actions` 中增加 `外部编辑` 按钮；
   - 点击时定位正文中关联的 `.annotation-highlight` / `.cloze-answer` 节点，计算所属块 `data-line` 与块内子行偏移后唤起外部编辑器；
   - 对 `!record.__resolved`（待修复）卡片不展示行级跳转按钮，继续引导用户先执行「重新关联原文」。

---

## 6. 外部修改后的返回同步与草稿保护闭环

- **并排分屏编辑**：外部编辑器保存后，阅读器既有 2 秒前台轮询（[`poll`](../public/app.js#L1000-L1015) → [`Library.poll`](../lib/library.js#L91-L108)）自动识别 `revision` 变化，重绘正文并通过 [`restorePosition`](../public/reading-position.js#L52-L73) 恢复段落位置与阅读标记。
- **全屏切回即时同步增强**：在原有轮询之外补充监听 `document` 的 `visibilitychange`（变为可见时）与 `window` 的 `focus` 事件，增加 `800 ms` 最小节流间隔：用户保存并 `Alt/⌘ + Tab` 切回阅读器窗口时，**立即触发一次增量 `poll`**，消除原本最长 2 秒的等待感，且不引入常驻 `fs.watch`。
- **侧栏批注 / 挖空未保存草稿保护**：当侧栏批注或挖空表单打开（[`isSelectionEditorOpen()`](../public/app.js#L525) 为 `true`）期间源文件发生外部保存时：
  - 继续暂缓重绘正文以保护正在输入的草稿；
  - 将 `#document-update` 状态文案更新为 `源文件已变更，完成当前标记编辑后自动同步`；
  - 在编辑表单提交或取消（`finishEdit`）后立即触发一次 `refreshCurrent()`。

---

## 7. 涉及模块清单与改动边界

后续实现仅涉及以下现有模块，不引入新重型子系统，`pack:code` 纯代码包增量预期 `< 4 KB`：

| 模块 | 职责说明 |
| :--- | :--- |
| [`lib/config.js`](../lib/config.js) | `--editor` / `READER_EDITOR` / `config.json` 中 `editor` 字段解析、内置预设归一化、路径展开与结构化参数校验 |
| [`lib/desktop.js`](../lib/desktop.js) | 跨平台编辑器探测、Windows `Code.exe` / `Cursor.exe` 无 Shell 解析与 `openInExternalEditor` |
| [`lib/markdown.js`](../lib/markdown.js) | YAML Front Matter 行数偏移补偿、块级 / 表格行 / 代码块 / Mermaid / 公式块 `data-line` 注入及 `headings[].line` 输出 |
| [`server.js`](../server.js) | `/api/bootstrap` 与 `/api/health` 脱敏能力字段、`POST /api/system/open-editor` 路由与边界校验 |
| [`scripts/launcher.mjs`](../scripts/launcher.mjs) | `config --show`、`status`、`config --init` 与 `--help` 补充外部编辑器状态与说明 |
| [`public/index.html`](../public/index.html)、[`public/app.js`](../public/app.js)、[`public/reader-tools.js`](../public/reader-tools.js)、[`public/commands.js`](../public/commands.js)、[`public/favorites.js`](../public/favorites.js)、[`public/reading-panel.js`](../public/reading-panel.js) 及对应样式 | 按 `model.editor.enabled` 条件启用三类交互入口、行号精算、节流反馈及窗口切回即时同步 |

---

## 8. 打包、文档与示例同步约束

- **内网白名单打包**：[`scripts/pack.mjs`](../scripts/pack.mjs#L37-L58) 已将 `docs/` 与 `reader.config.json` 列入黑名单断言，本规范文档以及用户本地编辑器配置路径不会进入 `pack:code`、`pack:deps`、`pack:full` 分发包。
- **示例三处同步约定**：在代码实现提交时，必须按 [SPEC 示例维护约定](../SPEC.md#示例维护约定) 同步更新：
  1. `examples/notes/shortcuts.md`（或对应文件操作练习）补充外部编辑器可选配置与行号直达体验步骤；
  2. `examples/welcome.md#全部功能体验清单` 核对入口说明；
  3. `README.md` 与根目录 `SPEC.md` 同步配置字段、CLI 参数与能力边界，并执行 `node --test tests/examples.test.js`。

---

## 9. 测试与验收清单

实现阶段需覆盖以下四层验收，并确保既有 34 项 Node 自动测试全部通过：

### 9.1 配置单元测试（[`tests/config.test.js`](../tests/config.test.js)）

- 默认未配置时 `editor.enabled === false`；
- 四层优先级覆盖（CLI > 环境变量 > `reader.config.json` > 用户级 `config.json` > 默认值）及 `--editor none` / `READER_EDITOR=none` 显式禁用；
- 全部内置预设（含 `vscode`/`code`、`cursor`、`zed`、`sublime`/`subl`、`notepad++`、`typora`、`obsidian`、`system`）归一化正确；
- 自定义可执行文件路径识别已知基名时继承行号协议，未知基名回退 `supportsLine: false`；
- 结构化 `{ command, args }` 缺少 `{file}`、空 `command`、含控制字符、非法数组元素类型或 Windows 下指向 `.cmd` / `.bat` 时在启动阶段报错拒绝。

### 9.2 行号映射测试（[`tests/reader.test.js`](../tests/reader.test.js)）

- 无 Front Matter、含多行 LF / CRLF YAML Front Matter、含 UTF-8 BOM 文档的 `headings[].line` 与真实 1-based 源码行号一致；
- 段落、列表项、引用块、分割线输出准确 `data-line` / `data-line-end`；
- GFM 表格每一行 `tr[data-line]` 精确指向对应行；
- 围栏代码块（`data-code-offset="1"`）与缩进代码块（`data-code-offset="0"`）行号计算准确；
- Mermaid 图表包含 `data-line` 且**不包含** `data-block`；
- 独立数学公式块存在 `token.map` 时输出准确 `data-line`，否则不输出异常值。

### 9.3 安全边界与进程唤起测试（`tests/reader.test.js` 或新增 `tests/editor.test.js`）

- 未启用时调用 `POST /api/system/open-editor` 返回 `403`；
- 缺少 `X-Reader-Token`、非法 `Origin`、未登记文档 `id`、目录外符号链接、非整数或越界 `line` / `column`（如 `0`、`-5`、`NaN`、`1000001`、`"--malicious"`）全部拒绝；
- 请求体夹带 `path` / `file` / `command` / `args` 时被完全忽略；
- `GET /api/bootstrap` 与 `GET /api/health` 响应中不包含本机自定义 `command` 路径或参数模板；
- 通过注入 `spawn` 替身验证含空格、`&`、`|`、`$()`、引号、中文字符的路径在 `shell: false` 下的参数数组替换结果，以及 Windows 下 `vscode` / `cursor` 对 `.exe` 与 `cli.js` 的解析逻辑。

### 9.4 浏览器端到端回归（[`tests/browser.mjs`](../tests/browser.mjs)）

- 默认模式（未配置 `editor`）：断言 `#quick-edit`、`#open-editor`、`[data-selection-action="edit"]`、`.toc-edit-btn`、卡片 `外部编辑` 按钮与 `Ctrl/⌘ + K` 外部编辑命令均不可见 / 不存在；
- 启用模式（模拟 `editor` 预设）：验证全局入口视口行号采集、代码块第 N 行选区浮动栏跳转、`#toc` 章节跳转按钮（且悬停不挤动标题文字宽度）、批注/挖空卡片跳转、挖空复习激活态下自动隐藏卡片外部编辑按钮，以及 `visibilitychange` / `focus` 窗口切回即时同步与草稿保护提示。
