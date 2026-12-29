import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  const wssInstances = [];
  class FakeWebSocketServer {
    constructor(opts) {
      this.opts = opts;
      this.handlers = {};
      this.closed = false;
      this.closeCb = null;
      wssInstances.push(this);
    }
    on(ev, cb) { this.handlers[ev] = cb; return this; }
    close(cb) { this.closed = true; this.closeCb = cb; }
  }
  const wsClients = new Map();
  const session = { server: {}, transport: { resetCleanupTimer: vi.fn(), handleRequest: vi.fn() } };
  return {
    wssInstances,
    FakeWebSocketServer,
    wsClients,
    session,
    mockCad: {
      connected: true,
      getPlatform: vi.fn(() => 'AutoCAD'),
      getVersion: vi.fn(() => '2026'),
      ping: vi.fn(),
    },
    config: { authEnabled: false, heartbeatInterval: 30000, apiKeys: [] },
    auth: { isAuthConfigured: vi.fn(() => false), resolveApiKeyRole: vi.fn(() => 'admin') },
    state: {
      sessionServers: new Map(),
      mcpContext: { run: vi.fn((ctx, fn) => fn()) },
      getOrCreateSessionServer: vi.fn(),
      removeSessionServer: vi.fn(),
    },
    subs: { subscribe: vi.fn(() => ({ ok: true })), unsubscribe: vi.fn(() => ({ ok: true })) },
    onDocumentChanged: (cb) => { h.docListener = cb; },
    docListener: null,
    log: vi.fn(),
    logError: vi.fn(),
  };
});

vi.mock('ws', () => ({ WebSocketServer: h.FakeWebSocketServer }));
vi.mock('../src/logger.js', () => ({ log: h.log, error: h.logError, warn: vi.fn(), debug: vi.fn() }));
vi.mock('../src/cad.js', () => ({ cad: h.mockCad, onDocumentChanged: h.onDocumentChanged }));
vi.mock('../src/constants.js', () => ({ SERVER_NAME: 'srv', SERVER_VERSION: '1', SERVER_CAPABILITIES: {} }));
vi.mock('../src/tools/index.js', () => ({ getVisibleTools: () => [{ name: 'a' }] }));
vi.mock('../src/subscription-manager.js', () => h.subs);
vi.mock('../src/config.js', () => ({ default: h.config }));
vi.mock('../src/auth.js', () => h.auth);
vi.mock('../src/mcp-server-state.js', () => h.state);

const wsMod = await import('../src/websocket-transport.js');

function fakeWs() {
  const handlers = {};
  return {
    readyState: 1,
    sent: [],
    handlers,
    send(msg) { this.sent.push(JSON.parse(msg)); },
    ping: vi.fn(),
    terminate: vi.fn(),
    close: vi.fn(),
    on(ev, cb) { handlers[ev] = cb; },
    last() { return this.sent[this.sent.length - 1]; },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  h.wssInstances.length = 0;
  wsMod.connectedClients.clear();
  h.state.sessionServers.clear();
  h.config.authEnabled = false;
  h.auth.isAuthConfigured.mockReturnValue(false);
  h.auth.resolveApiKeyRole.mockReturnValue('admin');
  h.mockCad.connected = true;
  h.session.transport.handleRequest.mockResolvedValue({ jsonrpc: '2.0', id: 1, result: { ok: true } });
  h.state.getOrCreateSessionServer.mockResolvedValue(h.session);
});

afterEach(() => {
  wsMod.closeWebSocketServer();
  vi.useRealTimers();
});

describe('websocket-transport: client push/broadcast', () => {
  it('pushToClient 与 broadcast 处理未连接与发送异常', () => {
    expect(wsMod.pushToClient('none', { method: 'x' })).toBe(false);
    const ws = fakeWs();
    wsMod.connectedClients.set('c1', ws);
    expect(wsMod.pushToClient('c1', { event: 'doc', method: 'm' })).toBe(true);
    expect(ws.last().params.event).toBe('doc');
    expect(wsMod.getConnectedClientCount()).toBe(1);
    expect(wsMod.getConnectedClientIds()).toEqual(['c1']);

    ws.readyState = 3;
    expect(wsMod.pushToClient('c1', {})).toBe(false);
    ws.readyState = 1;
    ws.send = () => { throw new Error('send boom'); };
    expect(wsMod.pushToClient('c1', {})).toBe(false);
    expect(wsMod.broadcast({ event: 'ev' })).toBe(0);
    ws.send = () => { throw new Error('send boom'); };
    expect(h.logError).toHaveBeenCalled();
  });

  it('broadcast 跳过未就绪客户端并统计成功数', () => {
    const a = fakeWs(); const b = fakeWs();
    b.readyState = 3;
    wsMod.connectedClients.set('a', a);
    wsMod.connectedClients.set('b', b);
    expect(wsMod.broadcast({ event: 'e' })).toBe(1);
  });
});

describe('websocket-transport: handleWebSocketMessage', () => {
  it('无效消息：带 id 返回 -32600，不带 id 静默忽略', async () => {
    const ws = fakeWs();
    await wsMod.handleWebSocketMessage(ws, 'c1', null);
    expect(ws.sent).toHaveLength(0);
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 7 });
    expect(ws.last().error.code).toBe(-32600);
    await wsMod.handleWebSocketMessage(ws, 'c1', {});
    expect(ws.sent).toHaveLength(1);
  });

  it('ping / subscribe / unsubscribe 本地处理', async () => {
    const ws = fakeWs();
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 1, method: 'ping' });
    expect(ws.last().result.pong).toBe(true);
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 2, method: 'subscribe/cad' });
    expect(h.subs.subscribe).toHaveBeenCalledWith('atlisp://cad/state', 'c1');
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 3, method: 'unsubscribe/cad' });
    expect(h.subs.unsubscribe).toHaveBeenCalled();
  });

  it('initialize 注入通知回调并转发 transport 响应', async () => {
    const ws = fakeWs();
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 1, method: 'initialize' });
    expect(h.session.server.sendResourceUpdated).toBeTypeOf('function');
    expect(h.session.server.sendToolListChanged).toBeTypeOf('function');
    expect(h.session.transport.resetCleanupTimer).toHaveBeenCalled();
    expect(ws.last().result.ok).toBe(true);
  });

  it('transport 异常返回 -32603 并记录日志', async () => {
    h.session.transport.handleRequest.mockRejectedValueOnce(new Error('boom'));
    const ws = fakeWs();
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 9, method: 'tools/list' });
    expect(ws.last().error.code).toBe(-32603);
    expect(h.logError).toHaveBeenCalled();
  });

  it('响应为空时不发送', async () => {
    h.session.transport.handleRequest.mockResolvedValueOnce(undefined);
    const ws = fakeWs();
    await wsMod.handleWebSocketMessage(ws, 'c1', { id: 1, method: 'notifications/initialized' });
    expect(ws.sent).toHaveLength(0);
  });
});

describe('websocket-transport: server lifecycle & auth', () => {
  it('createWebSocketServer 鉴权回调：未配置放行、无效 key 拒绝、有效 key 放行', () => {
    const wss = wsMod.createWebSocketServer({});
    expect(wsMod.createWebSocketServer({})).toBe(wss);
    const verify = wss.opts.verifyClient;
    let result;
    verify({ req: { headers: {} } }, (ok, code, msg) => { result = { ok, code, msg }; });
    expect(result.ok).toBe(true);

    h.auth.isAuthConfigured.mockReturnValue(true);
    h.auth.resolveApiKeyRole.mockReturnValue(null);
    verify({ req: { headers: { authorization: 'Bearer bad' } } }, (ok, code, msg) => { result = { ok, code, msg }; });
    expect(result).toEqual({ ok: false, code: 401, msg: 'Unauthorized' });

    h.auth.resolveApiKeyRole.mockImplementation((key) => (key === 'abc' ? 'admin' : null));
    verify({ req: { headers: {} , url: '/ws?apikey=abc' } }, (ok, code) => { result = { ok, code }; });
    expect(result.ok).toBe(true);
    expect(h.auth.resolveApiKeyRole).toHaveBeenCalledWith('abc', h.config);

    verify({ req: { headers: { authorization: 'rawkey' } } }, () => {});
    expect(h.auth.resolveApiKeyRole).toHaveBeenCalledWith('rawkey', h.config);
  });

  it('连接、welcome、消息解析/批处理、关闭清理', async () => {
    const wss = wsMod.createWebSocketServer({});
    const ws = fakeWs();
    const conn = wss.handlers.connection;
    conn(ws, { socket: { remoteAddress: '127.0.0.1' } });
    expect(ws.sent[0].method).toBe('server/welcome');
    expect(ws._pingInterval).toBeDefined();

    // parse error
    await ws.handlers.message('not json');
    expect(ws.last().error.code).toBe(-32700);

    // batch
    h.session.transport.handleRequest.mockResolvedValue({ jsonrpc: '2.0', id: 2, result: {} });
    await ws.handlers.message(JSON.stringify([
      { id: 1 },
      { id: 2, method: 'initialize' },
      { id: 3, method: 'bad' },
    ]));
    const batch = ws.last();
    expect(batch[0].error.code).toBe(-32600);
    expect(batch[1].result).toEqual({});
    expect(batch[2].result).toEqual({});

    // batch transport error
    h.session.transport.handleRequest.mockRejectedValueOnce(new Error('batch fail'));
    await ws.handlers.message(JSON.stringify([{ id: 4, method: 'tools/call' }]));
    expect(ws.last()[0].error.code).toBe(-32603);

    // close cleanup
    const cid = wsMod.getConnectedClientIds()[0];
    ws.handlers.close(1000, 'bye');
    expect(h.state.removeSessionServer).toHaveBeenCalledWith(cid);
    expect(wsMod.connectedClients.size).toBe(0);

    // error cleanup
    const ws2 = fakeWs();
    conn(ws2, { socket: { remoteAddress: '127.0.0.1' } });
    ws2.handlers.error(new Error('ws bad'));
    expect(h.logError).toHaveBeenCalled();
  });

  it('ping/pong 心跳：pong 保活、超时终止、连接关闭时停止', () => {
    vi.useFakeTimers();
    const wss = wsMod.createWebSocketServer({});
    const ws = fakeWs();
    wss.handlers.connection(ws, { socket: { remoteAddress: 'x' } });
    vi.advanceTimersByTime(30000);
    expect(ws.ping).toHaveBeenCalled();
    ws.handlers.pong();
    vi.advanceTimersByTime(30000);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30000);
    expect(ws.terminate).toHaveBeenCalled();
    ws.readyState = 3;
    vi.advanceTimersByTime(30000);
  });

  it('ping 抛异常与 sendWelcome 抛异常不崩溃', () => {
    vi.useFakeTimers();
    const wss = wsMod.createWebSocketServer({});
    const ws = fakeWs();
    ws.send = () => { throw new Error('welcome fail'); };
    wss.handlers.connection(ws, { socket: { remoteAddress: 'x' } });
    expect(h.logError).toHaveBeenCalled();
    ws.ping = () => { throw new Error('ping fail'); };
    vi.advanceTimersByTime(30000);
    expect(h.logError).toHaveBeenCalled();
  });

  it('CAD 轮询广播连接/断开事件与文档变更通知', () => {
    vi.useFakeTimers();
    wsMod.createWebSocketServer({});
    const ws = fakeWs();
    wsMod.connectedClients.set('c1', ws);
    h.mockCad.connected = false;
    vi.advanceTimersByTime(5000);
    expect(ws.sent.some(m => m.method === 'cadDisconnected')).toBe(true);
    h.mockCad.connected = true;
    vi.advanceTimersByTime(5000);
    expect(ws.sent.some(m => m.method === 'cadConnected')).toBe(true);

    const listener = h.docListener;
    listener({ docName: 'a.dwg', docPath: '/a.dwg' });
    expect(ws.sent.some(m => m.method === 'documentChanged')).toBe(true);
    listener({});
    expect(ws.sent.some(m => m.params && m.params.docName === '')).toBe(true);
  });

  it('closeWebSocketServer 与 wss close 事件清理客户端和定时器', () => {
    vi.useFakeTimers();
    const wss = wsMod.createWebSocketServer({});
    const ws = fakeWs();
    wss.handlers.connection(ws, { socket: { remoteAddress: 'x' } });
    wsMod.closeWebSocketServer();
    expect(ws.close).toHaveBeenCalled();
    expect(wsMod.connectedClients.size).toBe(0);

    const wss2 = wsMod.createWebSocketServer({});
    const ws2 = fakeWs();
    wss2.handlers.connection(ws2, { socket: { remoteAddress: 'x' } });
    wss2.handlers.error(new Error('server err'));
    wss2.handlers.close();
    expect(wsMod.connectedClients.size).toBe(0);
    // close callback
    const wss3 = wsMod.createWebSocketServer({});
    wsMod.closeWebSocketServer();
    wss3.closeCb();
  });
});
