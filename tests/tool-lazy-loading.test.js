// 工具 schema/分组懒加载：profile 只加载必需分组，同时保留完整同步目录接口。
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../src/config.js';
import {
  tools,
  toolsByName,
  TOOL_GROUPS,
  PROFILE_CATEGORIES,
  getVisibleTools,
  getVisibleToolsAsync,
  getLoadedToolGroups,
  ensureAllToolsLoaded,
} from '../src/tools/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

afterEach(() => {
  config.toolProfile = 'full';
  config.toolCategories = [];
});

describe('工具 schema 分组懒加载', () => {
  it('仅在导入 tools/index 时不会加载任何工具分组', () => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      "process.env.NODE_ENV='test';const m=await import('./src/tools/index.js');process.stdout.write(JSON.stringify({loaded:m.getLoadedToolGroups(),groups:m.TOOL_GROUPS.length}));process.exit(0);"],
      { cwd: ROOT, env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 30000 });
    const data = JSON.parse(out);
    expect(data.groups).toBeGreaterThan(40);
    expect(data.loaded).toEqual([]);
  });

  it('minimal 档异步加载只触碰档位需要的分组', async () => {
    config.toolProfile = 'minimal';
    const visible = await getVisibleToolsAsync();
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.every(t => PROFILE_CATEGORIES.minimal.has(t.annotations?.category))).toBe(true);
    const loaded = getLoadedToolGroups();
    expect(loaded).not.toContain('peer-tools.js');
    expect(loaded).not.toContain('xref-tools.js');
    expect(loaded).not.toContain('sheetset-tools.js');
    expect(loaded).not.toContain('dwg-kb-tools.js');
    expect(loaded).toContain('cad-tools.js');
    expect(loaded.length).toBeLessThan(TOOL_GROUPS.length);
  });

  it('standard 档异步结果与同步结果一致，且不加载档位外分组', async () => {
    config.toolProfile = 'standard';
    const asyncVisible = await getVisibleToolsAsync();
    const loaded = getLoadedToolGroups();
    expect(loaded).not.toContain('peer-tools.js');
    expect(loaded).not.toContain('xref-tools.js');
    expect(loaded).toContain('dwg-kb-tools.js');
    const syncVisible = getVisibleTools();
    expect(asyncVisible.map(t => t.name)).toEqual(syncVisible.map(t => t.name));
  });

  it('full 档加载全部工具并保留 deprecated 兼容项', async () => {
    config.toolProfile = 'full';
    const visible = await getVisibleToolsAsync();
    expect(visible.length).toBe(tools.length);
    expect(visible.some(t => t.deprecated)).toBe(true);
    expect(getLoadedToolGroups().length).toBe(TOOL_GROUPS.length);
  });

  it('分组清单覆盖全部工具且声明的分类与实际注解一致', () => {
    const files = new Set(TOOL_GROUPS.map(g => g.file));
    expect(files.size).toBe(TOOL_GROUPS.length);
    const realCats = new Set(tools.map(t => t.annotations?.category));
    const coveredByGroup = new Set();
    for (const group of TOOL_GROUPS) {
      expect(group.categories.length).toBeGreaterThan(0);
      expect(group.load).toBeTypeOf('function');
      for (const cat of group.categories) {
        expect(realCats.has(cat), `${group.file} 声明了不存在的分类 ${cat}`).toBe(true);
      }
      for (const t of tools) {
        if (group.categories.includes(t.annotations?.category)) coveredByGroup.add(t.name);
      }
    }
    expect(coveredByGroup.size).toBe(tools.length);
  });

  it('同步 tools/toolsByName 仍可按需补齐完整目录（被过滤工具可检索可调用）', async () => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      "process.env.NODE_ENV='test';const c=(await import('./src/config.js')).default;c.toolProfile='minimal';const m=await import('./src/tools/index.js');await m.getVisibleToolsAsync();const before=m.getLoadedToolGroups().length;const all=m.tools;const hasAttach=m.toolsByName.has('attach_xref');process.stdout.write(JSON.stringify({before,totalGroups:m.TOOL_GROUPS.length,after:all.length,hasAttach}));process.exit(0);"],
      { cwd: ROOT, env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 30000 });
    const data = JSON.parse(out);
    expect(data.before).toBeLessThan(data.totalGroups);
    expect(data.after).toBeGreaterThan(400);
    expect(data.hasAttach).toBe(true);
    await ensureAllToolsLoaded();
    expect(toolsByName.has('attach_xref')).toBe(true);
    expect(tools.some(t => t.name === 'attach_xref')).toBe(true);
  });

  it('TOOL_PROFILE 兼容：未知档位回落 standard，toolCategories 叠加生效', async () => {
    config.toolProfile = 'bogus';
    config.toolCategories = ['打印'];
    const visible = await getVisibleToolsAsync();
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.every(t => t.annotations?.category === '打印')).toBe(true);
  });
});
