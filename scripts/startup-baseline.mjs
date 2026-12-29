#!/usr/bin/env node
// 记录启动/工具 schema 加载基线。
// 用法：node scripts/startup-baseline.mjs
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function measure(code) {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 60000,
  });
  return Number(out.trim());
}

const baseline = {
  measuredAt: new Date().toISOString(),
  node: process.version,
  importToolsIndexMs: measure("process.env.NODE_ENV='test';const t=process.hrtime.bigint();await import('./src/tools/index.js');process.stdout.write(String(Number(process.hrtime.bigint()-t)/1e6));process.exit(0)"),
  loadMinimalVisibleMs: measure("process.env.NODE_ENV='test';const t=process.hrtime.bigint();const c=(await import('./src/config.js')).default;c.toolProfile='minimal';const m=await import('./src/tools/index.js');await m.getVisibleToolsAsync();process.stdout.write(String(Number(process.hrtime.bigint()-t)/1e6));process.exit(0)"),
  loadStandardVisibleMs: measure("process.env.NODE_ENV='test';const t=process.hrtime.bigint();const c=(await import('./src/config.js')).default;c.toolProfile='standard';const m=await import('./src/tools/index.js');await m.getVisibleToolsAsync();process.stdout.write(String(Number(process.hrtime.bigint()-t)/1e6));process.exit(0)"),
  loadFullToolsSyncMs: measure("process.env.NODE_ENV='test';const t=process.hrtime.bigint();const m=await import('./src/tools/index.js');void m.tools.length;process.stdout.write(String(Number(process.hrtime.bigint()-t)/1e6));process.exit(0)"),
};

console.log(JSON.stringify(baseline, null, 2));
