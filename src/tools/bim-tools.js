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
];
