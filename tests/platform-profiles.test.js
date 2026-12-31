import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PLATFORM_PROFILES, resolvePlatformProfile, listPlatformProfiles, buildPlatformAdaptation,
} from '../src/handlers/platform-profiles.js';
import { getDraftingStandards, standardsProvenance } from '../src/handlers/standards-readers.js';

const mockSendCommandWithResult = vi.fn();
const mockConnect = vi.fn();
const mockCad = {
  connected: true,
  connect: mockConnect,
  sendCommandWithResult: mockSendCommandWithResult,
  getPlatform: () => 'AutoCAD',
};
const mockGetFrames = vi.fn();
const CUSTOM_SNAPSHOT = () => `((dwgName . "spec-smoke.dwg") (dwgPath . "C:/spec-smoke.dwg") (dwgTitle . 1) (insunits . 4) (currentLayout . "Model")
  (layerDetails (((name . "0") (color . 7) (linetype . "Continuous") (lineweight_dxf . 25) (flags . 0))
                 ((name . "A-WALL") (color . 1) (linetype . "Continuous") (lineweight_dxf . 50) (flags . 0))
                 ((name . "A-AXIS") (color . 1) (linetype . "CENTER") (lineweight_dxf . 25) (flags . 0))))
  (textStyles (((name . "TITLE") (font . "黑体") (fixed_height . 7.0)) ((name . "NOTE") (font . "宋体") (fixed_height . 3.5))))
  (dimStyles (((name . "DIM-ARCH") (dimscale . 100.0) (dimasz . 2.5) (dimtxt . 2.5))))
  (ucs ((name . "") (origin (0.0 0.0 0.0)) (xdir (1.0 0.0 0.0)) (ydir (0.0 1.0 0.0)) (world . 1)))
  (entityCount . 2) (entityCounts ((INSERT . 1) (TEXT . 1)))
  (layerCount . 3) (layerNames ("0" "A-WALL" "A-AXIS")) (layouts "Model")
  (blockCounts ((*U1 . 1))) (insertTotal . 1)
  (inserts (((handle . "I1") (name . "*U1") (layer . "A-WALL") (effectiveName . "DOOR_DYN") (dynamic . 1)
             (dynamicProps (("宽度" . 900.0))) (attributes (("编号" . "M1"))))))
  (insertsTruncated . nil) (textTotal . 1)
  (texts (((handle . "T1") (layer . "A-WALL") (type . "TEXT") (text . "A") (height . 3.5) (style . "NOTE") (x . 1.0) (y . 2.0))))
  (textsTruncated . nil) (tableTotal . 0) (tables nil) (tablesTruncated . nil)
  (polygonTotal . 0) (polygons nil) (polygonsTruncated . nil)
  (dimensionTotal . 0) (dimensions nil) (dimensionsTruncated . nil)
  (geometryTotal . 0) (geometry nil) (geometryTruncated . nil))`;

vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({
  log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn(),
}));
vi.mock('../src/handlers/resource-snapshot.js', () => ({ getFrames: mockGetFrames }));

const { factsFromSnapshot, drawingExtractFacts, drawingAuditSnapshot, validateDrawingFacts } =
  await import('../src/handlers/review-handlers.js');

function makeSnapshot(overrides = {}) {
  return {
    platform: 'AutoCAD',
    insunits: 4,
    frames: {
      frames: [
        { handle: 'F1', name: '平面图', scale: '1:100', bbox: [0, 0, 100, 100], confidence: 1 },
      ],
    },
    ucs: {
      name: null,
      origin: [0, 0, 0],
      xdir: [1, 0, 0],
      ydir: [0, 1, 0],
      world_view: true,
      source: 'CAD:UCS*',
    },
    layers: {
      count: 2,
      names: ['0', 'A-WALL'],
      items: [
        { name: '0', color: 7, linetype: 'Continuous', lineweight_dxf: 25, flags: 0 },
        { name: 'A-WALL', color: 1, linetype: 'Continuous', lineweight_dxf: 50, flags: 0 },
      ],
      source: 'LAYER_TABLE',
    },
    textStyles: [{ name: 'TITLE', font: '黑体', fixed_height: 7 }],
    dimStyles: [{ name: 'DIM-ARCH', dimscale: 100, dimasz: 2.5, dimtxt: 2.5 }],
    inserts: {
      total: 1,
      items: [
        { handle: 'I1', name: '*U1', layer: 'A-WALL', effectiveName: 'DOOR_DYN', dynamic: true, dynamicProperties: { 宽度: 900 }, attributes: { 编号: 'M1' } },
      ],
    },
    ...overrides,
  };
}

describe('platform-profiles · 四平台 capability profile', () => {
  it('四个平台都有显式 profile，别名/产品串可解析', () => {
    expect(Object.keys(PLATFORM_PROFILES).sort()).toEqual(['AutoCAD', 'BricsCAD', 'GStarCAD', 'ZWCAD']);
    expect(listPlatformProfiles()).toHaveLength(4);
    expect(resolvePlatformProfile('AutoCAD 2025').canonical).toBe('AutoCAD');
    expect(resolvePlatformProfile('ZWCAD').canonical).toBe('ZWCAD');
    expect(resolvePlatformProfile('gcad').canonical).toBe('GStarCAD');
    expect(resolvePlatformProfile('BricsCAD (Windows)').canonical).toBe('BricsCAD');
    expect(resolvePlatformProfile('AutoCAD').capabilities.trustedPaths).toBe('writable');
    expect(resolvePlatformProfile('ZWCAD').capabilities.trustedPaths).toBe('absent');
    expect(resolvePlatformProfile('GStarCAD').capabilities.trustedPaths).toBe('absent');
    expect(resolvePlatformProfile('BricsCAD').capabilities.trustedPaths).toBe('readonly');
  });

  it('未知/缺失平台按通用能力输出并记录 warning/source，不臆造特性', () => {
    const unknown = resolvePlatformProfile('SomeCAD', 'input:platform');
    expect(unknown.known).toBe(false);
    expect(unknown.canonical).toBeNull();
    expect(unknown.capabilities.trustedPaths).toBe('unknown');
    expect(unknown.source).toBe('input:platform');
    const missing = resolvePlatformProfile(null);
    expect(missing.known).toBe(false);
    expect(missing.source).toBeNull();
    expect(missing.platform).toBeNull();
  });
});

describe('platform-profiles · 标准适配结果（缺标准不臆造 + 来源）', () => {
  it('同一 Spec 在四个平台输出语义一致的适配结果，平台差异只在 profile/capabilities', () => {
    const standards = getDraftingStandards();
    const results = ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD'].map((platform) => {
      const profile = resolvePlatformProfile(platform);
      const adapted = buildPlatformAdaptation({
        platform: profile,
        snapshot: makeSnapshot({ platform }),
        standards,
        standardsSource: standardsProvenance(standards),
      });
      return { platform, adapted };
    });
    for (const { platform, adapted } of results) {
      expect(adapted.platform.canonical).toBe(platform);
      expect(adapted.spec.units).toMatchObject({ insunits: 4, name: 'mm', mm_per_unit: 1, status: 'ok', source: 'CAD:INSUNITS' });
      expect(adapted.spec.scale).toMatchObject({ scale: '1:100', status: 'ok', source: 'frame:F1' });
      expect(adapted.spec.coordinate_system.entity_coordinates).toBe('WCS');
      expect(adapted.spec.coordinate_system.ucs).toMatchObject({ name: null, world_view: true });
      expect(adapted.spec.layers.items.find((l) => l.name === 'A-WALL')).toMatchObject({ color: 1, linetype: 'Continuous', lineweight_dxf: 50 });
      expect(adapted.spec.textstyles[0]).toMatchObject({ name: 'TITLE', font: '黑体', fixed_height: 7 });
      expect(adapted.spec.dimstyles[0]).toMatchObject({ name: 'DIM-ARCH', dimtxt: 2.5 });
      expect(adapted.spec.dynamic_blocks[0]).toMatchObject({
        effective_name: 'DOOR_DYN', dynamic: true, properties: { 宽度: 900 },
      });
      expect(adapted.standards).toMatchObject({
        loaded: true, source: { file: 'drafting.json', version: '1.0' },
      });
      expect(adapted.missing).toEqual([]);
      expect(adapted.warnings).toEqual([]);
    }
    const baseline = results[0].adapted;
    for (const { adapted } of results.slice(1)) {
      expect(adapted.spec).toEqual(baseline.spec);
      expect(adapted.adaptations).toEqual(baseline.adaptations);
    }
    expect(results.map((r) => r.adapted.capabilities.trustedPaths))
      .toEqual(['writable', 'absent', 'absent', 'readonly']);
  });

  it('缺标准/INSUNITS=0/缺比例/缺图层字段时保持空值并记录来源与原因', () => {
    const adapted = buildPlatformAdaptation({
      platform: 'ZWCAD',
      snapshot: makeSnapshot({
        insunits: 0,
        frames: { frames: [] },
        ucs: undefined,
        layers: {
          count: 2,
          names: ['0', 'HIDE'],
          items: [
            { name: '0', color: 7, linetype: 'Continuous', lineweight_dxf: 25 },
            { name: 'HIDE', color: 3 },
          ],
        },
        dimStyles: [{ name: 'ISO-25', dimscale: 100, dimasz: null, dimtxt: null }],
        inserts: { total: 1, items: [{ handle: 'I2', name: 'DYN', layer: 'A-WALL', dynamic: true, dynamicProperties: {} }] },
      }),
      standards: null,
    });
    expect(adapted.spec.units).toMatchObject({ insunits: 0, name: 'unitless', mm_per_unit: null, status: 'undefined', source: 'CAD:INSUNITS' });
    expect(adapted.spec.scale).toMatchObject({ scale: null, status: 'missing', source: null });
    expect(adapted.spec.coordinate_system).toMatchObject({ status: 'missing', ucs: null, source: null });
    const hide = adapted.spec.layers.items.find((l) => l.name === 'HIDE');
    expect(hide).toEqual({ name: 'HIDE', color: 3, source: 'CAD:LAYER_TABLE' });
    expect(hide).not.toHaveProperty('linetype');
    expect(hide).not.toHaveProperty('lineweight_dxf');
    expect(adapted.standards.loaded).toBe(false);
    expect(adapted.standards.missing_categories).toContain('layers');
    expect(adapted.spec.dimstyles[0]).toMatchObject({ name: 'ISO-25', dimasz: null, dimtxt: null });
    expect(adapted.spec.dynamic_blocks[0].properties).toEqual({});
    const aspects = adapted.missing.map((m) => m.aspect);
    for (const aspect of ['units', 'scale', 'ucs', 'layers', 'standards', 'dimstyles']) {
      expect(aspects).toContain(aspect);
    }
    const unitMissing = adapted.missing.find((m) => m.aspect === 'units');
    expect(unitMissing.source).toBe('CAD:INSUNITS');
    expect(unitMissing.reason).toContain('unitless');
    const missingStd = adapted.missing.find((m) => m.aspect === 'standards');
    expect(missingStd.source).toBeNull();
    const layerMissing = adapted.missing.filter((m) => m.aspect === 'layers' && m.layer === 'HIDE').map((m) => m.field);
    expect(layerMissing).toEqual(expect.arrayContaining(['linetype', 'lineweight_dxf']));
    expect(adapted.warnings.some((w) => w.aspect === 'dynamic_blocks')).toBe(true);
    expect(adapted.warnings.some((w) => w.aspect === 'platform')).toBe(false);
  });

  it('未识别平台给出 warning，标准缺少类别时记入 missing 而不补默认规则', () => {
    const partial = { name: '部分标准', version: '0.1', _source: { file: 'partial.json', version: '0.1' }, categories: { layers: { rules: [{ name: 'A-WALL' }] } } };
    const adapted = buildPlatformAdaptation({
      platform: 'SomeCAD',
      snapshot: makeSnapshot(),
      standards: partial,
    });
    expect(adapted.platform.known).toBe(false);
    expect(adapted.capabilities.trustedPaths).toBe('unknown');
    expect(adapted.warnings.some((w) => w.aspect === 'platform')).toBe(true);
    expect(adapted.standards.source).toEqual({ file: 'partial.json', version: '0.1', name: '部分标准' });
    expect(adapted.standards.categories.layers).toMatchObject({ present: true, rule_count: 1 });
    expect(adapted.standards.missing_categories).toEqual(expect.arrayContaining(['colors', 'linetypes', 'lineweights', 'textstyles', 'dimstyles']));
    expect(adapted.missing.some((m) => m.aspect === 'standards' && m.category === 'dimstyles' && m.source?.file === 'partial.json')).toBe(true);
  });
});

describe('platform-profiles · 四平台离线冒烟（review-handlers）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockGetFrames.mockResolvedValue({
      connected: true, frameCount: 1, unmatchedCount: 0,
      frames: [{ handle: 'F1', bbox: [0, 0, 100, 100], scale: 100, fields: { title: '平面图', number: 'A-01' } }],
    });
  });

  it('drawing_extract_facts 在 AutoCAD/ZWCAD/GStarCAD/BricsCAD 冒烟输出平台 profile 与适配结果', async () => {
    const platforms = ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD'];
    const specs = [];
    for (const platform of platforms) {
      mockCad.getPlatform = () => platform;
      mockSendCommandWithResult.mockResolvedValueOnce(CUSTOM_SNAPSHOT());
      const res = await drawingExtractFacts({ includeFrames: true });
      expect(res.isError).toBeFalsy();
      const facts = res.structuredContent;
      expect(facts.source.cad_platform).toBe(platform);
      expect(facts.source.cad_platform_profile).toMatchObject({
        canonical: platform, known: true, source: 'CAD:getPlatform',
      });
      const adapted = facts.standards_adaptation;
      expect(adapted.platform.canonical).toBe(platform);
      expect(adapted.standards.source).toEqual({ file: 'drafting.json', version: '1.0', name: 'CAD 制图规范' });
      expect(adapted.missing).toEqual([]);
      expect(adapted.spec.units.mm_per_unit).toBe(1);
      expect(adapted.spec.scale.scale).toBe('1:100');
      expect(adapted.spec.layers.items).toHaveLength(3);
      expect(adapted.spec.textstyles.map((s) => s.name)).toEqual(['TITLE', 'NOTE']);
      expect(adapted.spec.dimstyles[0].name).toBe('DIM-ARCH');
      expect(adapted.spec.dynamic_blocks[0]).toMatchObject({ effective_name: 'DOOR_DYN', properties: { 宽度: 900 } });
      specs.push(adapted.spec);
    }
    for (const spec of specs.slice(1)) expect(spec).toEqual(specs[0]);
  });

  it('drawing_audit_snapshot 支持 platform 覆盖并附带平台适配与来源', async () => {
    mockSendCommandWithResult.mockResolvedValueOnce(CUSTOM_SNAPSHOT());
    const res = await drawingAuditSnapshot({ includeFrames: false, platform: 'GStarCAD' });
    expect(res.isError).toBeFalsy();
    const p = res.structuredContent;
    expect(p.platform_profile).toMatchObject({ canonical: 'GStarCAD', known: true, source: 'input:platform' });
    expect(p.platform_profile.capabilities.trustedPaths).toBe('absent');
    expect(p.standards_adaptation.standards.source.file).toBe('drafting.json');
    expect(p.standards_adaptation.adaptations.find((a) => a.aspect === 'units').status).toBe('ok');
    // 未开启图框识别 → 缺比例时保持 null 并记录 missing，不补默认比例
    expect(p.standards_adaptation.spec.scale).toMatchObject({ scale: null, status: 'missing', source: null });
    expect(p.standards_adaptation.missing).toEqual([
      expect.objectContaining({ aspect: 'scale', field: 'scale', source: null }),
    ]);
  });

  it('factsFromSnapshot 对缺失平台/单位不臆造并带来源，且通过 facts schema 校验', () => {
    const facts = factsFromSnapshot({
      dwgName: 'no-platform.dwg',
      insunits: 0,
      layers: { count: 0, names: [], items: [] },
      frames: { frames: [] },
    });
    expect(facts.source.cad_platform_profile).toMatchObject({ canonical: null, known: false });
    expect(facts.source.units).toBe('unitless');
    expect(facts.source.mm_per_unit).toBeNull();
    expect(facts.source.scale).toBeNull();
    expect(facts.standards_adaptation.missing.some((m) => m.aspect === 'units' && m.source === 'CAD:INSUNITS')).toBe(true);
    expect(facts.standards_adaptation.warnings.some((w) => w.aspect === 'platform')).toBe(true);
    expect(validateDrawingFacts(facts)).toMatchObject({ valid: true, errors: [] });
  });
});
