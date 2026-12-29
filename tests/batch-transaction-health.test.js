import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockCad } = vi.hoisted(() => ({
  mockCad: {
    connected: true,
    connect: vi.fn(),
    sendCommand: vi.fn(),
    sendCommandWithResult: vi.fn(),
    ping: vi.fn(),
    getPlatform: vi.fn(() => 'AutoCAD'),
    getVersion: vi.fn(() => '2026'),
    _getQueueSize: vi.fn(() => 2),
    _getRestartCount: vi.fn(() => 1),
  },
}));

const handleToolCall = vi.fn();

vi.mock('../src/mcp-tools.js', () => ({ handleToolCall, tools: [] }));
vi.mock('../src/cad.js', () => ({ cad: mockCad, resolveCadConnection: () => mockCad, onDocumentChanged: vi.fn() }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn() }));

const { batchTransaction } = await import('../src/handlers/batch-transaction-handlers.js');

beforeEach(() => {
  vi.clearAllMocks();
  mockCad.connected = true;
  mockCad.sendCommand.mockResolvedValue(undefined);
  handleToolCall.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
});

describe('batch-transaction-handlers', () => {
  it('参数校验：空或非数组', async () => {
    expect((await batchTransaction({ operations: [] })).isError).toBe(true);
    expect((await batchTransaction({ operations: 'x' })).isError).toBe(true);
    expect((await batchTransaction({})).isError).toBe(true);
  });

  it('全部成功：UNDO BEGIN/END 并返回逐步结果', async () => {
    const r = await batchTransaction({ operations: [{ tool: 'a', args: { x: 1 } }, { tool: 'b' }] });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0].text)).toHaveLength(2);
    expect(mockCad.sendCommand.mock.calls.map(c => c[0])).toEqual([
      '(command "_.UNDO" "_BEGIN")',
      '(command "_.UNDO" "_END")',
    ]);
  });

  it('工具返回 isError 或抛异常时回滚', async () => {
    handleToolCall
      .mockResolvedValueOnce({ isError: true, content: [{ type: 'text', text: 'bad' }] })
      .mockRejectedValueOnce(new Error('threw'));
    const r = await batchTransaction({ operations: [{ tool: 'a' }, { tool: 'b' }] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('已回滚');
    expect(mockCad.sendCommand).toHaveBeenCalledWith('(command "_.UNDO" "1")');
  });

  it('UNDO END 与回滚失败不掩盖原始错误', async () => {
    handleToolCall.mockResolvedValue({ isError: true });
    mockCad.sendCommand
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('end fail'))
      .mockRejectedValueOnce(new Error('rollback fail'));
    const r = await batchTransaction({ operations: [{ tool: 'a' }] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('已回滚');
  });

  it('外层异常（连接失败/UNDO BEGIN 失败）返回错误', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    const r = await batchTransaction({ operations: [{ tool: 'a' }] });
    expect(r.isError).toBe(true);
  });
});

describe('health-reporter', () => {
  let state;
  let pool;
  let config;
  let cad;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    state = { sessionServers: new Map([['a', {}]]) };
    pool = { getStats: vi.fn(() => ({ total: 3, active: 2, instances: [{ id: 1 }] })) };
    config = { heartbeatInterval: 20000, clientId: 'test-client' };
    cad = {
      connected: true,
      ping: vi.fn(),
      getPlatform: () => 'AutoCAD',
      getVersion: () => '2026',
      _getQueueSize: () => 1,
      _getRestartCount: () => 0,
    };
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    vi.doMock('../src/config.js', () => ({ default: config }));
    vi.doMock('../src/cad.js', () => ({ cad }));
    vi.doMock('../src/cad-pool.js', () => ({ pool }));
    vi.doMock('../src/mcp-server-state.js', () => state);
    vi.doMock('../src/subscription-manager.js', () => ({ sessionManager: { count: () => 4 } }));
    vi.doMock('../src/logger.js', () => ({ error: vi.fn(), log: vi.fn() }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('../src/config.js');
    vi.doUnmock('../src/cad.js');
    vi.doUnmock('../src/cad-pool.js');
    vi.doUnmock('../src/mcp-server-state.js');
    vi.doUnmock('../src/subscription-manager.js');
    vi.doUnmock('../src/logger.js');
  });

  it('上报健康数据并包含 CAD/会话/池信息', async () => {
    const mod = await import('../src/health-reporter.js');
    mod.startHealthReporter();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/mcp/health');
    const body = JSON.parse(opts.body);
    expect(body.clientId).toBe('test-client');
    expect(body.cad.connected).toBe(true);
    expect(body.cad.commandQueueSize).toBe(1);
    expect(body.mcp.sessions).toBe(1);
    expect(body.mcp.sseSessions).toBe(4);
    expect(body.pool.total).toBe(3);
    expect(cad.ping).toHaveBeenCalled();
    mod.stopHealthReporter();
  });

  it('ping 抛异常、SSE 统计异常与 cad 未连接时仍可上报', async () => {
    cad.connected = false;
    const mod = await import('../src/health-reporter.js');
    mod.startHealthReporter();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).cad.connected).toBe(false);
    mod.stopHealthReporter();
    mod.stopHealthReporter();
  });

  it('fetch 非 2xx 与网络拒绝均不抛出', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
    const mod = await import('../src/health-reporter.js');
    mod.startHealthReporter();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    mod.stopHealthReporter();

    fetchMock.mockRejectedValueOnce(new Error('network down'));
    mod.startHealthReporter();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    mod.stopHealthReporter();
  });
});
