import { describe, it, expect, vi } from "vitest";
import { runServiceCommand } from "../../src/windows-service.js";

describe("windows-service CLI smoke", () => {
  it("无参数时打印用法而不是退出", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(() => runServiceCommand([])).not.toThrow();
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("Usage: atlisp-mcp --service"),
    );
    spy.mockRestore();
  });
});
