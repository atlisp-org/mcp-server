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

const spatial = await import('../src/handlers/spatial-handlers.js');
const parametric = await import('../src/handlers/parametric-handlers.js');

beforeEach(() => {
  vi.clearAllMocks();
  mockCad.connected = true;
  mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
  mockCad.sendCommandWithResult.mockResolvedValue('OK');
});

describe('spatial-handlers', () => {
  const queryCases = [
    ['findEntitiesNearPoint', { point: '0,0,0', radius: 10 }, 'ssget "_CP"'],
    ['findEntitiesInWindow', { corner1: '0,0', corner2: '1,1' }, 'ssget "_W"'],
    ['findEntitiesCrossing', { corner1: '0,0', corner2: '1,1' }, 'ssget "_C"'],
    ['findEntitiesIntersecting', { fencePoints: '0,0 1,1' }, 'ssget "_F"'],
    ['findEntitiesInPolygon', { points: '0,0 1,0 1,1' }, 'ssget "_WP"'],
  ];

  for (const [fn, args, expected] of queryCases) {
    it(`${fn}: 命中、空结果、异常与断线`, async () => {
      mockCad.sendCommandWithResult.mockResolvedValueOnce('("A1" "A2")');
      const hit = await spatial[fn](args);
      expect(hit.isError).toBeFalsy();
      expect(hit.content[0].text).toContain('A1');
      expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain(expected);

      mockCad.sendCommandWithResult.mockResolvedValueOnce('nil');
      const empty = await spatial[fn](args);
      expect(empty.isError).toBeFalsy();
      expect(empty.content[0].text).toContain('未找到');

      mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('boom'));
      const fail = await spatial[fn](args);
      expect(fail.isError).toBe(true);
      expect(fail.content[0].text).toContain('boom');
    });
  }

  it('getBoundingBox: 成功、NOTFOUND（含引号）与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('((0 0 0) (1 1 1))');
    const ok = await spatial.getBoundingBox({ handle: 'A1' });
    expect(ok.content[0].text).toContain('包围盒');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('"NOTFOUND"');
    const nf = await spatial.getBoundingBox({ handle: 'A1' });
    expect(nf.isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('NOTFOUND');
    expect((await spatial.getBoundingBox({ handle: 'A1' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await spatial.getBoundingBox({ handle: 'A1' })).isError).toBe(true);
  });

  it('断线重连失败返回未连接错误', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    for (const [fn, args] of [
      ['findEntitiesNearPoint', { point: '0,0,0', radius: 1 }],
      ['findEntitiesInWindow', { corner1: '0,0', corner2: '1,1' }],
      ['findEntitiesCrossing', { corner1: '0,0', corner2: '1,1' }],
      ['findEntitiesIntersecting', { fencePoints: '0,0 1,1' }],
      ['findEntitiesInPolygon', { points: '0,0 1,0' }],
      ['getBoundingBox', { handle: 'A1' }],
    ]) {
      const r = await spatial[fn](args);
      expect(r.isError, fn).toBe(true);
      expect(r.content[0].text, fn).toContain('未连接 CAD');
    }
  });
});

describe('parametric-handlers', () => {
  const all = [
    ['getDynamicBlockProperties', { blockHandle: 'B1' }],
    ['setDynamicBlockProperty', { blockHandle: 'B1', propertyName: 'W', value: '10' }],
    ['getBlockParameters', { blockHandle: 'B1' }],
    ['setBlockParameter', { blockHandle: 'B1', parameterName: 'D', value: '20' }],
    ['listVisibilityStates', { blockHandle: 'B1' }],
    ['setVisibilityState', { blockHandle: 'B1', stateName: 'On' }],
  ];

  for (const [fn, args] of all) {
    it(`${fn}: 成功、失败结果、异常与断线`, async () => {
      mockCad.sendCommandWithResult.mockResolvedValueOnce(fn.startsWith('set') ? 'ok' : 'OK');
      const ok = await parametric[fn](args);
      expect(ok.isError).toBeFalsy();

      mockCad.sendCommandWithResult.mockResolvedValueOnce('EntityNotFound');
      const fail = await parametric[fn](args);
      if (fn.startsWith('set')) {
        expect(fail.isError).toBe(true);
      } else {
        expect(fail.content[0].text).toContain('EntityNotFound');
      }

      mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('boom'));
      const thrown = await parametric[fn](args);
      expect(thrown.isError).toBe(true);
      expect(thrown.content[0].text).toContain('boom');
    });
  }

  it('set 类函数在 ok 时返回确认消息', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok');
    const r = await parametric.setDynamicBlockProperty({ blockHandle: 'B1', propertyName: 'W', value: '10' });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain('W');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok');
    expect((await parametric.setBlockParameter({ blockHandle: 'B1', parameterName: 'D', value: '20' })).isError).toBeFalsy();

    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok');
    expect((await parametric.setVisibilityState({ blockHandle: 'B1', stateName: 'On' })).isError).toBeFalsy();
  });

  it('断线重连失败返回未连接错误', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    for (const [fn, args] of all) {
      const r = await parametric[fn](args);
      expect(r.isError, fn).toBe(true);
      expect(r.content[0].text, fn).toContain('未连接 CAD');
    }
  });

  it('断线后自动重连成功继续执行', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
    mockCad.sendCommandWithResult.mockResolvedValueOnce('[]');
    const r = await parametric.getDynamicBlockProperties({ blockHandle: 'B1' });
    expect(r.isError).toBeFalsy();
  });
});
