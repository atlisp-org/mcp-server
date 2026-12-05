import { describe, it, expect } from 'vitest';
import {
  resolveApiKeyRole,
  getApiKeyRole,
  safeKeyEqual,
  isAuthConfigured,
  canAccess,
  getToolPermission,
} from '../../src/auth.js';

describe('safeKeyEqual', () => {
  it('returns true for identical strings', () => {
    expect(safeKeyEqual('secret-key', 'secret-key')).toBe(true);
  });

  it('returns false for different strings', () => {
    expect(safeKeyEqual('secret-key', 'secret-KEY')).toBe(false);
  });

  it('returns false for length mismatch without throwing', () => {
    expect(safeKeyEqual('short', 'a-much-longer-key')).toBe(false);
  });

  it('returns false for non-strings', () => {
    expect(safeKeyEqual(null, 'x')).toBe(false);
    expect(safeKeyEqual(undefined, undefined)).toBe(false);
  });
});

describe('resolveApiKeyRole', () => {
  it('returns admin when no auth is configured (backward-compatible local mode)', () => {
    expect(resolveApiKeyRole(null, { apiKey: '', apiKeys: [] })).toBe('admin');
    expect(resolveApiKeyRole('anything', { apiKey: '', apiKeys: [] })).toBe('admin');
  });

  it('returns admin for the legacy single apiKey', () => {
    expect(resolveApiKeyRole('root-key', { apiKey: 'root-key', apiKeys: [] })).toBe('admin');
  });

  it('returns null for a wrong key when auth is configured', () => {
    expect(resolveApiKeyRole('wrong', { apiKey: 'root-key', apiKeys: [] })).toBe(null);
    expect(resolveApiKeyRole(null, { apiKey: 'root-key', apiKeys: [] })).toBe(null);
  });

  it('resolves per-key roles from apiKeys', () => {
    const cfg = { apiKey: '', apiKeys: [{ key: 'k-viewer', role: 'viewer' }, { key: 'k-op' }] };
    expect(resolveApiKeyRole('k-viewer', cfg)).toBe('viewer');
    expect(resolveApiKeyRole('k-op', cfg)).toBe('operator');
    expect(resolveApiKeyRole('nope', cfg)).toBe(null);
  });
});

describe('isAuthConfigured', () => {
  it('detects apiKey and apiKeys', () => {
    expect(isAuthConfigured({ apiKey: '', apiKeys: [] })).toBe(false);
    expect(isAuthConfigured({ apiKey: 'x', apiKeys: [] })).toBe(true);
    expect(isAuthConfigured({ apiKey: '', apiKeys: [{ key: 'x' }] })).toBe(true);
  });
});

describe('getApiKeyRole', () => {
  it('keeps historical semantics: configured but unmatched => viewer', () => {
    expect(getApiKeyRole('nope', { apiKey: 'root', apiKeys: [] })).toBe('viewer');
    expect(getApiKeyRole('root', { apiKey: 'root', apiKeys: [] })).toBe('admin');
    expect(getApiKeyRole(null, { apiKey: '', apiKeys: [] })).toBe('admin');
  });
});

describe('RBAC permissions', () => {
  it('maps tool families to permissions', () => {
    expect(getToolPermission('get_entity')).toBe('read');
    expect(getToolPermission('delete_entity')).toBe('write');
    expect(getToolPermission('batch_delete')).toBe('batch');
  });

  it('viewer cannot access write tools', () => {
    expect(canAccess('viewer', 'get_entity')).toBe(true);
    expect(canAccess('viewer', 'delete_entity')).toBe(false);
  });

  it('admin can access everything', () => {
    expect(canAccess('admin', 'delete_entity')).toBe(true);
  });

  /* 2026-12-05 安全修复：代码执行/进程控制/安装不能因为名字没匹配上就默认只读。 */
  it('viewer/operator 不能执行代码、杀进程、装包', () => {
    for (const tool of ['eval_lisp', 'eval_lisp_with_result', 'at_command', 'cad_kill', 'install_package']) {
      expect(getToolPermission(tool), tool).toBe('admin');
      expect(canAccess('viewer', tool), `viewer ${tool}`).toBe(false);
      expect(canAccess('operator', tool), `operator ${tool}`).toBe(false);
    }
    expect(canAccess('admin', 'eval_lisp')).toBe(true);
  });

  it('未知工具 fail-closed 为 admin', () => {
    expect(getToolPermission('some_future_write_tool')).toBe('admin');
    expect(canAccess('viewer', 'some_future_write_tool')).toBe(false);
  });

  it('operator 仍能做普通绘图/编辑', () => {
    for (const tool of ['draw_circle', 'move_entity', 'save_dwg', 'library_insert']) {
      expect(getToolPermission(tool), tool).toBe('write');
      expect(canAccess('operator', tool), `operator ${tool}`).toBe(true);
      expect(canAccess('viewer', tool), `viewer ${tool}`).toBe(false);
    }
  });

  it('常用只读查询仍对 viewer 开放', () => {
    for (const tool of ['find_text', 'check_drawing_standards', 'task_status', 'lint_project', 'dwg_kb_search']) {
      expect(getToolPermission(tool), tool).toBe('read');
      expect(canAccess('viewer', tool), `viewer ${tool}`).toBe(true);
    }
  });
});
