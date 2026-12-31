# 启动与工具 Schema 基线（M-P1-3）

测量环境：Linux / Node v24.15.0，`NODE_ENV=test`，单进程冷启动。
复现命令：`node scripts/startup-baseline.mjs`、`npm run profile:startup -- --top 12`。

## 改动前（静态 import 全部 52 个工具 schema 分组）

| 指标 | 基线 |
|---|---|
| `import('./src/tools/index.js')`（含全部工具 schema + 注解） | ~483–494 ms |
| `src/mcp-tools.js` 依赖链冷启动 import | ~1115–1172 ms |
| `src/mcp-handlers.js` 依赖链冷启动 import | ~1149–1224 ms |
| `npm run profile:startup` 中 `src/tools/index.js` | ~483 ms |

## 改动后（按 profile 分组懒加载）

`node scripts/startup-baseline.mjs` 实测（2026-12-29）：

```json
{
  "node": "v24.15.0",
  "importToolsIndexMs": 388.6,
  "loadMinimalVisibleMs": 425.0,
  "loadStandardVisibleMs": 475.5,
  "loadFullToolsSyncMs": 473.5
}
```

- 导入 `src/tools/index.js` 不再加载任何工具分组（`getLoadedToolGroups()` 为空），只加载配置/分组插件等轻量模块。
- `minimal` / `standard` 的 `tools/list` 通过 `getVisibleToolsAsync()` 只加载当前档位需要的分组文件；`full` 仍加载全部分组。
- `tools` / `toolsByName` / `getVisibleTools()` 保持同步兼容接口，首次访问时按需补齐完整目录。
- 主要启动成本仍来自配置模块的 zod 解析与传输/指标依赖链，后续可继续优化；本次未改变 `TOOL_PROFILE` 的 CLI/配置文件/环境变量优先级与过滤语义。

## 验证

```bash
npx eslint src/
npx vitest run tests/tool-lazy-loading.test.js tests/tool-profile.test.js tests/tool-profile-config.test.js \
  tests/index.test.js tests/meta-handlers.test.js tests/search-tools-summary.test.js \
  tests/unit/mcp-handlers-full.test.js tests/protocol-negotiation.test.js
git -c core.whitespace=cr-at-eol diff --check
```
