import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCad } = vi.hoisted(() => ({
  mockCad: {
    connected: true,
    connect: vi.fn(),
    sendCommand: vi.fn(),
    sendCommandWithResult: vi.fn(),
  },
}));

vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));

const xref = await import('../src/handlers/xref-handlers.js');

beforeEach(() => {
  vi.clearAllMocks();
  mockCad.connected = true;
  mockCad.sendCommand.mockResolvedValue(undefined);
  mockCad.sendCommandWithResult.mockResolvedValue('OK');
});

describe('xref-handlers', () => {
  it('attachXref 默认与显式参数、失败路径', async () => {
    const r = await xref.attachXref({ path: '/tmp/a.dwg' });
    expect(r.isError).toBeFalsy();
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('_A');
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('(list 0 0 0)');

    await xref.attachXref({ path: 'C:\\b.dwg', point: '1,2,3', scale: 2, rotation: 90, overlay: true });
    const code = mockCad.sendCommandWithResult.mock.calls[1][0];
    expect(code).toContain('_O');
    expect(code).toContain('(list 1 2 3)');

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('denied'));
    expect((await xref.attachXref({ path: 'x' })).isError).toBe(true);
  });

  it('detach/reload/unload/bind 走 sendCommand 且异常返回错误', async () => {
    for (const [fn, args] of [
      ['detachXref', { name: 'X1' }],
      ['reloadXref', { name: 'X1' }],
      ['unloadXref', { name: 'X1' }],
      ['bindXref', { name: 'X1', bindType: 'insert' }],
      ['bindXref', { name: 'X1' }],
    ]) {
      mockCad.sendCommand.mockResolvedValueOnce(undefined);
      expect((await xref[fn](args)).isError, fn).toBeFalsy();
      mockCad.sendCommand.mockRejectedValueOnce(new Error('boom'));
      expect((await xref[fn](args)).isError, fn).toBe(true);
    }
    expect(mockCad.sendCommand.mock.calls[6][0]).toContain('"_I"');
    expect(mockCad.sendCommand.mock.calls[8][0]).toContain('"_B"');
  });

  it('listXrefs 成功、空值与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('((name X1))');
    const r = await xref.listXrefs();
    expect(r.content[0].text).toContain('X1');
    mockCad.sendCommandWithResult.mockResolvedValueOnce('');
    expect((await xref.listXrefs()).content[0].text).toBe('[]');
    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('e'));
    expect((await xref.listXrefs()).isError).toBe(true);
  });

  it('clipXref 成功与异常', async () => {
    const ok = await xref.clipXref({ name: 'X1', points: '0,0 5,5' });
    expect(ok.isError).toBeFalsy();
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('XCLIP');
    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('no'));
    expect((await xref.clipXref({ name: 'X1', points: '0,0' })).isError).toBe(true);
  });

  it('pathXref 成功与未找到、异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok');
    const ok = await xref.pathXref({ name: 'X1', newPath: '/new.dwg' });
    expect(ok.isError).toBeFalsy();
    expect(ok.content[0].text).toContain('/new.dwg');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('not found');
    expect((await xref.pathXref({ name: 'X1', newPath: '/n.dwg' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('bad'));
    expect((await xref.pathXref({ name: 'X1', newPath: '/n.dwg' })).isError).toBe(true);
  });

  it('xrefNotifications 查询、布尔/数字设置与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('2\n');
    const query = await xref.xrefNotifications({});
    const parsed = JSON.parse(query.content[0].text);
    expect(parsed.enabled).toBe(true);
    expect(parsed.balloonNotification).toBe(true);

    await xref.xrefNotifications({ enable: true });
    expect(mockCad.sendCommand.mock.calls[0][0]).toContain('(setvar "XREFNOTIFY" 1)');
    await xref.xrefNotifications({ enable: false });
    expect(mockCad.sendCommand.mock.calls[1][0]).toContain('(setvar "XREFNOTIFY" 0)');
    await xref.xrefNotifications({ enable: '2' });
    expect(mockCad.sendCommand.mock.calls[2][0]).toContain('(setvar "XREFNOTIFY" 2)');

    mockCad.sendCommand.mockRejectedValueOnce(new Error('no'));
    expect((await xref.xrefNotifications({ enable: true })).isError).toBe(true);
    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('no'));
    expect((await xref.xrefNotifications({})).isError).toBe(true);
  });

  it('xrefCompare 带名称/句柄、null 与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('((name X1))');
    const r = await xref.xrefCompare({ xrefName: 'X1', handle: 'H1' });
    expect(r.isError).toBeFalsy();
    const code = mockCad.sendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('vla-get-name');
    expect(code).toContain('vla-get-handle');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('null');
    expect((await xref.xrefCompare({})).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('');
    expect((await xref.xrefCompare({ xrefName: 'X1' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('e'));
    expect((await xref.xrefCompare({})).isError).toBe(true);
  });

  it('xrefConvertToBlock 成功、未找到与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok\n');
    const ok = await xref.xrefConvertToBlock({ handle: 'H1', bindType: 'insert' });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(ok.content[0].text).bindType).toBe('insert');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('not found');
    const nf = await xref.xrefConvertToBlock({ xrefName: 'X1' });
    expect(nf.isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('e'));
    expect((await xref.xrefConvertToBlock({ xrefName: 'X1' })).isError).toBe(true);
  });

  it('xrefDemote 成功、null 与异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('((demoted X2))');
    const ok = await xref.xrefDemote({ parentXref: 'P1' });
    expect(ok.isError).toBeFalsy();
    expect(ok.content[0].text).toContain('demoted');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('null');
    expect((await xref.xrefDemote({ parentXref: 'P1' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('');
    expect((await xref.xrefDemote({ parentXref: 'P1' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('e'));
    expect((await xref.xrefDemote({ parentXref: 'P1' })).isError).toBe(true);
  });

  it('xrefPathRelative all 与指定名称、异常', async () => {
    mockCad.sendCommandWithResult.mockResolvedValueOnce('((name X1))');
    const all = await xref.xrefPathRelative({ xrefNames: 'all' });
    expect(all.content[0].text).toContain('X1');
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('(or T');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('[]');
    const one = await xref.xrefPathRelative({ xrefNames: 'X1' });
    expect(one.content[0].text).toBe('[]');
    expect(mockCad.sendCommandWithResult.mock.calls[1][0]).toContain('member');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('');
    const arr = await xref.xrefPathRelative({ xrefNames: ['X1', 'X2'] });
    expect(arr.content[0].text).toBe('[]');

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('e'));
    expect((await xref.xrefPathRelative({ xrefNames: 'all' })).isError).toBe(true);
  });
});
