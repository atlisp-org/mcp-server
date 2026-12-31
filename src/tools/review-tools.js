// =============================================================================
// review-tools.js — 施工图深度审查快照（只读）
//
// 一次读取当前图纸的审图所需事实：图框/图签、图层、各类型实体计数、标注、
// 文字、块参照和部分几何长度。它不判断规范、不修改图纸；规则在 agent 的
// construction-depth 模块里执行。
// =============================================================================

export const tools = [
  {
    name: 'drawing_audit_snapshot',
    description:
      '只读采集当前图纸的施工图深度审查快照：图框/图签、图层、实体类型计数、尺寸标注、文字（含 x/y 坐标）、表格（ACAD_TABLE 单元格）、块参照（含属性明细）、闭合多段线面积/bbox 和 LINE/CIRCLE/ARC 几何值。用于「施工图深度检查/出图前检查/有没有漏标/图面完整性审查/门窗表数量核对/文字表格回退识别」等只读审查，不修改图纸。',
    inputSchema: {
      type: 'object',
      properties: {
        maxDimensions: {
          type: 'number',
          description: '最多返回多少条 DIMENSION 明细，默认 200，范围 1-2000',
        },
        maxTexts: {
          type: 'number',
          description: '最多返回多少条 TEXT/MTEXT/ATTRIB 明细，默认 300，范围 1-1000',
        },
        maxGeometry: {
          type: 'number',
          description: '最多返回多少条 LINE/CIRCLE/ARC 几何值（用于检查标注覆盖率），默认 300，范围 1-2000',
        },
        maxTables: {
          type: 'number',
          description: '最多返回多少个 ACAD_TABLE 明细（含单元格文字），默认 10，范围 1-50',
        },
        maxTableRows: {
          type: 'number',
          description: '每个表格最多读取多少行，默认 50，范围 1-200',
        },
        maxTableCols: {
          type: 'number',
          description: '每个表格最多读取多少列，默认 20，范围 1-100',
        },
        maxInserts: {
          type: 'number',
          description: '最多返回多少个块参照明细（名称/图层/属性），默认 200，范围 1-1000',
        },
        maxPolygons: {
          type: 'number',
          description: '最多返回多少个闭合多段线边界（面积/bbox），默认 100，范围 1-500',
        },
        includeFrames: {
          type: 'boolean',
          description: '是否调用图框识别（list_frames 同源实现）附带图框/图签信息，默认 true',
        },
        platform: {
          type: 'string',
          description: '可选：覆盖 CAD 平台 profile（AutoCAD/ZWCAD/GStarCAD/BricsCAD），用于按平台输出标准适配结果；省略时取当前连接平台',
        },
      },
    },
  },
  {
    name: 'drawing_extract_facts',
    description:
      '按 atlisp.drawing-facts.v1 契约提取当前图纸的确定性识图事实（图框/图签、图层、实体、块属性、文字、表格、尺寸标注、几何/闭合多段线），带 handle/layer/坐标证据，供专业识图/审查/绘图基准使用。只读，不修改图纸。',
    inputSchema: {
      type: 'object',
      properties: {
        maxDimensions: { type: 'number', description: '最多返回标注明细，默认 200，范围 1-2000' },
        maxTexts: { type: 'number', description: '最多返回文字明细，默认 300，范围 1-1000' },
        maxGeometry: { type: 'number', description: '最多返回几何明细，默认 300，范围 1-2000' },
        maxTables: { type: 'number', description: '最多返回表格明细，默认 10，范围 1-50' },
        maxTableRows: { type: 'number', description: '每个表格最多行数，默认 50，范围 1-200' },
        maxTableCols: { type: 'number', description: '每个表格最多列数，默认 20，范围 1-100' },
        maxInserts: { type: 'number', description: '最多返回块参照明细，默认 200，范围 1-1000' },
        maxPolygons: { type: 'number', description: '最多返回闭合多段线，默认 100，范围 1-500' },
        includeFrames: { type: 'boolean', description: '是否附带图框/图签识别，默认 true' },
        platform: { type: 'string', description: '可选：覆盖 CAD 平台 profile（AutoCAD/ZWCAD/GStarCAD/BricsCAD）；省略时取当前连接平台' },
      },
    },
  },
];
