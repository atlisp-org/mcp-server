import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { mockCad } = vi.hoisted(() => ({
  mockCad: {
    connected: true,
    connect: vi.fn(async () => { mockCad.connected = true; }),
    sendCommandWithResult: vi.fn(),
    sendCommand: vi.fn(),
  },
}));
vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn() }));

let tmp;
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}
async function fresh(env = {}) {
  vi.resetModules();
  process.env.ATLISP_LIBRARY_ROOT = path.join(tmp, 'root');
  process.env.ATLISP_LIBRARY_CACHE = path.join(tmp, 'cache');
  delete process.env.ATLISP_LIBRARY_INDEX;
  delete process.env.ATLISP_LIBRARY_BASE;
  delete process.env.ATLISP_LIBRARY_CAD_BASE;
  delete process.env.LIBRARY_INSERT_DRY_RUN;
  Object.assign(process.env, env);
  return import('../src/handlers/library-handlers.js');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-lib-'));
  mockCad.connected = true;
  mockCad.sendCommandWithResult.mockResolvedValue('ok');
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ['ATLISP_LIBRARY_ROOT', 'ATLISP_LIBRARY_CACHE', 'ATLISP_LIBRARY_INDEX', 'ATLISP_LIBRARY_BASE', 'ATLISP_LIBRARY_CAD_BASE', 'LIBRARY_INSERT_DRY_RUN', 'ATLISP_LIBRARY_TTL_HOURS']) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seedWebIndex() {
  writeJson(path.join(tmp, 'root', 'index', 'library-web.json'), {
    generated: '2026-01',
    items: [
      ['A-01', '门', '建筑', 'm', 0, 0, 100, 200, 4, 1, 0, 'GB'],
      ['B-01', '窗', '结构', 'c', 0, 0, 50, 50, 0, 0, 1, ''],
      ['A-02', '墙体', '建筑', 'qt', 1000, 0, 10, 10, 4, 1, 0, ''],
    ],
  });
  writeJson(path.join(tmp, 'root', 'index', 'library-semantic.json'), { synonyms: { 门: ['door'], 窗: ['window'] } });
  writeJson(path.join(tmp, 'root', 'index', 'library-enrich.json'), { rows: [['h1', '标准|门'], ['h2', ''], ['h3', '墙体']] });
}

describe('library-handlers: 搜索/分类（本地索引）', () => {
  it('librarySearch 查询、过滤、排序、语义扩展与参数错误', async () => {
    seedWebIndex();
    const lib = await fresh();
    expect((await lib.librarySearch({})).isError).toBe(true);

    const r = await lib.librarySearch({ query: '门' });
    const p = r.structuredContent;
    expect(p.count).toBe(1);
    expect(p.items[0].id).toBe('A-01');
    expect(p.expandedTerms).toContain('door');
    expect(p.items[0].tags).toContain('标准');

    const byFilter = await lib.librarySearch({ disc: '结构', has_png: false });
    expect(byFilter.structuredContent.items[0].id).toBe('B-01');
    expect(byFilter.structuredContent.filters.noDup).toBe(false);

    const noDup = await lib.librarySearch({ no_dup: true, category: 'B' });
    expect(noDup.structuredContent.count).toBe(0);

    const byTag = await lib.librarySearch({ tag: '门', semantic: false });
    expect(byTag.structuredContent.items.some(i => i.id === 'A-01')).toBe(true);

    const sortName = await lib.librarySearch({ query: 'a', sort: 'name', limit: 1 });
    expect(sortName.structuredContent.returned).toBe(1);

    const multi = await lib.librarySearch({ query: '墙 体' });
    expect(multi.structuredContent.expandedTerms).toEqual(expect.arrayContaining(['墙', '体']));

    const none = await lib.librarySearch({ query: '不存在的符号' });
    expect(none.structuredContent.count).toBe(0);

    const semFalse = await lib.librarySearch({ query: '窗', semantic: 'false' });
    expect(semFalse.structuredContent.items[0].id).toBe('B-01');
  });

  it('libraryCategories 统计与按分类过滤', async () => {
    seedWebIndex();
    const lib = await fresh();
    const all = await lib.libraryCategories();
    expect(all.structuredContent.total).toBe(3);
    expect(all.structuredContent.discs[0]).toEqual({ name: '建筑', count: 2 });
    const one = await lib.libraryCategories({ category: '结构' });
    expect(one.structuredContent.discs).toEqual([{ name: '结构', count: 1 }]);
  });

  it('索引文件损坏时记录日志并回退下载；下载失败返回可读提示', async () => {
    writeJson(path.join(tmp, 'root', 'index', 'library-web.json'), { items: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const lib = await fresh();
    const r = await lib.librarySearch({ query: '门' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('图库索引不可用');
    expect(r.content[0].text).toContain('HTTP 500');
  });

  it('无本地索引时下载并规范化 web 索引（裸数组与空数据错误）', async () => {
    const body = JSON.stringify({ items: [['X-1', '梯', '建筑', 't', 0, 0, 1, 1, 4, 1, 0, '']] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body }));
    const lib = await fresh();
    const r = await lib.librarySearch({ query: '梯' });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.items[0].name).toBe('梯');
    expect(fs.existsSync(path.join(tmp, 'cache', 'library-web.json'))).toBe(true);

    fs.rmSync(path.join(tmp, 'cache'), { recursive: true, force: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '{"items":[]}' }));
    const lib2 = await fresh();
    expect((await lib2.librarySearch({ query: 'x' })).content[0].text).toContain('索引内容为空');

    fs.rmSync(path.join(tmp, 'cache'), { recursive: true, force: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '{bad' }));
    const lib3 = await fresh();
    expect((await lib3.librarySearch({ query: 'x' })).isError).toBe(true);
  });

  it('缓存索引过期时采用旧索引并后台刷新', async () => {
    seedWebIndex();
    const file = path.join(tmp, 'root', 'index', 'library-web.json');
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(file, old, old);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ items: [['N-1', '新', 'x', '', 0, 0, 1, 1, 0, 1, 0, '']] }) });
    vi.stubGlobal('fetch', fetchMock);
    const lib = await fresh({ ATLISP_LIBRARY_TTL_HOURS: '0.0001' });
    const r = await lib.librarySearch({ query: '门' });
    expect(r.isError).toBeFalsy();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });

  it('语义/增强索引损坏或拉取失败时静默降级', async () => {
    seedWebIndex();
    fs.writeFileSync(path.join(tmp, 'root', 'index', 'library-semantic.json'), '{bad');
    fs.rmSync(path.join(tmp, 'root', 'index', 'library-enrich.json'));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const lib = await fresh();
    const r = await lib.librarySearch({ query: '门' });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.count).toBe(1);
  });
});

describe('library-handlers: libraryInfo', () => {
  it('缺 id、全量索引命中、服务端接口命中与回退索引', async () => {
    seedWebIndex();
    writeJson(path.join(tmp, 'root', 'index', 'library-index.json'), {
      items: [{ id: 'A-01', name: '门', disc: '建筑', py: 'men', off: [1, 2], bbox: [10, 20], units: 4, png: true, insbase: [1, 1], warn: ['w'], ents: 3, layers: 2, proxy: 1 }],
    });
    const lib = await fresh();
    expect((await lib.libraryInfo({})).isError).toBe(true);
    const full = await lib.libraryInfo({ id: 'A-01' });
    expect(full.structuredContent.pinyin).toBe('men');
    expect(full.structuredContent.layers).toBe(2);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { id: 'S-1', name: '服务器项', disc: 'd', w: 1, h: 2, offx: 0, offy: 0, units: 4, png: 1, dup: 0 } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const remote = await lib.libraryInfo({ id: 'S-1' });
    expect(remote.structuredContent.name).toBe('服务器项');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    const fallback = await lib.libraryInfo({ id: 'B-01' });
    expect(fallback.structuredContent.id).toBe('B-01');

    expect((await lib.libraryInfo({ id: 'missing' })).isError).toBe(true);
  });

  it('服务端接口异常/无数据时回退索引；索引不可用时报错', async () => {
    seedWebIndex();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    const lib = await fresh();
    const r = await lib.libraryInfo({ id: 'A-01' });
    expect(r.structuredContent.id).toBe('A-01');

    fs.rmSync(path.join(tmp, 'root', 'index', 'library-web.json'), { force: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const lib2 = await fresh();
    // 语义/增强文件仍在，但 web 索引被删且 fetch 失败
    fs.rmSync(path.join(tmp, 'root', 'index', 'library-enrich.json'), { force: true });
    const r2 = await lib2.libraryInfo({ id: 'A-01' });
    expect(r2.isError).toBe(true);
  });
});

describe('library-handlers: libraryInsert', () => {
  it('参数校验与 dryRun 生成代码（CAD 下载路径/本地路径、偏移修正）', async () => {
    seedWebIndex();
    fs.mkdirSync(path.join(tmp, 'cache'), { recursive: true });
    vi.stubGlobal('fetch', vi.fn());
    const lib = await fresh({ LIBRARY_INSERT_DRY_RUN: '1' });
    expect((await lib.libraryInsert({})).isError).toBe(true);
    expect((await lib.libraryInsert({ id: 'x', point: 'a,b' })).isError).toBe(true);
    expect((await lib.libraryInsert({ id: 'x', point: [1] })).isError).toBe(true);

    const explicit = await lib.libraryInsert({ id: 'A-01', point: [1, 2, 3], off: [0, 0], size: [10, 10], units: 4, align: 'center', rotation: 90, scale: 2 });
    expect(explicit.structuredContent.dryRun).toBe(true);
    expect(explicit.structuredContent.pathMode).toBe('cad');
    expect(explicit.structuredContent.code).toContain('@::down-by-base64');
    expect(explicit.structuredContent.corrected).toBe(true);

    const fromIndex = await lib.libraryInsert({ id: 'A-02', point: '5,6' });
    expect(fromIndex.structuredContent.code).toContain('@::down-by-base64');

    const local = await lib.libraryInsert({ id: 'A-01', point: '1,2', off: [0, 0], size: [1, 1], units: 0, align: 'bottom-left' });
    expect(local.structuredContent.corrected).toBe(true);
  });

  it('CAD 端下载并插入成功/ERR/异常，以及未连接与索引缺失', async () => {
    seedWebIndex();
    vi.stubGlobal('fetch', vi.fn());
    const lib = await fresh();
    mockCad.sendCommandWithResult.mockResolvedValueOnce('CADDL').mockResolvedValueOnce('OK:ABC123');
    const ok = await lib.libraryInsert({ id: 'A-01', point: '1,2' });
    expect(ok.structuredContent.handle).toBe('ABC123');
    expect(ok.structuredContent.fetchedBy).toBe('cad');

    mockCad.sendCommandWithResult.mockResolvedValueOnce('CADDL').mockResolvedValueOnce('ERR:bad');
    expect((await lib.libraryInsert({ id: 'A-01', point: '1,2' })).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('CADDL').mockRejectedValueOnce(new Error('cad fail'));
    expect((await lib.libraryInsert({ id: 'A-01', point: '1,2' })).isError).toBe(true);

    mockCad.connected = false;
    mockCad.connect = vi.fn(async () => { mockCad.connected = false; });
    expect((await lib.libraryInsert({ id: 'A-01', point: '1,2' })).isError).toBe(true);

    // 索引不可用也能继续（显式尺寸）
    mockCad.connected = true;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const lib2 = await fresh();
    mockCad.sendCommandWithResult.mockResolvedValueOnce('CADDL').mockResolvedValueOnce('OK:AB');
    const explicit = await lib2.libraryInsert({ id: 'Z', point: '0,0', off: [0, 0], size: [1, 1], units: 4 });
    expect(explicit.structuredContent.handle).toBe('AB');
  });

  it('CAD 无下载能力时走 MCP 下载：成功、HTTP 失败、内容非法', async () => {
    seedWebIndex();
    const buf = Buffer.concat([Buffer.from('AC1015'), Buffer.alloc(200)]);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
    vi.stubGlobal('fetch', fetchMock);
    const lib = await fresh();
    mockCad.connected = false;
    mockCad.connect = vi.fn(async () => { mockCad.connected = true; });
    mockCad.sendCommandWithResult.mockResolvedValueOnce('NOCAD').mockResolvedValueOnce('OK:FF');
    const local = await lib.libraryInsert({ id: 'A/01', point: '1,2' });
    expect(local.structuredContent.fetchedBy).toBe('mcp');
    expect(local.structuredContent.blockName).toBe('A_01');
    expect(fs.existsSync(path.join(tmp, 'cache', 'dw', 'A_01.dwg'))).toBe(true);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    mockCad.sendCommandWithResult.mockResolvedValueOnce('NOCAD');
    expect((await lib.libraryInsert({ id: 'A-01', point: '1,2' })).content[0].text).toContain('下载失败');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(10) }));
    mockCad.sendCommandWithResult.mockResolvedValueOnce('NOCAD');
    expect((await lib.libraryInsert({ id: 'A-01', point: '1,2' })).content[0].text).toContain('不是 dwg');
  });
});

describe('library-handlers: libraryAudit', () => {
  it('未连接/连接成功、JSON 结果、ERR、非 JSON、解析失败与执行异常', async () => {
    const lib = await fresh();
    mockCad.connected = false;
    mockCad.connect = vi.fn(async () => { mockCad.connected = false; });
    expect((await lib.libraryAudit()).isError).toBe(true);

    mockCad.connected = true;
    mockCad.sendCommandWithResult.mockResolvedValueOnce('prefix {"total":2,"unique":1,"standard":1,"unknown":1,"items":[1]} suffix');
    const ok = await lib.libraryAudit();
    expect(ok.structuredContent.total).toBe(2);
    expect(ok.structuredContent.items).toHaveLength(1);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('ERR:oops');
    expect((await lib.libraryAudit()).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('no json here');
    expect((await lib.libraryAudit()).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce('{bad}');
    expect((await lib.libraryAudit()).isError).toBe(true);

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('boom'));
    expect((await lib.libraryAudit()).isError).toBe(true);

    mockCad.sendCommandWithResult.mockResolvedValueOnce({ total: 1 });
    const obj = await lib.libraryAudit();
    expect(obj.structuredContent.total).toBe(1);
  });
});
