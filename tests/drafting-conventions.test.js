import { describe, it, expect } from 'vitest';
import {
  insunitsName, insunitsInfo, insunitsCode, convertLength, convertArea,
  parseScaleString, normalizeScale, resolveLayerColor, lineweightToDxf,
} from '../src/handlers/drafting-conventions.js';
import {
  listAvailableStandards, getStandardsByKey,
} from '../src/handlers/standards-readers.js';

describe('drafting-conventions · INSUNITS / 比例 / 图层颜色', () => {
  it('INSUNITS 名称与换算表覆盖常见单位，unitless 不臆造系数', () => {
    expect(insunitsName(4)).toBe('mm');
    expect(insunitsName(6)).toBe('m');
    expect(insunitsInfo(0)).toEqual({ code: 0, name: 'unitless', mm_per_unit: null, known: true });
    expect(insunitsInfo(99)).toEqual({ code: 99, name: '99', mm_per_unit: null, known: false });
    expect(insunitsCode('m')).toBe(6);
    expect(insunitsCode('millimeters')).toBe(4);
    expect(insunitsCode('unknown-unit')).toBeNull();
    expect(convertLength(1, 'm', 'mm')).toBe(1000);
    expect(convertLength(1, 'inches', 'mm')).toBeCloseTo(25.4, 6);
    expect(convertLength(1, 'unitless', 'mm')).toBeNull();
    expect(convertArea(1, 'm', 'mm')).toBe(1000000);
    expect(convertArea(1, 'unitless', 'mm')).toBeNull();
  });

  it('比例解析与图框数字分母标准化，无效返回 null', () => {
    expect(parseScaleString('1:100')).toMatchObject({ numerator: 1, denominator: 100, ratio: 0.01 });
    expect(parseScaleString('bad')).toBeNull();
    expect(parseScaleString('1:0')).toBeNull();
    expect(normalizeScale(100, 'frame:F1')).toEqual({ scale: '1:100', source: 'frame:F1' });
    expect(normalizeScale('2:1', 'spec')).toEqual({ scale: '2:1', source: 'spec' });
    expect(normalizeScale(null, 'x')).toEqual({ scale: null, source: null });
  });

  it('图层颜色/线宽规范化：只认显式可确定值', () => {
    expect(resolveLayerColor(7)).toBe(7);
    expect(resolveLayerColor('red')).toBe(1);
    expect(resolveLayerColor('#00ffff')).toBe(4);
    expect(resolveLayerColor('ByLayer')).toBeNull();
    expect(resolveLayerColor(-1)).toBeNull();
    expect(lineweightToDxf(0.25)).toBe(25);
    expect(lineweightToDxf(0)).toBe(0);
    expect(lineweightToDxf(-1)).toBeNull();
  });
});

describe('standards-readers · 来源回传', () => {
  it('标准列表不臆造版本并带来源文件', () => {
    const list = listAvailableStandards();
    expect(list.length).toBeGreaterThan(0);
    const drafting = list.find((s) => s.key === 'drafting');
    expect(drafting.version).toBe('1.0');
    expect(drafting.source).toEqual({ file: 'drafting.json' });
    const data = getStandardsByKey('drafting');
    expect(data._source).toEqual({ file: 'drafting.json', version: '1.0' });
  });
});
