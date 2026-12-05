import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/* 2026-12-05 修复：z.coerce.boolean() 对字符串 "false" 返回 true，
   导致 ENABLE_CORS=false / AUTO_LAUNCH=false 反向生效。 */
describe("环境变量布尔解析", () => {
  function readConfig(env) {
    const code =
      "import c from './src/config.js'; console.log(JSON.stringify({cors:c.enableCors,autoLaunch:c.autoLaunch,metrics:c.metricsEnabled})); process.exit(0);";
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", code],
      {
        cwd: ROOT,
        env: { ...process.env, ...env, NODE_ENV: "test" },
        encoding: "utf8",
        timeout: 15000,
      },
    );
    return JSON.parse(out.trim().split("\n").pop());
  }

  it.each([
    ["false", false],
    ["0", false],
    ["off", false],
    ["no", false],
    ["disabled", false],
    ["true", true],
    ["1", true],
    ["on", true],
    ["yes", true],
  ])("ENABLE_CORS=%s → %s", (value, expected) => {
    const result = readConfig({
      ENABLE_CORS: value,
      AUTO_LAUNCH: value,
      METRICS_ENABLED: value,
    });

    expect(result).toEqual({
      cors: expected,
      autoLaunch: expected,
      metrics: expected,
    });
  });
});
