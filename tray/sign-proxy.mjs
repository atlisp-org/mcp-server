#!/usr/bin/env node
// @lisp 签名代理（运行在装有 SimplySign Desktop 的 Windows 机器上）
//
// 解决的问题：SimplySign 的私钥在云端 HSM，只能在「已登录 SimplySign Desktop
// 的那台机器」上签；每次手动登录（手机 TOTP）+ 拷文件很烦。这个代理把那台机器
// 变成一个内网 HTTP 签名服务：别的机器（CI / Linux 发布机）把 exe POST 过来，
// 代理调用本机 signtool 签名 + 校验证书链 + 时间戳，再把签好的字节返回。
//
// 安全性：
//   · 必须设置 SIGN_PROXY_TOKEN，请求头 `x-auth-token: <token>` 或
//     `Authorization: Bearer <token>`，比较用 timingSafeEqual（hash 后比较，等长）；
//   · 默认只接受 ≤64 MB 的请求体；
//   · 文件落在系统临时目录、签名后立刻删除；
//   · 不提供任意命令执行能力——只跑固定参数的 signtool。
//
// 用法（在装 SimplySign Desktop 的 Windows 上）：
//   $env:SIGN_PROXY_TOKEN = "<随机长串>"
//   node sign-proxy.mjs
//   # 可选：
//   $env:SIGN_PROXY_PORT = "9999"          # 默认 9999
//   $env:SIGN_PROXY_BIND = "0.0.0.0"       # 默认 0.0.0.0（局域网可达）
//   $env:SIGN_PROXY_TIMESTAMP = "http://timestamp.digicert.com"
//
// 自检：
//   curl -H "x-auth-token: $env:SIGN_PROXY_TOKEN" http://192.168.1.50:9999/health
//
// 防火墙（只需一次，管理员 PowerShell）：
//   New-NetFirewallRule -DisplayName "atlisp-sign-proxy" -Direction Inbound `
//     -Protocol TCP -LocalPort 9999 -Action Allow -Profile Private
//
// 注意：Node 必须装在运行的这台机器上（atlisp-mcp 已装的话自带 portable Node：
//   %LOCALAPPDATA%\atlisp-mcp\node\node.exe）。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const PORT = Number(process.env.SIGN_PROXY_PORT || 9999);
const BIND = process.env.SIGN_PROXY_BIND || '0.0.0.0';
const TOKEN = process.env.SIGN_PROXY_TOKEN || '';
const TIMESTAMP = process.env.SIGN_PROXY_TIMESTAMP || 'http://timestamp.digicert.com';
const MAX_BYTES = Number(process.env.SIGN_PROXY_MAX_MB || 64) * 1024 * 1024;

function log(message) {
  console.log(`[sign-proxy] ${new Date().toISOString()} ${message}`);
}

function fail(message) {
  console.error(`[sign-proxy] ${message}`);
  process.exit(1);
}

/** 递归找文件（深度受限，避免扫整个磁盘）。 */
function walk(dir, depth, onFile) {
  if (depth < 0) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, depth - 1, onFile);
    else onFile(full);
  }
}

/**
 * 找 signtool.exe 的所有候选（按优先级）。踩过的坑：Windows SDK 没装时
 * 只有 `signtool.exe` 这个名字，spawn 直接 ENOENT，而错误信息里看不出是
 * 「没装 SDK」还是「路径错」，所以这里把候选清单也一起报给 /health。
 */
function findSignToolCandidates() {
  const candidates = [];
  const seen = new Set();
  const push = (value) => {
    if (!value) return;
    const full = value.trim();
    if (!full || seen.has(full.toLowerCase())) return;
    try {
      if (!fs.existsSync(full)) return;
    } catch {
      return;
    }
    seen.add(full.toLowerCase());
    candidates.push(full);
  };

  // 1) 显式指定优先
  push(process.env.SIGN_PROXY_SIGNTOOL);

  // 2) 托盘约定位置：把下载到的 signtool.exe 丢这里即可
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) push(path.join(localAppData, 'atlisp-mcp', 'tools', 'signtool.exe'));

  // 3) Windows SDK / Microsoft SDKs
  const roots = [];
  const pf86 = process.env['ProgramFiles(x86)'];
  const pf = process.env.ProgramFiles;
  if (pf86) {
    roots.push(path.join(pf86, 'Windows Kits', '10', 'bin'));
    roots.push(path.join(pf86, 'Windows Kits', '8.1', 'bin'));
    roots.push(path.join(pf86, 'Microsoft SDKs', 'Windows'));
  }
  if (pf) roots.push(path.join(pf, 'Windows Kits', '10', 'bin'));

  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    walk(root, 6, (file) => {
      if (/signtool\.exe$/i.test(file) && /[\\/]x64[\\/]/i.test(file)) found.push(file);
    });
  }
  // 版本号目录越大越新 → 路径倒序（...\10.0.22621.0\ 优先于 ...\10.0.19041.0\）
  found.sort().reverse();
  for (const file of found) push(file);

  // 4) PATH
  try {
    const out = execFileSync('where.exe', ['signtool.exe'], { encoding: 'utf8', windowsHide: true });
    for (const line of out.split(/\r?\n/)) push(line);
  } catch {
    // 不在 PATH 里属正常
  }

  return candidates;
}

function resolveSignTool() {
  const candidates = findSignToolCandidates();
  return { path: candidates.length ? candidates[0] : null, candidates };
}

const SIGNTOOL_HINT =
  'signtool.exe 未找到。三选一：\n' +
  '  1) 安装 Windows SDK（只需 “Windows SDK Signing Tools” 组件）；\n' +
  '  2) 下载 signtool.exe 放到 %LOCALAPPDATA%\\atlisp-mcp\\tools\\signtool.exe；\n' +
  '  3) 设置环境变量 SIGN_PROXY_SIGNTOOL=<signtool.exe 完整路径> 后重启代理。';

function powershell(script) {
  // PowerShell 5.1 默认按系统 ANSI（中文机器是 GBK）写 stdout，直接读会得到乱码的
  // 证书主体（"河北省/邢台市" 变问号）。显式切 UTF-8 再解析 JSON。
  const wrapped = '$OutputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script;
  return execFileSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrapped],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 }
  ).trim();
}

function normalizeList(value) {
  if (value == null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

/** 列出当前用户证书存储里「可用（带私钥、未过期）」的代码签名证书。 */
function listCertificates() {
  // 注意：整段必须是**一条** PowerShell 语句（分号分隔），不能把管道拆到多行参数里——
  // 之前用数组 join(' ') 拼，Select-Object 后面的 ConvertTo-Json 会被当成属性名。
  const script =
    '$c = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert -ErrorAction SilentlyContinue ' +
    '| Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } ' +
    '| Select-Object Thumbprint, Subject, @{n="NotAfter";e={$_.NotAfter.ToString("o")}}; ' +
    'ConvertTo-Json -Compress -InputObject @($c)';
  try {
    return normalizeList(JSON.parse(powershell(script) || '[]'));
  } catch (error) {
    log(`列证书失败：${error.message}`);
    return [];
  }
}

function pickCertificate(preferredThumbprint) {
  const certs = listCertificates();
  if (certs.length === 0) {
    throw new Error(
      '当前用户证书存储里没有可用的代码签名证书：SimplySign Desktop 是否已登录（会话约 2 小时）？'
    );
  }
  if (preferredThumbprint) {
    const wanted = preferredThumbprint.replace(/\s/g, '').toUpperCase();
    const hit = certs.find((c) => String(c.Thumbprint).replace(/\s/g, '').toUpperCase() === wanted);
    if (!hit) throw new Error(`指纹 ${wanted} 不在可用证书里（共 ${certs.length} 张）`);
    return hit;
  }
  if (certs.length === 1) return certs[0];
  const certum = certs.filter((c) => /Certum|SimplySign/i.test(`${c.Subject} ${c.Issuer || ''}`));
  if (certum.length === 1) return certum[0];
  throw new Error(`找到 ${certs.length} 张可用证书，请用 x-thumbprint 指定`);
}

function verifyFile(file) {
  const output = powershell(
    '$s = Get-AuthenticodeSignature -FilePath \'' + file.replace(/'/g, "''") + '\'; ' +
      '$r = [ordered]@{ status = [string]$s.Status; ' +
      'signer = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { "" }; ' +
      'timestamp = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { "" } }; ' +
      'ConvertTo-Json -Compress -InputObject $r'
  );
  return JSON.parse(output || '{}');
}

function signFile(signtool, file, thumbprint) {
  const args = ['sign', '/sha1', thumbprint, '/fd', 'SHA256', '/tr', TIMESTAMP, '/td', 'SHA256', '/v', file];
  try {
    execFileSync(signtool, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(SIGNTOOL_HINT);
    const output = `${error.stdout || ''}${error.stderr || ''}`.trim();
    throw new Error(`signtool sign 失败：${output || error.message}`);
  }

  const verifyArgs = ['verify', '/pa', '/v', file];
  try {
    execFileSync(signtool, verifyArgs, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  } catch (error) {
    const output = `${error.stdout || ''}${error.stderr || ''}`.trim();
    throw new Error(`signtool verify 失败（签名已写入，但链/时间戳校验不过）：${output || error.message}`);
  }

  const info = verifyFile(file);
  if (info.status !== 'Valid') {
    throw new Error(`签名状态不是 Valid：${info.status || 'unknown'}`);
  }
  if (!info.timestamp) {
    throw new Error('签名缺少时间戳（证书到期后签名会失效）');
  }
  return info;
}

function tokenMatches(provided) {
  if (!TOKEN) return true; // 未设置 token 视为「不校验」（仅建议在完全可信的内网这么用）
  if (!provided) return false;
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}

function requestToken(req) {
  const direct = req.headers['x-auth-token'];
  if (direct) return String(direct);
  const auth = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1] : '';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`请求体超过上限 ${Math.round(limit / 1024 / 1024)} MB`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

async function handleHealth(req, res) {
  const signtool = resolveSignTool();
  const certs = listCertificates();
  sendJson(res, 200, {
    ok: true,
    host: os.hostname(),
    platform: process.platform,
    node: process.version,
    signtool: signtool.path,
    signtoolCandidates: signtool.candidates.slice(0, 5),
    hint: signtool.path ? undefined : SIGNTOOL_HINT,
    timestampUrl: TIMESTAMP,
    tokenRequired: Boolean(TOKEN),
    certificates: certs.map((c) => ({ thumbprint: c.Thumbprint, subject: c.Subject, notAfter: c.NotAfter })),
  });
}

async function handleSign(req, res) {
  let body;
  try {
    body = await readBody(req, MAX_BYTES);
  } catch (error) {
    sendJson(res, 413, { ok: false, error: error.message });
    return;
  }
  if (!body || body.length < 1024) {
    sendJson(res, 400, { ok: false, error: '请求体太短，应为待签名的 PE 文件字节' });
    return;
  }

  const temp = path.join(os.tmpdir(), `atlisp-sign-${crypto.randomBytes(6).toString('hex')}.exe`);
  try {
    const signtool = resolveSignTool();
    if (!signtool.path) throw new Error(SIGNTOOL_HINT);

    fs.writeFileSync(temp, body);
    const certificate = pickCertificate(req.headers['x-thumbprint']);
    const thumbprint = String(certificate.Thumbprint);
    log(`签名 ${body.length} B，证书 ${thumbprint}（${certificate.Subject}）`);
    const info = signFile(signtool.path, temp, thumbprint);
    const signed = fs.readFileSync(temp);

    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': signed.length,
      'x-sign-status': 'valid',
      'x-sign-thumbprint': thumbprint,
      'x-sign-sha256': crypto.createHash('sha256').update(signed).digest('hex'),
      // 头里只放 ASCII 安全的值：中文/特殊字符统一 encodeURIComponent
      'x-sign-signer': encodeURIComponent(info.signer || certificate.Subject || ''),
      'x-sign-timestamp': encodeURIComponent(info.timestamp || ''),
      'x-sign-timestamp-url': encodeURIComponent(TIMESTAMP),
    });
    res.end(signed);
    log(`完成：${signed.length} B`);
  } catch (error) {
    log(`失败：${error.message}`);
    sendJson(res, 500, { ok: false, error: error.message });
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      // 临时文件删不掉不影响结果
    }
  }
}

const server = http.createServer((req, res) => {
  // 只处理 /health 与 /sign；其它路径 404
  if (!tokenMatches(requestToken(req))) {
    sendJson(res, 401, { ok: false, error: 'unauthorized（检查 x-auth-token / Bearer token）' });
    return;
  }

  const url = (req.url || '/').split('?')[0];
  try {
    if (req.method === 'GET' && url === '/health') {
      handleHealth(req, res).catch((error) => sendJson(res, 500, { ok: false, error: error.message }));
      return;
    }
    if (req.method === 'POST' && url === '/sign') {
      handleSign(req, res).catch((error) => sendJson(res, 500, { ok: false, error: error.message }));
      return;
    }
    sendJson(res, 404, { ok: false, error: 'not found（可用：GET /health，POST /sign）' });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message });
  }
});

server.listen(PORT, BIND, () => {
  const certs = listCertificates();
  const signtool = resolveSignTool();
  log(`监听 http://${BIND}:${PORT}`);
  log(`signtool：${signtool.path || '(未找到)'}`);
  if (!signtool.path) {
    for (const line of SIGNTOOL_HINT.split('\n')) log(line);
  } else if (signtool.candidates.length > 1) {
    log(`其它候选：${signtool.candidates.slice(1, 4).join(' | ')}`);
  }
  log(`时间戳：${TIMESTAMP}`);
  if (!TOKEN) log('警告：未设置 SIGN_PROXY_TOKEN，任何能访问该端口的人都能让本机签名');
  log(`可用证书：${certs.length} 张`);
  for (const cert of certs) log(`  ${cert.Thumbprint}  ${cert.Subject}  （至 ${cert.NotAfter}）`);
});
