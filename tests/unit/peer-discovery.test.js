import { describe, it, expect, afterEach } from "vitest";
import peerDiscovery from "../../src/peer-discovery.js";

afterEach(() => {
  for (const p of peerDiscovery.getPeers()) peerDiscovery.removePeer(p.id);
});

describe("peer-discovery", () => {
  it("实例 ID 稳定且非空", () => {
    expect(peerDiscovery.getInstanceId()).toBeTruthy();
    expect(peerDiscovery.getInstanceId()).toBe(peerDiscovery.getInstanceId());
  });

  it("getPeer/removePeer 与 found/lost 回调", () => {
    const found = [];
    const lost = [];
    peerDiscovery.onPeerFound((p) => found.push(p.id));
    peerDiscovery.onPeerLost((p) => lost.push(p.id));
    peerDiscovery._peers.set("p1", {
      id: "p1",
      hostname: "h",
      lastSeen: Date.now(),
    });

    expect(peerDiscovery.getPeer("p1")).toMatchObject({ id: "p1" });
    peerDiscovery.removePeer("p1");
    expect(peerDiscovery.getPeer("p1")).toBeNull();
    expect(lost).toEqual(["p1"]);
  });

  it("cleanupStale 清理超时 peer", () => {
    const lost = [];
    peerDiscovery.onPeerLost((p) => lost.push(p.id));
    peerDiscovery._peers.set("old", {
      id: "old",
      hostname: "h",
      lastSeen: Date.now() - 10 * 60 * 1000,
    });
    peerDiscovery.cleanupStale();
    expect(peerDiscovery.getPeer("old")).toBeNull();
    expect(lost).toContain("old");
  });

  it("非 Windows 上检测不到 CAD 时返回空数组", async () => {
    if (process.platform !== "win32") {
      const launcher = await import("../../src/cad-launcher.js");
      expect(launcher.detectInstalledPlatforms()).toEqual([]);
    }
  });
});
