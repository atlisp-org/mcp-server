import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCad } = vi.hoisted(() => ({
  mockCad: {
    connected: true,
    connect: vi.fn(),
    sendCommandWithResult: vi.fn(),
  },
}));

vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));

const purge = await import('../src/handlers/purge-handlers.js');
const viewport = await import('../src/handlers/viewport-handlers.js');

const ok = (text) => ({ content: [{ type: 'text', text }] });
const err = (text) => ({ content: [{ type: 'text', text }], isError: true });

beforeEach(() => {
  vi.clearAllMocks();
  mockCad.connected = true;
  mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
  mockCad.sendCommandWithResult.mockResolvedValue('OK');
});

describe('purge-handlers', () => {
  const cases = [
    ['purgeAll', {}, '"_.PURGE" "A"'],
    ['purgeBlocks', { namePattern: 'B*' }, '"_.PURGE" "B"'],
    ['purgeLayers', { namePattern: 'L*' }, '"_.PURGE" "LA"'],
    ['purgeStyles', { namePattern: 'S*' }, '"_.PURGE" "ST"'],
    ['purgeRegisteredApps', { namePattern: 'A*' }, '"_.PURGE" "R"'],
    ['drawingAudit', {}, '"_.AUDIT"'],
    ['drawingRecover', { filePath: '/tmp/a.dwg' }, '"_.RECOVER"'],
  ];

  for (const [fn, args, expected] of cases) {
    it(`${fn}: 成功、带引号 OK、失败与异常路径`, async () => {
      const success = await purge[fn](args);
      expect(success.isError).toBeFalsy();
      expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain(expected);

      mockCad.sendCommandWithResult.mockResolvedValueOnce('"OK"');
      expect((await purge[fn](args)).isError).toBeFalsy();

      mockCad.sendCommandWithResult.mockResolvedValueOnce('FAIL');
      const failed = await purge[fn](args);
      expect(failed.isError).toBe(true);
      expect(failed.content[0].text).toContain('FAIL');

      mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('boom'));
      const thrown = await purge[fn](args);
      expect(thrown.isError).toBe(true);
      expect(thrown.content[0].text).toContain('boom');
    });
  }

  it('默认参数与特殊字符转义', async () => {
    await purge.purgeBlocks({});
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('"*"');
    await purge.purgeBlocks({ namePattern: 'a"b' });
    expect(mockCad.sendCommandWithResult.mock.calls[1][0]).toContain('a\\"b');
  });

  it('overkill: 成功、无实体失败、异常', async () => {
    const r = await purge.overkill({ handles: ['A1', 'A2'] });
    expect(r.isError).toBeFalsy();
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('handent "A1"');
    expect(r.content[0].text).toContain('2');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('NO_ENTITIES');
    const fail = await purge.overkill({ handles: ['A1'] });
    expect(fail.isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('bad'));
    const thrown = await purge.overkill({ handles: [] });
    expect(thrown.isError).toBe(true);
  });

  it('断线时尝试重连，重连失败返回未连接', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    const r = await purge.purgeAll({});
    expect(r).toEqual(err('未连接 CAD'));
    expect(mockCad.connect).toHaveBeenCalled();

    mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
    const okRes = await purge.purgeAll({});
    expect(okRes.isError).toBeFalsy();
  });
});

describe('viewport-handlers', () => {
  it('createViewport / createPolygonalViewport 成功与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValue('H1');
    const r = await viewport.createViewport({ layout: 'Layout1', corner1: '0,0', corner2: '10,10' });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain('H1');
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('MVIEW');

    const p = await viewport.createPolygonalViewport({ layout: 'Layout1', points: '0,0 1,0 1,1' });
    expect(p.isError).toBeFalsy();
    expect(mockCad.sendCommandWithResult.mock.calls[1][0]).toContain('MVIEW');

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('fail'));
    expect((await viewport.createViewport({ layout: 'L', corner1: '0', corner2: '1' })).isError).toBe(true);
    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('fail'));
    expect((await viewport.createPolygonalViewport({ layout: 'L', points: '0,0' })).isError).toBe(true);
  });

  it('setViewportScale / lockViewport / unlockViewport / maximizeViewport', async () => {
    for (const [fn, args] of [
      ['setViewportScale', { handle: 'V1', scale: 100 }],
      ['lockViewport', { handle: 'V1' }],
      ['unlockViewport', { handle: 'V1' }],
      ['maximizeViewport', { handle: 'V1' }],
    ]) {
      mockCad.sendCommandWithResult.mockResolvedValueOnce('OK');
      const success = await viewport[fn](args);
      expect(success.isError, fn).toBeFalsy();

      mockCad.sendCommandWithResult.mockResolvedValueOnce('NOTFOUND');
      const fail = await viewport[fn](args);
      expect(fail.isError, fn).toBe(true);
      expect(fail.content[0].text).toContain('NOTFOUND');

      mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('boom'));
      expect((await viewport[fn](args)).isError, fn).toBe(true);
    }
  });

  it('minimizeViewport 成功/异常以及断线路径', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('OK');
    expect((await viewport.minimizeViewport({})).isError).toBeFalsy();
    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await viewport.minimizeViewport({})).isError).toBe(true);

    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
    expect((await viewport.minimizeViewport({})).isError).toBeFalsy();

    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    expect(await viewport.createViewport({ layout: 'L', corner1: '0', corner2: '1' })).toEqual(err('未连接 CAD'));
    expect(await viewport.createPolygonalViewport({ layout: 'L', points: '0,0' })).toEqual(err('未连接 CAD'));
    expect(await viewport.setViewportScale({ handle: 'V', scale: 1 })).toEqual(err('未连接 CAD'));
    expect(await viewport.lockViewport({ handle: 'V' })).toEqual(err('未连接 CAD'));
    expect(await viewport.unlockViewport({ handle: 'V' })).toEqual(err('未连接 CAD'));
    expect(await viewport.maximizeViewport({ handle: 'V' })).toEqual(err('未连接 CAD'));
    expect(await viewport.minimizeViewport({})).toEqual(err('未连接 CAD'));
  });
});
