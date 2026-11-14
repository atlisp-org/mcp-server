#!/usr/bin/env node
// 校验 dist/ 下的发布二进制确实带 Authenticode 证书表（跨平台，不校验证书链）。
//
// 为什么需要：publish job 的顺序是 `npm run build`（会重新编译出**未签名**的
// cad-rothelper.dll）→ 下载已签名 artifact 覆盖 dist。下载步骤被改名/漏掉时，
// 一切看起来都正常，但发出去的 dll 是未签名的。这一步是最后的闸门。
//
// 用法：
//   node scripts/check-signed.mjs dist/AtlispTray.exe dist/cad-rothelper.dll
//
// 退出码：0 全部已签名；1 有缺失或未签名；2 用法错误。

import fs from 'node:fs';
import { isAuthenticodeSigned } from './pe-signature.mjs';

const files = process.argv.slice(2);

if (!files.length) {
  console.error('用法：node scripts/check-signed.mjs <file> [file...]');
  process.exit(2);
}

let failed = false;

for (const file of files) {
  if (!fs.existsSync(file)) {
    console.error(`缺少文件：${file}`);
    failed = true;
    continue;
  }
  if (!isAuthenticodeSigned(fs.readFileSync(file))) {
    console.error(`未签名：${file}`);
    failed = true;
    continue;
  }
  console.log(`已签名：${file}`);
}

process.exit(failed ? 1 : 0);
