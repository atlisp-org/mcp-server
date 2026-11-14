// 编译 src/cad-rothelper.cs → dist/cad-rothelper.dll（edge-js CAD ROT 枚举帮助器）
//
// Windows：使用系统自带的 .NET Framework csc.exe。
// Linux/macOS：使用 dotnet 自带的 Roslyn csc 配合 .NET Framework 4.8 参考程序集
//              交叉编译（与 build-tray.mjs 同一方案），让 Linux 发布机也能把 dll
//              打进 npm 包。非 Windows 平台未安装 .NET SDK 时跳过并告警（CI 友好）；
//              发布机需安装 .NET SDK，否则包内缺 dll，Windows 用户的 CAD 实例发现
//              （ROT）将不可用。
//
// 版本资源（AssemblyInfo）由 writeStamp() 写入：SignPath / Azure 的制品配置对 PE
// 元数据有硬性限制（product-name / product-version / file-version / company-name /
// copyright），没有版本资源的 dll 连签名请求都提交不了。值固定 1.0.0.0，与
// build-tray.mjs 的 writeStamp() 及 signpath/artifact-configuration.xml 三处一致；
// 改产品名/版本/公司/版权时三处必须同步（tests/unit/signpath-artifacts.test.js 守）。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRoslynCsc, ensureNet48References } from './net48-refs.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src', 'cad-rothelper.cs');
const outDir = path.join(root, 'dist');
const output = path.join(outDir, 'cad-rothelper.dll');

function log(message) {
  console.log(`[build:rot] ${message}`);
}

function fail(message) {
  console.error(`[build:rot] ${message}`);
  process.exit(1);
}

/**
 * 生成固定版本的程序集属性文件，供 csc 一起编译。
 *
 * 两个用途：
 *   1. 签名渠道（SignPath / Azure 制品配置）要求 PE 版本资源与声明的一致，
 *      缺了会被判 metadata mismatch；
 *   2. 固定版本 + -deterministic（Roslyn 分支）让源码不变时产物字节一致，
 *      hash 跨版本稳定，杀软信誉才能累积（理由同 build-tray.mjs 的 writeStamp）。
 */
function writeStamp() {
  const content = `[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyTitle("cad-rothelper")]
[assembly: System.Reflection.AssemblyDescription("@lisp MCP Server CAD 实例发现")]
[assembly: System.Reflection.AssemblyCompany("atlisp.cn")]
[assembly: System.Reflection.AssemblyProduct("@lisp MCP Server")]
[assembly: System.Reflection.AssemblyCopyright("Copyright (c) 2026 atlisp.cn")]
[assembly: System.Reflection.AssemblyTrademark("atlisp")]
`;
  const dir = path.join(root, '.cache');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'RotHelperStamp.g.cs');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

const stamp = writeStamp();

if (!fs.existsSync(source)) {
  fail(`找不到源文件：${source}`);
}
fs.mkdirSync(outDir, { recursive: true });

if (process.platform === 'win32') {
  const CANDIDATES = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ];
  const csc = CANDIDATES.find((p) => fs.existsSync(p));
  if (!csc) {
    fail('未找到 csc.exe（需要 .NET Framework v4.0.30319）');
  }
  // 系统自带的是 .NET Framework 老 csc：支持 /codepage，但不支持 Roslyn 的
  // /deterministic、/pathmap，所以 Windows 分支只能保证版本资源正确，
  // 字节级可复现由 Linux/macOS 的 Roslyn 分支负责。
  execFileSync(csc, ['/target:library', '/codepage:65001', `/out:${output}`, source, stamp], {
    stdio: 'inherit',
  });
} else {
  const tool = findRoslynCsc();
  if (!tool) {
    console.warn('[build:rot] 未找到 dotnet，跳过 cad-rothelper.dll 编译（发布机请安装 .NET SDK）');
    process.exit(0);
  }

  const referenceDir = await ensureNet48References(path.join(root, '.cache'), log);
  // 显式引用（与 build-tray.mjs 同一风格）。cad-rothelper.cs 用到
  // System.Runtime.InteropServices/ComTypes/Threading.Tasks 与 dynamic
  // （dynamic 的 CallSite 绑定需要 Microsoft.CSharp）。
  const references = [
    'mscorlib.dll',
    'System.dll',
    'System.Core.dll',
    'Microsoft.CSharp.dll'
  ];

  const args = [
    tool.csc,
    '-nologo',
    '-target:library',
    '-langversion:5',
    '-platform:anycpu',
    '-codepage:65001',
    '-optimize+',
    // 源码不变时产物字节一致（版本资源固定 + 路径映射掉构建机路径），
    // 同 build-tray.mjs：hash 稳定，杀软信誉能跨版本累积。
    '-deterministic',
    `-pathmap:${root}=/atlisp-mcp`,
    `-out:${output}`,
    ...references.map((name) => {
      const reference = path.join(referenceDir, name);
      if (!fs.existsSync(reference)) {
        fail(`缺少参考程序集：${reference}`);
      }
      return `-r:${reference}`;
    }),
    source,
    stamp
  ];

  log(`使用 .NET SDK ${tool.version} 的 Roslyn 编译器交叉编译...`);
  try {
    execFileSync(tool.dotnet, args, { stdio: 'inherit' });
  } catch (error) {
    fail(`编译失败：${error.message}`);
  }
}

if (!fs.existsSync(output)) {
  fail('构建结束但未找到 dist/cad-rothelper.dll');
}
const size = fs.statSync(output).size;
if (size <= 0) {
  fail('生成的 dll 为空。');
}
log(`dist/cad-rothelper.dll 编译完成（${(size / 1024).toFixed(1)} KB）`);
