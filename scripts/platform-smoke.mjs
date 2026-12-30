#!/usr/bin/env node
/**
 * 四平台实机冒烟脚本：对 MCP 端点执行最小非破坏性验证。
 * 流程：get_cad_info → new_document（临时文档）→ 绘图/分页读取/批量事务提交与回滚 →
 * close_dwg(save="false") 丢弃临时文档。不会修改或保存调用前的图纸。
 *
 * 用法：
 *   node scripts/platform-smoke.mjs --url http://<host>:8110/mcp --platform AutoCAD
 * 结果以 JSON 打印到 stdout，可据此更新 docs/platform-smoke-matrix.json。
 * 离线单测覆盖脚本自身流程（tests/unit/platform-smoke-matrix.test.js）。
 */
import { pathToFileURL } from 'node:url';

export const PLATFORMS = ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD'];

export function createHttpRpc(url) {
  let id = 1;
  return async (method, params = {}) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      const dataLine = text.split('\n').find(line => line.startsWith('data:'));
      if (!dataLine) throw new Error(`无法解析 MCP 响应: ${text.slice(0, 200)}`);
      parsed = JSON.parse(dataLine.slice(5).trim());
    }
    return parsed;
  };
}

function resultText(resp) {
  return resp?.result?.content?.map(c => c.text || '').join('') || '';
}

function asToolCaller(rpc) {
  return async (name, args = {}, { allowError = false } = {}) => {
    const resp = await rpc('tools/call', { name, arguments: args });
    if (resp.error) throw new Error(`${name} RPC error: ${resp.error.message || JSON.stringify(resp.error)}`);
    const text = resultText(resp);
    const isError = Boolean(resp.result?.isError);
    if (isError && !allowError) throw new Error(`${name} failed: ${text}`);
    return { text, isError };
  };
}

export async function runSmoke({ rpc, platform = null, lineCount = 25, pageSize = 10 }) {
  const callTool = asToolCaller(rpc);
  const startedAt = new Date().toISOString();
  const report = {
    platform,
    startedAt,
    detected: null,
    checks: {},
    durationsMs: {},
    ok: false,
    error: null,
  };
  let docCreated = false;
  const timed = async (name, fn) => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      report.durationsMs[name] = Date.now() - t0;
    }
  };
  try {
    const info = await timed('connect', () => callTool('get_cad_info'));
    const m = /Platform:\s*([^,\n]+)/.exec(info.text);
    report.detected = m ? m[1].trim() : null;
    const versionMatch = /Version:\s*([^,\n]+)/.exec(info.text);
    report.detectedVersion = versionMatch ? versionMatch[1].trim() : null;
    if (platform && report.detected && report.detected.toLowerCase() !== platform.toLowerCase()) {
      throw new Error(`平台不匹配：期望 ${platform}，实际 ${report.detected}`);
    }
    report.checks.connect = { ok: Boolean(report.detected), platform: report.detected };

    await callTool('new_document');
    docCreated = true;

    const drawCode = `(progn
      (setq i 0)
      (repeat ${lineCount}
        (entmake (list (cons 0 "LINE") (cons 8 "0") (cons 10 (list i 0 0)) (cons 11 (list i 1 0))))
        (setq i (1+ i)))
      (sslength (ssget "_X" (list (cons 0 "LINE") (cons 8 "0")))))`;
    let drawRes = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        drawRes = await timed('draw', () => callTool('eval_lisp_with_result', { code: drawCode, encoding: 'utf-8' }));
        break;
      } catch (e) {
        // new_document 在部分 CAD 上异步完成文档初始化，短暂重试避免误判失败
        if (!/No open document/i.test(e?.message || '') || attempt === 4) throw e;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    const drawn = Number.parseInt(String(drawRes.text).trim(), 10);
    report.checks.draw = { ok: Number.isFinite(drawn) && drawn >= lineCount, created: lineCount, total: drawn };

    let offset = 0;
    let total = 0;
    let collected = 0;
    let pages = 0;
    const seen = new Set();
    report.checks.pagination = await timed('pagination', async () => {
      for (;;) {
        const pageRes = await callTool('stream_entities', { type: 'LINE', layer: '0', chunk: pageSize, offset });
        const page = JSON.parse(pageRes.text);
        total = page.total;
        collected += page.count;
        for (const e of page.entities || []) seen.add(e.handle);
        pages += 1;
        if (!page.hasMore) break;
        offset += page.count;
        if (pages > 1000) throw new Error('分页未收敛');
      }
      return {
        ok: total >= lineCount && collected === total && seen.size === total,
        pages, total, collected, pageSize,
      };
    });

    const beforeRes = await callTool('stream_entities', { type: 'LINE', layer: '0', chunk: 1, offset: 0 });
    const beforeTotal = JSON.parse(beforeRes.text).total;
    report.checks.batchCommit = await timed('batchCommit', async () => {
      await callTool('batch_transaction', {
        operations: [{ tool: 'draw_line', args: { p1: '100,0', p2: '100,10' } }],
      });
      const afterCommit = JSON.parse((await callTool('stream_entities', { type: 'LINE', layer: '0', chunk: 1, offset: 0 })).text).total;
      return { ok: afterCommit > beforeTotal, before: beforeTotal, after: afterCommit };
    });
    const afterCommit = report.checks.batchCommit.after;

    const rollbackRes = await timed('batchRollback', () => callTool('batch_transaction', {
      operations: [
        { tool: 'draw_line', args: { p1: '200,0', p2: '200,10' } },
        { tool: '__smoke_missing_tool__', args: {} },
      ],
    }, { allowError: true }));
    const afterRollback = JSON.parse((await callTool('stream_entities', { type: 'LINE', layer: '0', chunk: 1, offset: 0 })).text).total;
    report.checks.batchRollback = {
      ok: rollbackRes.isError && afterRollback === afterCommit && /回滚/.test(rollbackRes.text),
      errorReported: rollbackRes.isError,
      after: afterRollback,
    };

    report.ok = Object.values(report.checks).every(c => c.ok);
  } catch (e) {
    report.error = e?.message || String(e);
  } finally {
    if (docCreated) {
      try {
        await timed('cleanup', () => callTool('close_dwg', { save: 'false' }));
        report.checks.cleanup = { ok: true };
      } catch (e) {
        report.checks.cleanup = { ok: false, error: e?.message || String(e) };
        report.ok = false;
      }
    }
    report.finishedAt = new Date().toISOString();
    report.totalMs = Date.parse(report.finishedAt) - Date.parse(startedAt);
  }
  return report;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url') args.url = argv[++i];
    else if (argv[i] === '--platform') args.platform = argv[++i];
    else if (argv[i] === '--lines') args.lineCount = Number(argv[++i]);
    else if (argv[i] === '--page-size') args.pageSize = Number(argv[++i]);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawUrl = args.url || process.env.LIVE_MCP_URL
    || (process.env.MCP_CAD_URL ? `${process.env.MCP_CAD_URL.replace(/\/$/, '')}/mcp` : '');
  if (!rawUrl) {
    console.error('缺少 --url 或 LIVE_MCP_URL / MCP_CAD_URL');
    process.exitCode = 1;
    return;
  }
  const url = /\/mcp$/.test(rawUrl) ? rawUrl : `${rawUrl.replace(/\/$/, '')}/mcp`;
  const report = await runSmoke({
    rpc: createHttpRpc(url),
    platform: args.platform || null,
    ...(Number.isFinite(args.lineCount) && args.lineCount > 0 ? { lineCount: args.lineCount } : {}),
    ...(Number.isFinite(args.pageSize) && args.pageSize > 0 ? { pageSize: args.pageSize } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(e?.stack || e?.message || String(e));
    process.exitCode = 1;
  });
}
