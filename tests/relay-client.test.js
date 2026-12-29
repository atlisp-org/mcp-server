import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => {
  class FakeWS {
    static OPEN = 1;
    static CONNECTING = 0;
    static instances = [];
    constructor(url, opts) {
      if (FakeWS.throwNext) { FakeWS.throwNext = false; throw new Error('ctor fail'); }
      this.url = url;
      this.opts = opts;
      this.readyState = 1;
      this.handlers = {};
      this.sent = [];
      FakeWS.instances.push(this);
    }
    on(ev, cb) { this.handlers[ev] = cb; return this; }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
    emit(ev, ...args) { if (this.handlers[ev]) this.handlers[ev](...args); }
    parseSent() { return this.sent; }
  }
  return {
    FakeWS,
    visibleTools: [{ name: 'eval_lisp', description: 'd', inputSchema: {} }],
    resources: [{ uri: 'r1', name: 'R1', mimeType: 'text/plain' }],
    readResource: vi.fn(),
    listResources: vi.fn(),
    handleToolCall: vi.fn(),
    validateLispCode: vi.fn(() => ({ valid: true })),
    cad: { connected: true },
  };
});

vi.mock('ws', () => ({ WebSocket: h.FakeWS }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock('../src/tools/index.js', () => ({ getVisibleTools: () => h.visibleTools }));
vi.mock('../src/handlers/resource-handlers.js', () => ({
  listResources: h.listResources,
  readResource: h.readResource,
}));
vi.mock('../src/mcp-tools.js', () => ({ handleToolCall: h.handleToolCall }));
vi.mock('../src/lisp-security.js', () => ({ validateLispCode: h.validateLispCode }));
vi.mock('../src/cad.js', () => ({ cad: h.cad }));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-relay-'));
const cfgPath = path.join(tmpDir, 'relay.json');
process.env.RELAY_CONFIG_PATH = cfgPath;
delete process.env.RELAY_TOKEN;
delete process.env.RELAY_URI;
delete process.env.RELAY_PEER;
delete process.env.RELAY_ENABLED;

const relay = await import('../src/relay-client.js');

const savedEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  h.FakeWS.instances.length = 0;
  h.cad.connected = true;
  h.visibleTools = [{ name: 'eval_lisp', description: 'd', inputSchema: {} }];
  h.resources = [{ uri: 'r1', name: 'R1', mimeType: 'text/plain' }];
  h.readResource.mockResolvedValue({ ok: true });
  h.listResources.mockResolvedValue(h.resources);
  h.handleToolCall.mockResolvedValue({ content: [{ type: 'text', text: 'done' }] });
  h.validateLispCode.mockReturnValue({ valid: true });
  fs.rmSync(cfgPath, { force: true });
  delete process.env.RELAY_TOKEN;
  delete process.env.RELAY_URI;
  delete process.env.RELAY_PEER;
  delete process.env.RELAY_ENABLED;
  relay.stopRelayClient();
});

afterEach(() => {
  relay.stopRelayClient();
  vi.useRealTimers();
  for (const k of ['RELAY_TOKEN', 'RELAY_URI', 'RELAY_PEER', 'RELAY_ENABLED']) delete process.env[k];
  if (savedEnv.RELAY_TOKEN) process.env.RELAY_TOKEN = savedEnv.RELAY_TOKEN;
});

describe('relay-client: config & status', () => {
  it('relayPeerId 优先使用 RELAY_PEER 否则基于主机名生成', () => {
    process.env.RELAY_PEER = 'my peer/1';
    expect(relay.relayPeerId()).toBe('my-peer-1');
    delete process.env.RELAY_PEER;
    expect(relay.relayPeerId()).toMatch(/^daemon-.+-[0-9a-f]{6}$/);
  });

  it('saveRelayConfig/loadRelayConfig 往返与非法配置', () => {
    expect(relay.loadRelayConfig()).toBeNull();
    relay.saveRelayConfig({ token: 'tok', uri: 'wss://x/ws', email: 'a@b.c' });
    expect(relay.loadRelayConfig()).toMatchObject({ token: 'tok', email: 'a@b.c' });
    fs.writeFileSync(cfgPath, '{bad');
    expect(relay.loadRelayConfig()).toBeNull();
    fs.writeFileSync(cfgPath, JSON.stringify({ token: '' }));
    expect(relay.loadRelayConfig()).toBeNull();
    fs.writeFileSync(cfgPath, JSON.stringify({ token: 123 }));
    expect(relay.loadRelayConfig()).toBeNull();
  });

  it('getRelayStatus 反映未配置/已配置与 CAD 状态', () => {
    const no = relay.getRelayStatus();
    expect(no.configured).toBe(false);
    expect(no.cadConnected).toBe(true);
    expect(no.enabled).toBe(true);
    relay.saveRelayConfig({ token: 'tok', uri: 'wss://relay', peerId: 'p1', email: 'e' });
    const yes = relay.getRelayStatus();
    expect(yes).toMatchObject({ configured: true, peerId: 'p1', email: 'e', uri: 'wss://relay' });
    process.env.RELAY_ENABLED = '0';
    expect(relay.getRelayStatus().enabled).toBe(false);
  });

  it('unpairRelay 删除配置并停止连接', () => {
    relay.saveRelayConfig({ token: 'tok', uri: 'wss://relay' });
    const st = relay.unpairRelay();
    expect(st.configured).toBe(false);
    expect(relay.loadRelayConfig()).toBeNull();
  });
});

describe('relay-client: connect lifecycle & rpc', () => {
  it('未配置或禁用时不启动', () => {
    expect(relay.startRelayClient()).toBe(false);
    process.env.RELAY_TOKEN = 'tok';
    process.env.RELAY_ENABLED = '0';
    expect(relay.startRelayClient()).toBe(false);
  });

  it('连接、登记、处理 registered/ping/rpc 帧与心跳注销', async () => {
    vi.useFakeTimers();
    process.env.RELAY_TOKEN = 'tok';
    process.env.RELAY_URI = 'wss://relay/agent/relay/ws';
    expect(relay.startRelayClient()).toBe(true);
    const ws = h.FakeWS.instances[0];
    expect(ws.url).toBe('wss://relay/agent/relay/ws');
    expect(ws.opts.headers.Cookie).toContain('atlisp_token=tok');

    ws.emit('open');
    expect(ws.sent[0].type).toBe('register');
    expect(ws.sent[0].kind).toBe('daemon');
    expect(ws.sent[0].tools).toBe(1);

    // CAD 未连接时 open 不登记，起 register 定时器
    relay.stopRelayClient();
    h.cad.connected = false;
    relay.startRelayClient();
    const ws2 = h.FakeWS.instances[1];
    ws2.emit('open');
    expect(ws2.sent.filter(f => f.type === 'register')).toHaveLength(0);
    h.cad.connected = true;
    vi.advanceTimersByTime(5000);
    expect(ws2.sent.filter(f => f.type === 'register')).toHaveLength(1);
    ws2.emit('message', JSON.stringify({ type: 'registered', tools: 12, peer_id: 'p-new' }));
    expect(relay.getRelayStatus()).toMatchObject({ registered: true, tools: 12 });
    ws2.emit('message', JSON.stringify({ type: 'ping' }));
    expect(ws2.sent.some(f => f.type === 'ping')).toBe(true);

    // CAD 断开时心跳主动 close
    h.cad.connected = false;
    vi.advanceTimersByTime(25000);
    expect(ws2.readyState).toBe(3);
    relay.stopRelayClient();
  });

  it('处理 MCP 方法与错误分支', async () => {
    process.env.RELAY_TOKEN = 'tok';
    relay.startRelayClient();
    const ws = h.FakeWS.instances[0];
    ws.emit('open');
    const rpc = async (frame) => {
      ws.emit('message', JSON.stringify({ type: 'rpc', ...frame }));
      await vi.waitFor(() => expect(ws.sent.some(f => f.type === 'rpc-result' && f.id === frame.id)).toBe(true));
      return ws.sent.filter(f => f.type === 'rpc-result' && f.id === frame.id).pop();
    };

    const list = await rpc({ id: 1, method: 'tools/list' });
    expect(JSON.parse(list.json).tools[0].name).toBe('eval_lisp');

    const resList = await rpc({ id: 2, method: 'resources/list' });
    expect(JSON.parse(resList.json).resources[0].uri).toBe('r1');

    const missingUri = await rpc({ id: 3, method: 'resources/read', params: {} });
    expect(missingUri.error).toContain('缺少 uri');

    const read = await rpc({ id: 4, method: 'resources/read', params: { uri: 'r1' } });
    expect(JSON.parse(read.json).contents[0].text).toBe('{"ok":true}');
    expect(h.readResource).toHaveBeenCalledWith('r1');

    h.readResource.mockResolvedValueOnce({ _blob: 'QUJD', mimeType: 'image/png' });
    const blob = await rpc({ id: 5, method: 'resources/read', params: { uri: 'blob' } });
    expect(JSON.parse(blob.json).contents[0].blob).toBe('QUJD');

    h.readResource.mockResolvedValueOnce(undefined);
    const undef = await rpc({ id: 6, method: 'resources/read', params: { uri: 'none' } });
    expect(JSON.parse(undef.json).contents[0].text).toBe('null');

    const bundle = await rpc({ id: 7, method: 'resources/read', params: { uri: 'atlisp://dwg/context-bundle?text=1' } });
    expect(JSON.parse(bundle.json).contents[0].uri).toBe('atlisp://dwg/context-bundle');
    const bundleItems = JSON.parse(JSON.parse(bundle.json).contents[0].text).items;
    expect(bundleItems).toHaveLength(6);
    expect(bundleItems[0].result.contents[0].uri).toBe('atlisp://cad/info');

    h.readResource.mockRejectedValueOnce(new Error('read fail'));
    const bundleErr = await rpc({ id: 8, method: 'resources/read', params: { uri: 'atlisp://dwg/context-bundle' } });
    const errItems = JSON.parse(JSON.parse(bundleErr.json).contents[0].text).items;
    expect(errItems[0].error).toBe('read fail');

    const unsupported = await rpc({ id: 9, method: 'unknown/method' });
    expect(unsupported.error).toContain('不支持');

    const noName = await rpc({ id: 10, method: 'tools/call', params: {} });
    expect(noName.error).toContain('缺少 name');

    h.validateLispCode.mockReturnValueOnce({ valid: false, summary: '危险代码' });
    const rejected = await rpc({ id: 11, method: 'tools/call', params: { name: 'eval_lisp', arguments: { code: '(command "shell")' } } });
    expect(rejected.error).toContain('预校验拒绝执行');

    const called = await rpc({ id: 12, method: 'tools/call', params: { name: 'eval_lisp', arguments: { code: '(princ)' } } });
    expect(JSON.parse(called.json).content[0].text).toBe('done');

    h.handleToolCall.mockRejectedValueOnce(new Error('tool fail'));
    const failed = await rpc({ id: 13, method: 'tools/call', params: { name: 'eval_lisp', arguments: {} } });
    expect(failed.error).toContain('tool fail');

    // 非 JSON / 无 type / 未知类型帧忽略
    ws.emit('message', 'not-json');
    ws.emit('message', JSON.stringify({}));
    ws.emit('message', JSON.stringify({ type: 'other' }));
  });

  it('连接错误/关闭/重连与构造异常路径', async () => {
    vi.useFakeTimers();
    process.env.RELAY_TOKEN = 'tok';
    relay.startRelayClient();
    const ws = h.FakeWS.instances[0];
    ws.emit('open');
    ws.emit('error', new Error('socket down'));
    expect(relay.getRelayStatus().lastError).toContain('socket down');
    ws.emit('close');
    expect(relay.getRelayStatus().connected).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(h.FakeWS.instances.length).toBeGreaterThanOrEqual(2);
    relay.stopRelayClient();
  });

  it('WebSocket 构造抛错时记录错误并安排重连', () => {
    vi.useFakeTimers();
    process.env.RELAY_TOKEN = 'tok';
    h.FakeWS.throwNext = true;
    expect(relay.startRelayClient()).toBe(true);
    expect(relay.getRelayStatus().lastError).toContain('ctor fail');
    relay.stopRelayClient();
  });
});

describe('relay-client: pairRelay', () => {
  it('缺少 token 抛错', async () => {
    await expect(relay.pairRelay({})).rejects.toThrow('缺少 token');
  });

  it('校验成功保存配置并启动（含 email 回退与无效 uri 回退默认地址）', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: 'ok', email: 'u@x.com' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const st = await relay.pairRelay({ token: 't', uri: 'http://bad' });
    expect(fetchMock.mock.calls[0][0]).toContain('atlisp.cn/api/user/info');
    expect(st.configured).toBe(true);
    expect(st.email).toBe('u@x.com');
    expect(st.uri).toBe('wss://atlisp.cn/agent/relay/ws');
    vi.unstubAllGlobals();
  });

  it('HTTP 失败/结果非 ok 抛登录失效，网络异常抛连不上', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    await expect(relay.pairRelay({ token: 't' })).rejects.toThrow('登录已失效');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new Error('bad json'); } }));
    await expect(relay.pairRelay({ token: 't' })).rejects.toThrow('登录已失效');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(relay.pairRelay({ token: 't', uri: 'wss://h/agent/relay/ws' })).rejects.toThrow('连不上');
    vi.unstubAllGlobals();
  });
});
