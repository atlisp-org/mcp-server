import { timingSafeEqual } from 'crypto';

// Role-Based Access Control
const ROLES = {
  admin: { priority: 100, can: ['*'] },
  operator: { priority: 50, can: ['read', 'write', 'export', 'import', 'batch'] },
  viewer: { priority: 10, can: ['read', 'list'] },
};

/* 代码执行/进程控制/安装/远端转发：必须 admin。
 * 这些名字不一定以 create_/set_/delete_ 开头，旧的「未知默认 read」会让
 * viewer 直接执行 eval_lisp 或杀 CAD 进程。这里显式列出，不能省。 */
const ADMIN_ONLY_TOOLS = new Set([
  'eval_lisp', 'eval_lisp_with_result', 'at_command', 'load_lisp', 'run_script',
  'cad_kill', 'install_package', 'install_atlisp', 'init_atlisp',
  'task_submit', 'task_cancel',
  'peer_list', 'peer_scan', 'peer_connect', 'peer_disconnect', 'peer_forward',
  'peer_call_tool', 'peer_cad_info', 'peer_cad_pool', 'peer_stats', 'peer_summary', 'peer_broadcast',
  'skill_install', 'skill_uninstall',
  'webhook_register', 'webhook_remove', 'watch_remove',
  'agent_set_context', 'agent_delete_context', 'agent_clear_context',
  'sandbox_allowlist_add', 'sandbox_allowlist_clear', 'sandbox_validate',
  'dwg_kb_render_drawing', 'dwg_kb_verify_drawing',
]);

// Tool permission mapping: tool name pattern -> required permission
const TOOL_PERMISSIONS = {
  // Read-only tools
  'get_*': 'read',
  'list_*': 'read',
  'search_*': 'read',
  'find_*': 'read',
  'measure_*': 'read',
  'stream_*': 'read',
  'check_*': 'read',
  'lint_*': 'read',
  'analyze_*': 'read',
  'format_lisp_code': 'read',
  'watch_list': 'read',
  'webhook_list': 'read',
  'webhook_log': 'read',
  'plugin_list': 'read',
  'library_search': 'read',
  'library_categories': 'read',
  'library_info': 'read',
  'library_audit': 'read',
  'drawing_audit_snapshot': 'read',
  'drawing_extract_facts': 'read',
  'design_spec_validate': 'read',
  'drawing_verify': 'read',
  'drawing_diff': 'read',
  'drawing_check_rules': 'read',
  'design_spec_apply': 'write',
  'pattern_search': 'read',
  'skill_search': 'read',
  'skill_list_installed': 'read',
  'skill_list_categories': 'read',
  'agent_list_context': 'read',
  'agent_get_context': 'read',
  'load_standards': 'read',
  'cad_pool_list': 'read',
  'cad_pool_stats': 'read',
  'cad_pool_health': 'read',
  'task_status': 'read',
  'task_result': 'read',
  'task_list': 'read',
  'dwg_kb_health': 'read',
  'dwg_kb_stats': 'read',
  'dwg_kb_search': 'read',
  'dwg_kb_query': 'read',
  'dwg_kb_list_drawings': 'read',
  'dwg_kb_projects': 'read',
  'dwg_kb_layers': 'read',
  'dwg_kb_blocks': 'read',
  'dwg_kb_review_queue': 'read',
  'dwg_kb_drawing_history': 'read',
  'dwg_kb_cross_ref': 'read',
  'dwg_kb_layer_drawings': 'read',
  'dwg_kb_job': 'read',
  'dwg_kb_project_overview': 'read',
  'dwg_kb_cross_ref_graph': 'read',

  // Write tools
  'create_*': 'write',
  'draw_*': 'write',
  'hatch_*': 'write',
  'set_*': 'write',
  'delete_*': 'write',
  'add_*': 'write',
  'insert_*': 'write',
  'explode_*': 'write',
  'attach_*': 'write',
  'detach_*': 'write',
  'reload_*': 'write',
  'bind_*': 'write',
  'clip_*': 'write',
  'path_*': 'write',
  'move_*': 'write',
  'copy_*': 'write',
  'rotate_*': 'write',
  'scale_*': 'write',
  'mirror_*': 'write',
  'offset_*': 'write',
  'array_*': 'write',
  'trim_*': 'write',
  'extend_*': 'write',
  'fillet*': 'write',
  'chamfer*': 'write',
  'break_*': 'write',
  'join_*': 'write',
  'stretch*': 'write',
  'purge_*': 'write',
  'layer_*': 'write',
  'rename_*': 'write',
  'reorder_*': 'write',
  'replace_*': 'write',
  'justify_*': 'write',
  'convert_*': 'write',
  'apply_*': 'write',
  'save_*': 'write',
  'open_dwg': 'write',
  'close_dwg': 'write',
  'open_cad': 'write',
  'connect_cad': 'write',
  'bring_to_front': 'write',
  'publish_*': 'write',
  'plot_*': 'write',
  'library_insert': 'write',
  'load_linetype': 'write',
  'batch_*': 'batch',
  // Export/Import
  'export_*': 'export',
  'import_*': 'import',
  // Admin
  'config_*': 'admin',
  'webhook_*': 'admin',
  'watch_remove': 'admin',
};

export function getRolePriority(role) {
  return ROLES[role]?.priority || 0;
}

// 常量时间字符串比较，避免 API Key 校验被时序侧信道探测
export function safeKeyEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  try {
    return timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

/**
 * 统一的鉴权解析：返回角色字符串，未通过返回 null。
 * - 未配置任何 key（apiKey 为空且 apiKeys 为空）→ 'admin'（向后兼容的本地开放模式）
 * - key 匹配 apiKey → 'admin'
 * - key 匹配 apiKeys 中的某项 → 该项的 role（默认 operator）
 * - 其余 → null
 */
export function resolveApiKeyRole(apiKey, cfg = {}) {
  if (apiKey) {
    if (cfg.apiKey && safeKeyEqual(apiKey, cfg.apiKey)) return 'admin';
    if (Array.isArray(cfg.apiKeys)) {
      for (const k of cfg.apiKeys) {
        if (k && safeKeyEqual(apiKey, k.key)) return k.role || 'operator';
      }
    }
  }
  if (!cfg.apiKey && (!cfg.apiKeys || cfg.apiKeys.length === 0)) return 'admin';
  return null;
}

export function isAuthConfigured(cfg = {}) {
  return Boolean(cfg.apiKey) || (Array.isArray(cfg.apiKeys) && cfg.apiKeys.length > 0);
}

export function getToolPermission(toolName) {
  if (ADMIN_ONLY_TOOLS.has(toolName)) return 'admin';
  // Exact match first
  for (const [pattern, perm] of Object.entries(TOOL_PERMISSIONS)) {
    if (pattern.endsWith('*')) {
      const prefix = pattern.slice(0, -1);
      if (toolName.startsWith(prefix)) return perm;
    } else if (pattern === toolName) {
      return perm;
    }
  }
  /* 未知工具 fail-closed 为 admin：新增写工具忘了登记也不能把执行能力当只读放出去。 */
  return 'admin';
}

export function canAccess(role, toolName) {
  const roleDef = ROLES[role];
  if (!roleDef) return false;
  if (roleDef.can.includes('*')) return true;
  const required = getToolPermission(toolName);
  return roleDef.can.includes(required);
}

export function getRole(name) {
  return ROLES[name] || ROLES.viewer;
}

export function getApiKeyRole(apiKey, config) {
  const role = resolveApiKeyRole(apiKey, config);
  if (role) return role;
  // 鉴权未配置 → 'admin'（本地开放），由 resolveApiKeyRole 已覆盖；
  // 配置了但 key 不匹配 → 'viewer'（保持历史返回值语义）
  if (!isAuthConfigured(config)) return 'admin';
  return 'viewer';
}

export { ROLES };
