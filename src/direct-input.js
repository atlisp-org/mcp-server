/**
 * direct-input.js — 独立按键通道
 *
 * 不经过 CAD worker / MCP 命令队列，直接启动一个短命的 PowerShell 进程，
 * 通过 user32.dll 的 SendInput/PostMessage 向 CAD 主窗口或当前模态对话框
 * 发送 ESC / Enter。
 *
 * 用途：CAD worker 卡在长命令或模态对话框时，仍能发送 ESC/Enter 解卡。
 *
 * 仅 Windows 可用；非 Windows 返回 supported:false，不抛异常。
 */
import { execFile } from 'node:child_process';

export const KEY_CODES = {
    ESC: 0x1b,
    ESCAPE: 0x1b,
    ENTER: 0x0d,
    RETURN: 0x0d,
};

export const PLATFORM_PROCESS_NAMES = {
    AutoCAD: ['acad', 'acadlt'],
    ZWCAD: ['zwcad'],
    GStarCAD: ['gcad', 'gstarcad'],
    BricsCAD: ['bricscad'],
};

const PLATFORM_NAMES = PLATFORM_PROCESS_NAMES;

const ALL_PROCESS_NAMES = [
    'acad', 'acadlt', 'zwcad', 'gcad', 'gstarcad', 'bricscad',
];

export function keyCode(key) {
    if (typeof key !== 'string') return null;
    return KEY_CODES[key.trim().toUpperCase()] ?? null;
}

export function normalizePlatform(platform) {
    if (!platform) return '';
    const found = Object.keys(PLATFORM_NAMES)
        .find((name) => name.toLowerCase() === String(platform).trim().toLowerCase());
    return found || '';
}

function processNames(platform) {
    const names = PLATFORM_NAMES[normalizePlatform(platform)] || ALL_PROCESS_NAMES;
    return names.map((name) => `'${name}'`).join(', ');
}

/**
 * 生成 PowerShell 脚本（导出用于单元测试）。
 * 采用 -EncodedCommand 传递，避免命令行引号/中文转义问题。
 */
export function buildKeyScript(key, platform = '') {
    const vk = keyCode(key);
    if (vk == null) throw new Error(`不支持的按键: ${key}`);
    const safePlatform = normalizePlatform(platform);
    const names = processNames(safePlatform);

    return `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$vk = ${vk}
$platform = '${safePlatform}'
$processNames = @(${names})
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class DirectCadInput {
    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const int SW_RESTORE = 9;

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion U; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    static string WindowText(IntPtr h) {
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    static string ClassName(IntPtr h) {
        var sb = new StringBuilder(256);
        GetClassName(h, sb, sb.Capacity);
        return sb.ToString();
    }

    public static string Send(int vk, string platform) {
        var pids = new HashSet<uint>();
        var names = new string[] { "acad", "acadlt", "zwcad", "gcad", "gstarcad", "bricscad" };
        if (platform == "AutoCAD") names = new string[] { "acad", "acadlt" };
        else if (platform == "ZWCAD") names = new string[] { "zwcad" };
        else if (platform == "GStarCAD") names = new string[] { "gcad", "gstarcad" };
        else if (platform == "BricsCAD") names = new string[] { "bricscad" };

        foreach (var p in Process.GetProcesses()) {
            try {
                if (Array.IndexOf(names, p.ProcessName.ToLower()) >= 0) pids.Add((uint)p.Id);
            } catch { }
        }
        if (pids.Count == 0) return "ERR|未找到 CAD 进程";

        IntPtr target = IntPtr.Zero;
        IntPtr fg = GetForegroundWindow();
        uint fgPid;
        GetWindowThreadProcessId(fg, out fgPid);
        if (fg != IntPtr.Zero && pids.Contains(fgPid)) {
            target = fg;
        } else {
            var dialogs = new List<IntPtr>();
            var mains = new List<IntPtr>();
            EnumWindows(delegate(IntPtr h, IntPtr l) {
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
                if (WindowText(h).Length == 0) return true;
                if (ClassName(h) == "#32770") dialogs.Add(h);
                else mains.Add(h);
                return true;
            }, IntPtr.Zero);
            if (dialogs.Count > 0) target = dialogs[0];
            else if (mains.Count > 0) target = mains[0];
        }
        if (target == IntPtr.Zero) return "ERR|未找到可用的 CAD 窗口";

        ShowWindow(target, SW_RESTORE);
        uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out fgPid);
        uint curThread = GetCurrentThreadId();
        bool attached = false;
        try { attached = AttachThreadInput(curThread, fgThread, true); } catch { }
        try { SetForegroundWindow(target); } catch { }
        if (attached) { try { AttachThreadInput(curThread, fgThread, false); } catch { } }
        Thread.Sleep(80);

        var inputs = new INPUT[2];
        inputs[0].type = 1;
        inputs[0].U.ki.wVk = (ushort)vk;
        inputs[0].U.ki.dwFlags = 0;
        inputs[1].type = 1;
        inputs[1].U.ki.wVk = (ushort)vk;
        inputs[1].U.ki.dwFlags = KEYEVENTF_KEYUP;
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        string method = "SendInput";
        if (sent == 0) {
            PostMessage(target, WM_KEYDOWN, (IntPtr)vk, IntPtr.Zero);
            PostMessage(target, WM_KEYUP, (IntPtr)vk, IntPtr.Zero);
            method = "PostMessage";
        }

        uint pid2;
        GetWindowThreadProcessId(target, out pid2);
        string cls = ClassName(target);
        string title = WindowText(target).Replace("|", " ");
        return "OK|" + method + "|" + target.ToInt64() + "|" + pid2 + "|" + cls + "|" + title;
    }
}
'@
[DirectCadInput]::Send($vk, $platform)
`;
}

export function runPowerShellEncoded(encoded, timeout = 6000) {
    return new Promise((resolve) => {
        execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
            { timeout, windowsHide: true, maxBuffer: 64 * 1024 },
            (error, stdout, stderr) => {
                resolve({ error, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
            },
        );
    });
}

/**
 * 向 CAD 发送一个按键。
 * @param {'ESC'|'ENTER'} key
 * @param {{ platform?: string }} [options]
 * @returns {Promise<{ok: boolean, supported?: boolean, key?: string, method?: string,
 *   hwnd?: string, pid?: number, windowClass?: string, title?: string, error?: string}>}
 */
export async function sendKeyDirect(key, options = {}) {
    const vk = keyCode(key);
    if (vk == null) return { ok: false, supported: true, error: `不支持的按键: ${key}` };
    if (process.platform !== 'win32') {
        return { ok: false, supported: false, error: '独立按键通道仅支持 Windows' };
    }

    let script;
    try {
        script = buildKeyScript(key, options.platform || '');
    } catch (e) {
        return { ok: false, supported: true, error: e.message };
    }
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { error, stdout, stderr } = await runPowerShellEncoded(encoded);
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
    const parts = stdout.split('|');
    if (parts[0] !== 'OK') {
        return { ok: false, supported: true, error: stdout || '未知返回' };
    }
    return {
        ok: true,
        supported: true,
        key: String(key).toUpperCase(),
        method: parts[1] || '',
        hwnd: parts[2] || '',
        pid: Number(parts[3]) || 0,
        windowClass: parts[4] || '',
        title: parts.slice(5).join('|'),
    };
}

export async function sendEscDirect(options = {}) {
    return sendKeyDirect('ESC', options);
}

export async function sendEnterDirect(options = {}) {
    return sendKeyDirect('ENTER', options);
}
