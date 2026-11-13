#!/usr/bin/env node
// 用签名后的托盘 exe 更新 tray/exe-baseline.json。
//
// 为什么需要这一步：`sign-release.yml` 的「复用已发布托盘」路径（未配置 CI
// 签名凭据时）会下载线上 exe 并和 baseline 的 sha256 核对。签名会改文件字节，
// 不更新基线的话：
//   · `build-tray-manifest` 每次生成清单都告警；
//   · tag 发布时 CI 下载到新 exe、哈希对不上，直接失败。
//
// 用法：
//   node scripts/update-tray-baseline.mjs                     # 默认 dist/AtlispTray.exe
//   node scripts/update-tray-baseline.mjs --version 1.13.5
//   node scripts/update-tray-baseline.mjs --path dist/AtlispTray.exe --dry-run
//   node scripts/update-tray-baseline.mjs --allow-unsigned    # 明确是未签名版才放行
//
// 未签名的 exe 默认拒绝写基线：那是「冻结哈希 + 提交误报」的旧策略，容易和
// 「已签名」状态混在一起，必须显式 --allow-unsigned。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isAuthenticodeSigned } from './pe-signature.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 生成基线对象（纯函数，便于单测）。
 * @param {{buffer: Buffer, version: string, signed: boolean, generatedAt?: string}} input
 */
export function buildBaseline({ buffer, version, signed, generatedAt }) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const note = signed
    ? `v${version} 签名版：由本机代码签名证书签发，签名后的产物即最终发布产物。` +
      '（白名单按文件哈希冻结的策略已退役；哈希仅用于 CI 复用已发布 exe 时的一致性核对。）'
    : `v${version} 未签名：仍需按 tray/false-positive-*.md 向微软/国内厂商提交误报；` +
      '哈希用于冻结产物（重建即失效）。';
  return {
    sha256,
    version,
    generatedAt: generatedAt || new Date().toISOString(),
    note,
    size: buffer.length,
    signed: Boolean(signed),
  };
}

function readOption(name) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

function main() {
  const args = process.argv.slice(2);
  const target = path.resolve(readOption('--path') || path.join(root, 'dist', 'AtlispTray.exe'));
  const dryRun = args.includes('--dry-run');
  const allowUnsigned = args.includes('--allow-unsigned');

  if (!fs.existsSync(target)) {
    console.error(`[tray-baseline] 找不到 ${path.relative(root, target)}（先运行 npm run build:tray:signed）`);
    process.exit(1);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = readOption('--version') || pkg.version;
  const buffer = fs.readFileSync(target);
  const signed = isAuthenticodeSigned(buffer);

  if (!signed && !allowUnsigned) {
    console.error(
      '[tray-baseline] 这个 exe 没有 Authenticode 签名，拒绝写基线。\n' +
        '  先手动签：npm run build:tray:signed（SimplySign Desktop 需已登录）\n' +
        '  确实要记录未签名产物时显式加 --allow-unsigned。'
    );
    process.exit(1);
  }

  const baseline = buildBaseline({ buffer, version, signed });
  const baselinePath = path.join(root, 'tray', 'exe-baseline.json');
  const text = `${JSON.stringify(baseline, null, 2)}\n`;

  if (dryRun) {
    console.log(`[tray-baseline] --dry-run，未写入 ${path.relative(root, baselinePath)}：`);
    console.log(text);
    return;
  }

  fs.writeFileSync(baselinePath, text, 'utf8');
  console.log(`[tray-baseline] 已更新 ${path.relative(root, baselinePath)}`);
  console.log(`  version ${baseline.version} · ${baseline.size} B · signed=${baseline.signed}`);
  console.log(`  sha256  ${baseline.sha256}`);
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  const invoked = path.resolve(process.argv[1]);
  // Windows 上盘符大小写可能不一致；比对失败会导致脚本「静默不做事但退出码 0」
  return process.platform === 'win32'
    ? invoked.toLowerCase() === self.toLowerCase()
    : invoked === self;
})();
if (invokedDirectly) main();
