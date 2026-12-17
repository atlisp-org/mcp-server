import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSendCommandWithResult = vi.fn();
const mockConnect = vi.fn();
const mockCad = {
  connected: true,
  connect: mockConnect,
  sendCommandWithResult: mockSendCommandWithResult,
  getPlatform: () => 'AutoCAD',
};
const mockGetFrames = vi.fn();

vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), closeLog: vi.fn() }));
vi.mock('../src/handlers/resource-snapshot.js', () => ({ getFrames: mockGetFrames }));

const {
  buildAuditSnapshotCode,
  drawingAuditSnapshot,
  alistToObject,
} = await import('../src/handlers/review-handlers.js');

const SAMPLE = `((dwgName . "test.dwg") (dwgPath . "C:/test.dwg") (dwgTitle . 1) (insunits . 4) (currentLayout . "Model") (entityCount . 3) (entityCounts ((LINE . 2) (DIMENSION . 1))) (layerCount . 2) (layerNames ("0" "WALL")) (layouts "Model") (blockCounts ((DOOR . 1))) (insertTotal . 1) (textTotal . 1) (texts (((handle . "T1") (layer . "TEXT") (type . "TEXT") (text . "会议室 12㎡") (height . 3.5) (style . "STD")))) (textsTruncated . nil) (dimensionTotal . 1) (dimensions (((handle . "D1") (layer . "DIM") (style . "STD") (measurement . 2000.0) (text . "") (dimtype . 0)))) (dimensionsTruncated . nil) (geometryTotal . 1) (geometry (((handle . "G1") (layer . "WALL") (type . "LINE") (value . 2000.0)))) (geometryTruncated . nil))`;

describe('review-handlers · drawing_audit_snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue(SAMPLE);
    mockGetFrames.mockResolvedValue({
      connected: true,
      frameCount: 1,
      unmatchedCount: 0,
      frames: [{ handle: 'F1', paperSize: 'A1', scale: 100, source: 'attr-block', fields: { title: '首层平面图', number: 'A-01' } }],
    });
  });

  it('生成的 LISP 一次扫描实体并限制明细条数', () => {
    const code = buildAuditSnapshotCode({ maxDimensions: 50, maxTexts: 60, maxGeometry: 70 });
    expect(code).toContain('(ssget "_X")');
    expect(code).toContain('(length _at:snap-dims) 50');
    expect(code).toContain('(length _at:snap-texts) 60');
    expect(code).toContain('(length _at:snap-geoms) 70');
    expect(code).not.toContain('entmod');
    expect(code).not.toContain('entdel');
  });

  it('返回结构化快照：实体计数、标注、文字、几何、图框', async () => {
    const r = await drawingAuditSnapshot({ maxDimensions: 10, maxTexts: 10, maxGeometry: 10 });
    expect(r.isError).toBeFalsy();
    const p = r.structuredContent;
    expect(p).toMatchObject({
      connected: true,
      dwgName: 'test.dwg',
      dwgTitle: 1,
      insunits: 4,
      entityCount: 3,
      currentLayout: 'Model',
    });
    expect(p.entityCounts).toMatchObject({ LINE: 2, DIMENSION: 1 });
    expect(p.layers).toMatchObject({ count: 2, names: ['0', 'WALL'] });
    expect(p.dimensions.total).toBe(1);
    expect(p.dimensions.items[0]).toMatchObject({ handle: 'D1', measurement: 2000, text: '' });
    expect(p.texts.items[0]).toMatchObject({ handle: 'T1', text: '会议室 12㎡', height: 3.5 });
    expect(p.geometry.items[0]).toMatchObject({ handle: 'G1', type: 'LINE', value: 2000 });
    expect(p.inserts).toMatchObject({ total: 1, byBlock: { DOOR: 1 } });
    expect(p.frames.count).toBe(1);
    expect(p.frames.frames[0].fields.title).toBe('首层平面图');
    expect(JSON.parse(r.content[0].text)).toEqual(p);
  });

  it('includeFrames=false 时不调用图框识别', async () => {
    const r = await drawingAuditSnapshot({ includeFrames: false });
    expect(mockGetFrames).not.toHaveBeenCalled();
    expect(r.structuredContent.frames.count).toBe(0);
  });

  it('图框识别失败不会让整个快照失败，只标记 frames.available=false', async () => {
    mockGetFrames.mockRejectedValue(new Error('lib missing'));
    const r = await drawingAuditSnapshot({});
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.frames.available).toBe(false);
    expect(r.structuredContent.frames.error).toContain('lib missing');
  });

  it('CAD 命令失败返回 isError', async () => {
    mockSendCommandWithResult.mockRejectedValue(new Error('No open document'));
    const r = await drawingAuditSnapshot({});
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('No open document');
  });

  it('alistToObject 处理 nil 与嵌套值', () => {
    expect(alistToObject([['a', 1], ['b', null], ['c']])).toEqual({ a: 1, b: null, c: null });
  });
});
