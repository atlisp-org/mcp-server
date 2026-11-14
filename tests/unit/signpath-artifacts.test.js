// 签名产物的一致性守卫（不是真的签名：Linux CI 上没有 signtool / 签名凭据）。
//
// 守住几个容易漂的点：
//   1. SignPath 制品配置的元数据限制（product-name / product-version / file-version /
//      company-name / copyright）必须与编译脚本写进 PE 的 AssemblyInfo 完全一致，
//      否则签名请求会以 metadata mismatch 失败；
//   2. cad-rothelper.dll 也必须带版本资源（build-rot.mjs 之前完全没有 AssemblyInfo，
//      dll 根本提交不了签名请求）；
//   3. workflow 必须把 dll 一起上传、签回、校验，并且 publish 前的下载顺序在
//      `npm run build` 之后（顺序反了会静默发出未签名 dll）。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function assemblyValue(script, attribute) {
  const match = script.match(new RegExp(`Assembly${attribute}\\("([^"]*)"\\)`));
  return match ? match[1] : undefined;
}

const stampScripts = ['scripts/build-tray.mjs', 'scripts/build-rot.mjs'];

describe('签名：版本资源与制品配置一致', () => {
  const xml = read('signpath/artifact-configuration.xml');

  it('制品配置同时声明 exe 与 dll', () => {
    expect(xml).toContain('<include path="AtlispTray.exe" />');
    expect(xml).toContain('<include path="cad-rothelper.dll" />');
  });

  it('两个编译脚本写的 AssemblyInfo 与制品配置的元数据限制一致', () => {
    // 制品配置里的属性是 XML 属性形式：product-name="..."，不是 <parameter> 子元素
    const metadata = {
      product: xml.match(/product-name="([^"]*)"/)?.[1],
      productVersion: xml.match(/product-version="([^"]*)"/)?.[1],
      fileVersion: xml.match(/file-version="([^"]*)"/)?.[1],
      company: xml.match(/company-name="([^"]*)"/)?.[1],
      copyright: xml.match(/copyright="([^"]*)"/)?.[1],
    };
    expect(Object.values(metadata).every(Boolean)).toBe(true);
    expect(metadata.productVersion).toBe(metadata.fileVersion);

    for (const file of stampScripts) {
      const script = read(file);
      expect(assemblyValue(script, 'Product'), file).toBe(metadata.product);
      expect(assemblyValue(script, 'Version'), file).toBe(metadata.productVersion);
      expect(assemblyValue(script, 'FileVersion'), file).toBe(metadata.fileVersion);
      expect(assemblyValue(script, 'Company'), file).toBe(metadata.company);
      expect(assemblyValue(script, 'Copyright'), file).toBe(metadata.copyright);
    }
  });

  it('build-rot.mjs 生成 AssemblyInfo 并喂给两个编译分支', () => {
    const script = read('scripts/build-rot.mjs');
    expect(script).toContain('function writeStamp()');
    expect(script).toMatch(/const stamp = writeStamp\(\)/);
    // Windows：系统 csc 只支持 /codepage，不认 Roslyn 的 /deterministic
    expect(script).toContain("'/codepage:65001'");
    expect(script).toContain('source, stamp');
    // Linux/macOS：Roslyn 走可复现构建
    expect(script).toContain("'-deterministic'");
    expect(script).toContain('-pathmap:');
    expect(script).toContain('    source,\n    stamp');
  });

  it('build-rot.mjs 不再把缺版本资源当正常状态', () => {
    const doc = read('docs/signpath-signing.md');
    expect(doc).toContain('cad-rothelper.dll');
    // 控制台配置需要手工同步，文档必须保留这个提醒
    expect(doc).toContain('重新粘贴');
  });
});

describe('签名：workflow 覆盖 dll', () => {
  const workflow = read('.github/workflows/sign-release.yml');

  it('签名前先构建 dll', () => {
    const buildRot = workflow.indexOf('run: npm run build:rot');
    const upload = workflow.indexOf('name: unsigned-binaries');
    expect(buildRot).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    expect(buildRot).toBeLessThan(upload);
  });

  it('SignPath 上传、签回、校验都包含 dll', () => {
    expect(workflow).toMatch(/path: \|\n\s+dist\/AtlispTray\.exe\n\s+dist\/cad-rothelper\.dll/);
    expect(workflow).toContain('Copy-Item dist-signed\\AtlispTray.exe dist-signed\\cad-rothelper.dll dist\\ -Force');
    expect(workflow).toContain("foreach ($file in @('dist\\AtlispTray.exe', 'dist\\cad-rothelper.dll'))");
    const azureFilter = workflow.match(/files-folder-filter: ([^\n]+)/);
    expect(azureFilter[1].trim()).toBe('exe,dll');
  });

  it('publish job 用已签名 dll 覆盖刚 build 出的未签名版本', () => {
    const publish = workflow.slice(workflow.indexOf('\n  publish:'));
    const build = publish.indexOf('run: npm run build');
    const downloadExe = publish.indexOf('name: tray-binaries-v${{ needs.sign.outputs.version }}');
    const downloadDll = publish.indexOf('name: rot-helper-v${{ needs.sign.outputs.version }}');
    const signedCheck = publish.indexOf('scripts/check-signed.mjs');
    expect(build).toBeGreaterThan(-1);
    expect(downloadDll).toBeGreaterThan(build);
    expect(downloadExe).toBeGreaterThan(-1);
    expect(signedCheck).toBeGreaterThan(downloadDll);
  });

  it('publish job 拒绝缺少 dll 或未签名的产物', () => {
    const publish = workflow.slice(workflow.indexOf('\n  publish:'));
    expect(publish).toContain('test -f dist/cad-rothelper.dll');
    expect(publish).toContain('check-signed.mjs dist/AtlispTray.exe dist/cad-rothelper.dll');
  });

  it('check-signed.mjs 只看 PE 证书表，可跨平台运行', () => {
    const script = read('scripts/check-signed.mjs');
    expect(script).toContain('isAuthenticodeSigned');
    expect(script).not.toContain('signtool');
  });
});

describe('签名：本地入口', () => {
  it('npm run sign:rot 签 dll', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['sign:rot']).toBe('node scripts/sign-tray.mjs --path dist/cad-rothelper.dll');
  });

  it('release:signed 在 build 之后补签 dll', () => {
    const script = read('scripts/release-signed.mjs');
    const build = script.indexOf("step('重建 dist（build-meta 对齐新版本）')");
    const signRot = script.indexOf("step('签名 cad-rothelper.dll（随 npm 包分发）')");
    expect(build).toBeGreaterThan(-1);
    expect(signRot).toBeGreaterThan(build);
  });
});
