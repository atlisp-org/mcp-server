import { TOOL_INDUSTRIES, CORE_TOOLS, RARE_TOOLS, RARE_CATEGORIES } from './grouping.js';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 工具 schema 分组懒加载：启动/首次请求只加载当前 profile 需要的分组，
// 完整目录（tools / toolsByName / search_tools）在真正访问时再按需补齐。
// 保留原有同步导出接口，避免破坏插件与既有调用方。
export const TOOL_GROUPS = [
  { name: "cad", file: "cad-tools.js", categories: ["系统"], load: () => import('./cad-tools.js') },
  { name: "package", file: "package-tools.js", categories: ["包与函数"], load: () => import('./package-tools.js') },
  { name: "info", file: "info-tools.js", categories: ["元工具","包与函数","文件"], load: () => import('./info-tools.js') },
  { name: "entity", file: "entity-tools.js", categories: ["系统","选择与属性"], load: () => import('./entity-tools.js') },
  { name: "layer", file: "layer-tools.js", categories: ["图层"], load: () => import('./layer-tools.js') },
  { name: "block", file: "block-tools.js", categories: ["块"], load: () => import('./block-tools.js') },
  { name: "drawing", file: "drawing-tools.js", categories: ["打印","文件"], load: () => import('./drawing-tools.js') },
  { name: "dim-hatch", file: "dim-hatch-tools.js", categories: ["块","文件","标注与填充","视口"], load: () => import('./dim-hatch-tools.js') },
  { name: "ucs-layout", file: "ucs-layout-tools.js", categories: ["坐标系与布局"], load: () => import('./ucs-layout-tools.js') },
  { name: "query-print", file: "query-print-tools.js", categories: ["打印","文件","选择与属性"], load: () => import('./query-print-tools.js') },
  { name: "batch", file: "batch-tools.js", categories: ["修改"], load: () => import('./batch-tools.js') },
  { name: "analysis", file: "analysis-tools.js", categories: ["选择与属性"], load: () => import('./analysis-tools.js') },
  { name: "review", file: "review-tools.js", categories: ["规范标准"], load: () => import('./review-tools.js') },
  { name: "drawing-ai", file: "drawing-ai-tools.js", categories: ["规范标准"], load: () => import('./drawing-ai-tools.js') },
  { name: "xdata", file: "xdata-tools.js", categories: ["扩展数据","文件"], load: () => import('./xdata-tools.js') },
  { name: "sheetset", file: "sheetset-tools.js", categories: ["图纸集"], load: () => import('./sheetset-tools.js') },
  { name: "sheetset-adv", file: "sheetset-adv-tools.js", categories: ["图纸集"], load: () => import('./sheetset-adv-tools.js') },
  { name: "3d", file: "3d-tools.js", categories: ["绘图与3D"], load: () => import('./3d-tools.js') },
  { name: "bim", file: "bim-tools.js", categories: ["BIM"], load: () => import('./bim-tools.js') },
  { name: "style", file: "style-tools.js", categories: ["样式","绘图与3D"], load: () => import('./style-tools.js') },
  { name: "pdf", file: "pdf-tools.js", categories: ["参照与底图","打印","文件"], load: () => import('./pdf-tools.js') },
  { name: "xref", file: "xref-tools.js", categories: ["参照与底图"], load: () => import('./xref-tools.js') },
  { name: "xref-adv", file: "xref-adv-tools.js", categories: ["参照与底图"], load: () => import('./xref-adv-tools.js') },
  { name: "constraint", file: "constraint-tools.js", categories: ["约束"], load: () => import('./constraint-tools.js') },
  { name: "parametric", file: "parametric-tools.js", categories: ["块"], load: () => import('./parametric-tools.js') },
  { name: "plot-adv", file: "plot-adv-tools.js", categories: ["打印"], load: () => import('./plot-adv-tools.js') },
  { name: "trigger", file: "trigger-tools.js", categories: ["高级"], load: () => import('./trigger-tools.js') },
  { name: "repl", file: "repl-tools.js", categories: ["高级"], load: () => import('./repl-tools.js') },
  { name: "stream", file: "stream-tools.js", categories: ["高级"], load: () => import('./stream-tools.js') },
  { name: "webhook", file: "webhook-tools.js", categories: ["高级"], load: () => import('./webhook-tools.js') },
  { name: "external", file: "external-tools.js", categories: ["高级"], load: () => import('./external-tools.js') },
  { name: "sandbox", file: "sandbox-tools.js", categories: ["高级"], load: () => import('./sandbox-tools.js') },
  { name: "audit", file: "audit-tools.js", categories: ["高级"], load: () => import('./audit-tools.js') },
  { name: "pool", file: "pool-tools.js", categories: ["系统"], load: () => import('./pool-tools.js') },
  { name: "draw-primitive", file: "draw-primitive-tools.js", categories: ["绘图与3D"], load: () => import('./draw-primitive-tools.js') },
  { name: "edit", file: "edit-tools.js", categories: ["编辑"], load: () => import('./edit-tools.js') },
  { name: "viewport", file: "viewport-tools.js", categories: ["视口"], load: () => import('./viewport-tools.js') },
  { name: "purge", file: "purge-tools.js", categories: ["清理"], load: () => import('./purge-tools.js') },
  { name: "spatial", file: "spatial-tools.js", categories: ["空间查询","选择与属性"], load: () => import('./spatial-tools.js') },
  { name: "text", file: "text-tools.js", categories: ["文字"], load: () => import('./text-tools.js') },
  { name: "context", file: "context-tools.js", categories: ["Agent上下文"], load: () => import('./context-tools.js') },
  { name: "batch-transaction", file: "batch-transaction-tools.js", categories: ["修改"], load: () => import('./batch-transaction-tools.js') },
  { name: "skill", file: "skill-tools.js", categories: ["高级"], load: () => import('./skill-tools.js') },
  { name: "plugin", file: "plugin-tools.js", categories: ["高级"], load: () => import('./plugin-tools.js') },
  { name: "lint", file: "lint-tools.js", categories: ["高级"], load: () => import('./lint-tools.js') },
  { name: "debug", file: "debug-tools.js", categories: ["高级"], load: () => import('./debug-tools.js') },
  { name: "concurrent", file: "concurrent-tools.js", categories: ["修改"], load: () => import('./concurrent-tools.js') },
  { name: "peer", file: "peer-tools.js", categories: ["高级"], load: () => import('./peer-tools.js') },
  { name: "standards", file: "standards-tools.js", categories: ["规范标准"], load: () => import('./standards-tools.js') },
  { name: "frame", file: "frame-tools.js", categories: ["选择与属性"], load: () => import('./frame-tools.js') },
  { name: "dwg-kb", file: "dwg-kb-tools.js", categories: ["图纸知识库"], load: () => import('./dwg-kb-tools.js') },
  { name: "library", file: "library-tools.js", categories: ["块"], load: () => import('./library-tools.js') },
  { name: "pattern", file: "pattern-tools.js", categories: ["标注与填充"], load: () => import('./pattern-tools.js') },
  { name: "task", file: "task-tools.js", categories: ["任务"], load: () => import('./task-tools.js') },
];

const READ_ONLY_TOOLS = new Set([
  'get_cad_info', 'get_platform_info', 'get_system_status',
  'list_packages', 'search_packages', 'get_function_usage', 'list_symbols',
  'get_entity', 'select_entities', 'get_blocks', 'get_block_attributes',
  'get_dimension', 'get_xdata', 'get_all_entity_xdata', 'list_xdata_apps', 'search_by_xdata',
  'list_prompts', 'get_prompt', 'import_funlib',
  'list_named_views', 'list_ucs', 'get_current_ucs', 'list_layouts', 'get_current_layout',
  'list_groups', 'get_group_entities', 'measure_distance', 'measure_area',
  'get_entity_info', 'get_bounding_box',
  'list_text_styles', 'list_dimension_styles', 'list_linetypes',
  'list_mleader_styles',
  'list_attached_pdfs', 'get_pdf_info',
  'list_xrefs', 'xref_notifications',
  'list_constraints',
  'get_dynamic_block_properties', 'get_block_parameters',
  'list_visibility_states',
  'list_sheet_sets', 'list_sheets', 'list_subsets', 'get_sheet_set_property',
  'sheet_list_views', 'sheet_set_compare',
  'list_page_setups',
  'list_data_sources',
  'external_db_query',
  'list_tools_by_category', 'search_tools', 'get_tool_info',
  'list_tools_by_industry', 'list_tools_by_priority',
  'get_system_variable',
  'audit_log_query', 'audit_log_stats',
  'cad_pool_list', 'cad_pool_stats', 'cad_pool_health',
  'get_3d_solid_info',
  'library_search', 'library_categories', 'library_info', 'library_audit', 'pattern_search',
  'watch_list', 'webhook_list', 'webhook_log',
  'lisp_repl_list', 'lisp_repl_history',
  'agent_list_context', 'agent_get_context',
  'find_entities_near_point', 'find_entities_in_window',
  'find_entities_crossing', 'find_entities_intersecting',
  'find_entities_in_polygon',
  'find_text',
  'stream_entities', 'stream_text', 'stream_block_refs',
  'skill_search', 'skill_list_installed', 'skill_list_categories',
  'plugin_list',
  'analyze_lisp_code',
  'format_lisp_code',
  'list_lint_rules',
  'lint_project',
  'debug_get_state',
  'check_drawing_standards', 'list_standards', 'load_standards', 'compare_standards',
  'check_layer_naming', 'check_color_conformity', 'check_linetype_conformity',
  'check_lineweight_conformity', 'check_text_style_conformity', 'check_dim_style_conformity',
  'check_file_naming', 'generate_compliance_report',
  // 图框识别：只读查询（扫多段线 + 算尺寸，不改图）
  'list_frames',
  // 重复实体查询 / 施工图深度审查快照：只读扫描，不改图
  'cad_duplicates', 'drawing_audit_snapshot', 'drawing_extract_facts',
  // AI 识图/绘图闭环 + 证据驱动审查（P0-A / P0-C）：校验/验收/差异/规则审查均只读
  'design_spec_validate', 'drawing_verify', 'drawing_diff', 'drawing_check_rules', 'drawing_annotation_plan',
  // IFC 文件质量审查 / BIM 碰撞粗检：只读
  'bim_ifc_audit', 'bim_clash',
  // 图纸知识库（atlisp-dwg-kb）：HTTP 只读查询，不碰 CAD
  'dwg_kb_health', 'dwg_kb_stats', 'dwg_kb_search', 'dwg_kb_query',
  'dwg_kb_list_drawings', 'dwg_kb_projects', 'dwg_kb_layers', 'dwg_kb_blocks',
  'dwg_kb_review_queue', 'dwg_kb_drawing_history', 'dwg_kb_cross_ref',
  // 图层反查 / 异步任务 / 项目概览 / 跨专业全景（只读；verify+render 会落盘，故不算 readOnly）
  'dwg_kb_layer_drawings', 'dwg_kb_job', 'dwg_kb_project_overview',
  'dwg_kb_cross_ref_graph',
  // 长任务查询：只读，不碰 CAD
  'task_status', 'task_result', 'task_list',
]);

const DEPRECATED_TOOLS = new Set([
  'plot_to_pdf',
  'save_pdf_layout',
]);

const EXTRA_DESTRUCTIVE = new Set([
  'overkill', 'batch_explode', 'explode_block', 'explode_text',
  'boolean_union', 'boolean_subtract', 'boolean_intersect', 'slice_solid',
  'batch_mirror', 'batch_rename', 'batch_offset', 'batch_rotate', 'batch_scale',
  'batch_set_color', 'batch_set_linetype', 'stretch',
]);

const DESTRUCTIVE_TOOLS = new Set([
  ...EXTRA_DESTRUCTIVE,
  'delete_entity', 'delete_group', 'delete_layer', 'delete_layout', 'delete_ucs',
  'delete_sheet', 'delete_xdata', 'detach_pdf', 'detach_xref', 'remove_hyperlink',
  'purge_all', 'purge_blocks', 'purge_layers', 'purge_styles', 'purge_registered_apps',
  'layer_merge', 'batch_delete', 'batch_rename', 'explode_block', 'explode_text',
  'apply_standards_template',
  /* 代码执行/进程控制：对客户端确认来说是不可逆高风险操作。 */
  'eval_lisp', 'eval_lisp_with_result', 'at_command', 'cad_kill',
]);

const IDEMPOTENT_WRITE_TOOLS = new Set([
  'set_system_variable', 'set_current_layer', 'save_dwg',
  'init_atlisp', 'install_atlisp', 'open_cad', 'connect_cad', 'bring_to_front',
  'cad_pool_connect', 'cad_pool_disconnect', 'cad_pool_switch',
  'agent_set_context', 'agent_delete_context', 'agent_clear_context',
  'set_page_setup', 'create_page_setup',
  // 历史图渲染：重复渲染同一张图产出同名文件，幂等
  'dwg_kb_render_drawing',
]);

const OPEN_WORLD_TOOLS = new Set([
  'install_atlisp', 'init_atlisp', 'install_package', 'import_funlib',
  'skill_install', 'skill_search', 'skill_list_categories',
  'webhook_register', 'webhook_remove',
  'external_db_query', 'import_external_data', 'export_to_external',
  'import_dxf', 'import_dgn', 'import_page_setup',
  'load_linetype',
]);

function getToolCategory(name) {
  const n = name;
  // 连接池/会话实例绑定属于核心连接能力：默认 standard 档必须可见，
  // 否则「链接 ZWCAD2026 / 切换 CAD」在一般对话里会调不到 cad_pool_discover
  // （memory c20c990c，2026-12-14 07:40）。
  if (/^(cad_pool_|session_)/.test(n)) return '系统';
  // 图纸知识库单独成类：它是跨文件的历史库查询，与当前图纸的 CAD 操作不是一回事
  if (/^dwg_kb_/.test(n)) return '图纸知识库';
  if (/^bim_/.test(n)) return 'BIM';
  // 长任务：提交/查询/取消，属于基础能力，各档位都可见
  if (/^task_/.test(n)) return '任务';
  if (/^(draw_|create_3d_|create_box|create_cone|create_cylinder|create_sphere|create_torus|create_wedge|extrude_|revolve_|boolean_|slice_solid|thicken_|offset_surface|create_loft_|create_region|create_cloud_line|convert_to_cloud_line|get_3d_solid_info|create_mesh)/.test(n)) return '绘图与3D';
  if (/^(move_entity|copy_entity|rotate_entity|scale_entity|mirror_entity|offset_entity|array_)/.test(n)) return '修改';
  if (/^batch_(?!get_block_attr|set_block_attr|plot_wizard|attach_pdfs)/.test(n)) return '修改';
  if (/^(trim_|extend_|fillet|chamfer|break_|join_|stretch)/.test(n)) return '编辑';
  if (/^(create_layer|delete_layer|set_layer|set_current_layer|layer_)/.test(n)) return '图层';
  if (/^(create_block|insert_block|explode_block|get_block(?!_param)|set_block(?!_param)|batch_get_block_attr|batch_set_block_attr)/.test(n)) return '块';
  if (/^(get_block_parameters|set_block_parameter)/.test(n)) return '块';
  if (/^(create_dim(?!ension_style)|get_dim|list_dim(?!ension_styles)|set_dim(?!style)|create_hatch|set_hatch)/.test(n)) return '标注与填充';
  if (/^(create_ucs|set_ucs|delete_ucs|list_ucs|get_current_ucs|create_layout|delete_layout|rename_layout|set_layout|list_layouts|get_current_layout)/.test(n)) return '坐标系与布局';
  if (/^(create_viewport|set_viewport|lock_viewport|unlock_viewport|maximize_viewport|minimize_viewport|create_polygonal_viewport|zoom_|create_named_view|restore_named_view|list_named_views)/.test(n)) return '视口';
  if (/^find_text/.test(n)) return '文字';
  if (/^cad_duplicates/.test(n)) return '选择与属性';
  if (/^drawing_(audit_|extract_facts|verify|diff|check_rules|annotation_plan)/.test(n)) return '规范标准';
  if (/^design_spec_/.test(n)) return '规范标准';
  if (/^find_/.test(n)) return '空间查询';
  if (/^(select_|get_entity|set_entity|delete_entity|get_bounding_box|create_group|delete_group|list_groups|get_group_entities|measure_|send_to_back_entity|bring_above_entity|send_below_entity)/.test(n)) return '选择与属性';
  if (/^(get_dynamic_block_prop|set_dynamic_block_prop|list_visibility|set_visibility)/.test(n)) return '块';
  if (/^(open_dwg|save_dwg|export_(?!to_external)|import_(?!external_data)|close_dwg|publish_(?!sheet_set|layout))/u.test(n)) return '文件';
  if (/^(export_to_external|import_external_data)/.test(n)) return '高级';
  if (/^publish_sheet_set/.test(n)) return '图纸集';
  if (/^publish_layouts/.test(n)) return '打印';
  if (/^(plot_|save_pdf_layout|batch_plot_wizard)/.test(n)) return '打印';
  if (/^(create_page_setup|list_page_setups|set_page_setup|import_page_setup)/.test(n)) return '打印';
  if (/^(get_xdata|set_xdata|delete_xdata|list_xdata_apps|copy_xdata|search_by_xdata|export_xdata_to_file|import_xdata_from_file|get_all_entity_xdata)/.test(n)) return '扩展数据';
  if (/^(create_sheet|open_sheet|list_sheet|add_sheet|delete_sheet|reorder_sheet|create_subset|list_subset|set_sheet)/.test(n)) return '图纸集';
  if (/^(get_sheet_set_prop|sheet_set_publish|sheet_set_transmit|sheet_set_compare|sheet_list_views|sheet_import_layouts)/.test(n)) return '图纸集';
  if (/^(attach_|detach_|reload_|list_attached|get_pdf_info|create_dgn|create_dwf|import_dxf|import_dgn|export_dgn|create_hyper|remove_hyper|batch_attach_pdfs)/.test(n)) return '参照与底图';
  if (/^(attach_xref|detach_xref|reload_xref|unload_xref|list_xrefs|bind_xref|clip_xref|path_xref|xref_)/.test(n)) return '参照与底图';
  if (/^(create_text_style|create_mleader_style|create_linetype|load_linetype|list_text_styles|list_linetypes|list_mleader_styles|create_dimension_style|set_dimstyle_var|list_dimension_styles|set_mleader_style_prop)/.test(n)) return '样式';
  if (/^(purge_|drawing_audit|drawing_recover|overkill)/.test(n)) return '清理';
  if (/^(replace_text|set_text_|justify_|convert_text|explode_text)/.test(n)) return '文字';
  if (/^(eval_lisp|open_cad|connect_cad|get_cad|get_platform|get_system|at_command|new_document|bring_to_front|send_esc|send_enter|cad_kill|install_atlisp|init_atlisp|get_system_status|get_system_variable|set_system_variable)/.test(n)) return '系统';
  if (/^(list_packages|search_packages|install_package|get_function_usage|list_symbols|import_funlib)/.test(n)) return '包与函数';
  if (/^(watch_|lisp_repl|webhook_|sandbox_|audit_|external_db_query|list_data_sources|stream_|analyze_lisp_code|format_lisp_code|list_lint_rules|lint_project)/.test(n)) return '高级';
  if (/^debug_/.test(n)) return '高级';
  if (/^skill_/.test(n)) return '高级';
  if (/^plugin_/.test(n)) return '高级';
  if (/^(check_|apply_|list_|load_|save_|compare_|generate_compliance)/.test(n) && /standards|layer_naming|color_conformity|linetype_conformity|lineweight_conformity|text_style_conformity|dim_style_conformity|file_naming/.test(n)) return '规范标准';
  if (/^(add_geom_constraint|add_dim_constraint|del_constraint|list_constraints)/.test(n)) return '约束';
  // 图框识别属于「图纸结构查询」，归入选择与属性档（该档在 minimal profile 下可见）
  if (n === 'list_frames') return '选择与属性';
  if (/^(list_prompts|get_prompt|search_tools|list_tools_by_category|list_tools_by_industry|list_tools_by_priority|get_tool_info)/.test(n)) return '元工具';
  if (/^(agent_)/.test(n)) return 'Agent上下文';
  if (/^peer_/.test(n)) return '高级';
  if (/^library_/.test(n)) return '块';
  if (/^(pattern_|hatch_with_pattern)/.test(n)) return '标注与填充';
  if (/^generate_compliance_report$/.test(n)) return '规范标准';
  return '其他';
}

function buildUsageFooter(tool, flags) {
  const access = flags.destructive ? '破坏性·不可逆' : (flags.readOnly ? '只读·安全' : '写入');
  const scope = flags.openWorld ? '｜【外部】访问文件/网络' : '';
  return `\n【类别】${flags.category}｜【操作】${access}｜【幂等】${flags.idempotent ? '是' : '否'}${scope}`;
}

/**
 * 由工具描述生成人类友好的 title（MCP 2025-06-18 起工具可带 title 字段）。
 * 取描述首段（第一个句号前），过长截断，解析失败回退为工具名。
 * @param {{name: string, description?: string}} tool
 * @returns {string}
 */
function deriveTitle(tool) {
  const desc = String(tool.description || '').split(/\r?\n/)[0].trim();
  if (!desc) return tool.name;
  let title = desc.split('。')[0].trim();
  if (title === desc) {
    const dotIdx = desc.indexOf('. ');
    if (dotIdx > 0) title = desc.slice(0, dotIdx).trim();
  }
  title = title.replace(/[,，;；:：、]+$/u, '').trim();
  if (!title) return tool.name;
  if (title.length > 64) title = `${title.slice(0, 63).trimEnd()}…`;
  return title;
}

function addAnnotations(tool) {
  const isDeprecated = DEPRECATED_TOOLS.has(tool.name);
  const isPoolTool = tool.name.startsWith('cad_pool_') || tool.name === 'session_pin_instance' || tool.name === 'session_unpin_instance';
  const schema = { ...(tool.inputSchema || {}) };
  if (!isPoolTool && schema.properties) {
    schema.properties = {
      ...schema.properties,
      instance: { type: 'string', description: '目标 CAD 实例 key（可选，默认活动实例）。如 "autocad", "zwcad"', optional: true },
    };
  }
  const flags = {
    readOnly: READ_ONLY_TOOLS.has(tool.name),
    destructive: DESTRUCTIVE_TOOLS.has(tool.name),
    idempotent: READ_ONLY_TOOLS.has(tool.name) || IDEMPOTENT_WRITE_TOOLS.has(tool.name),
    openWorld: OPEN_WORLD_TOOLS.has(tool.name),
    category: getToolCategory(tool.name),
    industry: TOOL_INDUSTRIES[tool.name] || ['通用'],
    priority: getToolPriority(tool.name),
  };
  return {
    ...tool,
    description: `${tool.description || ''}${buildUsageFooter(tool, flags)}`,
    inputSchema: schema,
    title: tool.title || deriveTitle(tool),
    ...(isDeprecated ? { deprecated: true, title: `${tool.name} (deprecated)` } : {}),
    annotations: {
      readOnlyHint: flags.readOnly,
      destructiveHint: flags.destructive,
      idempotentHint: flags.idempotent,
      openWorldHint: flags.openWorld,
      category: flags.category,
      industry: flags.industry,
      priority: flags.priority,
      ...(isDeprecated ? { deprecatedReason: 'This tool has been superseded. Check documentation for alternatives.' } : {}),
    },
  };
}

function getToolPriority(name) {
  if (CORE_TOOLS.has(name)) return 'core';
  if (RARE_TOOLS.has(name) || RARE_CATEGORIES.has(getToolCategory(name))) return 'rare';
  return 'common';
}

export { READ_ONLY_TOOLS, DESTRUCTIVE_TOOLS };

const require = createRequire(import.meta.url);
const _moduleDir = path.dirname(fileURLToPath(import.meta.url));
// 源码在 src/tools；打包后在 dist（copy-assets 会把 tools 目录复制到 dist/tools）。
const _toolsSubdir = path.basename(_moduleDir) === 'tools' ? '' : 'tools/';

const _groupCache = new Map();
const _groupLoading = new Map();
const _builtinToolNames = new Set();
const _tools = [];
const _toolsByName = new Map();

function annotateGroupTools(rawTools) {
  const list = (rawTools || []).map(addAnnotations);
  for (const t of list) _builtinToolNames.add(t.name);
  return list;
}

function loadGroupSync(group) {
  if (_groupCache.has(group.file)) return _groupCache.get(group.file);
  const mod = require(`./${_toolsSubdir}${group.file}`);
  const list = annotateGroupTools(mod.tools);
  _groupCache.set(group.file, list);
  return list;
}

function loadGroupAsync(group) {
  if (_groupCache.has(group.file)) return Promise.resolve(_groupCache.get(group.file));
  let promise = _groupLoading.get(group.file);
  if (!promise) {
    promise = group.load().then((mod) => {
      if (_groupCache.has(group.file)) return _groupCache.get(group.file);
      const list = annotateGroupTools(mod.tools);
      _groupCache.set(group.file, list);
      _groupLoading.delete(group.file);
      return list;
    }).catch((e) => {
      _groupLoading.delete(group.file);
      throw e;
    });
    _groupLoading.set(group.file, promise);
  }
  return promise;
}

let _toolsBuiltinsLoaded = false;
let _toolsLoadingPromise = null;

function rebuildToolsByName() {
  _toolsByName.clear();
  for (const t of _tools) _toolsByName.set(t.name, t);
}

function hydrateAllSync() {
  if (_toolsBuiltinsLoaded) return;
  for (const group of TOOL_GROUPS) {
    _tools.push(...loadGroupSync(group));
  }
  _toolsBuiltinsLoaded = true;
  rebuildToolsByName();
}

/** 已加载的分组文件名（诊断/启动基线用，不触发额外加载）。 */
export function getLoadedToolGroups() {
  return [..._groupCache.keys()];
}

/** 异步补齐全部工具 schema（search_tools / get_tool_info / full profile 使用）。 */
export async function ensureAllToolsLoaded() {
  if (_toolsBuiltinsLoaded) return tools;
  if (!_toolsLoadingPromise) {
    _toolsLoadingPromise = (async () => {
      const lists = await Promise.all(TOOL_GROUPS.map((group) => loadGroupAsync(group)));
      if (!_toolsBuiltinsLoaded) {
        for (const list of lists) _tools.push(...list);
        _toolsBuiltinsLoaded = true;
      }
      rebuildToolsByName();
      return tools;
    })().finally(() => { _toolsLoadingPromise = null; });
  }
  await _toolsLoadingPromise;
  return tools;
}

// 同步兼容视图：任何既有调用方读取 tools / toolsByName 时按需补齐完整目录。
export const tools = new Proxy(_tools, {
  get(target, prop, receiver) {
    hydrateAllSync();
    return Reflect.get(target, prop, receiver);
  },
  has(target, prop) {
    hydrateAllSync();
    return Reflect.has(target, prop);
  },
  ownKeys(target) {
    hydrateAllSync();
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(target, prop) {
    hydrateAllSync();
    return Reflect.getOwnPropertyDescriptor(target, prop);
  },
  set(target, prop, value, receiver) {
    hydrateAllSync();
    return Reflect.set(target, prop, value, receiver);
  },
});

export const toolsByName = new Proxy(_toolsByName, {
  get(target, prop) {
    hydrateAllSync();
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
  has(target, prop) {
    hydrateAllSync();
    return Reflect.has(target, prop);
  },
  ownKeys(target) {
    hydrateAllSync();
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(target, prop) {
    hydrateAllSync();
    return Reflect.getOwnPropertyDescriptor(target, prop);
  },
});

import config from '../config.js';

// ===================== Token 成本治理：工具暴露档位 =====================
// 416 个工具 schema 全量下发约 425KB（≈102k tokens），对多数任务是纯 token 浪费。
// 默认 standard：兼顾常用编辑能力与 token 成本；full 需要显式开启。
// 档位按 addAnnotations() 写入的 annotations.category 划分（映射见 getToolCategory）：
//
// | 档位       | 工具数(约) | 包含 category                                                                  |
// |------------|-----------|---------------------------------------------------------------------------------|
// | minimal    | 121       | 系统、选择与属性、图层、绘图与3D、空间查询、包与函数、元工具                       |
// | standard   | 304       | minimal + 修改、编辑、块、标注与填充、文字、打印、文件、视口、坐标系与布局、样式、扩展数据、图纸知识库、规范标准、BIM |
// | full       | 416       | 全部（需要显式 --tool-profile full）                                            |
//
// 只影响 tools/list 等发现接口（getVisibleTools / getVisibleToolsAsync）；被过滤的工具仍可通过
// search_tools / list_tools_by_category 检索并直接调用（工具调用校验走完整 toolsByName）。
export const PROFILE_CATEGORIES = {
  minimal: new Set([
    '系统', '选择与属性', '图层', '绘图与3D', '空间查询', '包与函数', '元工具', '任务',
  ]),
  standard: new Set([
    '系统', '选择与属性', '图层', '绘图与3D', '空间查询', '包与函数', '元工具', '任务',
    '修改', '编辑', '块', '标注与填充', '文字', '打印', '文件',
    '视口', '坐标系与布局', '样式', '扩展数据', '图纸知识库', '规范标准', 'BIM',
  ]),
  full: null, // null = 不按 category 过滤
};

/** 未知档位（如 CLI 传入拼写错误）回落到 standard，避免把常用工具全部藏掉。 */
export function normalizeToolProfile(profile) {
  return Object.prototype.hasOwnProperty.call(PROFILE_CATEGORIES, profile) ? profile : 'standard';
}

const _visibleCache = { key: null, result: null };
const _visibleAsyncCache = { key: null, result: null };

function visibleCacheKey(profile, cats) {
  const catsKey = Array.isArray(cats) && cats.length > 0 ? cats.join(',') : '';
  return `${profile}|${catsKey}`;
}

/**
 * 按 config.toolProfile 与 config.toolCategories 过滤后的可见工具（同步兼容接口）。
 * 仅影响 tools/list 等发现接口；工具调用校验仍使用完整 toolsByName。
 * 服务端 tools/list 优先使用 getVisibleToolsAsync() 只加载档位所需分组。
 */
export function getVisibleTools() {
  hydrateAllSync();
  const profile = normalizeToolProfile(config?.toolProfile);
  const cats = config?.toolCategories;
  const key = visibleCacheKey(profile, cats);
  if (_visibleCache.key === key) return _visibleCache.result;
  let result = profile === 'full' ? tools : tools.filter((t) => !t.deprecated);
  const allowedCats = PROFILE_CATEGORIES[profile];
  if (allowedCats) {
    result = result.filter(t => allowedCats.has(t.annotations?.category));
  }
  if (Array.isArray(cats) && cats.length > 0) {
    result = result.filter(t => cats.includes(t.annotations?.category));
  }
  _visibleCache.key = key;
  _visibleCache.result = result;
  return result;
}

/**
 * 按当前 profile 懒加载工具 schema，只导入需要的分组文件。
 * full 才加载全部；minimal/standard 不会触碰档位外的工具 schema。
 */
export async function getVisibleToolsAsync() {
  const profile = normalizeToolProfile(config?.toolProfile);
  const cats = config?.toolCategories;
  const key = visibleCacheKey(profile, cats);
  if (_visibleAsyncCache.key === key && _visibleAsyncCache.result) return _visibleAsyncCache.result;

  const allowedCats = PROFILE_CATEGORIES[profile];
  let result;
  if (!allowedCats) {
    await ensureAllToolsLoaded();
    result = tools;
    if (Array.isArray(cats) && cats.length > 0) {
      result = result.filter(t => cats.includes(t.annotations?.category));
    }
  } else {
    const catsFilter = Array.isArray(cats) && cats.length > 0 ? new Set(cats) : null;
    const neededCats = new Set([...allowedCats].filter((c) => !catsFilter || catsFilter.has(c)));
    const groups = TOOL_GROUPS.filter((g) => g.categories.some((c) => neededCats.has(c)));
    const lists = await Promise.all(groups.map((g) => loadGroupAsync(g)));
    result = lists.flat().filter((t) => !t.deprecated);
    // 插件动态注册的工具不在分组清单里，访问过完整列表后补充进来。
    const customs = _tools.filter((t) => !_builtinToolNames.has(t.name));
    if (customs.length > 0) result = result.concat(customs);
    result = result.filter((t) => allowedCats.has(t.annotations?.category));
    if (catsFilter) result = result.filter((t) => catsFilter.has(t.annotations?.category));
  }
  _visibleAsyncCache.key = key;
  _visibleAsyncCache.result = result;
  return result;
}

// 启动体积日志：延迟到真正加载工具时记录（避免启动时触碰 tools 触发全量同步加载）。
import { log as loggerLog } from '../logger.js';
if (process.env.NODE_ENV !== 'test') {
  const logLoad = () => {
    const visible = getVisibleTools();
    const kb = (bytes) => Math.round(bytes / 1024);
    loggerLog('tools registered', {
      total: tools.length,
      visible: visible.length,
      profile: normalizeToolProfile(config?.toolProfile),
      groups: TOOL_GROUPS.length,
      loadedGroups: _groupCache.size,
      schemaKB: kb(Buffer.byteLength(JSON.stringify(tools))),
      visibleSchemaKB: kb(Buffer.byteLength(JSON.stringify(visible))),
    });
  };
  void logLoad;
}
