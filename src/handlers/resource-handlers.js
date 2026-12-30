// =============================================================================
// resource-handlers.js — MCP Resources 注册入口（handler-loader 按 *-handlers.js
// 自动发现，本文件是 resource 域唯一注册的 handler 模块）。
//
// 职责：资源 URI 解析与分发（listResources / readResource），以及 RESOURCES、
// clearCache 的对外再导出。各域实现按职责拆分到以下模块（均为非 *-handlers.js
// 命名，不会被自动发现重复注册）：
//   - resource-readers.js    DWG/CAD 资源读取（实体/文本/块引用/表/事件等）
//   - metadata-readers.js    包/平台/图纸列表/CAD 状态元数据读取
//   - standards-readers.js   制图规范/编码规范读取
//   - resource-snapshot.js   CAD 快照与图纸上下文/深度分析/规范检查
//   - resource-tool-meta.js  工具分类/行业/协作关系元数据
//   - lisp-code-builders.js / resource-utils.js  共享 LISP 代码构建与工具函数
// =============================================================================
import '../config.js';
import { cad } from '../cad.js';
import { RESOURCES } from './resource-defs.js';
import { clearCache } from './resource-cache.js';
import {
  getEntityByHandle,
  getCadInfo,
  getEntities,
  getTextContent,
  combineText,
  getDwgName,
  getDwgPath,
  getBlockRefs,
  getTables,
  getCadEvents,
} from './resource-readers.js';
import { getPackages, getPlatforms, getDwgList, getCadStatus } from './metadata-readers.js';
import {
  getDraftingStandards,
  getCodingStandards,
  getStandardsByKey,
  listAvailableStandards,
} from './standards-readers.js';
import {
  getCadSnapshot,
  getDwgContext,
  getDrawingAnalysis,
  getFrames,
  checkDrawingStandards,
} from './resource-snapshot.js';
import {
  getToolCategories,
  getToolIndustries,
  getToolRelationships,
} from './resource-tool-meta.js';
import { buildVerificationMatrixReport } from '../verification-matrix.js';

// =============================================================================
// URI Parsing Helpers
// =============================================================================

function parseQuery(uri) {
  const qIdx = uri.indexOf('?');
  if (qIdx === -1) return { base: uri, params: {} };
  const base = uri.substring(0, qIdx);
  const params = {};
  uri.substring(qIdx + 1).split('&').forEach(p => {
    const eqIdx = p.indexOf('=');
    const k = eqIdx === -1 ? p : p.substring(0, eqIdx);
    const v = eqIdx === -1 ? '' : p.substring(eqIdx + 1);
    if (k) params[k] = decodeURIComponent(v);
  });
  return { base, params };
}

// 调用方（如 agent 的 readResourceTemplate）会对路径参数做 encodeURIComponent，
// 而块名里大量出现 `$`、中文、空格；decodeURIComponent 对畸形 % 序列会抛异常，
// 因此退回原值而不是让整个 readResource 失败。
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseTemplateUri(uri) {
  // 先剥离 query（?offset/limit），否则 `([^?]+)$` 永远匹配不上带参数的路径模板
  // —— 这正是 `atlisp://dwg/block-refs/A1?limit=2` 报「资源不存在」的原因。
  const queryIdx = uri.indexOf('?');
  const pathOnly = queryIdx === -1 ? uri : uri.substring(0, queryIdx);

  const entityMatch = pathOnly.match(/^atlisp:\/\/dwg\/entity\/(.+)$/);
  if (entityMatch) return { type: 'entity', handle: safeDecode(entityMatch[1]) };

  const tblMatch = pathOnly.match(/^atlisp:\/\/dwg\/tbl\/(.+)$/);
  if (tblMatch) return { type: 'tbl', tblName: safeDecode(tblMatch[1]) };

  const blockRefMatch = pathOnly.match(/^atlisp:\/\/dwg\/block-refs\/(.+)$/);
  if (blockRefMatch) return { type: 'block-refs', blockName: safeDecode(blockRefMatch[1]) };

  // 具体行业规范：atlisp://standards/architectural 等。
  // 注意 atlisp://standards/drafting、/coding 已有静态条目，但仍走本分支读取，行为一致。
  const standardsMatch = pathOnly.match(/^atlisp:\/\/standards\/(.+)$/);
  if (standardsMatch) return { type: 'standards', key: safeDecode(standardsMatch[1]) };

  return null;
}

// =============================================================================
// Context Bundle
// =============================================================================

/* 一次 RPC 拿齐编排所需的全部上下文。
 *
 * 页面侧（server/pages/agent-ui.src.html 的 relayRpc）和 relay-client 早就有
 * 这个合并包，但**直连部署**（agent → mcp-server）没有：agent 的
 * ContextGatherer 先读 bundle，读不到就回退成 5 次 resources/read。现在把同一
 * 份实现放进服务端，直连也能 1 次往返拿齐。
 *
 * 并发固定 3：CAD COM 读不可重入（实测 8 路并发会返回 "No open document"），
 * 3 是页面与 relay-client 已验证的安全值。 */
const CONTEXT_BUNDLE_URIS = [
  'atlisp://cad/info',
  'atlisp://dwg/name',
  'atlisp://dwg/path',
  'atlisp://dwg/context',
  'atlisp://dwg/analysis?type=summary',
];

/** 并发上限受控的 map：保持输出顺序，异常由 fn 自己处理。 */
export async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const width = Math.max(1, Math.min(limit, items.length));

  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: width }, worker));
  return out;
}

function toResourceResult(uri, data) {
  if (data && data._blob) {
    return {
      contents: [{ uri, mimeType: data.mimeType || 'application/octet-stream', blob: data._blob }],
    };
  }
  return {
    contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data === undefined ? null : data) }],
  };
}

/**
 * 组装 context-bundle。
 *
 * @param {(uri: string) => Promise<any>} readOne 单个资源的读取函数（默认 readResource）
 * @param {Record<string, string>} [params] ?text=1 时附带 text-combined
 * @param {number} [limit] 并发上限
 */
export async function buildContextBundle(readOne, params = {}, limit = 3) {
  const uris = [...CONTEXT_BUNDLE_URIS];

  if (String(params.text || '') === '1') uris.push('atlisp://dwg/text-combined');

  const items = await mapPool(uris, limit, async (uri) => {
    try {
      return { uri, result: toResourceResult(uri, await readOne(uri)) };
    } catch (e) {
      return { uri, error: e.message || String(e) };
    }
  });

  return { items };
}

// =============================================================================
// Public API
// =============================================================================

// 实时状态只作为**追加**信息挂在静态描述后面：早期实现直接替换 description，
// 连“支持哪些参数、和哪个工具分工”都一起丢了，模型看不到用法只能瞎试。
const LIVE_DESCRIPTION_BUILDERS = {
  'atlisp://cad/info': s => `${s.platform || '未知平台'}${s.dwgName ? `，当前文档 ${s.dwgName}` : ''}`,
  'atlisp://dwg/entities': s => `${s.entityCount} 个实体，${s.layerCount} 个图层`,
  'atlisp://dwg/name': s => s.dwgName || '(未命名)',
  'atlisp://dwg/path': s => s.dwgPath || '(图纸尚未保存)',
  'atlisp://dwg/tbl': s => `${s.layerCount} 个图层`,
  'atlisp://dwg/context': s => `${s.dwgName || '(未命名)'}，${s.entityCount} 实体，${s.layerCount} 图层`,
};

/**
 * Returns the current state of resources with live CAD data embedded.
 * Queries CAD for entity counts, layer names, DWG info, etc. and appends the
 * result to each resource description (静态描述保留，见 LIVE_DESCRIPTION_BUILDERS)。
 */
export async function listResources(subscribedUris = []) {
  let snapshot = null;

  // Attempt to get a live CAD snapshot (fast, non-blocking on failure)
  try {
    const isConnected = cad.connected;
    if (isConnected) {
      snapshot = await getCadSnapshot();
    }
  } catch {
    snapshot = null;
  }

  const hasLive = snapshot && snapshot.cadConnected;

  return RESOURCES.map(r => {
    const entry = {
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
      subscribed: subscribedUris.includes(r.uri),
    };

    if (hasLive) {
      const build = LIVE_DESCRIPTION_BUILDERS[r.uri];
      const live = build ? build(snapshot) : '';
      if (live) entry.description = `${r.description}\n【实时】${live}`;
    }

    return entry;
  });
}

/**
 * Reads a resource by URI.
 * Supports both static URIs and template URIs with path parameters.
 */
export async function readResource(uri) {
  const templateMatch = parseTemplateUri(uri);
  if (templateMatch) {
    if (templateMatch.type === 'entity') {
      return await getEntityByHandle(templateMatch.handle);
    }
    if (templateMatch.type === 'tbl') {
      return await getTables({ tbl: templateMatch.tblName });
    }
    if (templateMatch.type === 'block-refs') {
      // 分页下沉到 getBlockRefs（在 CAD 内切片），且响应统一为
      // { total, offset, limit, blockRefs }，便于调用方断言 collected === total。
      const { params } = parseQuery(uri);
      return await getBlockRefs({ blockName: templateMatch.blockName, ...params });
    }
    if (templateMatch.type === 'standards') {
      return getStandardsByKey(templateMatch.key);
    }
  }

  const { base, params } = parseQuery(uri);

  switch (base) {
    case 'atlisp://cad/info':
      return await getCadInfo();
    case 'atlisp://dwg/entities': {
      const entityData = await getEntities(params);
      // Support pagination via offset/limit params
      const offset = parseInt(params.offset, 10) || 0;
      const limit = parseInt(params.limit, 10) || 0;
      if (limit > 0 && Array.isArray(entityData)) {
        return entityData.slice(offset, offset + limit);
      }
      return entityData;
    }
    case 'atlisp://dwg/text-content':
      return await getTextContent(params);
    case 'atlisp://dwg/text-combined':
      return await combineText(params);
    case 'atlisp://dwg/name':
      return await getDwgName();
    case 'atlisp://dwg/path':
      return await getDwgPath();
    case 'atlisp://dwg/block-refs':
      return await getBlockRefs(params);
    case 'atlisp://dwg/tbl':
      return await getTables(params);
    case 'atlisp://cad/dwgs':
      return await getDwgList();
    case 'atlisp://packages':
      return await getPackages({ name: params.name, search: params.search });
    case 'atlisp://platforms':
      return getPlatforms();
    case 'atlisp://verification/matrix': {
      const cadState = cad.connected
        ? { connected: true, platform: cad.getPlatform?.(), version: cad.getVersion?.() }
        : { connected: false };
      return buildVerificationMatrixReport({ cadState });
    }
    case 'atlisp://standards':
      return listAvailableStandards();
    case 'atlisp://standards/drafting':
      return getDraftingStandards();
    case 'atlisp://standards/coding':
      return getCodingStandards();
    case 'atlisp://cad/events':
      return await getCadEvents(params);
    case 'atlisp://dwg/context':
      return await getDwgContext();
    case 'atlisp://dwg/context-bundle':
      return await buildContextBundle(readResource, params);
    case 'atlisp://tools/relationships':
      return getToolRelationships();
    case 'atlisp://dwg/analysis':
      return await getDrawingAnalysis(params);
    case 'atlisp://dwg/frames':
      // 图框识别：?layer=&minSize=&scales=&tolRatio=&tolLen=&includeInner=&includeUnmatched=&includeLines=&offset=&limit=
      return await getFrames(params);
    case 'atlisp://tools/categories':
      return getToolCategories();
    case 'atlisp://tools/industries':
      return getToolIndustries(params.name);
    case 'atlisp://dwg/standards/check':
      return await checkDrawingStandards();
    case 'atlisp://system/cad-status':
      return await getCadStatus();
    default:
      throw new Error(`资源不存在: ${uri}`);
  }
}

export { RESOURCES, clearCache };
