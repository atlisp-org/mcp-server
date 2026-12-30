import { cad } from './cad.js';
import config from './config.js';
import { MCPError, ERROR_CODES } from './errors.js';
import { isTaskCancelled } from './task-control.js';

const STREAM_CHUNK_SIZE = 100;
const MAX_PAGE_SIZE = 5000;
const MAX_QUERY_TIMEOUT_MS = 600000;
const MAX_ENTITY_LIMIT = config.maxEntityLimit;
const UNFILTERED_WARN_THRESHOLD = 5000;

function escapeLispStr(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function normalizeOffset(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function normalizeLimit(value, fallback = STREAM_CHUNK_SIZE) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), MAX_PAGE_SIZE);
}

function normalizeTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.floor(n), MAX_QUERY_TIMEOUT_MS);
}

async function streamEntities({ filterExpr, extractFields, itemMapper, offset, limit, timeoutMs, hasFilter, warnThreshold, overLimitMsg, resultProp }) {
  if (isTaskCancelled()) {
    throw new MCPError(ERROR_CODES.TASK_CANCELLED, '任务已取消，停止读取分页');
  }
  offset = normalizeOffset(offset);
  limit = normalizeLimit(limit);
  timeoutMs = normalizeTimeout(timeoutMs);
  const ssgetExpr = filterExpr
    ? `(ssget "_X" ${filterExpr})`
    : `(ssget "_X")`;

  const extractCode = `(list ${extractFields.join(' ')})`;

  // AutoLISP 没有 prog1（真机会报 no function definition: PROG1），
  // 用 progn + 显式结果变量收尾清理：setq 是全局的，ss 持有整个选择集，
  // elist 持有中间结果。不置 nil 的话，大图扫描后这些对象会一直挂在
  // CAD 会话里（一次全图 ssget 可能就是几十万个实体）。
  const lisp = `(progn
    (setq ss ${ssgetExpr})
    (setq total (if ss (sslength ss) 0))
    (setq _at:stream-res
      (if (> total ${MAX_ENTITY_LIMIT})
        (list -1 total)
        (if (>= ${offset} total)
          (list total)
          (progn
            (setq _at:stream-out (list total))
            (setq i ${offset})
            (setq count 0)
            (while (and (< i total) (< count ${limit}))
              (setq e (ssname ss i))
              (setq elist (entget e))
              (setq _at:stream-out (cons ${extractCode} _at:stream-out))
              (setq i (1+ i))
              (setq count (1+ count)))
            (reverse _at:stream-out)))))
    (setq ss nil total nil _at:stream-out nil elist nil e nil count nil i nil)
    _at:stream-res)`;

  const raw = timeoutMs === null
    ? await cad.sendCommandWithResult(lisp)
    : await cad.sendCommandWithResult(lisp, null, false, timeoutMs);
  try {
    const parsed = JSON.parse(raw);
    const total = parsed[0] || 0;
    if (total === -1) {
      return { total: parsed[1] || 0, offset, count: 0, hasMore: false,
        [resultProp]: [],
        error: `实体数量 (${parsed[1]}) 超过最大限制 (${MAX_ENTITY_LIMIT})，${overLimitMsg}` };
    }
    const items = parsed.slice(1).map(itemMapper);
    const result = { total, offset, count: items.length, hasMore: (offset + items.length) < total, [resultProp]: items };
    if (!hasFilter && total > warnThreshold) {
      result.warning = `未提供过滤条件，全图扫描了 ${total} 个实体。建议添加过滤参数以提升性能。`;
    }
    return result;
  } catch {
    return { total: 0, offset: 0, count: 0, hasMore: false, [resultProp]: [] };
  }
}

export async function streamEntitiesByType({ type = null, layer = null, chunk = STREAM_CHUNK_SIZE, offset = 0, timeoutMs = null }) {
  const filters = [];
  if (type) filters.push(`(cons 0 "${escapeLispStr(type)}")`);
  if (layer) filters.push(`(cons 8 "${escapeLispStr(layer)}")`);
  const filterExpr = filters.length > 0 ? `(list ${filters.join(' ')})` : null;

  return streamEntities({
    filterExpr,
    extractFields: ['(list (cdr (assoc 0 elist)) (cdr (assoc 5 elist)) (cdr (assoc 8 elist)))'],
    itemMapper: (item) => ({ type: item[0], handle: item[1], layer: item[2] }),
    offset, limit: chunk, timeoutMs,
    hasFilter: !!(type || layer),
    warnThreshold: UNFILTERED_WARN_THRESHOLD,
    overLimitMsg: '请使用 type/layer 过滤',
    resultProp: 'entities',
  });
}

export async function streamTextContent({ layer = null, bbox: _bbox = null, offset = 0, limit = 100, timeoutMs = null }) {
  const textFilters = [`(cons 0 "TEXT")`, `(cons 0 "MTEXT")`];
  if (layer) textFilters.push(`(cons 8 "${escapeLispStr(layer)}")`);
  const filterExpr = `(list '(-4 . "<OR") ${textFilters.join(' ')} '(-4 . "OR>"))`;

  return streamEntities({
    filterExpr,
    extractFields: ['(list (cdr (assoc 5 elist)) (cdr (assoc 1 elist)) (cdr (assoc 10 elist)))'],
    itemMapper: (item) => ({ handle: item[0], text: item[1], point: item[2] }),
    offset, limit, timeoutMs,
    hasFilter: !!layer,
    warnThreshold: UNFILTERED_WARN_THRESHOLD,
    overLimitMsg: '请使用 layer 过滤',
    resultProp: 'texts',
  });
}

export async function streamBlockRefs({ blockName = null, offset = 0, limit = 100, timeoutMs = null }) {
  const filters = [`(cons 0 "INSERT")`];
  if (blockName) filters.push(`(cons 2 "${escapeLispStr(blockName)}")`);
  const filterExpr = filters.length > 0 ? `(list ${filters.join(' ')})` : null;

  return streamEntities({
    filterExpr,
    extractFields: ['(list (cdr (assoc 2 elist)) (cdr (assoc 5 elist)) (cdr (assoc 10 elist)))'],
    itemMapper: (item) => ({ blockName: item[0], handle: item[1], insertionPoint: item[2] }),
    offset, limit, timeoutMs,
    hasFilter: !!blockName,
    warnThreshold: UNFILTERED_WARN_THRESHOLD,
    overLimitMsg: '请使用 blockName 过滤',
    resultProp: 'refs',
  });
}
