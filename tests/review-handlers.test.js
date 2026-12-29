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
vi.mock('../src/logger.js', () => ({
  log: vi.fn(),
  error: vi.fn(),
  closeLog: vi.fn(),
}));
vi.mock('../src/handlers/resource-snapshot.js', () => ({
  getFrames: mockGetFrames,
}));

const { buildAuditSnapshotCode, drawingAuditSnapshot, drawingExtractFacts, alistToObject } =
  await import('../src/handlers/review-handlers.js');

const SAMPLE = `((dwgName . "test.dwg") (dwgPath . "C:/test.dwg") (dwgTitle . 1) (insunits . 4) (currentLayout . "Model") (entityCount . 4) (entityCounts ((LINE . 2) (DIMENSION . 1) (ACAD_TABLE . 1))) (layerCount . 2) (layerNames ("0" "WALL")) (layouts "Model") (blockCounts ((DOOR . 1))) (insertTotal . 1) (inserts (((handle . "I1") (name . "DOOR") (layer . "DOOR") (attributes (("名称" . "防火门") ("型号" . "FM-1")))))) (insertsTruncated . nil) (textTotal . 1) (texts (((handle . "T1") (layer . "TEXT") (type . "TEXT") (text . "会议室 12㎡") (height . 3.5) (style . "STD") (x . 120.5) (y . 45.0)))) (textsTruncated . nil) (tableTotal . 1) (tables (((handle . "TB1") (layer . "TABLE") (rows . 3) (cols . 4) (cells (("门窗表" "" "" "") ("编号" "宽" "高" "数量") ("M0921" "900" "2100" "2")))))) (tablesTruncated . nil) (polygonTotal . 1) (polygons (((handle . "P1") (layer . "ROOM") (area . 25000000.0) (bbox (0.0 0.0 5000.0 5000.0))))) (polygonsTruncated . nil) (dimensionTotal . 1) (dimensions (((handle . "D1") (layer . "DIM") (style . "STD") (measurement . 2000.0) (text . "") (dimtype . 0)))) (dimensionsTruncated . nil) (geometryTotal . 1) (geometry (((handle . "G1") (layer . "WALL") (type . "LINE") (value . 2000.0)))) (geometryTruncated . nil))`;

describe('review-handlers · drawing_audit_snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue(SAMPLE);
    mockGetFrames.mockResolvedValue({
      connected: true,
      frameCount: 1,
      unmatchedCount: 0,
      frames: [
        {
          handle: 'F1',
          bbox: [0, 0, 841000, 594000],
          paperSize: 'A1',
          scale: 100,
          source: 'attr-block',
          fields: { title: '首层平面图', number: 'A-01' },
        },
      ],
    });
  });

  it('生成的 LISP 一次扫描实体并限制明细条数', () => {
    const code = buildAuditSnapshotCode({
      maxDimensions: 50,
      maxTexts: 60,
      maxGeometry: 70,
    });
    expect(code).toContain('(ssget "_X")');
    expect(code).toContain('(length _at:snap-dims) 50');
    expect(code).toContain('(length _at:snap-texts) 60');
    expect(code).toContain('(length _at:snap-geoms) 70');
    expect(code).toContain('ACAD_TABLE');
    expect(code).toContain('GetText');
    expect(code).toContain('LWPOLYLINE');
    expect(code).toContain('polygonsTruncated');
    expect(code).toContain('(length _at:snap-tables) 10');
    expect(code).toContain('layerItems');
    expect(code).toContain('vla-getboundingbox');
    expect(code).toContain('lineweight');
    expect(code).toContain('start_angle');
    expect(code).not.toContain('entmod');
    expect(code).not.toContain('entdel');
  });

  it('返回结构化快照：实体计数、标注、文字、几何、图框', async () => {
    const r = await drawingAuditSnapshot({
      maxDimensions: 10,
      maxTexts: 10,
      maxGeometry: 10,
    });
    expect(r.isError).toBeFalsy();
    const p = r.structuredContent;
    expect(p).toMatchObject({
      connected: true,
      dwgName: 'test.dwg',
      dwgTitle: 1,
      insunits: 4,
      entityCount: 4,
      currentLayout: 'Model',
    });
    expect(p.entityCounts).toMatchObject({ LINE: 2, DIMENSION: 1 });
    expect(p.layers).toMatchObject({ count: 2, names: ['0', 'WALL'] });
    expect(p.dimensions.total).toBe(1);
    expect(p.dimensions.items[0]).toMatchObject({
      handle: 'D1',
      measurement: 2000,
      text: '',
    });
    expect(p.texts.items[0]).toMatchObject({
      handle: 'T1',
      text: '会议室 12㎡',
      height: 3.5,
      x: 120.5,
      y: 45,
    });
    expect(p.tables.total).toBe(1);
    expect(p.tables.items[0]).toMatchObject({
      handle: 'TB1',
      layer: 'TABLE',
      rows: 3,
      cols: 4,
    });
    expect(p.tables.items[0].cells[1]).toEqual(['编号', '宽', '高', '数量']);
    expect(p.polygons.total).toBe(1);
    expect(p.polygons.truncated).toBe(false);
    expect(p.polygons.items[0]).toMatchObject({
      handle: 'P1',
      layer: 'ROOM',
      area: 25000000,
      bbox: [0, 0, 5000, 5000],
    });
    expect(p.geometry.items[0]).toMatchObject({
      handle: 'G1',
      type: 'LINE',
      value: 2000,
    });
    expect(p.inserts).toMatchObject({ total: 1, byBlock: { DOOR: 1 } });
    expect(p.inserts.items[0]).toMatchObject({
      handle: 'I1',
      name: 'DOOR',
      layer: 'DOOR',
      attributes: { 名称: '防火门', 型号: 'FM-1' },
    });
    expect(p.frames.count).toBe(1);
    expect(p.frames.frames[0].bbox).toEqual([0, 0, 841000, 594000]);
    expect(p.frames.frames[0].fields.title).toBe('首层平面图');
    expect(JSON.parse(r.content[0].text)).toEqual(p);
  });

  it('解析增强识图字段：图层明细/门窗块框与线宽/几何坐标/线宽', async () => {
    mockSendCommandWithResult.mockResolvedValueOnce(
      '((DWGNAME . "rich.dwg") (DWGPATH . "C:/rich.dwg") (INSUNITS . 4) (CURRENTLAYOUT . "Model") ' +
        '(ENTITYCOUNT . 3) (ENTITIESNIL) (LAYERCOUNT . 2) (LAYERNAMES ("0" "WALL")) ' +
        '(LAYERITEMS (((NAME . "0") (COLOR . 7) (LINETYPE . "Continuous") (OFF . nil) (FROZEN . nil) (LINEWEIGHT . -3)) ' +
        '((NAME . "WALL") (COLOR . 3) (LINETYPE . "Continuous") (OFF . T) (FROZEN . T) (LINEWEIGHT . 25)))) ' +
        '(LAYOUTS ("Model")) (BLOCKCOUNTS ((M1021 . 1))) (INSERTTOTAL . 1) ' +
        '(INSERTS (((HANDLE . "D1") (NAME . "M1021") (LAYER . "DOOR") (LINEWEIGHT . 25) (X . 1500.0) (Y . 100.0) (ROTATION . 0.5) (BBOX (1000.0 0.0 2000.0 200.0)) (ATTRIBUTES nil)))) ' +
        '(INSERTSTRUNCATED . nil) (TEXTTOTAL . 0) (TEXTS nil) (TEXTSTRUNCATED . nil) ' +
        '(TABLETOTAL . 0) (TABLES nil) (TABLESTRUNCATED . nil) ' +
        '(POLYGONTOTAL . 0) (POLYGONS nil) (POLYGONSTRUNCATED . nil) ' +
        '(DIMENSIONTOTAL . 0) (DIMENSIONS nil) (DIMENSIONSTRUNCATED . nil) ' +
        '(GEOMETRYTOTAL . 1) (GEOMETRY (((HANDLE . "L1") (LAYER . "WALL") (TYPE . "LINE") (VALUE . 6000.0) (LINEWEIGHT . 25) (X1 . 0.0) (Y1 . 0.0) (X2 . 6000.0) (Y2 . 0.0) (BBOX (0.0 0.0 6000.0 0.0))))) ' +
        '(GEOMETRYTRUNCATED . nil))',
    );
    const r = await drawingAuditSnapshot({ includeFrames: false });
    expect(r.isError).toBeFalsy();
    const p = r.structuredContent;
    expect(p.layers.items).toEqual([
      expect.objectContaining({ name: '0', color: 7, lineweight: -3, off: false, frozen: false }),
      expect.objectContaining({ name: 'WALL', color: 3, lineweight: 25, off: true, frozen: true }),
    ]);
    expect(p.inserts.items[0]).toMatchObject({
      handle: 'D1', name: 'M1021', layer: 'DOOR', lineweight: 25,
      x: 1500, y: 100, rotation: 0.5, bbox: [1000, 0, 2000, 200],
    });
    expect(p.geometry.items[0]).toMatchObject({
      handle: 'L1', type: 'LINE', value: 6000, lineweight: 25,
      x1: 0, y1: 0, x2: 6000, y2: 0, bbox: [0, 0, 6000, 0],
    });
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

  it('真实 CAD 大写 LISP 键（DWGNAME/ENTITYCOUNT/INSERTS...）也能正确映射', async () => {
    // vl-prin1-to-string 把符号输出为大写；此前直接 raw.dwgName 读取会得到空快照。
    mockSendCommandWithResult.mockResolvedValueOnce(
      '((DWGNAME . "REAL.dwg") (DWGPATH . "C:/REAL.dwg") (DWGTITLE . 1) (INSUNITS . 4) ' +
        '(CURRENTLAYOUT . "Model") (ENTITYCOUNT . 2) (ENTITYCOUNTS ((INSERT . 1) (LWPOLYLINE . 1))) ' +
        '(LAYERCOUNT . 2) (LAYERNAMES ("0" "ROOM")) (LAYOUTS ("Model")) ' +
        '(BLOCKCOUNTS ((DOOR . 1))) (INSERTTOTAL . 1) ' +
        '(INSERTS (((HANDLE . "I1") (NAME . "DOOR") (LAYER . "DOOR") (ATTRIBUTES (("名称" . "M1")))))) ' +
        '(INSERTSTRUNCATED . nil) (TEXTTOTAL . 0) (TEXTS nil) (TEXTSTRUNCATED . nil) ' +
        '(TABLETOTAL . 0) (TABLES nil) (TABLESTRUNCATED . nil) ' +
        '(POLYGONTOTAL . 1) (POLYGONS (((HANDLE . "P1") (LAYER . "ROOM") (AREA . 12.5) (BBOX (0.0 0.0 5.0 5.0))))) ' +
        '(POLYGONSTRUNCATED . nil) (DIMENSIONTOTAL . 0) (DIMENSIONS nil) (DIMENSIONSTRUNCATED . nil) ' +
        '(GEOMETRYTOTAL . 0) (GEOMETRY nil) (GEOMETRYTRUNCATED . nil))',
    );
    const r = await drawingAuditSnapshot({ includeFrames: false });
    expect(r.isError).toBeFalsy();
    const p = r.structuredContent;
    expect(p.dwgName).toBe('REAL.dwg');
    expect(p.entityCount).toBe(2);
    expect(p.entityCounts).toMatchObject({ INSERT: 1, LWPOLYLINE: 1 });
    expect(p.layers).toMatchObject({ count: 2, names: ['0', 'ROOM'] });
    expect(p.inserts.byBlock).toMatchObject({ DOOR: 1 });
    expect(p.inserts.items[0]).toMatchObject({ handle: 'I1', name: 'DOOR', layer: 'DOOR', attributes: { 名称: 'M1' } });
    expect(p.polygons.items[0]).toMatchObject({ handle: 'P1', layer: 'ROOM', area: 12.5, bbox: [0, 0, 5, 5] });
  });

  it('CAD 命令失败返回 isError', async () => {
    mockSendCommandWithResult.mockRejectedValue(new Error('No open document'));
    const r = await drawingAuditSnapshot({});
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('No open document');
  });

  it('alistToObject 处理 nil 与嵌套值', () => {
    expect(alistToObject([['a', 1], ['b', null], ['c']])).toEqual({
      a: 1,
      b: null,
      c: null,
    });
  });

  it('drawing_extract_facts 输出 atlisp.drawing-facts.v1 统一契约', async () => {
    const r = await drawingExtractFacts({ maxTexts: 10, maxTables: 5 });
    expect(r.isError).toBeFalsy();
    const f = r.structuredContent;
    expect(f.schema).toBe('atlisp.drawing-facts.v1');
    expect(f.source).toMatchObject({
      drawing: 'test.dwg',
      units: 'mm',
      cad_platform: 'AutoCAD',
      extractor: 'mcp-server:drawing_audit_snapshot',
    });
    expect(f.summary).toMatchObject({
      entity_count: 4,
      layer_count: 2,
      block_count: 1,
      frame_count: 1,
      text_count: 1,
      dimension_count: 1,
      table_count: 1,
    });
    expect(f.frames[0]).toMatchObject({
      handle: 'F1',
      name: '首层平面图',
      titleblock: { title: '首层平面图', number: 'A-01' },
    });
    expect(f.frames[0].bbox).toEqual([0, 0, 841000, 594000]);
    expect(f.layers.map((l) => l.name)).toEqual(['0', 'WALL']);
    expect(f.blocks).toEqual([
      expect.objectContaining({ name: 'DOOR', count: 1, has_attributes: true }),
    ]);
    expect(f.texts[0]).toMatchObject({
      handle: 'T1',
      layer: 'TEXT',
      content: '会议室 12㎡',
      x: 120.5,
      y: 45,
      height: 3.5,
    });
    expect(f.tables[0]).toMatchObject({ handle: 'TB1', row_count: 3, col_count: 4, source: 'ACAD_TABLE' });
    expect(f.tables[0].rows[1]).toEqual(['编号', '宽', '高', '数量']);
    expect(f.dimensions[0]).toMatchObject({ handle: 'D1', layer: 'DIM', measured: 2000, text: null });
    expect(f.entities.some((e) => e.type === 'INSERT' && e.handle === 'I1')).toBe(true);
    expect(f.entities.some((e) => e.type === 'LWPOLYLINE' && e.handle === 'P1')).toBe(true);
    expect(f.provenance).toMatchObject({ vision_used: false });
    // ROOM 图层上的闭合多段线 + bbox 内文字 → 保守推导出房间；图签缺比例/日期 → warning issue
    expect(f.rooms).toEqual([
      expect.objectContaining({
        id: 'R1',
        name: '会议室 12㎡',
        handle: 'P1',
        layer: 'ROOM',
        area: 25000000,
        bbox: [0, 0, 5000, 5000],
        confidence: 0.7,
      }),
    ]);
    expect(f.summary).toMatchObject({ room_count: 1, door_count: 1, window_count: 0, issue_count: 1 });
    expect(f.doors).toEqual([expect.objectContaining({ handle: 'I1', type: 'DOOR', layer: 'DOOR', confidence: 0.8 })]);
    expect(f.issues).toEqual([
      expect.objectContaining({
        rule_id: 'TITLEBLOCK-MISSING-FIELD',
        severity: 'warning',
        evidence: { frame_handle: 'F1', frame_name: '首层平面图', missing: ['scale', 'date'] },
      }),
    ]);
    expect(f.provenance.schema_check).toMatchObject({ valid: true, error_count: 0 });
  });
});
