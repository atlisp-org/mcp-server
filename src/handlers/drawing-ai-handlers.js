// =============================================================================
// drawing-ai-handlers.js — @lisp AI 绘图/审查 MCP 侧 MVP（P0-A / P0-C）
//
// 契约：
//   - atlisp.design-spec.v1（packages/docs/schemas/atlisp.design-spec.v1.schema.json）
//   - atlisp.drawing-facts.v1（packages/docs/schemas/atlisp.drawing-facts.v1.schema.json）
//
// 工具（均不自由生成/执行 LLM 代码）：
//   - design_spec_validate : 纯 JS 校验 Spec
//   - drawing_verify       : 确定性验收 checks（只读，含 review_items/evidence_coverage/confidence_min 语义复核）
//   - drawing_diff         : 两个 facts 的差异（纯 JS）
//   - drawing_check_rules  : 确定性基础规则 + 可选 CAD 内 at-validate（只读）
//   - design_spec_apply    : 默认 dryRun 生成执行计划；基础图元与专业对象适配器可 entmake 执行并含 handle/bbox 证据与失败回滚
// =============================================================================
import { cad } from '../cad.js';
import { log } from '../logger.js';
import { parseLispRecursive, escapeLispString } from '../handler-utils.js';
import { validateLispCode } from '../lisp-security.js';
import { ensureCad } from './resource-utils.js';
import { drawingExtractFacts } from './review-handlers.js';
import {
  insunitsCode, insunitsInfo, parseScaleString, resolveLayerColor, lineweightToDxf,
} from './drafting-conventions.js';

export const DESIGN_SPEC_SCHEMA = 'atlisp.design-spec.v1';
export const DRAWING_FACTS_SCHEMA = 'atlisp.drawing-facts.v1';
export const VERIFY_CHECK_KINDS = [
  'entity_count', 'layer_present', 'text_present',
  'element_exists', 'bbox_inside', 'rule_set', 'screenshot',
  'review_items', 'evidence_coverage', 'confidence_min',
];
const SEMANTIC_FACT_TYPES = ['rooms', 'doors', 'windows', 'grids'];
const FACT_OBJECT_TYPES = [...SEMANTIC_FACT_TYPES, 'frames', 'elevations'];
const FACT_SEVERITY_ORDER = { info: 0, warning: 1, error: 2, critical: 3 };
const SPEC_MODES = ['create', 'modify', 'annotate'];
const SHEET_ORIENTATIONS = ['landscape', 'portrait'];
const OPERATION_KINDS = ['create', 'update', 'delete'];
const DISCLAIMER = '自检结果，不替代专业审查';

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function asObject(v) {
  return isPlainObject(v) ? v : {};
}

function safeString(v, fallback = '') {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
}

function finiteNumber(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isBBox4(v) {
  return Array.isArray(v) && v.length === 4
    && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

function structuredResult(payload, { isError = false } = {}) {
  const out = {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
  if (isError) out.isError = true;
  return out;
}

function summarizeIssues(issues) {
  const bySeverity = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const it of issues) {
    const sev = bySeverity[it.severity] !== undefined ? it.severity : 'warning';
    bySeverity[sev] += 1;
  }
  return {
    total: issues.length,
    critical_count: bySeverity.critical,
    error_count: bySeverity.error,
    warning_count: bySeverity.warning,
    info_count: bySeverity.info,
    by_severity: bySeverity,
  };
}

async function loadFacts(params = {}) {
  if (params.facts !== undefined && params.facts !== null) {
    if (!isPlainObject(params.facts)) {
      return { error: 'facts 必须是 atlisp.drawing-facts.v1 对象' };
    }
    const facts = params.facts;
    if (facts.schema !== undefined && facts.schema !== DRAWING_FACTS_SCHEMA) {
      return { error: `facts.schema 必须为 ${DRAWING_FACTS_SCHEMA}，实际为 ${String(facts.schema)}` };
    }
    return { facts, source: 'provided' };
  }
  try {
    const res = await drawingExtractFacts({
      maxDimensions: params.maxDimensions,
      maxTexts: params.maxTexts,
      maxGeometry: params.maxGeometry,
      maxTables: params.maxTables,
      maxTableRows: params.maxTableRows,
      maxTableCols: params.maxTableCols,
      maxInserts: params.maxInserts,
      maxPolygons: params.maxPolygons,
      includeFrames: params.includeFrames,
    });
    if (res && res.isError) {
      return { error: safeString(res.content?.[0]?.text, '提取图纸事实失败') };
    }
    if (!isPlainObject(res?.structuredContent)) {
      return { error: '提取图纸事实失败：没有结构化结果' };
    }
    return { facts: res.structuredContent, source: 'cad' };
  } catch (e) {
    log(`loadFacts error: ${e.message}`);
    return { error: `提取图纸事实失败: ${e.message}` };
  }
}

// =============================================================================
// 1) design_spec_validate — 纯 JS 校验 atlisp.design-spec.v1
// =============================================================================

/**
 * 校验 atlisp.design-spec.v1。
 * @returns {{valid: boolean, errors: Array<{path: string, code: string, message: string}>, warnings: Array<{path: string, code: string, message: string}>}}
 */
export function validateDesignSpec(spec) {
  const errors = [];
  const warnings = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const warn = (path, code, message) => warnings.push({ path, code, message });

  if (!isPlainObject(spec)) {
    err('$', 'E_TYPE', 'spec 必须是 JSON 对象');
    return { valid: false, errors, warnings };
  }
  if (spec.schema !== DESIGN_SPEC_SCHEMA) {
    err('schema', 'E_SCHEMA', `schema 必须为 ${DESIGN_SPEC_SCHEMA}`);
  }
  for (const key of ['generated', 'intent', 'discipline', 'units']) {
    if (typeof spec[key] !== 'string' || spec[key].trim() === '') {
      err(key, 'E_REQUIRED', `缺少必填字符串字段 ${key}`);
    }
  }
  if (!SPEC_MODES.includes(spec.mode)) {
    err('mode', 'E_ENUM', `mode 必须是 ${SPEC_MODES.join('|')} 之一`);
  }
  if (spec.scale !== undefined && typeof spec.scale !== 'string') {
    err('scale', 'E_TYPE', 'scale 必须是字符串');
  }
  if (spec.provenance !== undefined && !isPlainObject(spec.provenance)) {
    err('provenance', 'E_TYPE', 'provenance 必须是对象');
  }

  if (!isPlainObject(spec.sheet)) {
    err('sheet', 'E_REQUIRED', '缺少 sheet 对象（需含 size/orientation）');
  } else {
    if (typeof spec.sheet.size !== 'string' || spec.sheet.size.trim() === '') {
      err('sheet.size', 'E_REQUIRED', 'sheet.size 必须是非空字符串');
    }
    if (!SHEET_ORIENTATIONS.includes(spec.sheet.orientation)) {
      err('sheet.orientation', 'E_ENUM', `sheet.orientation 必须是 ${SHEET_ORIENTATIONS.join('|')} 之一`);
    }
    if (spec.sheet.titleblock !== undefined && spec.sheet.titleblock !== null
      && !isPlainObject(spec.sheet.titleblock)) {
      err('sheet.titleblock', 'E_TYPE', 'sheet.titleblock 必须是对象或 null');
    }
    if (spec.sheet.layer_map !== undefined && !isPlainObject(spec.sheet.layer_map)) {
      err('sheet.layer_map', 'E_TYPE', 'sheet.layer_map 必须是对象');
    }
  }

  if (spec.coordinate_system !== undefined) {
    if (!isPlainObject(spec.coordinate_system)) {
      err('coordinate_system', 'E_TYPE', 'coordinate_system 必须是对象');
    } else {
      const cs = spec.coordinate_system;
      if (cs.origin !== undefined
        && (!Array.isArray(cs.origin) || cs.origin.some((v) => typeof v !== 'number' || !Number.isFinite(v)))) {
        err('coordinate_system.origin', 'E_TYPE', 'origin 必须是数字数组');
      }
      for (const k of ['rotation', 'grid_x_spacing', 'grid_y_spacing']) {
        if (cs[k] !== undefined && (typeof cs[k] !== 'number' || !Number.isFinite(cs[k]))) {
          err(`coordinate_system.${k}`, 'E_TYPE', `${k} 必须是数字`);
        }
      }
    }
  }

  // layers（图层引用基准）
  const layerNames = new Set();
  if (!Array.isArray(spec.layers)) {
    err('layers', 'E_REQUIRED', 'layers 必须是数组');
  } else {
    spec.layers.forEach((layer, i) => {
      const p = `layers[${i}]`;
      if (!isPlainObject(layer)) {
        err(p, 'E_TYPE', '图层必须是对象');
        return;
      }
      if (typeof layer.name !== 'string' || layer.name.trim() === '') {
        err(`${p}.name`, 'E_REQUIRED', '图层缺少必填字段 name');
        return;
      }
      if (layerNames.has(layer.name)) {
        err(`${p}.name`, 'E_DUPLICATE_LAYER', `图层名重复: ${layer.name}`);
      }
      layerNames.add(layer.name);
      if (layer.color !== undefined && typeof layer.color !== 'string' && !Number.isInteger(layer.color)) {
        err(`${p}.color`, 'E_TYPE', 'color 必须是字符串或整数');
      }
      if (layer.linetype !== undefined && typeof layer.linetype !== 'string') {
        err(`${p}.linetype`, 'E_TYPE', 'linetype 必须是字符串');
      }
      if (layer.lineweight !== undefined
        && (typeof layer.lineweight !== 'number' || !Number.isFinite(layer.lineweight) || layer.lineweight < 0)) {
        err(`${p}.lineweight`, 'E_TYPE', 'lineweight 必须是非负数字');
      }
      if (layer.category !== undefined && typeof layer.category !== 'string') {
        err(`${p}.category`, 'E_TYPE', 'category 必须是字符串');
      }
    });
  }
  if (isPlainObject(spec.sheet) && isPlainObject(spec.sheet.layer_map)) {
    for (const [k, v] of Object.entries(spec.sheet.layer_map)) {
      if (typeof v !== 'string') {
        err(`sheet.layer_map.${k}`, 'E_TYPE', 'layer_map 的值必须是字符串');
      } else if (layerNames.size > 0 && !layerNames.has(v)) {
        warn(`sheet.layer_map.${k}`, 'W_LAYER_MAP_UNDECLARED', `layer_map 引用了未在 layers 声明的图层: ${v}`);
      }
    }
  }

  // elements（id 唯一 + 图层引用）
  const elementIds = new Set();
  if (!Array.isArray(spec.elements)) {
    err('elements', 'E_REQUIRED', 'elements 必须是数组');
  } else {
    spec.elements.forEach((el, i) => {
      const p = `elements[${i}]`;
      if (!isPlainObject(el)) {
        err(p, 'E_TYPE', '元素必须是对象');
        return;
      }
      if (typeof el.type !== 'string' || el.type.trim() === '') {
        err(`${p}.type`, 'E_REQUIRED', '元素缺少必填字段 type');
      }
      if (el.id !== undefined) {
        if (typeof el.id !== 'string' || el.id.trim() === '') {
          err(`${p}.id`, 'E_TYPE', '元素 id 必须是非空字符串');
        } else if (elementIds.has(el.id)) {
          err(`${p}.id`, 'E_DUPLICATE_ID', `元素 id 重复: ${el.id}`);
        } else {
          elementIds.add(el.id);
        }
      }
      if (el.layer !== undefined) {
        if (typeof el.layer !== 'string') {
          err(`${p}.layer`, 'E_TYPE', 'layer 必须是字符串');
        } else if (el.layer !== '0' && layerNames.size > 0 && !layerNames.has(el.layer)) {
          warn(`${p}.layer`, 'W_LAYER_UNDECLARED', `元素 ${el.id || i} 引用未在 layers 声明的图层: ${el.layer}`);
        }
      }
      if (el.params !== undefined && !isPlainObject(el.params)) {
        err(`${p}.params`, 'E_TYPE', 'params 必须是对象');
      }
      if (el.geometry !== undefined && !isPlainObject(el.geometry)) {
        err(`${p}.geometry`, 'E_TYPE', 'geometry 必须是对象');
      }
      if (el.text !== undefined && typeof el.text !== 'string') {
        err(`${p}.text`, 'E_TYPE', 'text 必须是字符串');
      }
      if (el.confidence !== undefined
        && (typeof el.confidence !== 'number' || !Number.isFinite(el.confidence)
          || el.confidence < 0 || el.confidence > 1)) {
        err(`${p}.confidence`, 'E_RANGE', 'confidence 必须在 0~1 之间');
      }
    });
  }

  // constraints（target 必须引用已声明 element id 或 layer）
  const constraintIds = new Set();
  if (spec.constraints !== undefined) {
    if (!Array.isArray(spec.constraints)) {
      err('constraints', 'E_TYPE', 'constraints 必须是数组');
    } else {
      spec.constraints.forEach((c, i) => {
        const p = `constraints[${i}]`;
        if (!isPlainObject(c)) {
          err(p, 'E_TYPE', '约束必须是对象');
          return;
        }
        if (typeof c.type !== 'string' || c.type.trim() === '') {
          err(`${p}.type`, 'E_REQUIRED', '约束缺少必填字段 type');
        }
        if (c.id !== undefined) {
          if (typeof c.id !== 'string' || c.id.trim() === '') {
            err(`${p}.id`, 'E_TYPE', '约束 id 必须是非空字符串');
          } else if (constraintIds.has(c.id)) {
            err(`${p}.id`, 'E_DUPLICATE_ID', `约束 id 重复: ${c.id}`);
          } else {
            constraintIds.add(c.id);
          }
        }
        if (c.target !== undefined && c.target !== null) {
          const isArr = Array.isArray(c.target);
          const targets = isArr ? c.target : [c.target];
          targets.forEach((t, ti) => {
            const tp = isArr ? `${p}.target[${ti}]` : `${p}.target`;
            if (typeof t !== 'string' || t.trim() === '') {
              err(tp, 'E_TYPE', 'constraint target 必须是非空字符串');
              return;
            }
            if (!elementIds.has(t) && !layerNames.has(t)) {
              err(tp, 'E_CONSTRAINT_TARGET', `约束目标不存在（既不是 element id 也不是图层名）: ${t}`);
            }
          });
        }
        if (c.value !== undefined && c.value !== null) {
          const vt = typeof c.value;
          if (!['number', 'string', 'object'].includes(vt)) {
            err(`${p}.value`, 'E_TYPE', 'value 必须是数字/字符串/数组/null');
          } else if (vt === 'object' && !Array.isArray(c.value)) {
            err(`${p}.value`, 'E_TYPE', 'value 必须是数字/字符串/数组/null');
          }
        }
      });
    }
  }

  // operations（可选）
  if (spec.operations !== undefined) {
    if (!Array.isArray(spec.operations)) {
      err('operations', 'E_TYPE', 'operations 必须是数组');
    } else {
      spec.operations.forEach((op, i) => {
        const p = `operations[${i}]`;
        if (!isPlainObject(op)) {
          err(p, 'E_TYPE', 'operation 必须是对象');
          return;
        }
        if (!OPERATION_KINDS.includes(op.op)) {
          err(`${p}.op`, 'E_ENUM', `op 必须是 ${OPERATION_KINDS.join('|')} 之一`);
        }
        if (op.target !== undefined && op.target !== null && typeof op.target !== 'string') {
          err(`${p}.target`, 'E_TYPE', 'target 必须是字符串或 null');
        }
        if (op.element !== undefined && op.element !== null && !isPlainObject(op.element)) {
          err(`${p}.element`, 'E_TYPE', 'element 必须是对象或 null');
        }
        if (op.params !== undefined && !isPlainObject(op.params)) {
          err(`${p}.params`, 'E_TYPE', 'params 必须是对象');
        }
      });
    }
  }

  // checks（kind 已知性 + 参数类型）
  if (!Array.isArray(spec.checks)) {
    err('checks', 'E_REQUIRED', 'checks 必须是数组');
  } else {
    spec.checks.forEach((ck, i) => {
      const p = `checks[${i}]`;
      if (!isPlainObject(ck)) {
        err(p, 'E_TYPE', '检查项必须是对象');
        return;
      }
      if (typeof ck.kind !== 'string' || ck.kind.trim() === '') {
        err(`${p}.kind`, 'E_REQUIRED', '检查项缺少必填字段 kind');
        return;
      }
      if (!VERIFY_CHECK_KINDS.includes(ck.kind)) {
        warn(`${p}.kind`, 'W_CHECK_UNKNOWN_KIND', `未知检查类型 ${ck.kind}，drawing_verify 将返回 unsupported`);
      }
      if (ck.params !== undefined && !isPlainObject(ck.params)) {
        err(`${p}.params`, 'E_TYPE', 'params 必须是对象');
      }
      if (ck.required !== undefined && typeof ck.required !== 'boolean') {
        err(`${p}.required`, 'E_TYPE', 'required 必须是布尔值');
      }
      if (!isPlainObject(ck.params)) return;
      if (ck.kind === 'bbox_inside') {
        for (const k of ['bbox', 'container']) {
          if (ck.params[k] !== undefined && ck.params[k] !== null && !isBBox4(ck.params[k])) {
            err(`${p}.params.${k}`, 'E_TYPE', `${k} 必须是 4 个数字 [x1,y1,x2,y2]`);
          }
        }
      }
      if (ck.kind === 'entity_count') {
        for (const k of ['min', 'max', 'count']) {
          if (ck.params[k] !== undefined && ck.params[k] !== null
            && (typeof ck.params[k] !== 'number' || !Number.isFinite(ck.params[k]))) {
            err(`${p}.params.${k}`, 'E_TYPE', `${k} 必须是数字`);
          }
        }
      }
      if (ck.kind === 'review_items') {
        for (const k of ['max', 'maxCount', 'limit']) {
          if (ck.params[k] === undefined || ck.params[k] === null) continue;
          if (typeof ck.params[k] !== 'number' || !Number.isFinite(ck.params[k])) {
            err(`${p}.params.${k}`, 'E_TYPE', `${k} 必须是数字`);
          } else if (ck.params[k] < 0) {
            err(`${p}.params.${k}`, 'E_RANGE', `${k} 必须是非负数字`);
          }
        }
        const sev = ck.params.severity ?? ck.params.minSeverity;
        if (sev !== undefined && sev !== null && !Object.prototype.hasOwnProperty.call(FACT_SEVERITY_ORDER, safeString(sev).toLowerCase())) {
          err(`${p}.params.severity`, 'E_ENUM', `severity 必须是 ${Object.keys(FACT_SEVERITY_ORDER).join('|')} 之一`);
        }
        if (ck.params.kinds !== undefined && (!Array.isArray(ck.params.kinds)
          || ck.params.kinds.some((v) => typeof v !== 'string'))) {
          err(`${p}.params.kinds`, 'E_TYPE', 'kinds 必须是字符串数组');
        }
      }
      if (ck.kind === 'evidence_coverage' || ck.kind === 'confidence_min') {
        const coverageKeys = ck.kind === 'evidence_coverage'
          ? ['minCoverage', 'min_coverage', 'coverage', 'min']
          : ['minConfidence', 'min_confidence', 'min', 'threshold'];
        for (const k of coverageKeys) {
          if (ck.params[k] === undefined || ck.params[k] === null) continue;
          if (typeof ck.params[k] !== 'number' || !Number.isFinite(ck.params[k])) {
            err(`${p}.params.${k}`, 'E_TYPE', `${k} 必须是数字`);
          } else if (ck.params[k] < 0 || ck.params[k] > 1) {
            err(`${p}.params.${k}`, 'E_RANGE', `${k} 必须在 0~1 之间`);
          }
        }
        if (ck.params.types !== undefined) {
          const typesList = Array.isArray(ck.params.types)
            ? ck.params.types
            : (typeof ck.params.types === 'string' ? [ck.params.types] : null);
          if (!typesList) {
            err(`${p}.params.types`, 'E_TYPE', 'types 必须是语义对象类型数组');
          } else if (typesList.some((t) => !FACT_OBJECT_TYPES.includes(safeString(t)))) {
            err(`${p}.params.types`, 'E_ENUM', `types 只能包含 ${FACT_OBJECT_TYPES.join('|')}`);
          }
        }
        if (ck.kind === 'confidence_min' && ck.params.allowMissing !== undefined
          && typeof ck.params.allowMissing !== 'boolean') {
          err(`${p}.params.allowMissing`, 'E_TYPE', 'allowMissing 必须是布尔值');
        }
      }
    });
  }

  return { valid: errors.length === 0, errors, warnings };
}

export async function designSpecValidate(params = {}) {
  const result = validateDesignSpec(params?.spec);
  return structuredResult({
    valid: result.valid,
    schema: DESIGN_SPEC_SCHEMA,
    errors: result.errors,
    warnings: result.warnings,
    summary: {
      error_count: result.errors.length,
      warning_count: result.warnings.length,
    },
  });
}

// =============================================================================
// 2) 确定性基础规则（drawing_check_rules / drawing_verify:rule_set 共用）
// =============================================================================

const RULE_IDS = [
  'text-height-min', 'text-height-max', 'allowed-layers',
  'lineweight', 'closed-polygon',
  // 专业几何/语义/标注/图表规则（P1-8）
  'boundary-closed', 'bbox-overlap', 'out-of-bounds',
  'opening-owner', 'pipe-connectivity',
  'annotation-duplicate', 'annotation-missing', 'table-consistency',
  // 标注/表格/图框/布局深化规则（P1-9）
  'annotation-collision', 'dimension-chain', 'axis-number', 'room-area',
  'opening-number', 'elevation-annotation', 'schedule-completeness',
  'titleblock-fields', 'drawing-catalog', 'viewport-layout',
  // 几何质量门控规则（EQ-P0-1：压字/压线/越界/残留/断链）
  'text-overlap', 'text-line-collision', 'bbox-out-of-frame',
  'text-residue-blacklist', 'unresolved-image',
];

const DEFAULT_TEXT_LINE_IGNORE_LAYERS = ['DEFPOINTS', 'GRID', 'FRAME', 'TITLE'];
const DEFAULT_RESIDUE_BLACKLIST = [
  '/\\bAI\\b/',
  '/\\bAIGC\\b/',
  '/\\bLLM\\b/',
  'ChatGPT', 'Claude', 'DeepSeek', 'Gemini', 'Copilot', 'Midjourney',
  'Stable Diffusion', 'DALL-E', 'DALL·E',
  '人工智能', '大模型', '生成器', '自动生成', 'AI生成', 'AI 生成',
];

function rectOfBBox(raw) {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const nums = raw.slice(0, 4).map((v) => Number(v));
  if (!nums.every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = nums;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

function pointsOfEntity(e) {
  const g = asObject(e?.geometry);
  const raw = Array.isArray(g.points) ? g.points
    : (Array.isArray(e?.points) ? e.points : null);
  const pts = [];
  if (raw) {
    for (const p of raw) {
      if (Array.isArray(p) && p.length >= 2) {
        const x = Number(p[0]);
        const y = Number(p[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
      } else if (isPlainObject(p)) {
        const x = finiteNumber(p.x);
        const y = finiteNumber(p.y);
        if (x !== null && y !== null) pts.push([x, y]);
      }
    }
  }
  const start = Array.isArray(g.start) ? g.start : (Array.isArray(e?.start) ? e.start : null);
  const end = Array.isArray(g.end) ? g.end : (Array.isArray(e?.end) ? e.end : null);
  if (pts.length === 0 && start && end) {
    const s = [Number(start[0]), Number(start[1])];
    const en = [Number(end[0]), Number(end[1])];
    if (s.every(Number.isFinite) && en.every(Number.isFinite)) {
      pts.push(s, en);
    }
  }
  return pts;
}

function bboxOfEntity(e) {
  const direct = rectOfBBox(e?.bbox) || rectOfBBox(e?.geometry?.bbox);
  if (direct) return direct;
  const pts = pointsOfEntity(e);
  if (pts.length >= 2) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return null;
}

function pointOfItem(item) {
  const bbox = rectOfBBox(item?.bbox);
  if (bbox) return { x: (bbox[0] + bbox[2]) / 2, y: (bbox[1] + bbox[3]) / 2, bbox };
  const x = finiteNumber(item?.x);
  const y = finiteNumber(item?.y);
  if (x !== null && y !== null) return { x, y, bbox: null };
  return null;
}

function overlapArea(a, b) {
  const ix = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const iy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (ix <= 0 || iy <= 0) return 0;
  return ix * iy;
}

function bboxArea(b) {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function pointInBBox(x, y, b, tol = 0) {
  return x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
}

const PIPE_LAYER_RE = /(^|[-_ ])(pipe|piping|plumbing|drain|supply|duct|hvac|mep|pipe_?run|管线|管道|给水|排水|暖通|风管)([-_ ]|$)/i;

const TITLEBLOCK_RULE_FIELDS = [
  { key: 'number', re: /^(图号|图号\/版本|number|drawing[_ ]?no\.?|drawing[_ ]?number|sheet[_ ]?no\.?)$/i },
  { key: 'title', re: /^(图名|名称|工程名|title|name|drawing[_ ]?name)$/i },
  { key: 'scale', re: /^(比例|scale)$/i },
  { key: 'date', re: /^(日期|设计日期|出图日期|date|drawn[_ ]?date|issue[_ ]?date)$/i },
  { key: 'designer', re: /^(设计|设计人|制图|制图人|designer|drawn[_ ]?by|design[_ ]?by)$/i },
  { key: 'checker', re: /^(审核|审核人|校对|校对者|checker|checked[_ ]?by|approved[_ ]?by)$/i },
];

const SCHEDULE_HEADER_PATTERNS = {
  door_window: /门窗表|门窗明细|门表|窗表|door.*window|window.*schedule/i,
  material: /材料表|材料明细|材料汇总|material.*schedule|material.*list/i,
  equipment: /设备表|设备明细|设备汇总|equipment.*schedule|equipment.*list/i,
  catalog: /图纸目录|目录|drawing.*list|sheet.*list|sheet.*index/i,
};

function normalizeTableRows(table) {
  return asArray(table?.rows)
    .map((row) => (Array.isArray(row) ? row.map((c) => safeString(c).trim()) : []))
    .filter((row) => row.length > 0);
}

function findHeaderRow(rows) {
  // 优先选择含多个表头单元格的行，跳过仅有一个标题单元格的表格标题行
  for (let i = 0; i < Math.min(rows.length, 6); i += 1) {
    if (rows[i].filter((c) => c !== '').length >= 2) return i;
  }
  for (let i = 0; i < Math.min(rows.length, 6); i += 1) {
    if (rows[i].filter((c) => c !== '').length >= 1) return i;
  }
  return -1;
}

function classifyScheduleTable(table) {
  const rows = normalizeTableRows(table);
  const headText = rows.slice(0, 2).flat().join(' ');
  let type = null;
  for (const [key, re] of Object.entries(SCHEDULE_HEADER_PATTERNS)) {
    if (re.test(headText)) { type = key; break; }
  }
  if (!type) return null;
  const headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) {
    return { type, problems: [{ type: 'EMPTY_TABLE', reason: '表格没有表头/数据行' }], dataRows: [], numberValues: [] };
  }
  const headers = rows[headerIdx];
  const dataRows = rows.slice(headerIdx + 1).filter((r) => r.some((c) => c !== ''));
  const required = type === 'door_window'
    ? [
        { key: 'number', re: /编号|代号|门窗编号|number|no\.?|code|mark/i },
        { key: 'width', re: /宽|width/i },
        { key: 'height', re: /高|height/i },
        { key: 'qty', re: /数量|樘|qty|count/i },
      ]
    : type === 'material' || type === 'equipment'
      ? [
          { key: 'name', re: /名称|型号|材料|设备|name|model/i },
          { key: 'qty', re: /数量|qty|count|合计/i },
        ]
      : [
          { key: 'number', re: /图号|编号|序号|no\.?|number/i },
          { key: 'title', re: /图名|名称|title|name/i },
        ];
  const problems = [];
  const colIndex = {};
  for (const req of required) {
    const idx = headers.findIndex((h) => req.re.test(h));
    if (idx < 0) problems.push({ type: 'MISSING_COLUMN', column: req.key });
    else colIndex[req.key] = idx;
  }
  const numberIdx = colIndex.number;
  const numberValues = numberIdx !== undefined
    ? dataRows.map((r) => safeString(r[numberIdx]).trim()).filter(Boolean)
    : [];
  if (dataRows.length === 0) problems.push({ type: 'EMPTY_SCHEDULE' });
  else if (required.every((r) => r.key === 'number' || r.key === 'title')
    && numberValues.length === 0) {
    problems.push({ type: 'EMPTY_SCHEDULE' });
  }
  return { type, problems, dataRows, numberValues, headers, colIndex };
}


// ---- EQ-P0-1 几何质量门控辅助：文字包围盒/旋转、多边形相交、线段与引用判定 ----

function signedPolygonArea(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function ensureCcwPolygon(poly) {
  return signedPolygonArea(poly) < 0 ? [...poly].reverse() : poly;
}

function polygonBBox(poly) {
  if (!Array.isArray(poly) || poly.length === 0) return null;
  const xs = poly.map((pt) => pt[0]);
  const ys = poly.map((pt) => pt[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function polygonAreaAbs(poly) {
  return Math.abs(signedPolygonArea(poly));
}

function clipConvexPolygons(subjectPoly, clipPoly) {
  const clip = ensureCcwPolygon(clipPoly);
  let output = [...subjectPoly];
  for (let i = 0; i < clip.length && output.length > 0; i += 1) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const intersect = (p, q) => {
      const sp = side(p);
      const sq = side(q);
      const denom = sp - sq;
      if (Math.abs(denom) < 1e-12) return [p[0], p[1]];
      const t = sp / denom;
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    };
    for (let j = 0; j < input.length; j += 1) {
      const cur = input[j];
      const prev = input[(j + input.length - 1) % input.length];
      const curIn = side(cur) >= -1e-9;
      const prevIn = side(prev) >= -1e-9;
      if (curIn) {
        if (!prevIn) output.push(intersect(prev, cur));
        output.push(cur);
      } else if (prevIn) {
        output.push(intersect(prev, cur));
      }
    }
  }
  return output;
}

function polygonOverlapArea(a, b) {
  if (!a || !b || a.length < 3 || b.length < 3) return 0;
  const ba = polygonBBox(a);
  const bb = polygonBBox(b);
  if (!ba || !bb || overlapArea(ba, bb) <= 0) return 0;
  const inter = clipConvexPolygons(a, b);
  if (!inter || inter.length < 3) return 0;
  return polygonAreaAbs(inter);
}

function pointInConvexPolygon(pt, poly) {
  const ccw = ensureCcwPolygon(poly);
  for (let i = 0; i < ccw.length; i += 1) {
    const a = ccw[i];
    const b = ccw[(i + 1) % ccw.length];
    const cross = (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0]);
    if (cross < -1e-9) return false;
  }
  return true;
}

function segmentsIntersect(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))
    && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSeg = (p, q, r) => Math.min(p[0], q[0]) - 1e-9 <= r[0] && r[0] <= Math.max(p[0], q[0]) + 1e-9
    && Math.min(p[1], q[1]) - 1e-9 <= r[1] && r[1] <= Math.max(p[1], q[1]) + 1e-9;
  if (Math.abs(d1) <= 1e-9 && onSeg(c, d, a)) return true;
  if (Math.abs(d2) <= 1e-9 && onSeg(c, d, b)) return true;
  if (Math.abs(d3) <= 1e-9 && onSeg(a, b, c)) return true;
  if (Math.abs(d4) <= 1e-9 && onSeg(a, b, d)) return true;
  return false;
}

function segmentIntersectsPolygon(seg, poly) {
  if (!seg || !poly || poly.length < 3) return false;
  const [a, b] = seg;
  if (pointInConvexPolygon(a, poly) || pointInConvexPolygon(b, poly)) return true;
  for (let i = 0; i < poly.length; i += 1) {
    const c = poly[i];
    const d = poly[(i + 1) % poly.length];
    if (segmentsIntersect(a, b, c, d)) return true;
  }
  return false;
}

function textContentForBox(t) {
  return safeString(t?.content ?? t?.text ?? t?.value);
}

function textAnchorOf(t) {
  const g = asObject(t?.geometry);
  const x = finiteNumber(t?.x ?? g.x ?? t?.position?.[0]);
  const y = finiteNumber(t?.y ?? g.y ?? t?.position?.[1]);
  if (x === null || y === null) return null;
  return { x, y };
}

function normalizeHAlign(raw) {
  if (raw === null || raw === undefined || raw === '') return 'left';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw === 1) return 'center';
    if (raw === 2) return 'right';
    return 'left';
  }
  const s = safeString(raw).trim().toLowerCase();
  if (/^(center|centre|middle|mc|c|tc|bc|居中|中心)$/.test(s)) return 'center';
  if (/^(right|r|mr|tr|br|右|靠右)$/.test(s)) return 'right';
  if (/^(left|l|ml|tl|bl|左|靠左)$/.test(s)) return 'left';
  if (/center|居中|中心/.test(s)) return 'center';
  if (/right|靠右|右/.test(s)) return 'right';
  return 'left';
}

function normalizeVAlign(raw) {
  if (raw === null || raw === undefined || raw === '') return 'baseline';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw === 2 || raw === 1) return 'middle';
    if (raw === 3) return 'top';
    return 'baseline';
  }
  const s = safeString(raw).trim().toLowerCase();
  if (/^(middle|mid|m|mc|center|centre|居中|中间)$/.test(s)) return 'middle';
  if (/^(top|t|tc|上|顶部)$/.test(s)) return 'top';
  if (/^(bottom|b|bc|下|底部)$/.test(s)) return 'bottom';
  if (/middle|mid|中间/.test(s)) return 'middle';
  if (/top|顶部/.test(s)) return 'top';
  return 'baseline';
}

function textBoxOf(t, { defaultHeight = 3 } = {}) {
  const explicit = rectOfBBox(t?.bbox) || rectOfBBox(t?.geometry?.bbox);
  if (explicit) {
    const poly = [
      [explicit[0], explicit[1]], [explicit[2], explicit[1]],
      [explicit[2], explicit[3]], [explicit[0], explicit[3]],
    ];
    return {
      bbox: explicit,
      poly,
      explicit_bbox: true,
      height: Math.max(0, explicit[3] - explicit[1]),
      content: textContentForBox(t),
      anchor: null,
      rotation: 0,
      align: { h: 'left', v: 'baseline' },
    };
  }
  const anchor = textAnchorOf(t);
  if (!anchor) return null;
  const content = textContentForBox(t);
  const g = asObject(t?.geometry);
  const rawHeight = finiteNumber(t?.height ?? g.height ?? t?.text_height);
  const h = rawHeight !== null && rawHeight > 0 ? rawHeight : defaultHeight;
  const explicitWidth = finiteNumber(t?.width ?? g.width ?? t?.box_width);
  const chars = Array.from(content.trim()).length;
  const w = explicitWidth !== null && explicitWidth > 0
    ? explicitWidth
    : Math.max(h, Math.max(1, chars) * h * 0.65);

  const alignRaw = t?.align ?? t?.alignment ?? g.align ?? g.alignment;
  let hRaw = t?.halign ?? t?.horizontal_alignment ?? t?.align_h ?? g.halign;
  let vRaw = t?.valign ?? t?.vertical_alignment ?? t?.align_v ?? g.valign;
  if (isPlainObject(alignRaw)) {
    if (hRaw === undefined || hRaw === null) hRaw = alignRaw.horizontal ?? alignRaw.h ?? alignRaw.x;
    if (vRaw === undefined || vRaw === null) vRaw = alignRaw.vertical ?? alignRaw.v ?? alignRaw.y;
  } else if (typeof alignRaw === 'string') {
    const s = alignRaw.trim().toLowerCase();
    if (hRaw === undefined || hRaw === null) hRaw = alignRaw;
    if ((vRaw === undefined || vRaw === null) && /^(middle|mid|mc|center_middle)$/.test(s)) vRaw = 'middle';
  }
  const hAlign = normalizeHAlign(hRaw);
  const vAlign = normalizeVAlign(vRaw);
  let x0 = 0;
  let x1 = w;
  if (hAlign === 'center') { x0 = -w / 2; x1 = w / 2; } else if (hAlign === 'right') { x0 = -w; x1 = 0; }
  let y0 = 0;
  let y1 = h;
  if (vAlign === 'middle') { y0 = -h / 2; y1 = h / 2; } else if (vAlign === 'top') { y0 = -h; y1 = 0; }

  const rotation = finiteNumber(t?.rotation ?? g.rotation ?? t?.angle) ?? 0;
  const rad = rotation * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const poly = local.map(([lx, ly]) => [
    anchor.x + lx * cos - ly * sin,
    anchor.y + lx * sin + ly * cos,
  ]);
  return {
    bbox: polygonBBox(poly),
    poly,
    explicit_bbox: false,
    height: h,
    width: w,
    content,
    anchor,
    rotation,
    align: { h: hAlign, v: vAlign },
  };
}

function textBoxRecord(t, box) {
  return {
    handle: safeString(t?.handle),
    layer: safeString(t?.layer),
    content: textContentForBox(t).slice(0, 60),
    x: finiteNumber(t?.x ?? t?.geometry?.x),
    y: finiteNumber(t?.y ?? t?.geometry?.y),
    height: box.height,
    rotation: box.rotation,
    align: box.align,
    bbox: box.bbox,
  };
}

function matchesIgnoredLayer(layer, ignoreList) {
  const l = safeString(layer).trim().toLowerCase();
  if (!l) return false;
  return ignoreList.some((raw) => {
    const n = safeString(raw).trim().toLowerCase();
    if (!n) return false;
    return l === n || l.startsWith(`${n}-`) || l.startsWith(`${n}_`) || l.startsWith(`${n}:`);
  });
}

function explicitSegmentList(e) {
  const g = asObject(e?.geometry);
  const raw = Array.isArray(e?.segments) ? e.segments
    : (Array.isArray(g.segments) ? g.segments : null);
  if (!raw) return [];
  const out = [];
  for (const seg of raw) {
    if (Array.isArray(seg) && seg.length >= 2) {
      if (seg.length === 4 && seg.every((v) => Number.isFinite(Number(v)))) {
        out.push([[Number(seg[0]), Number(seg[1])], [Number(seg[2]), Number(seg[3])]]);
      } else {
        const p1 = Array.isArray(seg[0]) ? seg[0] : null;
        const p2 = Array.isArray(seg[1]) ? seg[1] : null;
        if (p1 && p2) {
          const a = [Number(p1[0]), Number(p1[1])];
          const b = [Number(p2[0]), Number(p2[1])];
          if ([...a, ...b].every(Number.isFinite)) out.push([a, b]);
        }
      }
    } else if (isPlainObject(seg)) {
      const s = Array.isArray(seg.start) ? seg.start : null;
      const en = Array.isArray(seg.end) ? seg.end : null;
      if (s && en) {
        const a = [Number(s[0]), Number(s[1])];
        const b = [Number(en[0]), Number(en[1])];
        if ([...a, ...b].every(Number.isFinite)) out.push([a, b]);
      }
    }
  }
  return out;
}

function lineSegmentsOfEntity(e) {
  const segs = explicitSegmentList(e);
  const type = safeString(e?.type).toUpperCase();
  const g = asObject(e?.geometry);
  const x1 = finiteNumber(g.x1 ?? e?.x1);
  const y1 = finiteNumber(g.y1 ?? e?.y1);
  const x2 = finiteNumber(g.x2 ?? e?.x2);
  const y2 = finiteNumber(g.y2 ?? e?.y2);
  if (segs.length === 0 && [x1, y1, x2, y2].every((v) => v !== null)) {
    segs.push([[x1, y1], [x2, y2]]);
  }
  if (segs.length > 0) return segs;
  const isLine = type === 'LINE';
  const isPoly = /^(LWPOLYLINE|POLYLINE|SPLINE)$/.test(type);
  if (!isLine && !isPoly) return [];
  const pts = pointsOfEntity(e);
  if (isLine) {
    return pts.length >= 2 ? [[pts[0], pts[1]]] : [];
  }
  if (pts.length < 2) return [];
  for (let i = 0; i < pts.length - 1; i += 1) segs.push([pts[i], pts[i + 1]]);
  const closed = g.closed ?? e?.closed;
  if (closed === true && pts.length >= 3) segs.push([pts[pts.length - 1], pts[0]]);
  return segs;
}

function referenceArray(value) {
  if (Array.isArray(value)) return value;
  if (isPlainObject(value) && Array.isArray(value.items)) return value.items;
  return [];
}

function collectReferenceItems(f) {
  const items = [];
  const pushList = (source, kind) => {
    for (const raw of referenceArray(f[source])) {
      if (!isPlainObject(raw)) continue;
      const itemKind = safeString(raw.kind || raw.type || kind) || kind;
      items.push({ source, kind: itemKind, item: raw });
    }
  };
  pushList('images', 'image');
  pushList('xrefs', 'xref');
  pushList('external_references', 'xref');
  pushList('references', 'reference');
  for (const blk of asArray(f.blocks).filter(isPlainObject)) {
    const type = safeString(blk.type || blk.kind);
    if (blk.is_xref === true || blk.xref === true || /xref/i.test(type)) {
      items.push({ source: 'blocks', kind: 'xref', item: blk });
    }
  }
  for (const ent of asArray(f.entities).filter(isPlainObject)) {
    const type = safeString(ent.type).toUpperCase();
    const isRefEntity = /^(IMAGE|IMAGEDEF|XREF|XREF_?INSTANCE)$/.test(type)
      || /UNDERLAY$/.test(type)
      || ent.is_xref === true || ent.xref === true;
    if (isRefEntity) {
      const kind = /^(IMAGE|IMAGEDEF)$/.test(type) ? 'image' : 'xref';
      items.push({ source: 'entities', kind, item: ent });
    }
  }
  return items;
}

function unresolvedReferenceReason(item) {
  const flagTrue = ['unresolved', 'missing', 'broken', 'file_missing', 'not_found', 'disconnected', 'detached', 'lost'];
  for (const key of flagTrue) {
    if (item[key] === true) return `${key}=true`;
  }
  const flagFalse = ['resolved', 'exists', 'file_exists', 'found', 'available', 'valid'];
  for (const key of flagFalse) {
    const v = item[key];
    if (v === false || (typeof v === 'string' && /^(false|0|no)$/i.test(v.trim()))) return `${key}=${String(v)}`;
  }
  const statusKeys = ['status', 'state', 'link_status', 'xref_status', 'image_status', 'load_status', 'reference_status'];
  for (const key of statusKeys) {
    const raw = item[key];
    const status = safeString(raw).trim();
    if (!status) continue;
    if (/^(ok|resolved|loaded|valid|found|linked|正常|已解析|已加载)$/i.test(status)) continue;
    if (/(unresolved|missing|not[\s_-]?found|broken|unlinked|lost|断链|缺失|未找到|丢失|断开)/i.test(status)) {
      return `${key}=${status}`;
    }
  }
  return null;
}

/**
 * 在 JS 内对 atlisp.drawing-facts.v1 执行确定性基础规则。
 * @returns {{issues: Array, summary: Object}}
 */
export function runBasicRules(facts, options = {}) {
  const f = asObject(facts);
  const texts = asArray(f.texts).filter(isPlainObject);
  const entities = asArray(f.entities).filter(isPlainObject);
  const units = safeString(asObject(f.source).units, 'unitless');
  const source = 'mcp-server:drawing_check_rules';

  const selected = Array.isArray(options.rules) && options.rules.length > 0
    ? new Set(options.rules.map((r) => String(r)))
    : null;
  const wants = (id) => !selected || selected.has(id);

  const issues = [];
  const skipped = [];
  const executed = [];
  const pushIssue = (issue) => issues.push({ source, confidence: 0.9, ...issue });

  if (selected) {
    for (const id of selected) {
      if (!RULE_IDS.includes(id)) skipped.push({ rule_id: id, reason: `未知规则（可选: ${RULE_IDS.join('/')}）` });
    }
  }

  if (wants('text-height-min')) {
    let min = finiteNumber(options.minTextHeight);
    if (min === null) {
      if (units === 'mm') min = 2.5;
    }
    if (min === null) {
      skipped.push({ rule_id: 'text-height-min', reason: `units=${units} 且未指定 minTextHeight，跳过以避免单位误判` });
    } else {
      executed.push('text-height-min');
      texts.forEach((t) => {
        const h = finiteNumber(t.height);
        if (h === null || h <= 0 || h >= min) return;
        pushIssue({
          rule_id: 'text-height-min',
          severity: 'warning',
          message: `文字高度 ${h} 小于下限 ${min}（单位 ${units}）`,
          evidence: {
            handle: safeString(t.handle),
            layer: safeString(t.layer),
            value: h,
            min,
            x: finiteNumber(t.x),
            y: finiteNumber(t.y),
            text: safeString(t.content).slice(0, 60),
          },
          suggestion: '按出图比例调整文字高度',
          category: 'text',
        });
      });
    }
  }

  if (wants('text-height-max')) {
    const max = finiteNumber(options.maxTextHeight);
    if (max === null) {
      skipped.push({ rule_id: 'text-height-max', reason: '未指定 maxTextHeight，跳过' });
    } else {
      executed.push('text-height-max');
      texts.forEach((t) => {
        const h = finiteNumber(t.height);
        if (h === null || h <= 0 || h <= max) return;
        pushIssue({
          rule_id: 'text-height-max',
          severity: 'warning',
          message: `文字高度 ${h} 大于上限 ${max}（单位 ${units}）`,
          evidence: {
            handle: safeString(t.handle),
            layer: safeString(t.layer),
            value: h,
            max,
            x: finiteNumber(t.x),
            y: finiteNumber(t.y),
            text: safeString(t.content).slice(0, 60),
          },
          suggestion: '核对是否误用大字号标题字',
          category: 'text',
        });
      });
    }
  }

  if (wants('allowed-layers')) {
    const allowedList = Array.isArray(options.allowedLayers)
      ? options.allowedLayers.map((s) => String(s)).filter(Boolean)
      : [];
    if (allowedList.length === 0) {
      skipped.push({ rule_id: 'allowed-layers', reason: '未指定 allowedLayers，跳过' });
    } else {
      executed.push('allowed-layers');
      const allowedSet = new Set(allowedList.map((s) => s.toLowerCase()));
      const bad = entities.filter((e) => {
        const layer = safeString(e.layer);
        return layer !== '' && !allowedSet.has(layer.toLowerCase());
      });
      if (bad.length > 0) {
        const byLayer = {};
        for (const e of bad) {
          const l = safeString(e.layer);
          byLayer[l] = (byLayer[l] || 0) + 1;
        }
        pushIssue({
          rule_id: 'allowed-layers',
          severity: 'warning',
          message: `${bad.length} 个图元位于不在允许清单的图层: ${Object.keys(byLayer).slice(0, 10).join(', ')}`,
          evidence: {
            count: bad.length,
            by_layer: byLayer,
            handles: bad.map((e) => safeString(e.handle)).filter(Boolean).slice(0, 20),
            allowed_layers: allowedList,
          },
          suggestion: '将图元归入允许的专业图层或更新 allowedLayers',
          category: 'layer',
        });
      }
    }
  }

  if (wants('lineweight')) {
    const withLw = entities.filter((e) => finiteNumber(e.lineweight) !== null);
    const min = finiteNumber(options.minLineweight);
    const max = finiteNumber(options.maxLineweight);
    if (withLw.length === 0) {
      skipped.push({ rule_id: 'lineweight', reason: 'facts 不含 lineweight 数据（drawing_audit_snapshot 未采集），跳过' });
    } else if (min === null && max === null) {
      skipped.push({ rule_id: 'lineweight', reason: '未指定 minLineweight/maxLineweight，跳过' });
    } else {
      executed.push('lineweight');
      const bad = withLw.filter((e) => {
        const lw = finiteNumber(e.lineweight);
        if (min !== null && lw < min) return true;
        if (max !== null && lw > max) return true;
        return false;
      });
      if (bad.length > 0) {
        pushIssue({
          rule_id: 'lineweight',
          severity: 'warning',
          message: `${bad.length} 个图元线宽超出范围（min=${min ?? '-'} max=${max ?? '-'}）`,
          evidence: {
            count: bad.length,
            handles: bad.map((e) => safeString(e.handle)).filter(Boolean).slice(0, 20),
            values: bad.map((e) => finiteNumber(e.lineweight)).slice(0, 20),
            min,
            max,
          },
          suggestion: '统一线宽标准',
          category: 'style',
        });
      }
    }
  }

  if (wants('closed-polygon')) {
    const polys = entities.filter((e) => /^(LWPOLYLINE|POLYLINE)$/i.test(safeString(e.type)));
    const withFlag = polys.filter((e) => isPlainObject(e.geometry) && e.geometry.closed !== undefined);
    if (withFlag.length === 0) {
      skipped.push({ rule_id: 'closed-polygon', reason: 'facts 未提供多段线闭合标记（geometry.closed），跳过' });
    } else {
      executed.push('closed-polygon');
      const open = withFlag.filter((e) => e.geometry.closed === false);
      if (open.length > 0) {
        pushIssue({
          rule_id: 'closed-polygon',
          severity: 'warning',
          message: `${open.length} 个多段线未闭合`,
          evidence: {
            count: open.length,
            handles: open.map((e) => safeString(e.handle)).filter(Boolean).slice(0, 20),
            layers: Array.from(new Set(open.map((e) => safeString(e.layer)))).slice(0, 10),
          },
          suggestion: '闭合边界或确认是否为需要闭合的房间/构件轮廓',
          category: 'geometry',
        });
      }
    }
  }

  // ---- 专业规则：闭合（边界环首尾缺口 / 房间缺少有效边界） ----
  if (wants('boundary-closed')) {
    const tol = finiteNumber(options.closureTolerance) ?? 0.001;
    const polygons = entities.filter((e) => {
      const pts = pointsOfEntity(e);
      const closed = isPlainObject(e.geometry) ? e.geometry.closed : undefined;
      return pts.length >= 3 && closed !== true;
    });
    const rooms = asArray(f.rooms).filter(isPlainObject);
    const badRooms = rooms.filter((r) => {
      const bbox = rectOfBBox(r.bbox);
      const area = finiteNumber(r.area);
      return !bbox || area === null || area <= 0 || bboxArea(bbox) <= 0;
    });
    if (polygons.length === 0 && rooms.length === 0) {
      skipped.push({ rule_id: 'boundary-closed', reason: 'facts 未提供边界点集（geometry.points/closed）或房间边界，跳过' });
    } else {
      executed.push('boundary-closed');
      const gaps = [];
      for (const e of polygons) {
        const pts = pointsOfEntity(e);
        const first = pts[0];
        const last = pts[pts.length - 1];
        const gap = Math.hypot(first[0] - last[0], first[1] - last[1]);
        if (gap > tol) {
          gaps.push({
            handle: safeString(e.handle),
            layer: safeString(e.layer),
            type: safeString(e.type),
            gap: Number(gap.toFixed(6)),
            start: first,
            end: last,
          });
        }
      }
      if (gaps.length > 0) {
        pushIssue({
          rule_id: 'boundary-closed',
          severity: 'warning',
          message: `${gaps.length} 个闭合边界首尾存在缺口（未显式闭合）`,
          evidence: { count: gaps.length, tolerance: tol, boundaries: gaps.slice(0, 20) },
          suggestion: '将多段线/边界首尾坐标对齐并设置闭合标记，或补齐缺失顶点',
          category: 'geometry',
        });
      }
      if (badRooms.length > 0) {
        pushIssue({
          rule_id: 'boundary-closed',
          severity: 'warning',
          message: `${badRooms.length} 个房间缺少有效闭合边界（bbox/面积无效）`,
          evidence: {
            count: badRooms.length,
            rooms: badRooms.slice(0, 20).map((r) => ({
              id: safeString(r.id),
              name: safeString(r.name),
              handle: safeString(r.handle),
              bbox: rectOfBBox(r.bbox),
              area: finiteNumber(r.area),
            })),
          },
          suggestion: '检查房间边界是否闭合/图层是否正确，并补齐有效面积',
          category: 'geometry',
        });
      }
    }
  }

  // ---- 专业规则：重叠（房间/同层实体 bbox 重叠） ----
  if (wants('bbox-overlap')) {
    const minRatio = finiteNumber(options.minOverlapRatio) ?? 0.01;
    const rooms = asArray(f.rooms).filter(isPlainObject);
    const pairs = [];
    const scanPairs = (items, kind) => {
      for (let i = 0; i < items.length; i += 1) {
        const a = items[i];
        const ab = rectOfBBox(a.bbox);
        if (!ab) continue;
        for (let j = i + 1; j < items.length; j += 1) {
          const b = items[j];
          if (kind === 'entities' && safeString(a.layer) !== safeString(b.layer)) continue;
          const bb = rectOfBBox(b.bbox);
          if (!bb) continue;
          const inter = overlapArea(ab, bb);
          if (inter <= 0) continue;
          const minArea = Math.min(bboxArea(ab), bboxArea(bb));
          const ratio = minArea > 0 ? inter / minArea : 0;
          if (ratio < minRatio) continue;
          pairs.push({
            kind,
            a: { handle: safeString(a.handle), layer: safeString(a.layer), name: safeString(a.name || a.id) },
            b: { handle: safeString(b.handle), layer: safeString(b.layer), name: safeString(b.name || b.id) },
            overlap_area: Number(inter.toFixed(6)),
            ratio: Number(ratio.toFixed(4)),
            bbox_a: ab,
            bbox_b: bb,
          });
        }
      }
    };
    if (rooms.length > 0) scanPairs(rooms, 'rooms');
    const withBbox = entities.filter((e) => {
      const t = safeString(e.type).toUpperCase();
      return t !== 'TEXT' && t !== 'MTEXT' && rectOfBBox(e.bbox) !== null;
    });
    if (rooms.length === 0 && withBbox.length < 2) {
      skipped.push({ rule_id: 'bbox-overlap', reason: 'facts 缺少可比较的多个房间/实体 bbox，跳过' });
    } else {
      executed.push('bbox-overlap');
      if (withBbox.length >= 2) scanPairs(withBbox, 'entities');
      if (pairs.length > 0) {
        pushIssue({
          rule_id: 'bbox-overlap',
          severity: 'warning',
          message: `${pairs.length} 对房间/同层图元边界范围重叠`,
          evidence: { count: pairs.length, min_overlap_ratio: minRatio, pairs: pairs.slice(0, 20) },
          suggestion: '核对重叠对象是否为重复绘制或空间冲突，必要时调整位置/边界或合并',
          category: 'geometry',
        });
      }
    }
  }

  // ---- 专业规则：越界（图元/房间/文字超出图框或指定范围） ----
  if (wants('out-of-bounds')) {
    let container = rectOfBBox(options.bounds) || rectOfBBox(options.container);
    let frameHandle = null;
    if (!container) {
      const frame = asArray(f.frames).filter(isPlainObject).find((fr) => rectOfBBox(fr.bbox));
      if (frame) {
        container = rectOfBBox(frame.bbox);
        frameHandle = safeString(frame.handle) || null;
      }
    }
    if (!container) {
      skipped.push({ rule_id: 'out-of-bounds', reason: 'facts 缺少图框 bbox 且未指定 bounds/container，跳过' });
    } else {
      executed.push('out-of-bounds');
      const tol = finiteNumber(options.boundsTolerance) ?? 0;
      const outside = [];
      const insideCheck = (label, id, bbox) => {
        const b = rectOfBBox(bbox);
        if (!b) return;
        if (b[0] < container[0] - tol || b[1] < container[1] - tol
          || b[2] > container[2] + tol || b[3] > container[3] + tol) {
          outside.push({ kind: label, handle: id, bbox: b });
        }
      };
      entities.forEach((e) => insideCheck('entity', safeString(e.handle), bboxOfEntity(e)));
      asArray(f.rooms).filter(isPlainObject).forEach((r) => insideCheck('room', safeString(r.handle || r.id), r.bbox));
      texts.forEach((t) => {
        const x = finiteNumber(t.x);
        const y = finiteNumber(t.y);
        if (x !== null && y !== null && !pointInBBox(x, y, container, tol)) {
          outside.push({ kind: 'text', handle: safeString(t.handle), x, y });
        }
      });
      if (outside.length > 0) {
        pushIssue({
          rule_id: 'out-of-bounds',
          severity: 'warning',
          message: `${outside.length} 个对象超图框/边界范围`,
          evidence: {
            count: outside.length,
            frame_handle: frameHandle,
            container,
            tolerance: tol,
            items: outside.slice(0, 20),
          },
          suggestion: '移动越界对象到图框范围内，或确认其是否属于其它布局/图纸',
          category: 'geometry',
        });
      }
    }
  }

  // ---- 专业规则：洞口归属（门窗归属房间/是否落在有效房间边界内） ----
  if (wants('opening-owner')) {
    const rooms = asArray(f.rooms).filter(isPlainObject).filter((r) => rectOfBBox(r.bbox));
    const openings = [
      ...asArray(f.doors).filter(isPlainObject).map((d) => ({ ...d, kind: 'door' })),
      ...asArray(f.windows).filter(isPlainObject).map((w) => ({ ...w, kind: 'window' })),
    ];
    if (rooms.length === 0 || openings.length === 0) {
      skipped.push({ rule_id: 'opening-owner', reason: 'facts 缺少房间或门窗洞口数据，跳过' });
    } else {
      executed.push('opening-owner');
      const tol = finiteNumber(options.openingTolerance) ?? 1;
      const located = openings.filter((o) => o.room != null || pointOfItem(o));
      if (located.length === 0) {
        skipped.push({ rule_id: 'opening-owner', reason: '门窗洞口缺少定位信息（bbox/x/y）且未指定 room，跳过归属判定' });
      } else {
        const roomIdSet = new Set();
        for (const r of rooms) {
          for (const key of [r.id, r.name, r.handle]) {
            if (safeString(key)) roomIdSet.add(safeString(key).toLowerCase());
          }
        }
        const orphan = [];
        for (const o of located) {
          const explicit = o.room != null && safeString(o.room) !== '';
          if (explicit && !roomIdSet.has(safeString(o.room).toLowerCase())) {
            orphan.push({
              handle: safeString(o.handle), type: safeString(o.type), kind: o.kind,
              reason: 'ROOM_NOT_FOUND', room: safeString(o.room),
            });
            continue;
          }
          if (explicit && roomIdSet.has(safeString(o.room).toLowerCase())) continue;
          const pos = pointOfItem(o);
          if (!pos) continue;
          const hit = rooms.find((r) => {
            const rb = rectOfBBox(r.bbox);
            if (pos.bbox) {
              return overlapArea(pos.bbox, rb) > 0
                || pointInBBox(pos.x, pos.y, rb, tol);
            }
            return pointInBBox(pos.x, pos.y, rb, tol);
          });
          if (!hit) {
            orphan.push({
              handle: safeString(o.handle), type: safeString(o.type), kind: o.kind,
              reason: 'NO_ROOM_MATCH', x: pos.x, y: pos.y,
            });
          }
        }
        if (orphan.length > 0) {
          pushIssue({
            rule_id: 'opening-owner',
            severity: 'warning',
            message: `${orphan.length} 个门窗洞口未归属到有效房间`,
            evidence: {
              count: orphan.length,
              tolerance: tol,
              room_count: rooms.length,
              openings: orphan.slice(0, 20),
            },
            suggestion: '将门窗移动到对应房间边界/内部，或补充/修正其房间归属标识',
            category: 'architecture',
          });
        }
      }
    }
  }

  // ---- 专业规则：管线连通（同系统管线应形成连通网络，识别孤立段与断口） ----
  if (wants('pipe-connectivity')) {
    const tol = finiteNumber(options.pipeTolerance) ?? 1;
    const sources = [
      ...asArray(f.pipes).filter(isPlainObject),
      ...entities.filter((e) => PIPE_LAYER_RE.test(safeString(e.layer))
        && /^(PIPE|3DPOLYLINE|LWPOLYLINE|LINE|SPLINE|POLYLINE)$/i.test(safeString(e.type))),
    ];
    const pipes = sources.filter((p, i, arr) => arr.indexOf(p) === i)
      .map((p) => {
        const bbox = bboxOfEntity(p);
        return { handle: safeString(p.handle), layer: safeString(p.layer), bbox };
      })
      .filter((p) => p.bbox);
    if (pipes.length === 0) {
      skipped.push({ rule_id: 'pipe-connectivity', reason: 'facts 缺少管线（pipes 或管线图层带 bbox/端点）数据，跳过' });
    } else {
      executed.push('pipe-connectivity');
      const parent = pipes.map((_, i) => i);
      const find = (i) => {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
      };
      const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[ra] = rb;
      };
      const boxesClose = (a, b) => {
        const dx = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2]));
        const dy = Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3]));
        return Math.hypot(dx, dy) <= tol;
      };
      for (let i = 0; i < pipes.length; i += 1) {
        for (let j = i + 1; j < pipes.length; j += 1) {
          if (pipes[i].layer && pipes[j].layer
            && safeString(pipes[i].layer).toLowerCase() !== safeString(pipes[j].layer).toLowerCase()) continue;
          if (boxesClose(pipes[i].bbox, pipes[j].bbox)) union(i, j);
        }
      }
      const comps = new Map();
      pipes.forEach((p, i) => {
        const root = find(i);
        if (!comps.has(root)) comps.set(root, []);
        comps.get(root).push(p);
      });
      if (comps.size > 1) {
        const components = Array.from(comps.values()).map((list) => ({
          handles: list.map((p) => p.handle).filter(Boolean),
          layers: Array.from(new Set(list.map((p) => p.layer))).slice(0, 5),
          count: list.length,
        })).sort((a, b) => b.count - a.count);
        pushIssue({
          rule_id: 'pipe-connectivity',
          severity: 'warning',
          message: `管线网络存在 ${comps.size} 个不连通分量`,
          evidence: {
            pipeline_count: pipes.length,
            component_count: comps.size,
            tolerance: tol,
            components: components.slice(0, 20),
          },
          suggestion: '检查管线断口/未连接端点，调整端点或补充连接段使其连通',
          category: 'mep',
        });
      }
    }
  }

  // ---- 专业规则：标注重复（同内容标注在重叠位置重复） ----
  if (wants('annotation-duplicate')) {
    const located = texts.filter((t) => finiteNumber(t.x) !== null && finiteNumber(t.y) !== null);
    if (located.length < 2) {
      skipped.push({ rule_id: 'annotation-duplicate', reason: 'facts 缺少足够带坐标文字，跳过重复标注判定' });
    } else {
      executed.push('annotation-duplicate');
      const tol = finiteNumber(options.annotationTolerance) ?? 0.5;
      const dupes = [];
      for (let i = 0; i < located.length; i += 1) {
        const a = located[i];
        const ca = safeString(a.content).trim().toLowerCase();
        if (!ca) continue;
        for (let j = i + 1; j < located.length; j += 1) {
          const b = located[j];
          if (safeString(b.content).trim().toLowerCase() !== ca) continue;
          const dx = Math.abs(finiteNumber(a.x) - finiteNumber(b.x));
          const dy = Math.abs(finiteNumber(a.y) - finiteNumber(b.y));
          if (dx <= tol && dy <= tol) {
            dupes.push({
              content: safeString(a.content).slice(0, 60),
              a: { handle: safeString(a.handle), x: finiteNumber(a.x), y: finiteNumber(a.y), layer: safeString(a.layer) },
              b: { handle: safeString(b.handle), x: finiteNumber(b.x), y: finiteNumber(b.y), layer: safeString(b.layer) },
            });
          }
        }
      }
      if (dupes.length > 0) {
        pushIssue({
          rule_id: 'annotation-duplicate',
          severity: 'warning',
          message: `${dupes.length} 处重复标注（内容相同且位置重叠）`,
          evidence: { count: dupes.length, tolerance: tol, duplicates: dupes.slice(0, 20) },
          suggestion: '删除重叠的重复标注，或合并为一条清晰标注',
          category: 'annotation',
        });
      }
    }
  }

  // ---- 专业规则：标注漏标（房间缺少名称/面积等标注） ----
  if (wants('annotation-missing')) {
    const rooms = asArray(f.rooms).filter(isPlainObject);
    if (rooms.length === 0) {
      skipped.push({ rule_id: 'annotation-missing', reason: 'facts 缺少房间数据，跳过漏标检查' });
    } else {
      executed.push('annotation-missing');
      const missing = [];
      for (const r of rooms) {
        const name = safeString(r.name).trim();
        const placeholder = !name || /^ROOM-/i.test(name);
        const bbox = rectOfBBox(r.bbox);
        const hasAreaLabel = texts.some((t) => {
          if (!/㎡|m2|m²|area|面积/i.test(safeString(t.content))) return false;
          const x = finiteNumber(t.x);
          const y = finiteNumber(t.y);
          return bbox && x !== null && y !== null && pointInBBox(x, y, bbox);
        });
        if (placeholder || !hasAreaLabel) {
          missing.push({
            id: safeString(r.id),
            handle: safeString(r.handle),
            name,
            missing: [
              ...(placeholder ? ['name'] : []),
              ...(!hasAreaLabel ? ['area'] : []),
            ],
            bbox,
          });
        }
      }
      if (missing.length > 0) {
        pushIssue({
          rule_id: 'annotation-missing',
          severity: 'warning',
          message: `${missing.length} 个房间缺少名称或面积标注`,
          evidence: { count: missing.length, rooms: missing.slice(0, 20) },
          suggestion: '为房间补充房间名称与面积标注，并确保文字位于房间范围内',
          category: 'annotation',
        });
      }
    }
  }

  // ---- 专业规则：图表一致性（表格行数与明细/重复行/房间清单一致性） ----
  if (wants('table-consistency')) {
    const tables = asArray(f.tables).filter(isPlainObject);
    if (tables.length === 0) {
      skipped.push({ rule_id: 'table-consistency', reason: 'facts 不含表格数据，跳过图表一致性检查' });
    } else {
      executed.push('table-consistency');
      const problems = [];
      const rooms = asArray(f.rooms).filter(isPlainObject);
      const roomNames = new Set(rooms.map((r) => safeString(r.name).trim().toLowerCase()).filter(Boolean));
      for (const t of tables) {
        const handle = safeString(t.handle);
        const rows = asArray(t.rows).filter(Array.isArray);
        const rowCount = finiteNumber(t.row_count);
        const colCount = finiteNumber(t.col_count);
        if (rowCount !== null && rows.length > 0 && rows.length !== rowCount) {
          problems.push({
            handle, type: 'ROW_COUNT_MISMATCH', row_count: rowCount, rows_length: rows.length,
          });
        }
        if (rows.length > 0 && colCount !== null && colCount > 0) {
          const badCols = rows
            .map((row, idx) => ({ idx, len: row.length }))
            .filter((r) => r.len !== colCount);
          if (badCols.length > 0) {
            problems.push({
              handle, type: 'COLUMN_COUNT_MISMATCH', col_count: colCount, rows: badCols.slice(0, 10),
            });
          }
        }
        const seen = new Map();
        const duplicates = [];
        rows.forEach((row, idx) => {
          const cells = row.map((c) => safeString(c).trim().toLowerCase());
          if (cells.every((c) => !c)) return;
          const key = JSON.stringify(cells);
          if (seen.has(key)) duplicates.push({ first_row: seen.get(key), duplicate_row: idx, cells: row });
          else seen.set(key, idx);
        });
        if (duplicates.length > 0) {
          problems.push({ handle, type: 'DUPLICATE_ROW', rows: duplicates.slice(0, 10) });
        }
        if (rooms.length > 0 && rows.length > 0) {
          const flat = rows.map((row) => row.map((c) => safeString(c).trim().toLowerCase()));
          const isRoomTable = flat.some((row) => row.some((c) => /房间|room|空间|space/.test(c)))
            || flat.some((row) => row.some((c) => roomNames.has(c)));
          if (isRoomTable) {
            const listed = new Set();
            const refsMissing = [];
            for (let idx = 0; idx < flat.length; idx += 1) {
              for (const cell of flat[idx]) {
                if (roomNames.has(cell)) listed.add(cell);
                else if (/^room[-_]/i.test(cell) && !roomNames.has(cell)) {
                  refsMissing.push({ row: idx, value: cell });
                }
              }
            }
            const missingRooms = rooms
              .map((r) => safeString(r.name).trim())
              .filter((n) => n && !listed.has(n.toLowerCase()));
            if (refsMissing.length > 0) {
              problems.push({ handle, type: 'TABLE_ROOM_NOT_FOUND', rows: refsMissing.slice(0, 10) });
            }
            if (listed.size > 0 && missingRooms.length > 0) {
              problems.push({ handle, type: 'ROOM_MISSING_IN_TABLE', rooms: missingRooms.slice(0, 20) });
            }
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'table-consistency',
          severity: 'warning',
          message: `表格存在 ${problems.length} 处与明细/房间清单不一致`,
          evidence: { count: problems.length, problems: problems.slice(0, 20) },
          suggestion: '更新表格行/列数据并补齐或删除与当前图纸不一致的条目',
          category: 'schedule',
        });
      }
    }
  }


  // ---- P1-9: 标注避让（带坐标文字的估算包围盒重叠） ----
  if (wants('annotation-collision')) {
    const located = texts.filter((t) => {
      const x = finiteNumber(t.x);
      const y = finiteNumber(t.y);
      return x !== null && y !== null && safeString(t.content).trim() !== '';
    });
    if (located.length < 2) {
      skipped.push({ rule_id: 'annotation-collision', reason: 'facts 缺少足够带坐标/高度的文字，跳过标注避让判定' });
    } else {
      executed.push('annotation-collision');
      const dupTol = finiteNumber(options.annotationTolerance) ?? 0.5;
      const minRatio = Math.max(0, finiteNumber(options.annotationOverlapRatio) ?? 0.05);
      const boxes = located.map((t) => {
        const h = finiteNumber(t.height);
        const hh = h !== null && h > 0 ? h : 3;
        const chars = Array.from(safeString(t.content).trim()).length;
        const ww = Math.max(hh, chars * hh * 0.65);
        const x = finiteNumber(t.x);
        const y = finiteNumber(t.y);
        return { t, rect: [x, y, x + ww, y + hh] };
      });
      const collisions = [];
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i];
          const b = boxes[j];
          const ca = safeString(a.t.content).trim().toLowerCase();
          const cb = safeString(b.t.content).trim().toLowerCase();
          if (ca === cb) {
            const dx = Math.abs(finiteNumber(a.t.x) - finiteNumber(b.t.x));
            const dy = Math.abs(finiteNumber(a.t.y) - finiteNumber(b.t.y));
            if (dx <= dupTol && dy <= dupTol) continue; // 交给 annotation-duplicate
          }
          const ia = overlapArea(a.rect, b.rect);
          if (ia <= 0) continue;
          const minArea = Math.min(bboxArea(a.rect), bboxArea(b.rect));
          const ratio = minArea > 0 ? ia / minArea : 0;
          if (ratio < minRatio) continue;
          collisions.push({
            overlap_ratio: Math.round(ratio * 1000) / 1000,
            a: {
              handle: safeString(a.t.handle), layer: safeString(a.t.layer),
              x: finiteNumber(a.t.x), y: finiteNumber(a.t.y),
              content: safeString(a.t.content).slice(0, 60),
            },
            b: {
              handle: safeString(b.t.handle), layer: safeString(b.t.layer),
              x: finiteNumber(b.t.x), y: finiteNumber(b.t.y),
              content: safeString(b.t.content).slice(0, 60),
            },
          });
        }
      }
      if (collisions.length > 0) {
        pushIssue({
          rule_id: 'annotation-collision',
          severity: 'warning',
          message: `${collisions.length} 处标注文字包围盒重叠，存在遮挡风险`,
          evidence: { count: collisions.length, min_overlap_ratio: minRatio, collisions: collisions.slice(0, 20) },
          suggestion: '移动/偏移重叠标注或调整引线位置，保持文字间距',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 尺寸链校验（零值/无效测量、重复尺寸线段） ----
  if (wants('dimension-chain')) {
    const dims = asArray(f.dimensions).filter(isPlainObject);
    if (dims.length === 0) {
      skipped.push({ rule_id: 'dimension-chain', reason: 'facts 不含尺寸标注明细，跳过尺寸链校验' });
    } else {
      executed.push('dimension-chain');
      const problems = [];
      const spanTol = finiteNumber(options.dimensionTolerance) ?? 0.5;
      const spans = [];
      for (const d of dims) {
        const handle = safeString(d.handle);
        const measured = finiteNumber(d.measured);
        const textOverride = safeString(d.text).trim();
        if (measured === null || measured <= 0) {
          if (!textOverride) {
            problems.push({ handle, type: 'INVALID_MEASUREMENT', measured, text: textOverride || null });
          }
        }
        const g = asObject(d.geometry);
        const start = Array.isArray(d.start) ? d.start : (Array.isArray(g.start) ? g.start : null);
        const end = Array.isArray(d.end) ? d.end : (Array.isArray(g.end) ? g.end : null);
        if (start && end && start.length >= 2 && end.length >= 2) {
          const x1 = finiteNumber(start[0]); const y1 = finiteNumber(start[1]);
          const x2 = finiteNumber(end[0]); const y2 = finiteNumber(end[1]);
          if ([x1, y1, x2, y2].every((v) => v !== null)) {
            const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
            spans.push({
              handle, layer: safeString(d.layer), horizontal,
              min: horizontal ? Math.min(x1, x2) : Math.min(y1, y2),
              max: horizontal ? Math.max(x1, x2) : Math.max(y1, y2),
              coord: horizontal ? y1 : x1,
            });
          }
        }
      }
      for (let i = 0; i < spans.length; i += 1) {
        for (let j = i + 1; j < spans.length; j += 1) {
          const a = spans[i];
          const b = spans[j];
          if (a.horizontal !== b.horizontal || a.layer !== b.layer) continue;
          if (Math.abs(a.min - b.min) <= spanTol && Math.abs(a.max - b.max) <= spanTol
            && Math.abs(a.coord - b.coord) <= spanTol) {
            problems.push({ type: 'DUPLICATE_SPAN', a: a.handle, b: b.handle, min: a.min, max: a.max });
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'dimension-chain',
          severity: 'warning',
          message: `尺寸链存在 ${problems.length} 处无效/重复标注`,
          evidence: { count: problems.length, problems: problems.slice(0, 20) },
          suggestion: '核对尺寸链数值与起止点，删除重复或零值尺寸标注',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 轴号完整性（编号/字母连续、无重复） ----
  if (wants('axis-number')) {
    const grids = asArray(f.grids).filter(isPlainObject);
    if (grids.length === 0) {
      skipped.push({ rule_id: 'axis-number', reason: 'facts 缺少轴网数据，跳过轴号校验' });
    } else {
      executed.push('axis-number');
      const problems = [];
      const seenNames = new Set();
      for (const g of grids) {
        const name = safeString(g.name).trim().toUpperCase();
        if (!name) continue;
        if (seenNames.has(name)) problems.push({ type: 'DUPLICATE_AXIS', name });
        else seenNames.add(name);
      }
      const numeric = grids.filter((g) => /^\d+$/.test(safeString(g.name).trim())).map((g) => Number(safeString(g.name).trim()));
      if (numeric.length > 0) {
        const set = new Set(numeric);
        const min = Math.min(...numeric);
        const max = Math.max(...numeric);
        const missing = [];
        for (let n = Math.max(1, min); n <= max; n += 1) if (!set.has(n)) missing.push(String(n));
        if (missing.length > 0) problems.push({ type: 'MISSING_NUMERIC_AXIS', missing, range: [min, max] });
      }
      const letters = grids.filter((g) => /^[A-Z]+$/.test(safeString(g.name).trim().toUpperCase()));
      if (letters.length > 0) {
        const idx = (s) => {
          let n = 0;
          for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
          return n;
        };
        const toLetters = (n) => {
          let out = '';
          while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
          return out;
        };
        const vals = letters.map((g) => idx(safeString(g.name).trim().toUpperCase()));
        const set = new Set(vals);
        const min = Math.min(...vals);
        const max = Math.max(...vals);
        if (max - min <= 200) {
          const missing = [];
          for (let n = min; n <= max; n += 1) if (!set.has(n)) missing.push(toLetters(n));
          if (missing.length > 0) problems.push({ type: 'MISSING_LETTER_AXIS', missing, range: [toLetters(min), toLetters(max)] });
        }
      }
      // 同方向坐标重叠（同位置重复轴号）
      const byDir = new Map();
      for (const g of grids) {
        const dir = safeString(g.direction);
        const coord = finiteNumber(g.coordinate);
        if (!dir || coord === null) continue;
        const key = dir;
        if (!byDir.has(key)) byDir.set(key, []);
        byDir.get(key).push({ name: safeString(g.name), coord });
      }
      for (const [dir, list] of byDir.entries()) {
        const tol = finiteNumber(options.axisTolerance) ?? 0.5;
        for (let i = 0; i < list.length; i += 1) {
          for (let j = i + 1; j < list.length; j += 1) {
            if (Math.abs(list[i].coord - list[j].coord) <= tol) {
              problems.push({ type: 'DUPLICATE_AXIS_COORD', direction: dir, a: list[i].name, b: list[j].name, coordinate: list[i].coord });
            }
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'axis-number',
          severity: 'warning',
          message: `轴号存在 ${problems.length} 处断号/重复`,
          evidence: { count: problems.length, axis_count: grids.length, problems: problems.slice(0, 20) },
          suggestion: '补齐缺失轴号或修正重复轴号，保持数字/字母连续',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 房间名称与面积标注（面积文字与轮廓面积一致性） ----
  if (wants('room-area')) {
    const rooms = asArray(f.rooms).filter(isPlainObject);
    if (rooms.length === 0) {
      skipped.push({ rule_id: 'room-area', reason: 'facts 缺少房间数据，跳过房间名称/面积一致性检查' });
    } else {
      executed.push('room-area');
      const sourceObj = asObject(f.source);
      const mmPerUnit = finiteNumber(sourceObj.mm_per_unit);
      const units = safeString(sourceObj.units);
      const areaTol = finiteNumber(options.roomAreaTolerance);
      const problems = [];
      const areaTextRe = /(?:面积|area)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:㎡|m²|m2|平方米)/i;
      for (const r of rooms) {
        const area = finiteNumber(r.area);
        if (area === null || area <= 0) {
          problems.push({ handle: safeString(r.handle), type: 'INVALID_ROOM_AREA', area });
          continue;
        }
        const expectedM2 = mmPerUnit !== null && mmPerUnit > 0
          ? (area * mmPerUnit * mmPerUnit) / 1e6
          : (units === 'm' ? area : null);
        const bbox = rectOfBBox(r.bbox);
        const labels = texts.filter((t) => {
          if (!/㎡|m²|m2|面积/i.test(safeString(t.content))) return false;
          if (!bbox) return false;
          const x = finiteNumber(t.x); const y = finiteNumber(t.y);
          return x !== null && y !== null && pointInBBox(x, y, bbox);
        });
        for (const t of labels) {
          const m = safeString(t.content).match(areaTextRe);
          if (!m) continue;
          const labelVal = Number(m[1]);
          if (!Number.isFinite(labelVal)) continue;
          if (expectedM2 === null) continue;
          const tol = areaTol !== null ? areaTol : Math.max(0.2, Math.abs(expectedM2) * 0.05);
          if (Math.abs(labelVal - expectedM2) > tol) {
            problems.push({
              handle: safeString(r.handle),
              type: 'ROOM_AREA_MISMATCH',
              room: safeString(r.name),
              label_text: safeString(t.content).slice(0, 60),
              label_area: labelVal,
              polygon_area_m2: Math.round(expectedM2 * 100) / 100,
              tolerance: tol,
            });
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'room-area',
          severity: 'warning',
          message: `房间面积标注存在 ${problems.length} 处异常或不一致`,
          evidence: { count: problems.length, problems: problems.slice(0, 20) },
          suggestion: '按房间闭合边界重新计算面积并更新房间名/面积标注',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 门窗编号（缺失/重复） ----
  if (wants('opening-number')) {
    const openings = [
      ...asArray(f.doors).filter(isPlainObject).map((d) => ({ ...d, kind: 'door' })),
      ...asArray(f.windows).filter(isPlainObject).map((w) => ({ ...w, kind: 'window' })),
    ];
    if (openings.length === 0) {
      skipped.push({ rule_id: 'opening-number', reason: 'facts 缺少门窗数据，跳过门窗编号校验' });
    } else {
      executed.push('opening-number');
      const missing = [];
      const byNo = new Map();
      for (const o of openings) {
        const no = safeString(o.number).trim();
        if (!no) {
          missing.push({ handle: safeString(o.handle), kind: o.kind, type: safeString(o.type), layer: safeString(o.layer) });
          continue;
        }
        const key = no.toUpperCase();
        if (!byNo.has(key)) byNo.set(key, []);
        byNo.get(key).push(safeString(o.handle));
      }
      const duplicates = [];
      for (const [number, handles] of byNo.entries()) {
        if (handles.length > 1) duplicates.push({ number, handles });
      }
      if (missing.length > 0 || duplicates.length > 0) {
        pushIssue({
          rule_id: 'opening-number',
          severity: 'warning',
          message: `门窗编号缺失 ${missing.length} 个、重复 ${duplicates.length} 组`,
          evidence: { missing: missing.slice(0, 20), duplicates: duplicates.slice(0, 20) },
          suggestion: '为每个门窗块补充唯一编号（编号/型号属性或 M####/C#### 块名）',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 标高标注（非法/重复） ----
  if (wants('elevation-annotation')) {
    const elevations = asArray(f.elevations).filter(isPlainObject);
    const elevTexts = texts.filter((t) => /(elev|标高|level)/i.test(safeString(t.layer))
      || /^[±+]?\s*\d+\.\d{2,3}\s*m?$/.test(safeString(t.content).trim())
      || safeString(t.content).includes('%%p'));
    if (elevations.length === 0 && elevTexts.length === 0) {
      skipped.push({ rule_id: 'elevation-annotation', reason: 'facts 缺少标高数据，跳过标高标注校验' });
    } else {
      executed.push('elevation-annotation');
      const problems = [];
      for (const el of elevations) {
        const value = finiteNumber(el.value);
        if (value === null) {
          problems.push({ handle: safeString(el.handle), type: 'INVALID_ELEVATION', text: safeString(el.text) });
        }
      }
      const malformed = elevTexts.filter((t) => {
        const raw = safeString(t.content).trim();
        const hasHint = /(elev|标高|level)/i.test(safeString(t.layer)) || /标高|±|%%p/i.test(raw);
        if (!hasHint) return false;
        const m = raw.replace(/%%[pP]/g, '+').match(/(?:±|\+|-)?\s*\d+\.\d{2,3}/);
        return !m;
      });
      for (const t of malformed) {
        problems.push({ handle: safeString(t.handle), type: 'MALFORMED_ELEVATION', text: safeString(t.content).slice(0, 60) });
      }
      const locTol = finiteNumber(options.annotationTolerance) ?? 0.5;
      for (let i = 0; i < elevations.length; i += 1) {
        for (let j = i + 1; j < elevations.length; j += 1) {
          const a = elevations[i]; const b = elevations[j];
          const ax = finiteNumber(a.x); const ay = finiteNumber(a.y);
          const bx = finiteNumber(b.x); const by = finiteNumber(b.y);
          if (ax === null || ay === null || bx === null || by === null) continue;
          if (Math.abs(ax - bx) <= locTol && Math.abs(ay - by) <= locTol
            && Math.abs((finiteNumber(a.value) ?? 0) - (finiteNumber(b.value) ?? 0)) > 1e-6) {
            problems.push({
              handle: safeString(a.handle), type: 'CONFLICTING_ELEVATION',
              a: finiteNumber(a.value), b: finiteNumber(b.value), b_handle: safeString(b.handle),
            });
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'elevation-annotation',
          severity: 'warning',
          message: `标高标注存在 ${problems.length} 处异常`,
          evidence: { count: problems.length, problems: problems.slice(0, 20) },
          suggestion: '核对标高文字格式（如 ±0.000）并消除同位置冲突标高',
          category: 'annotation',
        });
      }
    }
  }

  // ---- P1-9: 材料表/门窗表/设备表/目录完整性 ----
  if (wants('schedule-completeness')) {
    const tables = asArray(f.tables).filter(isPlainObject);
    if (tables.length === 0) {
      skipped.push({ rule_id: 'schedule-completeness', reason: 'facts 不含表格数据，跳过材料表/门窗表/设备表完整性检查' });
    } else {
      executed.push('schedule-completeness');
      const problems = [];
      const classified = tables.map((t) => ({ table: t, cls: classifyScheduleTable(t) })).filter((x) => x.cls);
      const openingNumbers = new Set([
        ...asArray(f.doors).map((d) => safeString(d.number).trim().toUpperCase()),
        ...asArray(f.windows).map((w) => safeString(w.number).trim().toUpperCase()),
      ].filter(Boolean));
      for (const { table, cls } of classified) {
        const handle = safeString(table.handle);
        if (cls.problems.length > 0) {
          for (const p of cls.problems) problems.push({ handle, schedule_type: cls.type, ...p });
        }
        if (cls.type === 'door_window' && cls.dataRows.length > 0 && openingNumbers.size > 0) {
          const listed = new Set(cls.numberValues.map((s) => s.toUpperCase()).filter(Boolean));
          const missingInSchedule = Array.from(openingNumbers).filter((n) => !listed.has(n));
          const notFound = Array.from(listed).filter((n) => !openingNumbers.has(n));
          if (missingInSchedule.length > 0) {
            problems.push({ handle, schedule_type: cls.type, type: 'OPENING_MISSING_IN_SCHEDULE', numbers: missingInSchedule.slice(0, 20) });
          }
          if (notFound.length > 0) {
            problems.push({ handle, schedule_type: cls.type, type: 'SCHEDULE_OPENING_NOT_FOUND', numbers: notFound.slice(0, 20) });
          }
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'schedule-completeness',
          severity: 'warning',
          message: `专业表格存在 ${problems.length} 处完整性/一致性问题`,
          evidence: { count: problems.length, classified_tables: classified.map((x) => ({ handle: safeString(x.table.handle), type: x.cls.type })), problems: problems.slice(0, 20) },
          suggestion: '补齐表头字段/数据行，并确保门窗表编号与图中门窗一致',
          category: 'schedule',
        });
      }
    }
  }

  // ---- P1-9: 图签字段完整性 ----
  if (wants('titleblock-fields')) {
    const frames = asArray(f.frames).filter(isPlainObject);
    const withTb = frames.filter((fr) => isPlainObject(fr.titleblock) && Object.keys(fr.titleblock).length > 0);
    if (withTb.length === 0) {
      skipped.push({ rule_id: 'titleblock-fields', reason: 'facts 缺少图签字段（titleblock），跳过图签字段校验' });
    } else {
      executed.push('titleblock-fields');
      const groups = Array.isArray(options.titleblockRequiredFields) && options.titleblockRequiredFields.length > 0
        ? options.titleblockRequiredFields.map((k) => ({ key: String(k), re: TITLEBLOCK_RULE_FIELDS.find((g) => g.key === String(k))?.re || new RegExp(String(k), 'i') }))
        : TITLEBLOCK_RULE_FIELDS;
      const problems = [];
      for (const fr of withTb) {
        const entries = Object.entries(asObject(fr.titleblock));
        const missing = groups.filter((g) => !entries.some(([k, v]) => g.re.test(k) && safeString(v).trim() !== ''))
          .map((g) => g.key);
        if (missing.length > 0) {
          problems.push({
            frame_handle: safeString(fr.handle) || safeString(fr.name),
            frame_name: safeString(fr.name),
            missing,
          });
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'titleblock-fields',
          severity: 'warning',
          message: `${problems.length} 个图框图签缺少必填字段`,
          evidence: { count: problems.length, frames: problems.slice(0, 20) },
          suggestion: '补齐图签的图名/图号/比例/日期/设计/审核等字段',
          category: 'titleblock',
        });
      }
    }
  }

  // ---- P1-9: 图纸目录与图框一致性 ----
  if (wants('drawing-catalog')) {
    const tables = asArray(f.tables).filter(isPlainObject);
    const catalogs = tables.map((t) => ({ table: t, cls: classifyScheduleTable(t) }))
      .filter((x) => x.cls && x.cls.type === 'catalog');
    if (catalogs.length === 0) {
      skipped.push({ rule_id: 'drawing-catalog', reason: 'facts 未识别到图纸目录表，跳过目录校验' });
    } else {
      executed.push('drawing-catalog');
      const problems = [];
      const frameNumbers = new Set(asArray(f.frames).filter(isPlainObject)
        .map((fr) => safeString(asObject(fr.titleblock).number).trim().toUpperCase()).filter(Boolean));
      for (const { table, cls } of catalogs) {
        const handle = safeString(table.handle);
        for (const p of cls.problems) problems.push({ handle, ...p });
        const seen = new Set();
        for (const val of cls.numberValues) {
          const key = val.trim().toUpperCase();
          if (!key) continue;
          if (seen.has(key)) problems.push({ handle, type: 'DUPLICATE_CATALOG_NUMBER', number: key });
          else seen.add(key);
        }
        if (frameNumbers.size > 0 && cls.numberValues.length > 0) {
          const listed = new Set(cls.numberValues.map((s) => s.trim().toUpperCase()).filter(Boolean));
          const listedNotFramed = Array.from(listed).filter((n) => !frameNumbers.has(n));
          const framedNotListed = Array.from(frameNumbers).filter((n) => !listed.has(n));
          if (listedNotFramed.length > 0) problems.push({ handle, type: 'CATALOG_NOT_IN_FRAMES', numbers: listedNotFramed.slice(0, 20) });
          if (framedNotListed.length > 0) problems.push({ handle, type: 'FRAME_MISSING_IN_CATALOG', numbers: framedNotListed.slice(0, 20) });
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'drawing-catalog',
          severity: 'warning',
          message: `图纸目录存在 ${problems.length} 处不完整/不一致`,
          evidence: { count: problems.length, problems: problems.slice(0, 20) },
          suggestion: '补齐目录表图号/图名，并与各图框图号保持一致',
          category: 'schedule',
        });
      }
    }
  }

  // ---- P1-9: 视口布局（布局视口存在性/尺寸/锁定） ----
  if (wants('viewport-layout')) {
    const layoutList = asArray(f.layouts).map((l) => (typeof l === 'string' ? { name: l } : asObject(l)))
      .filter((l) => safeString(l.name) !== '');
    const viewports = asArray(f.viewports).filter(isPlainObject);
    if (layoutList.length === 0 && viewports.length === 0) {
      skipped.push({ rule_id: 'viewport-layout', reason: 'facts 缺少布局/视口数据，跳过视口布局校验' });
    } else {
      executed.push('viewport-layout');
      const problems = [];
      const paperViewports = viewports.filter((v) => Math.round(finiteNumber(v.id) ?? 0) !== 1);
      for (const l of layoutList) {
        const name = safeString(l.name);
        if (name.toLowerCase() === 'model') continue;
        const vps = paperViewports.filter((v) => safeString(v.layout).toLowerCase() === name.toLowerCase());
        if (vps.length === 0) {
          problems.push({ layout: name, type: 'LAYOUT_NO_VIEWPORT' });
        }
      }
      for (const v of paperViewports) {
        const layout = safeString(v.layout);
        const w = finiteNumber(v.width) ?? 0;
        const h = finiteNumber(v.height) ?? 0;
        if (w <= 0 || h <= 0) {
          problems.push({ layout, handle: safeString(v.handle), type: 'INVALID_VIEWPORT_SIZE', width: w, height: h });
        }
        if (v.locked === false) {
          problems.push({ layout, handle: safeString(v.handle), type: 'VIEWPORT_UNLOCKED' });
        }
      }
      if (problems.length > 0) {
        pushIssue({
          rule_id: 'viewport-layout',
          severity: 'warning',
          message: `视口布局存在 ${problems.length} 处缺失/未锁定/尺寸异常`,
          evidence: { count: problems.length, layouts: layoutList.map((l) => safeString(l.name)), problems: problems.slice(0, 20) },
          suggestion: '为出图布局创建视口、设置比例并锁定；复核视口尺寸',
          category: 'layout',
        });
      }
    }
  }


  // ---- EQ-P0-1: 压字（文字包围盒重叠） ----
  if (wants('text-overlap')) {
    const boxes = [];
    texts.forEach((t) => {
      const content = textContentForBox(t).trim();
      const hasExplicit = rectOfBBox(t.bbox) || rectOfBBox(t.geometry?.bbox);
      if (!content && !hasExplicit) return;
      const box = textBoxOf(t);
      if (!box) return;
      boxes.push({ t, box });
    });
    if (boxes.length < 2) {
      skipped.push({ rule_id: 'text-overlap', reason: 'facts 缺少足够带坐标/bbox 的文字，跳过压字检查' });
    } else {
      executed.push('text-overlap');
      const threshold = Math.max(0, finiteNumber(options.overlapThreshold)
        ?? finiteNumber(options.textOverlapThreshold) ?? 0.18);
      const pairs = [];
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i];
          const b = boxes[j];
          const ha = safeString(a.t.handle);
          const hb = safeString(b.t.handle);
          if (ha && hb && ha === hb) continue;
          const ia = polygonOverlapArea(a.box.poly, b.box.poly);
          if (ia <= 0) continue;
          const minArea = Math.min(polygonAreaAbs(a.box.poly), polygonAreaAbs(b.box.poly));
          const ratio = minArea > 0 ? ia / minArea : 0;
          if (ratio < threshold) continue;
          pairs.push({
            overlap_ratio: Math.round(ratio * 1000) / 1000,
            overlap_area: Number(ia.toFixed(6)),
            a: textBoxRecord(a.t, a.box),
            b: textBoxRecord(b.t, b.box),
          });
        }
      }
      if (pairs.length > 0) {
        pushIssue({
          rule_id: 'text-overlap',
          severity: 'warning',
          message: `${pairs.length} 对文字包围盒重叠（压字，阈值 ${threshold}）`,
          evidence: {
            count: pairs.length,
            overlap_threshold: threshold,
            pairs: pairs.slice(0, 20),
          },
          suggestion: '移动/缩小重叠文字，或调整对齐与旋转角度避免文字相互遮挡',
          category: 'text',
        });
      }
    }
  }

  // ---- EQ-P0-1: 压线（线段穿过文字包围盒） ----
  if (wants('text-line-collision')) {
    const ignoreRaw = Array.isArray(options.ignoreLayers)
      ? options.ignoreLayers
      : (Array.isArray(options.textLineIgnoreLayers)
        ? options.textLineIgnoreLayers
        : DEFAULT_TEXT_LINE_IGNORE_LAYERS);
    const ignoreList = ignoreRaw.map((s) => safeString(s).trim()).filter(Boolean);
    const boxes = [];
    texts.forEach((t) => {
      const content = textContentForBox(t).trim();
      const hasExplicit = rectOfBBox(t.bbox) || rectOfBBox(t.geometry?.bbox);
      if (!content && !hasExplicit) return;
      const box = textBoxOf(t);
      if (!box) return;
      boxes.push({ t, box });
    });
    const segments = [];
    entities.forEach((e, idx) => {
      if (matchesIgnoredLayer(e.layer, ignoreList)) return;
      const segs = lineSegmentsOfEntity(e);
      segs.forEach((seg, segIdx) => {
        segments.push({
          handle: safeString(e.handle),
          layer: safeString(e.layer),
          type: safeString(e.type),
          segment: seg,
          key: `${safeString(e.handle) || `e${idx}`}#${segIdx}`,
        });
      });
    });
    if (boxes.length === 0 || segments.length === 0) {
      skipped.push({
        rule_id: 'text-line-collision',
        reason: segments.length === 0
          ? 'facts 缺少可解析的线段（LINE/多段线端点/geometry.start-end），跳过压线检查'
          : 'facts 缺少带坐标/bbox 的文字，跳过压线检查',
      });
    } else {
      executed.push('text-line-collision');
      const collisions = [];
      const seenPairs = new Set();
      for (const { t, box } of boxes) {
        const textKey = safeString(t.handle) || safeString(t.content).slice(0, 30);
        for (const seg of segments) {
          const pairKey = `${textKey}|${seg.key}`;
          if (seenPairs.has(pairKey)) continue;
          if (!segmentIntersectsPolygon(seg.segment, box.poly)) continue;
          seenPairs.add(pairKey);
          collisions.push({
            text: textBoxRecord(t, box),
            line: {
              handle: seg.handle,
              layer: seg.layer,
              type: seg.type,
              start: seg.segment[0],
              end: seg.segment[1],
            },
          });
        }
      }
      if (collisions.length > 0) {
        pushIssue({
          rule_id: 'text-line-collision',
          severity: 'warning',
          message: `${collisions.length} 处线段穿过文字包围盒（压线）`,
          evidence: {
            count: collisions.length,
            ignored_layers: ignoreList,
            collisions: collisions.slice(0, 20),
          },
          suggestion: '移动文字或断开/调整穿越文字的线段，确保文字清晰可读',
          category: 'text',
        });
      }
    }
  }

  // ---- EQ-P0-1: 越界（对象 bbox 超出所有图框范围） ----
  if (wants('bbox-out-of-frame')) {
    const frameList = asArray(f.frames).filter(isPlainObject).map((fr) => {
      const bbox = rectOfBBox(fr.bbox);
      return bbox ? { bbox, handle: safeString(fr.handle), name: safeString(fr.name) } : null;
    }).filter(Boolean);
    if (frameList.length === 0) {
      skipped.push({ rule_id: 'bbox-out-of-frame', reason: 'facts 缺少有效图框 bbox（frames[].bbox），跳过图框越界检查' });
    } else {
      const tol = Math.max(0, finiteNumber(options.frameTolerance) ?? 0);
      const candidates = [];
      const textHandles = new Set(texts.map((t) => safeString(t.handle)).filter(Boolean));
      entities.forEach((e) => {
        const type = safeString(e.type).toUpperCase();
        const handle = safeString(e.handle);
        if (handle && textHandles.has(handle) && /^(TEXT|MTEXT|ATTRIB|TCH_TEXT|TCH_MTEXT)$/.test(type)) return;
        const bbox = bboxOfEntity(e);
        if (!bbox) return;
        candidates.push({ kind: 'entity', handle, layer: safeString(e.layer), type: safeString(e.type), bbox });
      });
      texts.forEach((t) => {
        const box = textBoxOf(t);
        if (!box) return;
        candidates.push({
          kind: 'text',
          handle: safeString(t.handle),
          layer: safeString(t.layer),
          type: safeString(t.type, 'TEXT'),
          bbox: box.bbox,
          text: textContentForBox(t).slice(0, 60),
        });
      });
      asArray(f.rooms).filter(isPlainObject).forEach((r) => {
        const bbox = rectOfBBox(r.bbox);
        if (!bbox) return;
        candidates.push({
          kind: 'room',
          handle: safeString(r.handle || r.id),
          layer: safeString(r.layer),
          name: safeString(r.name),
          bbox,
        });
      });
      if (candidates.length === 0) {
        skipped.push({ rule_id: 'bbox-out-of-frame', reason: 'facts 缺少可校验 bbox 的对象，跳过图框越界检查' });
      } else {
        executed.push('bbox-out-of-frame');
        const insideAnyFrame = (bbox) => frameList.some((fr) => (
          bbox[0] >= fr.bbox[0] - tol && bbox[1] >= fr.bbox[1] - tol
          && bbox[2] <= fr.bbox[2] + tol && bbox[3] <= fr.bbox[3] + tol
        ));
        const outside = candidates.filter((c) => !insideAnyFrame(c.bbox));
        if (outside.length > 0) {
          pushIssue({
            rule_id: 'bbox-out-of-frame',
            severity: 'warning',
            message: `${outside.length} 个对象超出图框范围（容差 ${tol}）`,
            evidence: {
              count: outside.length,
              tolerance: tol,
              frame_count: frameList.length,
              frames: frameList.slice(0, 10).map((fr) => ({ handle: fr.handle, name: fr.name, bbox: fr.bbox })),
              items: outside.slice(0, 20),
            },
            suggestion: '将越界对象移入图框内，或确认其是否属于其它图框/布局',
            category: 'geometry',
          });
        }
      }
    }
  }

  // ---- EQ-P0-1: 残留文字/属性黑名单 ----
  if (wants('text-residue-blacklist')) {
    const terms = options.blacklist !== undefined && options.blacklist !== null
      ? normalizeBlacklist(options.blacklist)
      : DEFAULT_RESIDUE_BLACKLIST;
    const candidates = [];
    const seen = new Set();
    const addCandidate = (kind, ref, value, dedupeKey) => {
      const text = safeString(value);
      if (!text.trim()) return;
      const key = dedupeKey || `${kind}|${ref.handle || ''}|${text}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ kind, ...ref, value: text });
    };
    texts.forEach((t) => {
      const handle = safeString(t.handle);
      const content = safeString(t.content ?? t.text);
      addCandidate('text', { field: 'content', handle, layer: safeString(t.layer), type: safeString(t.type, 'TEXT') },
        content, `text|${handle}|${content}`);
    });
    entities.forEach((e) => {
      const handle = safeString(e.handle);
      const layer = safeString(e.layer);
      const type = safeString(e.type);
      const textLike = /^(TEXT|MTEXT|ATTRIB|TCH_TEXT|TCH_MTEXT)$/i.test(type) || e.text !== undefined || e.content !== undefined;
      if (textLike) {
        const content = safeString(e.text ?? e.content);
        addCandidate('text', { field: 'text', handle, layer, type }, content, `text|${handle}|${content}`);
      }
      const attrs = normalizeAttributes(e);
      for (const [tag, value] of Object.entries(attrs)) {
        addCandidate('attribute', {
          field: `attribs.${tag}`, tag, handle, layer, type,
        }, value, `attr|${handle}|${tag}|${safeString(value)}`);
      }
    });
    if (terms.length === 0) {
      skipped.push({ rule_id: 'text-residue-blacklist', reason: 'blacklist 为空，跳过残留关键词检查' });
    } else if (candidates.length === 0) {
      skipped.push({ rule_id: 'text-residue-blacklist', reason: 'facts 不含可扫描的文字/属性，跳过残留关键词检查' });
    } else {
      executed.push('text-residue-blacklist');
      const matchers = terms.map((term) => ({ term, test: blacklistMatcher(term) })).filter((m) => m.test);
      const hits = [];
      const byTerm = {};
      for (const term of terms) byTerm[term] = 0;
      for (const candidate of candidates) {
        for (const { term, test } of matchers) {
          if (!test(candidate.value)) continue;
          byTerm[term] += 1;
          hits.push({
            term,
            kind: candidate.kind,
            field: candidate.field,
            handle: candidate.handle,
            layer: candidate.layer,
            type: candidate.type || null,
            tag: candidate.tag || null,
            value: candidate.value.slice(0, 120),
          });
          break;
        }
      }
      if (hits.length > 0) {
        pushIssue({
          rule_id: 'text-residue-blacklist',
          severity: 'warning',
          message: `${hits.length} 处文字/属性命中残留关键词黑名单`,
          evidence: {
            count: hits.length,
            terms,
            by_term: byTerm,
            hits: hits.slice(0, 50),
          },
          suggestion: '清理或替换残留的 AI/生成器占位文字与块属性，改为正式图纸内容',
          category: 'text',
        });
      }
    }
  }

  // ---- EQ-P0-1: 图片/外部参照断链 ----
  if (wants('unresolved-image')) {
    const refs = collectReferenceItems(f);
    if (refs.length === 0) {
      skipped.push({ rule_id: 'unresolved-image', reason: 'facts 不含图片/外部参照数据（images/xrefs/IMAGE/XREF 实体），跳过断链检查' });
    } else {
      executed.push('unresolved-image');
      const unresolved = [];
      for (const { source, kind, item } of refs) {
        const reason = unresolvedReferenceReason(item);
        if (!reason) continue;
        unresolved.push({
          kind,
          source,
          handle: safeString(item.handle),
          layer: safeString(item.layer),
          name: safeString(item.name || item.block || item.xref_name || item.image_name || item.definition || item.id),
          path: safeString(item.path || item.file || item.filename || item.file_path || item.source_path),
          status: safeString(item.status || item.state || item.xref_status || item.image_status || item.link_status),
          reason,
        });
      }
      if (unresolved.length > 0) {
        pushIssue({
          rule_id: 'unresolved-image',
          severity: 'warning',
          message: `${unresolved.length} 个图片/外部参照断链（无法解析引用）`,
          evidence: {
            count: unresolved.length,
            reference_count: refs.length,
            references: unresolved.slice(0, 50),
          },
          suggestion: '重新指定图片/外部参照文件路径，或移除失效引用后重新加载图纸',
          category: 'reference',
        });
      }
    }
  }

  return {
    issues,
    summary: { ...summarizeIssues(issues), rules_executed: executed, skipped },
  };
}

// =============================================================================
// 3) drawing_check_rules — 基础规则 + 可选 CAD 内 at-validate
// =============================================================================

function mapAtValidateIssues(report) {
  const issues = [];
  for (const row of asArray(report?.violations)) {
    if (!isPlainObject(row)) continue;
    const code = safeString(row.code) || safeString(row.rule) || 'AT-VALIDATE';
    const expected = safeString(row.expected);
    const value = safeString(row.value);
    const note = safeString(row.note);
    const parts = [];
    if (note) parts.push(note);
    if (expected || value) parts.push(`期望 ${expected || '-'} / 实测 ${value || '-'}`);
    issues.push({
      rule_id: code,
      severity: 'warning',
      message: parts.join('；') || `违反治理规则 ${code}`,
      evidence: {
        handle: safeString(row.handle),
        layer: safeString(row.layer),
        entity: safeString(row.entity),
        expected,
        value,
        rule: safeString(row.rule),
        index: finiteNumber(row.index),
      },
      source: 'at-validate:ai-governance-json',
      confidence: 0.8,
      category: safeString(row.rule) || 'governance',
    });
  }
  return issues;
}

const AT_VALIDATE_PROBE = `(vl-prin1-to-string (if (member "AT-VALIDATE:AI-GOVERNANCE-JSON" (atoms-family 1)) (vl-catch-all-apply 'at-validate:ai-governance-json (list nil)) "AT-VALIDATE-NOT-LOADED"))`;

async function callAtValidate(params = {}) {
  try {
    await ensureCad();
  } catch (e) {
    return { available: false, reason: `CAD 未连接: ${e.message}`, issues: [] };
  }
  try {
    const raw = await cad.sendCommandWithResult(AT_VALIDATE_PROBE);
    const parsed = parseLispRecursive(raw);
    if (typeof parsed !== 'string') {
      return { available: false, reason: 'at-validate 返回值无法解析', issues: [] };
    }
    if (parsed === 'AT-VALIDATE-NOT-LOADED') {
      return {
        available: false,
        reason: 'at-validate 函数未加载（请在 CAD 中加载 at-validate 包后再试）',
        issues: [],
      };
    }
    if (!parsed.trim().startsWith('{')) {
      return { available: false, reason: `at-validate 执行失败: ${parsed.slice(0, 200)}`, issues: [] };
    }
    let report;
    try {
      report = JSON.parse(parsed);
    } catch (e) {
      return { available: false, reason: `at-validate JSON 解析失败: ${e.message}`, issues: [] };
    }
    const issues = mapAtValidateIssues(report);
    return {
      available: true,
      profile: report?.profile ?? params.profile ?? null,
      report_schema: report?.schema ?? null,
      report_summary: isPlainObject(report?.summary) ? report.summary : null,
      skipped: asArray(report?.skipped),
      issue_count: issues.length,
      issues,
    };
  } catch (e) {
    log(`drawingCheckRules at-validate failed: ${e.message}`);
    return { available: false, reason: `at-validate 调用异常: ${e.message}`, issues: [] };
  }
}

export async function drawingCheckRules(params = {}) {
  const loaded = await loadFacts(params);
  if (loaded.error) {
    return structuredResult({
      ok: false,
      error: { code: 'FACTS_UNAVAILABLE', message: loaded.error },
      issues: [],
      summary: summarizeIssues([]),
      disclaimer: DISCLAIMER,
    }, { isError: true });
  }
  const facts = loaded.facts;
  const basic = runBasicRules(facts, {
    rules: params.rules,
    minTextHeight: params.minTextHeight,
    maxTextHeight: params.maxTextHeight,
    allowedLayers: params.allowedLayers,
    minLineweight: params.minLineweight,
    maxLineweight: params.maxLineweight,
    closureTolerance: params.closureTolerance,
    minOverlapRatio: params.minOverlapRatio,
    bounds: params.bounds,
    container: params.container,
    boundsTolerance: params.boundsTolerance,
    openingTolerance: params.openingTolerance,
    pipeTolerance: params.pipeTolerance,
    annotationTolerance: params.annotationTolerance,
    annotationOverlapRatio: params.annotationOverlapRatio,
    roomAreaTolerance: params.roomAreaTolerance,
    dimensionTolerance: params.dimensionTolerance,
    axisTolerance: params.axisTolerance,
    titleblockRequiredFields: params.titleblockRequiredFields,
    overlapThreshold: params.overlapThreshold,
    frameTolerance: params.frameTolerance,
    blacklist: params.blacklist,
    ignoreLayers: params.ignoreLayers,
  });
  const issues = [...basic.issues];
  let atValidate = { available: false, reason: '未请求（includeAtValidate=false）' };
  if (params.includeAtValidate === true) {
    atValidate = await callAtValidate(params);
    if (atValidate.available) issues.push(...atValidate.issues);
  }
  const summary = {
    ...summarizeIssues(issues),
    basic: {
      rules_executed: basic.summary.rules_executed,
      skipped: basic.summary.skipped,
    },
    at_validate: {
      requested: params.includeAtValidate === true,
      available: atValidate.available,
      reason: atValidate.reason || null,
      issue_count: asArray(atValidate.issues).length,
    },
  };
  const errorCount = summary.error_count + summary.critical_count;
  const payload = {
    ok: errorCount === 0,
    facts_source: loaded.source,
    drawing: safeString(asObject(facts.source).drawing),
    profile: params.profile ?? null,
    issues,
    summary,
    at_validate: atValidate,
    generated: new Date().toISOString(),
    disclaimer: DISCLAIMER,
    note: '内置基础规则为确定性 JS 实现；专业规则包（at-validate profile）需 includeAtValidate=true 或外部规则引擎',
  };
  return structuredResult(payload);
}

// =============================================================================
// 3b) drawing_annotation_plan — 标注/表格/图框/布局出图深化计划（纯 JS，只读）
// =============================================================================

function formatElevation(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const abs = Math.abs(n).toFixed(3);
  if (Math.abs(n) < 0.0005) return `±${abs}`;
  return `${n > 0 ? '+' : '-'}${abs}`;
}

function roomAreaM2(area, source) {
  const n = finiteNumber(area);
  if (n === null || n <= 0) return null;
  const mmPerUnit = finiteNumber(asObject(source).mm_per_unit);
  if (mmPerUnit !== null && mmPerUnit > 0) return (n * mmPerUnit * mmPerUnit) / 1e6;
  if (safeString(asObject(source).units) === 'm') return n;
  return null;
}

/**
 * 基于 facts 生成标注/图框/表格/视口出图深化计划，并给出避让后的标注位置。
 * 仅返回确定性计划与校验结果，不修改图纸、不执行 LISP。
 */
export function planDrawingAnnotations(facts, options = {}) {
  const f = asObject(facts);
  const source = asObject(f.source);
  const texts = asArray(f.texts).filter(isPlainObject);
  const frames = asArray(f.frames).filter(isPlainObject);
  const rooms = asArray(f.rooms).filter(isPlainObject);
  const doors = asArray(f.doors).filter(isPlainObject);
  const windows = asArray(f.windows).filter(isPlainObject);
  const grids = asArray(f.grids).filter(isPlainObject);
  const defaultHeight = finiteNumber(options.textHeight) ?? finiteNumber(options.labelHeight) ?? 3.5;
  const occupancy = [];
  const placements = [];

  const rectFor = (x, y, content, height) => {
    const hh = height > 0 ? height : defaultHeight;
    const chars = Math.max(1, Array.from(String(content || '')).length);
    const ww = Math.max(hh, chars * hh * 0.65);
    return [x, y, x + ww, y + hh];
  };
  for (const t of texts) {
    const x = finiteNumber(t.x);
    const y = finiteNumber(t.y);
    if (x === null || y === null) continue;
    occupancy.push({
      handle: safeString(t.handle),
      rect: rectFor(x, y, safeString(t.content), finiteNumber(t.height) ?? defaultHeight),
    });
  }
  const frameBBox = (() => {
    for (const fr of frames) {
      const b = rectOfBBox(fr.bbox);
      if (b) return b;
    }
    if (rooms.length > 0) {
      const rects = rooms.map((r) => rectOfBBox(r.bbox)).filter(Boolean);
      if (rects.length > 0) {
        return [
          Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])),
          Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3])),
        ];
      }
    }
    return null;
  })();

  const place = (kind, content, anchor, meta = {}) => {
    if (!anchor || !content) return null;
    const h = finiteNumber(meta.height) ?? defaultHeight;
    const ax = finiteNumber(anchor.x);
    const ay = finiteNumber(anchor.y);
    if (ax === null || ay === null) return null;
    const base = rectFor(ax, ay, content, h);
    const w = base[2] - base[0];
    const hh = base[3] - base[1];
    const offsets = [
      [0, 0], [0, hh * 2], [0, -hh * 2], [w + hh, 0], [-w - hh, 0],
      [0, hh * 4], [0, -hh * 4], [w + hh, hh * 2], [-w - hh, hh * 2],
    ];
    let best = null;
    let originalHits = [];
    for (const [dx, dy] of offsets) {
      const rect = [base[0] + dx, base[1] + dy, base[2] + dx, base[3] + dy];
      const hits = occupancy.filter((o) => overlapArea(rect, o.rect) > 0);
      if (dx === 0 && dy === 0) originalHits = hits;
      const overlap = hits.reduce((sum, o) => sum + overlapArea(rect, o.rect), 0);
      const outside = frameBBox && (rect[0] < frameBBox[0] || rect[1] < frameBBox[1]
        || rect[2] > frameBBox[2] || rect[3] > frameBBox[3]) ? 1 : 0;
      const score = overlap * 1000 + outside;
      if (!best || score < best.score) {
        best = { dx, dy, rect, hits, score };
      }
      if (score === 0) break;
    }
    const avoided = Array.from(new Set([
      ...originalHits.map((o) => o.handle),
      ...best.hits.map((o) => o.handle),
    ])).filter(Boolean);
    occupancy.push({ handle: `planned:${kind}:${placements.length + 1}`, rect: best.rect });
    const item = {
      kind,
      text: String(content),
      layer: safeString(meta.layer) || null,
      target_handle: safeString(meta.target_handle) || null,
      position: [Math.round((ax + best.dx) * 1e6) / 1e6, Math.round((ay + best.dy) * 1e6) / 1e6],
      bbox: best.rect.map((n) => Math.round(n * 1e6) / 1e6),
      text_height: h,
      shift: [Math.round(best.dx * 1e6) / 1e6, Math.round(best.dy * 1e6) / 1e6],
      avoided_handles: avoided,
      collision: originalHits.length > 0 || best.hits.length > 0,
      status: (best.dx !== 0 || best.dy !== 0) ? 'shifted' : 'planned',
      ...meta.extra,
    };
    placements.push(item);
    return item;
  };

  // 房间名 + 面积
  for (const r of rooms) {
    const b = rectOfBBox(r.bbox);
    if (!b) continue;
    const name = safeString(r.name).trim();
    const baseName = !name || /^ROOM-/i.test(name) ? '房间' : name.replace(/\s*\d+(?:\.\d+)?\s*(?:㎡|m²|m2|平方米)\s*$/i, '').trim();
    const m2 = roomAreaM2(r.area, source);
    const content = m2 !== null ? `${baseName || '房间'} ${m2.toFixed(2)}㎡` : (baseName || '房间');
    place('room_label', content, { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }, {
      layer: safeString(r.layer) || 'ROOM-TEXT',
      target_handle: safeString(r.handle),
      extra: { room_id: safeString(r.id), area_m2: m2 === null ? null : Math.round(m2 * 100) / 100 },
    });
    // 尺寸链：水平宽度 + 垂直高度
    const width = b[2] - b[0];
    const height = b[3] - b[1];
    place('dimension_chain', fmtNum(width) ?? '', { x: b[0], y: b[1] - defaultHeight * 3 }, {
      layer: 'DIM', target_handle: safeString(r.handle), extra: { axis: 'horizontal', value: width },
    });
    place('dimension_chain', fmtNum(height) ?? '', { x: b[0] - defaultHeight * 6, y: b[1] }, {
      layer: 'DIM', target_handle: safeString(r.handle), extra: { axis: 'vertical', value: height },
    });
  }

  // 轴号
  for (const g of grids) {
    const name = safeString(g.name).trim();
    if (!name) continue;
    const coord = finiteNumber(g.coordinate);
    const base = frameBBox || [0, 0, 0, 0];
    let anchor;
    if (safeString(g.direction) === 'vertical') {
      anchor = { x: coord ?? base[1], y: base[3] + defaultHeight * 3 };
    } else if (safeString(g.direction) === 'horizontal') {
      anchor = { x: base[0] - defaultHeight * 8, y: coord ?? base[1] };
    } else {
      anchor = { x: coord ?? base[0], y: base[3] + defaultHeight * 3 };
    }
    place('axis_number', name, anchor, {
      layer: safeString(g.layer) || 'AXIS',
      target_handle: safeString(g.handle),
      extra: { direction: safeString(g.direction) || null, coordinate: coord },
    });
  }

  // 门窗编号
  const openingSeq = { door: 0, window: 0 };
  for (const [kind, list] of [['door', doors], ['window', windows]]) {
    for (const o of list) {
      const idx = openingSeq[kind] + 1;
      openingSeq[kind] = idx;
      const width = finiteNumber(o.width);
      const existing = safeString(o.number).trim();
      const auto = kind === 'door'
        ? `M${String(Math.round(width ?? 900)).padStart(4, '0')}`
        : `C${String(Math.round(width ?? 900)).padStart(4, '0')}`;
      const content = existing || `${auto}${idx > 1 ? `-${idx}` : ''}`;
      const p = pointOfItem(o);
      if (!p) continue;
      const anchor = { x: p.x, y: p.y };
      place('opening_number', content, anchor, {
        layer: kind === 'door' ? 'DOOR-TEXT' : 'WINDOW-TEXT',
        target_handle: safeString(o.handle),
        extra: { opening_kind: kind, auto_generated: !existing, width: width ?? null },
      });
    }
  }

  // 标高
  const elevSources = [];
  for (const el of asArray(f.elevations).filter(isPlainObject)) {
    elevSources.push({ value: finiteNumber(el.value), x: finiteNumber(el.x), y: finiteNumber(el.y), handle: safeString(el.handle), existing: true });
  }
  if (Array.isArray(options.elevations)) {
    for (const raw of options.elevations) {
      const obj = isPlainObject(raw) ? raw : { value: raw };
      elevSources.push({
        value: finiteNumber(obj.value ?? obj.elevation),
        x: finiteNumber(obj.x),
        y: finiteNumber(obj.y),
        handle: safeString(obj.handle),
        existing: false,
      });
    }
  }
  const elevBase = frameBBox ? { x: frameBBox[0] + defaultHeight * 6, y: frameBBox[1] + frameBBox[3] / 2 } : { x: 0, y: 0 };
  const seenElev = new Set();
  for (const el of elevSources) {
    const text = formatElevation(el.value);
    if (!text || seenElev.has(text)) continue;
    seenElev.add(text);
    const anchor = (el.x !== null && el.y !== null) ? { x: el.x, y: el.y } : elevBase;
    place('elevation_mark', text, anchor, {
      layer: 'ELEV',
      target_handle: el.handle,
      extra: { elevation: el.value, existing: el.existing },
    });
  }

  // 表格：材料表/门窗表/设备表/目录
  const tables = asArray(f.tables).filter(isPlainObject);
  const classified = tables.map((t) => ({ table: t, cls: classifyScheduleTable(t) })).filter((x) => x.cls);
  const scheduleTypes = ['material', 'door_window', 'equipment'];
  const requested = Array.isArray(options.schedules) ? new Set(options.schedules.map(String)) : new Set();
  const schedules = [];
  for (const { table, cls } of classified) {
    schedules.push({
      schedule_type: cls.type,
      handle: safeString(table.handle),
      row_count: asArray(table.rows).length,
      data_row_count: cls.dataRows.length,
      columns: cls.headers || [],
      problems: cls.problems,
      status: cls.problems.length > 0 ? 'needs_fix' : 'ok',
    });
  }
  for (const type of scheduleTypes) {
    if (requested.has(type) && !classified.some((x) => x.cls.type === type)) {
      const suggestedColumns = type === 'door_window'
        ? ['编号', '宽', '高', '数量']
        : ['名称', '型号/规格', '单位', '数量'];
      schedules.push({ schedule_type: type, handle: null, row_count: 0, data_row_count: 0, columns: [], problems: [{ type: 'EMPTY_SCHEDULE' }], status: 'missing', suggested_columns: suggestedColumns });
    }
  }

  // 图签字段
  const titleblockRequired = Array.isArray(options.titleblockRequiredFields) && options.titleblockRequiredFields.length > 0
    ? options.titleblockRequiredFields.map(String)
    : TITLEBLOCK_RULE_FIELDS.map((g) => g.key);
  const titleblock = frames.map((fr) => {
    const tb = asObject(fr.titleblock);
    const entries = Object.entries(tb);
    const present = {};
    for (const [k, v] of entries) present[k] = safeString(v);
    const missing = titleblockRequired.filter((key) => {
      const g = TITLEBLOCK_RULE_FIELDS.find((x) => x.key === key);
      const re = g ? g.re : new RegExp(key, 'i');
      return !entries.some(([k, v]) => re.test(k) && safeString(v).trim() !== '');
    });
    return {
      frame_handle: safeString(fr.handle) || safeString(fr.name),
      frame_name: safeString(fr.name),
      layout: safeString(fr.layout),
      scale: fr.scale ?? null,
      fields: present,
      missing_fields: missing,
      status: missing.length > 0 ? 'needs_fix' : 'ok',
    };
  });

  // 图纸目录
  const catalogs = classified.filter((x) => x.cls.type === 'catalog').map(({ table, cls }) => {
    const seen = new Set();
    const duplicates = [];
    for (const val of cls.numberValues) {
      const key = val.trim().toUpperCase();
      if (!key) continue;
      if (seen.has(key)) duplicates.push(key);
      else seen.add(key);
    }
    const frameNumbers = new Set(frames.map((fr) => safeString(asObject(fr.titleblock).number).trim().toUpperCase()).filter(Boolean));
    const listed = new Set(cls.numberValues.map((s) => s.trim().toUpperCase()).filter(Boolean));
    return {
      handle: safeString(table.handle),
      rows: cls.dataRows,
      numbers: cls.numberValues,
      problems: cls.problems,
      duplicate_numbers: duplicates,
      missing_in_catalog: Array.from(frameNumbers).filter((n) => !listed.has(n)),
      not_in_frames: Array.from(listed).filter((n) => !frameNumbers.has(n)),
      status: (cls.problems.length > 0 || duplicates.length > 0) ? 'needs_fix' : 'ok',
    };
  });

  // 视口布局
  const layoutList = asArray(f.layouts).map((l) => (typeof l === 'string' ? { name: l } : asObject(l))).filter((l) => safeString(l.name));
  const viewportList = asArray(f.viewports).filter(isPlainObject);
  const layouts = layoutList.map((l) => {
    const name = safeString(l.name);
    const vps = viewportList.filter((v) => safeString(v.layout).toLowerCase() === name.toLowerCase()
      && Math.round(finiteNumber(v.id) ?? 0) !== 1);
    const paper = name.toLowerCase() !== 'model';
    return {
      layout: name,
      current: Boolean(l.current),
      viewport_count: vps.length,
      locked_count: vps.filter((v) => v.locked === true).length,
      status: paper && vps.length === 0 ? 'needs_fix' : 'ok',
    };
  });

  // 标注碰撞与完整性校验
  const checkRules = [
    'annotation-collision', 'annotation-duplicate', 'annotation-missing',
    'dimension-chain', 'axis-number', 'room-area', 'opening-number',
    'elevation-annotation', 'schedule-completeness', 'table-consistency',
    'titleblock-fields', 'drawing-catalog', 'viewport-layout',
  ];
  const check = runBasicRules(f, { ...options, rules: checkRules });
  const collisions = check.issues.filter((i) => i.rule_id === 'annotation-collision');

  const summary = {
    placement_count: placements.length,
    shifted_count: placements.filter((p) => p.collision).length,
    room_label_count: placements.filter((p) => p.kind === 'room_label').length,
    dimension_chain_count: placements.filter((p) => p.kind === 'dimension_chain').length,
    axis_number_count: placements.filter((p) => p.kind === 'axis_number').length,
    opening_number_count: placements.filter((p) => p.kind === 'opening_number').length,
    elevation_count: placements.filter((p) => p.kind === 'elevation_mark').length,
    schedule_count: schedules.length,
    titleblock_missing_count: titleblock.filter((t) => t.missing_fields.length > 0).length,
    catalog_count: catalogs.length,
    layout_count: layouts.length,
    collision_issue_count: collisions.length,
    check_issue_count: check.issues.length,
  };

  return {
    dryRun: true,
    summary,
    placements,
    schedules,
    titleblock,
    catalogs,
    layouts,
    collisions,
    completeness: {
      issues: check.issues,
      summary: check.summary,
      complete: check.issues.length === 0,
    },
  };
}

export async function drawingAnnotationPlan(params = {}) {
  const loaded = await loadFacts(params);
  if (loaded.error) {
    return structuredResult({
      ok: false,
      error: { code: 'FACTS_UNAVAILABLE', message: loaded.error },
      disclaimer: DISCLAIMER,
    }, { isError: true });
  }
  const facts = loaded.facts;
  const plan = planDrawingAnnotations(facts, {
    textHeight: params.textHeight,
    elevations: params.elevations,
    schedules: params.schedules,
    titleblockRequiredFields: params.titleblockRequiredFields,
    annotationTolerance: params.annotationTolerance,
    annotationOverlapRatio: params.annotationOverlapRatio,
    roomAreaTolerance: params.roomAreaTolerance,
    dimensionTolerance: params.dimensionTolerance,
    axisTolerance: params.axisTolerance,
  });
  return structuredResult({
    ok: true,
    facts_source: loaded.source,
    drawing: safeString(asObject(facts.source).drawing),
    ...plan,
    generated: new Date().toISOString(),
    disclaimer: DISCLAIMER,
    note: '仅生成确定性标注/表格/图框/布局出图计划与完整性校验，不修改图纸；实际写图需由调用方确认后使用专业包/绘图工具执行',
  });
}

// =============================================================================
// 4) drawing_verify — 确定性验收 checks
// =============================================================================

function verifyEntityCount(f, params) {
  const entities = asArray(f.entities).filter(isPlainObject);
  const type = params.type != null ? safeString(params.type).toUpperCase() : null;
  const layer = params.layer != null ? safeString(params.layer).toLowerCase() : null;
  const filtered = !type && !layer;
  let actual;
  let matched = [];
  if (filtered) {
    const summaryCount = finiteNumber(asObject(f.summary).entity_count);
    actual = summaryCount !== null ? summaryCount : entities.length;
  } else {
    matched = entities.filter((e) => {
      if (type && safeString(e.type).toUpperCase() !== type) return false;
      if (layer && safeString(e.layer).toLowerCase() !== layer) return false;
      return true;
    });
    actual = matched.length;
  }
  const min = finiteNumber(params.min);
  const max = finiteNumber(params.max);
  const expectedCount = finiteNumber(params.count);
  const reasons = [];
  if (expectedCount === null && min === null && max === null) {
    reasons.push('缺少期望值（min/max/count）');
  }
  if (expectedCount !== null && actual !== expectedCount) reasons.push(`期望 count=${expectedCount}`);
  if (min !== null && actual < min) reasons.push(`< min ${min}`);
  if (max !== null && actual > max) reasons.push(`> max ${max}`);
  const pass = reasons.length === 0;
  const evidence = {
    type,
    layer,
    actual,
    min,
    max,
    expected_count: expectedCount,
    from_summary: filtered,
    handles: matched.map((e) => safeString(e.handle)).filter(Boolean).slice(0, 10),
  };
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence,
    message: pass
      ? `实体数 ${actual} 符合期望`
      : `实体数 ${actual} 不符合期望（${reasons.join('; ')}）`,
  };
}

function verifyLayerPresent(f, params) {
  const layers = asArray(f.layers).filter(isPlainObject).map((l) => safeString(l.name).toLowerCase());
  const wanted = Array.isArray(params.names)
    ? params.names.map((n) => safeString(n)).filter(Boolean)
    : (params.name != null && safeString(params.name) ? [safeString(params.name)] : []);
  if (wanted.length === 0) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params },
      message: '缺少 params.name 或 params.names',
    };
  }
  const present = wanted.filter((n) => layers.includes(n.toLowerCase()));
  const missing = wanted.filter((n) => !layers.includes(n.toLowerCase()));
  const pass = missing.length === 0;
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: { wanted, present, missing, layer_count: layers.length },
    message: pass ? `图层存在: ${wanted.join(', ')}` : `缺少图层: ${missing.join(', ')}`,
  };
}

function verifyTextPresent(f, params) {
  const texts = asArray(f.texts).filter(isPlainObject);
  const caseSensitive = params.caseSensitive === true;
  const norm = (s) => (caseSensitive ? s : s.toLowerCase());
  const text = params.text != null ? safeString(params.text) : null;
  const contains = params.contains != null ? safeString(params.contains) : null;
  const regex = params.regex != null ? safeString(params.regex) : null;
  if (text === null && contains === null && regex === null) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params },
      message: '缺少 params.text / params.contains / params.regex',
    };
  }
  let re = null;
  if (regex !== null) {
    try {
      re = new RegExp(regex, caseSensitive ? '' : 'i');
    } catch (e) {
      return {
        pass: false,
        status: 'fail',
        evidence: { regex },
        message: `无效正则: ${e.message}`,
      };
    }
  }
  const layer = params.layer != null ? safeString(params.layer).toLowerCase() : null;
  const matched = texts.filter((t) => {
    if (layer && safeString(t.layer).toLowerCase() !== layer) return false;
    const content = safeString(t.content);
    if (text !== null && norm(content.trim()) !== norm(text.trim())) return false;
    if (contains !== null && !norm(content).includes(norm(contains))) return false;
    if (re && !re.test(content)) return false;
    return true;
  });
  const pass = matched.length > 0;
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: {
      text,
      contains,
      regex,
      layer,
      case_sensitive: caseSensitive,
      matched_count: matched.length,
      handles: matched.map((t) => safeString(t.handle)).filter(Boolean).slice(0, 10),
      sample: matched[0] ? safeString(matched[0].content).slice(0, 120) : null,
    },
    message: pass ? `命中 ${matched.length} 条文字` : '未找到匹配文字',
  };
}

function verifyElementExists(f, params) {
  const criteriaKeys = ['type', 'layer', 'block', 'text', 'handle']
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '');
  if (criteriaKeys.length === 0) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params },
      message: '缺少匹配条件（type/layer/block/text/handle 至少一个）',
    };
  }
  const has = (k) => criteriaKeys.includes(k);
  const matched = asArray(f.entities).filter(isPlainObject).filter((e) => {
    if (has('type') && safeString(e.type).toUpperCase() !== safeString(params.type).toUpperCase()) return false;
    if (has('layer') && safeString(e.layer).toLowerCase() !== safeString(params.layer).toLowerCase()) return false;
    if (has('block') && safeString(e.block).toLowerCase() !== safeString(params.block).toLowerCase()) return false;
    if (has('text') && !safeString(e.text).includes(safeString(params.text))) return false;
    if (has('handle') && safeString(e.handle).toLowerCase() !== safeString(params.handle).toLowerCase()) return false;
    return true;
  });
  if (matched.length === 0 && has('block') && !has('handle')) {
    const blk = asArray(f.blocks).filter(isPlainObject).find(
      (b) => safeString(b.name).toLowerCase() === safeString(params.block).toLowerCase()
        && Number(b.count) > 0,
    );
    if (blk) matched.push({ type: 'INSERT', block: safeString(blk.name), handle: '', layer: '' });
  }
  const pass = matched.length > 0;
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: {
      criteria: Object.fromEntries(criteriaKeys.map((k) => [k, params[k]])),
      matched_count: matched.length,
      handles: matched.map((e) => safeString(e.handle)).filter(Boolean).slice(0, 10),
      matched_sample: matched.slice(0, 3).map((e) => ({
        type: safeString(e.type),
        layer: safeString(e.layer),
        block: safeString(e.block),
        handle: safeString(e.handle),
      })),
    },
    message: pass ? `找到 ${matched.length} 个匹配图元` : '未找到匹配图元',
  };
}

function verifyBBoxInside(f, params) {
  const bbox = isBBox4(params.bbox) ? params.bbox : null;
  if (!bbox) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params },
      message: '缺少合法 params.bbox（[x1,y1,x2,y2] 数字数组）',
    };
  }
  let container = isBBox4(params.container) ? params.container : null;
  let frameHandle = null;
  let frameIndex = null;
  if (!container) {
    const frames = asArray(f.frames).filter(isPlainObject);
    const idxRaw = finiteNumber(params.frame);
    const idx = idxRaw === null ? 0 : Math.max(0, Math.round(idxRaw));
    const frame = frames[idx];
    if (frame && isBBox4(frame.bbox)) {
      container = frame.bbox;
      frameHandle = safeString(frame.handle) || null;
      frameIndex = idx;
    }
  }
  if (!container) {
    return {
      pass: false,
      status: 'fail',
      evidence: { bbox, params },
      message: '缺少 container 或可用图框 bbox',
    };
  }
  const tol = finiteNumber(params.tolerance) ?? 0;
  const pass = bbox[0] >= container[0] - tol
    && bbox[1] >= container[1] - tol
    && bbox[2] <= container[2] + tol
    && bbox[3] <= container[3] + tol;
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: { bbox, container, frame_index: frameIndex, frame_handle: frameHandle, tolerance: tol },
    message: pass ? 'bbox 位于容器内' : 'bbox 超出容器范围',
  };
}

function verifyRuleSet(f, params) {
  const result = runBasicRules(f, {
    rules: params.rules,
    minTextHeight: params.minTextHeight ?? params.textHeightMin,
    maxTextHeight: params.maxTextHeight ?? params.textHeightMax,
    allowedLayers: params.allowedLayers,
    minLineweight: params.minLineweight,
    maxLineweight: params.maxLineweight,
    closureTolerance: params.closureTolerance,
    minOverlapRatio: params.minOverlapRatio,
    bounds: params.bounds,
    container: params.container,
    boundsTolerance: params.boundsTolerance,
    openingTolerance: params.openingTolerance,
    pipeTolerance: params.pipeTolerance,
    annotationTolerance: params.annotationTolerance,
    annotationOverlapRatio: params.annotationOverlapRatio,
    roomAreaTolerance: params.roomAreaTolerance,
    dimensionTolerance: params.dimensionTolerance,
    axisTolerance: params.axisTolerance,
    titleblockRequiredFields: params.titleblockRequiredFields,
    overlapThreshold: params.overlapThreshold,
    frameTolerance: params.frameTolerance,
    blacklist: params.blacklist,
    ignoreLayers: params.ignoreLayers,
  });
  const errors = result.issues.filter((i) => i.severity === 'error' || i.severity === 'critical');
  const pass = errors.length === 0;
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: {
      profile: params.profile ?? null,
      rule_set_placeholder: true,
      rules_executed: result.summary.rules_executed,
      skipped: result.summary.skipped,
      issue_count: result.issues.length,
      error_count: errors.length,
      issues: result.issues.slice(0, 10),
    },
    message: pass
      ? `基础规则通过（${result.issues.length} 条 warning/info）`
      : `基础规则未通过（${errors.length} 条 error/critical）`,
  };
}

// ===== 语义复核与证据覆盖检查（DV-P1-3，不依赖视觉提供方/CAD） =====

function hasNonEmptyValue(v) {
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.some((x) => hasNonEmptyValue(x));
  if (isPlainObject(v)) return Object.values(v).some((x) => hasNonEmptyValue(x));
  return false;
}

function factObjectHandles(obj) {
  const handles = [];
  const add = (v) => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    if (s) handles.push(s);
  };
  if (isPlainObject(obj)) {
    if (Array.isArray(obj.source_handles)) obj.source_handles.forEach(add);
    add(obj.handle);
  }
  return Array.from(new Set(handles));
}

function resolveFactTypes(raw, fallback = SEMANTIC_FACT_TYPES) {
  if (raw === undefined || raw === null || raw === '') return { types: [...fallback] };
  const list = Array.isArray(raw) ? raw : [raw];
  const types = [];
  const invalid = [];
  for (const t of list) {
    const s = safeString(t);
    if (!FACT_OBJECT_TYPES.includes(s)) invalid.push(s);
    else if (!types.includes(s)) types.push(s);
  }
  if (invalid.length > 0 || types.length === 0) {
    return {
      error: `types 无效（${invalid.join(', ')}），可选: ${FACT_OBJECT_TYPES.join('/')}`,
    };
  }
  return { types };
}

function verifyReviewItems(f, params) {
  const rawMax = params.max ?? params.maxCount ?? params.limit;
  const max = rawMax === undefined || rawMax === null || rawMax === '' ? 0 : finiteNumber(rawMax);
  if (max === null || max < 0) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params, error: 'INVALID_PARAM' },
      message: 'review_items 检查的 max/maxCount/limit 必须是非负数字',
      suggestion: '传入合法的 max（默认 0，表示不允许复核项）后重试',
    };
  }
  const rawSeverity = params.severity ?? params.minSeverity;
  let minSeverityRank = 0;
  let minSeverity = null;
  if (rawSeverity !== undefined && rawSeverity !== null && rawSeverity !== '') {
    const sev = safeString(rawSeverity).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(FACT_SEVERITY_ORDER, sev)) {
      return {
        pass: false,
        status: 'fail',
        evidence: { params, error: 'INVALID_PARAM' },
        message: `severity 无效（${safeString(rawSeverity)}），可选: ${Object.keys(FACT_SEVERITY_ORDER).join('/')}`,
        suggestion: '传入合法的 severity 或省略以检查全部复核项',
      };
    }
    minSeverity = sev;
    minSeverityRank = FACT_SEVERITY_ORDER[sev];
  }
  const kindFilter = Array.isArray(params.kinds) && params.kinds.length > 0
    ? new Set(params.kinds.map((k) => safeString(k).toLowerCase()).filter(Boolean))
    : null;

  let source = null;
  let items = null;
  if (Array.isArray(f.review_items)) {
    source = 'review_items';
    items = f.review_items;
  } else if (Array.isArray(f.issues)) {
    source = 'issues';
    items = f.issues;
  }
  if (!source) {
    return {
      pass: false,
      status: 'fail',
      evidence: {
        review_items_present: f.review_items !== undefined,
        issues_present: f.issues !== undefined,
        missing_field: true,
        max,
      },
      message: '缺少 facts.review_items（旧版 facts 可提供 issues 数组）',
      suggestion: '升级为包含 review_items 的 atlisp.drawing-facts.v1，或先通过 drawing_extract_facts 重新提取',
    };
  }

  const normalized = items.map((raw, index) => {
    const it = isPlainObject(raw) ? raw : {};
    const kind = safeString(it.kind ?? it.rule_id ?? it.rule ?? it.type);
    const severity = safeString(it.severity).toLowerCase();
    return {
      index,
      kind: kind || null,
      rule_id: it.rule_id !== undefined ? safeString(it.rule_id) || null : null,
      severity: Object.prototype.hasOwnProperty.call(FACT_SEVERITY_ORDER, severity) ? severity : null,
      handle: safeString(it.handle ?? asObject(it.evidence).handle) || null,
      path: safeString(it.path) || null,
      confidence: finiteNumber(it.confidence),
      message: safeString(it.reason ?? it.message),
      suggestion: safeString(it.suggestion) || null,
      valid_object: isPlainObject(raw),
    };
  });
  const filtered = normalized.filter((it) => {
    if (minSeverity) {
      const rank = it.severity ? FACT_SEVERITY_ORDER[it.severity] : FACT_SEVERITY_ORDER.warning;
      if (rank < minSeverityRank) return false;
    }
    if (kindFilter) {
      const k = safeString(it.kind).toLowerCase();
      if (!k || !kindFilter.has(k)) return false;
    }
    return true;
  });
  const count = filtered.length;
  const pass = count <= max;
  const suggestions = [];
  for (const it of filtered) {
    if (it.suggestion && !suggestions.includes(it.suggestion)) suggestions.push(it.suggestion);
    if (suggestions.length >= 5) break;
  }
  if (!pass) {
    const fallback = '逐项复核 review_items 并修正或补充证据后重新提取 facts';
    if (!suggestions.includes(fallback)) suggestions.unshift(fallback);
  }
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: {
      source,
      legacy_fallback: source === 'issues' && !Array.isArray(f.review_items),
      review_items_present: Array.isArray(f.review_items),
      issues_present: Array.isArray(f.issues),
      max,
      severity_min: minSeverity,
      kinds: kindFilter ? Array.from(kindFilter) : null,
      total_count: items.length,
      count,
      items: filtered.slice(0, 10).map((it) => ({
        index: it.index,
        kind: it.kind,
        rule_id: it.rule_id,
        severity: it.severity,
        handle: it.handle,
        path: it.path,
        confidence: it.confidence,
        message: it.message.slice(0, 200),
        suggestion: it.suggestion,
      })),
      suggestions: suggestions.slice(0, 5),
    },
    message: pass
      ? `复核项数量 ${count} 未超过阈值 ${max}`
      : `复核项数量 ${count} 超过阈值 ${max}（请逐项复核）`,
    suggestion: pass ? null : suggestions[0],
  };
}

function verifyEvidenceCoverage(f, params) {
  const typesResult = resolveFactTypes(params.types);
  if (typesResult.error) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params, error: 'INVALID_PARAM' },
      message: typesResult.error,
      suggestion: `types 使用 ${FACT_OBJECT_TYPES.join('/')} 中的语义集合名`,
    };
  }
  const types = typesResult.types;
  const rawMin = params.minCoverage ?? params.min_coverage ?? params.coverage ?? params.min;
  const minCoverage = rawMin === undefined || rawMin === null || rawMin === ''
    ? 1
    : finiteNumber(rawMin);
  if (minCoverage === null || minCoverage < 0 || minCoverage > 1) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params, error: 'INVALID_PARAM' },
      message: 'minCoverage 必须是 0~1 之间的数字',
      suggestion: '传入 0~1 之间的覆盖率阈值（默认 1，即 100%）',
    };
  }
  const presentTypes = types.filter((t) => Array.isArray(f[t]));
  const absentTypes = types.filter((t) => !Array.isArray(f[t]));
  if (presentTypes.length === 0) {
    return {
      pass: false,
      status: 'fail',
      evidence: {
        types,
        present_types: [],
        absent_types: absentTypes,
        missing_field: true,
        min_coverage: minCoverage,
        total_objects: 0,
        covered_objects: 0,
        coverage: 0,
      },
      message: `facts 缺少语义对象数组（${types.join('/')}），无法检查证据覆盖率`,
      suggestion: '先通过 drawing_extract_facts 生成包含语义对象与来源 handle 的 facts',
    };
  }

  let total = 0;
  let covered = 0;
  let sourceHandlesCount = 0;
  let provenanceCount = 0;
  let legacyHandleOnly = 0;
  const byType = {};
  const missing = [];
  for (const type of presentTypes) {
    const row = { total: 0, covered: 0, source_handles: 0, provenance: 0, legacy_handle_only: 0 };
    const items = f[type];
    items.forEach((raw, index) => {
      row.total += 1;
      total += 1;
      if (!isPlainObject(raw)) {
        missing.push({ collection: type, index, handle: null, id: null, name: null, reason: 'INVALID_OBJECT' });
        return;
      }
      const handles = factObjectHandles(raw);
      const hasSourceHandles = Array.isArray(raw.source_handles)
        && raw.source_handles.some((h) => typeof h === 'string' && h.trim() !== '');
      const hasProvenance = hasNonEmptyValue(raw.provenance);
      const hasHandle = typeof raw.handle === 'string' && raw.handle.trim() !== '';
      if (hasSourceHandles) { row.source_handles += 1; sourceHandlesCount += 1; }
      if (hasProvenance) { row.provenance += 1; provenanceCount += 1; }
      const isCovered = handles.length > 0 || hasProvenance;
      if (isCovered) {
        row.covered += 1;
        covered += 1;
        if (!hasSourceHandles && !hasProvenance && hasHandle) {
          row.legacy_handle_only += 1;
          legacyHandleOnly += 1;
        }
      } else {
        missing.push({
          collection: type,
          index,
          handle: safeString(raw.handle) || null,
          id: safeString(raw.id) || null,
          name: safeString(raw.name ?? raw.type) || null,
          reason: 'MISSING_PROVENANCE',
        });
      }
    });
    row.coverage = row.total === 0 ? 1 : Number((row.covered / row.total).toFixed(4));
    byType[type] = row;
  }
  const coverage = total === 0 ? 1 : covered / total;
  const pass = coverage >= minCoverage - 1e-9;
  const evidence = {
    types,
    present_types: presentTypes,
    absent_types: absentTypes,
    min_coverage: minCoverage,
    total_objects: total,
    covered_objects: covered,
    coverage: Number(coverage.toFixed(4)),
    source_handles_count: sourceHandlesCount,
    provenance_count: provenanceCount,
    legacy_handle_only_count: legacyHandleOnly,
    facts_provenance_present: hasNonEmptyValue(f.provenance),
    missing_count: missing.length,
    missing: missing.slice(0, 20),
    by_type: byType,
    note: total === 0 ? '无可检查的语义对象，覆盖率视为 100%' : null,
  };
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence,
    message: pass
      ? `语义对象证据覆盖率 ${evidence.coverage} 满足阈值 ${minCoverage}（${covered}/${total}）`
      : `语义对象证据覆盖率 ${evidence.coverage} 低于阈值 ${minCoverage}（${covered}/${total}，缺失 ${missing.length} 个来源）`,
    suggestion: pass
      ? null
      : '为缺少来源的语义对象补充 source_handles（关联实体/文字 handle）或 provenance，无法确认的写入 review_items 后重新提取 facts',
  };
}

function verifyConfidenceMin(f, params) {
  const typesResult = resolveFactTypes(params.types);
  if (typesResult.error) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params, error: 'INVALID_PARAM' },
      message: typesResult.error,
      suggestion: `types 使用 ${FACT_OBJECT_TYPES.join('/')} 中的语义集合名`,
    };
  }
  const types = typesResult.types;
  const rawMin = params.minConfidence ?? params.min_confidence ?? params.min ?? params.threshold;
  const threshold = rawMin === undefined || rawMin === null || rawMin === ''
    ? 0.7
    : finiteNumber(rawMin);
  if (threshold === null || threshold < 0 || threshold > 1) {
    return {
      pass: false,
      status: 'fail',
      evidence: { params, error: 'INVALID_PARAM' },
      message: 'minConfidence 必须是 0~1 之间的数字',
      suggestion: '传入 0~1 之间的置信度阈值（默认 0.7）',
    };
  }
  const allowMissing = params.allowMissing === true || params.ignoreMissing === true;
  const presentTypes = types.filter((t) => Array.isArray(f[t]));
  const absentTypes = types.filter((t) => !Array.isArray(f[t]));
  if (presentTypes.length === 0) {
    return {
      pass: false,
      status: 'fail',
      evidence: {
        types,
        present_types: [],
        absent_types: absentTypes,
        missing_field: true,
        threshold,
        total_objects: 0,
        scored_objects: 0,
      },
      message: `facts 缺少语义对象数组（${types.join('/')}），无法检查置信度`,
      suggestion: '先通过 drawing_extract_facts 生成包含语义对象与 confidence 的 facts',
    };
  }

  let total = 0;
  let scored = 0;
  const scores = [];
  const low = [];
  const missing = [];
  const invalid = [];
  const byType = {};
  for (const type of presentTypes) {
    const row = {
      total: 0, scored: 0, min_confidence: null, low_confidence_count: 0, missing_confidence_count: 0,
    };
    const rowScores = [];
    f[type].forEach((raw, index) => {
      row.total += 1;
      total += 1;
      if (!isPlainObject(raw)) {
        row.missing_confidence_count += 1;
        missing.push({ collection: type, index, handle: null, id: null, name: null, reason: 'INVALID_OBJECT' });
        return;
      }
      const stamp = {
        collection: type,
        index,
        id: safeString(raw.id) || null,
        name: safeString(raw.name ?? raw.type) || null,
        handle: safeString(raw.handle) || null,
        confidence: finiteNumber(raw.confidence),
      };
      if (raw.confidence === undefined || raw.confidence === null || raw.confidence === '') {
        row.missing_confidence_count += 1;
        missing.push({ ...stamp, reason: 'MISSING_CONFIDENCE' });
        return;
      }
      const c = stamp.confidence;
      if (c === null || c < 0 || c > 1) {
        row.missing_confidence_count += 1;
        invalid.push({ ...stamp, confidence: raw.confidence, reason: 'INVALID_CONFIDENCE' });
        return;
      }
      row.scored += 1;
      scored += 1;
      scores.push(c);
      rowScores.push(c);
      if (row.min_confidence === null || c < row.min_confidence) row.min_confidence = c;
      if (c < threshold - 1e-9) {
        row.low_confidence_count += 1;
        low.push({ ...stamp, reason: 'BELOW_THRESHOLD' });
      }
    });
    row.average_confidence = rowScores.length === 0
      ? null
      : Number((rowScores.reduce((a, b) => a + b, 0) / rowScores.length).toFixed(4));
    byType[type] = row;
  }
  const sorted = [...scores].sort((a, b) => a - b);
  const actualMin = sorted.length > 0 ? sorted[0] : null;
  const average = scores.length > 0
    ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(4))
    : null;
  const missingCount = missing.length + invalid.length;
  const pass = low.length === 0 && invalid.length === 0 && (allowMissing || missing.length === 0);
  const suggestions = [];
  if (low.length > 0) {
    suggestions.push('复核低置信语义对象并补充来源/文字证据，无法确认时在 review_items 中标记');
  }
  if (missingCount > 0) {
    suggestions.push('为缺少有效 confidence（0~1）的语义对象补全置信度或人工确认后重新提取 facts');
  }
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    evidence: {
      types,
      present_types: presentTypes,
      absent_types: absentTypes,
      threshold,
      min_confidence: actualMin,
      average_confidence: average,
      total_objects: total,
      scored_objects: scored,
      low_confidence_count: low.length,
      missing_confidence_count: missingCount,
      allow_missing: allowMissing,
      low: low.slice(0, 20),
      missing: [...missing, ...invalid].slice(0, 20),
      by_type: byType,
      note: total === 0 ? '无可检查的语义对象' : null,
    },
    message: pass
      ? `语义对象置信度满足阈值 ${threshold}（最低 ${actualMin ?? '-'}，${scored} 个已评分）`
      : `语义对象置信度检查未通过（阈值 ${threshold}；低于阈值 ${low.length} 个，缺少有效置信度 ${missingCount} 个）`,
    suggestion: pass ? null : suggestions[0],
  };
}

function verifyOne(f, kind, params) {
  switch (kind) {
    case 'entity_count':
      return verifyEntityCount(f, params);
    case 'layer_present':
      return verifyLayerPresent(f, params);
    case 'text_present':
      return verifyTextPresent(f, params);
    case 'element_exists':
      return verifyElementExists(f, params);
    case 'bbox_inside':
      return verifyBBoxInside(f, params);
    case 'rule_set':
      return verifyRuleSet(f, params);
    case 'review_items':
      return verifyReviewItems(f, params);
    case 'evidence_coverage':
      return verifyEvidenceCoverage(f, params);
    case 'confidence_min':
      return verifyConfidenceMin(f, params);
    case 'screenshot':
      return degradedScreenshot(params, {
        reason: 'VISUAL_PROVIDER_UNAVAILABLE',
        message: '未配置视觉提供方（visualProvider/screenshotProvider），截图视觉检查降级为 unsupported；确定性检查仍可正常执行',
      });
    default:
      return {
        pass: false,
        status: 'unsupported',
        evidence: { kind },
        message: `不支持的检查类型: ${kind || '(空)'}`,
      };
  }
}

// =============================================================================
// 4.1) screenshot 视觉检查适配层（可注入、可降级；确定性检查优先）
//
// 视觉提供方（visualProvider / screenshotProvider / setScreenshotProvider）：
//   - 函数：async (ctx) => result，或对象 { name?, inspect(ctx)/analyze(ctx)/check(ctx) }
//   - ctx: { facts, kind: 'screenshot', params, prompt, screenshot, check }
//   - result: { pass: boolean, message?, evidence?, confidence?, verdict? }
//     verdict 支持 pass/fail/uncertain/unsupported；uncertain/unsupported 会降级。
// 视觉结论仅作为 screenshot 检查项，标记 advisory=true，不覆盖其它确定性检查。
// =============================================================================

let defaultVisualProvider = null;

/**
 * 配置全局默认视觉提供方（可注入，用于嵌入/测试；传 null 清除）。
 * 优先级：单次调用的 options/params.visualProvider > 全局默认。
 */
export function setScreenshotProvider(provider) {
  defaultVisualProvider = provider || null;
  return defaultVisualProvider;
}

function resolveVisualProvider(options = {}) {
  const supplied = options.visualProvider !== undefined
    ? options.visualProvider
    : (options.screenshotProvider !== undefined ? options.screenshotProvider : defaultVisualProvider);
  if (supplied === null || supplied === undefined) return { provider: null, invalid: false };
  if (typeof supplied === 'function') {
    return {
      provider: { name: safeString(supplied.providerName) || 'visual-provider', invoke: supplied },
      invalid: false,
    };
  }
  if (isPlainObject(supplied)) {
    const fn = typeof supplied.inspect === 'function' ? supplied.inspect
      : (typeof supplied.analyze === 'function' ? supplied.analyze
        : (typeof supplied.check === 'function' ? supplied.check : null));
    if (fn) {
      return {
        provider: {
          name: safeString(supplied.name) || safeString(supplied.id) || 'visual-provider',
          invoke: fn.bind(supplied),
        },
        invalid: false,
      };
    }
  }
  return { provider: null, invalid: true };
}

function screenshotPrompt(params) {
  return safeString(params.prompt ?? params.expect ?? params.expected ?? params.criteria ?? '').slice(0, 2000);
}

function degradedScreenshot(params, {
  reason, message, status = 'unsupported', providerName = null, extra = {},
} = {}) {
  return {
    pass: false,
    status,
    degraded: true,
    reason,
    advisory: true,
    evidence: {
      kind: 'screenshot',
      provider: providerName,
      prompt: screenshotPrompt(params) || null,
      advisory: true,
      deterministic: false,
      ...extra,
    },
    message,
  };
}

function buildScreenshotContext(f, params, check) {
  return {
    facts: f,
    kind: 'screenshot',
    params,
    prompt: screenshotPrompt(params),
    screenshot: params.screenshot ?? asObject(f).screenshot ?? null,
    check: check || null,
  };
}

function normalizeVisualResult(raw, { params, providerName }) {
  if (!isPlainObject(raw)) {
    return degradedScreenshot(params, {
      status: 'error',
      reason: 'VISUAL_PROVIDER_INVALID_RESULT',
      providerName,
      message: '视觉提供方返回值无效：必须是包含 pass/verdict 的结果对象',
    });
  }
  if (raw.error) {
    return degradedScreenshot(params, {
      status: 'error',
      reason: 'VISUAL_PROVIDER_ERROR',
      providerName,
      extra: { error: safeString(raw.error).slice(0, 500) },
      message: `视觉提供方返回错误: ${safeString(raw.error).slice(0, 500)}`,
    });
  }
  let pass;
  let forcedStatus = null;
  if (raw.uncertain === true || raw.supported === false) {
    forcedStatus = 'unsupported';
  } else if (typeof raw.pass === 'boolean') {
    pass = raw.pass;
  } else {
    const verdict = safeString(raw.verdict ?? raw.status).toLowerCase();
    if (verdict === 'pass' || verdict === 'ok') pass = true;
    else if (verdict === 'fail' || verdict === 'failed') pass = false;
    else if (verdict === 'uncertain' || verdict === 'unsupported') forcedStatus = 'unsupported';
  }
  if (forcedStatus) {
    const isUncertain = safeString(raw.verdict ?? raw.status).toLowerCase() === 'uncertain' || raw.uncertain === true;
    return degradedScreenshot(params, {
      status: 'unsupported',
      reason: isUncertain ? 'VISUAL_PROVIDER_UNCERTAIN' : 'VISUAL_PROVIDER_UNSUPPORTED',
      providerName,
      message: safeString(raw.message)
        || (isUncertain ? '视觉提供方无法确定结论，已降级为 unsupported' : '视觉提供方不支持该截图检查'),
    });
  }
  if (typeof pass !== 'boolean') {
    return degradedScreenshot(params, {
      status: 'error',
      reason: 'VISUAL_PROVIDER_INVALID_RESULT',
      providerName,
      message: '视觉提供方返回值无效：缺少布尔 pass 或 verdict(pass/fail/uncertain/unsupported)',
    });
  }
  const rawEvidence = isPlainObject(raw.evidence) ? raw.evidence : {};
  const evidence = {
    ...rawEvidence,
    kind: 'screenshot',
    provider: providerName,
    prompt: screenshotPrompt(params) || null,
    advisory: true,
    deterministic: false,
  };
  const confidence = finiteNumber(raw.confidence);
  if (confidence !== null) {
    evidence.confidence = Math.max(0, Math.min(1, confidence));
  }
  return {
    pass,
    status: pass ? 'pass' : 'fail',
    degraded: false,
    advisory: true,
    evidence,
    message: safeString(raw.message) || (pass ? '视觉检查通过' : '视觉检查未通过'),
  };
}

function withTimeout(promise, timeoutMs) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`视觉提供方超时（${timeoutMs}ms）`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function verifyScreenshotSync(f, params, options = {}) {
  const resolved = resolveVisualProvider(options);
  if (resolved.invalid) {
    return degradedScreenshot(params, {
      reason: 'VISUAL_PROVIDER_INVALID',
      message: '视觉提供方无效：必须是函数或含 inspect(ctx)/analyze(ctx)/check(ctx) 的对象',
    });
  }
  if (!resolved.provider) {
    return degradedScreenshot(params, {
      reason: 'VISUAL_PROVIDER_UNAVAILABLE',
      message: '未配置视觉提供方（visualProvider/screenshotProvider），截图视觉检查降级为 unsupported；确定性检查仍可正常执行',
    });
  }
  const { provider } = resolved;
  try {
    const raw = provider.invoke(buildScreenshotContext(f, params, options.check));
    if (raw && typeof raw.then === 'function') {
      return degradedScreenshot(params, {
        reason: 'VISUAL_PROVIDER_ASYNC_REQUIRED',
        providerName: provider.name,
        message: '视觉提供方为异步实现，请通过 drawing_verify 或 runVerifyChecksAsync 执行截图检查',
      });
    }
    return normalizeVisualResult(raw, { params, providerName: provider.name });
  } catch (e) {
    return degradedScreenshot(params, {
      status: 'error',
      reason: 'VISUAL_PROVIDER_ERROR',
      providerName: provider.name,
      extra: { error: safeString(e?.message).slice(0, 500) },
      message: `视觉提供方执行失败: ${safeString(e?.message) || String(e)}`,
    });
  }
}

async function verifyScreenshotAsync(f, params, options = {}) {
  const resolved = resolveVisualProvider(options);
  if (resolved.invalid) {
    return degradedScreenshot(params, {
      reason: 'VISUAL_PROVIDER_INVALID',
      message: '视觉提供方无效：必须是函数或含 inspect(ctx)/analyze(ctx)/check(ctx) 的对象',
    });
  }
  if (!resolved.provider) {
    return degradedScreenshot(params, {
      reason: 'VISUAL_PROVIDER_UNAVAILABLE',
      message: '未配置视觉提供方（visualProvider/screenshotProvider），截图视觉检查降级为 unsupported；确定性检查仍可正常执行',
    });
  }
  const { provider } = resolved;
  try {
    const ctx = buildScreenshotContext(f, params, options.check);
    const timeoutMs = finiteNumber(params.timeoutMs);
    const call = () => Promise.resolve().then(() => provider.invoke(ctx));
    const raw = timeoutMs !== null && timeoutMs > 0
      ? await withTimeout(call(), timeoutMs)
      : await call();
    return normalizeVisualResult(raw, { params, providerName: provider.name });
  } catch (e) {
    return degradedScreenshot(params, {
      status: 'error',
      reason: 'VISUAL_PROVIDER_ERROR',
      providerName: provider.name,
      extra: { error: safeString(e?.message).slice(0, 500) },
      message: `视觉提供方执行失败: ${safeString(e?.message) || String(e)}`,
    });
  }
}

function normalizeCheckEntry(ck, i) {
  const {
    id: rawId,
    kind: rawKind,
    required: rawRequired,
    description: rawDescription,
    params: rawParams,
    ...restParams
  } = isPlainObject(ck) ? ck : {};
  const kind = safeString(rawKind);
  const params = { ...restParams, ...(isPlainObject(rawParams) ? rawParams : {}) };
  return {
    kind,
    params,
    meta: {
      id: safeString(rawId) || `check-${i + 1}`,
      kind: kind || '(missing)',
      required: rawRequired !== false,
      ...(rawDescription ? { description: safeString(rawDescription) } : {}),
    },
  };
}

function finalizeVerifyResults(results) {
  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  return {
    ok: total > 0 && passed === total,
    total,
    passed,
    failed: total - passed,
    checks: results,
  };
}

export function runVerifyChecks(facts, checks, options = {}) {
  const f = asObject(facts);
  const list = asArray(checks);
  const results = [];
  for (let i = 0; i < list.length; i += 1) {
    const { kind, params, meta } = normalizeCheckEntry(list[i], i);
    const result = kind === 'screenshot'
      ? verifyScreenshotSync(f, params, { ...options, check: meta })
      : verifyOne(f, kind, params);
    results.push({ ...meta, ...result });
  }
  return finalizeVerifyResults(results);
}

export async function runVerifyChecksAsync(facts, checks, options = {}) {
  const f = asObject(facts);
  const list = asArray(checks);
  const results = [];
  for (let i = 0; i < list.length; i += 1) {
    const { kind, params, meta } = normalizeCheckEntry(list[i], i);
    let result;
    if (kind === 'screenshot') {
      result = await verifyScreenshotAsync(f, params, { ...options, check: meta });
    } else {
      result = verifyOne(f, kind, params);
    }
    results.push({ ...meta, ...result });
  }
  return finalizeVerifyResults(results);
}

export async function drawingVerify(params = {}) {
  const checks = asArray(params?.checks);
  if (checks.length === 0) {
    return structuredResult({
      ok: false,
      error: { code: 'INVALID_ARGS', message: 'checks 不能为空，至少提供一个检查项' },
      total: 0,
      passed: 0,
      failed: 0,
      checks: [],
    }, { isError: true });
  }
  const loaded = await loadFacts(params);
  if (loaded.error) {
    return structuredResult({
      ok: false,
      error: { code: 'FACTS_UNAVAILABLE', message: loaded.error },
      total: 0,
      passed: 0,
      failed: 0,
      checks: [],
    }, { isError: true });
  }
  const facts = loaded.facts;
  const visualProvider = params.visualProvider ?? params.screenshotProvider;
  const result = await runVerifyChecksAsync(facts, checks, { visualProvider });
  return structuredResult({
    ok: result.ok,
    facts_source: loaded.source,
    drawing: safeString(asObject(facts.source).drawing),
    facts_generated: safeString(facts.generated),
    total: result.total,
    passed: result.passed,
    failed: result.failed,
    checks: result.checks,
    generated: new Date().toISOString(),
    disclaimer: DISCLAIMER,
  });
}

// =============================================================================
// 5) drawing_diff — 两个 atlisp.drawing-facts.v1 的确定性差异（纯 JS）
// =============================================================================

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

function stableString(value) {
  return JSON.stringify(stableValue(value ?? null));
}

function isAnonymousBlockName(name) {
  const s = safeString(name);
  return s.startsWith('*') || /^A\$C/i.test(s);
}

function filterNoiseFacts(facts, options = {}) {
  const ignoreNoise = options.ignoreNoise !== false;
  const stats = { entities: 0, blocks: 0, texts: 0, viewports: 0, anonymous_blocks: 0 };
  const entities = asArray(facts.entities).filter((e) => {
    if (!isPlainObject(e)) return false;
    if (!ignoreNoise) return true;
    if (safeString(e.type).toUpperCase() === 'VIEWPORT') {
      stats.entities += 1; stats.viewports += 1; return false;
    }
    if (isAnonymousBlockName(e.block)) {
      stats.entities += 1; stats.anonymous_blocks += 1; return false;
    }
    return true;
  });
  const blocks = asArray(facts.blocks).filter((blk) => {
    if (!isPlainObject(blk)) return false;
    if (!ignoreNoise) return true;
    if (isAnonymousBlockName(blk.name)) {
      stats.blocks += 1; stats.anonymous_blocks += 1; return false;
    }
    return true;
  });
  const texts = asArray(facts.texts).filter((t) => {
    if (!isPlainObject(t)) return false;
    if (!ignoreNoise) return true;
    if (safeString(t.type).toUpperCase() === 'VIEWPORT') {
      stats.texts += 1; stats.viewports += 1; return false;
    }
    return true;
  });
  return { entities, blocks, texts, stats };
}

function finiteCoord(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pointOf(v) {
  if (!Array.isArray(v) || v.length < 2) return null;
  const x = finiteCoord(v[0]);
  const y = finiteCoord(v[1]);
  if (x === null || y === null) return null;
  return [x, y];
}

function roundCoord(v) {
  return Math.round(v * 1e6) / 1e6;
}

function geometryBounds(item) {
  const bbox = item && item.bbox;
  if (Array.isArray(bbox) && bbox.length >= 4) {
    const vals = bbox.slice(0, 4).map(finiteCoord);
    if (vals.every((v) => v !== null)) {
      return [
        Math.min(vals[0], vals[2]), Math.min(vals[1], vals[3]),
        Math.max(vals[0], vals[2]), Math.max(vals[1], vals[3]),
      ];
    }
  }
  const geom = asObject(item && item.geometry);
  const pts = [];
  for (const key of ['start', 'end', 'p1', 'p2', 'center', 'position', 'insert', 'point']) {
    const pt = pointOf(geom[key]);
    if (pt) pts.push(pt);
  }
  for (const raw of asArray(geom.points)) {
    const pt = pointOf(raw);
    if (pt) pts.push(pt);
  }
  const gx = finiteCoord(geom.x);
  const gy = finiteCoord(geom.y);
  if (gx !== null && gy !== null) {
    const r = finiteCoord(geom.radius);
    if (r !== null && r >= 0) pts.push([gx - r, gy - r], [gx + r, gy + r]);
    else pts.push([gx, gy]);
  }
  if (pts.length === 0) {
    const ex = finiteCoord(item && item.x);
    const ey = finiteCoord(item && item.y);
    if (ex !== null && ey !== null) pts.push([ex, ey]);
  }
  if (pts.length === 0) return null;
  let minX = pts[0][0];
  let minY = pts[0][1];
  let maxX = pts[0][0];
  let maxY = pts[0][1];
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

function positionPair(item) {
  const x = finiteCoord(item && item.x);
  const y = finiteCoord(item && item.y);
  if (x !== null && y !== null) return [x, y];
  const geom = asObject(item && item.geometry);
  const pt = pointOf(geom.position) || pointOf(geom.insert) || pointOf(geom.point);
  if (pt) return pt;
  const bounds = geometryBounds(item);
  if (bounds) return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  return null;
}

function translateGeometryValue(geom, dx, dy) {
  const out = {};
  for (const [key, value] of Object.entries(geom || {})) {
    const pt = pointOf(value);
    if (pt && ['start', 'end', 'p1', 'p2', 'center', 'position', 'insert', 'point'].includes(key)) {
      out[key] = [value[0] + dx, value[1] + dy];
    } else if (key === 'points' && Array.isArray(value) && value.every((p) => pointOf(p))) {
      out[key] = value.map((p) => [p[0] + dx, p[1] + dy]);
    } else if (['x', 'cx', 'x1', 'x2'].includes(key) && finiteCoord(value) !== null) {
      out[key] = finiteCoord(value) + dx;
    } else if (['y', 'cy', 'y1', 'y2'].includes(key) && finiteCoord(value) !== null) {
      out[key] = finiteCoord(value) + dy;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function translationOf(fromItem, toItem) {
  const bA = geometryBounds(fromItem);
  const bB = geometryBounds(toItem);
  if (!bA || !bB) return null;
  const dx = bB[0] - bA[0];
  const dy = bB[1] - bA[1];
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return null;
  const wA = bA[2] - bA[0];
  const hA = bA[3] - bA[1];
  const wB = bB[2] - bB[0];
  const hB = bB[3] - bB[1];
  const eps = 1e-6 * Math.max(1, Math.abs(wA), Math.abs(hA), Math.abs(wB), Math.abs(hB));
  if (Math.abs(wA - wB) > eps || Math.abs(hA - hB) > eps) return null;
  const gA = asObject(fromItem && fromItem.geometry);
  const gB = asObject(toItem && toItem.geometry);
  const hasA = Object.keys(gA).length > 0;
  const hasB = Object.keys(gB).length > 0;
  if (hasA !== hasB) return null;
  if (hasA && stableString(translateGeometryValue(gA, dx, dy)) !== stableString(gB)) return null;
  return { dx: roundCoord(dx), dy: roundCoord(dy) };
}

function normalizeAttributes(item) {
  const out = {};
  const sources = [item && item.attribs, item && item.attributes];
  for (const src of sources) {
    if (isPlainObject(src)) {
      for (const [tag, value] of Object.entries(src)) {
        const key = safeString(tag);
        if (key) out[key] = value;
      }
    } else if (Array.isArray(src)) {
      for (const attr of src) {
        if (!isPlainObject(attr)) continue;
        const tag = safeString(attr.tag ?? attr.tag_name ?? attr.name ?? attr.key);
        if (!tag) continue;
        out[tag] = attr.value ?? attr.text ?? '';
      }
    }
  }
  return out;
}

function hasGeometryData(item) {
  if (!isPlainObject(item)) return false;
  if (Array.isArray(item.bbox) && item.bbox.length >= 4) return true;
  return Object.keys(asObject(item.geometry)).length > 0;
}

function pairKeyedItems(fromItems, toItems, keyFn, signatureFn) {
  const fromList = asArray(fromItems).filter(isPlainObject);
  const toList = asArray(toItems).filter(isPlainObject);
  const fromUsed = new Set();
  const toUsed = new Set();
  const pairs = [];
  const buckets = new Map();
  fromList.forEach((item, idx) => {
    const k = keyFn(item, idx);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(idx);
  });
  toList.forEach((item, idx) => {
    const k = keyFn(item, idx);
    const bucket = buckets.get(k);
    if (bucket && bucket.length > 0) {
      const fidx = bucket.shift();
      fromUsed.add(fidx);
      toUsed.add(idx);
      pairs.push({ key: k, from: fromList[fidx], to: item, method: 'key' });
    }
  });
  if (signatureFn) {
    const sigBuckets = new Map();
    fromList.forEach((item, idx) => {
      if (fromUsed.has(idx)) return;
      const sig = signatureFn(item);
      if (!sig) return;
      if (!sigBuckets.has(sig)) sigBuckets.set(sig, []);
      sigBuckets.get(sig).push(idx);
    });
    toList.forEach((item, idx) => {
      if (toUsed.has(idx)) return;
      const sig = signatureFn(item);
      if (!sig) return;
      const bucket = sigBuckets.get(sig);
      if (!bucket || bucket.length === 0) return;
      let pick = 0;
      const tp = positionPair(item);
      if (tp) {
        let best = Infinity;
        for (let i = 0; i < bucket.length; i += 1) {
          const fp = positionPair(fromList[bucket[i]]);
          if (!fp) continue;
          const dist = (fp[0] - tp[0]) ** 2 + (fp[1] - tp[1]) ** 2;
          if (dist < best) { best = dist; pick = i; }
        }
      }
      const [fidx] = bucket.splice(pick, 1);
      fromUsed.add(fidx);
      toUsed.add(idx);
      pairs.push({ key: keyFn(fromList[fidx], fidx), from: fromList[fidx], to: item, method: 'signature' });
    });
  }
  const added = [];
  const removed = [];
  toList.forEach((item, idx) => {
    if (!toUsed.has(idx)) added.push({ key: keyFn(item, idx), item });
  });
  fromList.forEach((item, idx) => {
    if (!fromUsed.has(idx)) removed.push({ key: keyFn(item, idx), item });
  });
  return { pairs, added, removed };
}

function diffPairFields(fromItem, toItem, fields) {
  const changes = {};
  for (const field of fields) {
    if (stableString(fromItem[field]) !== stableString(toItem[field])) {
      changes[field] = { from: fromItem[field] ?? null, to: toItem[field] ?? null };
    }
  }
  return changes;
}

function normalizeBlacklist(input) {
  const raw = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split(/[,，\n]/) : []);
  const terms = [];
  for (const item of raw) {
    const term = safeString(item).trim();
    if (term && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

function blacklistMatcher(term) {
  const m = /^\/(.+)\/([a-z]*)$/i.exec(term);
  if (m) {
    try {
      const re = new RegExp(m[1], m[2].includes('i') ? m[2] : `${m[2]}i`);
      return (value) => re.test(value);
    } catch {
      return null;
    }
  }
  const needle = term.toLowerCase();
  return (value) => value.toLowerCase().includes(needle);
}

function scanBlacklist(facts, terms, { maxSamples = 20 } = {}) {
  const byTerm = {};
  for (const term of terms) byTerm[term] = 0;
  const hits = [];
  if (terms.length === 0) {
    return { terms: [], hits: [], counts: { total: 0, by_term: byTerm } };
  }
  const matchers = terms.map((term) => ({ term, test: blacklistMatcher(term) })).filter((x) => x.test);
  const check = (domain, field, value, ref = {}) => {
    if (value === null || value === undefined) return;
    const text = typeof value === 'string' ? value : safeString(value);
    if (!text) return;
    for (const { term, test } of matchers) {
      if (!test(text)) continue;
      byTerm[term] += 1;
      hits.push({ term, domain, field, value: text, ...ref });
    }
  };
  for (const layer of asArray(facts.layers)) {
    if (!isPlainObject(layer)) continue;
    check('layers', 'name', layer.name);
  }
  for (const blk of asArray(facts.blocks)) {
    if (!isPlainObject(blk)) continue;
    check('blocks', 'name', blk.name);
    for (const tag of asArray(blk.attrib_tags)) check('blocks', 'attrib_tags', tag, { name: safeString(blk.name) });
  }
  for (const entity of asArray(facts.entities)) {
    if (!isPlainObject(entity)) continue;
    const ref = {
      key: entity.handle ? `handle:${safeString(entity.handle)}` : `sig:${safeString(entity.type)}|${safeString(entity.layer)}`,
      handle: entity.handle ?? null,
      layer: safeString(entity.layer),
    };
    check('entities', 'text', entity.text, ref);
    check('entities', 'block', entity.block, ref);
    check('entities', 'layer', entity.layer, ref);
    const attrs = normalizeAttributes(entity);
    for (const [tag, value] of Object.entries(attrs)) {
      check('entities', `attribs.${tag}`, value, ref);
    }
  }
  for (const text of asArray(facts.texts)) {
    if (!isPlainObject(text)) continue;
    const ref = {
      key: text.handle ? `handle:${safeString(text.handle)}` : `content:${safeString(text.content)}`,
      handle: text.handle ?? null,
      layer: safeString(text.layer),
    };
    check('texts', 'content', text.content, ref);
    check('texts', 'layer', text.layer, ref);
  }
  return {
    terms,
    hits: hits.slice(0, maxSamples),
    counts: { total: hits.length, by_term: byTerm },
  };
}

export function diffFacts(fromFacts, toFacts, options = {}) {
  const a = asObject(fromFacts);
  const b = asObject(toFacts);
  const maxSamples = Math.max(1, Math.min(100, Math.round(finiteNumber(options.maxSamples) ?? 20)));

  // summary
  const sumA = asObject(a.summary);
  const sumB = asObject(b.summary);
  const summaryKeys = Array.from(new Set([...Object.keys(sumA), ...Object.keys(sumB)]));
  const summaryChanges = [];
  for (const key of summaryKeys) {
    const av = finiteNumber(sumA[key]);
    const bv = finiteNumber(sumB[key]);
    if (av === bv) continue;
    summaryChanges.push({ key, from: av, to: bv, delta: (bv ?? 0) - (av ?? 0) });
  }

  // 噪声过滤（视口 / 匿名块）
  const filteredA = filterNoiseFacts(a, options);
  const filteredB = filterNoiseFacts(b, options);

  // layers（按 name 对齐，比较 color/linetype/frozen/off/count/category）
  const layerPairing = pairKeyedItems(
    a.layers,
    b.layers,
    (l) => safeString(l.name),
    null,
  );
  const layers = buildDomainResult(
    layerPairing,
    ['color', 'linetype', 'frozen', 'off', 'count', 'category'],
    maxSamples,
  );

  // entities（handle 优先；无 handle 用 type+layer+block/text 签名；句柄重排按语义签名回退匹配）
  const ENTITY_FIELDS = ['type', 'layer', 'block', 'text', 'bbox', 'attribs', 'attributes', 'geometry'];
  const entityKey = (e) => {
    const handle = safeString(e.handle);
    if (handle) return `handle:${handle}`;
    return `sig:${safeString(e.type)}|${safeString(e.layer)}|${safeString(e.block) || safeString(e.text)}`;
  };
  const entitySignature = (e) => stableString([
    safeString(e.type), safeString(e.layer), safeString(e.block), safeString(e.text),
    normalizeAttributes(e), e.bbox ?? null, e.geometry ?? null,
  ]);
  const entityPairing = pairKeyedItems(filteredA.entities, filteredB.entities, entityKey, entitySignature);
  const entities = buildDomainResult(entityPairing, ENTITY_FIELDS, maxSamples);

  const attributes = { added: [], removed: [], changed: [] };
  const geometry = { added: [], removed: [], changed: [], moved: [] };
  const entityMoved = [];

  const attrRef = (key, item) => ({
    key,
    handle: item.handle ?? null,
    layer: safeString(item.layer),
    block: safeString(item.block),
  });
  const geomRef = (key, item) => ({
    key,
    handle: item.handle ?? null,
    type: safeString(item.type),
    layer: safeString(item.layer),
  });

  for (const pair of entityPairing.pairs) {
    const key = pair.key;
    const attrsA = normalizeAttributes(pair.from);
    const attrsB = normalizeAttributes(pair.to);
    for (const tag of Object.keys(attrsB)) {
      if (!(tag in attrsA)) {
        attributes.added.push({ ...attrRef(key, pair.to), tag, value: attrsB[tag] });
      } else if (stableString(attrsA[tag]) !== stableString(attrsB[tag])) {
        attributes.changed.push({
          ...attrRef(key, pair.to), tag, from: attrsA[tag] ?? null, to: attrsB[tag] ?? null,
        });
      }
    }
    for (const tag of Object.keys(attrsA)) {
      if (!(tag in attrsB)) {
        attributes.removed.push({ ...attrRef(key, pair.from), tag, value: attrsA[tag] });
      }
    }

    const hasGeomA = hasGeometryData(pair.from);
    const hasGeomB = hasGeometryData(pair.to);
    if (!hasGeomA && hasGeomB) {
      geometry.added.push({
        ...geomRef(key, pair.to), geometry: pair.to.geometry ?? null, bbox: pair.to.bbox ?? null,
      });
    } else if (hasGeomA && !hasGeomB) {
      geometry.removed.push({
        ...geomRef(key, pair.from), geometry: pair.from.geometry ?? null, bbox: pair.from.bbox ?? null,
      });
    } else if (hasGeomA && hasGeomB) {
      const trans = translationOf(pair.from, pair.to);
      if (trans) {
        const fromPos = geometryBounds(pair.from);
        const toPos = geometryBounds(pair.to);
        const entry = {
          ...geomRef(key, pair.to),
          from: fromPos, to: toPos, dx: trans.dx, dy: trans.dy,
        };
        geometry.moved.push(entry);
        entityMoved.push(entry);
      } else if (
        stableString(pair.from.geometry) !== stableString(pair.to.geometry)
        || stableString(pair.from.bbox) !== stableString(pair.to.bbox)
      ) {
        const changes = {};
        if (stableString(pair.from.geometry) !== stableString(pair.to.geometry)) {
          changes.geometry = { from: pair.from.geometry ?? null, to: pair.to.geometry ?? null };
        }
        if (stableString(pair.from.bbox) !== stableString(pair.to.bbox)) {
          changes.bbox = { from: pair.from.bbox ?? null, to: pair.to.bbox ?? null };
        }
        geometry.changed.push({ ...geomRef(key, pair.to), changes });
      }
    }
  }
  for (const entry of entityPairing.added) {
    const attrs = normalizeAttributes(entry.item);
    for (const [tag, value] of Object.entries(attrs)) {
      attributes.added.push({ ...attrRef(entry.key, entry.item), tag, value });
    }
    if (hasGeometryData(entry.item)) {
      geometry.added.push({
        ...geomRef(entry.key, entry.item), geometry: entry.item.geometry ?? null, bbox: entry.item.bbox ?? null,
      });
    }
  }
  for (const entry of entityPairing.removed) {
    const attrs = normalizeAttributes(entry.item);
    for (const [tag, value] of Object.entries(attrs)) {
      attributes.removed.push({ ...attrRef(entry.key, entry.item), tag, value });
    }
    if (hasGeometryData(entry.item)) {
      geometry.removed.push({
        ...geomRef(entry.key, entry.item), geometry: entry.item.geometry ?? null, bbox: entry.item.bbox ?? null,
      });
    }
  }
  // counts 必须为截断前真实总数（避免因样例上限而失真）
  attributes.counts = {
    added: attributes.added.length,
    removed: attributes.removed.length,
    changed: attributes.changed.length,
  };
  attributes.added = attributes.added.slice(0, maxSamples);
  attributes.removed = attributes.removed.slice(0, maxSamples);
  attributes.changed = attributes.changed.slice(0, maxSamples);
  geometry.counts = {
    added: geometry.added.length,
    removed: geometry.removed.length,
    changed: geometry.changed.length,
    moved: geometry.moved.length,
  };
  geometry.added = geometry.added.slice(0, maxSamples);
  geometry.removed = geometry.removed.slice(0, maxSamples);
  geometry.changed = geometry.changed.slice(0, maxSamples);
  geometry.moved = geometry.moved.slice(0, maxSamples);
  entities.moved = entityMoved.slice(0, maxSamples);
  entities.moved_count = entityMoved.length;

  // texts（handle 优先；无 handle 用 content 签名；移动单独列出）
  const TEXT_FIELDS = ['content', 'layer', 'type', 'x', 'y', 'height', 'bbox', 'position', 'rotation', 'alignment'];
  const textKey = (t) => {
    const handle = safeString(t.handle);
    if (handle) return `handle:${handle}`;
    return `content:${safeString(t.content)}`;
  };
  const textSignature = (t) => stableString([
    safeString(t.content), safeString(t.layer), safeString(t.type),
    t.x ?? null, t.y ?? null, t.height ?? null,
  ]);
  const textPairing = pairKeyedItems(filteredA.texts, filteredB.texts, textKey, textSignature);
  const texts = buildDomainResult(textPairing, TEXT_FIELDS, maxSamples);
  const textMoved = [];
  for (const pair of textPairing.pairs) {
    const pA = positionPair(pair.from);
    const pB = positionPair(pair.to);
    if (!pA || !pB) continue;
    const dx = roundCoord(pB[0] - pA[0]);
    const dy = roundCoord(pB[1] - pA[1]);
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
    textMoved.push({
      key: pair.key,
      handle: pair.to.handle ?? pair.from.handle ?? null,
      layer: safeString(pair.to.layer),
      content: safeString(pair.to.content),
      from: pA,
      to: pB,
      dx,
      dy,
    });
  }
  texts.moved = textMoved.slice(0, maxSamples);
  texts.moved_count = textMoved.length;

  // blocks（按 name）
  const blockKey = (blk) => safeString(blk.name);
  const blockPairing = pairKeyedItems(filteredA.blocks, filteredB.blocks, blockKey, null);
  const blocks = buildDomainResult(blockPairing, ['count', 'has_attributes', 'attrib_tags'], maxSamples);

  // issues（按 rule_id + evidence handle/handles 对齐；无 handle 用 message）
  const issueKey = (it) => {
    const ev = asObject(it.evidence);
    const handle = safeString(ev.handle)
      || (Array.isArray(ev.handles) ? ev.handles.map(safeString).join(',') : '')
      || safeString(ev.frame_handle);
    const key = handle || safeString(it.message);
    return `${safeString(it.rule_id)}|${key}`;
  };
  const issuePairing = pairKeyedItems(a.issues, b.issues, issueKey, null);
  const issues = buildDomainResult(
    issuePairing,
    ['severity', 'message', 'confidence', 'suggestion', 'category'],
    maxSamples,
  );

  const totalChanges = summaryChanges.length
    + layers.counts.added + layers.counts.removed + layers.counts.changed
    + entities.counts.added + entities.counts.removed + entities.counts.changed
    + texts.counts.added + texts.counts.removed + texts.counts.changed
    + blocks.counts.added + blocks.counts.removed + blocks.counts.changed
    + issues.counts.added + issues.counts.removed + issues.counts.changed;

  const blacklist = scanBlacklist(b, normalizeBlacklist(options.blacklist), { maxSamples });

  return {
    from: {
      drawing: safeString(asObject(a.source).drawing),
      generated: safeString(a.generated),
    },
    to: {
      drawing: safeString(asObject(b.source).drawing),
      generated: safeString(b.generated),
    },
    identical: totalChanges === 0,
    total_changes: totalChanges,
    summary: { changed: summaryChanges.length > 0, changes: summaryChanges },
    layers,
    entities,
    texts,
    blocks,
    issues,
    attributes,
    geometry,
    moved: {
      entities: entityMoved.slice(0, maxSamples),
      texts: textMoved.slice(0, maxSamples),
      counts: {
        entities: entityMoved.length,
        texts: textMoved.length,
        total: entityMoved.length + textMoved.length,
      },
    },
    blacklist,
    noise: {
      ignored: {
        entities: filteredA.stats.entities + filteredB.stats.entities,
        blocks: filteredA.stats.blocks + filteredB.stats.blocks,
        texts: filteredA.stats.texts + filteredB.stats.texts,
      },
      viewports: filteredA.stats.viewports + filteredB.stats.viewports,
      anonymous_blocks: filteredA.stats.anonymous_blocks + filteredB.stats.anonymous_blocks,
      from: filteredA.stats,
      to: filteredB.stats,
    },
    max_samples: maxSamples,
    generated: new Date().toISOString(),
    disclaimer: '确定性差异（基于 atlisp.drawing-facts.v1）；默认忽略视口/匿名块噪声；句柄重排按语义签名回退匹配；快照抽样/截断字段可能造成差异噪声',
  };
}

function buildDomainResult(pairing, changedFields, maxSamples = 20) {
  const changed = [];
  for (const pair of pairing.pairs) {
    const changes = diffPairFields(pair.from, pair.to, changedFields);
    if (Object.keys(changes).length > 0) changed.push({ key: pair.key, changes });
  }
  const total = {
    added: pairing.added.length,
    removed: pairing.removed.length,
    changed: changed.length,
  };
  return {
    added: pairing.added.slice(0, maxSamples),
    removed: pairing.removed.slice(0, maxSamples),
    changed: changed.slice(0, maxSamples),
    counts: total,
  };
}

export async function drawingDiff(params = {}) {
  const from = params?.from;
  const to = params?.to;
  if (!isPlainObject(from) || !isPlainObject(to)) {
    return structuredResult({
      ok: false,
      error: { code: 'INVALID_ARGS', message: 'from 与 to 必须都是 atlisp.drawing-facts.v1 对象' },
    }, { isError: true });
  }
  for (const [label, f] of [['from', from], ['to', to]]) {
    if (f.schema !== undefined && f.schema !== DRAWING_FACTS_SCHEMA) {
      return structuredResult({
        ok: false,
        error: { code: 'INVALID_ARGS', message: `${label}.schema 必须为 ${DRAWING_FACTS_SCHEMA}` },
      }, { isError: true });
    }
  }
  const payload = diffFacts(from, to, {
    maxSamples: params.maxSamples,
    blacklist: params.blacklist,
    ignoreNoise: params.ignoreNoise,
  });
  return structuredResult({ ok: true, ...payload });
}

// =============================================================================
// 6) design_spec_apply — 确定性执行计划（默认 dryRun=true）
// =============================================================================

function fmtNum(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return String(Math.round(x * 1e6) / 1e6);
}

function pt2(v) {
  if (!Array.isArray(v) || v.length < 2) return null;
  const x = finiteNumber(v[0]);
  const y = finiteNumber(v[1]);
  if (x === null || y === null) return null;
  return [x, y];
}

function lispPoint(p) {
  return `'(${fmtNum(p[0])} ${fmtNum(p[1])} 0.0)`;
}

function lispStr(s) {
  // 换行等控制字符会破坏 LISP 字符串字面量：统一折叠为空格（确定性、不改变语义）
  const flat = String(s).replace(/\r?\n/g, ' ');
  return `"${escapeLispString(flat)}"`;
}

function layerSnippetDetailed(layer) {
  const name = safeString(layer?.name).slice(0, 200);
  if (!name) return null;
  const parts = [
    `'(0 . "LAYER")`,
    `'(100 . "AcDbSymbolTableRecord")`,
    `'(100 . "AcDbLayerTableRecord")`,
    `(cons 2 ${lispStr(name)})`,
    `'(70 . 0)`,
  ];
  const omitted = [];
  if (layer?.color !== undefined && layer?.color !== null && layer?.color !== '') {
    const color = resolveLayerColor(layer.color);
    if (color === null) omitted.push('color');
    else parts.push(`(cons 62 ${color})`);
  }
  if (layer?.linetype !== undefined && layer?.linetype !== null && String(layer.linetype).trim() !== '') {
    parts.push(`(cons 6 ${lispStr(safeString(layer.linetype).slice(0, 100))})`);
  }
  if (layer?.lineweight !== undefined && layer?.lineweight !== null && layer?.lineweight !== '') {
    const lw = lineweightToDxf(layer.lineweight);
    if (lw === null) omitted.push('lineweight');
    else parts.push(`(cons 370 ${lw})`);
  }
  return {
    lisp: `(if (not (tblsearch "LAYER" ${lispStr(name)})) (entmake (list ${parts.join(' ')})))`,
    omitted,
  };
}

function normalizeType(type) {
  const t = safeString(type).toLowerCase();
  if (t === 'sheet') return 'frame';
  if (t === 'titleblock') return 'frame';
  return t;
}

function suggestPackage(type, el) {
  const map = {
    table: 'at-pm 表格模板（table:make）',
    insert: 'insert_block',
    block: 'insert_block',
    dimension: 'create_dimension',
    dim: 'create_dimension',
    hatch: 'create_hatch',
    mep_pipe: 'at-wsad/at-hvac 管线模板',
  };
  if (map[type]) return map[type];
  if (el && safeString(el.ref)) return `library_insert(ref=${safeString(el.ref)})`;
  return null;
}

function bboxOfPoints(pts) {
  if (!Array.isArray(pts) || pts.length === 0) return null;
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const p of pts) {
    if (!p) continue;
    if (p[0] < x1) x1 = p[0];
    if (p[1] < y1) y1 = p[1];
    if (p[0] > x2) x2 = p[0];
    if (p[1] > y2) y2 = p[1];
  }
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  return [x1, y1, x2, y2];
}

function expandBBox(bb, pad) {
  if (!isBBox4(bb)) return null;
  const d = Math.abs(Number(pad) || 0);
  return [bb[0] - d, bb[1] - d, bb[2] + d, bb[3] + d];
}

function rectPoints(center, width, height, rotationDeg = 0) {
  const hw = width / 2; const hh = height / 2;
  const rad = (Number(rotationDeg) || 0) * Math.PI / 180;
  const cos = Math.cos(rad); const sin = Math.sin(rad);
  const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  return corners.map(([dx, dy]) => [
    center[0] + dx * cos - dy * sin,
    center[1] + dx * sin + dy * cos,
  ]);
}

function bboxPoints(bb) {
  if (!isBBox4(bb)) return null;
  return [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]];
}

function pointsFromGeometry(el, keys = ['points', 'boundary']) {
  const g = asObject(el.geometry);
  const p = asObject(el.params);
  for (const k of keys) {
    const pts = asArray(g[k]).map(pt2).filter(Boolean);
    if (pts.length >= 2) return pts;
    const ppts = asArray(p[k]).map(pt2).filter(Boolean);
    if (ppts.length >= 2) return ppts;
  }
  return [];
}

function parseSectionSize(el) {
  const p = asObject(el.params);
  const g = asObject(el.geometry);
  const directW = finiteNumber(p.width) ?? finiteNumber(g.width);
  const directH = finiteNumber(p.height) ?? finiteNumber(g.height);
  if (directW !== null && directW > 0 && directH !== null && directH > 0) {
    return { width: directW, height: directH };
  }
  const rawSize = p.size ?? g.size ?? p['截面'] ?? p.section;
  if (Array.isArray(rawSize) && rawSize.length >= 2) {
    const w = finiteNumber(rawSize[0]); const h = finiteNumber(rawSize[1]);
    if (w !== null && w > 0 && h !== null && h > 0) return { width: w, height: h };
  }
  if (typeof rawSize === 'string') {
    const m = rawSize.trim().match(/^(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)$/);
    if (m) {
      const w = Number(m[1]); const h = Number(m[2]);
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  }
  return null;
}

function closedPolylineLisp(layer, pts, { width = null } = {}) {
  const pairs = pts.map((p) => `(cons 10 '(${fmtNum(p[0])} ${fmtNum(p[1])}))`).join(' ');
  const widthPart = width !== null && width > 0 ? ` (cons 43 ${fmtNum(width)})` : '';
  return `(entmake (list '(0 . "LWPOLYLINE") '(100 . "AcDbEntity") (cons 8 ${lispStr(layer)}) '(100 . "AcDbPolyline") (cons 90 ${pts.length}) (cons 70 1)${widthPart} ${pairs}))`;
}

function openPolylineLisp(layer, pts, { width = null } = {}) {
  const pairs = pts.map((p) => `(cons 10 '(${fmtNum(p[0])} ${fmtNum(p[1])}))`).join(' ');
  const widthPart = width !== null && width > 0 ? ` (cons 43 ${fmtNum(width)})` : '';
  return `(entmake (list '(0 . "LWPOLYLINE") '(100 . "AcDbEntity") (cons 8 ${lispStr(layer)}) '(100 . "AcDbPolyline") (cons 90 ${pts.length}) (cons 70 0)${widthPart} ${pairs}))`;
}

function insertOrFallbackLisp(blockName, layer, pos, rotationDeg, fallbackLisp) {
  const blk = safeString(blockName).trim();
  const rad = (Number(rotationDeg) || 0) * Math.PI / 180;
  const call = `(if (entmake (list '(0 . "INSERT") (cons 2 ${lispStr(blk)}) (cons 8 ${lispStr(layer)}) (cons 10 ${lispPoint(pos)}) (cons 41 1.0) (cons 42 1.0) (cons 43 1.0) (cons 50 ${fmtNum(rad)}))) (entlast))`;
  if (!blk) return fallbackLisp;
  return `(if (tblsearch "BLOCK" ${lispStr(blk)}) ${call} ${fallbackLisp})`;
}

function sheetFrameBBox(sheet, params, geometry) {
  if (isBBox4(params.bbox)) return params.bbox;
  if (isBBox4(geometry.bbox)) return geometry.bbox;
  if (isBBox4(params.frame)) return params.frame;
  const sizeRaw = safeString(params.size) || safeString(sheet.size);
  let w = null; let h = null;
  const m = sizeRaw.trim().match(/^(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)$/);
  if (m) {
    w = Number(m[1]); h = Number(m[2]);
  } else {
    const paper = {
      A0: [1189, 841], A1: [841, 594], A2: [594, 420], A3: [420, 297], A4: [297, 210],
    };
    const found = paper[sizeRaw.trim().toUpperCase()];
    if (found) [w, h] = found;
  }
  if (w === null || h === null || w <= 0 || h <= 0) return null;
  if (safeString(sheet.orientation) === 'portrait' && w > h) [w, h] = [h, w];
  const pos = pt2(geometry.position) || pt2(asObject(geometry).position) || pt2(params.position) || [0, 0];
  return [pos[0], pos[1], pos[0] + w, pos[1] + h];
}

function unitsToMm(units) {
  const u = safeString(units).toLowerCase();
  if (u === 'm' || u === 'meter' || u === 'metre') return 1000;
  if (u === 'cm') return 10;
  return 1;
}

function computePlanContext(spec, elements) {
  const pts = [];
  for (const el of elements) {
    const type = normalizeType(el.type);
    if (type === 'grid') continue;
    const g = asObject(el.geometry);
    const p = asObject(el.params);
    for (const k of ['start', 'end', 'position', 'center']) {
      const q = pt2(g[k]); if (q) pts.push(q);
      const pq = pt2(p[k]); if (pq) pts.push(pq);
    }
    for (const k of ['points', 'boundary']) {
      for (const q of asArray(g[k]).map(pt2)) if (q) pts.push(q);
      for (const q of asArray(p[k]).map(pt2)) if (q) pts.push(q);
    }
    for (const bb of [g.bbox, p.bbox]) {
      if (isBBox4(bb)) pts.push([bb[0], bb[1]], [bb[2], bb[3]]);
    }
  }
  const drawingBounds = bboxOfPoints(pts);
  let roomBounds = null;
  for (const el of elements) {
    if (normalizeType(el.type) !== 'wall') continue;
    const g = asObject(el.geometry);
    const p = asObject(el.params);
    if (!(g.closed === true || p.closed === true)) continue;
    const ptsWall = pointsFromGeometry(el);
    if (ptsWall.length >= 3) { roomBounds = bboxOfPoints(ptsWall); break; }
  }
  return {
    drawing_bounds: drawingBounds,
    room_bounds: roomBounds || drawingBounds,
    units: safeString(spec.units),
  };
}

function buildProfessionalSnippet(el, type, layer, options = {}) {
  const geometry = asObject(el.geometry);
  const params = asObject(el.params);
  const lyr = lispStr(layer);
  const notes = [];
  const ctx = options.context || {};

  switch (type) {
    case 'wall': {
      const pts = pointsFromGeometry(el);
      let drawPts = pts;
      if (drawPts.length < 2) {
        const p1 = pt2(geometry.start) || pt2(geometry.p1);
        const p2 = pt2(geometry.end) || pt2(geometry.p2);
        if (p1 && p2) drawPts = [p1, p2];
      }
      if (drawPts.length < 2) {
        return { ok: false, reason: 'wall 需要 geometry.points（至少 2 点）或 geometry.start/end', suggested: 'create_line/at-bim 墙体模板' };
      }
      const closed = geometry.closed === true || params.closed === true || drawPts.length >= 3;
      const thickness = finiteNumber(params.thickness) ?? finiteNumber(geometry.thickness);
      if (thickness !== null && thickness > 0) notes.push(`墙厚 ${thickness} 以多段线全局宽度表达`);
      if (drawPts.length === 2 && !closed) {
        const lisp = `(if (entmake (list '(0 . "LINE") (cons 8 ${lyr}) (cons 10 ${lispPoint(drawPts[0])}) (cons 11 ${lispPoint(drawPts[1])}))) (entlast))`;
        return { ok: true, dxfType: 'LINE', executor: 'entmake:LINE', lisp, notes, bbox: bboxOfPoints(drawPts) };
      }
      const usePts = closed && drawPts.length < 3 ? [...drawPts, drawPts[0]] : drawPts;
      const width = thickness !== null && thickness > 0 ? thickness : null;
      const lisp = `(progn ${closed ? closedPolylineLisp(layer, usePts, { width }) : openPolylineLisp(layer, usePts, { width })} (entlast))`;
      return {
        ok: true,
        dxfType: 'LWPOLYLINE',
        executor: 'entmake:LWPOLYLINE',
        lisp,
        notes,
        bbox: bboxOfPoints(usePts),
      };
    }
    case 'grid': {
      const directionRaw = (safeString(params.direction) || safeString(geometry.direction) || 'vertical').toLowerCase();
      const vertical = !['horizontal', 'h', 'y'].includes(directionRaw);
      const coord = finiteNumber(params.coordinate) ?? finiteNumber(geometry.coordinate)
        ?? (vertical ? finiteNumber(geometry.x) : finiteNumber(geometry.y));
      if (coord === null) {
        return { ok: false, reason: 'grid 需要 params.coordinate（或 geometry.coordinate）', suggested: 'at-bim 轴网模板' };
      }
      let p1 = pt2(geometry.start) || pt2(params.start);
      let p2 = pt2(geometry.end) || pt2(params.end);
      if (!p1 || !p2) {
        const bounds = ctx.drawing_bounds;
        const length = finiteNumber(params.length) ?? finiteNumber(geometry.length) ?? 10000;
        if (bounds) {
          if (vertical) { p1 = [coord, bounds[1]]; p2 = [coord, bounds[3]]; }
          else { p1 = [bounds[0], coord]; p2 = [bounds[2], coord]; }
        } else if (vertical) {
          p1 = [coord, 0]; p2 = [coord, length];
        } else {
          p1 = [0, coord]; p2 = [length, coord];
        }
        notes.push('轴网范围取图纸几何包围盒（缺失时默认 0~10000 或 params.length）');
      }
      const lisp = `(if (entmake (list '(0 . "LINE") (cons 8 ${lyr}) (cons 10 ${lispPoint(p1)}) (cons 11 ${lispPoint(p2)}))) (entlast))`;
      const label = safeString(params.name) || safeString(geometry.name);
      if (label) notes.push(`轴号 ${label} 未附加文字，仅绘制轴线`);
      return {
        ok: true,
        dxfType: 'LINE',
        executor: 'entmake:LINE',
        lisp,
        notes,
        bbox: bboxOfPoints([p1, p2]),
      };
    }
    case 'door':
    case 'window': {
      const pos = pt2(geometry.position) || pt2(params.position) || pt2(geometry.insert);
      const rotation = finiteNumber(geometry.rotation) ?? finiteNumber(params.rotation) ?? 0;
      const widthRaw = finiteNumber(params.width) ?? finiteNumber(geometry.width);
      const width = widthRaw !== null && widthRaw > 0 ? widthRaw : (type === 'door' ? 900 : 1500);
      if (widthRaw === null) notes.push(`未提供 width，按默认 ${width} 绘制`);
      if (!pos) notes.push('未提供 position，使用默认原点 [0,0]');
      const center = pos || [0, 0];
      const depth = finiteNumber(params.depth) ?? finiteNumber(params.thickness) ?? 200;
      const pts = rectPoints(center, width, depth, rotation);
      const fallback = `(progn ${closedPolylineLisp(layer, pts)} (entlast))`;
      const block = safeString(params.block);
      const expr = insertOrFallbackLisp(block, layer, center, rotation, fallback);
      const lisp = `(progn ${expr})`;
      if (block) notes.push(`优先插入块 ${block}，块不存在时回退为洞口矩形`);
      return {
        ok: true,
        dxfType: block ? 'INSERT' : 'LWPOLYLINE',
        executor: block ? 'entmake:INSERT|LWPOLYLINE' : 'entmake:LWPOLYLINE',
        lisp,
        notes,
        bbox: bboxOfPoints(pts),
      };
    }
    case 'room': {
      let pts = pointsFromGeometry(el);
      if (pts.length < 3) {
        const bb = isBBox4(params.bbox) ? params.bbox : (isBBox4(geometry.bbox) ? geometry.bbox : null);
        if (bb) pts = bboxPoints(bb);
      }
      if (pts.length < 3 && isBBox4(ctx.room_bounds)) {
        pts = bboxPoints(ctx.room_bounds);
        notes.push('房间未提供边界，取闭合墙体/图纸包围盒');
      }
      if (pts.length < 3 && finiteNumber(params.area) !== null && finiteNumber(params.area) > 0) {
        const side = Math.sqrt(finiteNumber(params.area)) * unitsToMm(ctx.units);
        const pos = pt2(geometry.position) || pt2(params.position) || [0, 0];
        pts = rectPoints(pos, side, side);
        notes.push(`房间未提供边界，按面积 ${params.area} 推算方形边界`);
      }
      const name = safeString(params.name);
      const area = finiteNumber(params.area);
      if (pts.length >= 3) {
        const closedPts = pts;
        const polyLisp = closedPolylineLisp(layer, closedPts);
        const bbox = bboxOfPoints(closedPts);
        const center = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
        const textContent = name ? `${name}${area !== null ? ` ${area}㎡` : ''}` : '';
        const textHeightRaw = finiteNumber(params.textHeight) ?? finiteNumber(params.text_height)
          ?? finiteNumber(params.height) ?? 300;
        const textHeight = textHeightRaw > 0 ? textHeightRaw : 300;
        const textLisp = textContent
          ? `(entmake (list '(0 . "TEXT") (cons 8 ${lyr}) (cons 10 ${lispPoint(center)}) (cons 40 ${fmtNum(textHeight)}) (cons 1 ${lispStr(textContent)}) (cons 72 1) (cons 73 2) (cons 11 ${lispPoint(center)})))`
          : null;
        const lisp = `(if ${polyLisp} (progn (setq @ds:poly (entlast))${textLisp ? ` ${textLisp}` : ''} @ds:poly))`;
        if (textLisp) notes.push(`房间标注 ${textContent}`);
        return {
          ok: true,
          dxfType: 'LWPOLYLINE',
          executor: textLisp ? 'entmake:LWPOLYLINE+TEXT' : 'entmake:LWPOLYLINE',
          lisp,
          notes,
          bbox,
        };
      }
      if (name) {
        const pos = pt2(geometry.position) || pt2(params.position) || [0, 0];
        const heightRaw = finiteNumber(params.textHeight) ?? finiteNumber(params.text_height)
          ?? finiteNumber(params.height) ?? 300;
        const height = heightRaw > 0 ? heightRaw : 300;
        const content = `${name}${area !== null ? ` ${area}㎡` : ''}`;
        const lisp = `(if (entmake (list '(0 . "TEXT") (cons 8 ${lyr}) (cons 10 ${lispPoint(pos)}) (cons 40 ${fmtNum(height)}) (cons 1 ${lispStr(content)}))) (entlast))`;
        notes.push('房间无边界几何，仅绘制房间名标注');
        return {
          ok: true,
          dxfType: 'TEXT',
          executor: 'entmake:TEXT',
          lisp,
          notes,
          bbox: [pos[0], pos[1], pos[0] + content.length * height * 0.6, pos[1] + height],
        };
      }
      return { ok: false, reason: 'room 需要边界 points/bbox、params.area 或 params.name', suggested: 'at-bim 房间/边界模板' };
    }
    case 'column': {
      const pos = pt2(geometry.position) || pt2(geometry.center) || pt2(params.position) || pt2(params.center) || [0, 0];
      const rotation = finiteNumber(geometry.rotation) ?? finiteNumber(params.rotation) ?? 0;
      const size = parseSectionSize(el);
      const width = size?.width ?? 400;
      const height = size?.height ?? 400;
      if (!size) notes.push('未提供截面尺寸，按默认 400x400 绘制');
      const radius = finiteNumber(params.radius) ?? finiteNumber(geometry.radius);
      const isCircle = (radius !== null && radius > 0)
        || String(params.shape || geometry.shape || '').toLowerCase() === 'circle';
      const block = safeString(params.block);
      let fallback; let bbox;
      if (isCircle) {
        const r = radius !== null && radius > 0 ? radius : Math.max(width, height) / 2;
        fallback = `(if (entmake (list '(0 . "CIRCLE") (cons 8 ${lyr}) (cons 10 ${lispPoint(pos)}) (cons 40 ${fmtNum(r)}))) (entlast))`;
        bbox = [pos[0] - r, pos[1] - r, pos[0] + r, pos[1] + r];
      } else {
        const pts = rectPoints(pos, width, height, rotation);
        fallback = `(progn ${closedPolylineLisp(layer, pts)} (entlast))`;
        bbox = bboxOfPoints(pts);
      }
      const expr = insertOrFallbackLisp(block, layer, pos, rotation, fallback);
      const lisp = `(progn ${expr})`;
      if (block) notes.push(`优先插入柱块 ${block}，块不存在时回退为截面图形`);
      return {
        ok: true,
        dxfType: block ? 'INSERT' : (isCircle ? 'CIRCLE' : 'LWPOLYLINE'),
        executor: block ? 'entmake:INSERT|ENTMAKE-FALLBACK' : (isCircle ? 'entmake:CIRCLE' : 'entmake:LWPOLYLINE'),
        lisp,
        notes,
        bbox,
      };
    }
    case 'beam': {
      let pts = pointsFromGeometry(el, ['points']);
      if (pts.length < 2) {
        const p1 = pt2(geometry.start) || pt2(params.start) || pt2(geometry.p1);
        const p2 = pt2(geometry.end) || pt2(params.end) || pt2(geometry.p2);
        if (p1 && p2) pts = [p1, p2];
      }
      if (pts.length < 2) {
        return { ok: false, reason: 'beam 需要 geometry.points 或 geometry.start/end（至少 2 点）', suggested: 'at-bim/at-arch 梁模板' };
      }
      const size = parseSectionSize(el);
      const widthRaw = finiteNumber(params.width) ?? size?.width ?? null;
      const width = widthRaw !== null && widthRaw > 0 ? widthRaw : null;
      let lisp; let bbox; let dxfType; let executor;
      if (width !== null && pts.length === 2) {
        lisp = `(progn ${openPolylineLisp(layer, pts, { width })} (entlast))`;
        bbox = expandBBox(bboxOfPoints(pts), width / 2);
        dxfType = 'LWPOLYLINE';
        executor = 'entmake:LWPOLYLINE';
        notes.push(`梁宽 ${width} 以多段线全局宽度表达`);
      } else if (pts.length > 2) {
        lisp = `(progn ${openPolylineLisp(layer, pts, { width })} (entlast))`;
        bbox = expandBBox(bboxOfPoints(pts), (width || 0) / 2);
        dxfType = 'LWPOLYLINE';
        executor = 'entmake:LWPOLYLINE';
      } else {
        lisp = `(if (entmake (list '(0 . "LINE") (cons 8 ${lyr}) (cons 10 ${lispPoint(pts[0])}) (cons 11 ${lispPoint(pts[1])}))) (entlast))`;
        bbox = bboxOfPoints(pts);
        dxfType = 'LINE';
        executor = 'entmake:LINE';
      }
      return { ok: true, dxfType, executor, lisp, notes, bbox };
    }
    case 'slab': {
      let pts = pointsFromGeometry(el);
      if (pts.length < 3) {
        const bb = isBBox4(params.bbox) ? params.bbox : (isBBox4(geometry.bbox) ? geometry.bbox : null);
        if (bb) pts = bboxPoints(bb);
      }
      if (pts.length < 3) {
        return { ok: false, reason: 'slab 需要 geometry.points（至少 3 点）或 bbox', suggested: 'at-bim 楼板模板' };
      }
      const thickness = finiteNumber(params.thickness) ?? finiteNumber(geometry.thickness);
      if (thickness !== null && thickness > 0) notes.push(`板厚 ${thickness} 仅记录于计划，2D 以边界多段线表达`);
      const lisp = `(progn ${closedPolylineLisp(layer, pts)} (entlast))`;
      return {
        ok: true,
        dxfType: 'LWPOLYLINE',
        executor: 'entmake:LWPOLYLINE',
        lisp,
        notes,
        bbox: bboxOfPoints(pts),
      };
    }
    case 'frame': {
      const bb = sheetFrameBBox(ctx.sheet || {}, params, geometry);
      if (!bb) {
        return { ok: false, reason: 'frame 需要 params.bbox/geometry.bbox，或可通过 sheet.size 推导尺寸', suggested: 'CD-P0-3B 图框/布局工具' };
      }
      const pts = bboxPoints(bb);
      const lisp = `(progn ${closedPolylineLisp(layer, pts)} (entlast))`;
      return {
        ok: true,
        dxfType: 'LWPOLYLINE',
        executor: 'entmake:LWPOLYLINE',
        lisp,
        notes,
        bbox: bb,
      };
    }
    default:
      return { ok: false, reason: null, suggested: suggestPackage(type, el) };
  }
}

function buildElementSnippet(el, type, layer, options = {}) {
  const baseTypes = new Set(['line', 'circle', 'point', 'lwpolyline', 'polyline', 'text']);
  if (!baseTypes.has(type)) {
    const prof = buildProfessionalSnippet(el, normalizeType(type), layer, options);
    if (prof.ok) return prof;
    if (prof.reason) return prof;
    return {
      ok: false,
      reason: `类型 ${type || '(空)'} 不在可执行范围（基础图元 line/circle/lwpolyline/text/point；专业对象 wall/grid/door/window/room/column/beam/slab/frame）`,
      suggested: prof.suggested || suggestPackage(type, el),
    };
  }
  const geometry = asObject(el.geometry);
  const params = asObject(el.params);
  const lyr = lispStr(layer);
  switch (type) {
    case 'line': {
      const p1 = pt2(geometry.start) || pt2(geometry.p1) || pt2(asArray(geometry.points)[0]);
      const p2 = pt2(geometry.end) || pt2(geometry.p2) || pt2(asArray(geometry.points)[1]);
      if (!p1 || !p2) {
        return {
          ok: false,
          reason: 'line 需要 geometry.start/end 或 geometry.points 两个点 [x,y]',
          suggested: 'draw_line',
        };
      }
      return {
        ok: true,
        dxfType: 'LINE',
        lisp: `(if (entmake (list '(0 . "LINE") (cons 8 ${lyr}) (cons 10 ${lispPoint(p1)}) (cons 11 ${lispPoint(p2)}))) (entlast))`,
        notes: [],
        bbox: bboxOfPoints([p1, p2]),
      };
    }
    case 'circle': {
      const center = pt2(geometry.center) || pt2(geometry.position);
      const radius = finiteNumber(geometry.radius) ?? finiteNumber(params.radius);
      if (!center) return { ok: false, reason: 'circle 需要 geometry.center [x,y]', suggested: 'draw_circle' };
      if (radius === null || radius <= 0) {
        return { ok: false, reason: 'circle 需要正的 geometry.radius/params.radius', suggested: 'draw_circle' };
      }
      return {
        ok: true,
        dxfType: 'CIRCLE',
        lisp: `(if (entmake (list '(0 . "CIRCLE") (cons 8 ${lyr}) (cons 10 ${lispPoint(center)}) (cons 40 ${fmtNum(radius)}))) (entlast))`,
        notes: [],
        bbox: [center[0] - radius, center[1] - radius, center[0] + radius, center[1] + radius],
      };
    }
    case 'point': {
      const pos = pt2(geometry.position) || pt2(geometry.point);
      if (!pos) return { ok: false, reason: 'point 需要 geometry.position [x,y]', suggested: 'draw_point' };
      return {
        ok: true,
        dxfType: 'POINT',
        lisp: `(if (entmake (list '(0 . "POINT") (cons 8 ${lyr}) (cons 10 ${lispPoint(pos)}))) (entlast))`,
        notes: [],
        bbox: [pos[0], pos[1], pos[0], pos[1]],
      };
    }
    case 'lwpolyline':
    case 'polyline': {
      const rawPts = asArray(geometry.points);
      const pts = rawPts.map(pt2);
      if (pts.length < 2 || pts.some((p) => !p)) {
        return {
          ok: false,
          reason: 'lwpolyline 需要 geometry.points（至少 2 个 [x,y] 点）',
          suggested: 'draw_lwpolyline',
        };
      }
      const closed = geometry.closed === true || params.closed === true;
      if (closed && pts.length < 3) {
        return { ok: false, reason: '闭合多段线至少需要 3 个点', suggested: 'draw_lwpolyline' };
      }
      const pairs = pts.map((p) => `(cons 10 '(${fmtNum(p[0])} ${fmtNum(p[1])}))`).join(' ');
      return {
        ok: true,
        dxfType: 'LWPOLYLINE',
        lisp: `(if (entmake (list '(0 . "LWPOLYLINE") '(100 . "AcDbEntity") (cons 8 ${lyr}) '(100 . "AcDbPolyline") (cons 90 ${pts.length}) (cons 70 ${closed ? 1 : 0}) ${pairs})) (entlast))`,
        notes: [],
        bbox: bboxOfPoints(pts),
      };
    }
    case 'text': {
      const content = safeString(el.text) || safeString(params.text);
      const pos = pt2(geometry.position) || pt2(geometry.insert) || pt2(params.position);
      const height = finiteNumber(params.height) ?? finiteNumber(geometry.height);
      if (!content) return { ok: false, reason: 'text 需要 el.text 或 params.text', suggested: 'draw_text' };
      if (!pos) return { ok: false, reason: 'text 需要 geometry.position [x,y]', suggested: 'draw_text' };
      if (height === null || height <= 0) {
        return {
          ok: false,
          reason: 'text 需要正的 params.height/geometry.height（不依赖当前文字样式默认高度）',
          suggested: 'draw_text',
        };
      }
      const notes = [];
      if (geometry.rotation !== undefined || params.rotation !== undefined) {
        notes.push('rotation 暂不执行（角度单位歧义）');
      }
      const style = safeString(params.style) || safeString(geometry.style);
      const stylePart = style ? ` (cons 7 ${lispStr(style)})` : '';
      if (style) notes.push(`使用显式文字样式 ${style}`);
      return {
        ok: true,
        dxfType: 'TEXT',
        lisp: `(if (entmake (list '(0 . "TEXT") (cons 8 ${lyr})${stylePart} (cons 10 ${lispPoint(pos)}) (cons 40 ${fmtNum(height)}) (cons 1 ${lispStr(content)}))) (entlast))`,
        notes,
        bbox: [pos[0], pos[1], pos[0] + content.length * height * 0.6, pos[1] + height],
      };
    }
    default:
      return {
        ok: false,
        reason: `类型 ${type || '(空)'} 不在基础图元执行范围（line/circle/lwpolyline/text/point）`,
        suggested: suggestPackage(type, el),
      };
  }
}

export function buildApplyPlan(spec) {
  const validation = validateDesignSpec(spec);
  const s = isPlainObject(spec) ? spec : {};
  const layers = [];
  const elements = [];
  const unsupported = [];
  const specElements = asArray(s.elements).filter(isPlainObject);
  const context = computePlanContext(s, specElements);

  for (const layer of asArray(s.layers).filter(isPlainObject)) {
    const built = layerSnippetDetailed(layer);
    if (!built) continue;
    const row = { name: safeString(layer.name), action: 'create_if_missing', lisp: built.lisp };
    if (built.omitted.length > 0) {
      row.omitted_fields = built.omitted;
      row.default_source = 'CAD';
    }
    layers.push(row);
  }

  specElements.forEach((el, i) => {
    const id = safeString(el.id) || `${safeString(el.type) || 'element'}-${i + 1}`;
    const type = normalizeType(el.type);
    const layer = safeString(el.layer) || '0';
    const built = buildElementSnippet(el, type, layer, { context });
    if (built.ok) {
      elements.push({
        id,
        type,
        layer,
        action: 'create',
        executor: built.executor || `entmake:${built.dxfType}`,
        lisp: built.lisp,
        notes: built.notes || [],
        bbox: built.bbox || null,
      });
    } else {
      const item = {
        id,
        type,
        layer,
        action: 'unsupported',
        lisp: null,
        reason: built.reason,
        suggested: built.suggested || null,
      };
      elements.push(item);
      unsupported.push({
        id,
        type,
        layer,
        reason: built.reason,
        suggested: built.suggested || null,
      });
    }
  });

  const checks = asArray(s.checks).filter(isPlainObject).map((ck, i) => ({
    id: safeString(ck.id) || `check-${i + 1}`,
    kind: safeString(ck.kind),
    required: ck.required !== false,
    params: asObject(ck.params),
  }));

  const steps = [];
  let order = 0;
  for (const layer of layers) {
    order += 1;
    steps.push({ order, kind: 'layer', id: `layer:${layer.name}`, action: layer.action, lisp: layer.lisp });
  }
  for (const el of elements.filter((e) => e.action === 'create')) {
    order += 1;
    steps.push({
      order,
      kind: 'element',
      id: el.id,
      type: el.type,
      action: 'create',
      executor: el.executor,
      lisp: el.lisp,
      bbox: el.bbox,
    });
  }
  for (const ck of checks) {
    order += 1;
    steps.push({
      order,
      kind: 'check',
      id: ck.id,
      action: `verify:${ck.kind}`,
      params: ck.params,
    });
  }

  const declaredUnits = safeString(s.units);
  const unitCode = insunitsCode(declaredUnits);
  const unitInfo = insunitsInfo(unitCode);
  const scaleInfo = parseScaleString(s.scale);
  const plan = {
    schema: DESIGN_SPEC_SCHEMA,
    mode: safeString(s.mode, 'create'),
    units: declaredUnits,
    units_info: {
      declared: declaredUnits,
      insunits: unitCode,
      name: unitInfo.name,
      mm_per_unit: unitInfo.mm_per_unit,
      source: 'design_spec',
    },
    scale_info: scaleInfo ? { ...scaleInfo, source: 'design_spec' } : null,
    valid: validation.valid,
    layers,
    elements,
    unsupported,
    checks,
    steps,
  };
  return { validation, plan };
}

const APPLY_RESULT_VAR = '@ds:res';
export function buildApplyProgram(plan) {
  const lines = [
    '(progn',
    '  (vl-load-com)',
    `  (setq ${APPLY_RESULT_VAR} nil @ds:created nil @ds:newlayers nil @ds:rb_count 0 @ds:rb_layers 0 @ds:failed nil @ds:rb_ok 0)`,
    '  (defun @ds:getbbox (en / obj r mn mx b)',
    '    (setq b nil)',
    '    (if en',
    "      (progn (setq obj (vl-catch-all-apply 'vlax-ename->vla-object (list en)))",
    '        (if (not (vl-catch-all-error-p obj))',
    "          (progn (setq r (vl-catch-all-apply 'vla-getboundingbox (list obj 'mn 'mx)))",
    '            (if (not (vl-catch-all-error-p r))',
    '              (setq b (list (car (vlax-safearray->list mn)) (cadr (vlax-safearray->list mn)) (car (vlax-safearray->list mx)) (cadr (vlax-safearray->list mx)))))))))',
    '    b)',
  ];
  for (const layer of plan.layers) {
    const name = lispStr(layer.name);
    lines.push(
      `  (setq @ds:r (vl-catch-all-apply '(lambda () (if (tblsearch "LAYER" ${name}) 1 (if ${layer.lisp} (progn (setq @ds:newlayers (cons ${name} @ds:newlayers)) 1) 0)))))`,
      '  (setq @ds:status "error" @ds:handle "" @ds:bbox nil @ds:err "")',
      '  (if (vl-catch-all-error-p @ds:r)',
      `    (setq @ds:err (vl-catch-all-error-message @ds:r))`,
      '    (if (and (numberp @ds:r) (= @ds:r 1))',
      '      (progn (setq @ds:status "ok")',
      `        (if (setq @ds:te (tblobjname "LAYER" ${name})) (setq @ds:handle (cdr (assoc 5 (entget @ds:te))))))`,
      '      (setq @ds:err "图层创建失败")))',
      `  (setq ${APPLY_RESULT_VAR} (cons (list ${lispStr(`layer:${layer.name}`)} @ds:status @ds:handle @ds:bbox @ds:err) ${APPLY_RESULT_VAR}))`,
    );
  }
  for (const el of plan.elements) {
    if (el.action !== 'create') continue;
    lines.push(
      `  (setq @ds:r (vl-catch-all-apply '(lambda () ${el.lisp})))`,
      '  (setq @ds:status "error" @ds:handle "" @ds:bbox nil @ds:err "")',
      '  (if (vl-catch-all-error-p @ds:r)',
      '    (setq @ds:err (vl-catch-all-error-message @ds:r))',
      '    (if @ds:r',
      '      (progn',
      "        (setq @ds:ent (if (= (type @ds:r) 'ENAME) @ds:r (entlast)))",
      '        (if (and @ds:ent (setq @ds:h (cdr (assoc 5 (entget @ds:ent)))))',
      '          (progn (setq @ds:status "ok" @ds:handle @ds:h @ds:bbox (@ds:getbbox @ds:ent))',
      '            (setq @ds:created (cons @ds:ent @ds:created)))',
      '          (setq @ds:err "entmake 未返回有效实体/句柄")))',
      '      (setq @ds:err "entmake 未创建实体")))',
      `  (setq ${APPLY_RESULT_VAR} (cons (list ${lispStr(`element:${el.id}`)} @ds:status @ds:handle @ds:bbox @ds:err) ${APPLY_RESULT_VAR}))`,
    );
  }
  lines.push(
    `  (foreach @ds:row ${APPLY_RESULT_VAR} (if (/= (cadr @ds:row) "ok") (setq @ds:failed 1)))`,
    '  (if @ds:failed',
    '    (progn',
    '      (foreach @ds:e @ds:created',
    '        (if (and @ds:e (entget @ds:e) (entdel @ds:e)) (setq @ds:rb_count (1+ @ds:rb_count))))',
    '      (foreach @ds:ln @ds:newlayers',
    '        (if (and (tblsearch "LAYER" @ds:ln) (entdel (tblobjname "LAYER" @ds:ln))) (setq @ds:rb_layers (1+ @ds:rb_layers))))',
    '      (if (and (= @ds:rb_count (length @ds:created)) (= @ds:rb_layers (length @ds:newlayers))) (setq @ds:rb_ok 1) (setq @ds:rb_ok 0))))',
    `  (setq ${APPLY_RESULT_VAR} (reverse ${APPLY_RESULT_VAR}))`,
    `  (vl-prin1-to-string (append ${APPLY_RESULT_VAR} (list (list "__rollback__" (if @ds:failed (list @ds:rb_ok @ds:rb_count @ds:rb_layers (length @ds:created) (length @ds:newlayers)) nil)))))`,
    ')',
  );
  return lines.join('\n');
}

function normalizeBBox4(v) {
  if (!isBBox4(v)) return null;
  return v.map((n) => Number(n));
}

async function executeApplyPlan(plan) {
  const code = buildApplyProgram(plan);
  const security = validateLispCode(code);
  if (!security.valid) {
    return {
      ok: false,
      stage: 'security',
      error: { code: 'LISP_BLOCKED', message: security.summary || '生成的 LISP 被安全规则拦截' },
      results: [],
      rolled_back: false,
    };
  }
  try {
    await ensureCad();
  } catch (e) {
    return {
      ok: false,
      stage: 'connect',
      error: { code: e.code || 'CAD_NOT_CONNECTED', message: e.message },
      results: [],
      rolled_back: false,
    };
  }
  try {
    const raw = await cad.sendCommandWithResult(code);
    const parsed = parseLispRecursive(raw);
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        stage: 'execute',
        error: {
          code: 'PARSE_FAILED',
          message: `CAD 执行结果无法解析: ${safeString(raw).slice(0, 200)}`,
        },
        results: [],
        rolled_back: false,
      };
    }
    const planById = new Map();
    for (const el of plan.elements) {
      if (el && safeString(el.id)) planById.set(`element:${el.id}`, el);
    }
    let rollbackMeta = null;
    const results = [];
    for (const row of parsed) {
      if (!Array.isArray(row) || row.length < 2) {
        results.push({ id: '', ok: false, detail: row, handle: null, bbox: null });
        continue;
      }
      const id = safeString(row[0]);
      if (id === '__rollback__') {
        const v = row[1];
        rollbackMeta = Array.isArray(v)
          ? {
            ok: Number(v[0]) === 1,
            removed_entities: Number(v[1]) || 0,
            removed_layers: Number(v[2]) || 0,
            created_entities: Number(v[3]) || 0,
            created_layers: Number(v[4]) || 0,
          }
          : null;
        continue;
      }
      const planEntry = planById.get(id);
      if (Array.isArray(row[1]) && safeString(row[1][0]) === 'error') {
        results.push({ id, ok: false, detail: safeString(row[1][1]), handle: null, bbox: null });
        continue;
      }
      if (row.length >= 3 && typeof row[1] === 'string') {
        const ok = row[1] === 'ok';
        const handle = safeString(row[2]) || null;
        const bbox = normalizeBBox4(row[3]) || (ok && planEntry?.bbox ? planEntry.bbox : null);
        const err = safeString(row[4]);
        const entry = { id, ok, handle, bbox, detail: ok ? 1 : (err || row[1]) };
        if (!ok) entry.error = err || row[1];
        results.push(entry);
        continue;
      }
      const value = row[1];
      const ok = Number(value) === 1;
      results.push({
        id,
        ok,
        handle: null,
        bbox: ok && planEntry?.bbox ? planEntry.bbox : null,
        detail: value,
      });
    }
    const failed = results.filter((r) => !r.ok);
    const rolledBack = failed.length > 0 && Boolean(rollbackMeta && rollbackMeta.ok);
    if (failed.length > 0 && rollbackMeta) {
      for (const r of results) {
        if (r.ok && r.id.startsWith('element:')) r.rolled_back = true;
      }
    }
    const evidence = results
      .filter((r) => r.id.startsWith('element:'))
      .map((r) => ({ id: r.id, handle: r.handle, bbox: r.bbox, ok: r.ok, rolled_back: Boolean(r.rolled_back) }));
    return {
      ok: failed.length === 0,
      stage: 'execute',
      results,
      failed_count: failed.length,
      rolled_back: rolledBack,
      rollback: rollbackMeta,
      evidence,
    };
  } catch (e) {
    log(`designSpecApply execute error: ${e.message}`);
    return {
      ok: false,
      stage: 'execute',
      error: { code: e.code || 'CAD_EXEC_FAILED', message: e.message },
      results: [],
      rolled_back: false,
    };
  }
}

export async function designSpecApply(params = {}) {
  const spec = params?.spec;
  const dryRun = params?.dryRun !== false;
  const { validation, plan } = buildApplyPlan(spec);

  if (!validation.valid) {
    return structuredResult({
      ok: false,
      dryRun,
      schema: DESIGN_SPEC_SCHEMA,
      error: { code: 'INVALID_SPEC', message: 'design spec 校验未通过，未生成执行计划' },
      errors: validation.errors,
      warnings: validation.warnings,
      plan: null,
      generated: new Date().toISOString(),
    });
  }

  const summary = {
    layer_steps: plan.layers.length,
    element_steps: plan.elements.filter((e) => e.action === 'create').length,
    unsupported_elements: plan.unsupported.length,
    check_steps: plan.checks.length,
  };
  const base = {
    ok: true,
    dryRun,
    schema: DESIGN_SPEC_SCHEMA,
    warnings: validation.warnings,
    plan,
    summary,
    generated: new Date().toISOString(),
  };

  if (dryRun) {
    return structuredResult({
      ...base,
      note: 'dryRun=true（默认）：仅生成确定性执行计划，不修改图纸；显式传 dryRun=false 才会通过 entmake 执行基础图元与专业对象适配器（wall/grid/door/window/room/column/beam/slab/frame）',
    });
  }

  const executable = plan.elements.filter((e) => e.action === 'create');
  if (plan.layers.length === 0 && executable.length === 0) {
    return structuredResult({
      ...base,
      ok: false,
      error: {
        code: 'NOTHING_TO_APPLY',
        message: '没有可安全执行的元素（全部 unsupported 或元素为空）',
      },
      note: '支持基础图元与专业对象（wall/grid/door/window/room/column/beam/slab/frame）；其余类型请在 plan.unsupported 查看原因与建议',
    });
  }

  const execution = await executeApplyPlan(plan);
  const complete = execution.ok && plan.unsupported.length === 0;
  return structuredResult({
    ...base,
    ok: complete,
    partial: execution.ok && plan.unsupported.length > 0,
    execution,
    note: complete
      ? '已按计划执行；建议再调用 drawing_extract_facts + drawing_verify 验证'
      : (execution.rolled_back
        ? '执行失败，已回滚本次新建的实体/图层；请检查 execution.results 与 rollback'
        : '执行未完全成功或存在 unsupported 元素，请检查 execution.results / plan.unsupported'),
  });
}
