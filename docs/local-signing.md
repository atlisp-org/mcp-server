# 本地代码签名（Certum SimplySign）

给 `dist/AtlispTray.exe` 做 Authenticode 签名，消掉 SmartScreen「未知发布者」、降低
Defender `!ml` 误报。本文只讲**本地签名**（不走 CI 的签名渠道），适用于：

- **Certum SimplySign 云签名**（虚拟卡，私钥在 Certum 云端 HSM，导不出来）
- USB 硬件令牌（UKey）
- 导入到 `Cert:\CurrentUser\My` 的 PFX

三者在签名这一步完全一样：都表现为「当前用户证书存储里有一张带私钥的代码签名证书」，
所以命令一共就两条。

> 签名只能在 **Windows** 上做（需要 Windows SDK 的 `signtool.exe`）。
> Linux 可以交叉编译出 exe，但要拷到 Windows 上补签。

---

## 0. 激活时先存 TOTP 密钥（一次性，24 小时有效）

SimplySign 的激活二维码就是一个标准 otpauth URI：

```
otpauth://totp/xxx?secret=BASE32SECRET&digits=6&period=30
```

1. 打开激活邮件里的链接，得到二维码页面
2. **先别用手机扫**。用二维码解析工具读内容，把 `secret=` 后面那串 base32 存进密码管理器
   （1Password / Bitwarden 可直接存 otpauth URI，之后随时能出 6 位动态码）
3. **再**用手机 SimplySign App 扫同一个二维码完成账号绑定

二维码只能用一次、24 小时内有效；扫过之后密钥固定。丢了只能找 CA 重发激活邮件（旧密钥作废）。
**这个密钥等同第二因素**，不要提交到仓库。

## 1. 装 SimplySign Desktop 并登录

1. 下载 **SimplySign Desktop**（certum.eu / certum.cn）。安装时**只勾选 SimplySign Desktop**，
   不要选 proCertum SmartSign
2. 用**证书绑定的邮箱** + **手机 App 上显示的 6 位 token** 登录
3. 登录后常驻托盘，虚拟卡挂载成功。托盘右键 → `Manage certificates` → `Certificate list`
   能看到证书才算连上
4. 授权会话约 **2 小时**，过期后要重新输 token（签名时会话断了大不了重登再签）

> 登录后**不要删证书**，删了无法恢复，只能重新买。

## 2. 取证书指纹

```powershell
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Format-List Subject, Thumbprint, NotAfter, HasPrivateKey
```

要求：

- 位置是 `CurrentUser\My`，**不是** `LocalMachine\My`
- **`HasPrivateKey` 必须是 `True`**。是 `False` 说明 SimplySign Desktop 没登录 / 会话过期 / UKey 没插
- 指纹 40 位十六进制，去掉空格，建议大写

`npm run sign:tray` 在不传指纹时会自动选证书（只有一张时直接用；多张时优先 Certum /
SimplySign，仍然歧义就报错并列出候选）。

## 3. 签名

### 方式 A：构建 + 签名一条命令（推荐）

```powershell
npm run build:tray:signed
# 等价于：node scripts/build-tray.mjs --sign && node scripts/build-tray-manifest.mjs

# 多张证书时指定指纹
npm run build:tray:signed -- --thumbprint A1B2C3D4E5F6...
```

签名成功后紧接着生成 `dist/tray-manifest.json`，此时 `signed` 字段才为 `true`。

### 方式 B：只重签已有 exe（不重新编译）

```powershell
npm run sign:tray
npm run sign:tray -- --thumbprint A1B2C3D4E5F6... --path dist/AtlispTray.exe
npm run build:tray-manifest        # 重签后必须重新生成清单
```

适用场景：exe 是在 Linux 上编译后拷过来的；上次签的时候会话过期了；想换时间戳服务重签。

### 方式 C：直接调 PowerShell 脚本

```powershell
powershell -ExecutionPolicy Bypass -File tray\sign.ps1
powershell -ExecutionPolicy Bypass -File tray\sign.ps1 -Thumbprint A1B2... -Path dist\AtlispTray.exe
```

环境变量与参数等价：`ATLISP_TRAY_SIGN_THUMBPRINT`、`ATLISP_TRAY_TIMESTAMP_URL`。

### 方式 D：签 `cad-rothelper.dll`（随 npm 包分发）

`dist/cad-rothelper.dll` 是 edge-js 在 Node 进程内加载的托管程序集，不签也能跑，
但它随 npm 包分发（`files` 只排除了 `*.exe`），未签名的 PE 会被杀软静态扫描盯上，
企业 WDAC/AppLocker 也可能拦加载：

```powershell
npm run build:rot   # 产出 dll（版本资源固定 1.0.0.0，签名才能过元数据校验）
npm run sign:rot    # 等价于 npm run sign:tray -- --path dist/cad-rothelper.dll
```

dll 不进 `tray-manifest.json`，签完直接发布即可。顺序必须是 build → 签名 →
`npm publish --ignore-scripts`：任何一次重新构建（含 `prepublishOnly`）都会覆盖签名。
`npm run release:signed` 已包含这一步。

底层执行的就是 CA 手册里那条命令：

```
signtool sign /sha1 <指纹> /fd SHA256 /tr <时间戳> /td SHA256 /v <文件>
signtool verify /pa /v <文件>
```

**时间戳（`/tr` + `/td SHA256`）不能省**：没有时间戳的签名在证书到期当天立即失效，
用户那边会突然全部变成「签名无效」。默认用 DigiCert，Certum 自家可换
`http://time.certum.pl`。

## 4. 验证

脚本已自动做 `signtool verify /pa`，也可以手工再确认一次：

```powershell
signtool verify /pa /v dist\AtlispTray.exe

Get-AuthenticodeSignature dist\AtlispTray.exe |
  Format-List Status, @{n='Signer';e={$_.SignerCertificate.Subject}},
              @{n='Timestamp';e={$_.TimeStamperCertificate.Subject}}
```

- `Status` 必须是 **`Valid`**（`NotSigned` / `UnknownError` 都不算）
- `Signer` 是证书主体 —— 以后用户看到的「发布者」就是这个名字
- `Timestamp` 不为空才算完整签名

两个二进制一起复核（跨平台，只看 PE 里有没有证书表）：

```powershell
node scripts/check-signed.mjs dist/AtlispTray.exe dist/cad-rothelper.dll
```

## 5. 只做本地签时的发布流程

**不要 push tag。** `sign-release.yml` 在 tag 发布时没配 `AZURE_TS_*` / `SIGNPATH_*`
会直接失败（这是故意的闸门，防止未签名产物上线）。签名代理不是必需品：本地手动签
就能完成整条发布链。

### 5.1 一条命令（推荐）

```powershell
# 前提：SimplySign Desktop 已登录（手机 TOTP），工作区已提交干净
npm run release:signed                 # 默认 patch
npm run release:signed -- minor
npm run release:signed -- --no-test    # 跳过测试
npm run release:signed -- --no-bump    # 版本已 bump 过，只签+基线+清单+上传
```

脚本按顺序做（任何一步失败即停）：

1. 前置检查：Windows / 工作区干净 / 自上个 tag 以来有提交 / 证书带私钥
2. `npm test` + `npm run lint`
3. **编译 + 签名**托盘（`scripts/build-tray.mjs --sign` → `tray/sign.ps1` → signtool）
4. **校验签名**：`Get-AuthenticodeSignature` 必须 `Valid` 且有时间戳
5. **更新 `tray/exe-baseline.json`**（用签名后的哈希，版本号填目标版本）并 `git add`
6. `npm run release <bump>`：版本 + CHANGELOG + 提交（**带上已暂存的基线**）+ tag
7. `npm run build` + `check-build`（`dist/build-meta.json` 对齐新版本）
8. **签名 `cad-rothelper.dll`**（上一步的 build 会把它重编成未签名版本，必须补签）
9. `npm run build:tray-manifest`（重新生成 `signed: true` 的清单）
10. 上传到 atlisp.cn（需要 `ATLISP_UPLOAD_KEY`；没有就停下打印命令，退出码 2）
11. 打印 `npm publish` 与 tag 推送注意事项（**不会自动发布 / 不会自动推 tag**）

两个「必须你自己来」的环节：**登录 SimplySign**、**最后执行 `npm publish`**。

> 顺序很关键：基线必须在 tag 之前提交。CI 的「复用已发布托盘」路径是按 tag 里的
> `tray/exe-baseline.json` 核对哈希的；基线提交在 tag 之后，tag 发布就会失败。

### 5.2 等价的手动步骤

```powershell
# 1. 签名（不涉及版本号，exe 里版本资源固定 1.0.0.0）
npm run build:tray:signed

# 2. 基线（用签名后的哈希；未签名会被拒绝）
node scripts/update-tray-baseline.mjs --version <目标版本>

# 3. 版本 + CHANGELOG + tag（基线已暂存，会被带进这个提交）
git add tray/exe-baseline.json
npm run release patch

# 4. 重建 JS 侧 + 清单
npm run build
node scripts/check-build.mjs
npm run sign:rot          # dll 被上面的 build 重编成未签名，必须补签
npm run build:tray-manifest

# 5. 上传（未签名会被拒绝）
$env:ATLISP_UPLOAD_KEY = "atlisp_xxx"
node scripts/upload-tray.mjs

# 6. 发布
npm publish --access public --ignore-scripts
```

`--ignore-scripts` 是硬要求：`prepublishOnly` 会重新构建，理论上可能覆盖已签名产物。

基线现在由脚本维护，不用手算哈希；只想看签名产物的哈希时：

```powershell
node scripts/update-tray-baseline.mjs --dry-run
```

### 如果还想发 GitHub Release

`release-assets` job 只在 tag 上跑。要复用它，需要两件事：

1. 先上传 `upload-tray.mjs`，并让 `tray/exe-baseline.json` 等于**签名后**的哈希
2. 仓库变量 `ALLOW_UNSIGNED_RELEASE=true`（名字有误导：它只是放行「CI 不自己签名」，
   产物本身是本地签好的那份），然后 push tag —— 签名 job 会下载线上那份已签名 exe、
   核对基线通过后生成清单并挂 Release

不想动这套就只发 atlisp.cn + npm，客户端仍能从 atlisp.cn 下载。

## 6. 签名代理（可选：远程签名，免每次登录）

适用：发布机是 Linux，或者不想在发布机上登录 SimplySign；但内网有一台 Windows
已经登录 SimplySign Desktop（例如 `192.168.1.50`）。

服务端已独立为 **[gitee.com/atlisp/sign-proxy](https://gitee.com/atlisp/sign-proxy)**：
签名机上只需要这一份仓库（Node 20+ / signtool / SimplySign），不用整份 mcp-server；
本仓库只保留客户端 `scripts/sign-via-proxy.mjs`。

```
Linux / CI ──POST /sign（exe 字节 + token）──▶ Windows 签名代理（sign-proxy/server.mjs）
                                              ├─ signtool sign /sha1 <证书> /tr ... /td SHA256
                                              ├─ signtool verify /pa
                                              └─ Get-AuthenticodeSignature 校验 + 时间戳
            ◀── 签好的字节 + 签名者/时间戳 ─────┘
```

### 6.1 在签名机上部署（一次）

```powershell
# 1) 拉独立仓库到签名机
git clone https://gitee.com/atlisp/sign-proxy.git
cd sign-proxy
#    仓库自带 tools/signtool.exe + 依赖 DLL，不必安装 Windows SDK

# 2) 设 token（务必设：拿到 token 就等于拿到签名权限）
Copy-Item sign-proxy.env.example sign-proxy.env
notepad sign-proxy.env            # 填 SIGN_PROXY_TOKEN=<32 位随机十六进制>

# 3) 启动（默认绑 0.0.0.0:9999）；也可用 start.ps1 读取 sign-proxy.env
node server.mjs
# 没有系统 Node 时用托盘自带的 portable Node：
& "$env:LOCALAPPDATA\atlisp-mcp\node\node.exe" server.mjs

# 4) 常驻：注册「登录时」计划任务（SimplySign 证书在 CurrentUser 存储，
#    不能做成 SYSTEM 身份运行的 Windows 服务）
powershell -ExecutionPolicy Bypass -File install-task.ps1
```

端口、绑定地址、时间戳、请求上限都在 `sign-proxy.env` 里改（`SIGN_PROXY_PORT` /
`SIGN_PROXY_BIND` / `SIGN_PROXY_TIMESTAMP` / `SIGN_PROXY_MAX_MB`）。

防火墙（管理员 PowerShell，一次）：

```powershell
New-NetFirewallRule -DisplayName "atlisp-sign-proxy" -Direction Inbound `
  -Protocol TCP -LocalPort 9999 -Action Allow -Profile Private
```

自检（任意机器）：

```bash
curl -H "x-auth-token: <token>" http://192.168.1.50:9999/health
```

返回里的 `certificates` 是可用证书（指纹/主体/到期），`signtool` 是实际使用的路径。
**`certificates` 为空 = SimplySign Desktop 没登录 / 会话过期。** 服务启动时也会把
证书清单打到控制台。

### 6.2 发布机使用

```bash
# 只查代理状态与证书
npm run sign:proxy -- --proxy http://192.168.1.50:9999 --token <token> --health

# 远程签名（只签已有 dist/AtlispTray.exe，不重新编译）
npm run sign:proxy -- --proxy http://192.168.1.50:9999 --token <token>

# 多张证书时指定指纹
npm run sign:proxy -- --proxy http://192.168.1.50:9999 --token <token> --thumbprint A1B2...

# 之后照旧
node scripts/update-tray-baseline.mjs --version <目标版本>
npm run build:tray-manifest
```

客户端的安全语义（与本地 `npm run sign:tray` 一致）：

- 写回走 `.part` + rename，中断不留半截 exe
- 落盘前**本地再查一次 PE 证书表**，代理返回未签名文件直接丢弃、原文件不动
- `--keep-unsigned` 会把原文件备份成 `<文件>.unsigned`

### 6.3 连不上 / 失败时怎么查

| 现象 | 原因 |
|---|---|
| TCP connect **超时**（不是 refused） | Windows 防火墙丢弃；或代理绑在 `127.0.0.1`；或服务没启动 |
| **refused** | 端口没人监听：服务没起，或端口号不对 |
| `401 unauthorized` | `x-auth-token` 不对（或没带） |
| `500 ... 没有可用的代码签名证书` | SimplySign Desktop 未登录 / 会话过期（约 2 小时） |
| `500 ... signtool sign 失败` | 没装 Windows SDK（找不到 signtool）；或时间戳服务不可达 |
| `signtool verify 失败` | 缺 Certum 根证书，或网络不通（校验要拉时间戳证书） |
| `node: command not found`（在那台机器上） | 用 portable Node 的完整路径：`%LOCALAPPDATA%\atlisp-mcp\node\node.exe` |

> 你之前配的 9999 从别的机器是**超时**而不是 refused，按上表前两条查即可——最可能是
> 绑了 `127.0.0.1` 或没放通防火墙。

### 6.4 安全边界

- token 走明文 HTTP：只在内网用，并且用防火墙限制来源网段；**不要映射到公网**
- 代理只做「固定参数的 signtool 签名」，不提供任意命令执行
- 请求体上限默认 64 MB（`SIGN_PROXY_MAX_MB`），临时文件签名后立即删除

## 7. 排错

| 现象 | 原因 / 处理 |
|---|---|
| `No certificates were found that met all the given criteria` | 证书没挂上：SimplySign Desktop 未登录 / 会话过期 / 装的是 `.exe` 版客户端（改用 `.MSI` 安装，这是 9.1.8.61 的已知问题）；或指纹打错 |
| `证书没有私钥` | `HasPrivateKey=False`：SimplySign 重新登录；UKey 用 proCertum CardManager 修复证书-令牌关联 |
| `The specified PFX password is not correct` / 需要 PIN | 云签名卡一般 pinless；若弹 PIN 窗口，输一次即可（同一会话内只需一次） |
| `SignTool Error: Specify the RFC 3161 timestamp server's URL instead with /tr` | 用了 `/t`（旧 Authenticode 时间戳），改用 `/tr` + `/td sha256`；本仓库脚本已是 `/tr` |
| 时间戳超时 | 换服务器：`--timestamp-url http://time.certum.pl`；离线机器必须联网才能签 |
| `verify` 失败但签名确实写进去了 | 缺 Certum 根证书或网络不通（校验要拿时间戳证书）。装根证书后重试，或用 `-NoVerify` 只签名 |
| 签名成功但属性里没有时间戳 | 时间戳服务没生效，这份签名到期即失效，必须重签 |
| 续期后 CI/脚本报指纹不存在 | 续期换了新证书 → 指纹变了，更新 `ATLISP_TRAY_SIGN_THUMBPRINT` |

## 8. 预期效果

- 文件属性 → 数字签名里能看到你的主体与时间戳；下载时的 SmartScreen「未知发布者」消失
- **OV 证书刚开始仍可能被 SmartScreen 拦几次**（要攒下载量信誉），EV 才有即时信誉
- Defender 之前若按哈希命中 `!ml`，签名后会明显减少；仍有残留就按
  [`tray/false-positive-submission.md`](../tray/false-positive-submission.md) 提一次，
  正文写明「已签名，签名主体 XXX」
- **固定用同一张证书持续发布**，发布者信誉才累积；换主体等于从零开始
