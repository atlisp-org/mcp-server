import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockSendCommandWithResult = vi.fn();
const mockConnect = vi.fn();
const mockCad = {
  connected: true,
  connect: mockConnect,
  sendCommandWithResult: mockSendCommandWithResult,
  getPlatform: () => 'AutoCAD',
};

vi.mock('../src/cad.js', () => ({ cad: mockCad, resolveCadConnection: () => mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn() }));

const { bimFloor, bimIfcAudit, bimLevelCopy, bimClash, bimAlignLevels, bimScheduleCsv, bimSetWallLayers } =
  await import('../src/handlers/bim-handlers.js');

describe('bim-handlers · bim_floor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue('已生成楼地面（L1，厚 100.0 mm）：<Entity>');
  });

  it('整层楼地面走 at-bim:ai-floor，并带楼层/厚度', async () => {
    const r = await bimFloor('L1', 100, 'whole');
    expect(r.isError).toBeFalsy();
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('AT-BIM:AI-FLOOR');
    expect(code).toContain('at-bim:ai-floor');
    expect(code).toContain('"L1"');
    expect(code).toContain('100.0');
    expect(code).not.toContain('at-bim:ai-floor-rooms');
  });

  it('按房间楼地面走 at-bim:ai-floor-rooms', async () => {
    mockSendCommandWithResult.mockResolvedValue('已生成楼地面（L2，厚 80.0 mm）：12');
    const r = await bimFloor('L2', 80, 'rooms');
    expect(r.isError).toBeFalsy();
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('AT-BIM:AI-FLOOR-ROOMS');
    expect(code).toContain('at-bim:ai-floor-rooms');
    expect(code).toContain('"L2"');
    expect(code).toContain('80.0');
  });

  it('默认楼层/厚度与整层模式', async () => {
    await bimFloor();
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('(list nil 100.0 nil)');
    expect(code).toContain('at-bim:ai-floor');
  });
});

describe('bim-handlers · bim_level_copy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue('已复制楼层 L1 → L2：12 个构件，标高差 3600.0 mm。');
  });

  it('复制楼层走 at-bim:ai-level-copy，带显式标高差', async () => {
    const r = await bimLevelCopy('L1', 'L2', 3600);
    expect(r.isError).toBeFalsy();
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('AT-BIM:AI-LEVEL-COPY');
    expect(code).toContain('at-bim:ai-level-copy');
    expect(code).toContain('"L1"');
    expect(code).toContain('"L2"');
    expect(code).toContain('3600.0');
  });

  it('省略 dz 时自动读楼层标高差', async () => {
    await bimLevelCopy('L1', 'L2');
    const code = mockSendCommandWithResult.mock.calls[0][0];
    expect(code).toContain('AT-BIM:LEVEL-ELEV');
    expect(code).toContain('at-bim:level-elev');
  });

  it('缺少楼层参数时返回错误', async () => {
    const r = await bimLevelCopy('', 'L2');
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('缺少');
  });
});

describe('bim-handlers · 碰撞/对齐/CSV/材料层', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = true;
    mockSendCommandWithResult.mockResolvedValue('ok');
  });

  it('碰撞检查走 at-bim:ai-clash，可按楼层', async () => {
    mockSendCommandWithResult.mockResolvedValue('碰撞对=2（楼层 L1） | W1[WALL] × W2[WALL]');
    const r = await bimClash('L1');
    expect(r.isError).toBeFalsy();
    expect(mockSendCommandWithResult).toHaveBeenCalledWith('(at-bim:ai-clash "L1")');
    expect(r.content[0].text).toContain('碰撞对=2');
  });

  it('楼层对齐走 at-bim:ai-level-align-fix', async () => {
    mockSendCommandWithResult.mockResolvedValue('12');
    const r = await bimAlignLevels('L3');
    expect(r.isError).toBeFalsy();
    expect(mockSendCommandWithResult).toHaveBeenCalledWith('(at-bim:ai-level-align-fix "L3")');
    expect(r.content[0].text).toContain('12');
  });

  it('工程量 CSV 导出带路径/默认路径', async () => {
    mockSendCommandWithResult.mockResolvedValue('/tmp/q.csv');
    const r = await bimScheduleCsv('/tmp/q.csv');
    expect(r.isError).toBeFalsy();
    expect(mockSendCommandWithResult).toHaveBeenCalledWith('(at-bim:ai-schedule-csv "/tmp/q.csv")');
    expect(r.content[0].text).toContain('/tmp/q.csv');

    await bimScheduleCsv();
    expect(mockSendCommandWithResult).toHaveBeenLastCalledWith(
      expect.stringContaining('(at-bim:ai-schedule-csv (strcat (getvar "DWGPREFIX")'),
    );
  });

  it('墙体材料层设置校验参数并调用 at-bim:ai-set-wall-layers-spec', async () => {
    mockSendCommandWithResult.mockResolvedValue('((C30 . 200.0) (XPS . 50.0))');
    const r = await bimSetWallLayers('C30:200,XPS:50');
    expect(r.isError).toBeFalsy();
    expect(mockSendCommandWithResult).toHaveBeenCalledWith(
      '(at-bim:ai-set-wall-layers-spec "C30:200,XPS:50")',
    );
    expect(r.content[0].text).toContain('C30');

    const bad = await bimSetWallLayers('');
    expect(bad.isError).toBe(true);
  });
});

describe('bim-handlers · bim_ifc_audit', () => {
  const oldScript = process.env.ATLISP_BIM_AUDIT_SCRIPT;
  let tmpDir;

  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bim-audit-test-'));
  });

  afterEach(() => {
    if (oldScript === undefined) delete process.env.ATLISP_BIM_AUDIT_SCRIPT;
    else process.env.ATLISP_BIM_AUDIT_SCRIPT = oldScript;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('缺少 ifcPath / 文件不存在时返回错误', async () => {
    const r1 = await bimIfcAudit({});
    expect(r1.isError).toBe(true);
    expect(r1.content[0].text).toContain('ifcPath');

    const r2 = await bimIfcAudit({ ifcPath: path.join(tmpDir, 'missing.ifc') });
    expect(r2.isError).toBe(true);
    expect(r2.content[0].text).toContain('不存在');
  });

  it('调用审查脚本并返回可读报告 + structuredContent', async () => {
    const script = path.join(tmpDir, 'audit.py');
    fs.writeFileSync(script, `print('''{"format":"at-bim-ifc-audit-v1","ok":true,"summary":{"passed":1},"report":"## IFC 质量审查\\\\nok"}''')\n`);
    const ifc = path.join(tmpDir, 'model.ifc');
    fs.writeFileSync(ifc, 'ISO-10303-21;\nEND-ISO-10303-21;\n');
    process.env.ATLISP_BIM_AUDIT_SCRIPT = script;

    const r = await bimIfcAudit({ ifcPath: ifc });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain('IFC 质量审查');
    expect(r.structuredContent).toMatchObject({
      format: 'at-bim-ifc-audit-v1',
      ok: true,
      summary: { passed: 1 },
    });
  });

  it('脚本输出非 JSON 时如实报错', async () => {
    const script = path.join(tmpDir, 'bad.py');
    fs.writeFileSync(script, 'print("not json")\n');
    const ifc = path.join(tmpDir, 'model.ifc');
    fs.writeFileSync(ifc, 'x');
    process.env.ATLISP_BIM_AUDIT_SCRIPT = script;

    const r = await bimIfcAudit({ ifcPath: ifc });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('未返回 JSON');
  });
});
