// 内网签名代理（tray/sign-proxy.mjs + scripts/sign-via-proxy.mjs）的守卫测试。
//
// 代理只能在 Windows + SimplySign 已登录的机器上跑，这里不做端到端；守的是协议与
// 安全边界：token 校验、只允许两个端点、请求体上限、签名后必须 verify、客户端
// 原子写回且拒绝未签名响应。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const proxy = read('tray/sign-proxy.mjs');
const client = read('scripts/sign-via-proxy.mjs');
const doc = read('docs/local-signing.md');

describe('签名代理服务端', () => {
  it('只暴露 /health 与 /sign', () => {
    expect(proxy).toContain("url === '/health'");
    expect(proxy).toContain("url === '/sign'");
    expect(proxy).toContain('not found');
  });

  it('token 用 timingSafeEqual 比较，支持 Bearer', () => {
    expect(proxy).toContain('timingSafeEqual');
    expect(proxy).toContain('x-auth-token');
    expect(proxy).toContain('Bearer');
  });

  it('有请求体上限，临时文件用后即删', () => {
    expect(proxy).toContain('SIGN_PROXY_MAX_MB');
    expect(proxy).toContain('unlinkSync(temp)');
  });

  it('签名后必须 verify /pa 且要求时间戳', () => {
    expect(proxy).toContain("'verify', '/pa'");
    expect(proxy).toContain("info.status !== 'Valid'");
    expect(proxy).toContain('缺少时间戳');
  });

  it('默认绑 0.0.0.0（否则局域网连不上，踩过坑）', () => {
    expect(proxy).toContain("process.env.SIGN_PROXY_BIND || '0.0.0.0'");
  });
});

describe('签名代理客户端', () => {
  it('校验代理地址与 token，先查 /health', () => {
    expect(client).toContain("`${base}/health`");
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
});
