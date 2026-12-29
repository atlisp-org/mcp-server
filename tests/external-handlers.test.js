import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

const { mockCad } = vi.hoisted(() => ({
  mockCad: { connected: true, connect: vi.fn(), sendCommandWithResult: vi.fn(), sendCommand: vi.fn() },
}));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn() }));
vi.mock('../src/cad.js', () => ({ cad: mockCad }));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-ext-'));
const prevHome = process.env.HOME;
process.env.HOME = tmpRoot;
const ext = await import('../src/handlers/external-handlers.js');
const DATA_DIR = path.join(tmpRoot, '.atlisp', 'data');

beforeEach(() => {
  vi.clearAllMocks();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  mockCad.sendCommandWithResult.mockResolvedValue('done');
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(tmpRoot, { recursive: true });
});

describe('external-handlers', () => {
  it('listDataSources 与不带 source 的 externalDbQuery 扫描数据源', () => {
    fs.writeFileSync(path.join(DATA_DIR, 'pts.csv'), 'x,y\n1,2\n');
    fs.writeFileSync(path.join(DATA_DIR, 'info.json'), '{}');
    fs.writeFileSync(path.join(DATA_DIR, 'readme.txt'), 'x');
    const r = ext.externalDbQuery({});
    const payload = JSON.parse(r.content[0].text);
    expect(payload.sources.map(s => s.file).sort()).toEqual(['info.json', 'pts.csv']);
    const list = ext.listDataSources();
    expect(JSON.parse(list.content[0].text).sources).toHaveLength(2);
  });

  it('queryCSV 支持过滤与短文件', () => {
    fs.writeFileSync(path.join(DATA_DIR, 'pts.csv'), 'x,y,name\n1,2,A\n3,4,B\n');
    const r = ext.externalDbQuery({ source: 'pts', filters: { name: 'B' } });
    const p = JSON.parse(r.content[0].text);
    expect(p.count).toBe(1);
    expect(p.rows[0].x).toBe('3');

    fs.writeFileSync(path.join(DATA_DIR, 'one.csv'), 'x,y\n');
    expect(JSON.parse(ext.externalDbQuery({ source: 'one' }).content[0].text).count).toBe(0);
  });

  it('直接 query CSV/JSON 与自动探测扩展名', () => {
    fs.writeFileSync(path.join(DATA_DIR, 'd.json'), JSON.stringify({ a: 1 }));
    const j = JSON.parse(ext.externalDbQuery({ source: 'd' }).content[0].text);
    expect(j.data.a).toBe(1);

    fs.writeFileSync(path.join(DATA_DIR, 'auto.csv'), 'x,y\n5,6\n');
    const a = JSON.parse(ext.externalDbQuery({ source: 'auto' }).content[0].text);
    expect(a.rows[0].y).toBe('6');

    fs.writeFileSync(path.join(DATA_DIR, 'auto2.json'), '[{"x":1}]');
    const j2 = JSON.parse(ext.externalDbQuery({ source: 'auto2' }).content[0].text);
    expect(j2.data).toHaveLength(1);
  });

  it('source 不存在、不支持类型与路径穿越/权限错误', () => {
    const missing = ext.externalDbQuery({ source: 'nope' });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain('未找到');

    fs.writeFileSync(path.join(DATA_DIR, 'weird.txt'), 'x');
    const unsupported = ext.externalDbQuery({ source: 'weird.txt' });
    expect(unsupported.isError).toBe(true);
    expect(unsupported.content[0].text).toContain('不支持');

    const traversal = ext.externalDbQuery({ source: '../../etc/passwd' });
    // 非法字符被清洗成 DATA_DIR 内路径（找不到），不得读取外部文件
    expect(traversal.isError).toBe(true);
    expect(traversal.content[0].text).toContain('未找到');
  });

  it('超大文件被拒绝', () => {
    const f = path.join(DATA_DIR, 'big.json');
    const fd = fs.openSync(f, 'w');
    fs.ftruncateSync(fd, 11 * 1024 * 1024);
    fs.closeSync(fd);
    expect(() => ext.externalDbQuery({ source: 'big' })).toThrow(/文件过大/);
  });

  it('JSON 解析失败应返回结构化错误而不是抛出', () => {
    fs.writeFileSync(path.join(DATA_DIR, 'bad.json'), '{bad');
    const r = ext.externalDbQuery({ source: 'bad' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('解析');
    const imp = ext.importExternalData({ source: 'bad' });
    expect(imp.isError).toBe(true);
  });

  it('importExternalData: 缺失、空数据、无有效坐标、CSV/JSON 导入成功', async () => {
    expect(ext.importExternalData({ source: 'missing' }).isError).toBe(true);

    fs.writeFileSync(path.join(DATA_DIR, 'empty.csv'), 'x,y\n');
    expect(ext.importExternalData({ source: 'empty' }).content[0].text).toContain('数据为空');

    fs.writeFileSync(path.join(DATA_DIR, 'invalid.csv'), 'x,y,name\nabc,def,Z\n');
    expect(ext.importExternalData({ source: 'invalid' }).content[0].text).toContain('没有有效');

    fs.writeFileSync(path.join(DATA_DIR, 'pts.csv'), 'x,y,z,label\n1,2,0,A\n3,4,5,\n');
    mockCad.sendCommandWithResult.mockResolvedValueOnce('导入完成');
    const csv = await ext.importExternalData({ source: 'pts', targetLayer: 'L1', mapping: { label: 'label' } });
    expect(csv.content[0].text).toBe('导入完成');
    const code = mockCad.sendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('entmakex');
    expect(code).toContain('POINT');

    fs.writeFileSync(path.join(DATA_DIR, 'arr.json'), JSON.stringify([{ X: '1', Y: '2', name: 'P' }]));
    mockCad.sendCommandWithResult.mockResolvedValueOnce('');
    const json = await ext.importExternalData({ source: 'arr' });
    expect(json.content[0].text).toContain('导入了 1 个实体');

    fs.writeFileSync(path.join(DATA_DIR, 'obj.json'), JSON.stringify({ rows: [{ x: 1, y: 2 }] }));
    mockCad.sendCommandWithResult.mockResolvedValueOnce('ok');
    expect((await ext.importExternalData({ source: 'obj' })).content[0].text).toBe('ok');
  });

  it('exportToExternal 支持 JSON/CSV 与非法响应回退空数组', async () => {
    const outJson = path.join(tmpRoot, 'out', 'e.json');
    mockCad.sendCommandWithResult.mockResolvedValueOnce(JSON.stringify([['LINE', 'H1', '0', '(0 0 0)']]));
    const r = await ext.exportToExternal({ outputFile: outJson, filter: { layer: 'L1' } });
    expect(JSON.parse(r.content[0].text).exported).toBe(1);
    expect(JSON.parse(fs.readFileSync(outJson, 'utf-8'))[0].type).toBe('LINE');
    expect(mockCad.sendCommandWithResult.mock.calls[0][0]).toContain('L1');

    const outCsv = path.join(tmpRoot, 'e.csv');
    mockCad.sendCommandWithResult.mockResolvedValueOnce('not-json');
    const r2 = await ext.exportToExternal({ format: 'csv', outputFile: outCsv });
    expect(JSON.parse(r2.content[0].text).exported).toBe(0);
    expect(fs.readFileSync(outCsv, 'utf-8')).toContain('type,handle,layer,point');

    mockCad.sendCommandWithResult.mockRejectedValueOnce(new Error('cad down'));
    await expect(ext.exportToExternal({})).rejects.toThrow('cad down');
  });
});

afterAll(() => {
  process.env.HOME = prevHome;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
