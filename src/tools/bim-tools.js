/**
 * BIM 工具（at-bim 应用包）
 *
 * 这一组是**建筑语义级**操作：墙/柱/梁/板/楼梯、楼层、属性集、工程量、IFC。
 * 与 3d-tools.js 的区别：3d 工具是图元级（box/extrude/boolean），
 * 这组工具知道"什么是墙"、能按楼层统计、能导出 IFC4。
 */

export const tools = [
{
        name: 'bim_model_summary',
        description: 'BIM 模型自检 + 工程量汇总。用户问"模型有没有问题/有多少构件/工程量多少"时调用。返回构件数、异常项、按类型的数量/体积/面积。需先安装 at-bim 包。',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'bim_schedule',
        description: '构件工程量明细表（类型/数量/体积 m³/面积 m² + 门窗洞口数）。用户说"统计工程量/出明细表"时调用。',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'bim_export_ifc',
        description: '把当前图纸的 BIM 构件导出为 IFC4 文件。用户说"导出 IFC/BIM 模型/给 Revit"时调用。返回校验报告（实体数/悬空引用/是否纯 ASCII）。path 省略时写到图纸同目录 <图名>.ifc。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'IFC 输出路径（可选）' }
            }
        }
    },
{
        name: 'bim_export_json',
        description: '把 BIM 模型导出为 JSON（纯 ASCII，可回读）。用户说"导出模型数据/JSON"时调用。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'JSON 输出路径（可选）' }
            }
        }
    },
{
        name: 'bim_import_json',
        description: '从 JSON 重建 BIM 模型（楼层 + 构件 + 洞口）。用户说"导入 BIM 模型/读回 JSON"时调用。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'JSON 文件路径' }
            },
            required: ['path']
        }
    },
{
        name: 'bim_levels',
        description: '列出楼层（ID/名称/标高/层高）。用户问"有哪些楼层/标高多少"时调用，返回一行式楼层列表。',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'bim_add_level',
        description: '新增或修改楼层。用户说"加一层/设置标高/改层高"时调用，同 ID 会覆盖原楼层。',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'string', description: '楼层 ID，如 L2' },
                name: { type: 'string', description: '楼层名称，如 二层' },
                elevation: { type: 'number', description: '标高 mm，如 3600' },
                height: { type: 'number', description: '层高 mm，如 3000' }
            },
            required: ['id', 'name', 'elevation', 'height']
        }
    },
{
        name: 'bim_recognize',
        description: '从二维结构平面识别柱/梁/轴网/门窗并生成三维构件。用户说"识别柱梁/把平面图变成模型"时调用。level 默认取第一层，height 默认 3000。',
        inputSchema: {
            type: 'object',
            properties: {
                level: { type: 'string', description: '楼层 ID（可选，默认第一层）' },
                height: { type: 'number', description: '柱高 mm（可选，默认 3000）' }
            }
        }
    },
{
        name: 'bim_set_pset',
        description: '设置构件的 BIM 属性（如 FireRating=2h）。用户说"给这个构件加属性/改属性"时调用。',
        inputSchema: {
            type: 'object',
            properties: {
                handle: { type: 'string', description: '构件句柄（实体句柄，如 2A3F）' },
                key: { type: 'string', description: '属性名，如 FireRating' },
                value: { type: ['string', 'number', 'boolean'], description: '属性值，支持字符串/数字/布尔' }
            },
            required: ['handle', 'key', 'value']
        }
    },
{
        name: 'bim_floor',
        description: '为指定楼层生成 BIM 楼地面（at-bim FLOOR，IFC 导出为 IfcSlab）。用户说"生成楼地面/加整层地面/按房间生成楼地面"时调用。mode=whole 按本层墙柱房间包围盒生成一块；mode=rooms 按本层每个 SPACE 房间轮廓各生成一块（无房间时退回整块）。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                level: { type: 'string', description: '楼层 ID，如 B1/L1/L2/RF；省略用默认楼层' },
                thickness: { type: 'number', description: '楼地面厚度 mm，默认 100' },
                mode: { type: 'string', enum: ['whole', 'rooms'], description: 'whole=整层一块（默认），rooms=按房间逐块' }
            }
        }
    },
{
        name: 'bim_ifc_audit',
        description: '对 IFC 模型做确定性设计质量审查（只读，不需要连接 CAD）：IFC 可读性、GlobalId、楼层归属、楼地面板顶/面积、房间名称面积、门窗洞口关系、DWG↔IFC 映射完整性。用户说"检查 IFC 模型/BIM 模型质量审查/IFC 自检"时调用。返回结构化规则 PASS/FAIL/UNKNOWN、证据与报告。',
        inputSchema: {
            type: 'object',
            properties: {
                ifcPath: { type: 'string', description: 'IFC 文件路径（本地路径）' },
                mapPath: { type: 'string', description: '可选：ifc-dwg-map.json 映射表路径' },
                schemaValidate: { type: 'boolean', description: '可选：运行 IfcOpenShell 全量 schema 校验（大模型较慢）' },
                expressRules: { type: 'boolean', description: '可选：同时运行 EXPRESS 规则校验（隐含 schemaValidate，较慢）' }
            },
            required: ['ifcPath']
        }
    },
{
        name: 'bim_level_copy',
        description: '复制 BIM 标准层：把源楼层（如 L1）全部构件复制到目标楼层（如 L2），并沿 Z 平移标高差 dz；洞口随墙参数复制、新构件重新编号并清空 GUID。用户说"把 L1 复制到 L2 / 复制标准层"时调用。dz 省略时按目标楼层与源楼层标高差自动计算。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                from: { type: 'string', description: '源楼层 ID，如 L1/B1/RF' },
                to: { type: 'string', description: '目标楼层 ID，如 L2' },
                dz: { type: 'number', description: '可选：标高差 mm；省略时读取楼层表自动计算' }
            },
            required: ['from', 'to']
        }
    },
{
        name: 'bim_clash',
        description: 'BIM 模型同层构件包围盒碰撞/冲突粗检（at-bim:ai-clash）。用户说"碰撞检查/检查碰撞/冲突检测"时调用。返回碰撞对数量与最多 10 对构件 ID/类型。level 省略检查全部楼层。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                level: { type: 'string', description: '楼层 ID，如 B1/L1/L2/RF；省略查全部楼层' }
            }
        }
    },
{
        name: 'bim_align_levels',
        description: '按结构栅格（柱心/墙轴线/门窗洞口）自动对齐各楼层并平移修复上下层错位（at-bim:ai-level-align-fix）。用户说"对齐楼层/修复楼层错位/上下层对不齐"时调用。返回移动构件数。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                level: { type: 'string', description: '指定只对齐某层，如 L3；省略对齐全部楼层' }
            }
        }
    },
{
        name: 'bim_schedule_csv',
        description: '导出 BIM 工程量明细 CSV（类型/数量/体积 m³/面积 m² + 洞口数，at-bim:ai-schedule-csv）。用户说"导出工程量清单 CSV/导出构件明细表"时调用。path 省略时写到当前 DWG 同目录 <图名>-schedule.csv。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'CSV 输出路径（可选）' }
            }
        }
    },
{
        name: 'bim_set_wall_layers',
        description: '设置 BIM 项目墙体材料层（at-bim:ai-set-wall-layers-spec）。用户说"设置墙体材料层 C30:200,XPS:50"时调用。spec 为 材质:厚度mm 列表，逗号分隔；影响 IFC 墙体材料层导出。需先安装 at-bim 包。',
        inputSchema: {
            type: 'object',
            properties: {
                spec: { type: 'string', description: '材料层规格，如 C30:200,XPS:50' }
            },
            required: ['spec']
        }
    },
];
