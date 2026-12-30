// =============================================================================
// platform-profiles.js — CAD 平台 profile 与制图标准适配结果（纯 JS，不臆造缺失值）
//
// 为 AutoCAD / ZWCAD / GStarCAD / BricsCAD 提供平台能力描述，并把快照中的
// INSUNITS/比例/UCS-WCS/图层命名/线型线宽/文字/标注样式/动态块属性映射为
// 带来源（source）与缺失原因（missing）的适配结果。
// 约定：CAD 或标准未提供的字段保持 null/缺省并显式记录，不用“常见默认值”补齐。
// =============================================================================

import { insunitsInfo, normalizeScale } from './drafting-conventions.js';

const GENERIC_CAPABILITIES = Object.freeze({
  trustedPaths: 'unknown',
  activeX: true,
  entmake: true,
  commandPrefix: '_.',
  dimStyleCommand: '_.-DIMSTYLE',
});

export const PLATFORM_PROFILES = Object.freeze({
  AutoCAD: Object.freeze({
    vendor: 'Autodesk',
    capabilities: Object.freeze({
      trustedPaths: 'writable',
      activeX: true,
      entmake: true,
      commandPrefix: '_.',
      dimStyleCommand: '_.-DIMSTYLE',
    }),
    notes: Object.freeze([
      'TRUSTEDPATHS 可写（可能被管理员策略锁定，写失败时自动降级内存分块）',
    ]),
  }),
  ZWCAD: Object.freeze({
    vendor: '中望',
    capabilities: Object.freeze({
      trustedPaths: 'absent',
      activeX: true,
      entmake: true,
      commandPrefix: '_.',
      dimStyleCommand: '_.-DIMSTYLE',
    }),
    notes: Object.freeze([
      '没有 TRUSTEDPATHS，长代码走内存分块通道，不依赖临时文件受信任目录',
    ]),
  }),
  GStarCAD: Object.freeze({
    vendor: '浩辰',
    capabilities: Object.freeze({
      trustedPaths: 'absent',
      activeX: true,
      entmake: true,
      commandPrefix: '_.',
      dimStyleCommand: '_.-DIMSTYLE',
    }),
    notes: Object.freeze([
      '没有 TRUSTEDPATHS，长代码走内存分块通道，不依赖临时文件受信任目录',
    ]),
  }),
  BricsCAD: Object.freeze({
    vendor: 'Bricsys',
    capabilities: Object.freeze({
      trustedPaths: 'readonly',
      activeX: true,
      entmake: true,
      commandPrefix: '_.',
      dimStyleCommand: '_.-DIMSTYLE',
    }),
    notes: Object.freeze([
      'TRUSTEDPATHS 只读，不覆盖用户既有信任路径，长代码走内存分块通道',
    ]),
  }),
});

const PLATFORM_ALIASES = {
  autocad: 'AutoCAD',
  acad: 'AutoCAD',
  zwcad: 'ZWCAD',
  zws: 'ZWCAD',
  gstarcad: 'GStarCAD',
  gcad: 'GStarCAD',
  bricscad: 'BricsCAD',
  bricsys: 'BricsCAD',
};

const KNOWN_PLATFORMS = Object.keys(PLATFORM_PROFILES);

function cloneProfile(canonical, raw, known, source) {
  const def = known ? PLATFORM_PROFILES[canonical] : null;
  const capabilities = def ? { ...def.capabilities } : { ...GENERIC_CAPABILITIES };
  const notes = known
    ? [...def.notes]
    : ['未识别或缺少 CAD 平台信息，按通用 AutoLISP 兼容能力输出，不臆造平台专属行为'];
  return {
    platform: raw === null || raw === undefined || raw === '' ? null : String(raw),
    canonical: known ? canonical : null,
    known,
    vendor: def ? def.vendor : null,
    capabilities,
    notes,
    source,
  };
}

/**
 * 解析 CAD 平台 profile。支持大小写/别名/产品串（如 "ZWCAD 2024"）。
 * 未识别时 known=false 且不臆造平台特性（capabilities 为保守通用值）。
 */
export function resolvePlatformProfile(platform, source = 'CAD:getPlatform') {
  if (platform === null || platform === undefined || String(platform).trim() === '') {
    return cloneProfile(null, platform, false, null);
  }
  const raw = String(platform).trim();
  const lower = raw.toLowerCase();
  let canonical = PLATFORM_ALIASES[lower] || null;
  if (!canonical) {
    for (const name of KNOWN_PLATFORMS) {
      if (lower.includes(name.toLowerCase())) { canonical = name; break; }
    }
  }
  if (!canonical && lower.includes('autocad')) canonical = 'AutoCAD';
  return cloneProfile(canonical, raw, Boolean(canonical), source);
}

export function listPlatformProfiles() {
  return KNOWN_PLATFORMS.map((name) => ({
    name,
    vendor: PLATFORM_PROFILES[name].vendor,
    capabilities: { ...PLATFORM_PROFILES[name].capabilities },
    notes: [...PLATFORM_PROFILES[name].notes],
  }));
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function hasValue(v) {
  return v !== null && v !== undefined && v !== '';
}

function standardsSourceOf(standards) {
  if (!isPlainObject(standards)) return null;
  const src = isPlainObject(standards._source) ? standards._source : null;
  if (src) {
    return { file: src.file || null, version: src.version ?? null, name: standards.name || null };
  }
  return {
    file: null,
    version: typeof standards.version === 'string' ? standards.version : null,
    name: standards.name || null,
  };
}

function buildUnits(snapshot, missing, warnings) {
  const raw = snapshot?.insunits;
  if (!hasValue(raw)) {
    missing.push({
      aspect: 'units',
      field: 'insunits',
      reason: 'CAD 未返回 INSUNITS，未臆造单位与换算系数',
      source: 'CAD:INSUNITS',
    });
    return { insunits: null, name: null, mm_per_unit: null, status: 'missing', source: 'CAD:INSUNITS' };
  }
  const info = insunitsInfo(raw);
  if (info.code === 0) {
    missing.push({
      aspect: 'units',
      field: 'insunits',
      reason: 'INSUNITS=0 (unitless)，缺少单位定义，未臆造换算系数',
      source: 'CAD:INSUNITS',
    });
    return { insunits: 0, name: info.name, mm_per_unit: null, status: 'undefined', source: 'CAD:INSUNITS' };
  }
  if (!info.known || info.mm_per_unit === null) {
    warnings.push({
      aspect: 'units',
      message: `INSUNITS=${info.code} 不在标准单位表内，未臆造换算系数`,
      source: 'CAD:INSUNITS',
    });
    return { insunits: info.code, name: info.name, mm_per_unit: null, status: 'unknown', source: 'CAD:INSUNITS' };
  }
  return {
    insunits: info.code,
    name: info.name,
    mm_per_unit: info.mm_per_unit,
    status: 'ok',
    source: 'CAD:INSUNITS',
  };
}

function buildScale(snapshot, missing) {
  const frames = asArray(snapshot?.frames?.frames || snapshot?.frames);
  for (const f of frames) {
    if (!isPlainObject(f) || !hasValue(f.scale)) continue;
    const normalized = normalizeScale(f.scale, `frame:${f.handle || f.name || 'unknown'}`);
    if (normalized.scale) {
      return { scale: normalized.scale, status: 'ok', source: normalized.source };
    }
  }
  missing.push({
    aspect: 'scale',
    field: 'scale',
    reason: '图框/规范未提供可解析比例，未补默认比例',
    source: null,
  });
  return { scale: null, status: 'missing', source: null };
}

function buildUcs(snapshot, missing) {
  const ucs = snapshot?.ucs;
  if (!isPlainObject(ucs) || !Array.isArray(ucs.origin)) {
    missing.push({
      aspect: 'ucs',
      field: 'ucs',
      reason: 'CAD 未返回 UCS 变量，未假定为世界坐标系',
      source: null,
    });
    return {
      entity_coordinates: 'WCS',
      status: 'missing',
      ucs: null,
      source: null,
    };
  }
  const named = typeof ucs.name === 'string' && ucs.name !== '';
  return {
    entity_coordinates: 'WCS',
    status: 'ok',
    ucs: {
      name: named ? ucs.name : null,
      origin: ucs.origin,
      xdir: Array.isArray(ucs.xdir) ? ucs.xdir : null,
      ydir: Array.isArray(ucs.ydir) ? ucs.ydir : null,
      world_view: ucs.world_view === true,
    },
    source: ucs.source || 'CAD:UCS*',
  };
}

function buildLayers(snapshot, missing) {
  const layerBlock = isPlainObject(snapshot?.layers) ? snapshot.layers : {};
  const rawItems = asArray(layerBlock.items).filter(isPlainObject);
  const names = asArray(layerBlock.names).map((n) => String(n)).filter(Boolean);
  const items = rawItems.length > 0
    ? rawItems.map((l) => ({
        name: String(l.name ?? ''),
        ...(hasValue(l.color) ? { color: l.color } : {}),
        ...(hasValue(l.linetype) ? { linetype: l.linetype } : {}),
        ...(hasValue(l.lineweight_dxf) ? { lineweight_dxf: l.lineweight_dxf } : {}),
        ...(hasValue(l.lineweight) ? { lineweight: l.lineweight } : {}),
        ...(typeof l.frozen === 'boolean' ? { frozen: l.frozen } : {}),
        ...(typeof l.off === 'boolean' ? { off: l.off } : {}),
        source: 'CAD:LAYER_TABLE',
      })).filter((l) => l.name !== '')
    : names.map((name) => ({ name, source: 'CAD:LAYER_TABLE' }));

  if (items.length === 0) {
    missing.push({
      aspect: 'layers',
      field: 'layers',
      reason: 'CAD 未返回图层表，未臆造图层命名/线型/线宽',
      source: 'CAD:LAYER_TABLE',
    });
  }
  for (const l of items.slice(0, 200)) {
    for (const [field, code] of [['linetype', '6'], ['lineweight_dxf', '370']]) {
      if (!hasValue(l[field]) && rawItems.length > 0) {
        missing.push({
          aspect: 'layers',
          layer: l.name,
          field,
          reason: `图层表未提供 DXF ${code} 字段，保持未定义（不补默认线型/线宽）`,
          source: 'CAD:LAYER_TABLE',
        });
      }
    }
  }
  return {
    count: items.length,
    names: items.map((l) => l.name),
    items,
    source: 'CAD:LAYER_TABLE',
  };
}

function buildTextStyles(snapshot, missing) {
  const styles = asArray(snapshot?.textStyles).filter((s) => isPlainObject(s) && s.name);
  if (styles.length === 0) {
    missing.push({
      aspect: 'textstyles',
      field: 'textstyles',
      reason: 'CAD 未返回文字样式表，未臆造字体/字高',
      source: 'CAD:STYLE',
    });
  }
  return styles.map((s) => ({
    name: String(s.name),
    ...(typeof s.font === 'string' && s.font !== '' ? { font: s.font } : {}),
    ...(hasValue(s.fixed_height) ? { fixed_height: s.fixed_height } : {}),
    source: 'CAD:STYLE',
  }));
}

function buildDimStyles(snapshot, missing) {
  const styles = asArray(snapshot?.dimStyles).filter((s) => isPlainObject(s) && s.name);
  if (styles.length === 0) {
    missing.push({
      aspect: 'dimstyles',
      field: 'dimstyles',
      reason: 'CAD 未返回标注样式表，未臆造箭头/字高/精度',
      source: 'CAD:DIMSTYLE',
    });
  }
  for (const s of styles.slice(0, 100)) {
    for (const field of ['dimscale', 'dimasz', 'dimtxt']) {
      if (!hasValue(s[field])) {
        missing.push({
          aspect: 'dimstyles',
          style: String(s.name),
          field,
          reason: `${field} 未从标注样式表读出，保持 null（不补默认值）`,
          source: 'CAD:DIMSTYLE',
        });
      }
    }
  }
  return styles.map((s) => ({
    name: String(s.name),
    dimscale: hasValue(s.dimscale) ? s.dimscale : null,
    dimasz: hasValue(s.dimasz) ? s.dimasz : null,
    dimtxt: hasValue(s.dimtxt) ? s.dimtxt : null,
    source: 'CAD:DIMSTYLE',
  }));
}

function buildDynamicBlocks(snapshot, missing, warnings) {
  const inserts = asArray(snapshot?.inserts?.items).filter(isPlainObject);
  const blocks = [];
  for (const ins of inserts) {
    const dynamic = ins.dynamic === true || Number(ins.dynamic) === 1;
    const effective = typeof ins.effectiveName === 'string' && ins.effectiveName !== '' ? ins.effectiveName : null;
    const props = isPlainObject(ins.dynamicProperties) ? ins.dynamicProperties : {};
    if (!dynamic && !effective && Object.keys(props).length === 0) continue;
    const row = {
      handle: String(ins.handle || ''),
      name: String(ins.name || ''),
      layer: String(ins.layer || ''),
      dynamic,
      effective_name: effective,
      properties: { ...props },
      source: 'CAD:INSERT:GetDynamicBlockProperties',
    };
    if (dynamic && Object.keys(props).length === 0) {
      warnings.push({
        aspect: 'dynamic_blocks',
        handle: row.handle,
        message: '动态块未读出动态属性（ActiveX 调用可能不受该平台支持或块无动态属性），未臆造属性值',
        source: 'CAD:INSERT:GetDynamicBlockProperties',
      });
    }
    blocks.push(row);
  }
  if (blocks.length === 0 && inserts.length === 0 && !isPlainObject(snapshot?.inserts)) {
    missing.push({
      aspect: 'dynamic_blocks',
      field: 'inserts',
      reason: 'CAD 未返回块参照信息，未臆造动态块属性',
      source: 'CAD:INSERT:GetDynamicBlockProperties',
    });
  }
  return blocks;
}

function buildStandardsCoverage(standards, standardsSource, missing) {
  const requiredCategories = ['layers', 'colors', 'linetypes', 'lineweights', 'textstyles', 'dimstyles'];
  if (!isPlainObject(standards) || standards.error) {
    missing.push({
      aspect: 'standards',
      field: 'standards',
      reason: standards?.error ? `规范不可用: ${standards.error}` : '未提供制图标准文件，未臆造标准规则',
      source: null,
    });
    return {
      loaded: false,
      name: null,
      version: null,
      source: null,
      categories: {},
      missing_categories: requiredCategories,
    };
  }
  const cats = isPlainObject(standards.categories) ? standards.categories : {};
  const source = standardsSource || standardsSourceOf(standards);
  const categories = {};
  const missingCategories = [];
  for (const cat of requiredCategories) {
    const def = cats[cat];
    const rules = asArray(def?.rules);
    if (!isPlainObject(def) || rules.length === 0) {
      missingCategories.push(cat);
      missing.push({
        aspect: 'standards',
        category: cat,
        reason: `标准缺少 ${cat} 规则，未用默认值补齐`,
        source,
      });
      categories[cat] = { present: false, rule_count: 0, source };
    } else {
      categories[cat] = { present: true, rule_count: rules.length, source };
    }
  }
  return {
    loaded: true,
    name: standards.name || null,
    version: typeof standards.version === 'string' ? standards.version : null,
    source,
    categories,
    missing_categories: missingCategories,
  };
}

/**
 * 生成指定 CAD 平台的制图标准适配结果。
 * @param {object} params
 * @param {string|null} params.platform CAD 平台名（或已解析的 platform_profile）
 * @param {object} params.snapshot drawing_audit_snapshot 结构（或同形事实对象）
 * @param {object|null} params.standards 制图标准对象（如 drafting.json）
 * @param {string} [params.platformSource] 平台来源标注
 * @param {object|null} [params.standardsSource] 标准来源（file/version）
 */
export function buildPlatformAdaptation(params = {}) {
  const rawPlatform = isPlainObject(params.platform)
    ? params.platform.platform
    : params.platform;
  const platformSource = isPlainObject(params.platform)
    ? params.platform.source
    : (params.platformSource || 'CAD:getPlatform');
  const platform = isPlainObject(params.platform) && params.platform.capabilities
    ? params.platform
    : resolvePlatformProfile(rawPlatform, platformSource);
  const snapshot = isPlainObject(params.snapshot) ? params.snapshot : {};
  const missing = [];
  const warnings = [];

  if (!platform.known) {
    warnings.push({
      aspect: 'platform',
      message: platform.platform
        ? `未识别的 CAD 平台 "${platform.platform}"，按通用 AutoLISP 兼容能力输出`
        : '未提供 CAD 平台信息，按通用 AutoLISP 兼容能力输出',
      source: platform.source,
    });
  }

  const units = buildUnits(snapshot, missing, warnings);
  const scale = buildScale(snapshot, missing);
  const ucs = buildUcs(snapshot, missing);
  const layers = buildLayers(snapshot, missing);
  const textStyles = buildTextStyles(snapshot, missing);
  const dimStyles = buildDimStyles(snapshot, missing);
  const dynamicBlocks = buildDynamicBlocks(snapshot, missing, warnings);
  const standards = buildStandardsCoverage(params.standards, params.standardsSource, missing);

  const adaptations = [
    { aspect: 'units', status: units.status, value: units, source: units.source },
    { aspect: 'scale', status: scale.status, value: scale, source: scale.source },
    { aspect: 'ucs', status: ucs.status, value: ucs, source: ucs.source },
    { aspect: 'layers', status: layers.count > 0 ? 'ok' : 'missing', count: layers.count, source: layers.source },
    { aspect: 'textstyles', status: textStyles.length > 0 ? 'ok' : 'missing', count: textStyles.length, source: 'CAD:STYLE' },
    { aspect: 'dimstyles', status: dimStyles.length > 0 ? 'ok' : 'missing', count: dimStyles.length, source: 'CAD:DIMSTYLE' },
    { aspect: 'dynamic_blocks', status: dynamicBlocks.length > 0 ? 'ok' : 'none', count: dynamicBlocks.length, source: 'CAD:INSERT:GetDynamicBlockProperties' },
    {
      aspect: 'standards',
      status: standards.loaded ? (standards.missing_categories.length === 0 ? 'ok' : 'partial') : 'missing',
      source: standards.source,
      missing_categories: standards.missing_categories,
    },
  ];

  return {
    platform,
    capabilities: platform.capabilities,
    platform_notes: platform.notes,
    standards,
    spec: {
      units,
      scale,
      coordinate_system: {
        entity_coordinates: ucs.entity_coordinates,
        ucs: ucs.ucs,
        status: ucs.status,
        source: ucs.source,
      },
      layers: {
        count: layers.count,
        names: layers.names,
        items: layers.items,
        source: layers.source,
      },
      textstyles: textStyles,
      dimstyles: dimStyles,
      dynamic_blocks: dynamicBlocks,
    },
    adaptations,
    missing,
    warnings,
  };
}
