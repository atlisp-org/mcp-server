import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const state = vi.hoisted(() => ({ isAdmin: true, sc: '' }));
vi.mock('child_process', () => ({
  execSync: vi.fn((cmd) => {
    if (cmd === 'net session') {
      if (!state.isAdmin) throw new Error('denied');
      return '';
    }
    if (cmd.includes('powershell') && cmd.includes('Read-Host')) return 'secret\n';
    if (cmd.includes('powershell')) return '';
    return state.sc;
  }),
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal();
  return actual;
});

const svc = await import('../../src/windows-service.js');

beforeEach(() => {
  vi.clearAllMocks();
  state.isAdmin = true;
  state.sc = 'SERVICE_NAME: atlisp-mcp\nDISPLAY_NAME: @lisp\nSTATE: 4 RUNNING\nWIN32_EXIT_CODE: 0\n';
});

function run(args) {
  const logs = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
  try {
    svc.runServiceCommand(args);
  } finally {
    spy.mockRestore();
  }
  return logs.join('\n');
}

describe('windows-service', () => {
  it('未知动作触发退出', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    expect(() => run(['bogus'])).toThrow('exit');
    exit.mockRestore();
  });

  it('start/stop/restart/status/logs/uninstall 正常路径', () => {
    expect(run(['start'])).toContain('started');
    expect(run(['stop'])).toContain('stopped');
    expect(run(['restart'])).toContain('Restarting');
    expect(run(['status'])).toContain('Service is running');
    state.sc = 'FAILED 1060';
    expect(run(['status'])).toContain('not installed');
    state.sc = 'STATE: 1 STOPPED';
    expect(run(['status'])).toContain('Service is stopped');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-svc-'));
    try {
      const logs = run(['logs']);
      expect(logs).toContain('stdout');
      expect(logs).toContain('stderr');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(run(['uninstall'])).toContain('removed');
  });

  it('install: 缺少脚本、已存在服务、服务账号参数与不存在失败', () => {
    // 通过 process.argv[1] 控制 getScriptPath 的结果
    const oldArgv = process.argv[1];
    process.argv[1] = '/tmp/not-found-atlisp-mcp.js';
    expect(run(['install'])).toContain('not found');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-svc-'));
    const script = path.join(tmp, 'dist', 'atlisp-mcp.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '//');
    process.argv[1] = script;
    try {
      state.sc = 'SERVICE_NAME: atlisp-mcp\nSTATE: RUNNING';
      const logs = run(['install', '--port', '9000', '--config', '/cfg.json', '--user', 'LocalSystem', '--password', 'pw']);
      expect(logs).toContain('already exists');
      expect(logs).toContain('installed on port 9000');

      // 当前用户（非 LocalSystem）需要提示密码
      const logs2 = run(['install', '--user', 'DOMAIN\\u']);
      expect(logs2).toContain('Creating service');

      // 创建失败
      state.sc = 'FAILED';
      const logs3 = run(['install']);
      expect(logs3).toContain('Failed');
    } finally {
      process.argv[1] = oldArgv;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('非管理员时触发提权并清理临时脚本', () => {
    state.isAdmin = false;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlisp-svc-'));
    try {
      const oldArgv = process.argv[1];
      process.argv[1] = path.join(tmp, 'atlisp-mcp.js');
      const logs = run(['install']);
      expect(logs).toContain('administrator');
      process.argv[1] = oldArgv;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
