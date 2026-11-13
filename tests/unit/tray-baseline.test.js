// 本地签名发版脚本的守卫测试。
//
// 真机执行（签名、tag、上传）只能在 Windows 上做；这里守住几个「改脚本时最
// 容易破坏」的顺序与边界：
//   1. 基线用**签名后**的哈希，且必须在 tag 之前提交（CI 按 tag 里的基线核对）；
//   2. 签名 → 校验签名 → 基线 → release(tag) 的先后顺序不能乱；
//   3. 脚本不自动 npm publish，也不自动 push tag。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { buildBaseline } from '../../scripts/update-tray-baseline.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('update-tray-baseline', () => {
  it('记录签名后产物的 sha256 / size / signed', () => {
    const buffer = Buffer.from('signed-binary');
    const baseline = buildBaseline({ buffer, version: '1.13.5', signed: true });
    expect(baseline.sha256).toBe(crypto.createHash('sha256').update(buffer).digest('hex'));
    expect(baseline.size).toBe(buffer.length);
    expect(baseline.version).toBe('1.13.5');
    expect(baseline.signed).toBe(true);
    expect(baseline.note).toContain('签名版');
  });

  it('未签名产物单独标注（不冒充已签名）', () => {
    const baseline = buildBaseline({
      buffer: Buffer.from('x'),
      version: '1.13.5',
      signed: false,
    });
    expect(baseline.signed).toBe(false);
    expect(baseline.note).toContain('未签名');
    expect(baseline.note).toContain('误报');
  });
});

describe('release:signed 流水线顺序', () => {
  const script = read('scripts/release-signed.mjs');

  it('先签名、再校验、再写基线、最后 release（tag）', () => {
    const sign = script.indexOf("'build-tray.mjs'");
    const verify = script.indexOf('if (!verifySignature(exe))');
    const baseline = script.indexOf("'update-tray-baseline.mjs'");
    const release = script.indexOf("'run', 'release'");
    expect(sign).toBeGreaterThan(-1);
    expect(verify).toBeGreaterThan(sign);
    expect(baseline).toBeGreaterThan(verify);
    expect(release).toBeGreaterThan(baseline);
  });

  it('基线在 tag 之前被暂存（release 的提交会带上它）', () => {
    const stage = script.indexOf("['add', 'tray/exe-baseline.json']");
    const release = script.indexOf("'run', 'release'");
    expect(stage).toBeGreaterThan(-1);
    expect(stage).toBeLessThan(release);
  });

  it('不自动发布、不自动推 tag', () => {
    expect(script).not.toMatch(/['"]publish['"],\s*['"]--access/);
    expect(script).not.toMatch(/git['"],\s*\[\s*['"]push/);
    expect(script).toContain('npm publish --access public --ignore-scripts');
  });

  it('缺证书 / 缺 ATLISP_UPLOAD_KEY 时明确停下', () => {
    expect(script).toContain('SimplySign Desktop');
    expect(script).toContain('ATLISP_UPLOAD_KEY');
    expect(script).toContain('process.exit(2)');
  });

  it('npm 脚本入口齐全', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['release:signed']).toBe('node scripts/release-signed.mjs');
    expect(pkg.scripts['tray:baseline']).toBe('node scripts/update-tray-baseline.mjs');
  });
});
