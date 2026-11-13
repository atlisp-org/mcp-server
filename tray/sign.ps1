# @lisp MCP Server 托盘管理工具 - 本地 Authenticode 签名
#
# 适用：Certum SimplySign 云签名（虚拟卡）、USB 硬件令牌（UKey）、导入到
#       CurrentUser\My 的 PFX —— 三者最终都表现为「当前用户证书存储里有一张
#       带私钥的代码签名证书」，所以签名命令完全一致。
#
# 用法：
#   npm run sign:tray                                # 自动选证书（只有一张时）
#   npm run sign:tray -- --thumbprint A1B2C3D4...    # 指定指纹
#   powershell -ExecutionPolicy Bypass -File tray\sign.ps1 -Thumbprint A1B2...
#   powershell -File tray\sign.ps1 -Path dist\AtlispTray.exe          # 重签已有产物
#
# 环境变量（与参数等价）：
#   ATLISP_TRAY_SIGN_THUMBPRINT   证书指纹（无空格，建议大写）
#   ATLISP_TRAY_TIMESTAMP_URL     RFC3161 时间戳服务，默认 http://timestamp.digicert.com
#                                 Certum 自家：http://time.certum.pl
#
# 两条硬约束：
#   1. 证书在 Cert:\CurrentUser\My（SimplySign 虚拟卡挂在当前用户，不是 LocalMachine）；
#      HasPrivateKey 必须为 True，否则是 SimplySign Desktop 没登录。
#   2. 时间戳必须有（/tr + /td SHA256）。缺时间戳的签名在证书到期当天立刻失效，
#      用户会突然全部变成「签名无效」。

param(
    [string]$Path = '',
    [string]$Thumbprint = $env:ATLISP_TRAY_SIGN_THUMBPRINT,
    [string]$TimestampUrl = $(if ($env:ATLISP_TRAY_TIMESTAMP_URL) { $env:ATLISP_TRAY_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }),
    [switch]$NoVerify,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$message) {
    if (-not $Quiet) { Write-Host $message -ForegroundColor Cyan }
}

function Find-SignTool {
    $roots = @(
        "${env:ProgramFiles(x86)}\Windows Kits\10\bin",
        "$env:ProgramFiles\Windows Kits\10\bin"
    )
    foreach ($root in $roots) {
        if (-not (Test-Path $root)) { continue }
        $found = Get-ChildItem -Path $root -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
            Sort-Object FullName -Descending |
            Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    $command = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    throw "找不到 signtool.exe（需要 Windows 10/11 SDK：https://developer.microsoft.com/windows/downloads/windows-sdk/）。"
}

# Certum SimplySign 未登录时证书不会出现在存储里；UKey 未插入同理。
# 这些场景报「No certificates were found」毫无信息量，所以先自己查一遍。
function Get-CodeSigningCertificates {
    return @(Get-ChildItem -Path Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue)
}

function Format-CertificateList($certificates) {
    return (($certificates | ForEach-Object {
        '  ' + $_.Thumbprint + '  ' + $_.Subject
    }) -join [Environment]::NewLine)
}

function Resolve-Certificate([string]$WantedThumbprint) {
    $certificates = @(Get-CodeSigningCertificates)
    if ($certificates.Count -eq 0) {
        throw @"
在 Cert:\CurrentUser\My 里找不到代码签名证书。
  · SimplySign 云签名：确认 SimplySign Desktop 已启动并登录（邮箱 + 手机 App 上的 6 位 token）；
    托盘图标右键 → Manage certificates → Certificate list 能看到证书才算连上
  · USB 令牌：确认令牌已插入、驱动已安装
  · PFX：先 Import-PfxCertificate -FilePath xxx.pfx -CertStoreLocation Cert:\CurrentUser\My
"@
    }

    if ($WantedThumbprint) {
        $wanted = ($WantedThumbprint -replace '\s', '').ToUpper()
        $hit = @($certificates | Where-Object {
            ($_.Thumbprint -replace '\s', '').ToUpper() -eq $wanted
        })
        if ($hit.Count -eq 0) {
            $list = Format-CertificateList $certificates
            throw "指纹 $wanted 不在当前用户的代码签名证书里。当前可选：`n$list"
        }
        return $hit[0]
    }

    $valid = @($certificates | Where-Object { $_.NotAfter -gt (Get-Date) })
    if ($valid.Count -eq 0) {
        $list = Format-CertificateList $certificates
        throw "当前代码签名证书都已过期：`n$list`n请续期后重试。"
    }
    if ($valid.Count -eq 1) { return $valid[0] }

    # 多张证书时优先 Certum / SimplySign，避免误用测试证书或别的厂商证书
    $certum = @($valid | Where-Object {
        $_.Subject -match 'Certum|SimplySign' -or $_.Issuer -match 'Certum|SimplySign'
    })
    if ($certum.Count -eq 1) { return $certum[0] }

    $list = Format-CertificateList $valid
    throw "找到多张可用的代码签名证书，请用 -Thumbprint 指定（npm run sign:tray -- --thumbprint <指纹>）：`n$list"
}

if (-not $Path) {
    $Path = Join-Path $PSScriptRoot '..\dist\AtlispTray.exe'
}
if (-not (Test-Path $Path)) {
    throw "找不到待签名文件：$Path（先运行 npm run build:tray，或用 -Path 指定）"
}
$Path = (Resolve-Path $Path).Path
$signtool = Find-SignTool
$certificate = Resolve-Certificate $Thumbprint

if (-not $certificate.HasPrivateKey) {
    throw @"
证书没有私钥：$($certificate.Subject)（$($certificate.Thumbprint)）
  · SimplySign：SimplySign Desktop 未连接/会话已过期（约 2 小时），重新登录后重试
  · UKey：令牌未插入，或证书与令牌未关联（proCertum CardManager 里修复）
"@
}

Write-Step "证书：$($certificate.Subject)"
Write-Step "指纹：$($certificate.Thumbprint)（有效期至 $($certificate.NotAfter.ToString('yyyy-MM-dd'))）"
Write-Step "签名：$Path ..."

$thumbprintValue = ($certificate.Thumbprint -replace '\s', '').ToUpper()
& $signtool sign /sha1 $thumbprintValue /fd SHA256 /tr $TimestampUrl /td SHA256 /v $Path
if ($LASTEXITCODE -ne 0) {
    throw "签名失败：$Path（signtool 退出码 $LASTEXITCODE）。常见原因见 docs/local-signing.md 的排错表。"
}

if (-not $NoVerify) {
    Write-Step '校验签名（signtool verify /pa）...'
    & $signtool verify /pa /v $Path
    if ($LASTEXITCODE -ne 0) {
        # 注意：这里失败通常不是签名没写进去，而是缺 Certum 根证书 /
        # 时间戳服务不可达（离线机器）。文件本身仍然带着签名。
        throw "签名已写入，但校验未通过（signtool 退出码 $LASTEXITCODE）。检查网络（时间戳）与 Certum 根证书是否已安装。"
    }

    $signature = Get-AuthenticodeSignature -FilePath $Path
    if ($signature.Status -ne 'Valid') {
        throw "签名状态不是 Valid，而是 $($signature.Status)：$($signature.StatusMessage)"
    }
    if (-not $signature.TimeStamperCertificate) {
        Write-Host '警告：没有时间戳。证书到期后这份签名会立即失效，请检查 -TimestampUrl。' -ForegroundColor Yellow
    } else {
        Write-Step "时间戳：$($signature.TimeStamperCertificate.Subject)"
    }
    Write-Step "签名者：$($signature.SignerCertificate.Subject)"
}

if (-not $Quiet) {
    Write-Host ''
    Write-Host "已签名：$Path" -ForegroundColor Green
    Write-Host '发布前重新生成清单（signed 字段才会是 true）：npm run build:tray-manifest' -ForegroundColor Yellow
}
