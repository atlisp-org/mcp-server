import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSendCommandWithResult = vi.fn();
const mockConnect = vi.fn();
const mockCad = {
  connected: true,
  connect: mockConnect,
  sendCommandWithResult: mockSendCommandWithResult,
  getPlatform: () => 'AutoCAD',
};

vi.mock('../src/cad.js', () => ({ cad: mockCad }));
vi.mock('../src/logger.js', () => ({
  log: vi.fn(),
  error: vi.fn(),
  closeLog: vi.fn(),
}));
vi.mock('../src/handlers/resource-snapshot.js', () => ({
  getFrames: vi.fn().mockResolvedValue({ connected: true, frameCount: 0, frames: [] }),
}));

const {
  factsFromSnapshot,
  validateDrawingFacts,
  normalizeDrawingFacts,
} = await import('../src/handlers/review-handlers.js');
const {
  validateDesignSpec,
  designSpecValidate,
  runBasicRules,
  drawingCheckRules,
  runVerifyChecks,
  runVerifyChecksAsync,
  setScreenshotProvider,
  drawingVerify,
  diffFacts,
  drawingDiff,
  buildApplyPlan,
  designSpecApply,
  planDrawingAnnotations,
  drawingAnnotationPlan,
} = await import('../src/handlers/drawing-ai-handlers.js');

function buildSnapshot() {
  return {
    dwgName: 'sample.dwg',
    dwgPath: 'C:/sample.dwg',
    insunits: 4,
    currentLayout: 'Model',
    entityCount: 12,
    layers: { count: 5, names: ['0', 'ROOM', 'DOOR', 'WINDOW', 'AXIS'] },
    frames: {
      count: 1,
      frames: [
        {
          handle: 'F1',
          bbox: [0, 0, 420000, 297000],
          scale: 100,
          fields: { title: '首层平面图', number: 'A-01', scale: '1:100', date: '2026-12-26' },
        },
      ],
    },
    inserts: {
      total: 2,
      byBlock: { DOOR: 1, C1515: 1 },
      items: [
        { handle: 'I1', name: 'DOOR', layer: 'DOOR', attributes: { 名称: '防火门', 宽: '1000' } },
        { handle: 'I2', name: 'C1515', layer: 'WINDOW', attributes: { 宽度: '1500' } },
      ],
    },
    texts: {
      total: 3,
      items: [
        { handle: 'T1', layer: 'TEXT', type: 'TEXT', text: '会议室 12㎡', height: 3.5, x: 120, y: 45 },
        { handle: 'T2', layer: 'AXIS', type: 'TEXT', text: '1', height: 4, x: 1000, y: 0 },
        { handle: 'T3', layer: 'AXIS', type: 'TEXT', text: 'A', height: 4, x: 0, y: 2000 },
      ],
    },
    polygons: {
      total: 1,
      items: [{ handle: 'P1', layer: 'ROOM', area: 25000000, bbox: [0, 0, 5000, 5000] }],
    },
    tables: { total: 0, items: [] },
    dimensions: { total: 0, items: [] },
    geometry: { total: 1, items: [{ handle: 'G1', layer: 'WALL', type: 'LINE', value: 2000 }] },
  };
}

function baseFacts(overrides = {}) {
  const facts = {
    schema: 'atlisp.drawing-facts.v1',
    generated: '2026-12-26T00:00:00.000Z',
    source: { drawing: 'a.dwg', units: 'mm' },
    summary: {
      entity_count: 4,
      layer_count: 4,
      block_count: 1,
      frame_count: 1,
      text_count: 1,
      dimension_count: 0,
      table_count: 0,
      room_count: 0,
      door_count: 0,
      window_count: 0,
      issue_count: 0,
    },
    frames: [{ name: 'A1', handle: 'F1', bbox: [0, 0, 420, 297] }],
    layers: [
      { name: '0', count: 0 },
      { name: 'WALL', count: 2 },
      { name: 'TEXT', count: 1 },
      { name: 'DOOR', count: 1 },
    ],
    entities: [
      { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'DOOR' },
      { type: 'LWPOLYLINE', handle: 'P1', layer: 'WALL', bbox: [0, 0, 100, 100] },
      { type: 'LINE', handle: 'L1', layer: 'WALL' },
      { type: 'TEXT', handle: 'T1', layer: 'TEXT', text: '客厅' },
    ],
    blocks: [{ name: 'DOOR', count: 1 }],
    texts: [{ handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '客厅', x: 10, y: 20, height: 2.0 }],
    tables: [],
    dimensions: [],
    rooms: [],
    doors: [],
    windows: [],
    grids: [],
    issues: [],
    provenance: {},
  };
  return { ...facts, ...overrides };
}

function sampleSpec(overrides = {}) {
  const spec = {
    schema: 'atlisp.design-spec.v1',
    generated: '2026-12-26T16:00:00+08:00',
    intent: '绘制办公室平面',
    mode: 'create',
    discipline: 'arch',
    units: 'mm',
    scale: '1:100',
    sheet: { size: 'A3', orientation: 'landscape' },
    coordinate_system: { origin: [0, 0], rotation: 0 },
    layers: [
      { name: 'WALL', color: 7, linetype: 'Continuous' },
      { name: 'DOOR', color: 3 },
      { name: 'TEXT', color: 2 },
    ],
    elements: [
      { id: 'line-1', type: 'line', layer: 'WALL', geometry: { start: [0, 0], end: [6000, 0] } },
      { id: 'wall-1', type: 'wall', layer: 'WALL', geometry: { closed: true, points: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] } },
      { id: 'circle-1', type: 'circle', layer: 'WALL', geometry: { center: [100, 100], radius: 50 } },
      { id: 'poly-1', type: 'lwpolyline', layer: 'WALL', geometry: { closed: true, points: [[0, 0], [6000, 0], [6000, 4000]] } },
      { id: 'text-1', type: 'text', layer: 'TEXT', text: '办公室', geometry: { position: [1000, 1000] }, params: { height: 3.5 } },
    ],
    constraints: [{ id: 'c1', type: 'closed_boundary', target: 'wall-1' }],
    checks: [
      { id: 'k1', kind: 'layer_present', params: { name: 'WALL' }, required: true },
      { id: 'k2', kind: 'entity_count', params: { layer: 'WALL', min: 1 } },
    ],
    provenance: { generated_by: 'test' },
  };
  return { ...spec, ...overrides };
}

describe('review-handlers · factsFromSnapshot 语义推导与自检', () => {
  it('推导 rooms/doors/windows/grids 并同步 summary 计数与证据字段', () => {
    const facts = factsFromSnapshot(buildSnapshot());
    expect(facts.rooms).toHaveLength(1);
    expect(facts.rooms[0]).toMatchObject({
      id: 'R1',
      name: '会议室 12㎡',
      handle: 'P1',
      layer: 'ROOM',
      area: 25000000,
      bbox: [0, 0, 5000, 5000],
      confidence: 0.7,
    });
    expect(facts.doors).toEqual([
      expect.objectContaining({ handle: 'I1', type: 'DOOR', layer: 'DOOR', width: 1000, room: null }),
    ]);
    expect(facts.windows).toEqual([
      expect.objectContaining({ handle: 'I2', type: 'C1515', layer: 'WINDOW', width: 1500 }),
    ]);
    expect(facts.grids).toEqual([
      expect.objectContaining({ name: '1', handle: 'T2', direction: 'vertical', coordinate: 1000 }),
      expect.objectContaining({ name: 'A', handle: 'T3', direction: 'horizontal', coordinate: 2000 }),
    ]);
    expect(facts.issues).toEqual([]);
    expect(facts.summary).toMatchObject({
      room_count: 1,
      door_count: 1,
      window_count: 1,
      issue_count: 0,
      entity_count: 12,
      block_count: 2,
      frame_count: 1,
      text_count: 3,
    });
    expect(facts.layers.find((l) => l.name === 'ROOM').count).toBe(1);
    expect(validateDrawingFacts(facts).valid).toBe(true);
    expect(facts.provenance.heuristics.length).toBeGreaterThan(0);
  });

  it('图签缺字段与图层 0 图元产生带证据 issues，计数一致', () => {
    const snap = buildSnapshot();
    snap.frames.frames[0].fields = { title: '首层平面图', number: 'A-01' };
    snap.texts.items.push({ handle: 'T9', layer: '0', type: 'TEXT', text: '临时说明', height: 3, x: 1, y: 1 });
    const facts = factsFromSnapshot(snap);
    const titleIssue = facts.issues.find((i) => i.rule_id === 'TITLEBLOCK-MISSING-FIELD');
    expect(titleIssue).toMatchObject({
      severity: 'warning',
      evidence: { frame_handle: 'F1', missing: ['scale', 'date'] },
      source: 'mcp-server:drawing_extract_facts',
    });
    const zeroIssue = facts.issues.find((i) => i.rule_id === 'LAYER-ZERO-ENTITY');
    expect(zeroIssue).toMatchObject({
      severity: 'info',
      evidence: { count: 1, handles: ['T9'] },
    });
    expect(facts.summary.issue_count).toBe(facts.issues.length);
    expect(facts.summary.issue_count).toBe(2);
    expect(validateDrawingFacts(facts).valid).toBe(true);
  });

  it('保守启发式：不在房间图层/非房名文字不臆造', () => {
    const snap = buildSnapshot();
    snap.polygons.items = [
      { handle: 'P2', layer: 'WALL', area: 1000, bbox: [0, 0, 10, 10] },
      { handle: 'P3', layer: 'ROOM', area: 1000, bbox: [0, 0, 10, 10] },
    ];
    // 文字是纯数字（不当作房间名）
    snap.texts.items = [{ handle: 'T5', layer: 'TEXT', type: 'TEXT', text: '12', height: 3, x: 5, y: 5 }];
    const facts = factsFromSnapshot(snap);
    expect(facts.rooms).toHaveLength(1);
    expect(facts.rooms[0].handle).toBe('P3');
    expect(facts.rooms[0].name).toBe('ROOM-P3');
    expect(facts.rooms[0].confidence).toBe(0.5);
  });

  it('增强识图：图层明细、几何/线宽、块名模数、房间归属与图签日期校验', () => {
    const snap = buildSnapshot();
    snap.layers = {
      count: 5,
      names: ['0', 'WALL', 'ROOM', 'DOOR', 'WINDOW'],
      items: [
        { name: 'WALL', color: 7, linetype: 'Continuous', off: false, frozen: false, lineweight: 25 },
        { name: 'ROOM', color: 3, linetype: 'Continuous', off: false, frozen: false, lineweight: 18 },
      ],
    };
    snap.polygons.items = [{ handle: 'P1', layer: 'WALL', area: 24, bbox: [0, 0, 6000, 4000] }];
    snap.texts.items = [
      { handle: 'T1', layer: 'TEXT', type: 'TEXT', text: '办公室', height: 3.5, x: 2000, y: 1500 },
      { handle: 'T2', layer: 'AXIS', type: 'TEXT', text: '1', height: 4, x: 0, y: 0 },
    ];
    snap.inserts.items = [
      { handle: 'D1', name: 'M1021', layer: 'DOOR', attributes: {}, bbox: [1000, 0, 2000, 200] },
      { handle: 'W1', name: 'C1515', layer: 'WINDOW', attributes: {}, bbox: [3500, 0, 5000, 0] },
    ];
    snap.geometry = {
      total: 2,
      items: [
        { handle: 'L1', layer: 'WALL', type: 'LINE', value: 6000, x1: 0, y1: 0, x2: 6000, y2: 0, bbox: [0, 0, 6000, 0], lineweight: 25 },
        { handle: 'C1', layer: 'WALL', type: 'CIRCLE', value: 400, x: 100, y: 100, radius: 200, bbox: [-100, -100, 300, 300], lineweight: 25 },
      ],
    };
    snap.frames.frames[0].fields = { title: '首层平面图', number: 'A-01', scale: '1:100', date: '2026-13-40' };
    const facts = factsFromSnapshot(snap);
    expect(facts.layers.find((l) => l.name === 'WALL')).toMatchObject({ color: 7, lineweight: 25 });
    expect(facts.rooms).toHaveLength(1);
    expect(facts.rooms[0]).toMatchObject({ name: '办公室', layer: 'WALL' });
    expect(facts.rooms[0].confidence).toBeLessThan(0.9);
    expect(facts.doors).toEqual([
      expect.objectContaining({ handle: 'D1', width: 1000, width_source: 'block_name', room: '办公室', bbox: [1000, 0, 2000, 200] }),
    ]);
    expect(facts.windows[0]).toMatchObject({ width: 1500, width_source: 'block_name', room: '办公室' });
    const line = facts.entities.find((e) => e.handle === 'L1');
    expect(line).toMatchObject({ bbox: [0, 0, 6000, 0], lineweight: 25, geometry: { x1: 0, y1: 0, x2: 6000, y2: 0 } });
    const circle = facts.entities.find((e) => e.handle === 'C1');
    expect(circle.geometry).toMatchObject({ x: 100, y: 100, radius: 200 });
    expect(facts.issues.find((i) => i.rule_id === 'GOV-TITLE-DATE')).toMatchObject({
      severity: 'warning',
      evidence: expect.objectContaining({ value: '2026-13-40' }),
    });
    expect(validateDrawingFacts(facts).valid).toBe(true);
  });

  it('空/异常 snapshot 安全处理且输出契约合规', () => {
    for (const input of [{}, null, undefined, 'bad', [], { layers: 'x', texts: { items: 'x' }, polygons: { items: [null, 'x'] } }]) {
      const facts = factsFromSnapshot(input);
      expect(facts.schema).toBe('atlisp.drawing-facts.v1');
      expect(facts.rooms).toEqual([]);
      expect(facts.doors).toEqual([]);
      expect(facts.windows).toEqual([]);
      expect(facts.grids).toEqual([]);
      expect(facts.issues).toEqual([]);
      expect(facts.summary.room_count).toBe(0);
      expect(validateDrawingFacts(facts).valid, JSON.stringify(validateDrawingFacts(facts).errors)).toBe(true);
    }
  });

  it('validateDrawingFacts 检出必填/枚举/计数不一致', () => {
    const facts = baseFacts();
    facts.issues = [{ rule_id: 'X', severity: 'fatal', message: 'bad' }];
    facts.summary.issue_count = 0;
    facts.rooms = [{ name: 'r' }, { name: 'r2', confidence: 2 }];
    facts.summary.room_count = 1;
    const r = validateDrawingFacts(facts);
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => e.path)).toEqual(
      expect.arrayContaining(['issues[0].severity', 'summary.issue_count', 'summary.room_count', 'rooms[1].confidence']),
    );
  });

  it('normalizeDrawingFacts 修正计数/枚举后通过自检', () => {
    const facts = baseFacts();
    facts.issues = [{ rule_id: 'X', severity: 'fatal', message: 'bad', confidence: 9 }];
    facts.summary.issue_count = 0;
    delete facts.summary.room_count;
    const normalized = normalizeDrawingFacts(facts);
    expect(normalized.issues[0].severity).toBe('warning');
    expect(normalized.issues[0].confidence).toBe(1);
    expect(normalized.summary.issue_count).toBe(1);
    expect(normalized.summary.room_count).toBe(0);
    expect(validateDrawingFacts(normalized).valid).toBe(true);
  });
});

describe('drawing-ai · design_spec_validate', () => {
  it('合法 spec 通过校验且无 errors', () => {
    const r = validateDesignSpec(sampleSpec());
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('handler 返回 {valid, errors, warnings}', async () => {
    const res = await designSpecValidate({ spec: sampleSpec() });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ valid: true, errors: [], warnings: [] });
    expect(JSON.parse(res.content[0].text).valid).toBe(true);
  });

  it('校验必填/枚举/类型/图层引用/element id 唯一/constraints target/checks kind', () => {
    const bad = sampleSpec({
      schema: 'wrong',
      mode: 'draw',
      generated: '',
      sheet: { size: '', orientation: 'diagonal' },
      layers: [{ name: 'WALL' }, { name: 'WALL' }, { name: '' }],
      elements: [
        { id: 'dup', type: 'line', layer: 'UNDECLARED' },
        { id: 'dup', type: '' , geometry: 'x' },
      ],
      constraints: [
        { id: 'c1', type: 'closed_boundary', target: 'missing-id' },
        { id: 'c1', type: '', target: ['also-missing'] },
      ],
      checks: [
        { kind: '' },
        { kind: 'unknown_kind' },
        { kind: 'entity_count', params: { min: 'x' } },
        { kind: 'bbox_inside', params: { bbox: [1, 2, 3] } },
      ],
    });
    const r = validateDesignSpec(bad);
    expect(r.valid).toBe(false);
    const codes = r.errors.map((e) => e.code);
    expect(codes).toEqual(expect.arrayContaining([
      'E_SCHEMA', 'E_ENUM', 'E_REQUIRED', 'E_DUPLICATE_LAYER', 'E_DUPLICATE_ID',
      'E_CONSTRAINT_TARGET', 'E_TYPE',
    ]));
    const warnCodes = r.warnings.map((w) => w.code);
    expect(warnCodes).toEqual(expect.arrayContaining(['W_LAYER_UNDECLARED', 'W_CHECK_UNKNOWN_KIND']));
    expect(r.errors.some((e) => e.path === 'elements[1].type')).toBe(true);
    expect(r.warnings.some((w) => w.path === 'elements[0].layer')).toBe(true);
  });

  it('非对象 spec 返回明确错误', async () => {
    const res = await designSpecValidate({ spec: 'not-a-spec' });
    expect(res.structuredContent.valid).toBe(false);
    expect(res.structuredContent.errors[0]).toMatchObject({ path: '$', code: 'E_TYPE' });
  });
});

describe('drawing-ai · drawing_verify', () => {
  it('各检查类型通过时 ok=true 并带 evidence', async () => {
    const facts = baseFacts();
    const res = await drawingVerify({
      facts,
      checks: [
        { id: 'c1', kind: 'entity_count', params: { type: 'INSERT', layer: 'DOOR', min: 1, max: 1 } },
        { id: 'c1b', kind: 'entity_count', params: { count: 4 } },
        { id: 'c2', kind: 'layer_present', params: { name: 'wall' } },
        { id: 'c2b', kind: 'layer_present', params: { names: ['WALL', 'TEXT'] } },
        { id: 'c3', kind: 'text_present', params: { contains: '客' } },
        { id: 'c3b', kind: 'text_present', params: { text: '客厅', layer: 'TEXT' } },
        { id: 'c4', kind: 'element_exists', params: { block: 'DOOR' } },
        { id: 'c5', kind: 'bbox_inside', params: { bbox: [10, 10, 100, 100] } },
        { id: 'c6', kind: 'rule_set', params: { minTextHeight: 1.0 } },
      ],
    });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.facts_source).toBe('provided');
    expect(sc.total).toBe(9);
    expect(sc.passed).toBe(9);
    expect(sc.failed).toBe(0);
    const byId = Object.fromEntries(sc.checks.map((c) => [c.id, c]));
    expect(byId.c1.evidence).toMatchObject({ actual: 1, min: 1, max: 1 });
    expect(byId.c2.evidence.present).toEqual(['wall']);
    expect(byId.c3.evidence.matched_count).toBe(1);
    expect(byId.c4.evidence.handles).toEqual(['I1']);
    expect(byId.c5.evidence.container).toEqual([0, 0, 420, 297]);
    expect(byId.c6.status).toBe('pass');
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();
  });

  it('失败/不支持检查返回 pass=false 且 ok=false', async () => {
    const facts = baseFacts();
    const res = await drawingVerify({
      facts,
      checks: [
        { id: 'f1', kind: 'entity_count', params: { type: 'INSERT', min: 5 } },
        { id: 'f2', kind: 'layer_present', params: { name: 'NOPE' } },
        { id: 'f3', kind: 'text_present', params: { contains: '不存在' } },
        { id: 'f4', kind: 'element_exists', params: { handle: 'ZZZ' } },
        { id: 'f5', kind: 'bbox_inside', params: { bbox: [10, 10, 100, 100], container: [0, 0, 50, 50] } },
        { id: 'f6', kind: 'screenshot', params: { prompt: 'x' } },
        { id: 'f7', kind: 'mystery_kind' },
      ],
    });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(false);
    expect(sc.failed).toBe(7);
    expect(sc.passed).toBe(0);
    const screenshotCheck = sc.checks.find((c) => c.id === 'f6');
    expect(screenshotCheck.status).toBe('unsupported');
    expect(screenshotCheck).toMatchObject({
      pass: false,
      degraded: true,
      reason: 'VISUAL_PROVIDER_UNAVAILABLE',
      advisory: true,
    });
    expect(sc.checks.find((c) => c.id === 'f7').status).toBe('unsupported');
    expect(sc.checks.find((c) => c.id === 'f1').evidence).toMatchObject({ actual: 1, min: 5 });
    expect(sc.checks.find((c) => c.id === 'f5').pass).toBe(false);
  });

  it('checks 为空返回结构化错误', async () => {
    const res = await drawingVerify({ checks: [], facts: baseFacts() });
    expect(res.isError).toBe(true);
    expect(res.structuredContent.error.code).toBe('INVALID_ARGS');
  });

  it('facts schema 不匹配返回结构化错误', async () => {
    const res = await drawingVerify({ checks: [{ kind: 'layer_present', params: { name: 'WALL' } }], facts: { schema: 'other' } });
    expect(res.isError).toBe(true);
    expect(res.structuredContent.error.code).toBe('FACTS_UNAVAILABLE');
  });

  it('runVerifyChecks 可脱离 handler 直接使用', () => {
    const r = runVerifyChecks(baseFacts(), [{ kind: 'layer_present', params: { name: 'WALL' } }]);
    expect(r.ok).toBe(true);
    expect(r.checks[0].pass).toBe(true);
  });

  it('screenshot 通过可注入视觉提供方执行，返回 advisory 证据', async () => {
    const facts = baseFacts();
    const visualProvider = vi.fn(async (ctx) => {
      expect(ctx.kind).toBe('screenshot');
      expect(ctx.prompt).toBe('确认图签完整');
      expect(ctx.facts).toBe(facts);
      return {
        pass: true,
        message: '图签标题与图号清晰可见',
        confidence: 0.92,
        evidence: { observation: '图签区域无遮挡', region: [0, 0, 420, 40] },
      };
    });
    const res = await drawingVerify({
      facts,
      checks: [
        { id: 's1', kind: 'screenshot', params: { prompt: '确认图签完整' } },
        { id: 'd1', kind: 'layer_present', params: { name: 'WALL' } },
      ],
      visualProvider,
    });
    expect(visualProvider).toHaveBeenCalledTimes(1);
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.passed).toBe(2);
    const shot = sc.checks.find((c) => c.id === 's1');
    expect(shot).toMatchObject({
      pass: true,
      status: 'pass',
      degraded: false,
      advisory: true,
      message: '图签标题与图号清晰可见',
      evidence: {
        kind: 'screenshot',
        provider: 'visual-provider',
        prompt: '确认图签完整',
        advisory: true,
        deterministic: false,
        observation: '图签区域无遮挡',
        region: [0, 0, 420, 40],
        confidence: 0.92,
      },
    });
    expect(sc.checks.find((c) => c.id === 'd1').status).toBe('pass');
  });

  it('screenshot 无视觉提供方时明确降级 unsupported，deterministic 检查仍正常', async () => {
    const res = await drawingVerify({
      facts: baseFacts(),
      checks: [
        { id: 's1', kind: 'screenshot', params: { prompt: '检查整体布局' } },
        { id: 'd1', kind: 'entity_count', params: { count: 4 } },
      ],
    });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(false);
    expect(sc.passed).toBe(1);
    expect(sc.failed).toBe(1);
    const shot = sc.checks.find((c) => c.id === 's1');
    expect(shot).toMatchObject({
      pass: false,
      status: 'unsupported',
      degraded: true,
      reason: 'VISUAL_PROVIDER_UNAVAILABLE',
      advisory: true,
    });
    expect(shot.evidence).toMatchObject({ kind: 'screenshot', prompt: '检查整体布局', provider: null });
    expect(sc.checks.find((c) => c.id === 'd1').status).toBe('pass');
  });

  it('视觉提供方异常/不确定时结构化降级，不抛出异常', async () => {
    const throwing = await drawingVerify({
      facts: baseFacts(),
      checks: [{ id: 's1', kind: 'screenshot', params: { prompt: 'x' } }],
      visualProvider: async () => { throw new Error('VLM offline'); },
    });
    const t = throwing.structuredContent.checks[0];
    expect(throwing.isError).toBeFalsy();
    expect(t).toMatchObject({
      pass: false,
      status: 'error',
      degraded: true,
      reason: 'VISUAL_PROVIDER_ERROR',
    });
    expect(t.message).toContain('VLM offline');

    const uncertain = await drawingVerify({
      facts: baseFacts(),
      checks: [{ id: 's2', kind: 'screenshot', params: { prompt: 'x' } }],
      visualProvider: { name: 'mock-vlm', inspect: async () => ({ verdict: 'uncertain', message: '分辨率不足' }) },
    });
    const u = uncertain.structuredContent.checks[0];
    expect(u).toMatchObject({
      pass: false,
      status: 'unsupported',
      degraded: true,
      reason: 'VISUAL_PROVIDER_UNCERTAIN',
      evidence: { provider: 'mock-vlm' },
    });
  });

  it('视觉通过不能覆盖确定性检查失败（确定性优先）', async () => {
    const res = await drawingVerify({
      facts: baseFacts(),
      checks: [
        { id: 'd1', kind: 'layer_present', params: { name: 'MISSING_LAYER' } },
        { id: 's1', kind: 'screenshot', params: { prompt: '看起来正确' } },
      ],
      visualProvider: { inspect: () => ({ pass: true, message: '视觉上没问题', evidence: { note: 'ok' } }) },
    });
    const sc = res.structuredContent;
    expect(sc.checks.find((c) => c.id === 's1').status).toBe('pass');
    expect(sc.checks.find((c) => c.id === 'd1').status).toBe('fail');
    expect(sc.ok).toBe(false);
  });

  it('setScreenshotProvider 注入全局视觉提供方，异步同步入口行为明确', async () => {
    const provider = vi.fn(async () => ({ pass: true, message: 'ok', evidence: { ok: true } }));
    try {
      setScreenshotProvider(provider);
      const asyncResult = await runVerifyChecksAsync(
        baseFacts(),
        [{ kind: 'screenshot', params: { prompt: 'p' } }],
      );
      expect(asyncResult.checks[0].status).toBe('pass');
      const syncResult = runVerifyChecks(baseFacts(), [{ kind: 'screenshot', params: { prompt: 'p' } }]);
      expect(syncResult.checks[0]).toMatchObject({
        status: 'unsupported',
        degraded: true,
        reason: 'VISUAL_PROVIDER_ASYNC_REQUIRED',
      });
    } finally {
      setScreenshotProvider(null);
    }
  });

  it('语义复核与证据覆盖检查通过：review_items 阈值、source_handles/provenance 覆盖率、最低置信度（无需视觉提供方）', async () => {
    vi.clearAllMocks();
    const facts = baseFacts({
      rooms: [{
        id: 'R1',
        name: '会议室',
        handle: 'P1',
        source_handles: ['P1', 'T1'],
        confidence: 0.9,
        provenance: { source: 'polygon', text_handles: ['T1'] },
      }],
      doors: [{ type: 'DOOR', handle: 'I1', source_handles: ['I1'], confidence: 0.8 }],
      windows: [],
      grids: [{ name: '1', handle: 'T2', confidence: 0.75 }],
      review_items: [
        { kind: 'LOW_CONFIDENCE', handle: 'I1', severity: 'info', message: '可复核' },
      ],
    });
    const res = await drawingVerify({
      facts,
      checks: [
        { id: 'rv', kind: 'review_items', params: { max: 1, severity: 'warning' } },
        { id: 'rv2', kind: 'review_items', params: { max: 1 } },
        { id: 'ec', kind: 'evidence_coverage', params: { minCoverage: 1 } },
        { id: 'cf', kind: 'confidence_min', params: { minConfidence: 0.7 } },
      ],
    });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.passed).toBe(4);
    const byId = Object.fromEntries(sc.checks.map((c) => [c.id, c]));
    expect(byId.rv.evidence).toMatchObject({
      source: 'review_items', total_count: 1, count: 0, max: 1, severity_min: 'warning',
    });
    expect(byId.rv2.evidence).toMatchObject({ count: 1, max: 1 });
    expect(byId.ec.evidence).toMatchObject({
      coverage: 1,
      total_objects: 3,
      covered_objects: 3,
      source_handles_count: 2,
      provenance_count: 1,
      legacy_handle_only_count: 1,
    });
    expect(byId.cf.evidence).toMatchObject({
      threshold: 0.7,
      min_confidence: 0.75,
      low_confidence_count: 0,
      missing_confidence_count: 0,
      scored_objects: 3,
    });
    expect(byId.cf.evidence.average_confidence).toBeCloseTo(0.8167, 3);
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();
  });

  it('语义复核与证据覆盖检查失败：超阈值/缺来源/低置信返回 evidence 与建议', async () => {
    const facts = baseFacts({
      rooms: [{ id: 'R1', name: '未命名房间', handle: '', confidence: 0.4 }],
      doors: [{ type: 'DOOR', handle: 'I1', confidence: 0.9 }],
      windows: [],
      grids: [],
      review_items: [
        { kind: 'LOW_CONFIDENCE', handle: 'R1', severity: 'warning', message: '置信度低', suggestion: '人工确认房间名' },
        { kind: 'ROOM_UNNAMED', handle: 'R1', severity: 'error', message: '房间缺名', confidence: 0.5 },
      ],
    });
    const res = await drawingVerify({
      facts,
      checks: [
        { id: 'rv', kind: 'review_items', params: { max: 0 } },
        { id: 'rv-sev', kind: 'review_items', params: { max: 0, severity: 'error', kinds: ['ROOM_UNNAMED'] } },
        { id: 'ec', kind: 'evidence_coverage', params: { minCoverage: 1 } },
        { id: 'cf', kind: 'confidence_min', params: { minConfidence: 0.7 } },
      ],
    });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(false);
    expect(sc.failed).toBe(4);
    const byId = Object.fromEntries(sc.checks.map((c) => [c.id, c]));
    expect(byId.rv).toMatchObject({ pass: false, status: 'fail' });
    expect(byId.rv.evidence).toMatchObject({ count: 2, max: 0 });
    expect(byId.rv.evidence.items).toHaveLength(2);
    expect(byId.rv.evidence.suggestions).toEqual(expect.arrayContaining(['人工确认房间名']));
    expect(byId.rv.suggestion).toBeTruthy();
    expect(byId['rv-sev'].evidence).toMatchObject({ count: 1, severity_min: 'error', kinds: ['room_unnamed'] });

    expect(byId.ec.pass).toBe(false);
    expect(byId.ec.evidence).toMatchObject({
      coverage: 0.5, total_objects: 2, covered_objects: 1, missing_count: 1,
    });
    expect(byId.ec.evidence.missing[0]).toMatchObject({ collection: 'rooms', index: 0, reason: 'MISSING_PROVENANCE' });
    expect(byId.ec.evidence.by_type.rooms).toMatchObject({ total: 1, covered: 0, coverage: 0 });
    expect(byId.ec.suggestion).toContain('source_handles');

    expect(byId.cf.pass).toBe(false);
    expect(byId.cf.evidence).toMatchObject({
      threshold: 0.7, min_confidence: 0.4, low_confidence_count: 1, scored_objects: 2,
    });
    expect(byId.cf.evidence.low[0]).toMatchObject({ collection: 'rooms', index: 0, confidence: 0.4 });
    expect(byId.cf.suggestion).toContain('低置信');
  });

  it('语义复核缺字段与非法参数结构化失败：缺 review_items/缺语义数组/缺 confidence/参数越界', async () => {
    const noReviewList = baseFacts({
      rooms: [{ id: 'R1', name: '会议室', handle: 'P1', confidence: 0.9 }],
    });
    delete noReviewList.issues;
    let res = await drawingVerify({
      facts: noReviewList,
      checks: [{ id: 'rv', kind: 'review_items', params: { max: 0 } }],
    });
    expect(res.structuredContent.checks[0]).toMatchObject({ pass: false, status: 'fail' });
    expect(res.structuredContent.checks[0].evidence).toMatchObject({ missing_field: true, max: 0 });
    expect(res.structuredContent.checks[0].message).toContain('缺少 facts.review_items');

    const noSemantics = baseFacts();
    for (const k of ['rooms', 'doors', 'windows', 'grids']) delete noSemantics[k];
    res = await drawingVerify({
      facts: noSemantics,
      checks: [
        { id: 'ec', kind: 'evidence_coverage' },
        { id: 'cf', kind: 'confidence_min' },
      ],
    });
    const sc = res.structuredContent;
    expect(sc.checks.find((c) => c.id === 'ec').evidence).toMatchObject({ missing_field: true, total_objects: 0 });
    expect(sc.checks.find((c) => c.id === 'cf').evidence).toMatchObject({ missing_field: true, total_objects: 0 });

    const missingConfidence = baseFacts({
      rooms: [{ id: 'R1', name: '会议室', handle: 'P1' }],
    });
    res = await drawingVerify({
      facts: missingConfidence,
      checks: [
        { id: 'strict', kind: 'confidence_min', params: { minConfidence: 0.5 } },
        { id: 'relaxed', kind: 'confidence_min', params: { minConfidence: 0.5, allowMissing: true } },
      ],
    });
    const strict = res.structuredContent.checks.find((c) => c.id === 'strict');
    expect(strict.pass).toBe(false);
    expect(strict.evidence).toMatchObject({ missing_confidence_count: 1, scored_objects: 0, min_confidence: null });
    expect(strict.evidence.missing[0]).toMatchObject({ reason: 'MISSING_CONFIDENCE', collection: 'rooms' });
    expect(res.structuredContent.checks.find((c) => c.id === 'relaxed').pass).toBe(true);

    const invalid = await drawingVerify({
      facts: baseFacts(),
      checks: [
        { id: 'i1', kind: 'review_items', params: { max: -1 } },
        { id: 'i2', kind: 'review_items', params: { severity: 'fatal' } },
        { id: 'i3', kind: 'evidence_coverage', params: { minCoverage: 2 } },
        { id: 'i4', kind: 'evidence_coverage', params: { types: ['bogus'] } },
        { id: 'i5', kind: 'confidence_min', params: { minConfidence: 1.5 } },
      ],
    });
    for (const c of invalid.structuredContent.checks) {
      expect(c).toMatchObject({ pass: false, status: 'fail' });
      expect(c.evidence.error).toBe('INVALID_PARAM');
      expect(c.suggestion).toBeTruthy();
    }
  });

  it('旧 facts 兼容：无 review_items/source_handles 时回退 issues 与 handle，不报错且返回 legacy 证据', async () => {
    const legacy = baseFacts({
      issues: [],
      rooms: [{ id: 'R1', name: '会议室', handle: 'P1', confidence: 0.8 }],
      doors: [{ type: 'DOOR', handle: 'I1', confidence: 0.75 }],
      windows: [],
      grids: [],
    });
    delete legacy.review_items;
    const res = await drawingVerify({
      facts: legacy,
      checks: [
        { id: 'rv', kind: 'review_items', params: { max: 0 } },
        { id: 'ec', kind: 'evidence_coverage', params: { minCoverage: 1 } },
        { id: 'cf', kind: 'confidence_min', params: { minConfidence: 0.7 } },
      ],
    });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    const byId = Object.fromEntries(sc.checks.map((c) => [c.id, c]));
    expect(byId.rv.evidence).toMatchObject({ source: 'issues', legacy_fallback: true, count: 0 });
    expect(byId.ec.evidence).toMatchObject({
      coverage: 1, total_objects: 2, covered_objects: 2, legacy_handle_only_count: 2,
    });
    expect(byId.cf.evidence).toMatchObject({ threshold: 0.7, min_confidence: 0.75 });

    const legacyWithIssues = baseFacts({
      issues: [{ rule_id: 'TITLEBLOCK-MISSING-FIELD', severity: 'warning', message: '图签缺字段' }],
    });
    const failed = await drawingVerify({
      facts: legacyWithIssues,
      checks: [{ id: 'rv', kind: 'review_items', params: { max: 0 } }],
    });
    expect(failed.structuredContent.checks[0]).toMatchObject({ pass: false });
    expect(failed.structuredContent.checks[0].evidence).toMatchObject({
      source: 'issues', legacy_fallback: true, count: 1,
    });
  });

  it('validateDesignSpec 接受新检查类型并校验参数范围', () => {
    const ok = validateDesignSpec(sampleSpec({
      checks: [
        { kind: 'review_items', params: { max: 1, maxCount: 2, severity: 'warning', kinds: ['LOW_CONFIDENCE'] } },
        { kind: 'evidence_coverage', params: { minCoverage: 0.8, types: ['rooms', 'doors'] } },
        { kind: 'confidence_min', params: { minConfidence: 0.7, types: ['rooms'], allowMissing: true } },
      ],
    }));
    expect(ok.valid).toBe(true);
    expect(ok.warnings.some((w) => w.code === 'W_CHECK_UNKNOWN_KIND')).toBe(false);

    const bad = validateDesignSpec(sampleSpec({
      checks: [
        { kind: 'review_items', params: { max: -1, severity: 'fatal', kinds: 'LOW' } },
        { kind: 'evidence_coverage', params: { minCoverage: 2, types: ['bogus'] } },
        { kind: 'confidence_min', params: { minConfidence: 2, allowMissing: 'yes' } },
      ],
    }));
    expect(bad.valid).toBe(false);
    const paths = bad.errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining([
      'checks[0].params.max',
      'checks[0].params.severity',
      'checks[0].params.kinds',
      'checks[1].params.minCoverage',
      'checks[1].params.types',
      'checks[2].params.minConfidence',
      'checks[2].params.allowMissing',
    ]));
  });
});

describe('drawing-ai · drawing_diff', () => {
  it('输出 summary/layers/entities/texts/blocks/issues 的 added/removed/changed', () => {
    const from = baseFacts();
    const to = baseFacts({
      generated: '2026-12-27T00:00:00.000Z',
      summary: { ...baseFacts().summary, entity_count: 5, issue_count: 1 },
      layers: [
        { name: '0', count: 0 },
        { name: 'WALL', count: 3 },
        { name: 'DOOR', count: 1 },
        { name: 'DIM', count: 1 },
      ],
      entities: [
        { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'DOOR' },
        { type: 'LWPOLYLINE', handle: 'P1', layer: 'WALL', bbox: [0, 0, 100, 100] },
        { type: 'LINE', handle: 'L1', layer: 'WALL' },
        { type: 'LINE', handle: 'L2', layer: 'DIM' },
      ],
      blocks: [{ name: 'DOOR', count: 2 }, { name: 'WIN', count: 1 }],
      texts: [{ handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '客厅（改）', x: 10, y: 20, height: 2.0 }],
      issues: [{ rule_id: 'R1', severity: 'warning', message: 'm' }],
    });
    const diff = diffFacts(from, to);
    expect(diff.identical).toBe(false);
    expect(diff.summary.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'entity_count', from: 4, to: 5, delta: 1 }),
      expect.objectContaining({ key: 'issue_count', from: 0, to: 1, delta: 1 }),
    ]));
    expect(diff.layers.counts).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(diff.layers.added[0].key).toBe('DIM');
    expect(diff.layers.removed[0].key).toBe('TEXT');
    expect(diff.layers.changed.find((c) => c.key === 'WALL').changes.count).toEqual({ from: 2, to: 3 });
    expect(diff.entities.counts).toEqual({ added: 1, removed: 1, changed: 0 });
    expect(diff.texts.counts).toEqual({ added: 0, removed: 0, changed: 1 });
    expect(diff.blocks.counts).toEqual({ added: 1, removed: 0, changed: 1 });
    expect(diff.issues.counts).toEqual({ added: 1, removed: 0, changed: 0 });
  });

  it('相同 facts 输出 identical=true', () => {
    const f = baseFacts();
    const diff = diffFacts(f, JSON.parse(JSON.stringify(f)));
    expect(diff.identical).toBe(true);
    expect(diff.total_changes).toBe(0);
    expect(diff.entities.counts).toEqual({ added: 0, removed: 0, changed: 0 });
  });

  it('handler 校验参数与 schema', async () => {
    const ok = await drawingDiff({ from: baseFacts(), to: baseFacts() });
    expect(ok.structuredContent.ok).toBe(true);
    expect(ok.structuredContent.identical).toBe(true);
    const bad = await drawingDiff({ from: baseFacts(), to: null });
    expect(bad.isError).toBe(true);
    expect(bad.structuredContent.error.code).toBe('INVALID_ARGS');
    const badSchema = await drawingDiff({ from: baseFacts(), to: { schema: 'x' } });
    expect(badSchema.isError).toBe(true);
  });
});

describe('drawing-ai · drawing_diff 语义增强与噪声过滤', () => {
  const line = (handle, layer, x1, y1, x2, y2) => ({
    type: 'LINE', handle, layer,
    bbox: [x1, y1, x2, y2],
    geometry: { x1, y1, x2, y2 },
  });

  it('输出文本/属性/几何增删改与移动清单及计数', () => {
    const from = baseFacts({
      entities: [
        line('L1', 'WALL', 0, 0, 10, 0),
        line('L2', 'WALL', 0, 10, 10, 10),
        { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'DOOR', attribs: { 编号: 'M1', 状态: '旧' } },
        { type: 'TEXT', handle: 'T1', layer: 'TEXT', text: '客厅' },
      ],
      texts: [{ handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '客厅', x: 10, y: 20, height: 2.0 }],
    });
    const to = baseFacts({
      entities: [
        line('L1', 'WALL', 5, 5, 15, 5),
        line('L3', 'WALL', 20, 20, 30, 20),
        { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'DOOR', attribs: { 编号: 'M2', 新增: 'x' } },
        { type: 'TEXT', handle: 'T1', layer: 'TEXT', text: '客厅改' },
      ],
      texts: [{ handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '客厅改', x: 30, y: 20, height: 2.0 }],
    });
    const diff = diffFacts(from, to);
    expect(diff.identical).toBe(false);
    expect(diff.texts.changed.find((c) => c.key === 'handle:T1').changes.content).toEqual({ from: '客厅', to: '客厅改' });
    expect(diff.texts.moved).toHaveLength(1);
    expect(diff.texts.moved[0]).toMatchObject({ key: 'handle:T1', from: [10, 20], to: [30, 20], dx: 20, dy: 0 });
    expect(diff.texts.moved_count).toBe(1);

    expect(diff.attributes.changed).toEqual(expect.arrayContaining([
      expect.objectContaining({ handle: 'I1', tag: '编号', from: 'M1', to: 'M2' }),
    ]));
    expect(diff.attributes.added).toEqual(expect.arrayContaining([
      expect.objectContaining({ handle: 'I1', tag: '新增', value: 'x' }),
    ]));
    expect(diff.attributes.removed).toEqual(expect.arrayContaining([
      expect.objectContaining({ handle: 'I1', tag: '状态', value: '旧' }),
    ]));
    expect(diff.attributes.counts).toEqual({ added: 1, removed: 1, changed: 1 });

    expect(diff.geometry.moved).toHaveLength(1);
    expect(diff.geometry.moved[0]).toMatchObject({ handle: 'L1', dx: 5, dy: 5, from: [0, 0, 10, 0], to: [5, 5, 15, 5] });
    expect(diff.geometry.added).toEqual(expect.arrayContaining([expect.objectContaining({ handle: 'L3' })]));
    expect(diff.geometry.removed).toEqual(expect.arrayContaining([expect.objectContaining({ handle: 'L2' })]));
    expect(diff.geometry.counts).toEqual({ added: 1, removed: 1, changed: 0, moved: 1 });
    expect(diff.moved.counts).toEqual({ entities: 1, texts: 1, total: 2 });
  });

  it('几何形状变化归入 geometry.changed 而非 moved', () => {
    const from = baseFacts({ entities: [line('L1', 'WALL', 0, 0, 10, 0)], texts: [] });
    const to = baseFacts({ entities: [line('L1', 'WALL', 0, 0, 20, 0)], texts: [] });
    const diff = diffFacts(from, to);
    expect(diff.geometry.moved).toHaveLength(0);
    expect(diff.geometry.changed).toHaveLength(1);
    expect(diff.geometry.counts).toEqual({ added: 0, removed: 0, changed: 1, moved: 0 });
  });

  it('句柄重排、视口与匿名块噪声默认忽略', () => {
    const from = baseFacts({
      entities: [
        { type: 'LINE', handle: 'OLD1', layer: 'WALL', bbox: [0, 0, 10, 0], geometry: { x1: 0, y1: 0, x2: 10, y2: 0 } },
        { type: 'VIEWPORT', handle: 'V1', layer: '0' },
        { type: 'INSERT', handle: 'A1', layer: '0', block: '*U1' },
      ],
      blocks: [{ name: '*U1', count: 1 }, { name: 'DOOR', count: 1 }],
      texts: [],
    });
    const to = baseFacts({
      entities: [
        { type: 'LINE', handle: 'NEW9', layer: 'WALL', bbox: [0, 0, 10, 0], geometry: { x1: 0, y1: 0, x2: 10, y2: 0 } },
        { type: 'VIEWPORT', handle: 'V2', layer: '0' },
        { type: 'INSERT', handle: 'A2', layer: '0', block: '*U2' },
      ],
      blocks: [{ name: '*U2', count: 1 }, { name: 'DOOR', count: 1 }],
      texts: [],
    });
    const diff = diffFacts(from, to);
    expect(diff.identical).toBe(true);
    expect(diff.entities.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(diff.blocks.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(diff.noise.ignored.entities).toBeGreaterThan(0);
    expect(diff.noise.ignored.blocks).toBeGreaterThan(0);

    const keepNoise = diffFacts(from, to, { ignoreNoise: false });
    expect(keepNoise.identical).toBe(false);
    expect(keepNoise.entities.counts.added).toBeGreaterThan(0);
    expect(keepNoise.blocks.counts.added).toBe(1);
  });

  it('重复文本按多重集匹配不折叠（新增/删除计数准确）', () => {
    const from = baseFacts({
      texts: [
        { layer: 'TEXT', type: 'TEXT', content: 'A', x: 0, y: 0 },
        { layer: 'TEXT', type: 'TEXT', content: 'A', x: 10, y: 0 },
      ],
    });
    const to = baseFacts({
      texts: [
        { layer: 'TEXT', type: 'TEXT', content: 'A', x: 0, y: 0 },
        { layer: 'TEXT', type: 'TEXT', content: 'A', x: 10, y: 0 },
        { layer: 'TEXT', type: 'TEXT', content: 'A', x: 20, y: 0 },
      ],
    });
    const diff = diffFacts(from, to);
    expect(diff.texts.added).toHaveLength(1);
    expect(diff.texts.removed).toHaveLength(0);
    expect(diff.texts.changed).toHaveLength(0);
    expect(diff.texts.counts).toEqual({ added: 1, removed: 0, changed: 0 });

    const reverse = diffFacts(to, from);
    expect(reverse.texts.counts).toEqual({ added: 0, removed: 1, changed: 0 });
  });

  it('黑名单残留扫描命中 to 的文本/属性/块/图层并支持 maxSamples 截断', () => {
    const from = baseFacts();
    const to = baseFacts({
      texts: [
        { handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '旧图号 A-OLD', x: 10, y: 20, height: 2.0 },
        { handle: 'T2', layer: 'TEXT', type: 'TEXT', content: '待定 临时标注', x: 30, y: 20, height: 2.0 },
      ],
      entities: [
        { type: 'INSERT', handle: 'I1', layer: 'TEXT', block: 'OLD_BLK', attribs: { 名称: '旧图号门' } },
      ],
      blocks: [{ name: 'OLD_BLK', count: 1 }],
    });
    const diff = diffFacts(from, to, { blacklist: ['旧图号', '/待定/', 'OLD_BLK'], maxSamples: 1 });
    expect(diff.blacklist.terms).toEqual(['旧图号', '/待定/', 'OLD_BLK']);
    expect(diff.blacklist.hits).toHaveLength(1);
    expect(diff.blacklist.counts.by_term['旧图号']).toBe(2);
    expect(diff.blacklist.counts.by_term['/待定/']).toBe(1);
    expect(diff.blacklist.counts.by_term['OLD_BLK']).toBe(2);
    expect(diff.blacklist.counts.total).toBe(
      diff.blacklist.counts.by_term['旧图号'] + diff.blacklist.counts.by_term['/待定/'] + diff.blacklist.counts.by_term['OLD_BLK'],
    );

    const full = diffFacts(from, to, { blacklist: ['旧图号', 'OLD_BLK'] });
    expect(full.blacklist.hits.length).toBe(full.blacklist.counts.total);
    expect(full.blacklist.hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: 'texts', field: 'content', handle: 'T1' }),
      expect.objectContaining({ domain: 'blocks', field: 'name', value: 'OLD_BLK' }),
      expect.objectContaining({ domain: 'entities', field: 'attribs.名称' }),
    ]));
    const none = diffFacts(from, to);
    expect(none.blacklist.counts.total).toBe(0);
    expect(none.blacklist.hits).toEqual([]);
  });

  it('空 facts 与可选域缺失不崩溃', () => {
    const empty = diffFacts({}, {});
    expect(empty.identical).toBe(true);
    expect(empty.total_changes).toBe(0);
    expect(empty.entities.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(empty.texts.moved).toEqual([]);
    expect(empty.attributes.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(empty.geometry.counts).toEqual({ added: 0, removed: 0, changed: 0, moved: 0 });

    const partial = diffFacts({ entities: [{ type: 'LINE', handle: 'L1' }] }, { texts: [{ content: 'x' }] });
    expect(partial.entities.counts).toEqual({ added: 0, removed: 1, changed: 0 });
    expect(partial.texts.counts).toEqual({ added: 1, removed: 0, changed: 0 });
    expect(partial.layers.counts).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(partial.geometry.counts).toEqual({ added: 0, removed: 0, changed: 0, moved: 0 });
  });

  it('handler 透传 blacklist/ignoreNoise/maxSamples 且保持兼容字段', async () => {
    const to = baseFacts({
      texts: [{ handle: 'T1', layer: 'TEXT', type: 'TEXT', content: '临时 待定', x: 10, y: 20, height: 2.0 }],
    });
    const res = await drawingDiff({ from: baseFacts(), to, blacklist: ['待定'], maxSamples: 5 });
    const out = res.structuredContent;
    expect(out.ok).toBe(true);
    expect(out.max_samples).toBe(5);
    expect(out.blacklist.counts.by_term['待定']).toBe(1);
    expect(out).toHaveProperty('entities');
    expect(out).toHaveProperty('geometry');
    expect(out).toHaveProperty('moved');
    expect(out).toHaveProperty('noise');
  });
});

describe('drawing-ai · drawing_check_rules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue('');
  });

  it('text-height-min / allowed-layers / closed-polygon / text-height-max 基础规则', () => {
    const facts = baseFacts({
      entities: [
        { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'DOOR' },
        { type: 'LWPOLYLINE', handle: 'P1', layer: 'WALL', geometry: { closed: false } },
        { type: 'LINE', handle: 'L1', layer: 'WALL' },
        { type: 'TEXT', handle: 'T1', layer: 'TEXT', text: '客厅' },
      ],
      texts: [
        { handle: 'T1', layer: 'TEXT', content: '客厅', height: 2.0, x: 10, y: 20 },
        { handle: 'T2', layer: 'TEXT', content: '大标题', height: 12 },
      ],
    });
    const r = runBasicRules(facts, {
      minTextHeight: 2.5,
      maxTextHeight: 10,
      allowedLayers: ['WALL', 'TEXT'],
      rules: ['text-height-min', 'text-height-max', 'allowed-layers', 'closed-polygon'],
    });
    const byRule = (id) => r.issues.filter((i) => i.rule_id === id);
    expect(byRule('text-height-min')).toHaveLength(1);
    expect(byRule('text-height-min')[0]).toMatchObject({
      severity: 'warning',
      source: 'mcp-server:drawing_check_rules',
      evidence: { handle: 'T1', layer: 'TEXT', value: 2, min: 2.5 },
    });
    expect(byRule('text-height-max')).toHaveLength(1);
    expect(byRule('text-height-max')[0].evidence).toMatchObject({ handle: 'T2', value: 12, max: 10 });
    expect(byRule('allowed-layers')).toHaveLength(1);
    expect(byRule('allowed-layers')[0].evidence).toMatchObject({ count: 1, by_layer: { DOOR: 1 } });
    expect(byRule('closed-polygon')).toHaveLength(1);
    expect(byRule('closed-polygon')[0].evidence.handles).toEqual(['P1']);
    expect(r.summary.rules_executed).toEqual(
      expect.arrayContaining(['text-height-min', 'text-height-max', 'allowed-layers', 'closed-polygon']),
    );
    expect(r.summary.total).toBe(r.issues.length);
  });

  it('默认规则：mm 单位用 2.5 下限，缺数据的规则 skip 并说明', () => {
    const facts = baseFacts();
    const r = runBasicRules(facts);
    expect(r.issues).toEqual([expect.objectContaining({ rule_id: 'text-height-min' })]);
    expect(r.summary.skipped.map((s) => s.rule_id)).toEqual(
      expect.arrayContaining(['text-height-max', 'allowed-layers', 'lineweight', 'closed-polygon']),
    );
  });

  it('lineweight 规则在 facts 有数据时生效', () => {
    const facts = baseFacts({
      entities: [
        { type: 'LINE', handle: 'L1', layer: 'WALL', lineweight: 50 },
        { type: 'LINE', handle: 'L2', layer: 'WALL', lineweight: 13 },
      ],
    });
    const r = runBasicRules(facts, { rules: ['lineweight'], maxLineweight: 25 });
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ rule_id: 'lineweight', evidence: { handles: ['L1'], max: 25 } });
  });

  it('handler 只用 facts 时不调用 CAD，输出 issues/summary/ok', async () => {
    const res = await drawingCheckRules({ facts: baseFacts(), rules: ['text-height-min'], minTextHeight: 2.5 });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.facts_source).toBe('provided');
    expect(sc.issues).toHaveLength(1);
    expect(sc.issues[0]).toMatchObject({ rule_id: 'text-height-min', severity: 'warning' });
    expect(sc.summary).toMatchObject({ total: 1, warning_count: 1, error_count: 0 });
    expect(sc.summary.at_validate).toMatchObject({ requested: false, available: false });
    expect(sc.disclaimer).toContain('不替代专业审查');
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();
  });

  it('includeAtValidate 在 at-validate 未加载时结构化降级', async () => {
    mockSendCommandWithResult.mockResolvedValueOnce('"AT-VALIDATE-NOT-LOADED"');
    const res = await drawingCheckRules({
      facts: baseFacts(),
      includeAtValidate: true,
      rules: ['text-height-min'],
      minTextHeight: 1,
    });
    const sc = res.structuredContent;
    expect(res.isError).toBeFalsy();
    expect(sc.at_validate).toMatchObject({ available: false });
    expect(sc.at_validate.reason).toContain('at-validate');
    expect(sc.issues).toEqual([]);
  });

  it('includeAtValidate 调用异常不抛出，降级为 available=false', async () => {
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('No open document'));
    const res = await drawingCheckRules({ facts: baseFacts(), includeAtValidate: true, rules: ['text-height-min'], minTextHeight: 1 });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.at_validate.available).toBe(false);
    expect(res.structuredContent.at_validate.reason).toContain('No open document');
  });

  it('includeAtValidate 成功时把 violations 映射为 issues[]', async () => {
    const report = {
      schema: 'atlisp.governance.v1',
      profile: 'default',
      summary: { total: 1, score: 90, by_rule: [], by_code: [] },
      violations: [
        { index: 1, rule: 'title', code: 'GOV-TITLE-001', entity: 'INSERT', handle: '1A0', layer: 'PUB_TITLE', value: '缺日期', expected: '日期', note: '图签缺日期' },
      ],
      skipped: [],
    };
    mockSendCommandWithResult.mockResolvedValueOnce(JSON.stringify(JSON.stringify(report)));
    const res = await drawingCheckRules({ facts: baseFacts(), includeAtValidate: true, rules: ['text-height-min'], minTextHeight: 1 });
    const sc = res.structuredContent;
    expect(sc.at_validate.available).toBe(true);
    expect(sc.issues).toHaveLength(1);
    expect(sc.issues[0]).toMatchObject({
      rule_id: 'GOV-TITLE-001',
      severity: 'warning',
      source: 'at-validate:ai-governance-json',
      evidence: { handle: '1A0', layer: 'PUB_TITLE', expected: '日期', value: '缺日期' },
    });
  });
});

describe('drawing-ai · 专业规则（闭合/重叠/越界/洞口归属/管线连通/标注/图表）', () => {
  function professionalFacts() {
    return baseFacts({
      frames: [{ name: 'A1', handle: 'F1', bbox: [0, 0, 100, 100] }],
      entities: [
        // 首尾未闭合的边界
        { type: 'LWPOLYLINE', handle: 'B1', layer: 'WALL', geometry: { points: [[0, 0], [10, 0], [10, 10], [0, 0.5]] } },
        // 同层重叠 bbox
        { type: 'LWPOLYLINE', handle: 'O1', layer: 'WALL', bbox: [20, 20, 50, 50] },
        { type: 'LWPOLYLINE', handle: 'O2', layer: 'WALL', bbox: [30, 30, 60, 60] },
        // 越界图元
        { type: 'LINE', handle: 'X1', layer: 'WALL', bbox: [200, 10, 220, 20] },
        // 管线：P1-P2 连通，P3 孤立
        { type: 'LINE', handle: 'L1', layer: 'PIPE', geometry: { start: [0, 0], end: [10, 0] } },
        { type: 'LINE', handle: 'L2', layer: 'PIPE', geometry: { start: [10, 0], end: [10, 20] } },
        { type: 'LINE', handle: 'L3', layer: 'PIPE', geometry: { start: [80, 80], end: [90, 80] } },
      ],
      rooms: [
        { id: 'R1', name: 'ROOM-P1', handle: 'P1', layer: 'ROOM', area: 100, bbox: [0, 0, 20, 20] },
        { id: 'R2', name: '会议室', handle: 'P2', layer: 'ROOM', area: 100, bbox: [10, 10, 30, 30] },
        { id: 'R3', name: '走廊', handle: 'P3', layer: 'ROOM', area: 0, bbox: [0, 0, 0, 0] },
      ],
      doors: [
        { handle: 'D1', type: 'DOOR', layer: 'DOOR', room: null, x: 5, y: 5 },
        { handle: 'D2', type: 'DOOR', layer: 'DOOR', room: 'R9', x: 5, y: 5 },
        { handle: 'D3', type: 'DOOR', layer: 'DOOR', room: null, x: 500, y: 500 },
      ],
      windows: [],
      texts: [
        { handle: 'T1', layer: 'TEXT', content: '客厅', x: 10, y: 10 },
        { handle: 'T2', layer: 'TEXT', content: '客厅', x: 10.1, y: 10.1 },
        { handle: 'T3', layer: 'TEXT', content: '客厅 12㎡', x: 2, y: 2 },
      ],
      tables: [
        {
          handle: 'TB1', row_count: 4, col_count: 2,
          rows: [
            ['房间', '面积'],
            ['ROOM-P1', '20'],
            ['ROOM-P1', '20'],
          ],
        },
      ],
    });
  }

  it('每项专业规则输出证据与修复建议', () => {
    const facts = professionalFacts();
    const r = runBasicRules(facts, {
      rules: [
        'boundary-closed', 'bbox-overlap', 'out-of-bounds',
        'opening-owner', 'pipe-connectivity',
        'annotation-duplicate', 'annotation-missing', 'table-consistency',
      ],
    });
    const byRule = (id) => r.issues.filter((i) => i.rule_id === id);
    for (const id of [
      'boundary-closed', 'bbox-overlap', 'out-of-bounds',
      'opening-owner', 'pipe-connectivity',
      'annotation-duplicate', 'annotation-missing', 'table-consistency',
    ]) {
      expect(byRule(id).length, id).toBeGreaterThan(0);
      expect(byRule(id)[0].evidence).toBeTruthy();
      expect(byRule(id)[0].suggestion).toBeTruthy();
      expect(byRule(id)[0].message).toBeTruthy();
      expect(r.summary.rules_executed).toContain(id);
    }
    expect(byRule('boundary-closed')[0].evidence.boundaries).toEqual(
      expect.arrayContaining([expect.objectContaining({ handle: 'B1', gap: expect.any(Number) })]),
    );
    const badBoundary = byRule('boundary-closed').find((i) => Array.isArray(i.evidence.rooms));
    expect(badBoundary.evidence.rooms).toEqual(
      expect.arrayContaining([expect.objectContaining({ handle: 'P3' })]),
    );
    const overlapPairs = byRule('bbox-overlap')[0].evidence.pairs;
    expect(overlapPairs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'rooms', a: expect.objectContaining({ handle: 'P1' }), b: expect.objectContaining({ handle: 'P2' }) }),
      expect.objectContaining({ kind: 'entities', a: expect.objectContaining({ handle: 'O1' }), b: expect.objectContaining({ handle: 'O2' }) }),
    ]));
    expect(byRule('out-of-bounds')[0].evidence).toMatchObject({
      frame_handle: 'F1', container: [0, 0, 100, 100], count: 1,
    });
    expect(byRule('out-of-bounds')[0].evidence.items).toEqual(expect.arrayContaining([expect.objectContaining({ handle: 'X1' })]));
    const orphanHandles = byRule('opening-owner')[0].evidence.openings.map((o) => o.handle);
    expect(orphanHandles).toEqual(expect.arrayContaining(['D2', 'D3']));
    expect(orphanHandles).not.toContain('D1');
    expect(byRule('opening-owner')[0].evidence.openings.find((o) => o.handle === 'D2').reason).toBe('ROOM_NOT_FOUND');
    expect(byRule('opening-owner')[0].evidence.openings.find((o) => o.handle === 'D3').reason).toBe('NO_ROOM_MATCH');
    expect(byRule('pipe-connectivity')[0].evidence.component_count).toBe(2);
    expect(byRule('pipe-connectivity')[0].evidence.components[0].count).toBe(2);
    expect(byRule('annotation-duplicate')[0].evidence.duplicates[0]).toMatchObject({
      content: '客厅', a: expect.objectContaining({ handle: 'T1' }), b: expect.objectContaining({ handle: 'T2' }),
    });
    const missingRooms = byRule('annotation-missing')[0].evidence.rooms;
    expect(missingRooms).toEqual(expect.arrayContaining([
      expect.objectContaining({ handle: 'P1', missing: ['name'] }),
      expect.objectContaining({ handle: 'P2', missing: ['area'] }),
      expect.objectContaining({ handle: 'P3', missing: ['area'] }),
    ]));
    const tableProblems = byRule('table-consistency')[0].evidence.problems;
    expect(tableProblems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ROW_COUNT_MISMATCH' }),
      expect.objectContaining({ type: 'DUPLICATE_ROW' }),
      expect.objectContaining({ type: 'ROOM_MISSING_IN_TABLE' }),
    ]));
  });

  it('缺少专业数据时结构化 skipped 且不误报', () => {
    const r = runBasicRules(baseFacts(), {
      rules: [
        'boundary-closed', 'bbox-overlap', 'opening-owner', 'pipe-connectivity',
        'annotation-duplicate', 'annotation-missing', 'table-consistency',
      ],
    });
    expect(r.issues).toEqual([]);
    expect(r.summary.skipped.map((s) => s.rule_id)).toEqual(expect.arrayContaining([
      'boundary-closed', 'opening-owner', 'pipe-connectivity',
      'annotation-duplicate', 'annotation-missing', 'table-consistency',
    ]));
  });

  it('drawing_check_rules / drawing_verify rule_set 透传规则与参数', async () => {
    const res = await drawingCheckRules({
      facts: professionalFacts(),
      rules: ['out-of-bounds', 'pipe-connectivity'],
      bounds: [0, 0, 100, 100],
      pipeTolerance: 0.5,
    });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.issues.map((i) => i.rule_id)).toEqual(expect.arrayContaining(['out-of-bounds', 'pipe-connectivity']));
    expect(sc.summary.basic.rules_executed).toEqual(['out-of-bounds', 'pipe-connectivity']);

    const verified = await drawingVerify({
      facts: professionalFacts(),
      checks: [{ id: 'r1', kind: 'rule_set', params: { rules: ['out-of-bounds', 'bbox-overlap'] } }],
    });
    const vs = verified.structuredContent.checks[0];
    expect(vs.evidence.rules_executed).toEqual(expect.arrayContaining(['out-of-bounds', 'bbox-overlap']));
    expect(vs.evidence.issue_count).toBe(2);
  });
});

describe('drawing-ai · design_spec_apply', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue('');
  });

  it('默认 dryRun=true 生成确定性计划且不调用 CAD', async () => {
    const res = await designSpecApply({ spec: sampleSpec() });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.dryRun).toBe(true);
    expect(sc.summary).toMatchObject({
      layer_steps: 3,
      element_steps: 5,
      unsupported_elements: 0,
      check_steps: 2,
    });
    const line = sc.plan.elements.find((e) => e.id === 'line-1');
    expect(line).toMatchObject({ action: 'create', executor: 'entmake:LINE' });
    expect(line.lisp).toContain('(entmake');
    expect(line.lisp).toContain('(cons 10 \'(0 0 0.0))');
    expect(line.lisp).toContain('(cons 11 \'(6000 0 0.0))');
    const poly = sc.plan.elements.find((e) => e.id === 'poly-1');
    expect(poly.lisp).toContain('LWPOLYLINE');
    expect(poly.lisp).toContain('(cons 90 3)');
    const text = sc.plan.elements.find((e) => e.id === 'text-1');
    expect(text.lisp).toContain('(cons 40 3.5)');
    expect(text.lisp).toContain('办公室');
    const wall = sc.plan.elements.find((e) => e.id === 'wall-1');
    expect(wall).toMatchObject({ action: 'create', executor: 'entmake:LWPOLYLINE' });
    expect(wall.lisp).toContain('LWPOLYLINE');
    expect(wall.bbox).toEqual([0, 0, 6000, 4000]);
    expect(sc.plan.unsupported).toEqual([]);
    expect(sc.plan.steps.some((s) => s.kind === 'layer' && s.id === 'layer:WALL')).toBe(true);
    expect(sc.plan.steps.some((s) => s.kind === 'check' && s.action === 'verify:layer_present')).toBe(true);
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();
  });

  it('图层创建不臆造颜色/线型，支持线宽与文字样式，计划回传单位/比例信息', () => {
    const spec = sampleSpec({
      layers: [
        { name: 'PLAIN' },
        { name: 'CUSTOM', color: 'red', linetype: 'DASHED', lineweight: 0.25 },
        { name: 'BADCOLOR', color: 'not-a-color', linetype: '' },
      ],
      elements: [
        {
          id: 'text-styled', type: 'text', layer: 'CUSTOM', text: '说明',
          geometry: { position: [0, 0] }, params: { height: 3.5, style: 'STD' },
        },
      ],
      constraints: [],
    });
    const { validation, plan } = buildApplyPlan(spec);
    expect(validation.valid).toBe(true);
    const plain = plan.layers.find((l) => l.name === 'PLAIN');
    expect(plain.lisp).not.toContain('(cons 62');
    expect(plain.lisp).not.toContain('(cons 6 ');
    expect(plain.lisp).not.toContain('(cons 370');
    const custom = plan.layers.find((l) => l.name === 'CUSTOM');
    expect(custom.lisp).toContain('(cons 62 1)');
    expect(custom.lisp).toContain('(cons 6 "DASHED")');
    expect(custom.lisp).toContain('(cons 370 25)');
    const bad = plan.layers.find((l) => l.name === 'BADCOLOR');
    expect(bad.lisp).not.toContain('(cons 62');
    expect(bad.omitted_fields).toEqual(['color']);
    expect(bad.default_source).toBe('CAD');
    const text = plan.elements.find((e) => e.id === 'text-styled');
    expect(text.lisp).toContain('(cons 7 "STD")');
    expect(plan.units_info).toMatchObject({
      declared: 'mm', insunits: 4, name: 'mm', mm_per_unit: 1, source: 'design_spec',
    });
    expect(plan.scale_info).toMatchObject({
      text: '1:100', numerator: 1, denominator: 100, ratio: 0.01, source: 'design_spec',
    });
  });

  it('buildApplyPlan 对不合法 spec 仍返回 validation 错误', () => {
    const { validation, plan } = buildApplyPlan({ schema: 'wrong' });
    expect(validation.valid).toBe(false);
    expect(plan.valid).toBe(false);
  });

  it('无效 spec 返回 INVALID_SPEC 结构化错误', async () => {
    const res = await designSpecApply({ spec: { schema: 'wrong' } });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.ok).toBe(false);
    expect(res.structuredContent.error.code).toBe('INVALID_SPEC');
    expect(res.structuredContent.errors.length).toBeGreaterThan(0);
    expect(res.structuredContent.plan).toBeNull();
  });

  it('dryRun=false 通过 CAD 执行并解析结果；存在 unsupported 时 partial=true', async () => {
    const spec = sampleSpec({
      elements: [
        ...sampleSpec().elements,
        { id: 'tbl-1', type: 'table', layer: 'WALL', params: { name: '门窗表' } },
      ],
    });
    mockSendCommandWithResult.mockResolvedValueOnce(
      '(("layer:WALL" 1) ("layer:DOOR" 1) ("layer:TEXT" 1) ("element:line-1" 1) ("element:wall-1" 1) ("element:circle-1" 1) ("element:poly-1" 1) ("element:text-1" 1))',
    );
    const res = await designSpecApply({ spec, dryRun: false });
    expect(mockSendCommandWithResult).toHaveBeenCalledTimes(1);
    const sc = res.structuredContent;
    expect(sc.dryRun).toBe(false);
    expect(sc.execution.ok).toBe(true);
    expect(sc.execution.results.every((r) => r.ok)).toBe(true);
    expect(sc.partial).toBe(true);
    expect(sc.ok).toBe(false); // 有 unsupported 元素，不算完整执行
  });

  it('dryRun=false 全部基础图元时 ok=true', async () => {
    const spec = sampleSpec({ elements: [sampleSpec().elements[0]], constraints: [] });
    mockSendCommandWithResult.mockResolvedValueOnce(
      '(("layer:WALL" 1) ("layer:DOOR" 1) ("layer:TEXT" 1) ("element:line-1" 1))',
    );
    const res = await designSpecApply({ spec, dryRun: false });
    expect(res.structuredContent.ok).toBe(true);
    expect(res.structuredContent.execution.results).toContainEqual(
      expect.objectContaining({ id: 'element:line-1', ok: true }),
    );
  });

  it('CAD 执行失败返回结构化错误（不抛异常）', async () => {
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('CAD busy'));
    const res = await designSpecApply({ spec: sampleSpec({ elements: [sampleSpec().elements[0]], constraints: [] }), dryRun: false });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.ok).toBe(false);
    expect(sc.execution).toMatchObject({ ok: false, stage: 'execute' });
    expect(sc.execution.error.message).toContain('CAD busy');
  });

  it('没有可执行元素时返回 NOTHING_TO_APPLY', async () => {
    const spec = sampleSpec({
      layers: [],
      elements: [{ id: 'tbl-1', type: 'table', layer: '0', params: { name: '门窗表' } }],
      constraints: [],
    });
    const res = await designSpecApply({ spec, dryRun: false });
    expect(res.structuredContent.ok).toBe(false);
    expect(res.structuredContent.error.code).toBe('NOTHING_TO_APPLY');
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();
  });

  function professionalSpec() {
    return sampleSpec({
      sheet: { size: 'A3', orientation: 'landscape', titleblock: { 图名: '测试平面' } },
      layers: [
        { name: 'AXIS' }, { name: 'WALL' }, { name: 'DOOR' }, { name: 'WINDOW' },
        { name: 'ROOM' }, { name: 'COLUMN' }, { name: 'BEAM' }, { name: 'SLAB' },
        { name: 'TITLE' }, { name: 'TEXT' },
      ],
      elements: [
        { id: 'gx1', type: 'grid', layer: 'AXIS', params: { name: '1', direction: 'vertical', coordinate: 0 } },
        { id: 'wall-1', type: 'wall', layer: 'WALL', geometry: { closed: true, points: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] }, params: { thickness: 200 } },
        { id: 'door-1', type: 'door', layer: 'DOOR', geometry: { position: [1000, 0], rotation: 0 }, params: { width: 1000, block: 'M1021' } },
        { id: 'window-1', type: 'window', layer: 'WINDOW', geometry: { position: [3500, 0], rotation: 0 }, params: { width: 1500, block: 'C1515' } },
        { id: 'room-1', type: 'room', layer: 'ROOM', params: { name: '办公室', area: 24 } },
        { id: 'col-1', type: 'column', layer: 'COLUMN', geometry: { position: [0, 0] }, params: { block: 'COLUMN', 截面: '500x500' } },
        { id: 'beam-1', type: 'beam', layer: 'BEAM', geometry: { points: [[0, 0], [6000, 0]] }, params: { 截面: '300x600' } },
        { id: 'slab-1', type: 'slab', layer: 'SLAB', geometry: { points: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] }, params: { thickness: 120 } },
        { id: 'frame-1', type: 'frame', layer: 'TITLE', geometry: { position: [0, 0] }, params: { name: 'A3-01', bbox: [0, 0, 420, 297] } },
      ],
      constraints: [],
      checks: [],
    });
  }

  it('专业对象适配器：墙/轴网/门窗洞口/房间/柱梁板/图框均生成可执行计划与预期 bbox', () => {
    const { validation, plan } = buildApplyPlan(professionalSpec());
    expect(validation.valid).toBe(true);
    expect(plan.unsupported).toEqual([]);
    const byId = Object.fromEntries(plan.elements.map((e) => [e.id, e]));
    for (const id of ['gx1', 'wall-1', 'door-1', 'window-1', 'room-1', 'col-1', 'beam-1', 'slab-1', 'frame-1']) {
      expect(byId[id].action, id).toBe('create');
      expect(byId[id].executor, id).toBeTruthy();
      expect(Array.isArray(byId[id].bbox), id).toBe(true);
      expect(byId[id].bbox, id).toHaveLength(4);
    }
    expect(byId['gx1'].executor).toBe('entmake:LINE');
    expect(byId['wall-1'].lisp).toContain('(cons 43 200)');
    expect(byId['door-1'].lisp).toContain('INSERT');
    expect(byId['door-1'].lisp).toContain('M1021');
    expect(byId['room-1'].lisp).toContain('办公室');
    expect(byId['col-1'].lisp).toContain('COLUMN');
    expect(byId['beam-1'].lisp).toContain('(cons 43 300)');
    expect(byId['frame-1'].bbox).toEqual([0, 0, 420, 297]);
  });

  it('dryRun=false 专业对象执行证据含 handle/bbox，并可在脚本中回滚失败步骤', async () => {
    const spec = professionalSpec();
    const { plan } = buildApplyPlan(spec);
    const rows = [];
    for (const l of plan.layers) rows.push(`("layer:${l.name}" "ok" "L${l.name}" nil "")`);
    plan.elements.forEach((el, i) => {
      rows.push(`("element:${el.id}" "ok" "H${i + 1}" (${el.bbox.map((n) => Number(n)).join(' ')}) "")`);
    });
    rows.push('("__rollback__" nil)');
    mockSendCommandWithResult.mockResolvedValueOnce(`(${rows.join(' ')})`);
    const res = await designSpecApply({ spec, dryRun: false });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(true);
    expect(sc.execution.ok).toBe(true);
    expect(sc.execution.rolled_back).toBe(false);
    const line = sc.execution.results.find((r) => r.id === 'element:wall-1');
    expect(line).toMatchObject({ ok: true, handle: 'H2', bbox: [0, 0, 6000, 4000] });
    expect(sc.execution.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'element:frame-1', handle: 'H9', bbox: [0, 0, 420, 297] }),
      expect.objectContaining({ id: 'element:wall-1', handle: 'H2', bbox: [0, 0, 6000, 4000] }),
    ]));
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('vla-getboundingbox');
    expect(code).toContain('@ds:created');
    expect(code).toContain('entdel');
  });

  it('执行任一步失败时自动回滚已创建实体/图层并上报 rollback', async () => {
    const spec = professionalSpec();
    mockSendCommandWithResult.mockResolvedValueOnce(
      '(("layer:AXIS" "ok" "LA" nil "") ("element:gx1" "ok" "H1" (0 0 0 4000) "") ("element:wall-1" "error" "" nil "模拟失败") ("__rollback__" (1 1 1 1 1)))',
    );
    const res = await designSpecApply({ spec, dryRun: false });
    const sc = res.structuredContent;
    expect(sc.ok).toBe(false);
    expect(sc.execution.ok).toBe(false);
    expect(sc.execution.failed_count).toBe(1);
    expect(sc.execution.rolled_back).toBe(true);
    expect(sc.execution.rollback).toMatchObject({ ok: true, removed_entities: 1, removed_layers: 1 });
    expect(sc.execution.results.find((r) => r.id === 'element:gx1')).toMatchObject({ ok: true, rolled_back: true });
    expect(sc.execution.results.find((r) => r.id === 'element:wall-1')).toMatchObject({ ok: false, error: '模拟失败' });
    expect(sc.note).toContain('回滚');
  });

  it('不支持的专业类型返回可解释降级（原因 + 建议），不影响其他元素', () => {
    const spec = sampleSpec({
      elements: [
        { id: 'wall-1', type: 'wall', layer: 'WALL', geometry: { points: [[0, 0], [1000, 0]] } },
        { id: 'tbl-1', type: 'table', layer: 'WALL', params: { name: '门窗表' } },
      ],
      constraints: [],
    });
    const { validation, plan } = buildApplyPlan(spec);
    expect(validation.valid).toBe(true);
    expect(plan.unsupported).toHaveLength(1);
    expect(plan.unsupported[0]).toMatchObject({
      id: 'tbl-1',
      type: 'table',
      reason: expect.stringContaining('不在可执行范围'),
    });
    expect(plan.unsupported[0].suggested).toContain('表格');
    expect(plan.elements.find((e) => e.id === 'wall-1')).toMatchObject({ action: 'create' });
  });
});

describe('drawing-ai · P1-9 标注/表格/图框/布局深化规则与出图计划', () => {
  function annotationFacts(overrides = {}) {
    return baseFacts({
      source: { drawing: 'ann.dwg', units: 'mm', mm_per_unit: 1 },
      frames: [
        {
          name: '首层平面图', handle: 'F1', layout: 'A1', bbox: [0, 0, 42000, 29700],
          titleblock: { title: '首层平面图', number: 'A-01' },
        },
        {
          name: '二层平面图', handle: 'F2', layout: 'A1', bbox: [0, 0, 42000, 29700],
          titleblock: { title: '二层平面图', number: 'A-02', scale: '1:100', date: '2026-12-30', designer: '张', checker: '李' },
        },
      ],
      rooms: [
        { id: 'R1', name: '会议室', handle: 'P1', layer: 'ROOM', area: 50000000, bbox: [0, 0, 10000, 5000] },
      ],
      doors: [
        { handle: 'D1', type: 'DOOR', layer: 'DOOR', number: 'M1', width: 900, bbox: [1000, 0, 1900, 100] },
        { handle: 'D2', type: 'DOOR', layer: 'DOOR', width: 1000, bbox: [3000, 0, 4000, 100] },
        { handle: 'D3', type: 'DOOR', layer: 'DOOR', number: 'M1', width: 900, bbox: [5000, 0, 5900, 100] },
      ],
      windows: [
        { handle: 'W1', type: 'WINDOW', layer: 'WINDOW', number: 'C1', width: 1500, bbox: [6000, 0, 7500, 100] },
      ],
      grids: [
        { name: '1', direction: 'vertical', coordinate: 0, handle: 'G1', layer: 'AXIS' },
        { name: '3', direction: 'vertical', coordinate: 10000, handle: 'G2', layer: 'AXIS' },
        { name: 'A', direction: 'horizontal', coordinate: 0, handle: 'G3', layer: 'AXIS' },
        { name: 'C', direction: 'horizontal', coordinate: 5000, handle: 'G4', layer: 'AXIS' },
      ],
      elevations: [
        { text: '±0.000', value: 0, x: 100, y: 100, handle: 'E1', layer: 'ELEV' },
        { text: '+1.000', value: 1, x: 100.1, y: 100.1, handle: 'E2', layer: 'ELEV' },
      ],
      dimensions: [
        { handle: 'DM1', layer: 'DIM', type: 'DIMENSION', measured: 2000, geometry: { start: [0, 0], end: [2000, 0] } },
        { handle: 'DM2', layer: 'DIM', type: 'DIMENSION', measured: 2000, geometry: { start: [0, 0], end: [2000, 0] } },
        { handle: 'DM3', layer: 'DIM', type: 'DIMENSION', measured: 0 },
      ],
      tables: [
        { handle: 'TB1', layer: 'TABLE', row_count: 2, col_count: 2, rows: [['材料表', ''], ['名称', '数量'], ['混凝土', '2']] },
        { handle: 'TB2', layer: 'TABLE', row_count: 3, col_count: 4, rows: [['门窗表', '', '', ''], ['编号', '宽', '高', '数量'], ['M1', '900', '2100', '1']] },
        { handle: 'TB3', layer: 'TABLE', row_count: 2, col_count: 1, rows: [['设备表'], ['名称'], ['水泵']] },
        { handle: 'TB4', layer: 'TABLE', row_count: 3, col_count: 2, rows: [['图纸目录', ''], ['图号', '图名'], ['A-01', '首层平面图']] },
      ],
      texts: [
        { handle: 'T1', layer: 'TEXT', content: '会议室 12㎡', height: 3.5, x: 5000, y: 2500 },
        { handle: 'T2', layer: 'TEXT', content: '客厅', height: 3.5, x: 100, y: 100 },
        { handle: 'T3', layer: 'TEXT', content: '卧室', height: 3.5, x: 101, y: 100 },
        { handle: 'T4', layer: 'ELEV', content: '标高A', height: 3.5, x: 200, y: 200 },
      ],
      layouts: [
        { name: 'Model', current: true, viewport_count: 0 },
        { name: 'A1', current: false, viewport_count: 1 },
      ],
      viewports: [
        { handle: 'V1', layer: 'VPORT', layout: 'A1', id: 2, width: 400, height: 280, flags: 0, locked: false },
      ],
      ...overrides,
    });
  }

  it('标注避让/尺寸链/轴号/房间面积/门窗编号/标高/表格/图签/目录/视口规则均输出证据', () => {
    const facts = annotationFacts();
    const rules = [
      'annotation-collision', 'dimension-chain', 'axis-number', 'room-area',
      'opening-number', 'elevation-annotation', 'schedule-completeness',
      'titleblock-fields', 'drawing-catalog', 'viewport-layout',
    ];
    const r = runBasicRules(facts, { rules });
    const byRule = (id) => r.issues.filter((i) => i.rule_id === id);
    for (const id of rules) {
      expect(byRule(id).length, id).toBeGreaterThan(0);
      expect(byRule(id)[0].evidence, id).toBeTruthy();
      expect(byRule(id)[0].suggestion, id).toBeTruthy();
    }
    expect(byRule('annotation-collision')[0].evidence.collisions[0]).toMatchObject({
      a: expect.objectContaining({ handle: 'T2' }), b: expect.objectContaining({ handle: 'T3' }),
    });
    expect(byRule('dimension-chain')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'INVALID_MEASUREMENT', handle: 'DM3' }),
      expect.objectContaining({ type: 'DUPLICATE_SPAN' }),
    ]));
    expect(byRule('axis-number')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'MISSING_NUMERIC_AXIS', missing: ['2'] }),
      expect.objectContaining({ type: 'MISSING_LETTER_AXIS', missing: ['B'] }),
    ]));
    expect(byRule('room-area')[0].evidence.problems[0]).toMatchObject({
      type: 'ROOM_AREA_MISMATCH', label_area: 12, polygon_area_m2: 50,
    });
    expect(byRule('opening-number')[0].evidence).toMatchObject({
      missing: [expect.objectContaining({ handle: 'D2' })],
      duplicates: [expect.objectContaining({ number: 'M1', handles: ['D1', 'D3'] })],
    });
    expect(byRule('elevation-annotation')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'MALFORMED_ELEVATION', handle: 'T4' }),
      expect.objectContaining({ type: 'CONFLICTING_ELEVATION' }),
    ]));
    expect(byRule('schedule-completeness')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'MISSING_COLUMN', column: 'qty' }),
      expect.objectContaining({ type: 'OPENING_MISSING_IN_SCHEDULE', numbers: ['C1'] }),
    ]));
    expect(byRule('titleblock-fields')[0].evidence.frames[0]).toMatchObject({
      frame_handle: 'F1', missing: expect.arrayContaining(['scale', 'date', 'designer', 'checker']),
    });
    expect(byRule('drawing-catalog')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'FRAME_MISSING_IN_CATALOG', numbers: ['A-02'] }),
    ]));
    expect(byRule('viewport-layout')[0].evidence.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'VIEWPORT_UNLOCKED', handle: 'V1' }),
    ]));
  });

  it('布局缺失视口/视口尺寸异常与空专业表被检出', () => {
    const facts = annotationFacts({
      layouts: [{ name: 'Model', current: true }, { name: 'A2', viewport_count: 0 }],
      viewports: [{ handle: 'V2', layout: 'A2', id: 2, width: 0, height: 0, flags: 0, locked: false }],
      tables: [
        { handle: 'TB5', layer: 'TABLE', row_count: 2, col_count: 2, rows: [['门窗表', ''], ['编号', '宽']] },
      ],
    });
    const r = runBasicRules(facts, { rules: ['viewport-layout', 'schedule-completeness'] });
    expect(r.issues.find((i) => i.rule_id === 'viewport-layout').evidence.problems)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'INVALID_VIEWPORT_SIZE' }),
      ]));
    const layoutProblems = runBasicRules(annotationFacts({
      layouts: [{ name: 'Model', current: true }, { name: 'A3', viewport_count: 0 }],
      viewports: [],
    }), { rules: ['viewport-layout'] }).issues[0].evidence.problems;
    expect(layoutProblems).toEqual(expect.arrayContaining([
      expect.objectContaining({ layout: 'A3', type: 'LAYOUT_NO_VIEWPORT' }),
    ]));
    const sched = r.issues.find((i) => i.rule_id === 'schedule-completeness').evidence.problems;
    expect(sched).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'MISSING_COLUMN', column: 'height' }),
      expect.objectContaining({ type: 'MISSING_COLUMN', column: 'qty' }),
      expect.objectContaining({ type: 'EMPTY_SCHEDULE' }),
    ]));
  });

  it('缺少对应数据时新规则结构化 skipped 且不误报', () => {
    const r = runBasicRules(baseFacts(), { rules: [
      'annotation-collision', 'dimension-chain', 'axis-number', 'room-area',
      'opening-number', 'elevation-annotation', 'schedule-completeness',
      'titleblock-fields', 'drawing-catalog', 'viewport-layout',
    ] });
    expect(r.issues).toEqual([]);
    expect(r.summary.skipped.map((s) => s.rule_id)).toEqual(expect.arrayContaining([
      'annotation-collision', 'dimension-chain', 'axis-number', 'room-area',
      'opening-number', 'elevation-annotation', 'schedule-completeness',
      'titleblock-fields', 'drawing-catalog', 'viewport-layout',
    ]));
  });

  it('planDrawingAnnotations 生成避让后标注位置与表格/图签/目录/视口深化结果', () => {
    const facts = annotationFacts();
    const plan = planDrawingAnnotations(facts, {
      schedules: ['material', 'door_window', 'equipment'],
      elevations: [{ value: -0.45, x: 500, y: 500 }],
    });
    expect(plan.dryRun).toBe(true);
    const kinds = plan.placements.map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining([
      'room_label', 'dimension_chain', 'axis_number', 'opening_number', 'elevation_mark',
    ]));
    const roomLabel = plan.placements.find((p) => p.kind === 'room_label');
    expect(roomLabel).toMatchObject({
      text: '会议室 50.00㎡',
      target_handle: 'P1',
      status: 'shifted',
      collision: true,
    });
    expect(roomLabel.avoided_handles).toContain('T1');
    expect(roomLabel.shift.some((v) => v !== 0)).toBe(true);
    const autoTag = plan.placements.find((p) => p.kind === 'opening_number' && p.target_handle === 'D2');
    expect(autoTag).toMatchObject({ auto_generated: true, text: expect.stringMatching(/^M\d+/) });
    expect(plan.placements.some((p) => p.kind === 'elevation_mark' && p.text === '±0.000')).toBe(true);
    expect(plan.placements.some((p) => p.kind === 'elevation_mark' && p.text === '-0.450')).toBe(true);
    expect(plan.schedules.map((s) => s.schedule_type)).toEqual(
      expect.arrayContaining(['material', 'door_window', 'equipment']),
    );
    expect(plan.titleblock.find((t) => t.frame_handle === 'F1').missing_fields.length).toBeGreaterThan(0);
    expect(plan.catalogs[0].missing_in_catalog).toContain('A-02');
    expect(plan.layouts.find((l) => l.layout === 'A1')).toMatchObject({ viewport_count: 1, locked_count: 0 });
    expect(plan.summary.shifted_count).toBeGreaterThan(0);
    expect(plan.summary.collision_issue_count).toBeGreaterThan(0);
    expect(plan.completeness.complete).toBe(false);
    expect(plan.completeness.issues.length).toBeGreaterThan(0);
  });

  it('drawing_annotation_plan handler 只读使用 facts，不调用 CAD 且可返回完整通过计划', async () => {
    const res = await drawingAnnotationPlan({ facts: annotationFacts() });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      ok: true,
      facts_source: 'provided',
      dryRun: true,
      drawing: 'ann.dwg',
    });
    expect(res.structuredContent.disclaimer).toContain('不替代专业审查');
    expect(mockSendCommandWithResult).not.toHaveBeenCalled();

    const clean = baseFacts({
      source: { drawing: 'clean.dwg', units: 'mm', mm_per_unit: 1 },
      frames: [{ name: 'A1', handle: 'F1', bbox: [0, 0, 420, 297], titleblock: { title: '平面', number: 'A-01', scale: '1:100', date: '2026-12-30', designer: '张', checker: '李' } }],
      layouts: [{ name: 'Model', current: true }],
      viewports: [],
      rooms: [{ id: 'R1', name: '办公室', handle: 'P1', layer: 'ROOM', area: 20000000, bbox: [0, 0, 5000, 4000] }],
      texts: [{ handle: 'T1', layer: 'ROOM-TEXT', content: '办公室 20.00㎡', height: 3.5, x: 2500, y: 2000 }],
      doors: [{ handle: 'D1', type: 'DOOR', layer: 'DOOR', number: 'M1', width: 900, bbox: [500, 0, 1400, 100] }],
      windows: [],
      grids: [{ name: '1', direction: 'vertical', coordinate: 0, layer: 'AXIS' }, { name: '2', direction: 'vertical', coordinate: 5000, layer: 'AXIS' }],
    });
    const ok = await drawingAnnotationPlan({ facts: clean });
    expect(ok.structuredContent.summary.placement_count).toBeGreaterThan(0);
    expect(ok.structuredContent.completeness).toMatchObject({ complete: true });
  });

  it('drawing_check_rules 透传新规则选项（titleblockRequiredFields 等）', async () => {
    const res = await drawingCheckRules({
      facts: annotationFacts(),
      rules: ['titleblock-fields', 'room-area'],
      titleblockRequiredFields: ['title', 'number'],
      roomAreaTolerance: 1,
    });
    const sc = res.structuredContent;
    expect(sc.summary.basic.rules_executed).toEqual(expect.arrayContaining(['titleblock-fields', 'room-area']));
    expect(sc.issues.map((i) => i.rule_id)).toEqual(['room-area']);
  });
});

describe('drawing-ai · EQ-P0-1 几何质量门控规则', () => {
  const NEW_RULES = [
    'text-overlap', 'text-line-collision', 'bbox-out-of-frame',
    'text-residue-blacklist', 'unresolved-image',
  ];

  it('text-overlap：缺 bbox 按字高/内容估算命中压字，分开文字不误报，阈值可配', () => {
    const facts = baseFacts({
      texts: [
        { handle: 'T1', layer: 'TEXT', content: '重叠文字', height: 4, x: 0, y: 0 },
        { handle: 'T2', layer: 'TEXT', content: '重叠文字', height: 4, x: 1, y: 0 },
        { handle: 'T3', layer: 'TEXT', content: '正常文字', height: 4, x: 100, y: 0 },
      ],
    });
    const r = runBasicRules(facts, { rules: ['text-overlap'] });
    const issue = r.issues.find((i) => i.rule_id === 'text-overlap');
    expect(issue).toBeTruthy();
    expect(issue.evidence).toMatchObject({ count: 1, overlap_threshold: 0.18 });
    expect(issue.evidence.pairs[0]).toMatchObject({
      a: expect.objectContaining({ handle: 'T1' }),
      b: expect.objectContaining({ handle: 'T2' }),
      overlap_ratio: expect.any(Number),
    });
    expect(issue.evidence.pairs[0].overlap_ratio).toBeGreaterThan(0.18);
    expect(issue.evidence.pairs[0].a.bbox).toHaveLength(4);
    expect(issue.evidence.pairs[0].b.bbox).toHaveLength(4);
    expect(issue.suggestion).toBeTruthy();

    const strict = runBasicRules(facts, { rules: ['text-overlap'], overlapThreshold: 0.99 });
    expect(strict.issues.filter((i) => i.rule_id === 'text-overlap')).toHaveLength(0);
    expect(strict.summary.rules_executed).toContain('text-overlap');

    const clean = runBasicRules(baseFacts({
      texts: [
        { handle: 'A', content: '左上', height: 3, x: 0, y: 0 },
        { handle: 'B', content: '右下', height: 3, x: 30, y: 0 },
      ],
    }), { rules: ['text-overlap'] });
    expect(clean.issues).toEqual([]);
  });

  it('text-overlap：支持显式 bbox、对齐与旋转文字', () => {
    const explicit = runBasicRules(baseFacts({
      texts: [
        { handle: 'E1', layer: 'TEXT', bbox: [0, 0, 20, 10] },
        { handle: 'E2', layer: 'TEXT', bbox: [5, 0, 25, 10] },
      ],
    }), { rules: ['text-overlap'] });
    expect(explicit.issues[0].evidence.pairs[0]).toMatchObject({
      a: expect.objectContaining({ handle: 'E1' }),
      b: expect.objectContaining({ handle: 'E2' }),
    });

    // 居中对齐：A 以 x=100 为中心占 [97.4,102.6]，B 在 [103,108.2] 不应重叠
    const centered = runBasicRules(baseFacts({
      texts: [
        { handle: 'C1', content: 'AB', height: 4, x: 100, y: 0, align: 'center' },
        { handle: 'C2', content: 'AB', height: 4, x: 103, y: 0, align: 'left' },
      ],
    }), { rules: ['text-overlap'] });
    expect(centered.issues).toEqual([]);

    // 旋转 90° 后文字框沿 y 轴展开，与右侧水平文字不重叠
    const rotated = runBasicRules(baseFacts({
      texts: [
        { handle: 'R1', content: 'ABCD', height: 4, x: 100, y: 0, rotation: 90 },
        { handle: 'R2', content: 'WXYZ', height: 4, x: 104, y: 0, rotation: 0 },
      ],
    }), { rules: ['text-overlap'] });
    expect(rotated.issues).toEqual([]);

    const rotEvidence = runBasicRules(baseFacts({
      texts: [
        { handle: 'R1', content: 'ABCD', height: 4, x: 100, y: 0, rotation: 90 },
        { handle: 'R3', content: 'XY', height: 4, x: 97, y: 2, rotation: 0 },
      ],
    }), { rules: ['text-overlap'] });
    const pair = rotEvidence.issues[0]?.evidence?.pairs?.[0];
    expect(pair).toBeTruthy();
    expect(pair.a).toMatchObject({ handle: 'R1', rotation: 90 });
    expect(pair.a.bbox[0]).toBeCloseTo(96, 5);
    expect(pair.a.bbox[1]).toBeCloseTo(0, 5);
    expect(pair.a.bbox[2]).toBeCloseTo(100, 5);
    expect(pair.a.bbox[3]).toBeCloseTo(10.4, 5);
  });

  it('text-line-collision：线段穿文字框命中，忽略图层与远处线段不误报，可自定义忽略图层', () => {
    const base = () => baseFacts({
      texts: [
        { handle: 'T1', layer: 'TEXT', content: 'AB', height: 4, x: 10, y: 10 },
      ],
      entities: [
        { type: 'LINE', handle: 'L1', layer: 'WALL', geometry: { start: [0, 12], end: [30, 12] } },
        { type: 'LINE', handle: 'L2', layer: 'GRID-AXIS', geometry: { start: [0, 12], end: [30, 12] } },
        { type: 'LINE', handle: 'L3', layer: 'DEFPOINTS', geometry: { start: [0, 12], end: [30, 12] } },
        { type: 'LINE', handle: 'L4', layer: 'WALL', geometry: { start: [0, 100], end: [30, 100] } },
      ],
    });
    const r = runBasicRules(base(), { rules: ['text-line-collision'] });
    const issue = r.issues.find((i) => i.rule_id === 'text-line-collision');
    expect(issue).toBeTruthy();
    expect(issue.evidence.count).toBe(1);
    expect(issue.evidence.ignored_layers).toEqual(['DEFPOINTS', 'GRID', 'FRAME', 'TITLE']);
    expect(issue.evidence.collisions[0]).toMatchObject({
      text: expect.objectContaining({ handle: 'T1' }),
      line: expect.objectContaining({ handle: 'L1', layer: 'WALL' }),
    });

    const customIgnore = runBasicRules(base(), {
      rules: ['text-line-collision'],
      ignoreLayers: ['WALL', 'GRID', 'DEFPOINTS', 'FRAME', 'TITLE'],
    });
    expect(customIgnore.issues).toEqual([]);

    const clean = runBasicRules(baseFacts({
      texts: [{ handle: 'T1', content: 'AB', height: 4, x: 10, y: 10 }],
      entities: [{ type: 'LINE', handle: 'L9', layer: 'WALL', geometry: { start: [0, 100], end: [30, 100] } }],
    }), { rules: ['text-line-collision'] });
    expect(clean.issues).toEqual([]);
  });

  it('bbox-out-of-frame：相对多个图框越界命中，容差可配，图框内不误报', () => {
    const facts = baseFacts({
      frames: [
        { name: 'F1', handle: 'F1', bbox: [0, 0, 100, 100] },
        { name: 'F2', handle: 'F2', bbox: [200, 0, 300, 100] },
      ],
      entities: [
        { type: 'LWPOLYLINE', handle: 'E1', layer: 'WALL', bbox: [10, 10, 50, 50] },
        { type: 'LWPOLYLINE', handle: 'E2', layer: 'WALL', bbox: [98, 10, 102, 50] },
        { type: 'LWPOLYLINE', handle: 'E3', layer: 'WALL', bbox: [120, 10, 130, 50] },
        { type: 'LWPOLYLINE', handle: 'E4', layer: 'WALL', bbox: [250, 10, 260, 50] },
      ],
      texts: [
        { handle: 'T1', layer: 'TEXT', content: '框内', height: 3, x: 20, y: 20 },
        { handle: 'T2', layer: 'TEXT', content: '框外', height: 3, x: 500, y: 500 },
      ],
    });
    const strict = runBasicRules(facts, { rules: ['bbox-out-of-frame'] });
    const issue = strict.issues.find((i) => i.rule_id === 'bbox-out-of-frame');
    expect(issue).toBeTruthy();
    expect(issue.evidence).toMatchObject({ count: 3, tolerance: 0, frame_count: 2 });
    expect(issue.evidence.items.map((i) => i.handle)).toEqual(expect.arrayContaining(['E2', 'E3', 'T2']));
    expect(issue.evidence.items.map((i) => i.handle)).not.toContain('E1');
    expect(issue.evidence.items.map((i) => i.handle)).not.toContain('E4');
    expect(issue.evidence.items.map((i) => i.handle)).not.toContain('T1');

    const tolerant = runBasicRules(facts, { rules: ['bbox-out-of-frame'], frameTolerance: 5 });
    const tIssue = tolerant.issues.find((i) => i.rule_id === 'bbox-out-of-frame');
    expect(tIssue.evidence.count).toBe(2);
    expect(tIssue.evidence.items.map((i) => i.handle)).toEqual(expect.arrayContaining(['E3', 'T2']));
    expect(tIssue.evidence.items.map((i) => i.handle)).not.toContain('E2');

    const noFrame = runBasicRules(baseFacts({ frames: [] }), { rules: ['bbox-out-of-frame'] });
    expect(noFrame.issues).toEqual([]);
    expect(noFrame.summary.skipped.map((s) => s.rule_id)).toContain('bbox-out-of-frame');
  });

  it('text-residue-blacklist：默认词表命中文字/块属性，自定义 blacklist 覆盖，正常文字不误报', () => {
    const facts = baseFacts({
      texts: [
        { handle: 'T1', layer: 'TEXT', content: 'AI 生成 平面图', height: 3, x: 0, y: 0 },
        { handle: 'T2', layer: 'TEXT', content: '首层平面图', height: 3, x: 50, y: 0 },
      ],
      entities: [
        { type: 'INSERT', handle: 'I1', layer: 'DOOR', block: 'TAG', attribs: { 备注: '待定' } },
        { type: 'ATTRIB', handle: 'A1', layer: 'TEXT', text: 'Generated by AI' },
      ],
    });
    const def = runBasicRules(facts, { rules: ['text-residue-blacklist'] });
    const issue = def.issues.find((i) => i.rule_id === 'text-residue-blacklist');
    expect(issue).toBeTruthy();
    expect(issue.evidence.hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'text', handle: 'T1' }),
      expect.objectContaining({ kind: 'text', handle: 'A1' }),
    ]));
    expect(issue.evidence.hits.map((h) => h.handle)).not.toContain('T2');
    expect(issue.evidence.hits.map((h) => h.handle)).not.toContain('I1');

    const custom = runBasicRules(facts, {
      rules: ['text-residue-blacklist'],
      blacklist: ['待定', '/TODO/i'],
    });
    const cIssue = custom.issues.find((i) => i.rule_id === 'text-residue-blacklist');
    expect(cIssue).toBeTruthy();
    expect(cIssue.evidence.count).toBe(1);
    expect(cIssue.evidence.by_term['待定']).toBe(1);
    expect(cIssue.evidence.hits[0]).toMatchObject({
      term: '待定', kind: 'attribute', handle: 'I1', field: 'attribs.备注',
    });

    const clean = runBasicRules(baseFacts({
      texts: [{ handle: 'T1', layer: 'TEXT', content: '正式施工图', height: 3, x: 0, y: 0 }],
    }), { rules: ['text-residue-blacklist'] });
    expect(clean.issues).toEqual([]);
    expect(clean.summary.rules_executed).toContain('text-residue-blacklist');
  });

  it('unresolved-image：图片/外部参照/IMAGE 实体断链命中，正常引用不误报', () => {
    const facts = baseFacts({
      images: [
        { handle: 'IMG1', name: 'logo.png', path: 'C:/missing/logo.png', resolved: false },
        { handle: 'IMG2', name: 'ok.png', path: 'C:/ok.png', resolved: true },
      ],
      xrefs: [
        { name: 'plan', path: 'plan.dwg', status: 'missing' },
        { name: 'grid', path: 'grid.dwg', status: 'loaded' },
      ],
      entities: [
        { type: 'IMAGE', handle: 'IMG3', layer: 'IMG', path: 'a.png', missing: true },
        { type: 'XREF', handle: 'X1', layer: 'XREF', path: 'ok.dwg', resolved: true },
      ],
    });
    const r = runBasicRules(facts, { rules: ['unresolved-image'] });
    const issue = r.issues.find((i) => i.rule_id === 'unresolved-image');
    expect(issue).toBeTruthy();
    expect(issue.evidence).toMatchObject({ count: 3, reference_count: 6 });
    expect(issue.evidence.references.map((x) => x.handle || x.name)).toEqual(
      expect.arrayContaining(['IMG1', 'plan', 'IMG3']),
    );
    expect(issue.evidence.references.map((x) => x.handle || x.name)).not.toContain('IMG2');
    expect(issue.evidence.references.map((x) => x.handle || x.name)).not.toContain('grid');
    expect(issue.suggestion).toBeTruthy();

    const clean = runBasicRules(baseFacts({
      images: [{ handle: 'IMG2', name: 'ok.png', resolved: true }],
      xrefs: [{ name: 'grid', status: 'loaded' }],
    }), { rules: ['unresolved-image'] });
    expect(clean.issues).toEqual([]);
    expect(clean.summary.rules_executed).toContain('unresolved-image');
  });

  it('空 facts 对 5 类新规则全部结构化 skipped 且不崩溃', () => {
    const r = runBasicRules({}, { rules: NEW_RULES });
    expect(r.issues).toEqual([]);
    expect(r.summary.rules_executed).toEqual([]);
    expect(r.summary.skipped.map((s) => s.rule_id)).toEqual(expect.arrayContaining(NEW_RULES));
  });

  it('drawing_check_rules handler 透传新参数并返回 issue 数与 evidence', async () => {
    const facts = baseFacts({
      frames: [{ name: 'F1', handle: 'F1', bbox: [0, 0, 100, 100] }],
      texts: [
        { handle: 'T1', layer: 'TEXT', content: 'AI 生成', height: 4, x: 0, y: 0 },
        { handle: 'T2', layer: 'TEXT', content: 'AI 生成', height: 4, x: 1, y: 0 },
        { handle: 'T3', layer: 'TEXT', content: '待定', height: 4, x: 200, y: 200, bbox: [195, 195, 210, 205] },
      ],
      entities: [
        { type: 'INSERT', handle: 'I1', layer: 'TAG', block: 'TAG', attribs: { 备注: 'AI 生成' } },
      ],
    });
    const res = await drawingCheckRules({
      facts,
      rules: ['text-overlap', 'bbox-out-of-frame', 'text-residue-blacklist'],
      overlapThreshold: 0.2,
      frameTolerance: 2,
      blacklist: ['待定', '/AI/'],
    });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.summary.basic.rules_executed).toEqual(
      expect.arrayContaining(['text-overlap', 'bbox-out-of-frame', 'text-residue-blacklist']),
    );
    expect(sc.summary.basic.rules_executed).not.toContain('unresolved-image');
    const byRule = (id) => sc.issues.filter((i) => i.rule_id === id);
    expect(byRule('text-overlap')).toHaveLength(1);
    expect(byRule('text-overlap')[0].evidence.overlap_threshold).toBe(0.2);
    expect(byRule('bbox-out-of-frame')).toHaveLength(1);
    expect(byRule('bbox-out-of-frame')[0].evidence.tolerance).toBe(2);
    expect(byRule('bbox-out-of-frame')[0].evidence.items.map((i) => i.handle)).toContain('T3');
    expect(byRule('text-residue-blacklist')).toHaveLength(1);
    expect(byRule('text-residue-blacklist')[0].evidence.hits.map((h) => h.handle)).toEqual(
      expect.arrayContaining(['T1', 'T2', 'I1', 'T3']),
    );
    expect(sc.summary.total).toBe(sc.issues.length);
  });
});
