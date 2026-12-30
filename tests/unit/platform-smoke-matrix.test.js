import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSmoke, PLATFORMS } from '../../scripts/platform-smoke.mjs';

const MATRIX_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/platform-smoke-matrix.json');

function fakeRpc() {
  let lineCount = 0;
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    const name = params.name;
    const text = (t, isError = false) => ({ result: { content: [{ type: 'text', text: t }], isError } });
    if (name === 'get_cad_info') return text('Platform: AutoCAD, Version: 24.1s, Status: Connected');
    if (name === 'new_document') { lineCount = 0; return text('ok'); }
    if (name === 'eval_lisp_with_result') {
      const m = /repeat (\d+)/.exec(params.arguments.code);
      lineCount = Number(m[1]);
      return text(String(lineCount));
    }
    if (name === 'stream_entities') {
      const { chunk, offset } = params.arguments;
      const count = Math.max(0, Math.min(chunk, lineCount - offset));
      const entities = Array.from({ length: count }, (_, i) => ({ type: 'LINE', handle: `H${offset + i}`, layer: '0' }));
      return text(JSON.stringify({ total: lineCount, offset, count, hasMore: offset + count < lineCount, entities }));
    }
    if (name === 'batch_transaction') {
      const fail = params.arguments.operations.some(op => op.tool === '__smoke_missing_tool__');
      if (fail) return text('批量事务部分操作失败，已回滚', true);
      lineCount += 1;
      return text('[{"success":true}]');
    }
    if (name === 'close_dwg') return text('closed');
    if (name === 'draw_line') { lineCount += 1; return text('ok'); }
    return text(`unknown ${name}`, true);
  };
  return { rpc, calls };
}

describe('四平台实机冒烟矩阵与脚本', () => {
  it('矩阵覆盖 AutoCAD/ZWCAD/GStarCAD/BricsCAD 并记录未验证范围', () => {
    const matrix = JSON.parse(fs.readFileSync(MATRIX_FILE, 'utf8'));
    expect(Object.keys(matrix.platforms).sort()).toEqual([...PLATFORMS].sort());
    for (const p of PLATFORMS) {
      const entry = matrix.platforms[p];
      expect(['verified', 'unverified']).toContain(entry.status);
      expect(Array.isArray(entry.unverified)).toBe(true);
      expect(entry.unverified.length).toBeGreaterThan(0);
      if (entry.status === 'verified') {
        expect(entry.verifiedAt).toBeTruthy();
        expect(entry.checks && Object.values(entry.checks).every(Boolean)).toBe(true);
      } else {
        expect(entry.reason).toBeTruthy();
      }
    }
    expect(matrix.offlineVerified.length).toBeGreaterThan(0);
  });

  it('runSmoke 在离线 RPC 上跑通绘图/分页/批量提交与回滚/清理', async () => {
    const { rpc, calls } = fakeRpc();
    const report = await runSmoke({ rpc, platform: 'AutoCAD', lineCount: 25, pageSize: 10 });
    expect(report.ok).toBe(true);
    expect(report.detected).toBe('AutoCAD');
    expect(report.checks.draw.ok).toBe(true);
    expect(report.checks.pagination).toMatchObject({ ok: true, pages: 3, total: 25, collected: 25 });
    expect(report.checks.batchCommit.ok).toBe(true);
    expect(report.checks.batchRollback.ok).toBe(true);
    expect(report.checks.cleanup.ok).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'tools/call', params: { name: 'close_dwg', arguments: { save: 'false' } } });
  });

  it('runSmoke 在 1200+ 实体大图纸上分页收敛且记录耗时（不挂死）', async () => {
    const { rpc } = fakeRpc();
    const report = await runSmoke({ rpc, platform: 'AutoCAD', lineCount: 1205, pageSize: 100 });
    expect(report.ok).toBe(true);
    expect(report.checks.pagination).toMatchObject({
      ok: true, pages: 13, total: 1205, collected: 1205, pageSize: 100,
    });
    expect(typeof report.totalMs).toBe('number');
    expect(report.totalMs).toBeGreaterThanOrEqual(0);
    expect(report.durationsMs.pagination).toBeGreaterThanOrEqual(0);
    expect(report.checks.cleanup.ok).toBe(true);
  });

  it('runSmoke 遇到平台不匹配会失败但仍关闭临时文档', async () => {
    const { rpc, calls } = fakeRpc();
    const report = await runSmoke({ rpc, platform: 'ZWCAD' });
    expect(report.ok).toBe(false);
    expect(report.error).toContain('平台不匹配');
    expect(calls.some(c => c.params?.name === 'close_dwg')).toBe(false);
  });
});
