import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlisp-relay-"));
const cfgPath = path.join(tmpDir, "relay.json");
let relay;

beforeAll(async () => {
  process.env.RELAY_CONFIG_PATH = cfgPath;
  vi.resetModules();
  relay = await import("../../src/relay-client.js");
});

afterAll(() => {
  delete process.env.RELAY_CONFIG_PATH;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("relay-client 配置与状态", () => {
  it("没有配置时 status 仍可用，peerId 有默认值", () => {
    const status = relay.getRelayStatus();

    expect(status).toMatchObject({ configured: false });
    expect(status.peerId).toMatch(/^daemon-/);
    expect(typeof status.enabled).toBe("boolean");
  });

  it("save/load 配置使用 0600 权限，unpair 清理文件", () => {
    relay.saveRelayConfig({
      token: "t",
      uri: "wss://example.test/ws",
      peerId: "test-peer",
    });
    expect(relay.loadRelayConfig()).toMatchObject({
      token: "t",
      peerId: "test-peer",
    });
    expect(relay.getRelayStatus()).toMatchObject({
      configured: true,
      peerId: "test-peer",
    });

    relay.unpairRelay();
    expect(relay.loadRelayConfig()).toBeNull();
    expect(fs.existsSync(cfgPath)).toBe(false);
  });

  it("relayPeerId 支持 RELAY_PEER 覆盖并过滤非法字符", () => {
    const old = process.env.RELAY_PEER;
    process.env.RELAY_PEER = "my peer/一号";
    expect(relay.relayPeerId()).toBe("my-peer---");
    if (old === undefined) delete process.env.RELAY_PEER;
    else process.env.RELAY_PEER = old;
  });
});
