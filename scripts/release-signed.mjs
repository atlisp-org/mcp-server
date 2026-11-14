#!/usr/bin/env node
// 本地手动签名的发版流水线（Windows + SimplySign Desktop 已登录）。
//
// 只做自动化能做的部分，签名保持「你自己点」：
//   1. 前置检查：Windows / 工作区干净 / 有未发布的提交 / 证书带私钥
//   2. 跑一遍测试与 lint（--no-test 跳过）
//   3. 编译 + 签名托盘（tray/build.ps1 -Sign → signtool，需要 SimplySign 会话）
//   4. 校验签名：Get-AuthenticodeSignature 必须 Valid 且有时间戳
//   5. 更新 tray/exe-baseline.json（用**签名后**的哈希，tag 里必须带上它）
//   6. npm run release <bump>：版本 + CHANGELOG + 提交（含已暂存的基线）+ tag
//   7. npm run build + check-build（dist/build-meta.json 对齐新版本）
//   8. 签名 cad-rothelper.dll（npm run build 会重新编译成未签名版本，必须补签）
//   9. 重新生成 dist/tray-manifest.json（version=新版本、signed=true）
//  10. 上传到 atlisp.cn（需要 ATLISP_UPLOAD_KEY；没有就停下打印命令）
//  11. 打印 npm publish 命令（**不自动发布**）与 tag 推送注意事项
//
// 用法：
//   npm run release:signed                # patch
//   npm run release:signed -- minor
//   npm run release:signed -- --yes       # 不交互确认
//   npm run release:signed -- --no-bump   # 版本已经 bump 过，只签+基线+清单+上传
//   npm run release:signed -- --no-test   # 跳过测试
//   npm run release:signed -- --allow-dirty

import { spawnSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const yes = argv.includes('--yes') || argv.includes('-y');
const noBump = argv.includes('--no-bump');
const noTest = argv.includes('--no-test');
const allowDirty = argv.includes('--allow-dirty');
const bump = argv.find((arg) => ['patch', 'minor', 'major'].includes(arg)) || 'patch';

let stepNo = 0;

function log(message) {
  console.log(`[release:signed] ${message}`);
}

function fail(message) {
  console.error(`[release:signed] ${message}`);
  process.exit(1);
}

function step(title) {
  stepNo += 1;
  console.log('');
  console.log(`=== ${stepNo}. ${title} ===`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) fail(`无法执行 ${command}：${result.error.message}`);
  return result.status === null ? 1 : result.status;
}

function mustRun(command, args, what) {
  if (run(command, args) !== 0) fail(`${what} 失败（见上方输出）`);
}

function capture(command, args) {
  try {
    return execSync([command, ...args].join(' '), {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

function nextVersion(current, kind) {
  const [major, minor, patch] = current.split('.').map((part) => Number.parseInt(part, 10));
  if ([major, minor, patch].some((value) => !Number.isFinite(value))) {
    fail(`无法解析当前版本号：${current}`);
  }
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

async function confirm(text) {
  if (yes) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(text, resolve));
  rl.close();
  if (!/^(y|yes|是)$/i.test(answer.trim())) {
    log('已取消（未做任何修改）');
    process.exit(0);
  }
}

function checkSigningCertificate() {
  if (process.platform !== 'win32') {
    fail('本地签名只能在 Windows 上做（需要 signtool + 证书私钥）。');
  }
  const script =
    "$c = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert -ErrorAction SilentlyContinue | " +
    'Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) }; ' +
    "if ($c) { Write-Host ('证书：' + $c[0].Subject); Write-Host ('指纹：' + $c[0].Thumbprint); exit 0 } " +
    "Write-Host '未找到带私钥的代码签名证书'; exit 1";
  const status = run('powershell', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-Command', script,
  ]);
  if (status !== 0) {
    fail(
      '没有可用的代码签名证书。请先启动 SimplySign Desktop 并用手机 TOTP 登录\n' +
        '（会话约 2 小时）；登录后 Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert 应能看到证书且 HasPrivateKey=True。'
    );
  }
}

function verifySignature(exe) {
  const script =
    `$s = Get-AuthenticodeSignature -FilePath '${exe.replace(/'/g, "''")}'; ` +
    "if ($s.Status -ne 'Valid') { Write-Host ('签名状态：' + $s.Status + ' ' + $s.StatusMessage); exit 1 }; " +
    "if (-not $s.TimeStamperCertificate) { Write-Host '签名缺少时间戳'; exit 1 }; " +
    "Write-Host ('签名者：' + $s.SignerCertificate.Subject); " +
    "Write-Host ('时间戳：' + $s.TimeStamperCertificate.Subject); exit 0";
  return run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script]) === 0;
}

async function main() {
  if (process.platform !== 'win32') {
    fail('这个脚本要在 Windows 上跑（签名依赖 signtool 与证书私钥）。');
  }
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const targetVersion = noBump ? pkg.version : nextVersion(pkg.version, bump);

  console.log('@lisp MCP Server 本地签名发版');
  console.log(`  当前版本  ${pkg.version}`);
  console.log(`  目标版本  ${targetVersion}${noBump ? '（--no-bump）' : `（${bump}）`}`);
  console.log('  产物      dist/AtlispTray.exe + dist/cad-rothelper.dll（手动签名）+ npm 包');
  await confirm('继续？输入 yes 回车：');

  step('前置检查');
  if (process.platform !== 'win32') fail('这个脚本要在 Windows 上跑（签名依赖 signtool）。');
  const dirty = capture('git', ['status', '--porcelain']);
  if (dirty && !allowDirty) {
    fail(
      '工作区有未提交的改动，先提交（release 的 CHANGELOG 按「上个 tag..HEAD」的提交生成）：\n' +
        dirty + '\n（确实要带着改动发版时加 --allow-dirty）'
    );
  }
  const lastTag = capture('git', ['describe', '--tags', '--abbrev=0']);
  const pending = lastTag
    ? capture('git', ['log', `${lastTag}..HEAD`, '--oneline'])
    : capture('git', ['log', '--oneline', '-20']);
  if (!pending && !noBump) fail(`自 ${lastTag || '仓库起点'} 以来没有新提交，没有可发布的内容。`);
  log(`上个 tag：${lastTag || '(无)'}，待发布提交 ${pending ? pending.split('\n').length : 0} 个`);
  if (fs.existsSync(path.join(root, 'dist', 'AtlispTray.exe'))) {
    log('提示：dist 里已有旧的托盘 exe，本次会重新编译覆盖。');
  }
  checkSigningCertificate();

  if (!noTest) {
    step('测试与 lint');
    mustRun(NPM, ['test'], 'npm test');
    mustRun(NPM, ['run', 'lint'], 'npm run lint');
  }

  step('编译 + 签名托盘（SimplySign 会话必须有效）');
  mustRun(process.execPath, [path.join(root, 'scripts', 'build-tray.mjs'), '--sign'],
    '编译/签名托盘');

  step('校验签名');
  const exe = path.join(root, 'dist', 'AtlispTray.exe');
  if (!fs.existsSync(exe)) fail('签名后找不到 dist/AtlispTray.exe');
  if (!verifySignature(exe)) {
    fail('签名校验未通过：检查 SimplySign 会话是否过期、Certum 根证书是否已安装、时间戳服务是否可达。');
  }

  step('更新 tray/exe-baseline.json（用签名后的哈希）');
  mustRun(process.execPath, [
    path.join(root, 'scripts', 'update-tray-baseline.mjs'),
    '--version', targetVersion,
  ], '更新签名产物基线');
  mustRun('git', ['add', 'tray/exe-baseline.json'], '暂存基线');

  step(noBump ? '提交基线' : `版本号 + CHANGELOG + tag（${bump}）`);
  if (noBump) {
    mustRun('git', ['commit', '-m', `chore(tray): 签名产物基线 v${targetVersion}`], '提交基线');
  } else {
    mustRun(NPM, ['run', 'release', bump], `npm run release ${bump}`);
  }

  step('重建 dist（build-meta 对齐新版本）');
  mustRun(NPM, ['run', 'build'], 'npm run build');
  mustRun(process.execPath, [path.join(root, 'scripts', 'check-build.mjs')], 'check-build');

  // npm run build 会重新编译 cad-rothelper.dll（未签名），必须在这里补签：
  // 它随 npm 包分发，未签名托管 PE 会被杀软扫描盯上。
  step('签名 cad-rothelper.dll（随 npm 包分发）');
  const rotHelper = path.join(root, 'dist', 'cad-rothelper.dll');
  if (!fs.existsSync(rotHelper)) {
    fail('找不到 dist/cad-rothelper.dll：build:rot 未产出（发布机需安装 .NET SDK 才能交叉编译）。');
  }
  mustRun('powershell', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(root, 'tray', 'sign.ps1'),
    '-Path', rotHelper,
  ], '签名 cad-rothelper.dll');
  if (!verifySignature(rotHelper)) {
    fail('cad-rothelper.dll 签名校验未通过：检查 SimplySign 会话与时间戳服务。');
  }

  step('重新生成托盘清单（version=新版本、signed=true）');
  mustRun(NPM, ['run', 'build:tray-manifest'], 'build-tray-manifest');

  step('上传到 atlisp.cn');
  if (!process.env.ATLISP_UPLOAD_KEY) {
    console.log('');
    log('未设置 ATLISP_UPLOAD_KEY，跳过上传。补跑：');
    console.log('');
    console.log('  $env:ATLISP_UPLOAD_KEY="atlisp_xxx"');
    console.log('  node scripts/upload-tray.mjs');
    console.log('');
    log('（未签名的 exe 会被 upload-tray 拒绝——这是预期的闸门。）');
    printPublishHint(targetVersion);
    process.exit(2);
  }
  mustRun(process.execPath, [path.join(root, 'scripts', 'upload-tray.mjs')], '上传托盘产物');

  printPublishHint(targetVersion);
}

function printPublishHint(version) {
  console.log('');
  console.log('=== 完成（除 npm publish 外） ===');
  console.log(`版本：v${version}`);
  console.log('');
  console.log('发布到 npm（--ignore-scripts：不要重编译，避免覆盖已签名产物）：');
  console.log('');
  console.log('  npm publish --access public --ignore-scripts');
  console.log('');
  console.log('推送代码（**不要马上推 tag**）：');
  console.log('');
  console.log('  git push');
  console.log('');
  console.log('tag 发布说明：push --tags 会触发 sign-release.yml；没有 Azure/SignPath 凭据时');
  console.log('它会直接失败（这是故意的闸门）。要复用本次已签名的产物并发 GitHub Release：');
  console.log('  1) 确认 atlisp.cn 上已经是这次签名版（上一步上传成功）');
  console.log('  2) 仓库变量 ALLOW_UNSIGNED_RELEASE=true（名字有误导：只是允许 CI 不自己签名）');
  console.log('  3) git push --tags');
}

main().catch((error) => {
  console.error(`[release:signed] 未预期的错误：${error && error.message ? error.message : error}`);
  process.exit(1);
});
