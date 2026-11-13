// 托盘部署链路的静态守卫。
//
// 真正的行为验证只能在 Windows 上做（build:tray 用 csc langversion:5 编译 +
// 真机跑安装），但那台机器不在 CI 里；这里守住几个「改模板时最容易删掉」的不变式：
//   1. 批量部署脚本解压前必须校验 SHA256，且拿不到清单就不解压；
//   2. 安装 @atlisp/mcp 必须走官方源（镜像版本落后，用镜像装等于降级）；
//   3. 脚本要以 UTF-8 BOM 写出，否则 Windows PowerShell 5.1 会把中文读成乱码；
//   4. 不做远程执行（WinRM/PsExec 在客户端机器上就是「下载并执行」形态）。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tray = fs.readFileSync(path.join(root, 'tray/AtlispTray.cs'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'tray/README.md'), 'utf8');

describe('托盘批量部署脚本', () => {
  it('解压前校验 SHA256，拿不到清单就失败', () => {
    expect(tray).toContain('SHASUMS256.txt');
    expect(tray).toContain('Get-FileHash');
    expect(tray).toContain('if (-not $sums) { Fail');
    expect(tray).toContain("if ($expected -ne $actual) { Fail");
  });

  it('安装走官方源，不用镜像装包', () => {
    expect(tray).toContain("@atlisp/mcp@latest");
    expect(tray).toContain("'--registry=' + $Registry");
    expect(tray).toContain('registry.atlisp.cn');
  });

  it('没有 .NET SDK 时跳过安装脚本并补 VC 运行库（与托盘同策略）', () => {
    expect(tray).toContain('$hasDotnet');
    expect(tray).toContain("$npmArgs += '--ignore-scripts'");
    expect(tray).toContain('vcruntime140.dll');
  });

  it('脚本以 UTF-8 BOM 写出（PS 5.1 才不乱码）', () => {
    expect(tray).toContain('new UTF8Encoding(true)');
  });

  it('不做远程执行', () => {
    expect(tray).not.toMatch(/psexec/i);
    expect(tray).not.toMatch(/Invoke-Command\s+-ComputerName/i);
  });

  it('部署流程带真机自检（require edge-js）', () => {
    expect(tray).toContain("require('edge-js')");
    expect(tray).toContain('RunRuntimeSelfCheckAsync');
  });
});

describe('托盘客户端配置写入', () => {
  it('只合并不覆盖，写前备份，非法 JSON 不动原文件', () => {
    expect(tray).toContain('.bak-');
    expect(tray).toContain('配置文件不是合法 JSON（未改动）');
    expect(tray).toContain('container[ServerName] = BuildEntry');
  });

  it('支持 WorkBuddy 国内版 / 国际版两个配置目录', () => {
    expect(tray).toContain('".workbuddy"');
    expect(tray).toContain('".workbuddy-ai"');
    expect(tray).toContain('MakeWorkBuddy');
    // 复用托盘已启动的服务：纯 url 条目（不写 type），写完要人工点「信任」
    expect(tray).toContain('target.UrlOnly = true');
    expect(tray).not.toContain('StdioType');
    expect(tray).toContain('entry["url"] = "http://127.0.0.1:"');
    expect(tray).toContain('「信任」');
    expect(readme).toContain('.workbuddy-ai');
  });
});

describe('托盘部署文档', () => {
  it('覆盖部署中心 / 客户端接入 / 批量部署', () => {
    expect(readme).toContain('部署中心');
    expect(readme).toContain('claude_desktop_config.json');
    expect(readme).toContain('deploy-atlisp-mcp.ps1');
    expect(readme).toContain('AutoConfigureClients');
  });

  it('记录「立即重试自动部署」（便携版失败不再卡死）', () => {
    expect(readme).toContain('立即重试自动部署');
  });
});
