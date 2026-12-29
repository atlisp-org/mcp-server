// =============================================================================
// drawing-ai-handlers.js — @lisp AI 绘图/审查 MCP 侧 MVP（P0-A / P0-C）
//
// 契约：
//   - atlisp.design-spec.v1（packages/docs/schemas/atlisp.design-spec.v1.schema.json）
//   - atlisp.drawing-facts.v1（packages/docs/schemas/atlisp.drawing-facts.v1.schema.json）
//
// 工具（均不自由生成/执行 LLM 代码）：
//   - design_spec_validate : 纯 JS 校验 Spec
//   - drawing_verify       : 确定性验收 checks（只读）
//   - drawing_diff         : 两个 facts 的差异（纯 JS）
//   - drawing_check_rules  : 确定性基础规则 + 可选 CAD 内 at-validate（只读）
//   - design_spec_apply    : 默认 dryRun 生成执行计划；仅基础图元可 entmake 执行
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
];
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

function diffKeyedList(fromItems, toItems, keyFn, changedFields, { maxSamples = 20 } = {}) {
  const mapOf = (items) => {
    const m = new Map();
    asArray(items).filter(isPlainObject).forEach((item, i) => {
      const k = keyFn(item, i);
      if (!m.has(k)) m.set(k, item);
    });
    return m;
  };
  const a = mapOf(fromItems);
  const b = mapOf(toItems);
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, v] of b) {
    if (!a.has(k)) {
      added.push({ key: k, item: v });
      continue;
    }
    const x = a.get(k);
    const changes = {};
    for (const field of changedFields) {
      if (stableString(x[field]) !== stableString(v[field])) {
        changes[field] = { from: x[field] ?? null, to: v[field] ?? null };
      }
    }
    if (Object.keys(changes).length > 0) changed.push({ key: k, changes });
  }
  for (const [k, v] of a) {
    if (!b.has(k)) removed.push({ key: k, item: v });
  }
  return {
    added: added.slice(0, maxSamples),
    removed: removed.slice(0, maxSamples),
    changed: changed.slice(0, maxSamples),
    counts: { added: added.length, removed: removed.length, changed: changed.length },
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

  // layers（按 name 对齐，比较 color/linetype/frozen/off/count/category）
  const layers = diffKeyedList(
    a.layers,
    b.layers,
    (l) => safeString(l.name),
    ['color', 'linetype', 'frozen', 'off', 'count', 'category'],
    { maxSamples },
  );

  // entities（按 handle；无 handle 用 type+layer+block/text 签名）
  const entities = diffKeyedList(
    a.entities,
    b.entities,
    (e) => {
      const handle = safeString(e.handle);
      if (handle) return `handle:${handle}`;
      return `sig:${safeString(e.type)}|${safeString(e.layer)}|${safeString(e.block) || safeString(e.text)}`;
    },
    ['type', 'layer', 'block', 'text', 'bbox', 'attribs', 'geometry'],
    { maxSamples },
  );

  // texts（按 handle；无 handle 用 content 签名）
  const texts = diffKeyedList(
    a.texts,
    b.texts,
    (t) => {
      const handle = safeString(t.handle);
      if (handle) return `handle:${handle}`;
      return `content:${safeString(t.content)}`;
    },
    ['content', 'layer', 'type', 'x', 'y', 'height'],
    { maxSamples },
  );

  // blocks（按 name）
  const blocks = diffKeyedList(
    a.blocks,
    b.blocks,
    (blk) => safeString(blk.name),
    ['count', 'has_attributes', 'attrib_tags'],
    { maxSamples },
  );

  // issues（按 rule_id + evidence handle/handles 对齐；无 handle 用 message）
  const issues = diffKeyedList(
    a.issues,
    b.issues,
    (it) => {
      const ev = asObject(it.evidence);
      const handle = safeString(ev.handle)
        || (Array.isArray(ev.handles) ? ev.handles.map(safeString).join(',') : '')
        || safeString(ev.frame_handle);
      const key = handle || safeString(it.message);
      return `${safeString(it.rule_id)}|${key}`;
    },
    ['severity', 'message', 'confidence', 'suggestion', 'category'],
    { maxSamples },
  );

  const totalChanges = summaryChanges.length
    + layers.counts.added + layers.counts.removed + layers.counts.changed
    + entities.counts.added + entities.counts.removed + entities.counts.changed
    + texts.counts.added + texts.counts.removed + texts.counts.changed
    + blocks.counts.added + blocks.counts.removed + blocks.counts.changed
    + issues.counts.added + issues.counts.removed + issues.counts.changed;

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
    max_samples: maxSamples,
    generated: new Date().toISOString(),
    disclaimer: '确定性差异（基于 atlisp.drawing-facts.v1）；快照抽样/截断字段可能造成差异噪声',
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
  const payload = diffFacts(from, to, { maxSamples: params.maxSamples });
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

function suggestPackage(type, el) {
  const map = {
    wall: 'at-bim/at-arch 墙体模板（或 create_line/偏移）',
    column: 'at-bim 柱模板（或 insert_block）',
    door: 'at-bim 门窗模板或 insert_block',
    window: 'at-bim 门窗模板或 insert_block',
    grid: 'at-bim 轴网模板',
    room: 'at-bim 房间/边界模板',
    insert: 'insert_block',
    block: 'insert_block',
    dimension: 'create_dimension',
    dim: 'create_dimension',
    hatch: 'create_hatch',
  };
  if (map[type]) return map[type];
  if (el && safeString(el.ref)) return `library_insert(ref=${safeString(el.ref)})`;
  return null;
}

function buildElementSnippet(el, type, layer) {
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
        lisp: `(entmake (list '(0 . "LINE") (cons 8 ${lyr}) (cons 10 ${lispPoint(p1)}) (cons 11 ${lispPoint(p2)})))`,
        notes: [],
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
        lisp: `(entmake (list '(0 . "CIRCLE") (cons 8 ${lyr}) (cons 10 ${lispPoint(center)}) (cons 40 ${fmtNum(radius)})))`,
        notes: [],
      };
    }
    case 'point': {
      const pos = pt2(geometry.position) || pt2(geometry.point);
      if (!pos) return { ok: false, reason: 'point 需要 geometry.position [x,y]', suggested: 'draw_point' };
      return {
        ok: true,
        dxfType: 'POINT',
        lisp: `(entmake (list '(0 . "POINT") (cons 8 ${lyr}) (cons 10 ${lispPoint(pos)})))`,
        notes: [],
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
        lisp: `(entmake (list '(0 . "LWPOLYLINE") '(100 . "AcDbEntity") (cons 8 ${lyr}) '(100 . "AcDbPolyline") (cons 90 ${pts.length}) (cons 70 ${closed ? 1 : 0}) ${pairs}))`,
        notes: [],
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
        lisp: `(entmake (list '(0 . "TEXT") (cons 8 ${lyr})${stylePart} (cons 10 ${lispPoint(pos)}) (cons 40 ${fmtNum(height)}) (cons 1 ${lispStr(content)})))`,
        notes,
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

  asArray(s.elements).filter(isPlainObject).forEach((el, i) => {
    const id = safeString(el.id) || `${safeString(el.type) || 'element'}-${i + 1}`;
    const type = safeString(el.type).toLowerCase();
    const layer = safeString(el.layer) || '0';
    const built = buildElementSnippet(el, type, layer);
    if (built.ok) {
      elements.push({
        id,
        type,
        layer,
        action: 'create',
        executor: `entmake:${built.dxfType}`,
        lisp: built.lisp,
        notes: built.notes || [],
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
      action: 'create',
      executor: el.executor,
      lisp: el.lisp,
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
const APPLY_ERR_VAR = '@ds:e';

function buildApplyProgram(plan) {
  const lines = ['(progn', '  (vl-load-com)', `  (setq ${APPLY_RESULT_VAR} nil)`];
  const wrap = (id, body) => {
    lines.push(
      `  (setq ${APPLY_RESULT_VAR} (cons `
      + `(list ${lispStr(id)} `
      + `(if (vl-catch-all-error-p (setq ${APPLY_ERR_VAR} (vl-catch-all-apply '(lambda () ${body})))) `
      + `(list "error" (vl-catch-all-error-message ${APPLY_ERR_VAR})) `
      + `${APPLY_ERR_VAR})) ${APPLY_RESULT_VAR}))`,
    );
  };
  for (const layer of plan.layers) {
    wrap(`layer:${layer.name}`, `(if (tblsearch "LAYER" ${lispStr(layer.name)}) 1 (if ${layer.lisp} 1 0))`);
  }
  for (const el of plan.elements) {
    if (el.action !== 'create') continue;
    wrap(`element:${el.id}`, `(if ${el.lisp} 1 0)`);
  }
  lines.push(`  (vl-prin1-to-string (reverse ${APPLY_RESULT_VAR})))`);
  return lines.join('\n');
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
      };
    }
    const results = parsed.map((row) => {
      if (!Array.isArray(row) || row.length < 2) {
        return { id: '', ok: false, detail: row };
      }
      const id = safeString(row[0]);
      const value = row[1];
      if (Array.isArray(value) && safeString(value[0]) === 'error') {
        return { id, ok: false, detail: safeString(value[1]) };
      }
      return { id, ok: Number(value) === 1, detail: value };
    });
    const failed = results.filter((r) => !r.ok);
    return { ok: failed.length === 0, stage: 'execute', results, failed_count: failed.length };
  } catch (e) {
    log(`designSpecApply execute error: ${e.message}`);
    return {
      ok: false,
      stage: 'execute',
      error: { code: e.code || 'CAD_EXEC_FAILED', message: e.message },
      results: [],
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
      note: 'dryRun=true（默认）：仅生成确定性执行计划，不修改图纸；显式传 dryRun=false 才会通过 entmake 执行 line/circle/lwpolyline/text/point',
    });
  }

  const executable = plan.elements.filter((e) => e.action === 'create');
  if (plan.layers.length === 0 && executable.length === 0) {
    return structuredResult({
      ...base,
      ok: false,
      error: {
        code: 'NOTHING_TO_APPLY',
        message: '没有可安全执行的基础图元（全部 unsupported 或元素为空）',
      },
      note: '仅 line/circle/lwpolyline/text/point 会通过 entmake 执行；墙/门窗/轴网/房间等专业对象需 at-bim/at-arch/at-library 模板',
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
      ? '已按计划执行基础图元；建议再调用 drawing_extract_facts + drawing_verify 验证'
      : '执行未完全成功或存在 unsupported 元素，请检查 execution.results / plan.unsupported',
  });
}
