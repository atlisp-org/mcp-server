import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockSendCommandWithResult = vi.fn();
const mockCad = {
  connected: true,
  connect: vi.fn(),
  sendCommandWithResult: mockSendCommandWithResult,
  getPlatform: () => 'AutoCAD',
};
vi.mock('../src/cad.js', () => ({ cad: mockCad, resolveCadConnection: () => mockCad }));
vi.mock('../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), closeLog: vi.fn() }));

const bim = await import('../src/handlers/bim-handlers.js');

beforeEach(() => {
  vi.clearAllMocks();
  mockCad.connected = true;
  mockCad.connect.mockImplementation(async () => { mockCad.connected = true; });
  mockSendCommandWithResult.mockResolvedValue('ok');
});

describe('bim-handlers 其余命令与错误路径', () => {
  it('modelSummary/schedule/export/import/levels/addLevel/recognize/setPset 成功', async () => {
    mockSendCommandWithResult.mockResolvedValue('data');
    expect((await bim.bimModelSummary()).isError).toBeFalsy();
    expect((await bim.bimSchedule()).isError).toBeFalsy();
    expect((await bim.bimExportIfc()).isError).toBeFalsy();
    expect((await bim.bimExportIfc('/tmp/a.ifc')).isError).toBeFalsy();
    expect((await bim.bimExportJson()).isError).toBeFalsy();
    expect((await bim.bimExportJson('/tmp/a.json')).isError).toBeFalsy();
    expect((await bim.bimImportJson('/tmp/a.json')).isError).toBeFalsy();
    expect((await bim.bimLevels()).isError).toBeFalsy();
    expect((await bim.bimAddLevel('L1', 'F1', 0, 3000)).isError).toBeFalsy();
    expect((await bim.bimAddLevel('L1')).isError).toBeFalsy();
    expect((await bim.bimRecognize()).isError).toBeFalsy();
    expect((await bim.bimRecognize('L1', 2800)).isError).toBeFalsy();
    expect((await bim.bimSetPset('H1', 'k', true)).isError).toBeFalsy();
    expect((await bim.bimSetPset('H1', 'k', false)).isError).toBeFalsy();
    expect((await bim.bimSetPset('H1', 'k', 42)).isError).toBeFalsy();
  });

  it('参数校验：缺少 path / id / handle / spec', async () => {
    expect((await bim.bimImportJson()).isError).toBe(true);
    expect((await bim.bimAddLevel('')).isError).toBe(true);
    expect((await bim.bimSetPset('', 'k', 1)).isError).toBe(true);
    expect((await bim.bimSetPset('H', '', 1)).isError).toBe(true);
  });

  it('包裹 at-bim 未加载错误为可读提示，其他错误原样上报', async () => {
    const errMissing = new Error('no function definition: AT-BIM:AI-SYNC');
    mockSendCommandWithResult.mockRejectedValueOnce(errMissing);
    const r = await bim.bimModelSummary();
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('未加载');
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('other'));
    expect((await bim.bimSchedule()).content[0].text).toContain('other');
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimExportIfc()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimExportJson()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimImportJson('/a')).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimLevels()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimAddLevel('L')).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimRecognize()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimSetPset('H', 'k', 1)).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimFloor()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimLevelCopy('A', 'B')).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimClash()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimAlignLevels()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimScheduleCsv()).isError).toBe(true);
    mockSendCommandWithResult.mockRejectedValueOnce(new Error('x'));
    expect((await bim.bimSetWallLayers('C30:200')).isError).toBe(true);
  });

  it('空输出与默认参数分支', async () => {
    mockSendCommandWithResult.mockResolvedValueOnce('');
    expect((await bim.bimScheduleCsv()).isError).toBe(true);
    mockSendCommandWithResult.mockResolvedValueOnce('ok');
    expect((await bim.bimClash()).isError).toBeFalsy();
    expect(mockSendCommandWithResult.mock.calls.at(-1)[0]).toContain('nil');
    mockSendCommandWithResult.mockResolvedValueOnce('ok');
    expect((await bim.bimAlignLevels()).isError).toBeFalsy();
    expect((await bim.bimFloor()).isError).toBeFalsy();
    expect((await bim.bimLevelCopy('A', 'B', 3600)).isError).toBeFalsy();
  });

  it('bimIfcAudit：缺少脚本、map 不存在、参数透传与执行失败', async () => {
    const oldScript = process.env.ATLISP_BIM_AUDIT_SCRIPT;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bim-x-'));
    try {
      const ifc = path.join(tmp, 'a.ifc');
      fs.writeFileSync(ifc, 'x');
      process.env.ATLISP_BIM_AUDIT_SCRIPT = path.join(tmp, 'missing.py');
      // 找不到脚本时返回错误（路径不存在 → resolve 候选也不存在）
      const r = await bim.bimIfcAudit({ ifcPath: ifc });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/找不到|失败/);

      const script = path.join(tmp, 'audit.py');
      fs.writeFileSync(script, `print('{"ok":true,"report":"ok"}')`);
      process.env.ATLISP_BIM_AUDIT_SCRIPT = script;
      const noMap = await bim.bimIfcAudit({ ifcPath: ifc, mapPath: path.join(tmp, 'no.map') });
      expect(noMap.isError).toBe(true);

      const map = path.join(tmp, 'm.map');
      fs.writeFileSync(map, '{}');
      const ok = await bim.bimIfcAudit({ ifcPath: ifc, mapPath: map, schemaValidate: true });
      expect(ok.isError).toBeFalsy();
      expect(ok.structuredContent.ok).toBe(true);

      const expr = await bim.bimIfcAudit({ path: ifc, expressRules: true });
      expect(expr.isError).toBeFalsy();

      process.env.PYTHON = '/nonexistent-python';
      const fail = await bim.bimIfcAudit({ ifcPath: ifc });
      expect(fail.isError).toBe(true);
    } finally {
      delete process.env.PYTHON;
      if (oldScript === undefined) delete process.env.ATLISP_BIM_AUDIT_SCRIPT;
      else process.env.ATLISP_BIM_AUDIT_SCRIPT = oldScript;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('断线后自动重连失败返回错误', async () => {
    mockCad.connected = false;
    mockCad.connect.mockImplementation(async () => { mockCad.connected = false; });
    expect((await bim.bimSchedule()).isError).toBe(true);
  });
});
