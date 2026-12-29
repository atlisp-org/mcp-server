// 测试分层回归守卫：
//   - 默认 npm test / test:unit 不得混入 tests/e2e/（Docker E2E 会构建镜像，耗时且依赖 docker）
//   - test:e2e / test:e2e:docker 才加载 E2E 配置
//   - Docker E2E 用例必须由 RUN_DOCKER_E2E=1 显式启用
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vitestConfig from '../../vitest.config.js';
import e2eConfig from '../../vitest.e2e.config.js';
import { isDockerE2eEnabled } from '../e2e/setup.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('测试分层配置', () => {
  it('默认/单元测试配置排除 tests/e2e/', () => {
    expect(vitestConfig.test.exclude).toContain('tests/e2e/**');
    expect(vitestConfig.test.exclude).toContain('**/node_modules/**');
    expect(vitestConfig.test.include).toEqual(['tests/**/*.test.{js,mjs}']);
  });

  it('E2E 配置仅包含 tests/e2e/', () => {
    expect(e2eConfig.test.include).toEqual(['tests/e2e/**/*.test.{js,mjs}']);
  });

  it('package.json 提供 test:unit 与显式 E2E/Docker 入口', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['test']).toBe('vitest run');
    expect(pkg.scripts['test:unit']).toBe('vitest run');
    expect(pkg.scripts['test:e2e']).toContain('--config vitest.e2e.config.js');
    expect(pkg.scripts['test:e2e:docker']).toBe('node scripts/run-docker-e2e.mjs');
  });

  it('Docker E2E 仅在 RUN_DOCKER_E2E=1 时启用', () => {
    expect(isDockerE2eEnabled({})).toBe(false);
    expect(isDockerE2eEnabled({ RUN_DOCKER_E2E: '0' })).toBe(false);
    expect(isDockerE2eEnabled({ RUN_DOCKER_E2E: 'true' })).toBe(false);
    expect(isDockerE2eEnabled({ RUN_DOCKER_E2E: '1' })).toBe(true);
  });

  it('run-docker-e2e 构建镜像并显式传入 RUN_DOCKER_E2E=1 与 E2E 配置', () => {
    const script = read('scripts/run-docker-e2e.mjs');
    expect(script).toContain('docker-compose.test.yml');
    expect(script).toContain('RUN_DOCKER_E2E: \'1\'');
    expect(script).toContain('vitest.e2e.config.js');
  });

  it('CI 的 Docker E2E 作业走显式入口', () => {
    const workflow = read('.github/workflows/e2e.yml');
    expect(workflow).toContain('npm run test:e2e:docker');
  });
});
