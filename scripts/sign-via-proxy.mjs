#!/usr/bin/env node
// 通过内网签名代理（独立仓库 https://gitee.com/atlisp/sign-proxy）给托盘 exe 签名。
//
// 适用：发布机是 Linux / 或者不想在发布机上登录 SimplySign —— 只要内网里有一台
// Windows 跑着签名代理（SimplySign Desktop 已登录），就能远程签发。
// 默认签托盘 exe，也可用 --path 指定其他 PE（例如 dist/cad-rothelper.dll）。
//
// 用法：
//   npm run sign:proxy -- --proxy http://192.168.1.50:9999 --token <token>
//   npm run sign:proxy -- --path dist/AtlispTray.exe --keep-unsigned
//   npm run sign:rot:proxy -- --proxy http://192.168.1.50:9999   # 签 cad-rothelper.dll
//   npm run sign:proxy -- --health           # 只看代理状态和可用证书
//
// 环境变量：SIGN_PROXY_URL、SIGN_PROXY_TOKEN
//
// 语义与本地 `npm run sign:tray` 对齐：
//   · 只签**已有**产物，不重新编译；
//   · 写回是「先写 .part 再 rename」，中断不会留下半截 exe；
//   · 签完本地再查一次 PE 证书表（不依赖代理自报），失败即报错；
//   · 未签名的响应绝不落盘（避免把坏文件当成签名版发出去）。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isAuthenticodeSigned } from './pe-signature.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

function log(message) {
  console.log(`[sign:proxy] ${message}`);
}

function fail(message) {
  console.error(`[sign:proxy] ${message}`);
  process.exit(1);
}

function readOption(name) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

function decodeHeader(value) {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const proxyUrl = readOption('--proxy') || process.env.SIGN_PROXY_URL || '';
const token = readOption('--token') || process.env.SIGN_PROXY_TOKEN || '';
const healthOnly = argv.includes('--health');
const keepUnsigned = argv.includes('--keep-unsigned');
const thumbprint = readOption('--thumbprint');

if (!proxyUrl) {
  fail('缺少代理地址：--proxy http://192.168.1.50:9999 或 SIGN_PROXY_URL');
}

const base = proxyUrl.replace(/\/+$/, '');
const authHeaders = token ? { 'x-auth-token': token } : {};

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

async function health() {
  let response;
  try {
    response = await fetch(`${base}/health`, { headers: authHeaders });
  } catch (error) {
    fail(
      `连不上签名代理 ${base}：${error.message}\n` +
        '  1) 代理是否在运行（gitee.com/atlisp/sign-proxy 仓库里 node server.mjs / npm start）；\n' +
        '  2) 是否绑在 0.0.0.0 而不是 127.0.0.1（SIGN_PROXY_BIND）；\n' +
        '  3) Windows 防火墙是否放通该端口（New-NetFirewallRule ... -LocalPort 9999）。'
    );
  }
  const body = await readJson(response);
  if (!response.ok) fail(`代理 /health 返回 ${response.status}：${body.error || JSON.stringify(body)}`);
  return body;
}

const status = await health();
log(`代理 ${base} 正常（主机 ${status.host}，Node ${status.node}）`);
log(`signtool：${status.signtool}`);
log(`时间戳：${status.timestampUrl}${status.tokenRequired ? '（需要 token）' : '（未设 token，风险自负）'}`);
const certificates = Array.isArray(status.certificates) ? status.certificates : [];
if (certificates.length === 0) {
  fail('代理那台机器没有可用的代码签名证书：SimplySign Desktop 是否已登录？');
}
for (const cert of certificates) {
  log(`  证书 ${cert.thumbprint}  ${cert.subject}（至 ${String(cert.notAfter).slice(0, 10)}）`);
}

if (healthOnly) process.exit(0);

const target = path.resolve(readOption('--path') || path.join(root, 'dist', 'AtlispTray.exe'));
if (!fs.existsSync(target)) {
  fail(`找不到待签名文件：${path.relative(root, target)}（先运行 npm run build:tray:unsigned 构建，或 npm run build:tray）`);
}

const original = fs.readFileSync(target);
if (isAuthenticodeSigned(original)) {
  log('提示：这个文件已经有签名，代理会重新签一次（时间戳更新）。');
}
log(`上传签名：${path.relative(root, target)}（${(original.length / 1024).toFixed(1)} KB）`);

const headers = {
  'content-type': 'application/octet-stream',
  ...authHeaders,
};
if (thumbprint) headers['x-thumbprint'] = thumbprint;

let response;
try {
  response = await fetch(`${base}/sign`, {
    method: 'POST',
    headers,
    body: original,
    // 远端要跑 signtool + 时间戳服务，给足时间
    signal: AbortSignal.timeout(180000),
  });
} catch (error) {
  fail(`请求签名失败：${error.message}`);
}

if (!response.ok) {
  const body = await readJson(response);
  fail(`代理签名失败（HTTP ${response.status}）：${body.error || JSON.stringify(body)}`);
}

const signed = Buffer.from(await response.arrayBuffer());
const expectedLength = Number(response.headers.get('content-length') || 0);
if (signed.length < 1024 || (expectedLength && signed.length !== expectedLength)) {
  fail(
    `响应内容不可信：收到 ${signed.length} B（content-length=${expectedLength || '未提供'}）。` +
      '原文件未改动。'
  );
}

// 先写临时文件，校验通过再改名；未签名的响应绝不覆盖原文件
const partPath = `${target}.part`;
fs.writeFileSync(partPath, signed);
if (!isAuthenticodeSigned(fs.readFileSync(partPath))) {
  try { fs.unlinkSync(partPath); } catch { }
  fail('代理返回的文件里没有 Authenticode 证书表，已丢弃（原文件未改动）');
}

if (keepUnsigned) {
  const backup = `${target}.unsigned`;
  fs.writeFileSync(backup, original);
  log(`原文件已备份：${path.relative(root, backup)}`);
}
fs.renameSync(partPath, target);

const sha256 = crypto.createHash('sha256').update(signed).digest('hex');
log(`已签名：${path.relative(root, target)}`);
log(`  ${signed.length} B · sha256 ${sha256}`);
log(`  签名者：${decodeHeader(response.headers.get('x-sign-signer')) || '(代理未返回)'}`);
log(`  时间戳：${decodeHeader(response.headers.get('x-sign-timestamp')) || '(代理未返回)'}`);
if (path.basename(target).toLowerCase() === 'atlisptray.exe') {
  log('下一步：node scripts/update-tray-baseline.mjs && npm run build:tray-manifest');
} else {
  log('下一步：npm publish --ignore-scripts（不要重新构建，会覆盖签名）');
}
