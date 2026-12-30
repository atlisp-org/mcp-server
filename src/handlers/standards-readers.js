import { STANDARDS_DIR } from './resource-defs.js';
import { log } from '../logger.js';
import { resolvePlatformProfile, listPlatformProfiles, PLATFORM_PROFILES } from './platform-profiles.js';
import fs from 'fs';
import path from 'path';

// 平台 profile 与规范读取同源导出，供 review/standards 处理器与调用方复用
export { resolvePlatformProfile, listPlatformProfiles, PLATFORM_PROFILES };

/**
 * 规范来源（文件/版本/名称）。规范缺失时 source=null，不臆造版本。
 * @param {object|null} data getStandardsByKey 等返回的规范对象
 */
export function standardsProvenance(data) {
  if (!data || typeof data !== 'object' || data.error) return null;
  const src = data._source && typeof data._source === 'object' ? data._source : null;
  return {
    file: src?.file || null,
    version: src?.version ?? (typeof data.version === 'string' ? data.version : null),
    name: typeof data.name === 'string' ? data.name : null,
  };
}

const standardsCache = new Map();

function loadStandardsFile(filename) {
  const filePath = path.join(STANDARDS_DIR, filename);
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw);
    // 不臆造缺失的版本/名称：只保留文件里真实存在的字段，并在 source 里注明来源文件
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      data._source = { file: filename, version: typeof data.version === 'string' ? data.version : null };
    }
    return data;
  } catch (e) {
    log(`Error loading standards file ${filename}: ${e.message}`);
    return null;
  }
}

function getCachedStandards(key) {
  const entry = standardsCache.get(key);
  if (entry && Date.now() - entry.timestamp < 30000) return entry.data;
  standardsCache.delete(key);
  return null;
}

function setCachedStandards(key, data) {
  standardsCache.set(key, { data, timestamp: Date.now() });
}

export function getDraftingStandards() {
  const cached = getCachedStandards('drafting');
  if (cached) return cached;
  const data = loadStandardsFile('drafting.json');
  if (data) setCachedStandards('drafting', data);
  return data || { error: '制图规范文件加载失败' };
}

export function getCodingStandards() {
  const cached = getCachedStandards('coding');
  if (cached) return cached;
  const data = loadStandardsFile('coding.json');
  if (data) setCachedStandards('coding', data);
  return data || { error: '编码规范文件加载失败' };
}

const INDUSTRY_FILE_MAP = {
  '通用': 'drafting.json',
  '建筑': 'architectural.json',
  '结构': 'structural.json',
  '机械': 'mechanical.json',
  '电气': 'electrical.json',
  '暖通给排水': 'hvac.json',
  '土木道桥': 'civil.json',
  '测绘': 'surveying.json',
  '室内装饰': 'interior.json',
  '景观园林': 'landscape.json'
};

export function getIndustryStandards(industry) {
  const filename = INDUSTRY_FILE_MAP[industry];
  if (!filename) return { error: `未知行业: ${industry}` };
  const cacheKey = `industry:${filename}`;
  const cached = getCachedStandards(cacheKey);
  if (cached) return cached;
  const data = loadStandardsFile(filename);
  if (data) setCachedStandards(cacheKey, data);
  return data || { error: `行业规范文件加载失败: ${industry}` };
}

/**
 * 按规范 key（即 src/standards/<key>.json 的文件名）读取规范。
 * key 只允许来自 listAvailableStandards()（白名单），避免 URI 里传入 ../ 造成路径穿越。
 * 未命中时返回 { error, available } 而不是抛错，便于资源读取直接回传可用列表。
 *
 * @param {string} key 如 drafting / coding / architectural
 * @returns {object} 规范内容，或 { error, available }
 */
export function getStandardsByKey(key) {
  const available = listAvailableStandards().map(s => s.key);
  const normalized = String(key ?? '').trim().toLowerCase();
  if (!normalized) return { error: '缺少规范 key', source: null, available };
  if (!available.includes(normalized)) return { error: `未知规范: ${key}`, source: null, available };

  const cacheKey = `key:${normalized}`;
  const cached = getCachedStandards(cacheKey);
  if (cached) return cached;
  const data = loadStandardsFile(`${normalized}.json`);
  if (data) setCachedStandards(cacheKey, data);
  return data || { error: `规范文件加载失败: ${normalized}`, source: { file: `${normalized}.json`, version: null }, available };
}

export function listAvailableStandards() {
  try {
    const files = fs.readdirSync(STANDARDS_DIR).filter(f => f.endsWith('.json'));
    return files.map(f => {
      const data = loadStandardsFile(f);
      if (!data) return null;
      const key = f.replace('.json', '');
      return {
        key,
        name: data.name || key,
        version: typeof data.version === 'string' ? data.version : null,
        description: data.description || '',
        categories: Object.keys(data.categories || {}),
        source: { file: f }
      };
    }).filter(Boolean);
  } catch (e) {
    log(`listAvailableStandards error: ${e.message}`);
    return [];
  }
}

export function mergeStandards(base, industry) {
  if (!base || base.error) return base;
  if (!industry || industry.error) return base;
  const merged = JSON.parse(JSON.stringify(base));
  for (const [cat, data] of Object.entries(industry.categories || {})) {
    if (!merged.categories[cat]) {
      merged.categories[cat] = data;
    } else if (data.rules) {
      merged.categories[cat].rules = [...(merged.categories[cat].rules || []), ...data.rules];
    }
  }
  return merged;
}
