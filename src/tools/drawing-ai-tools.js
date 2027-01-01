// =============================================================================
// drawing-ai-tools.js — AI 专业识图/绘图闭环 + 证据驱动审查（P0-A / P0-C）
//
// 契约：atlisp.design-spec.v1 / atlisp.drawing-facts.v1（packages/docs/schemas）。
// 工具分工：
//   design_spec_validate  纯 JS 校验 Spec（不连 CAD）
//   design_spec_apply     Spec → 确定性执行计划（默认 dryRun；基础图元与墙/轴网/门窗/房间/柱梁板/图框适配器可执行）
//   drawing_verify        对 facts 做确定性验收 checks（只读）
//   drawing_diff          两个 facts 的差异对比（纯 JS）
//   drawing_check_rules   确定性基础规则 + 可选 CAD 内 at-validate（只读）
// =============================================================================

const SNAPSHOT_OPTION_PROPS = {
  maxTexts: { type: 'number', description: '最多返回文字明细，默认 300，范围 1-1000（自动提取 facts 时生效）' },
  maxInserts: { type: 'number', description: '最多返回块参照明细，默认 200，范围 1-1000（自动提取 facts 时生效）' },
  maxPolygons: { type: 'number', description: '最多返回闭合多段线，默认 100，范围 1-500（自动提取 facts 时生效）' },
  maxGeometry: { type: 'number', description: '最多返回几何明细，默认 300，范围 1-2000（自动提取 facts 时生效）' },
  includeFrames: { type: 'boolean', description: '是否附带图框/图签识别，默认 true（自动提取 facts 时生效）' },
};

export const tools = [
  {
    name: 'design_spec_validate',
    description:
      '纯 JS 校验 atlisp.design-spec.v1 专业绘图中间规格：必填字段、枚举（mode/sheet.orientation/operations.op）、类型、图层引用、element id 唯一、constraints target 是否存在、checks kind 是否受支持；返回 {valid, errors, warnings}（errors 为阻断项，warnings 为图层引用/未知检查类型提示）。用于调用 design_spec_apply 前检查 cad-designer 产出的 Spec；不连接 CAD、不修改图纸。',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: '待校验的 atlisp.design-spec.v1 对象（JSON 对象，不是字符串）' },
      },
      required: ['spec'],
    },
  },
  {
    name: 'design_spec_apply',
    description:
      '按 atlisp.design-spec.v1 生成确定性执行计划并可选执行：默认 dryRun=true，只校验 Spec 并输出每个元素/图层的 LISP 片段、执行器、建议包函数与检查步骤，不修改图纸；仅当显式传 dryRun=false 时才通过 entmake 执行基础图元（line/circle/lwpolyline/text/point）及墙/轴网/门窗洞口/房间/柱梁板/图框专业对象适配器（优先块插入、缺失回退几何），执行结果含 handle/bbox 证据，任一步失败自动回滚本次新建实体与图层；不支持的类型仍返回带原因/建议的 unsupported；不会自由生成或执行 LLM 代码，失败返回结构化错误。',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: '待执行的 atlisp.design-spec.v1 对象（JSON 对象）' },
        dryRun: { type: 'boolean', description: '是否只生成计划不执行；默认 true，只有显式 false 才修改图纸' },
      },
      required: ['spec'],
    },
  },
  {
    name: 'drawing_verify',
    description:
      '确定性图纸验收（只读，不修改图纸）：按 checks 逐项校验当前图纸或传入的 atlisp.drawing-facts.v1 facts，支持 entity_count（按类型/图层计数与 min/max/count）、layer_present、text_present、element_exists、bbox_inside（相对 container 或图框 bbox）、rule_set（基础规则），以及语义复核与证据覆盖检查（不依赖视觉提供方）：review_items（校验 facts.review_items 数量不超过 max，默认 0；可选 severity/kinds 过滤；旧版 facts 无 review_items 时回退 issues）、evidence_coverage（校验语义对象 rooms/doors/windows/grids 的 provenance 或 handle/source_handles 覆盖率不低于 minCoverage，默认 1；旧对象仅有 handle 也计入并标注 legacy_handle_only）、confidence_min（校验语义对象最低 confidence 不低于阈值，默认 0.7；缺失/非法 confidence 默认判失败，可用 allowMissing 放宽缺失项；支持 types 限定 frames/elevations 等集合）；screenshot 视觉检查通过可注入的视觉提供方（visualProvider/screenshotProvider，含 inspect(ctx)/analyze(ctx)/check(ctx)）执行，未提供时结构化降级为 unsupported，视觉结论仅作 advisory 不覆盖确定性检查。返回每项 pass/fail/evidence/suggestion 与总体 ok；用于绘图/改图后的自动化验证闭环。',
    inputSchema: {
      type: 'object',
      properties: {
        checks: {
          type: 'array',
          description: '检查项数组，每项 {id?, kind, params, required?}；kind 支持 entity_count/layer_present/text_present/element_exists/bbox_inside/rule_set/screenshot/review_items/evidence_coverage/confidence_min。语义检查 params：review_items {max? 默认0, severity? info|warning|error|critical, kinds?[], maxCount?/limit?}；evidence_coverage {minCoverage? 默认1(0~1), types? 默认 rooms/doors/windows/grids，可含 frames/elevations, min_coverage?}；confidence_min {minConfidence? 默认0.7(0~1), types?, allowMissing? 默认false, min?/threshold?}',
          items: { type: 'object', description: '检查项对象 {id?, kind, params?, required?}；语义复核项详见 checks.description' },
        },
        facts: { type: 'object', description: '可选 atlisp.drawing-facts.v1 对象；省略时自动调用 drawing_extract_facts 读取当前图纸' },
        visualProvider: { type: 'object', description: '可选视觉提供方（函数或 {name?, inspect/analyze/check} 对象），用于 screenshot 检查；缺省时截图检查降级 unsupported' },
        ...SNAPSHOT_OPTION_PROPS,
      },
      required: ['checks'],
    },
  },
  {
    name: 'drawing_diff',
    description:
      '纯 JS 比较两个 atlisp.drawing-facts.v1 对象，输出 summary/layers/entities/texts/blocks/issues 的 added/removed/changed 统计与示例，并增强语义差异：文本/属性/几何增删改与移动清单（attributes/geometry/moved）、句柄重排按语义签名回退匹配、默认忽略视口与匿名块噪声、blacklist 残留关键词扫描（命中 to 的文本/属性/块/图层）及样例上限 maxSamples（默认 20）。用于图纸版本对比、改图前后差异核对、基准回归；不连接 CAD、不修改图纸。',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'object', description: '基准/旧版 atlisp.drawing-facts.v1 对象（JSON 对象）' },
        to: { type: 'object', description: '对比/新版 atlisp.drawing-facts.v1 对象（JSON 对象）' },
        maxSamples: { type: 'number', description: '每类 added/removed/changed/moved 与 blacklist 命中返回的样例上限，默认 20，范围 1-100' },
        blacklist: {
          type: 'array',
          description: '残留扫描关键词清单（如旧图号/待定/临时），对 to 的文本内容、块/属性/图层名做大小写不敏感扫描；支持 /正则/ 形式，返回 blacklist.hits 与按词计数',
          items: { type: 'string', description: '关键词或 /正则/' },
        },
        ignoreNoise: { type: 'boolean', description: '是否忽略视口（VIEWPORT）与匿名块（*开头/A$C 开头）噪声，默认 true；传 false 可保留全部实体比较' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'drawing_check_rules',
    description:
      '确定性规则审查入口（只读）：优先复用传入的 atlisp.drawing-facts.v1，未传则自动调用 drawing_extract_facts 读取当前图；在 JS 内执行基础规则 text-height-min、text-height-max、allowed-layers、lineweight（有数据时）、closed-polygon，以及专业规则 boundary-closed（闭合缺口）、bbox-overlap（重叠）、out-of-bounds（越界）、opening-owner（洞口归属）、pipe-connectivity（管线连通）、annotation-duplicate/annotation-missing（标注重复/漏标）、table-consistency（图表一致性），以及 annotation-collision（文字重叠避让）、dimension-chain（尺寸链）、axis-number（轴号连续性）、room-area（房间名/面积一致性）、opening-number（门窗编号缺失/重复）、elevation-annotation（标高格式/冲突）、schedule-completeness（材料表/门窗表/设备表完整性）、titleblock-fields（图签字段）、drawing-catalog（图纸目录）、viewport-layout（布局视口/锁定），以及几何质量门控规则 text-overlap（文字包围盒重叠/压字，按字高/内容估算并支持 bbox/对齐/旋转，阈值 overlapThreshold 默认 0.18）、text-line-collision（线段穿文字框/压线，默认忽略 DEFPOINTS/GRID/FRAME/TITLE 图层，可用 ignoreLayers 覆盖）、bbox-out-of-frame（对象 bbox 相对 frames[].bbox 越界，容差 frameTolerance 默认 0）、text-residue-blacklist（TEXT/MTEXT/ATTRIB 与块属性命中残留关键词，默认 AI/生成器词表，可用 blacklist 自定义）、unresolved-image（图片/外部参照断链），缺少对应数据时结构化 skipped；可选调用 CAD 内 at-validate 治理规则（包未加载时结构化降级，不抛异常）。每条 issue 含 rule_id/severity/evidence/suggestion，输出 summary，用于出图前自检/合规初筛；结果标注自检，不替代专业审查。',
    inputSchema: {
      type: 'object',
      properties: {
        facts: { type: 'object', description: '可选 atlisp.drawing-facts.v1 对象；省略时自动调用 drawing_extract_facts 读取当前图纸' },
        profile: { type: 'string', description: '专业/规则包标识（如 arch），用于标注与透传 at-validate' },
        rules: {
          type: 'array',
          description: '只执行指定的规则 id 列表（如 ["text-height-min","boundary-closed","bbox-overlap","out-of-bounds","opening-owner","pipe-connectivity","annotation-duplicate","annotation-missing","table-consistency"]）；省略则执行全部内置规则',
          items: { type: 'string', description: '基础规则 id' },
        },
        minTextHeight: { type: 'number', description: '文字高度下限（text-height-min）；mm 单位默认 2.5，其它单位不设则跳过' },
        maxTextHeight: { type: 'number', description: '文字高度上限（text-height-max）；不设则跳过该规则' },
        allowedLayers: {
          type: 'array',
          description: '允许的图层名清单（allowed-layers 规则）；不设则跳过该规则',
          items: { type: 'string', description: '允许的图层名' },
        },
        minLineweight: { type: 'number', description: '最小线宽（lineweight 规则）；需 facts.entities 含 lineweight 数据' },
        maxLineweight: { type: 'number', description: '最大线宽（lineweight 规则）；需 facts.entities 含 lineweight 数据' },
        closureTolerance: { type: 'number', description: '闭合边界首尾缺口容差（boundary-closed，默认 0.001）' },
        minOverlapRatio: { type: 'number', description: '重叠面积占较小对象比例阈值（bbox-overlap，默认 0.01）' },
        bounds: { type: 'array', description: '越界检查边界 [x1,y1,x2,y2]（out-of-bounds；省略时取首个图框 bbox）', items: { type: 'number' } },
        boundsTolerance: { type: 'number', description: '越界容差（out-of-bounds，默认 0）' },
        openingTolerance: { type: 'number', description: '洞口归属房间的边界容差（opening-owner，默认 1）' },
        pipeTolerance: { type: 'number', description: '管线端点连通容差（pipe-connectivity，默认 1）' },
        annotationTolerance: { type: 'number', description: '重复标注/标高等位置容差（annotation-duplicate/elevation-annotation，默认 0.5）' },
        annotationOverlapRatio: { type: 'number', description: '文字包围盒重叠比例阈值（annotation-collision，默认 0.05）' },
        roomAreaTolerance: { type: 'number', description: '房间面积标注容差（m²，room-area；默认取 5% 或 0.2 较大值）' },
        dimensionTolerance: { type: 'number', description: '尺寸链重复线段容差（dimension-chain，默认 0.5）' },
        axisTolerance: { type: 'number', description: '轴号坐标重叠容差（axis-number，默认 0.5）' },
        titleblockRequiredFields: {
          type: 'array',
          description: '图签必填字段 key 列表（titleblock-fields，默认 number/title/scale/date/designer/checker）',
          items: { type: 'string', description: '字段 key，如 number/title/scale/date/designer/checker' },
        },
        overlapThreshold: { type: 'number', description: '文字包围盒重叠率阈值（text-overlap，默认 0.18，按较小文字框面积计）' },
        frameTolerance: { type: 'number', description: '相对图框 bbox 的越界容差（bbox-out-of-frame，默认 0）' },
        blacklist: {
          type: 'array',
          description: '残留关键词黑名单（text-residue-blacklist）；省略时使用默认 AI/生成器词表，支持普通关键词与 /正则/ 形式',
          items: { type: 'string', description: '关键词或 /正则/' },
        },
        ignoreLayers: {
          type: 'array',
          description: '压线检查忽略的图层名（text-line-collision，默认 DEFPOINTS/GRID/FRAME/TITLE）',
          items: { type: 'string', description: '图层名（大小写不敏感，支持 GRID-AXIS 等前缀）' },
        },
        includeAtValidate: { type: 'boolean', description: '是否调用 CAD 内 at-validate:ai-governance-json（默认 false，包未加载时结构化降级）' },
        ...SNAPSHOT_OPTION_PROPS,
      },
    },
  },
  {
    name: 'drawing_annotation_plan',
    description:
      '生成确定性标注/表格/图框/布局出图深化计划（只读，不修改图纸）：基于 atlisp.drawing-facts.v1 facts（或自动提取当前图），输出尺寸链、轴号、房间名与面积、门窗编号、标高标注的避让排布方案（placements，含避让偏移/碰撞标记），以及材料表/门窗表/设备表/图纸目录完整性、图签字段缺失、布局视口存在与锁定状态；同时执行 annotation-collision 等标注避让与完整性校验。用户说"标注避让/补标注/出图完整性检查/表格图框图布局检查"时调用；仅输出执行计划与问题证据，实际写图请用 create_dimension/create_text/create_viewport 等工具或专业包。',
    inputSchema: {
      type: 'object',
      properties: {
        facts: { type: 'object', description: '可选 atlisp.drawing-facts.v1 对象；省略时自动调用 drawing_extract_facts 读取当前图纸' },
        textHeight: { type: 'number', description: '规划标注文字高度（默认 3.5，按图纸单位）' },
        elevations: {
          type: 'array',
          description: '可选补充标高列表（数字或 {value,x?,y?}），用于生成标高标注避让计划',
          items: {},
        },
        schedules: {
          type: 'array',
          description: '可选需要检查/规划的专业表格类型（material/door_window/equipment），缺失时给出建议列',
          items: { type: 'string', description: '表格类型 material/door_window/equipment' },
        },
        titleblockRequiredFields: {
          type: 'array',
          description: '图签必填字段 key 列表（默认 number/title/scale/date/designer/checker）',
          items: { type: 'string', description: '字段 key' },
        },
        annotationTolerance: { type: 'number', description: '重复标注/标高位置容差（默认 0.5）' },
        annotationOverlapRatio: { type: 'number', description: '文字包围盒重叠比例阈值（默认 0.05）' },
        roomAreaTolerance: { type: 'number', description: '房间面积标注容差（m²）' },
        dimensionTolerance: { type: 'number', description: '尺寸链重复线段容差（默认 0.5）' },
        axisTolerance: { type: 'number', description: '轴号坐标重叠容差（默认 0.5）' },
        ...SNAPSHOT_OPTION_PROPS,
      },
    },
  },
];