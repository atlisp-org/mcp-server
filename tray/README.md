# @lisp MCP 托盘管理工具

Windows 通知区域（托盘）小程序，用来管理本机 `@lisp/mcp` 服务的日常运行：

- **启动 / 停止 / 重启** 本机 `atlisp-mcp` 服务（自动识别 Windows 服务模式）
- **下载 / 安装 / 升级**：通过 npm 安装或升级到 `@atlisp/mcp@latest`
- **自动安装 Node.js**：检测不到 Node.js 时，默认下载免 UAC 的 portable zip 解压到用户目录；失败才降级 MSI（需 UAC 授权）
- **检查更新**：对比本机版本与**官方源** `registry.atlisp.cn` 上的最新版本，默认启动后检查一次并**只提示、不自动安装**；可在设置里开启定时自动升级（默认间隔 24 小时，用户确认后才执行 npm 安装）。官方源不可用时才回退 npmmirror 读一次版本号（只提示，不自动升级、不用于安装）
- **知识库全自动**：默认随托盘启动本地知识库，缺 Python / `atlisp-dwg-kb` 时自动下载安装；定时查 PyPI 新版本并静默升级（升级前停服务、完成后自动拉起）
- **异常自愈**：MCP 或知识库进程异常退出后自动拉起（带退避，最多 5 次），用户主动停止的不会被拉起
  （v1.12.22 起 `atlisp-tray` 与清单重新随 npm 包发布；v1.12.20/1.12.21 漏掉了它们，托盘自更新会报「包内没有 tray\atlisp-tray.js」）
- **托盘自动更新**：`atlisp-tray` 首次运行时把 exe 安装到 `%LOCALAPPDATA%\Programs\atlisp-mcp`；升级 @lisp/mcp 后托盘只判断版本并退出，由 `atlisp-tray` 下载、校验、拉起新版（无自建更新器，见「杀软误报」）
- **状态监控**：显示服务端口、CAD 连接状态、版本号；异常退出时提醒
- **日志与面板**：一键打开调试面板、API 文档、Playground、服务器日志
- **开机自启**：首次启动**询问**是否加入 Windows 启动项（默认按钮在「否」，之后可在右键菜单随时开关）；可选托盘启动时自动启动服务
- **环境诊断**：Node/npm 路径、安装位置、服务状态、健康检查一屏查看
- **npm 源**：检查/安装 `@atlisp/mcp` **固定走官方源** `registry.atlisp.cn`（它同时代理 npmjs 的依赖包）；
  npmmirror 只作「检查更新时官方源失败」的兜底读取——镜像只跟 npmjs，官方包的新版本不一定同步过去，
  **用镜像装包会把本地版本降级**（实测官方 1.12.23、npmjs/npmmirror 仍 1.12.19）

## 构建

托盘程序是单文件 WinForms 程序（`AtlispTray.cs`）：

- **Windows**：使用系统自带的 .NET Framework 4.x `csc.exe`，无需额外安装
- **Linux / macOS**：使用 `dotnet` 自带的 Roslyn csc + .NET Framework 4.8 参考程序集交叉编译；首次构建会下载约 21 MB 参考程序集，缓存到 `tray/.cache/`

```bash
# 跨平台构建到 dist/AtlispTray.exe
npm run build:tray
```

Windows 也可以直接使用 PowerShell 脚本：

```powershell
# 构建到 dist\AtlispTray.exe
powershell -ExecutionPolicy Bypass -File tray\build.ps1

# 构建 + 安装到 %LOCALAPPDATA%\Programs\atlisp-mcp + 创建开始菜单快捷方式
powershell -ExecutionPolicy Bypass -File tray\build.ps1 -Install
```

产物 `dist/AtlispTray.exe` 会随 `npm pack` / `npm publish` 一起发布。全局安装后可直接运行：

```bash
atlisp-tray
```

源码是 UTF-8（带 BOM），构建脚本使用 `/codepage:65001`，避免中文系统下 csc 按 ANSI 解码源码。

> 也可以直接把 `tray/AtlispTray.cs` 拖到任何 C# 4.x 编译环境；但请保持 **C# 5 语法**，因为系统自带的 csc 不支持 C# 6+。

## 发布到 npm

`package.json` 的 `prepack` 会执行 `npm run build && npm run build:tray`，因此：

```bash
npm publish
```

会自动把以下文件打进 `@atlisp/mcp`：

- `dist/atlisp-mcp.js` 等主程序
- `dist/tray-manifest.json`（托盘二进制的下载地址与 SHA256）
- `tray/atlisp-tray.js`（注册为 `atlisp-tray` 命令）
- `tray/tray-download.js`
- `tray/README.md`

**不再包含** `dist/AtlispTray.exe`（`package.json` 的 `files` 里有
`!dist/*.exe`）：未签名 PE 在 `npm install` 阶段就会被 Defender 扫描，容易触发
`Trojan:Win32/Wacatac.!ml`。exe 改为打 tag 后上传到两个地方，首次运行 `atlisp-tray`
时按 manifest 的 SHA256 校验后下载到 `%LOCALAPPDATA%\Programs\atlisp-mcp`：

1. **atlisp.cn**（主源，国内）：`https://atlisp.cn/download/<文件名>`（客户端带 `?v=<版本>` 防缓存），
   由 `scripts/upload-tray.mjs` 调用 atlisp.cn 的 `/upload` 上传到 `public_html/download/`
2. **GitHub Releases**（兜底）：`.../releases/download/v<版本>/`

两个源按顺序尝试，任一可用即可；SHA256 必须与 manifest 一致，否则拒绝执行。

> `atlisp.cn/download/` 是**扁平目录**（同名文件按版本覆盖），所以客户端下载时会带
> `?v=<版本>` 防缓存。发布时上传 `AtlispTray.exe` 即可；文件缺失或 hash 不符会自动回退到 GitHub
> （GitHub 也没有 Release 时直接失败）。

```bash
atlisp-tray --check            # 打印路径/版本/所有下载源
atlisp-tray --force-download   # 强制重新下载
ATLISP_TRAY_BASE_URL=https://your-mirror/tray/v{version} atlisp-tray   # 只用指定源
```

发布前可以用以下命令检查包内容：

```bash
npm pack --dry-run
```

非 Windows 发布机需要安装 .NET SDK（并具备 `unzip` 或 `python3`）用于交叉编译；也可以在 Windows 上发布。`tray/.cache/` 已被 `.gitignore` 忽略。

## 使用

运行 `AtlispTray.exe` 后，通知区域出现 @lisp 品牌图标（右下角的小圆点表示服务状态）：

- **双击图标**：打开 `https://atlisp.cn/agent/chat`
- **右键菜单**按用途分成四组，顶层只放状态和最常用的动作：

  ```
  @lisp MCP 服务  v1.12.0                  ← 状态（不可点）
  MCP 服务：运行中 · 端口 8110 · CAD 已连接
  图纸知识库：在线 · v0.2.2 · 550万条三元组
  ────────────────────────────
  打开 Agent Chat                          ← 主入口
  启动 MCP 服务 / 停止 MCP 服务            ← 只显示当前能做的那个
  重启 MCP 服务                            ← 运行中才显示
  ────────────────────────────
  图纸知识库 ▸
  日志与诊断 ▸
  设置 ▸
  部署与接入 ▸
  更新与安装 ▸（有新版本时标题提示）
  ────────────────────────────
  关于 @lisp MCP…
  退出托盘
  ```

  子菜单内容：

  - **图纸知识库** ▸（未连接时标题带「未连接」）
    - 运行环境：Python 3.12.8 · 本机包 v0.2.2（状态行，不可点）
    - 版本不一致时多一行提示：`服务 v0.2.0 落后于本机 v0.2.2，自动重启服务中…`
    - 打开图纸知识库（`{地址}/ui`）
    - 启动 / 停止 / 重启本地知识库服务（不可用时置灰；托盘启动的记 PID，外部启动的按端口找 PID 并确认后再停）
    - 重新检测连接
    - 安装 / 升级知识库…（`pip install --upgrade atlisp-dwg-kb`；没有 Python 3.10+ 时**自动下载并安装**到用户目录，免管理员权限）
    - 重建索引…（服务端后台重建，管理员操作，需要与该服务一致的 API Key）
    - ☑ 随托盘自动启动（默认开启；未安装时自动补齐 Python + 包，然后拉起；仅本机地址生效）
    - ☑ 自动检查新版本（默认开启；按 `AutoUpgradeHours`（默认 24 小时）查 PyPI，发现新版本静默 `pip install --upgrade`）
    - 设置地址与 API Key…（默认 `http://127.0.0.1:8322`，可填局域网服务器地址）
  - **日志与诊断** ▸
    - 查看服务器日志 / 打开日志目录
    - 打开调试面板 / API 文档 / Playground（服务运行时可点）
    - 环境诊断…
  - **更新与安装** ▸（有新版本时标题会提示）
    - 检查更新
    - 升级到最新版（或「升级到 v1.12.2（当前 v1.12.0）」）
    - 重新安装 / 修复安装
    - 安装 Node.js v22.12.0…（默认 v22.12.0，npmmirror）
  - **设置** ▸
    - ☑ 随 Windows 启动托盘
    - ☑ 启动托盘时自动启动 MCP
    - ☑ 启动时自动补齐运行环境
    - ☐ 自动升级 @lisp/mcp（默认关闭；开启后按 `AutoUpgradeHours`（默认 24 小时）检查并升级）
    - ☐ 使用 npmmirror 国内镜像
    - 重新加载配置
    - 打开配置文件
  - **部署与接入** ▸（见下方「部署中心与一键部署」）
    - 部署中心 / 环境自检…（逐项状态 + 单独修复）
    - 立即重试自动部署（清退避，网络恢复后不用等 / 重启托盘）
    - 写入 AI 客户端配置（Claude Desktop / Cursor / VSCode / opencode）
    - ☐ 环境就绪后自动写入客户端配置（默认关闭）
    - 生成批量部署脚本…（给其它 Windows 机器用）
  - **关于 @lisp MCP…**：版本、端口、项目主页
  - **退出托盘**

右下角状态圆点颜色：

| 颜色 | 含义 |
|------|------|
| 绿色 | 服务运行中（`/health` 正常） |
| 黄色 | 启动中 / 等待健康检查响应 |
| 灰色 | 服务已停止 |
| 红色 | 进程异常退出 |

品牌图标来源：<https://atlisp.cn/assets/images/brand/icon.png>（源文件 `tray/atlisp-brand.png`，已转换为多尺寸 `tray/atlisp.ico` 并嵌入 exe，运行时无需联网）。

## 配置

配置文件：`%APPDATA%\atlisp-mcp\tray.json`（首次修改设置时自动创建）。

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `Port` | `8110` | 服务端口 |
| `NodePath` | `""` | 手动指定 `node.exe` 路径（留空自动检测） |
| `NpmPath` | `""` | 手动指定 `npm.cmd` 路径（留空自动检测） |
| `ServerScript` | `""` | 手动指定 `atlisp-mcp.js` 路径（留空自动检测） |
| `ConfigFile` | `""` | 传给服务的 `--config` 路径（留空使用默认配置） |
| `NpmRegistry` | `""` | npm 源；留空默认走官方源 `https://registry.atlisp.cn`，设为 `https://registry.npmmirror.com` 用国内镜像 |
| `NodeVersion` | `22.12.0` | 从 npmmirror 安装的 Node.js 版本（自动带 `v` 前缀） |
| `NodeMirror` | `https://npmmirror.com/mirrors/node` | Node.js 安装包镜像地址 |
| `AutoStartServer` | `true` | 托盘启动时自动启动服务 |
| `CheckUpdateOnStart` | `true` | 托盘启动 20 秒后自动检查更新，仅提示新版本（`AutoUpgrade=true` 时由定时检查接管） |
| `AutoUpgrade` | `false` | 定时检查 @lisp/mcp 新版本并自动升级；服务运行中会先停止再重启。默认关闭，需在托盘菜单里开启 |
| `AutoUpgradeHours` | `24` | 自动检查间隔（小时，1–168） |
| `AutoInstall` | `true` | 启动时自动补齐缺失的 Node.js / @lisp/mcp（见下方「自动补齐运行环境」） |
| `StopServerOnExit` | `false` | 退出托盘时是否停止服务 |
| `HealthyPollSeconds` | `5` | 健康检查间隔（秒） |
| `DwgKbUrl` | `http://127.0.0.1:8322` | 图纸知识库（atlisp-dwg-kb）服务地址；指向局域网服务器时改成对应 IP |
| `DwgKbApiKey` | `""` | 知识库 API Key；服务端设置了 `DWG_KB_API_KEY` 时必须一致 |
| `PythonVersion` | `3.12.8` | 自动安装 Python 时使用的版本（官方安装包） |
| `PythonMirror` | `https://registry.npmmirror.com/-/binary/python` | Python 安装包镜像；留空则用 python.org |
| `PythonPath` | `""` | 手动指定 `python.exe` 路径（留空自动检测：托盘目录 → PATH → `py` 启动器） |
| `DwgKbAutoStart` | `true` | 托盘启动时自动拉起本地知识库服务（仅本机地址；没装 Python/包且 `AutoInstall=true` 时自动安装） |
| `DwgKbAutoUpgrade` | `false` | 定时检查 PyPI 上的 `atlisp-dwg-kb` 新版本并静默升级；间隔复用 `AutoUpgradeHours`（默认关闭，后台静默 `pip install` 属于「下载并执行」形态，需在菜单里开启） |
| `AutoConfigureClients` | `false` | 运行环境就绪后自动把 `atlisp` 条目写入已检测到的 MCP 客户端配置（Claude Desktop / Cursor / VSCode / opencode；写前备份）。默认关闭，可在「部署与接入」里手动执行一次 |

修改后可从托盘菜单选择 **重新加载配置**（端口等设置立即生效）。

## 自动补齐运行环境

托盘启动 3 秒后开始检查环境，缺什么装什么，默认无需人工确认：

1. **缺 Node.js** → 从 `NodeMirror` 下载 `node-v<版本>-win-<架构>.zip`，解压到 `%LOCALAPPDATA%\atlisp-mcp\node\`。zip 版不需要安装、不写注册表、不弹 UAC。解压在后台线程完成，不阻塞界面。
   **下载后必须通过校验**：按同目录 `SHASUMS256.txt`（镜像优先，退回 `nodejs.org`）比对 SHA256，不一致或拿不到清单就拒绝解压（见「杀软误报」）。
2. **portable 路线失败**（镜像不可达、磁盘不足、校验不通过等）→ 自动降级为 MSI 安装，此时会弹 **UAC**（这是唯一需要人工点「是」的环节），再失败则退到 winget。MSI 在执行前会校验 Authenticode 签名，校验不过直接拒绝。
3. **缺 @lisp/mcp** → `npm install -g @atlisp/mcp@latest`。普通用户的 npm 全局前缀是 `%APPDATA%\npm`，同样不需要管理员权限；只有确实没有写权限时才会触发 UAC 重试。检测不到 `dotnet` 时自动追加 `--ignore-scripts` 并补齐 `edge-js` 的 VC 运行时 DLL（见「安装 / 升级 @lisp/mcp」）。
4. **缺 Python / 知识库包**（`DwgKbAutoStart` 开启且 `DwgKbUrl` 是本机）→ 自动静默安装 Python 到 `%LOCALAPPDATA%\atlisp-mcp\python`，再 `pip install atlisp-dwg-kb`，完成后自动拉起知识库服务。全程不需要确认。
5. **依赖齐全** → 按 `AutoStartServer` 启动 MCP 服务，按 `DwgKbAutoStart` 启动知识库服务。

第 4 步只在 `AutoInstall=true`（默认）时执行；把知识库地址配成局域网服务器后不再在本机装包。

**装完会自检**：环境就绪后托盘在后台跑一次 `node -e "require('edge-js')"`。这一步很关键——
缺 VC++ 运行库时 `npm install` 照样成功，但服务起来后连不上 CAD；自检失败会自动补齐
edge-js 的原生 DLL（`EdgeNativeSupport.Repair`），并把结果写进托盘日志和「部署中心」。

**失败不再卡死**：以前 portable Node 下载失败一次后，后续每轮重试都会在入口直接返回
（内部标记没重置），表现为「一直在退避，但什么都不做」，只能重启托盘。现在每次重试都会
重新走「portable zip → MSI（弹一次 UAC）→ winget」的降级链。3 次失败后停止自动重试，
但菜单 **部署与接入 → 立即重试自动部署** 可以随时清零退避（也会删掉
`%APPDATA%\atlisp-mcp\bootstrap.state`），网络恢复后立刻能继续。

Node.js 探测顺序：`tray.json` 的 `NodePath` → `%ProgramFiles%\nodejs` / fnm / nvm / scoop → **portable 目录** → `PATH`。portable 排在 `PATH` 之前是为了修复「刚装完 Node.js 但 Explorer 环境没刷新」的情况；同时托盘会在调用 npm 前把 Node.js 目录补进自身 `PATH`（否则 `edge-js` 等依赖的安装脚本会报 `'node' 不是内部或外部命令`）。

失败退避：1 分钟 → 5 分钟 → 30 分钟，累计 3 次后停止自动安装并给出提示。退避状态写入 `%APPDATA%\atlisp-mcp\bootstrap.state`，避免每次开机重复下载 35 MB。环境一旦就绪（即使是你手动装的），托盘仍会自动启动服务。

菜单 **设置 → 启动时自动补齐运行环境** 可开关该行为。

## 部署中心与一键部署

菜单 **部署与接入 → 部署中心 / 环境自检…** 把「自动部署」的每一步变成可检查、可单独重跑的条目：

| 检查项 | 判定方式 | 修复动作 |
|---|---|---|
| Node.js 运行时 | `node --version` ≥ 18（点「刷新」时真跑） | 下载免安装版 zip |
| npm 包管理器 | 探测 `npm.cmd` / `npm-cli.js` | 同「安装 Node.js」 |
| @lisp/mcp 服务包 | 找到 `src/atlisp-mcp.js` 并读出版本 | `npm install -g @atlisp/mcp@latest`（官方源） |
| edge-js 原生模块 | `node -e "require('edge-js')"` | 补齐 VC++ 运行库 DLL |
| MCP 服务 | `/health` 或托盘进程状态 | 启动服务 |
| AI 客户端接入 | 检测客户端目录 + 配置里有没有 `atlisp` 条目 | 合并写入配置 |
| 随 Windows 启动 | 注册表 Run 项 | 开启开机自启 |
| 批量部署脚本 | 文件是否存在 | 生成脚本 |

- **一键部署**：打开自动补齐开关、清空退避、立刻跑一轮；之后每 2 秒自动刷新
  （低成本检查只读文件，不 spawn 进程；点「刷新」才做 `node --version` / `require('edge-js')` 的真实验证）
- **首次引导**：托盘首次启动（非静默）发现环境不完整时会问一次要不要一键补齐；
  标记写在 `%APPDATA%\atlisp-mcp\deploy-prompted.txt`，只问一次，之后从菜单进入
- **修复选中 / 双击某一行**：只重跑这一项，不影响其它已就绪的环节
- **复制报告**：整份自检结果（含日志路径）复制到剪贴板，反馈问题直接贴
- 部署进行中，托盘状态行会显示阶段，例如 `MCP 服务：启动中 · 端口 8110 · 部署中：下载 Node.js v22.12.0`

## 接入 AI 客户端

菜单 **部署与接入 → 写入 AI 客户端配置**（或部署中心里「AI 客户端接入」那一行的修复）：

| 客户端 | 配置文件 | 写入形式 |
|---|---|---|
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` | stdio：`command` = node，`args` = [atlisp-mcp.js] |
| Cursor | `%USERPROFILE%\.cursor\mcp.json` | 同上 |
| VSCode | `%APPDATA%\Code\User\mcp.json` | HTTP：`url` = `http://127.0.0.1:<端口>/mcp` |
| opencode | `%USERPROFILE%\.config\opencode\opencode.json` | remote：`type` = `remote` + `url` |
| WorkBuddy（国内版） | `%USERPROFILE%\.workbuddy\mcp.json` | HTTP：`url` = `http://127.0.0.1:<端口>/mcp`（纯 url，不带 type） |
| WorkBuddy AI（国际版） | `%USERPROFILE%\.workbuddy-ai\mcp.json` | 同上 |

规则：

- **只合并，不覆盖**：保留文件里其它 server 与其它顶层键，只写（或更新）名为 `atlisp` 的条目
- 写入前备份为 `<文件>.bak-<时间戳>`
- 文件不是合法 JSON → 跳过并提示，绝不清空用户已有配置
- 只处理**已检测到**的客户端（目录存在），不会给没装的客户端凭空创建配置
- VSCode / opencode / WorkBuddy 走 HTTP，**复用托盘已启动的服务**（同一个 CAD 会话，
  不会再起第二个 `atlisp-mcp` 进程）；只支持 stdio 的 Claude Desktop / Cursor 会各自拉起
  一个独立实例（此时 CAD 会话归属由最后连接的那个实例决定）
- WorkBuddy 的 HTTP 条目写成纯 `{"url": "http://127.0.0.1:<端口>/mcp"}`（官方示例就是不带
  `type`）；如果某个版本的 WorkBuddy 不认 `url` 条目，可手动改成
  `{"command": "<node.exe>", "args": ["<atlisp-mcp.js>"], "type": "stdio"}`
- WorkBuddy 复用托盘服务的前提是**托盘服务在运行**（默认随托盘自动启动）；改了 `Port`
  之后要重新点一次「写入 AI 客户端配置」，否则配置里还是旧端口
- **WorkBuddy 有两个发行版**，配置目录不同：国内版（workbuddy.cn）读 `%USERPROFILE%\.workbuddy\`，
  国际版（WorkBuddy AI）读 `%USERPROFILE%\.workbuddy-ai\`。托盘先看目录在不在，都没有再查
  「应用和功能」清单判断装的是哪个版本，不会给没装的版本凭空建目录
- **WorkBuddy 写完还要点一次「信任」**：保存 `mcp.json` 后服务器在「专家 · 技能 · 连接器」里
  是灰色的，必须手动点「信任」才激活（客户端设计如此，配置文件无法代替这一步）
- `AutoConfigureClients=true` 时环境就绪后自动写一次；默认关闭，首次请在菜单里手动点

## 批量部署（其它 Windows 机器）

菜单 **部署与接入 → 生成批量部署脚本…**，在 `%APPDATA%\atlisp-mcp\deploy\` 生成：

- `deploy-atlisp-mcp.ps1`：在目标机器上运行的安装脚本
- `README.txt`：参数与用法

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy-atlisp-mcp.ps1
powershell -ExecutionPolicy Bypass -File .\deploy-atlisp-mcp.ps1 -NodeVersion 22.12.0 -SkipNode
```

脚本做的事：没有 Node.js → 下载官方 zip，按 `SHASUMS256.txt` 校验 SHA256 后再解压到
`%LOCALAPPDATA%\atlisp-mcp\node`（不写注册表、不弹 UAC）；然后
`npm install -g @atlisp/mcp@latest --registry=<官方源>`——**没有 .NET SDK 时自动加
`--ignore-scripts`**（否则 edge-js 的安装脚本会 spawn `dotnet build` 报 ENOENT，让 npm 退出码 1），
并照托盘的做法把 edge-js 的 VC 运行库 DLL 复制到各 node-abi 目录；最后自检 `node --version`、
`require('edge-js')`、包版本，失败以非 0 退出码结束，便于批量工具收集结果。

**刻意不做远程执行**（WinRM / SMB 推送安装包）：在客户端机器上这是最典型的「下载并执行」
行为，还会逼你改防火墙和凭据。脚本交给 GPO 登录脚本、PDQ Deploy、Intune 或 U 盘分发即可，
权限模型和用户手动安装完全一致（普通用户权限足够）。

## 服务自愈

两个服务都要「一直在跑」，所以意外退出会被自动拉起（用户主动停止的不算）：

| 服务 | 触发条件 | 退避 | 上限 |
|------|----------|------|------|
| MCP（`@lisp/mcp`） | 进程退出码非 0 且 `AutoStartServer=true` | 1 / 2 / 5 / 10 / 30 分钟 | 5 次 |
| 知识库（`atlisp-dwg-kb`） | 托盘启动的进程消失、端口无监听、`DwgKbAutoStart=true` | 1 / 2 / 5 / 15 分钟 | 5 次 |

菜单里点「停止服务 / 停止知识库服务」属于主动停止，不会触发自动拉起（知识库在下次托盘启动或手动启动前保持停止）。
自动拉起次数用完后只记日志，等下次托盘启动重新计数。

## 知识库（atlisp-dwg-kb）

「知识库（dwg-kb）」子菜单用于管理图纸知识库服务（默认 `http://127.0.0.1:8322`）：

- **状态行**：在线/不可达 + 版本 + 三元组数；**运行环境行**：Python 版本 + `atlisp-dwg-kb` 版本
- **安装 / 升级知识库（PyPI）…**：执行 `python -m pip install --upgrade atlisp-dwg-kb`
- **重建知识库…**：`POST /build`（服务端后台任务，管理员操作）
- **设置知识库地址…**：地址 + API Key，带「测试连接」

**没有 Python 时自动安装**（无需管理员权限）：

1. 从 `PythonMirror` 下载官方安装包 `python-<版本>-amd64.exe`（ARM64 用 `-arm64`，32 位无后缀）
2. **执行前校验 Authenticode 签名**（签名主体应为 `Python Software Foundation`）：校验不过就拒绝执行并提示改用
   `winget install Python.Python.3.12`
3. 静默安装到 `%LOCALAPPDATA%\atlisp-mcp\python\`：
   `/quiet InstallAllUsers=0 TargetDir=... PrependPath=0 Shortcuts=0 Include_pip=1`
   —— `InstallAllUsers=0` 是**免 UAC** 的关键，`PrependPath=0` 不改系统 PATH
4. 安装完成后自动继续 `pip install atlisp-dwg-kb`，全程在任务窗口里可见

探测顺序：`tray.json` 的 `PythonPath` → `%LOCALAPPDATA%\atlisp-mcp\python\python.exe` → `PATH` 的 `python.exe`/`python3.exe` → `py -3` 启动器。**版本必须 ≥ 3.10**；Windows 应用商店的 `python.exe` 占位符会因探测失败被跳过。

装完包后本地启动服务：

```
%LOCALAPPDATA%\atlisp-mcp\python\python.exe -m atlisp_dwg_kb.cli serve --host 127.0.0.1 --port 8322 --no-browser
```

（或把知识库部署在服务器上，用「设置知识库地址」指向它。）

**启动 / 停止（菜单项，不用手敲命令）**

- **启动知识库服务**：仅在「地址是本机（localhost/127.0.0.1）+ 已安装 atlisp-dwg-kb + 端口空闲」时可用。
  绑地址规则：`DwgKbUrl` 是 loopback → 绑 `127.0.0.1`；配成局域网 IP → 绑 `0.0.0.0`（允许外部访问）。
- **停止知识库服务**：托盘启动的进程直接停止（PID 写在 `%APPDATA%\atlisp-mcp\dwgkb.pid`）；
  如果是手动/计划任务启动的实例，按端口找到 PID 并弹确认框，只对 `python` 系进程生效，
  端口被其他程序占用时拒绝操作。停止后本轮托盘生命周期内不会自动拉起。
  系统服务方式启动的实例可能没有权限停止，会提示改用服务管理器。
- **重启知识库服务**：停止后用托盘探测到的 Python 重新启动。升级了包但旧服务还在跑时，
  点它即可让新版本生效（托盘自己启动的服务也会自动做这件事）。
- **随托盘自动启动知识库**（`DwgKbAutoStart`，默认开）：托盘启动 5 秒自动拉起；
  未安装时自动补 Python + 包再拉起；端口已有服务则不重复启动。
- **知识库异常自愈**：托盘启动的服务进程意外退出后自动重新拉起（退避 1/2/5/15 分钟，最多 5 次）。
- 服务输出写在 `%APPDATA%\atlisp-mcp\logs\dwgkb-<时间>.log`；首次加载大索引需要几十秒，状态行会显示「索引加载中」。
- 托盘退出时不会停止知识库（它是服务，退出托盘后仍可被 MCP/浏览器使用）。

**自动升级（PyPI）**

`DwgKbAutoUpgrade` 默认关闭（配置版本 v2 起；可在知识库菜单里勾选「自动检查新版本」开启），
间隔与 `AutoUpgradeHours` 一致（默认 24 小时）：

1. 先用 PyPI JSON（`https://pypi.org/pypi/atlisp-dwg-kb/json`）查最新版本；
   失败时回退 `python -m pip index versions atlisp-dwg-kb`（会走你配置的 pip 镜像/代理）
2. 发现比本机新 → 若知识库由托盘启动则先停止（Windows 会锁 Python 扩展）
3. `python -m pip install --upgrade atlisp-dwg-kb`（静默执行，输出写 `logs/pip-*.log`）
   - 每次 pip 任务前会先清理 site-packages 里以 `~` 开头的无效分发包目录。pip 卸载时
     会先把包目录改名成 `~<包名>` 再删，若 `.pyd` 被运行中的知识库进程占用就会留下
     `~tlisp-dwg-kb`，之后每条 pip 命令都刷
     `WARNING: Ignoring invalid distribution ~tlisp-dwg-kb`。托盘现在自动清掉，
     不清理也不影响功能，只是告警噪音
4. 成功后自动恢复知识库服务；失败则按旧版本恢复服务，并在 5/30/180 分钟后重试
5. 只在 `DwgKbUrl` 是本机地址时生效（配了局域网服务器时本机包用不上）
6. pip 报 `Requirement already satisfied` 时不会再说「已升级」，气泡显示「知识库已是最新」

**版本号怎么读**

- 顶层状态行 `图纸知识库：在线 · 服务 v0.2.2`：**正在运行的进程**版本（`/health` 返回）
- 子菜单 `运行环境：… · 本机包 v0.2.0`：**本机 Python 环境里 pip 安装**的版本
- 两者不同时，子菜单会多一行提示：
  - 服务是托盘启动的、且本机更新 → 自动重启服务应用新版本
  - 服务是外部/远程启动的 → 只提示；本机实例可用「重启本地知识库服务」确认后接管

服务日志：`%APPDATA%\atlisp-mcp\logs\server-YYYYMMDD.log`
托盘日志：`%APPDATA%\atlisp-mcp\logs\tray.log`
npm 任务日志：`%APPDATA%\atlisp-mcp\logs\npm-*.log`
Node.js 安装日志：`%APPDATA%\atlisp-mcp\logs\node-msi-*.log`
Node.js 安装包缓存：`%LOCALAPPDATA%\atlisp-mcp\downloads\`
portable Node.js：`%LOCALAPPDATA%\atlisp-mcp\node\`
首次自动开启自启的标记：`%APPDATA%\atlisp-mcp\autostart-default.txt`（删除后下次启动会重新检查）

## 自动检测顺序

**Node.js**：配置项 → `%ProgramFiles%\nodejs\node.exe` → fnm / nvm / scoop → portable 目录（`%LOCALAPPDATA%\atlisp-mcp\node`）→ `PATH` 中的 `node.exe`。

**@lisp/mcp**：

1. 配置项 `ServerScript` 或环境变量 `ATLISP_MCP_SCRIPT`
2. 托盘 exe 同目录 / 上级目录的 `dist/atlisp-mcp.js`、`src/atlisp-mcp.js`（方便开发）
3. npm 全局目录下的 `@atlisp/mcp/dist/atlisp-mcp.js`（通过 `npm root -g` 获取）

## 与 Windows 服务模式的关系

如果已经用 `service.ps1 install` 安装了名为 `atlisp-mcp` 的 Windows 服务，托盘会优先使用服务：

- 菜单里的启动/停止操作改为 `sc start` / `sc stop`
- 不会额外启动一个 node 进程
- 服务操作通常需要管理员权限；权限不足时托盘会给出错误提示

如果使用普通进程模式，托盘启动的 node 进程**不会随托盘退出而结束**（默认 `StopServerOnExit=false`），退出托盘后服务仍在后台运行。

## 与 `atlisp-mcp --install-autostart` 的区别

| 方式 | 登录后启动 | 管理方式 |
|------|-----------|----------|
| `atlisp-mcp --install-autostart` | 直接启动服务（无界面） | 命令行 |
| 托盘“随 Windows 启动” | 启动托盘，由托盘拉起服务 | 托盘菜单 |

两种方式可以同时使用；如果同时启用，托盘会通过 `/health` 发现服务已在运行，不会重复启动。

## 下载 / 升级说明

### 安装 Node.js

检测不到 Node.js 时（或从菜单选择“下载并安装 Node.js”），托盘会：

1. 自动识别架构（`x64` / `arm64` / `x86`）
2. 从 `NodeMirror` 下载对应版本，例如：
   `https://npmmirror.com/mirrors/node/v22.12.0/node-v22.12.0-x64.msi`
3. 校验下载文件大小
4. 通过 UAC 提权，执行静默安装：
   `msiexec /i node-v22.12.0-x64.msi /qn /norestart /l*v <log>`
5. 安装完成后重新探测 Node.js，并继续提示安装 `@lisp/mcp`

如果下载失败，托盘会询问是否改用 winget 安装；如果 `msiexec` 失败，会显示退出码和安装日志路径。

菜单里的「安装 Node.js…」会**优先用 winget**（`OpenJS.NodeJS.LTS`，清单自带哈希校验，比托盘自己下载更干净）；没有 winget 才回退到镜像 MSI。

> MSI 安装包会缓存在 `%LOCALAPPDATA%\atlisp-mcp\downloads\`，可手动重新运行。  
> 默认版本 `22.12.0`；改 `tray.json` 的 `NodeVersion` 可指定其他版本（需确认镜像中存在对应文件）。

### 安装 / 升级 @lisp/mcp

- 安装与升级都通过 npm 完成：`npm install -g @atlisp/mcp@latest`
- **没有 .NET SDK 的机器**：`edge-js` 的安装脚本会无条件 `spawn dotnet`（构建 CoreCLR bootstrap），没装 SDK 时报 `Error: spawn dotnet ENOENT` 让 npm 退出码 1。Windows 端走 native CLR + COM，用不到 bootstrap，所以托盘检测不到 `dotnet` 时自动给 npm 追加 `--ignore-scripts`，再调用 `EdgeNativeSupport.Repair()` 把 VC 运行时 DLL 复制到 `edge-js\lib\native\win32\<arch>\<node-abi>\`（这一步本来是安装脚本做的）。安装窗口会提示「已跳过 npm 安装脚本」，不影响使用
- **定时自动升级**（默认关闭）：开启后默认每 24 小时执行一次 `npm view @atlisp/mcp version`，发现比本机新就自动升级；升级前停止服务（Windows 会锁定 `edge-js` 原生模块），升级后按原状态重启。全程不弹窗口，失败只记托盘日志并在气泡里提示，下次再重试。可在「设置 → 定时自动检查并升级 @lisp/mcp」开启/关闭，或改 `tray.json` 的 `AutoUpgrade` / `AutoUpgradeHours`
  - 旧版本默认是「每 1 小时自动静默升级」；升级到本版后 `tray.json` 会一次性迁移为 `AutoUpgrade=false`、`AutoUpgradeHours=24`（`ConfigVersion` 记到 `1`），需要自动升级请手动重新开启
- 如果全局 npm 目录需要管理员权限，托盘会在失败后提示以管理员身份重试（会弹出 UAC）；自动升级不会弹 UAC，失败留给下一次或手动升级
- 升级前如果服务正在运行，升级完成后托盘会自动重启服务
- **包目录被占用（EBUSY）时自动释放**：npm 替换全局包的做法是把整个
  `node_modules\@atlisp\mcp` 改名成 `.mcp-XXXXXX`，只要还有进程「在里面」Windows 就拒绝
  （进程的当前目录在包目录里、映射了 `edge-js` 原生 DLL、或运行包内的 exe）。托盘在 npm
  报 EBUSY 后会依次：停掉自己拉起的服务 → 停 Windows 服务 → 把自己的 CWD 移出包目录 →
  用「改一次目录名再改回来」探测是否真的空闲 → 找出命令行/可执行文件路径指向该目录的进程
  （MCP 客户端拉起的 server、残留 `cad-worker`、包内旧托盘）→ 手动升级时先确认再结束它们 →
  确认空闲后重试 npm（最多 2 次）。自动升级遇到第三方进程只记日志、不弹窗、下轮再试。
  服务现在也不再以包目录为工作目录启动（脚本路径是绝对的），从根上少一个占用源
- 手动「检查更新」只读取 `npm view @atlisp/mcp version`，不会修改任何文件

### 托盘自动更新

托盘 exe 不再随 `@lisp/mcp` 发布，而是由 `atlisp-tray` 首次运行时下载安装到
`%LOCALAPPDATA%\Programs\atlisp-mcp\AtlispTray.exe`。升级 `@lisp/mcp` 后托盘也要换新：

1. **托盘只做判断，不下载、不替换自己**：升级成功后比较当前 exe 与包内
   `dist\tray-manifest.json` 的 SHA256，不同则启动 `atlisp-tray`
   （参数 `--wait-pid <当前PID> --silent [--start-server]`）并退出。
2. **由启动器完成替换**：`atlisp-tray` 等旧托盘退出（exe 解锁）→ 按 manifest
   下载新 exe 并校验 SHA256 → 写到 `%LOCALAPPDATA%\Programs\atlisp-mcp` →
   拉起新托盘。整个过程是 Node 脚本，没有自建 PE 参与。
3. **为什么删掉 `AtlispUpdater.exe`**：「运行中的程序覆盖自己的可执行文件」是
   Defender 云端 ML 判 `Trojan:Win32/Wacatac.!ml` 的高权重特征。把它交给 Node
   启动器后，交付物里少一个未签名 PE，也不再出现自替换模式。
4. **不做的事**：不生成 `.cmd`/`.bat`、不写注册表、不在托盘运行期间改文件。
   旧版留下的 `%APPDATA%\atlisp-mcp\update-tray.cmd` 与 `.AtlispTray.update.exe`
   会在托盘启动时清掉（关键字 `tray-update` 写入 `tray.log`）。
5. **失败降级**：目录不可写、下载失败或校验不过时只记日志并提示「退出托盘后运行
   `atlisp-tray` 更新」，不会弹 UAC，也不会执行未校验的文件。


**版本号怎么读**

- 顶层状态行 `图纸知识库：在线 · 服务 v0.2.2`：**正在运行的进程**版本（`/health` 返回）
- 子菜单 `运行环境：… · 本机包 v0.2.0`：**本机 Python 环境里 pip 安装**的版本
- 两者不同时，子菜单会多一行提示：
  - 服务是托盘启动的、且本机更新 → 自动重启服务应用新版本
  - 服务是外部/远程启动的 → 只提示；本机实例可用「重启本地知识库服务」确认后接管

服务日志：`%APPDATA%\atlisp-mcp\logs\server-YYYYMMDD.log`
托盘日志：`%APPDATA%\atlisp-mcp\logs\tray.log`
npm 任务日志：`%APPDATA%\atlisp-mcp\logs\npm-*.log`
Node.js 安装日志：`%APPDATA%\atlisp-mcp\logs\node-msi-*.log`
Node.js 安装包缓存：`%LOCALAPPDATA%\atlisp-mcp\downloads\`
portable Node.js：`%LOCALAPPDATA%\atlisp-mcp\node\`
首次自动开启自启的标记：`%APPDATA%\atlisp-mcp\autostart-default.txt`（删除后下次启动会重新检查）

## 自动检测顺序

**Node.js**：配置项 → `%ProgramFiles%\nodejs\node.exe` → fnm / nvm / scoop → portable 目录（`%LOCALAPPDATA%\atlisp-mcp\node`）→ `PATH` 中的 `node.exe`。

**@lisp/mcp**：

1. 配置项 `ServerScript` 或环境变量 `ATLISP_MCP_SCRIPT`
2. 托盘 exe 同目录 / 上级目录的 `dist/atlisp-mcp.js`、`src/atlisp-mcp.js`（方便开发）
3. npm 全局目录下的 `@atlisp/mcp/dist/atlisp-mcp.js`（通过 `npm root -g` 获取）

## 与 Windows 服务模式的关系

如果已经用 `service.ps1 install` 安装了名为 `atlisp-mcp` 的 Windows 服务，托盘会优先使用服务：

- 菜单里的启动/停止操作改为 `sc start` / `sc stop`
- 不会额外启动一个 node 进程
- 服务操作通常需要管理员权限；权限不足时托盘会给出错误提示

如果使用普通进程模式，托盘启动的 node 进程**不会随托盘退出而结束**（默认 `StopServerOnExit=false`），退出托盘后服务仍在后台运行。

## 与 `atlisp-mcp --install-autostart` 的区别

| 方式 | 登录后启动 | 管理方式 |
|------|-----------|----------|
| `atlisp-mcp --install-autostart` | 直接启动服务（无界面） | 命令行 |
| 托盘“随 Windows 启动” | 启动托盘，由托盘拉起服务 | 托盘菜单 |

两种方式可以同时使用；如果同时启用，托盘会通过 `/health` 发现服务已在运行，不会重复启动。

## 下载 / 升级说明

### 安装 Node.js

检测不到 Node.js 时（或从菜单选择“下载并安装 Node.js”），托盘会：

1. 自动识别架构（`x64` / `arm64` / `x86`）
2. 从 `NodeMirror` 下载对应版本，例如：
   `https://npmmirror.com/mirrors/node/v22.12.0/node-v22.12.0-x64.msi`
3. 校验下载文件大小
4. 通过 UAC 提权，执行静默安装：
   `msiexec /i node-v22.12.0-x64.msi /qn /norestart /l*v <log>`
5. 安装完成后重新探测 Node.js，并继续提示安装 `@lisp/mcp`

如果下载失败，托盘会询问是否改用 winget 安装；如果 `msiexec` 失败，会显示退出码和安装日志路径。

菜单里的「安装 Node.js…」会**优先用 winget**（`OpenJS.NodeJS.LTS`，清单自带哈希校验，比托盘自己下载更干净）；没有 winget 才回退到镜像 MSI。

> MSI 安装包会缓存在 `%LOCALAPPDATA%\atlisp-mcp\downloads\`，可手动重新运行。  
> 默认版本 `22.12.0`；改 `tray.json` 的 `NodeVersion` 可指定其他版本（需确认镜像中存在对应文件）。

### 安装 / 升级 @lisp/mcp

- 安装与升级都通过 npm 完成：`npm install -g @atlisp/mcp@latest`
- **没有 .NET SDK 的机器**：`edge-js` 的安装脚本会无条件 `spawn dotnet`（构建 CoreCLR bootstrap），没装 SDK 时报 `Error: spawn dotnet ENOENT` 让 npm 退出码 1。Windows 端走 native CLR + COM，用不到 bootstrap，所以托盘检测不到 `dotnet` 时自动给 npm 追加 `--ignore-scripts`，再调用 `EdgeNativeSupport.Repair()` 把 VC 运行时 DLL 复制到 `edge-js\lib\native\win32\<arch>\<node-abi>\`（这一步本来是安装脚本做的）。安装窗口会提示「已跳过 npm 安装脚本」，不影响使用
- **定时自动升级**（默认关闭）：开启后默认每 24 小时执行一次 `npm view @atlisp/mcp version`，发现比本机新就自动升级；升级前停止服务（Windows 会锁定 `edge-js` 原生模块），升级后按原状态重启。全程不弹窗口，失败只记托盘日志并在气泡里提示，下次再重试。可在「设置 → 定时自动检查并升级 @lisp/mcp」开启/关闭，或改 `tray.json` 的 `AutoUpgrade` / `AutoUpgradeHours`
  - 旧版本默认是「每 1 小时自动静默升级」；升级到本版后 `tray.json` 会一次性迁移为 `AutoUpgrade=false`、`AutoUpgradeHours=24`（`ConfigVersion` 记到 `1`），需要自动升级请手动重新开启
- 如果全局 npm 目录需要管理员权限，托盘会在失败后提示以管理员身份重试（会弹出 UAC）；自动升级不会弹 UAC，失败留给下一次或手动升级
- 升级前如果服务正在运行，升级完成后托盘会自动重启服务
- **包目录被占用（EBUSY）时自动释放**：npm 替换全局包的做法是把整个
  `node_modules\@atlisp\mcp` 改名成 `.mcp-XXXXXX`，只要还有进程「在里面」Windows 就拒绝
  （进程的当前目录在包目录里、映射了 `edge-js` 原生 DLL、或运行包内的 exe）。托盘在 npm
  报 EBUSY 后会依次：停掉自己拉起的服务 → 停 Windows 服务 → 把自己的 CWD 移出包目录 →
  用「改一次目录名再改回来」探测是否真的空闲 → 找出命令行/可执行文件路径指向该目录的进程
  （MCP 客户端拉起的 server、残留 `cad-worker`、包内旧托盘）→ 手动升级时先确认再结束它们 →
  确认空闲后重试 npm（最多 2 次）。自动升级遇到第三方进程只记日志、不弹窗、下轮再试。
  服务现在也不再以包目录为工作目录启动（脚本路径是绝对的），从根上少一个占用源
- 手动「检查更新」只读取 `npm view @atlisp/mcp version`，不会修改任何文件

**版本号怎么读**：exe 的版本资源固定 `1.0.0.0`（为了让 hash 跨版本稳定），真实版本来自
`AtlispTray.version`（`atlisp-tray` 安装/更新时写入），没有 sidecar 时读 npm 包里的 `package.json`，托盘「关于」里显示的是这个。

## 杀软误报（Defender / 360 / 火绒）

托盘是**未签名**的 .NET WinForms exe，同时具备「写启动项、下载并执行安装包」等能力，
这在 Defender 的云端 ML 模型（报 `Trojan:Win32/Wacatac.B!ml` 一类 `!ml` 后缀）眼里和恶意软件高度重合。
已做的降噪改动：

- **版本资源补全**：exe 里有 `CompanyName=atlisp.cn`、`ProductName=@lisp MCP Server`、
  `FileDescription`、`Copyright`、`LegalTrademarks`（之前只有版本号，发布者字段是空的，是 ML 模型的强特征）。
- **不再生成任何 `.cmd`/`.bat` 脚本、也不再自我替换**：托盘只判断版本并退出，更新由
  `atlisp-tray`（Node 脚本）在 exe 解锁后完成。「`tasklist` 轮询父进程 + `copy /y` 覆盖 exe + `start`」
  与「运行中的程序覆盖自身」这两类形态都不再出现。
  提权安装 npm 包也不再往 `%TEMP%` 落批处理：直接把命令行交给提权后的 `cmd`（参数里带输出重定向），
  并且**不隐藏控制台窗口**（隐藏提权执行本身就是可疑特征）。
- **不再调用 PowerShell**：升级前探测「谁占着包目录」原来靠
  `powershell -ExecutionPolicy Bypass` + 经 stdin 灌 `Get-CimInstance Win32_Process`，
  现在改成进程内 `System.Management` 直接查 WMI。`-ExecutionPolicy Bypass` 是杀软静态特征里
  命中率极高的字符串，顺带也少了一个隐藏子进程。
- **不再用 `WebClient`**：下载 Node.js / Python 安装包改用 `HttpWebRequest` + 工作线程自己写流，
  先落 `.part` 再改名（`.NET` 里 `WebClient.DownloadFile` + 随后 `Process.Start` 是
  「下载并执行」的标准组合，静态权重很高）。
- **默认不再自动安装新版本**：`AutoUpgrade` 默认 `false`、间隔默认 24h，只检查并提示，避免开机后
  静默联网并在后台执行 `npm install -g`（「下载并执行」形态）。知识库的
  `DwgKbAutoUpgrade`（后台 `pip install` 并重启服务）同样改为默认 `false`（配置版本 v2 会自动迁移）。
- **不再静默写开机自启**：首次启动改为询问（默认按钮在「否」）。「未告知就设置自启」是 ML 模型里
  权重很高的行为；静默启动（`--silent`）不询问也不写标记。
- **不再有自我复制/自迁移**：exe 由 `atlisp-tray` 安装到用户目录，托盘启动时不会复制自身再执行。
- **不再调用 `where.exe` / `taskkill.exe`**：PATH 查找与进程树终止都在进程内完成
  （`ProcessRunner.Where` 扫描 PATH，`ProcessKiller` 用 Toolhelp 快照 + `Process.Kill`），
  少两次 `CreateProcess`，也少了两个常被恶意软件滥用的命令行。
- **完全移除 `WebClient`**：连 SHASUMS 文本也改用 `HttpWebRequest`，IL 里不再出现该类。
- **托盘不再自我替换**：删除 `AtlispUpdater.exe`，更新交给 `atlisp-tray`（Node 脚本）在托盘退出后完成——
  程序里不再有「覆盖自己 exe 再启动」的模式。
- **不再把版本号编译进 exe**：版本资源固定 `1.0.0.0`，真实版本写 `AtlispTray.version`。
  配合 `-deterministic` + `-pathmap` 构建，源码不变时产物**字节一致**（hash 不随发版漂移，信誉能累积）。
- **不执行来源不明的二进制**：Node.js zip 比对官方 `SHASUMS256.txt`，Node MSI / Python 安装包
  先校验 Authenticode ；校验不过就拒绝执行（拿不到哈希清单也拒绝）。手动「安装 Node.js」优先用
  winget（清单本身带哈希校验）。

仍然需要做（代码层面已无能为力）：

> **如果 Defender 是在 `npm install` 阶段（exe 还没运行）就报的**，那说明命中来自**静态扫描**，
> 上面这些运行期行为改动都影响不到它——静态模型只看文件的 PE 结构、IL 里出现的 API/字符串和
> 有无签名。只有两件事能改变判定：**签名**（见下）和**向微软提交误报**。想把「包内 exe 被扫」
> 这条路彻底去掉，只能不把 exe 放进 npm 包（改为单独下载安装）。

1. **代码签名**（唯一根治手段，也是更新器校验链的最后一环）。**当前采用本地签名**
   （Certum SimplySign 云签名证书），完整步骤见
   [`docs/local-signing.md`](../docs/local-signing.md)。仓库里对应的命令：

   ```bat
   npm run build:tray:signed                       :: 编译 + 自动选证书签名 + 生成清单
   npm run build:tray:signed -- --thumbprint A1B2C3D4...   :: 多张证书时指定指纹
   npm run sign:tray                               :: 只重签已存在的 dist\AtlispTray.exe
   npm run sign:proxy -- --proxy http://192.168.1.50:9999 --token <token>   :: 走内网签名代理（服务端：gitee.com/atlisp/sign-proxy；不必本机登录 SimplySign）
   npm run release:signed                          :: 发版一条命令（签 + 基线 + 版本/tag + 清单 + 上传）
   ```

   底层是 `tray/sign.ps1`（`build.ps1 -Sign` / `-SignThumbprint` 会转调它）：
   自动找 Windows SDK 的 `signtool.exe`，`/fd SHA256 /tr <时间戳> /td SHA256` 签名，
   然后 `signtool verify /pa` + `Get-AuthenticodeSignature` 双重校验。
   Certum SimplySign 的要点：证书在 `Cert:\CurrentUser\My` 且 `HasPrivateKey=True`
   （SimplySign Desktop 已登录），时间戳不能省（证书到期后签名仍要有效）。
   Linux 交叉编译环境下没有 `signtool`，发布前在 Windows 上 `npm run sign:tray` 补签。

   仓库里另有两条 CI 签名渠道（SignPath Foundation 免费开源 / Azure Artifact Signing 付费），
   凭据缺失时自动跳过，见 `docs/signpath-signing.md`、`docs/azure-artifact-signing.md`。

   **CI 签名**（`.github/workflows/sign-release.yml`，凭据缺失时自动跳过）：两条渠道任选一条，
   签 `AtlispTray.exe`，签完用 `signtool verify /pa` 校验并上传 artifact。

   | 渠道 | 适用 | 需要的 secrets |
   |---|---|---|
   | **Azure Artifact Signing**（2026-01 由 Trusted Signing 更名，功能不变） | 付费（Basic 档 $9.99/月含 5000 次签名），CI 全自动、无需每次发版人工审批，私钥在 Azure HSM；**证书主体 = Azure 订阅的认证身份**（个人实名或公司） | `AZURE_CLIENT_ID` `AZURE_TENANT_ID` `AZURE_SUBSCRIPTION_ID` `AZURE_TS_ENDPOINT` `AZURE_TS_ACCOUNT` `AZURE_TS_CERT_PROFILE`（OIDC 联合身份，不需要客户端密钥） |
   | **SignPath Foundation** | 开源项目免费（需公开仓库 + OSI 协议，本项目 ISC 符合） | `SIGNPATH_API_TOKEN` `SIGNPATH_ORGANIZATION_ID` `SIGNPATH_PROJECT_SLUG` `SIGNPATH_SIGNING_POLICY_SLUG` `SIGNPATH_ARTIFACT_CONFIG_SLUG` |

   > **坑**：签名后的 exe 必须是最终发布的那一份。CI 的 publish job 因此用
   > `npm publish --ignore-scripts` 发布——否则 `prepack` / `prepublishOnly` 会重新编译，
   > 把刚签好的 exe 覆盖成未签名版本。手动发布时同理：
   > 先 `npm run build`（只构建 JS）→ 放入已签名 exe → `node scripts/check-build.mjs` →
   > `npm publish --ignore-scripts`。
   **发布链路上的闸门**（2026-11）：`sign-release.yml` 在 tag 发布 / `publish=true` 但没配签名凭据时
   默认直接失败；确实拿不到证书时，把仓库变量 **`ALLOW_UNSIGNED_RELEASE=true`** 显式放行（会有
   醒目警告）。`scripts/upload-tray.mjs` 会先解析 PE 的证书表，未签名就拒绝上传（`--allow-unsigned`
   或 `ATLISP_ALLOW_UNSIGNED=1` 才放行）；`dist/tray-manifest.json` 的每个文件带
   `signed: true|false`，下载页据此显示真实状态，不再写死「这个文件没有数字签名」。

   **没有证书时的替代方案见 [`false-positive-submission.md`](false-positive-submission.md)**：
   白名单按**文件哈希**生效，所以托盘二进制要冻结（`tray/exe-baseline.json` 记录基线，
   哈希变化时 `build-tray-manifest` 会告警），而不是每个版本重建一次。
   因此未签名发布（`signer=none`）时 CI 默认**直接从 atlisp.cn 取那份已发布的 exe**并核对
   `tray/exe-baseline.json`，不重新编译；只有把仓库变量 `TRAY_REBUILD` 设为 `true` 才重建
   （重建后必须重新提交误报并更新基线）。

   每次重建的**填表作业单**放在 `tray/false-positive-<版本>.md`（含哈希、大小、版本资源、
   中英文正文、自检清单、提交跟踪表）。当前待提交的是
   [`false-positive-1.12.24.md`](false-positive-1.12.24.md)（`46ea8dd5…`）。

2. **提交误报**：<https://www.microsoft.com/en-us/wdsi/filesubmission>（按「软件开发者」提交，公司名与签名主体一致）。
   国内再报 360 / 火绒 / 腾讯的误报通道。**先改行为再提报**，否则换 hash 后要重提。
3. 不要把 exe 加壳/混淆/UPX；发布时附 `SHA256SUMS`。

## 故障排查

| 现象 | 处理 |
|------|------|
| 托盘图标不出现 | Windows 11 默认折叠新图标：点击任务栏 `^` 找到 “M” 图标并拖到任务栏 |
| 启动失败：未检测到 Node.js | 托盘菜单 → 下载并安装 Node.js（npmmirror）；或在 `tray.json` 中配置 `NodePath` |
| Node.js 下载失败 | 检查网络/镜像；托盘会询问是否改用 winget；也可手动从 npmmirror 下载 MSI 放入 `%LOCALAPPDATA%\atlisp-mcp\downloads\` |
| Node.js 安装失败 | 查看 `%APPDATA%\atlisp-mcp\logs\node-msi-*.log`，常见原因是取消 UAC 或系统策略禁止 MSI |
| 启动失败：未安装 @lisp MCP Server | 托盘菜单 → 下载并安装 |
| 安装失败：`'node' 不是内部或外部命令` | 托盘进程继承的 `PATH` 不含 Node.js 目录（常见于「用托盘装完 Node.js 后没重启 Explorer/注销」）。新版托盘会在执行 npm 前自动把 Node.js 目录补进 `PATH`；若仍失败请重启托盘或注销后重新登录，也可在 `tray.json` 显式配置 `NodePath` |
| 启动后一直是黄色 | 右键 → 查看服务器日志，确认端口是否被占用、CAD 是否已启动 |
| 升级提示 EPERM/EACCES | 同意以管理员身份重试，或把 Node.js 安装到用户目录 |
| 升级报 `EBUSY: ... rename ... node_modules\@atlisp\mcp` | npm 升级要把**整个包目录**改名，任何在用该目录的进程都会挡住它：MCP 客户端（Claude Desktop / VSCode / opencode 等）拉起的服务、从 npm 包目录直接跑的旧托盘、残留的 `cad-worker`。托盘会先停自己拉起的服务并探测目录是否真的空闲；仍被占用时会列出占用进程，手动升级会问一次「是否结束它们」，同意后结束并自动重试 npm。若仍失败（例如自动升级不想杀进程、或占用者是杀软扫描），关掉占用程序后重试，或关掉托盘后手动 `npm install -g @atlisp/mcp@latest`。托盘日志里搜 `locked:` 能看到它探测到/结束了哪些进程 |
| 升级时弹出一个黑色控制台窗口 | 正常：提权安装 npm 包现在直接执行 `cmd`（不再往 `%TEMP%` 落 `.cmd` 临时文件），刻意不隐藏窗口。进度仍在托盘的任务窗口里，那个控制台可以最小化，别关它 |
| 知识库不再自动升级了 | 配置版本 v2 起 `DwgKbAutoUpgrade` 默认 `false`（后台静默 `pip install` 属于杀软敏感形态）。右键菜单 → 图纸知识库 → 勾选「自动检查新版本」即可恢复 |
| 升级后托盘还是旧版本 | 在托盘日志 `%APPDATA%\atlisp-mcp\logs\tray.log` 里搜 `tray-selfupdate`；若提示“不在受管目录”，手动关闭托盘后重新运行 `%LOCALAPPDATA%\Programs\atlisp-mcp\AtlispTray.exe` |
| 托盘没有随 Windows 启动 | 右键勾选“随 Windows 启动托盘”，检查 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `atlisp-mcp-tray` |
| 提示「Node.js 安装包未通过校验」/「Python 安装包未通过校验」 | Authenticode 校验失败（下载被截断、镜像返回了错误页面、或证书链在本机不受信任）。托盘会删除该文件并拒绝执行；改用 `winget install OpenJS.NodeJS.LTS` / `winget install Python.Python.3.12`，或手动从官网下载后自行安装 |
| 提示「下载包校验失败：SHA256 与官方清单不一致」 | 镜像上的 zip 与 `SHASUMS256.txt` 不一致（镜像同步中/被中间人替换）。换 `NodeMirror`、或删掉 `%LOCALAPPDATA%\atlisp-mcp\downloads\` 里的旧包后重试 |
| 「关于」里的版本号和 exe 文件属性里的 1.0.0.0 不一样 | 正常：exe 版本资源固定，真实版本来自同目录 `AtlispTray.version`（或 npm 包 `package.json`） |
| 首次运行被 SmartScreen 拦截 / 被杀软报毒 | exe 未做代码签名（见「杀软误报」）。临时处理：点“更多信息 → 仍要运行”（不建议关闭实时保护或长期加排除项）；根治靠代码签名，拿不到证书时按 [`false-positive-submission.md`](false-positive-submission.md) 提交误报白名单 |

## 代码结构

`AtlispTray.cs` 单文件包含：

- `Program` / `TrayApplication`：托盘生命周期、右键菜单、状态轮询
- `ServerManager`：启动/停止/重启、pid/lock 文件解析、Windows 服务识别
- `HealthMonitor` / `HealthClient`：后台线程轮询 `/health`，避免阻塞 UI
- `ServerLocator`：Node/npm/@lisp mcp 路径与版本探测
- `PythonLocator` / `PythonRunner`：Python ≥3.10 探测、官方安装包静默安装、pip 安装
- `DwgKbServer` / `DwgKbClient` / `DwgKbSettingsForm`：知识库本地服务启停（PID 记录）、状态探活、`/build` 提交、地址与 API Key 设置
- `ZipInstaller` / `PortableInstallJob`：portable Node.js zip 的剥根解压（后台线程）
- `NpmRunner` / `LongTask`：npm 安装、升级、检查更新的异步执行与日志
- `TraySelfUpdate`：按 `tray-manifest.json` 下载/校验新托盘、调用更新器完成自我替换
- `DownloadVerifier`：下载物校验（Node zip 比对官方 SHASUMS256.txt；安装包校验 Authenticode）
- `CodeSign`（`tray/CodeSign.cs`）：WinVerifyTrust 封装，托盘与更新器共用
- `DownloadJob`：npmmirror 下载、进度与文件大小校验
- `IconFactory`：从 exe 提取品牌图标，叠加状态圆点（失败时回退到内置绘制图标）
- `OutputForm`：任务输出与环境诊断窗口
- `AutostartHelper`：`HKCU\...\Run` 托盘自启
- `DeployInspector` / `DeployCenterForm`：部署自检（Node / npm / @lisp/mcp / edge-js / 客户端配置 / 自启 / 脚本）+ 逐项修复、一键部署、首次引导
- `ClientConfigurator` / `JsonPretty`：把 `atlisp` 条目合并写入 Claude Desktop / Cursor / VSCode / opencode 配置（写前备份、非法 JSON 不覆盖）
- `BatchDeployScript`：生成内网批量部署的 PowerShell 脚本 + 说明

构建/发布相关：`scripts/build-tray.mjs`（跨平台构建）、`tray/build.ps1`（Windows csc）、`tray/atlisp-tray.js`（npm 全局命令）。

产物两个 exe（都在 `dist/`，随 npm 包发布）：

| 文件 | 作用 | hash 是否随版本变化 |
|---|---|---|
| `AtlispTray.exe` | 托盘本体（UI、菜单、服务管理） | 只有源码改动才变（版本号不烧进 exe） |
