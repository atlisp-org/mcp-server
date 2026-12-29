// =============================================================================
// drafting-conventions.js — 制图约定：INSUNITS 换算、比例、图层颜色/线宽规范化
//
// 约定：只返回可确定的值；未知/未定义（如 INSUNITS=0 unitless）返回 null，
// 不用“常见默认值”臆造，并把来源标注在调用方的 provenance 中。
// =============================================================================

export const INSUNITS_TABLE = {
  0: { name: 'unitless', mm_per_unit: null, label: '未定义' },
  1: { name: 'inches', mm_per_unit: 25.4, label: '英寸' },
  2: { name: 'feet', mm_per_unit: 304.8, label: '英尺' },
  3: { name: 'miles', mm_per_unit: 1609344, label: '英里' },
  4: { name: 'mm', mm_per_unit: 1, label: '毫米' },
  5: { name: 'cm', mm_per_unit: 10, label: '厘米' },
  6: { name: 'm', mm_per_unit: 1000, label: '米' },
  7: { name: 'km', mm_per_unit: 1000000, label: '千米' },
  8: { name: 'microinches', mm_per_unit: 0.0000254, label: '微英寸' },
  9: { name: 'mils', mm_per_unit: 0.0254, label: '密耳' },
  10: { name: 'yards', mm_per_unit: 914.4, label: '码' },
  11: { name: 'angstroms', mm_per_unit: 1e-7, label: '埃' },
  12: { name: 'nanometers', mm_per_unit: 1e-6, label: '纳米' },
  13: { name: 'microns', mm_per_unit: 0.001, label: '微米' },
  14: { name: 'decimeters', mm_per_unit: 100, label: '分米' },
  15: { name: 'decameters', mm_per_unit: 10000, label: '十米' },
  16: { name: 'hectometers', mm_per_unit: 100000, label: '百米' },
  17: { name: 'gigameters', mm_per_unit: 1e12, label: '吉米' },
  18: { name: 'astronomical units', mm_per_unit: 1.495978707e14, label: '天文单位' },
  19: { name: 'light years', mm_per_unit: 9.4607304725808e18, label: '光年' },
  20: { name: 'parsecs', mm_per_unit: 3.085677581491367e19, label: '秒差距' },
};

// 名称/别名 → INSUNITS 代码（仅用于显式声明的单位字符串，绝不猜默认）
const UNIT_ALIASES = {
  unitless: 0,
  none: 0,
  in: 1, inch: 1, inches: 1,
  ft: 2, foot: 2, feet: 2,
  mi: 3, mile: 3, miles: 3,
  mm: 4, millimeter: 4, millimeters: 4, millimetre: 4, millimetres: 4,
  cm: 5, centimeter: 5, centimeters: 5,
  m: 6, meter: 6, meters: 6, metre: 6, metres: 6,
  km: 7, kilometer: 7, kilometers: 7,
  microinch: 8, microinches: 8,
  mil: 9, mils: 9,
  yd: 10, yard: 10, yards: 10,
  angstrom: 11, angstroms: 11,
  nm: 12, nanometer: 12, nanometers: 12,
  um: 13, micron: 13, microns: 13, micrometer: 13, micrometers: 13,
  dm: 14, decimeter: 14, decimeters: 14,
  dam: 15, decameter: 15, decameters: 15,
  hm: 16, hectometer: 16, hectometers: 16,
  gm: 17, gigameter: 17, gigameters: 17,
  au: 18,
  ly: 19, 'light years': 19, 'light year': 19,
  pc: 20, parsec: 20, parsecs: 20,
};

export function insunitsCode(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  if (typeof value === 'number') {
    return Number.isInteger(value) && Object.prototype.hasOwnProperty.call(INSUNITS_TABLE, value) ? value : null;
  }
  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return Object.prototype.hasOwnProperty.call(INSUNITS_TABLE, n) ? n : null;
  }
  if (Object.prototype.hasOwnProperty.call(UNIT_ALIASES, raw)) return UNIT_ALIASES[raw];
  return null;
}

export function insunitsName(code) {
  const n = Number(code);
  if (!Number.isFinite(n)) return 'unitless';
  const entry = INSUNITS_TABLE[n];
  return entry ? entry.name : String(n);
}

/**
 * INSUNITS 详情。未知/未定义时保留原始 code，但 mm_per_unit=null（不臆造）。
 * @returns {{code: number|null, name: string, mm_per_unit: number|null, known: boolean}}
 */
export function insunitsInfo(code) {
  const n = Number(code);
  if (code === null || code === undefined || code === '' || !Number.isFinite(n)) {
    return { code: null, name: 'unitless', mm_per_unit: null, known: false };
  }
  const entry = INSUNITS_TABLE[n];
  if (!entry) {
    return { code: n, name: String(n), mm_per_unit: null, known: false };
  }
  return { code: n, name: entry.name, mm_per_unit: entry.mm_per_unit, known: true };
}

/**
 * 在两个显式单位之间换算线性长度。任一单位不可识别/unitless → null（不猜）。
 */
export function convertLength(value, fromUnit, toUnit) {
  const n = Number(value);
  const from = insunitsInfo(insunitsCode(fromUnit));
  const to = insunitsInfo(insunitsCode(toUnit));
  if (!Number.isFinite(n) || from.mm_per_unit === null || to.mm_per_unit === null) return null;
  return (n * from.mm_per_unit) / to.mm_per_unit;
}

export function convertArea(value, fromUnit, toUnit) {
  const n = Number(value);
  const from = insunitsInfo(insunitsCode(fromUnit));
  const to = insunitsInfo(insunitsCode(toUnit));
  if (!Number.isFinite(n) || from.mm_per_unit === null || to.mm_per_unit === null) return null;
  const factor = from.mm_per_unit / to.mm_per_unit;
  return n * factor * factor;
}

/**
 * 解析显式比例字符串（如 "1:100"、"2:1"）。无效返回 null，不补默认值。
 */
export function parseScaleString(scale) {
  if (typeof scale !== 'string') return null;
  const m = scale.trim().match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator <= 0 || denominator <= 0) return null;
  return { text: `${m[1]}:${m[2]}`, numerator, denominator, ratio: numerator / denominator };
}

/**
 * 标准化比例来源：图框识别的数字分母（100 → "1:100"）或原样比例字符串。
 * 无有效值时返回 { scale: null, source: null }。
 */
export function normalizeScale(value, source = null) {
  const n = Number(value);
  if (value !== null && value !== undefined && value !== '' && Number.isFinite(n) && n > 0) {
    const denominator = Number.isInteger(n) ? String(n) : String(n);
    return { scale: `1:${denominator}`, source };
  }
  if (typeof value === 'string') {
    const parsed = parseScaleString(value);
    if (parsed) return { scale: parsed.text, source };
  }
  return { scale: null, source: null };
}

const NAMED_ACI = {
  red: 1, yellow: 2, green: 3, cyan: 4, blue: 5, magenta: 6, white: 7, black: 7,
  gray: 8, grey: 8, 'light gray': 9, 'light grey': 9,
};

/**
 * 解析图层颜色为 ACI（1..255）。无法确定时返回 null（调用方应省略该 DXF 字段）。
 * 支持整数/数字字符串/basic ACI 名称；不支持 "ByLayer"/"ByBlock" 等非图层颜色。
 */
export function resolveLayerColor(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 255 ? value : null;
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return n >= 1 && n <= 255 ? n : null;
  }
  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    // 仅映射纯/近纯标准色到 ACI，其余不猜
    if (r > 200 && g < 80 && b < 80) return 1;
    if (r > 200 && g > 200 && b < 80) return 2;
    if (r < 80 && g > 160 && b < 80) return 3;
    if (r < 80 && g > 160 && b > 160) return 4;
    if (r < 80 && g < 80 && b > 160) return 5;
    if (r > 160 && g < 80 && b > 160) return 6;
    if (r > 200 && g > 200 && b > 200) return 7;
    return null;
  }
  const named = NAMED_ACI[raw.toLowerCase()];
  return named !== undefined ? named : null;
}

/** 把线宽（mm）转成 LAYER 表 DXF 370（百分之一毫米）；无效返回 null。 */
export function lineweightToDxf(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
