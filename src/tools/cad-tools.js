export const tools = [
{
        name: 'open_cad',
        description: '首次操作 CAD 前必调。用户说"打开CAD/启动CAD/开启CAD"时调用。如果 CAD 未启动则启动它，已运行则连接并使窗口前置。连接成功后自动安装/加载 @lisp 环境（AUTO_INSTALL_ATLISP=true）。自动检测 AutoCAD > ZWCAD > GStarCAD > BricsCAD。如需后台连接不切窗口请用 connect_cad',
        inputSchema: {
            type: 'object',
            properties: {
                platform: { type: 'string', description: '指定 CAD 平台: AutoCAD（推荐）, ZWCAD（中望）, GStarCAD（浩辰）, BricsCAD。不传则按 AutoCAD > ZWCAD > GStarCAD > BricsCAD 优先级自动检测' }
            }
        }
    },
{
        name: 'connect_cad',
        description: '后台连接 CAD（不切窗口），适合 open_cad 失败时的备用方案。用户说"连CAD/连接CAD"时使用。连接成功后自动安装/加载 @lisp 环境（AUTO_INSTALL_ATLISP=true）。自动检测 AutoCAD > ZWCAD > GStarCAD > BricsCAD。如需窗口前置请用 open_cad',
        inputSchema: {
            type: 'object',
            properties: {
                platform: { type: 'string', description: '指定 CAD 平台: AutoCAD, ZWCAD, GStarCAD, BricsCAD。不传则自动检测' }
            }
        }
    },
{
        name: 'eval_lisp',
        description: '在 CAD 中执行 AutoLISP 代码，无返回值。用户说"执行代码/运行Lisp"时调用。适用于设置变量、定义函数、执行命令等无需回读的场景。如需读取结果请用 eval_lisp_with_result',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: '要执行的 AutoLISP 代码，如 (setq a 1) 或 (command "line" "0,0" "100,100" "")' } },
            required: ['code']
        }
    },
{
        name: 'eval_lisp_with_result',
        description: '在 CAD 中执行 AutoLISP 代码并返回结果。用户说"查变量/查状态/查数据"时调用。适用查询(getvar/ssget/entget/tblnext)或需要回读函数返回值的场景。结果默认按系统 ANSI 代码页（中文 CAD 即 GBK）解码，含中文无需额外参数。不关心结果时用 eval_lisp',
        inputSchema: {
            type: 'object',
            properties: {
                code: { type: 'string', description: '要执行的 AutoLISP 代码，如 (getvar "clayer") 或 (ssget "_X")' },
                encoding: { type: 'string', description: '结果文件编码，一般无需传。默认按系统 ANSI 代码页解码（中文 CAD 即 GBK），可正确显示中文；仅当结果确实以其他编码写出时才指定，如 "utf-8"、"gb18030"' }
            },
            required: ['code']
        }
    },
{
        name: 'get_cad_info',
        description: '获取当前 CAD 连接信息：平台名称、版本号、文档名、是否已连接等。首次了解 CAD 环境时优先调用。用户问"现在用的是哪个CAD/当前环境"时使用',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'get_platform_info',
        description: '获取支持的所有 CAD 平台列表及当前连接状态。用户问"支持哪些CAD"或排查连接问题时调用。如 get_cad_info 返回断开结果可先查此工具了解可用的平台',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'at_command',
        description: '执行 @lisp 包管理器命令。当用户说"运行@lisp命令/装包/查系统信息/升级包"时调用。前置条件：需先调用 init_atlisp 加载 @lisp 环境。常见命令见 command 参数',
        inputSchema: {
            type: 'object',
            properties: { command: { type: 'string', description: '@lisp 命令，如 "system-info"、"package-install <包名>"、"package-list"' } },
            required: ['command']
        }
    },
{
        name: 'new_document',
        description: '在 CAD 中新建空白 DWG 文档。用户说"新建文件/新建图纸/新图"时调用。会基于默认模板创建新图形',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'bring_to_front',
        description: '将 CAD 窗口切换到前台（不重新连接）。用户说"显示CAD/切换到CAD/唤醒CAD/看CAD"时调用。前置条件：已通过 open_cad 或 connect_cad 建立连接',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'send_esc',
        description: '通过独立按键通道向 CAD 发送 ESC（不经过 CAD worker/命令队列，worker 卡死时也可用）。用户说"取消/中断/关掉弹窗/让CAD停下来"时调用。优先发给前台 CAD 窗口，其次查找 CAD 的模态对话框；可解除命令挂起或关闭对话框',
        inputSchema: {
            type: 'object',
            properties: {
                platform: { type: 'string', description: '可选：限定 CAD 平台 AutoCAD / ZWCAD / GStarCAD / BricsCAD；不传则匹配所有 CAD 进程' }
            }
        }
    },
{
        name: 'send_enter',
        description: '通过独立按键通道向 CAD 发送 Enter（不经过 CAD worker）。用于确认默认按钮、关闭“确定”提示框、提交命令行输入。若目标对话框只有“确定”按钮，用本工具而不是 send_esc',
        inputSchema: {
            type: 'object',
            properties: {
                platform: { type: 'string', description: '可选：限定 CAD 平台 AutoCAD / ZWCAD / GStarCAD / BricsCAD' }
            }
        }
    },
{
        name: 'cad_kill',
        description: '用于 CAD 完全卡死、send_esc/send_enter 都无法恢复时强制结束 CAD 进程（独立 PowerShell 通道，不经过 worker）。注意：未保存的图纸会丢失，必须传 confirm:true，并指定 pid 或 platform。先尝试 CloseMainWindow，2 秒后仍未退出则 Stop-Process -Force。仅 Windows。',
        inputSchema: {
            type: 'object',
            properties: {
                pid: { type: 'integer', description: '要结束的 CAD 进程 PID；与 platform 二选一' },
                platform: { type: 'string', enum: ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD'], description: '结束该平台的所有 CAD 进程；与 pid 二选一' },
                confirm: { type: 'boolean', description: '必须为 true，确认放弃未保存内容' }
            },
            required: ['confirm']
        },
        annotations: { destructiveHint: true }
    },
{
        name: 'install_atlisp',
        description: '在 CAD 中安装 @lisp 核心/包管理器。连接 CAD 后默认已自动安装（AUTO_INSTALL_ATLISP=true），通常无需手动调用；仅当自动安装因未保存图纸/网络失败而跳过，或用户明确要求重新安装时调用。若已安装会直接返回已安装信息',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'init_atlisp',
        description: '加载 @lisp 函数库和初始变量到 CAD。连接 CAD 后默认已自动完成；仅当自动加载失败、或用户明确要求重新初始化时调用。前置条件：@lisp 核心已安装。加载后可显式检查 get_system_status 的 atlisp.ready',
        inputSchema: { type: 'object', properties: {} }
    },
{
        name: 'get_system_status',
        description: '获取完整诊断信息：MCP版本、Worker状态、CAD连接状态(Lisp可执行性)、@lisp 自动安装状态、已安装包。用户说"工具不工作/@lisp不可用/CAD没反应/查一下状态"时优先调用。先于 get_cad_info 用于深度排查',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
            type: 'object',
            properties: {
                mcp: { type: 'object', description: 'MCP Server 版本信息' },
                worker: { type: 'object', description: 'CAD Worker 存活状态' },
                cad: { type: 'object', description: 'CAD 连接状态（platform/version/busy/hasDoc）' },
                lisp: { type: 'object', description: 'Lisp 可执行性探测结果' },
                atlisp: { type: 'object', description: '@lisp 自动安装状态（installed/ready/message/action）' },
                packages: { description: 'CAD 内已安装包列表（未探测到时为 null）' },
                raw: { type: 'string', description: '原始文本（仅当 JSON 解析失败时出现）' }
            }
        }
    },
{ name: 'get_system_variable', description: '读取 CAD 系统变量值。用户问"当前图层/捕捉状态/单位设置/当前颜色"时调用。传 * 列出所有变量及当前值。如查当前图层传 name="clayer"', inputSchema: { type: 'object', properties: { name: { type: 'string', description: '系统变量名，如 clayer(当前图层)、osmode(捕捉位码)、lunits(单位格式)、dimscale(标注比例)。传 * 列出所有系统变量' } }, required: ['name'] } },
{ name: 'set_system_variable', description: '设置 CAD 系统变量值。用户说"改图层/设捕捉/改单位/改颜色"时调用。需知道变量名和合法值，先用 get_system_variable 查询当前值。如切到0图层传 name="clayer" value="0"', inputSchema: { type: 'object', properties: { name: { type: 'string', description: '系统变量名，如 clayer(当前图层)、osmode(捕捉位码)、lunits(单位制式)、dimscale(标注比例)' }, value: { type: 'string', description: '变量值（数值或字符串，不需引号）。如 "0"(图层名)、"1"(开)、"0"(关)、"4133"(osmode位码)' } }, required: ['name', 'value'] } }
];
