import { describe, it, expect, afterEach } from "vitest";
import {
  registerWatch,
  removeWatch,
  listWatches,
  getWatchResult,
  clearFiredWatches,
  waitForWatch,
  resetAllWatches,
  WATCH_TYPES,
} from "../../src/trigger-engine.js";

afterEach(() => resetAllWatches());

describe("trigger-engine 生命周期", () => {
  it("注册、列出、删除触发器，不触发真实 CAD", () => {
    const w = registerWatch({
      type: WATCH_TYPES.ENTITY_COUNT,
      name: "实体数",
      filter: { layer: "0" },
      value: 2,
    });

    expect(w.id).toMatch(/^watch_/);
    expect(listWatches()).toEqual([
      expect.objectContaining({
        id: w.id,
        name: "实体数",
        type: "entity_count",
        fired: false,
      }),
    ]);
    expect(removeWatch(w.id)).toBe(true);
    expect(removeWatch(w.id)).toBe(false);
    expect(listWatches()).toEqual([]);
  });

  it("拒绝未知触发器类型", () => {
    expect(() => registerWatch({ type: "no_such_type" })).toThrow(
      /不支持的触发器类型/,
    );
  });

  it("waitForWatch 对不存在的 id 立即 reject", async () => {
    await expect(waitForWatch("missing", 10)).rejects.toThrow(/not found/);
  });

  it("waitForWatch 超时会删除触发器", async () => {
    const w = registerWatch({ type: WATCH_TYPES.DOC_NAME, pattern: "*.dwg" });

    await expect(waitForWatch(w.id, 20)).rejects.toThrow(/timed out/);
    expect(listWatches()).toEqual([]);
    expect(getWatchResult(w.id)).toBeNull();
  });

  it("clearFiredWatches 只清 fired 项", () => {
    const a = registerWatch({ type: WATCH_TYPES.DOC_NAME });
    const b = registerWatch({ type: WATCH_TYPES.DOC_PATH });
    const watches = listWatches();

    expect(watches.map((x) => x.id)).toContain(a.id);
    expect(watches.map((x) => x.id)).toContain(b.id);
    clearFiredWatches();
    expect(listWatches()).toHaveLength(2);
  });
});
