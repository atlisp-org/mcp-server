#!/usr/bin/env node
// 跨平台 Docker E2E 入口：先构建测试镜像，再以 RUN_DOCKER_E2E=1 显式启用
// tests/e2e/docker-e2e.test.js（默认 npm test 不包含 e2e）。
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run('docker', ['compose', '-f', 'docker-compose.test.yml', 'build']);

const vitestCli = resolve(root, 'node_modules', 'vitest', 'vitest.mjs');
run(process.execPath, [vitestCli, 'run', '--config', 'vitest.e2e.config.js', 'tests/e2e/'], {
  ...process.env,
  RUN_DOCKER_E2E: '1',
});
