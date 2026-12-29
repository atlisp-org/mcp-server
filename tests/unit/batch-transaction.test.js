import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(),
  handleToolCall: vi.fn(),
  ensureCadConnected: vi.fn(),
}));

vi.mock('../../src/cad.js', () => ({
  cad: { connected: true, sendCommand: mocks.sendCommand },
  resolveCadConnection: () => ({ connected: true, sendCommand: mocks.sendCommand }),
}));
vi.mock('../../src/logger.js', () => ({
  log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(),
}));
vi.mock('../../src/handler-utils.js', () => ({
  ensureCadConnected: mocks.ensureCadConnected,
  mcpSuccess: (text) => ({ content: [{ type: 'text', text: String(text) }] }),
  mcpError: (text) => ({ content: [{ type: 'text', text: String(text) }], isError: true }),
}));
vi.mock('../../src/mcp-tools.js', () => ({
  handleToolCall: mocks.handleToolCall,
}));

import { batchTransaction } from '../../src/handlers/batch-transaction-handlers.js';
import { runWithTaskSignal } from '../../src/task-control.js';

const ok = (text = 'ok') => ({ content: [{ type: 'text', text }] });
const fail = (text = 'bad') => ({ content: [{ type: 'text', text }], isError: true });

describe('batch_transaction handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ensureCadConnected.mockResolvedValue(true);
    mocks.sendCommand.mockResolvedValue(true);
  });

  it('全部成功：UNDO BEGIN/END 包裹并按顺序执行', async () => {
    mocks.handleToolCall
      .mockResolvedValueOnce(ok('one'))
      .mockResolvedValueOnce(ok('two'));

    const res = await batchTransaction({
      operations: [
        { tool: 'draw_line', args: { p1: '0,0', p2: '1,0' } },
        { tool: 'draw_line', args: { p1: '0,1', p2: '1,1' } },
      ],
    });

    expect(res.isError).toBeUndefined();
    expect(mocks.handleToolCall).toHaveBeenCalledTimes(2);
    expect(mocks.sendCommand.mock.calls.map(c => c[0])).toEqual([
      '(command "_.UNDO" "_BEGIN")',
      '(command "_.UNDO" "_END")',
    ]);
    const payload = JSON.parse(res.content[0].text);
    expect(payload).toHaveLength(2);
    expect(payload.every(r => r.success)).toBe(true);
  });

  it('子工具返回 isError 时继续记录并统一回滚', async () => {
    mocks.handleToolCall
      .mockResolvedValueOnce(ok('one'))
      .mockResolvedValueOnce(fail('second failed'));

    const res = await batchTransaction({
      operations: [{ tool: 'a' }, { tool: 'b' }],
    });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('已回滚');
    expect(mocks.sendCommand.mock.calls.map(c => c[0])).toEqual([
      '(command "_.UNDO" "_BEGIN")',
      '(command "_.UNDO" "_END")',
      '(command "_.UNDO" "1")',
    ]);
  });

  it('子工具抛异常时记录错误并回滚', async () => {
    mocks.handleToolCall
      .mockResolvedValueOnce(ok('one'))
      .mockRejectedValueOnce(new Error('boom'));

    const res = await batchTransaction({
      operations: [{ tool: 'a' }, { tool: 'b' }],
    });

    expect(res.isError).toBe(true);
    const text = res.content[0].text;
    expect(text).toContain('已回滚');
    expect(text).toContain('boom');
    expect(mocks.sendCommand).toHaveBeenCalledWith('(command "_.UNDO" "1")');
  });

  it('任务取消/超时后不再执行剩余操作，并回滚已执行部分', async () => {
    const controller = new AbortController();
    mocks.handleToolCall.mockImplementation(async () => {
      controller.abort(new Error('任务超时'));
      return ok('first');
    });

    const res = await runWithTaskSignal(controller.signal, () => batchTransaction({
      operations: [{ tool: 'first' }, { tool: 'second' }, { tool: 'third' }],
    }));

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('已中断');
    expect(res.content[0].text).toContain('任务超时');
    expect(mocks.handleToolCall).toHaveBeenCalledTimes(1);
    expect(mocks.sendCommand).toHaveBeenCalledWith('(command "_.UNDO" "1")');
  });

  it('执行前已取消则直接返回、不开始事务', async () => {
    const controller = new AbortController();
    controller.abort(new Error('任务被取消'));

    const res = await runWithTaskSignal(controller.signal, () => batchTransaction({
      operations: [{ tool: 'a' }],
    }));

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('已取消');
    expect(mocks.handleToolCall).not.toHaveBeenCalled();
    expect(mocks.sendCommand).not.toHaveBeenCalled();
  });

  it('参数校验：空数组或缺少 tool 直接报错', async () => {
    expect((await batchTransaction({ operations: [] })).isError).toBe(true);
    expect((await batchTransaction({ operations: [{ args: {} }] })).isError).toBe(true);
    expect(mocks.sendCommand).not.toHaveBeenCalled();
  });
});
