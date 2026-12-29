import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';

const h = vi.hoisted(() => ({
  scOut: null,
  scThrows: null,
  exists: true,
  execFileImpl: null,
  events: [],
  triggerError: false,
}));

vi.mock('child_process', () => ({
  execSync: vi.fn((cmd) => {
    if (h.scThrows) throw new Error('reg failed');
    return h.scOut(cmd);
  }),
  execFile: vi.fn((exe, args, opts, cb) => {
    const child = {
      pid: 1234,
      listeners: {},
      on(ev, fn) { h.events.push(ev); this.listeners[ev] = fn; if (ev === 'spawn' || (ev === 'error' && h.triggerError)) fn(new Error('spawn fail')); return child; },
      unref: vi.fn(),
    };
    if (h.execFileImpl) h.execFileImpl(exe, cb, child);
    return child;
  }),
}));
vi.mock('fs', () => ({ default: { existsSync: vi.fn(() => h.exists) }, existsSync: vi.fn(() => h.exists) }));
vi.mock('../../src/logger.js', () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));

const launcher = await import('../../src/cad-launcher.js');

beforeEach(() => {
  vi.clearAllMocks();
  h.scThrows = null;
  h.exists = true;
  h.execFileImpl = null;
  h.events.length = 0;
  h.triggerError = false;
  launcher.clearDetectCache();
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  h.scOut = (cmd) => {
    if (cmd.includes('AutoCAD\\R24.0\\ACAD-1:1')) return '    Location    REG_SZ    C:\\Program Files\\Autodesk\\AutoCAD 2026\n';
    if (cmd.includes('AutoCAD\\R24.0')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Autodesk\\AutoCAD\\R24.0\\ACAD-1:1\n';
    if (cmd.includes('AutoCAD')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Autodesk\\AutoCAD\\R24.0\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Autodesk\\AutoCAD\\Other\n';
    if (cmd.includes('ZWCAD\\2026')) return '    Path    REG_SZ    C:\\ZWCAD\n';
    if (cmd.includes('ZWCAD')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\ZWSOFT\\ZWCAD\\2026\n';
    if (cmd.includes('GStarCAD\\2025')) return '    InstallPath    REG_EXPAND_SZ    C:\\Gstar\n';
    if (cmd.includes('GStarCAD')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\GStarSoft\\GStarCAD\\2025\n';
    if (cmd.includes('BricsCAD\\V25')) return '    InstallDir    REG_SZ    C:\\Brics\n';
    if (cmd.includes('BricsCAD')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Bricsys\\BricsCAD\\V25\n';
    return '';
  };
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
});

describe('cad-launcher detect/launch/ensure', () => {
  it('detectInstalledPlatforms 解析各平台注册表并缓存', () => {
    const found = launcher.detectInstalledPlatforms();
    expect(found.map(f => f.platform).sort()).toEqual(['AutoCAD', 'GStarCAD', 'ZWCAD']);
    const acad = found.find(f => f.platform === 'AutoCAD');
    expect(acad.exePath).toBe(path.join('C:\\Program Files\\Autodesk\\AutoCAD 2026', 'acad.exe'));
    expect(acad.version).toBe('R24.0');
    expect(launcher.detectInstalledPlatforms()).toBe(found);
  });

  it('注册表查询失败返回空列表，缺少 exe 时跳过，空注册表值返回 null', () => {
    h.scThrows = new Error('no reg');
    expect(launcher.detectInstalledPlatforms()).toEqual([]);
    h.scThrows = null;
    h.exists = false;
    launcher.clearDetectCache();
    expect(launcher.detectInstalledPlatforms()).toEqual([]);
    h.exists = true;
    h.scOut = () => 'HKEY_LOCAL_MACHINE\\SOFTWARE\\ZWCAD\\2026\n';
    launcher.clearDetectCache();
    expect(launcher.detectInstalledPlatforms()).toEqual([]);
  });

  it('launchCadProcess 成功 spawn', async () => {
    const r = await launcher.launchCadProcess('AutoCAD', 'C:\\acad.exe');
    expect(r).toEqual({ pid: 1234, platform: 'AutoCAD' });
    expect(h.events).toContain('spawn');
  });

  it('launchCadProcess callback 错误忽略 stdio 特殊码、其他 rejection 与 error 事件', async () => {
    h.execFileImpl = (exe, cb) => cb({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    await expect(launcher.launchCadProcess('ZWCAD', 'C:\\z.exe')).resolves.toEqual({ pid: 1234, platform: 'ZWCAD' });

    h.execFileImpl = (exe, cb) => cb(new Error('callback fail'));
    await expect(launcher.launchCadProcess('ZWCAD', 'C:\\z.exe')).rejects.toThrow('callback fail');

    h.execFileImpl = null;
    h.triggerError = true;
    await expect(launcher.launchCadProcess('ZWCAD', 'C:\\z.exe')).rejects.toThrow('spawn fail');
  });

  it('execFile 同步抛错触发 reject，ensureCadInstance 依次尝试并在失败后跳过', async () => {
    h.execFileImpl = () => { throw new Error('spawn fail'); };
    await expect(launcher.launchCadProcess('AutoCAD', 'x')).rejects.toThrow('spawn fail');

    // 首选 AutoCAD 失败，回退 ZWCAD 成功
    let calls = 0;
    h.execFileImpl = () => { calls++; if (calls === 1) throw new Error('first fail'); };
    const ok = await launcher.ensureCadInstance({ preferredPlatforms: ['AutoCAD', 'ZWCAD'] });
    expect(ok).toBe(true);

    // 全部失败
    h.execFileImpl = () => { throw new Error('always fail'); };
    expect(await launcher.ensureCadInstance({ preferredPlatforms: ['AutoCAD', 'ZWCAD'] })).toBe(false);

    // 无安装列表
    h.scThrows = new Error('none');
    launcher.clearDetectCache();
    expect(await launcher.ensureCadInstance()).toBe(false);
  });
});
