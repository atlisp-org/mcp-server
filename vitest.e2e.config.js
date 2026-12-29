import { defineConfig } from 'vitest/config';

// E2E 专用配置：默认 npm test（vitest.config.js）排除 tests/e2e/，
// 只有显式运行 `npm run test:e2e` / `npm run test:e2e:docker` 时才会加载本配置。
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/e2e/**/*.test.{js,mjs}'],
    testTimeout: 10000,
  },
});
