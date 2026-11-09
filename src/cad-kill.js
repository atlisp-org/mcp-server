/**
 * cad-kill.js — 强制结束 CAD 进程（独立通道）
 *
 * 和 direct-input.js 一样不经过 CAD worker：直接启动 PowerShell，
 * 先 CloseMainWindow()，2 秒后仍未退出再 Stop-Process -Force。
 *
 * 安全约束：
 *   - 必须显式 confirm:true；
 *   - 必须指定 pid 或 platform；
 *   - 指定 pid 时校验进程名必须是 CAD，避免误杀任意进程。
 */
import { PLATFORM_PROCESS_NAMES, normalizePlatform, runPowerShellEncoded } from './direct-input.js';

const ALL_PROCESS_NAMES = [...new Set(Object.values(PLATFORM_PROCESS_NAMES).flat())];

function processNames(platform) {
    return PLATFORM_PROCESS_NAMES[platform] || ALL_PROCESS_NAMES;
}

/**
 * 校验强杀请求（导出用于单元测试）。
 * @param {{pid?: number|string, platform?: string, confirm?: boolean}} options
 */
export function validateKillRequest(options = {}) {
    if (options.confirm !== true) {
        return { ok: false, error: '必须传 confirm:true 确认放弃未保存的图纸内容' };
    }
    const platform = options.platform ? normalizePlatform(options.platform) : '';
    if (options.platform && !platform) {
        return { ok: false, error: '不支持的 platform，可选 AutoCAD / ZWCAD / GStarCAD / BricsCAD' };
    }
    const hasPid = options.pid !== undefined && options.pid !== null && options.pid !== '';
    if (!hasPid && !platform) {
        return { ok: false, error: '必须指定 pid 或 platform，拒绝结束所有 CAD' };
    }
    let pid = 0;
    if (hasPid) {
        pid = Number(options.pid);
        if (!Number.isInteger(pid) || pid <= 0) {
            return { ok: false, error: `pid 无效: ${options.pid}` };
        }
    }
    return { ok: true, pid, platform };
}

/**
 * 生成 PowerShell 脚本（导出用于单元测试）。
 */
export function buildKillScript({ pid = 0, platform = '' } = {}) {
    const names = processNames(platform).map((name) => `'${name}'`).join(', ');
    return `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$targetPid = ${pid || 0}
$platform = '${platform}'
$names = @(${names})
$procs = @()
if ($targetPid -gt 0) {
    $p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    if ($null -eq $p) { Write-Output 'ERR|进程不存在'; exit 0 }
    if ($names -notcontains $p.ProcessName.ToLower()) {
        Write-Output 'ERR|指定 PID 不是该平台的 CAD 进程'; exit 0
    }
    $procs = @($p)
} else {
    $procs = @(Get-Process -Name $names -ErrorAction SilentlyContinue)
}
if ($procs.Count -eq 0) { Write-Output 'ERR|未找到 CAD 进程'; exit 0 }
$out = @()
foreach ($p in $procs) {
    $id = $p.Id
    $name = $p.ProcessName
    $method = 'killed'
    $closed = $false
    try { $closed = $p.CloseMainWindow() } catch { }
    if ($closed) {
        try { $p.WaitForExit(2000) | Out-Null } catch { }
        try { if ($p.HasExited) { $method = 'closed' } } catch { $method = 'closed' }
    }
    $running = $true
    try { $running = -not $p.HasExited } catch { $running = $false }
    try {
        if ($running) { Stop-Process -Id $id -Force -ErrorAction Stop }
        $out += "OK|$id|$name|$method"
    } catch {
        $out += "ERR|$id|$name|$($_.Exception.Message)"
    }
}
if ($out.Count -eq 0) { Write-Output 'ERR|没有进程被结束' } else { Write-Output ($out -join ';') }
`;
}

export function parseKillOutput(stdout) {
    const killed = [];
    const errors = [];
    for (const part of String(stdout || '').split(';')) {
        if (!part) continue;
        const fields = part.split('|');
        if (fields[0] === 'OK' && fields.length >= 4) {
            killed.push({
                pid: Number(fields[1]) || 0,
                name: fields[2] || '',
                method: fields[3] || 'killed',
            });
        } else if (fields[0] === 'ERR') {
            errors.push(fields.slice(1).join('|') || part);
        } else if (part) {
            errors.push(part);
        }
    }
    return { killed, errors };
}

/**
 * 强制结束 CAD 进程。
 * @param {{pid?: number|string, platform?: string, confirm?: boolean}} options
 * @returns {Promise<{ok:boolean, supported?:boolean, killed?:Array, errors?:string[], error?:string}>}
 */
export async function killCadProcesses(options = {}) {
    const validated = validateKillRequest(options);
    if (!validated.ok) {
        return { ok: false, supported: true, error: validated.error };
    }
    if (process.platform !== 'win32') {
        return { ok: false, supported: false, error: '强制结束 CAD 仅支持 Windows' };
    }

    const script = buildKillScript(validated);
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { error, stdout, stderr } = await runPowerShellEncoded(encoded, 8000);
    if (error) {
        return {
            ok: false,
            supported: true,
            error: `PowerShell 执行失败: ${error.message}${stderr ? ` — ${stderr.slice(0, 200)}` : ''}`,
        };
    }
    if (stdout.startsWith('ERR|')) {
        return { ok: false, supported: true, error: stdout.slice(4) };
    }
    const { killed, errors } = parseKillOutput(stdout);
    if (killed.length === 0) {
        return { ok: false, supported: true, error: errors.join('; ') || stdout || '没有进程被结束' };
    }
    return { ok: true, supported: true, killed, errors };
}
