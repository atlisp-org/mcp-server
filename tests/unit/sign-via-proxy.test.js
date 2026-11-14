// 内网签名代理客户端（scripts/sign-via-proxy.mjs）的守卫测试。
//
// 服务端已独立到 https://gitee.com/atlisp/sign-proxy（不在本仓库），它的协议与
// 安全边界由那边的测试负责；这里只守调用方：先查 /health、token 头、原子写回、
// 未签名响应不落盘，以及 npm 脚本与文档入口。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const client = read('scripts/sign-via-proxy.mjs');
const doc = read('docs/local-signing.md');

describe('签名代理客户端', () => {
  it('校验代理地址与 token，先查 /health', () => {
    expect(client).toContain('`${base}/health`');
    expect(client).toContain("'x-auth-token'");
    expect(client).toContain('SIGN_PROXY_URL');
  });

  it('原子写回：.part 后 rename', () => {
    expect(client).toContain('.part');
    expect(client).toContain('renameSync');
  });

  it('未签名响应不落盘', () => {
    expect(client).toContain('isAuthenticodeSigned');
    expect(client).toContain('没有 Authenticode 证书表，已丢弃');
    expect(client).toContain('unlinkSync(partPath)');
  });

  it('npm 脚本入口与文档存在', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['sign:proxy']).toBe('node scripts/sign-via-proxy.mjs');
    expect(doc).toContain('SIGN_PROXY_TOKEN');
    expect(doc).toContain('192.168.1.50:9999');
    expect(doc).toContain('New-NetFirewallRule');
  });

  it('服务端已独立到 sign-proxy 仓库', () => {
    expect(fs.existsSync(path.join(root, 'tray', 'sign-proxy.mjs'))).toBe(false);
    expect(doc).toContain('gitee.com/atlisp/sign-proxy');
  });
});
