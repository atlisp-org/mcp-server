#!/usr/bin/env node
// 本地给 dist/AtlispTray.exe 做 Authenticode 签名（Windows Only）。
//
// 与 npm run build:tray --sign 的区别：这里**重新签已有产物**，不重新编译。
// 典型用途：
//   · exe 是 Linux 交叉编译出来的，拷到 Windows 上补签；
//   · 之前签的时候 SimplySign 会话过期了，登录后重签；
//   · 只想换时间戳服务重签一次。
//
// 用法：
//   npm run sign:tray                                   # 自动选证书（只有一张时）
//   npm run sign:rot                                    # 签 dist/cad-rothelper.dll（随 npm 包分发）
//   npm run sign:tray -- --thumbprint A1B2C3D4...       # 指定证书指纹
//   npm run sign:tray -- --path dist/AtlispTray.exe
//   npm run sign:tray -- --timestamp-url http://time.certum.pl
//   npm run sign:tray -- --no-verify
//
// 详细的证书准备（SimplySign 登录、取指纹、排错）见 docs/local-signing.md。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAuthenticodeSigned } from './pe-signature.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'tray', 'sign.ps1');
const argv = process.argv.slice(2);

function log(message) {
  console.log(`[sign:tray] ${message}`);
}

function fail(message) {
  console.error(`[sign:tray] ${message}`);
  process.exit(1);
}

function readOption(name) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`用法：npm run sign:tray -- [选项]

  --thumbprint <指纹>     指定证书指纹（默认自动选，多张证书时必须指定）
  --path <文件>           待签名文件（默认 dist/AtlispTray.exe；npm run sign:rot 签 dll）
  --timestamp-url <url>   RFC3161 时间戳服务（默认 http://timestamp.digicert.com）
  --no-verify             只签名，不做 signtool verify

环境变量：ATLISP_TRAY_SIGN_THUMBPRINT、ATLISP_TRAY_TIMESTAMP_URL`);
  process.exit(0);
}

if (process.platform !== 'win32') {
  fail('签名只能在 Windows 上做（需要 Windows SDK 的 signtool.exe 和证书私钥）。' +
    '在 Windows 机器上运行 npm run sign:tray。');
}

const target = path.resolve(readOption('--path') || path.join(root, 'dist', 'AtlispTray.exe'));
if (!fs.existsSync(target)) {
  fail(`找不到待签名文件：${path.relative(root, target)}（先运行 npm run build:tray，或用 --path 指定）`);
}

const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', target];
const thumbprint = readOption('--thumbprint');
const timestampUrl = readOption('--timestamp-url');
if (thumbprint) args.push('-Thumbprint', thumbprint);
if (timestampUrl) args.push('-TimestampUrl', timestampUrl);
if (argv.includes('--no-verify')) args.push('-NoVerify');

log(`签名 ${path.relative(root, target)} ...`);
const result = spawnSync('powershell', args, { stdio: 'inherit' });
if (result.error) {
  fail(`调用 PowerShell 失败：${result.error.message}`);
}
if (result.status !== 0) {
  fail(`签名失败（tray/sign.ps1 退出码 ${result.status}）。排错见 docs/local-signing.md。`);
}

// signtool 成功 ≠ PE 里真有证书表（例如写到了别的文件上），这里做一次廉价复核
const buffer = fs.readFileSync(target);
if (!isAuthenticodeSigned(buffer)) {
  fail('签名命令返回成功，但文件里没有 Authenticode 证书表。请检查 --path 是否指向刚签的那份。');
}

log('签名完成。下一步：');
if (path.basename(target).toLowerCase() === 'atlisptray.exe') {
  log('  npm run build:tray-manifest     # 清单里 signed 才会是 true');
  log('  node scripts/upload-tray.mjs    # 未签名的 exe 会被拒绝上传（这是好事）');
} else {
  log('  dll 不进 tray-manifest（随 npm 包分发），直接发布即可');
}
log('  npm publish --ignore-scripts    # 不要用 prepublishOnly，会重新编译并覆盖签名');
