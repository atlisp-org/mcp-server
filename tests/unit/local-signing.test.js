// 本地签名链路的不变式：脚本存在、命令参数正确、PowerShell 文件带 BOM。
//
// 这些不是「跑一遍签名」（Linux CI 上没有 signtool），而是守住几个踩过/容易踩的点：
//   1. .ps1 必须是 UTF-8 **带 BOM** —— Windows PowerShell 5.1 会按 ANSI 读无 BOM 文件，
//      中文提示会变成乱码；
//   2. 签名必须走 `/tr` + `/td SHA256`（RFC3161）；用旧的 `/t` 会让签名在证书到期后失效；
//   3. 证书必须从 CurrentUser\My 取 —— SimplySign 虚拟卡挂当前用户，LocalMachine 里没有；
//   4. 签名逻辑只有一份（tray/sign.ps1），build.ps1 转调它，别各写一套。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const readBuffer = (relative) => fs.readFileSync(path.join(root, relative));

describe('本地签名脚本', () => {
  it('PowerShell 脚本是 UTF-8 带 BOM（PS 5.1 才不会把中文读成乱码）', () => {
    for (const file of ['tray/sign.ps1', 'tray/build.ps1']) {
      const buffer = readBuffer(file);
      expect(buffer.subarray(0, 3).toString('hex'), file).toBe('efbbbf');
    }
  });

  it('sign.ps1 用 RFC3161 时间戳签名并做 verify', () => {
    const script = read('tray/sign.ps1');
    expect(script).toContain('/sha1');
    expect(script).toContain('/fd SHA256');
    expect(script).toContain('/tr $TimestampUrl');
    expect(script).toContain('/td SHA256');
    expect(script).toContain('verify /pa');
    // 旧的时间戳参数会让签名在证书到期后失效
    expect(script).not.toMatch(/signtool sign[^\n]*\s\/t\s/);
  });

  it('证书只从 CurrentUser\\My 取（SimplySign 虚拟卡挂当前用户）', () => {
    const script = read('tray/sign.ps1');
    expect(script).toContain('Cert:\\CurrentUser\\My');
    expect(script).not.toContain('Cert:\\LocalMachine');
  });

  it('build.ps1 把签名委托给 sign.ps1，不再自己调 signtool', () => {
    const build = read('tray/build.ps1');
    expect(build).toContain("sign.ps1");
    expect(build).not.toContain('signtool sign');
    // 两种入口都要在：显式指纹、自动选证书
    expect(build).toContain('$SignThumbprint');
    expect(build).toMatch(/if \(\$Sign -or \$SignThumbprint\)/);
  });

  it('npm 脚本入口齐全', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['sign:tray']).toBe('node scripts/sign-tray.mjs');
    expect(pkg.scripts['build:tray:signed']).toContain('--sign');
  });

  it('build-tray.mjs 把 --sign / --thumbprint 透传给 build.ps1', () => {
    const script = read('scripts/build-tray.mjs');
    expect(script).toContain("'-Sign'");
    expect(script).toContain("'-SignThumbprint'");
    expect(script).toContain('只能在 Windows 上做');
  });

  it('sign-tray.mjs 在非 Windows 上直接拒绝', () => {
    const script = read('scripts/sign-tray.mjs');
    expect(script).toContain("process.platform !== 'win32'");
    expect(script).toContain('isAuthenticodeSigned');
  });

  it('文档覆盖 SimplySign 的关键坑', () => {
    const doc = read('docs/local-signing.md');
    expect(doc).toContain('SimplySign');
    expect(doc).toContain('HasPrivateKey');
    expect(doc).toContain('otpauth://');
    expect(doc).toContain('--ignore-scripts');
  });
});
