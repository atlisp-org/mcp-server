import path from 'path';
import fs from 'fs';
import http from 'http';
import https from 'https';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { version } = require(path.join(__dirname, '..', 'package.json'));

import express from 'express';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { cad, onDocumentChanged } from './cad.js';
import { installAtlispConnectHook } from './atlisp-bootstrap.js';
import {  SERVER_NAME, BUILD_META } from './constants.js';
import { log, error as logError, warn as logWarn, closeLog, setLoggingNotify } from './logger.js';
import {  clearCache, RESOURCES } from './handlers/resource-handlers.js';
import * as subMgr from './subscription-manager.js';
import { sessionManager } from './subscription-manager.js';


import config from './config.js';
import { mcpContext, removeSessionServer, sessionServers, createStdioServer } from './mcp-server-state.js';
import { tools, handleToolCall } from './mcp-tools.js';
// 传输层按需加载：stdio 模式不需要 express 路由/WebSocket，省 ~230ms 启动时间。
import { loadPlugins, initPlugins, onPluginChange, startPluginWatcher, stopPluginWatcher, getPlugins } from './plugin-loader.js';
import { registerTool } from './tool-registry.js';
import { broadcastToolListChanged, broadcastResourcesListChanged, broadcastPromptsListChanged, scheduleResourceUpdated } from './mcp-server-state.js';
import { startLocalMemWatcher } from './mem-monitor.js';
// health-reporter / relay-client / error-reporter 只在特定配置下启用，按需加载。


import { acquirePortLock, releasePortLock } from './lockfile.js';
import peerManager from './peer-manager.js';
import { isAuthConfigured } from './auth.js';
import { enableConsoleTimestamp } from './console-timestamp.js';

// 运行时日志每行带时间（stdio 协议走 process.stdout.write，不受影响）
enableConsoleTimestamp();

// 兜底：CommandQueue 清理/去重、worker 重置等产生的 promise rejection 不应杀死服务器进程
process.on('unhandledRejection', (reason) => {
  try { logError?.('[atlisp-mcp] unhandledRejection:', reason?.message || reason); } catch { /* 兜底 handler 自身异常忽略 */ }
});

/* 兜底：漏网的同步异常也不应该让常驻服务直接消失。
   Node 默认行为是打印栈后退出进程（exit 1），长时间运行时（worker 崩溃后的
   管道错误、网络抖动、第三方原生模块）很容易踩到；而托盘/服务管理器只会把状态
   标成 Error，不会自动拉起，用户看到的就是「跑久了就退出」。
   这里记录完整栈（可随错误上报回传）后继续运行；管道对端关闭一类的良性错误
   只记 WARN，避免刷 ERROR。 */
const BENIGN_UNCAUGHT_CODES = new Set([
  'EPIPE', 'ECONNRESET', 'ECANCELED', 'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END', 'ERR_STREAM_PREMATURE_CLOSE',
]);
process.on('uncaughtException', (err) => {
  try {
    const code = err?.code;
    if (code && BENIGN_UNCAUGHT_CODES.has(code)) {
      logWarn?.('[atlisp-mcp] uncaughtException(已忽略):', code);
    } else {
      logError?.('[atlisp-mcp] uncaughtException:', err?.stack || err?.message || String(err));
    }
  } catch { /* 兜底 handler 自身异常忽略 */ }
});

export { tools, handleToolCall } from './mcp-tools.js';
export { loadAtlibFunctionLib } from './handlers/function-handlers.js';

const isMcpScript = process.argv[1]?.includes('atlisp-mcp');
if (isMcpScript) {
    const cliArgs = process.argv.slice(2);

    if (cliArgs.includes('--mem') || cliArgs.includes('--mem-once') || cliArgs.includes('--mem-interval')) {
        const idx = cliArgs.indexOf('--mem-interval');
        const intervalSec = idx >= 0 ? Number(cliArgs[idx + 1]) : 2;
        if (!Number.isFinite(intervalSec) || intervalSec <= 0) {
            console.error('--mem-interval 需要一个正数（秒）');
            process.exit(1);
        }
        const { runMemMonitor } = await import('./mem-monitor.js');
        await runMemMonitor({
            host: process.env.HOST || config.host,
            port: Number(process.env.PORT || config.port),
            apiKey: process.env.MCP_API_KEY || config.apiKey || '',
            ssl: Boolean(config.sslKey && config.sslCert),
            intervalSec,
            intervalMs: intervalSec * 1000,
            once: cliArgs.includes('--mem-once'),
        });
        process.exit(0);
    }

    for (let i = 0; i < cliArgs.length; i++) {
        const arg = cliArgs[i];
        if (arg === '--version' || arg === '-v') {
            console.log(`atlisp-mcp v${version}`);
            process.exit(0);
        } else if (arg === '--help' || arg === '-h') {
            console.log(`
@lisp MCP Server v${version}

Usage: atlisp-mcp [options]

Options:
  -v, --version                Show version number
  -h, --help                   Show this help message
  --transport <type>           Transport: http, stdio, ws (default: http)
  --stdio                      Shorthand for --transport stdio
  --ws                         Shorthand for --transport ws
  --port <port>                HTTP port (default: 8110)
  --host <host>                HTTP host (default: 0.0.0.0)
  --config <path>              Path to config file (default: ~/.atlisp/atlisp.config.json)
  --ssl-key <path>             SSL key file path (enables HTTPS)
  --ssl-cert <path>            SSL certificate file path
  --debug                      Enable debug mode
  --metrics-enabled            Enable /metrics endpoint (true/false)
  --lint-preset <type>         Lint preset: recommended, strict, relaxed
  --lint-config <path>         Path to atlisp-lint.json config file
  --lint-level <level>         Lint level: error, warn, off
  --no-lint                    Disable lint pre-check for eval_lisp
  --lint-off                   Same as --no-lint
  --api-key <key>              API key for authentication
  --client-id <id>             Client identifier for remote health report
  --security-level <type>      Security level: strict, standard, relaxed (default: relaxed)
  --auto-install-atlisp        Auto install/load @lisp core after CAD connects (default)
  --no-auto-install-atlisp     Disable automatic @lisp installation
  --install-autostart          Register server to auto-start after user login
  --uninstall-autostart        Remove auto-start registration
  --autostart-status           Check if auto-start is installed
  --mem                        Terminal memory monitor (polls /health/full, Ctrl+C to exit)
  --mem-interval <sec>         Memory monitor refresh interval (default: 2)
  --mem-once                   Memory monitor single snapshot then exit
  --profile-startup            Print module load time and exit (detailed: npm run profile:startup)

Environment Variables:
  TRANSPORT             Transport mode (http/stdio/ws)
  PORT                  HTTP port (default: 8110)
  HOST                  HTTP host (default: 0.0.0.0)
  MCP_API_KEY           API key for authentication
  ENABLE_SSE            Enable SSE (true/false, default: true)
  DEBUG                 Enable debug logging (true/false)
  DEBUG_FILE            Debug log file path (setting it enables file logging)
  LOG_FILE_ENABLED      Write log/error/warn to file (default: false)
  METRICS_ENABLED       Enable /metrics endpoint (true/false, default: true)
  SSL_KEY_PATH          SSL key file path
  SSL_CERT_PATH         SSL certificate file path
  SECURITY_LEVEL        Security level: strict, standard, relaxed (default: relaxed)
  CONFIG_FILE           Path to config file
  LINT_PRESET           Lint preset (recommended/strict/relaxed)
  LINT_CONFIG_PATH      Path to atlisp-lint.json
  LINT_LEVEL            Lint level (error/warn/off)
  NO_LINT               Disable lint (true/false)
  REQUEST_LOG_ENABLED   Enable request logging (true/false, default: true)
  ERROR_REPORT_ENABLED  Report ERROR logs to atlisp.cn (true/false, default: true)
  ERROR_REPORT_URL      Error report endpoint (default: https://atlisp.cn/api/error/report)
  CORS_ORIGIN           CORS origin (default: https://atlisp.cn)
  CLIENT_ID             Client identifier for remote health report
  RATE_LIMIT_WINDOW     Rate limit window in ms (default: 60000)
  RATE_LIMIT_MAX        Max requests per window (default: 100)

Examples:
  atlisp-mcp                           Start HTTP server on port 8110
  atlisp-mcp --port 3000               Start HTTP server on port 3000
  atlisp-mcp --stdio                   Start in stdio mode for MCP clients
  atlisp-mcp --mem                     Watch server memory usage in the terminal
  atlisp-mcp --mem --mem-once          Print one memory snapshot and exit
  atlisp-mcp --config ~/my.json        Use custom config file
  atlisp-mcp --debug                   Enable debug output
  atlisp-mcp --ssl-key key.pem --ssl-cert cert.pem  Start HTTPS server
  TRANSPORT=stdio atlisp-mcp           Via env var for stdio mode
  TRANSPORT=ws atlisp-mcp              Via env var for WebSocket mode

API Endpoints:
  GET  /health         Health check
  GET  /metrics        Prometheus metrics (if enabled)
  POST /mcp            MCP JSON-RPC endpoint
  GET  /sse            Server-Sent Events endpoint
  POST /message        SSE message endpoint
  WS   /ws             WebSocket endpoint
  POST /config/reload  Reload configuration

For more info: https://atlisp.cn
`);
            process.exit(0);
        } else if (arg === '--transport' && cliArgs[i + 1]) {
            process.env.TRANSPORT = cliArgs[++i];
        } else if (arg === '--stdio') {
            process.env.TRANSPORT = 'stdio';
        } else if (arg === '--ws') {
            process.env.TRANSPORT = 'ws';
        } else if (arg === '--port' && cliArgs[i + 1]) {
            process.env.PORT = cliArgs[++i];
        } else if (arg === '--host' && cliArgs[i + 1]) {
            process.env.HOST = cliArgs[++i];
        } else if (arg === '--config' && cliArgs[i + 1]) {
            process.env.CONFIG_FILE = cliArgs[++i];
        } else if (arg === '--debug') {
            process.env.DEBUG = 'true';
        } else if (arg === '--lint-preset' && cliArgs[i + 1]) {
            process.env.LINT_PRESET = cliArgs[++i];
        } else if (arg === '--lint-config' && cliArgs[i + 1]) {
            process.env.LINT_CONFIG_PATH = cliArgs[++i];
        } else if (arg === '--lint-level' && cliArgs[i + 1]) {
            process.env.LINT_LEVEL = cliArgs[++i];
        } else if (arg === '--no-lint' || arg === '--lint-off') {
            process.env.NO_LINT = 'true';
        } else if (arg === '--security-level' && cliArgs[i + 1]) {
            process.env.SECURITY_LEVEL = cliArgs[++i];
        } else if (arg === '--ssl-key' && cliArgs[i + 1]) {
            process.env.SSL_KEY_PATH = cliArgs[++i];
        } else if (arg === '--ssl-cert' && cliArgs[i + 1]) {
            process.env.SSL_CERT_PATH = cliArgs[++i];
        } else if (arg === '--api-key' && cliArgs[i + 1]) {
            process.env.MCP_API_KEY = cliArgs[++i];
        } else if (arg === '--client-id' && cliArgs[i + 1]) {
            process.env.CLIENT_ID = cliArgs[++i];
        } else if (arg === '--metrics-enabled' && cliArgs[i + 1]) {
            process.env.METRICS_ENABLED = cliArgs[++i];
        } else if (arg === '--profile-startup') {
            // 静态 import 先于模块体执行，此处 performance.now() 即「进程启动 + 全部模块加载」耗时。
            console.error(`[profile] 模块加载完成: ${performance.now().toFixed(0)}ms（含 Node 启动）`);
            console.error('[profile] 逐模块耗时: npm run profile:startup');
            process.exit(0);
        } else if (arg === '--install-autostart') {
            const { installAutostart } = await import('./autostart.js');
            installAutostart();
            process.exit(0);
        } else if (arg === '--uninstall-autostart') {
            const { uninstallAutostart } = await import('./autostart.js');
            uninstallAutostart();
            process.exit(0);
        } else if (arg === '--autostart-status') {
            const { autostartStatus } = await import('./autostart.js');
            const s = autostartStatus();
            if (s.installed) {
                console.error(`自动启动: 已安装`);
                console.error(`  命令: ${s.fullCommand || s.command}`);
                if (s.trayInstalled) {
                    console.error('  注意: 托盘也注册了开机自启（atlisp-mcp-tray），两者会抢同一个端口');
                }
            } else {
                console.error(`自动启动: 未安装`);
                if (s.trayInstalled) console.error('  （托盘自启已安装：atlisp-mcp-tray）');
            }
            process.exit(0);
        }
    }
}

if (config.apiKey) log('API Key authentication enabled');

const { setLocale } = await import('./i18n.js');
setLocale(config.locale || 'zh-CN');

// 连上 CAD 后必须检查 @lisp 是否已安装，未安装则自动安装/加载（AUTO_INSTALL_ATLISP=true）。
// 钩子挂在 cad.js 的连接事件上，覆盖 open_cad / connect_cad / 自动连接 / handler 内直接
// cad.connect() / 连接池切换实例等全部路径。
void installAtlispConnectHook();

if (config.autoConnect) {
    log('Attempting to connect to CAD on startup...');
    const { ensureCadConnected } = await import('./handler-utils.js');
    ensureCadConnected().then(() => {
        log(`Auto-connected to CAD: ${cad.getPlatform()} ${cad.getVersion()}`);
        console.error(`已自动连接到 CAD: ${cad.getPlatform()} ${cad.getVersion()}`);
    }).catch((e) => {
        log(`Auto-connect failed: ${e.message}`);
    });
}

export async function startServer() {
    const startTime = Date.now();
    const _memBefore = process.memoryUsage();

    console.error('\n========== @lisp MCP Server 启动 ==========');
    console.error(`版本: ${version}`);
    if (BUILD_META && BUILD_META.version !== version) {
        console.error(`⚠ dist 由 v${BUILD_META.version} 构建（${BUILD_META.commit || 'unknown'}），` +
            `与 package.json v${version} 不一致：请重新运行 npm run build 后再发布`);
    }
    console.error(`Node.js: ${process.version}`);
    console.error(`平台: ${process.platform} ${process.arch}`);
    console.error(`PID: ${process.pid}`);
    console.error(`工作目录: ${process.cwd()}`);
    console.error('');

    // ERROR 日志上报：尽早启用，覆盖后续插件/peer/CAD 初始化阶段的错误
    const { startErrorReporter } = await import('./error-reporter.js');
    startErrorReporter();

    // 加载插件
    console.error('[1/6] 加载插件...');
    await loadPlugins();
    initPlugins({ cad, config, log, registerTool, tools });
    const pluginCount = getPlugins().length;
    console.error(`  ✓ 已加载 ${pluginCount} 个插件`);

    // 启动 Peer 发现
    console.error('[2/6] 启动 Peer 发现...');
    peerManager.start();
    console.error(`  ✓ Peer 发现已启动 (端口: ${config.peerDiscovery?.port || 9811})`);

    // Watch for plugin file changes
    onPluginChange((type, name) => {
        log(`Plugin changed: ${type} ${name}`);
        broadcastToolListChanged();
        broadcastResourcesListChanged();
        broadcastPromptsListChanged();
    });
    startPluginWatcher();

    // Watch external prompt files for changes
    let promptsWatcher = null;
    try {
        const promptsDir = path.join(__dirname, '..', 'prompts');
        if (fs.existsSync(promptsDir)) {
            promptsWatcher = fs.watch(promptsDir, (eventType, filename) => {
                if (filename && filename.endsWith('.json')) {
                    log(`Prompt changed: ${filename}`);
                    broadcastPromptsListChanged();
                }
            });
            console.error('  ✓ Prompt 目录监听已启用');
        }
    } catch (e) {
        logError(`Failed to start prompt watcher: ${e.message}`);
    }

    // 显示配置信息
    console.error('\n[3/6] 配置信息:');
    console.error(`  传输模式: ${config.transport}`);
    console.error(`  端口: ${config.port}`);
    console.error(`  主机: ${config.host}`);
    console.error(`  安全级别: ${config.securityLevel || 'relaxed'}`);
    console.error(`  Lint 预设: ${config.lintPreset || 'recommended'}`);
    console.error(`  自动连接: ${config.autoConnect ? '是' : '否'}`);
    console.error(`  @lisp 自动安装: ${config.autoInstallAtlisp ? '是' : '否'}`);
    console.error(`  API Key: ${config.apiKey ? '已启用' : '未设置'}`);
    console.error(`  调试模式: ${process.env.DEBUG === 'true' || process.env.DEBUG === '1' ? '是' : '否'}`);

    // 显示工具信息
    console.error('\n[4/6] 工具注册:');
    console.error(`  ✓ 已注册 ${tools.length} 个工具`);

    // 显示资源信息
    console.error('\n[5/6] 资源列表:');
    console.error(`  ✓ ${Object.keys(RESOURCES).length} 个资源 URI`);

    if (config.transport === 'stdio') {
        const mcpServer = createStdioServer({ tools, handleToolCall });
        const transport = new StdioServerTransport();
        const sessionId = 'stdio-session';
        sessionManager.createSession(sessionId);
        await mcpContext.run({ sessionId }, async () => {
            await mcpServer.connect(transport);
        });
        console.error('\n[6/6] 服务器就绪:');
        console.error(`  ${SERVER_NAME} 运行在 stdio 模式`);

        subMgr.setNotify((uri, _data) => {
            mcpServer.sendResourceUpdated({ uri }).catch(err => {
                logError(`Failed to send resource update: ${err.message}`);
            });
        });
    } else {
        const app = express();
        const { setupRoutes } = await import('./routes.js');

        // streamable-http 模式下由 setupStreamableHttpRoutes 注册 /mcp，避免被默认路由抢先匹配
        setupRoutes(app, { registerMcpRoutes: config.transport !== 'streamable-http' });
        setLoggingNotify((level, message) => {
            for (const [sid, { server }] of sessionServers) {
                server.sendLoggingMessage({ level, data: message }, sid).catch(() => {});
            }
        });

        subMgr.setNotify((uri, _data) => {
            scheduleResourceUpdated(uri);
            for (const session of sessionManager.listActive()) {
                sessionManager.sendToClient(session.clientId, 'resource_updated', { uri });
            }
        });

        if (config.transport === 'streamable-http') {
            const { initStreamableHttpServer, setupStreamableHttpRoutes } = await import('./streamable-http.js');
            await initStreamableHttpServer();
            setupStreamableHttpRoutes(app);
        }

        const useSsl = !!(config.sslKey && config.sslCert);
        let httpsServer;
        if (useSsl) {
            const sslOptions = {
                key: fs.readFileSync(config.sslKey, 'utf-8'),
                cert: fs.readFileSync(config.sslCert, 'utf-8'),
            };
            httpsServer = https.createServer(sslOptions, app);
            console.error('  ✓ SSL 已启用');
        }

        const rawServer = httpsServer || http.createServer(app);
        /* Node 默认 keepAliveTimeout = 5s。浏览器会复用空闲连接，如果它挑中的
           正是服务端刚关掉的那条，请求直接失败（`ERR_EMPTY_RESPONSE` /
           `Failed to fetch`），而 POST 不会自动重试——症状是「偶发连不上，
           刷新一下又好」。把服务端的空闲超时放到远大于浏览器的复用窗口；
           headersTimeout 必须比 keepAliveTimeout 大，否则连接在收头阶段被切。 */
        rawServer.keepAliveTimeout = 65_000;
        rawServer.headersTimeout = 70_000;
        const { createWebSocketServer } = await import('./websocket-transport.js');
        createWebSocketServer(rawServer);

        const isLoopbackHost = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(config.host);
        if (!isLoopbackHost && !isAuthConfigured(config)) {
            console.error('\n⚠ 安全警告: 未配置 API Key 却绑定到非回环地址 ' + config.host);
            console.error('  任何能访问该地址的网络客户端都可执行任意 CAD/LISP 操作。');
            console.error('  请设置 MCP_API_KEY，或使用 --host 127.0.0.1 仅限本机访问。\n');
        }

        const lock = acquirePortLock(config.port, config.host);
        if (!lock.ok) {
            console.error(`\n错误: 端口 ${config.port} 已被另一个 atlisp-mcp 实例占用`);
            console.error(`  PID: ${lock.pid}`);
            if (lock.started) console.error(`  启动时间: ${lock.started}`);
            console.error(`请选择其他端口 (--port) 或结束占用进程后重试。\n`);
            process.exit(1);
        }

        /* listen 的异步失败必须显式处理：没有这个 handler 时 EADDRINUSE 会落到
           全局 uncaughtException，被「兜底不退出」逻辑吞掉——进程活着但没在监听，
           托盘只看到「已启动」，用户却怎么也连不上（2026-11-12 22:19 的日志：
           8110 被从 10-02 起就没退出的旧实例 PID 1680 占着，每次重启都失败）。
           锁文件只覆盖「新版本实例」，旧版本/其它程序占端口只能靠这里报清楚。 */
        rawServer.on('error', (err) => {
            if (err && err.code === 'EADDRINUSE') {
                console.error(`\n错误: 端口 ${config.host}:${config.port} 已被占用（EADDRINUSE）。`);
                console.error('通常是一个没有退出的旧 atlisp-mcp 实例。查占用者并结束：');
                console.error(`  netstat -ano | findstr :${config.port}`);
                console.error('  taskkill /PID <PID> /F');
                console.error(`或换端口启动: atlisp-mcp --port <其它端口>\n`);
            } else {
                console.error(`\n错误: HTTP 服务启动失败: ${err?.message || err}\n`);
            }
            releasePortLock(config.port);
            process.exit(1);
        });

        // 内存变化监控：RSS/堆变化超过阈值时输出到终端（shutdown 时停止）
        let stopMemWatcher = null;

        const httpServer = rawServer.listen(config.port, config.host, async () => {
            const proto = useSsl ? 'https' : 'http';
            const mode = config.transport === 'ws' ? 'WebSocket' : config.transport === 'streamable-http' ? 'Streamable HTTP' : '多会话';

            console.error('\n[6/6] 服务器就绪:');
            console.error(`  ✓ ${proto}://${config.host}:${config.port} (${mode}模式)`);
            console.error(`  ✓ PID: ${process.pid}`);
            console.error(`  ✓ 运行时间: ${((Date.now() - startTime) / 1000).toFixed(1)}s`);

            // 显示内存使用情况
            const memAfter = process.memoryUsage();
            console.error('\n内存使用:');
            console.error(`  RSS: ${(memAfter.rss / 1024 / 1024).toFixed(1)} MB`);
            console.error(`  堆已用: ${(memAfter.heapUsed / 1024 / 1024).toFixed(1)} MB`);
            console.error(`  堆总计: ${(memAfter.heapTotal / 1024 / 1024).toFixed(1)} MB`);
            console.error(`  外部: ${(memAfter.external / 1024 / 1024).toFixed(1)} MB`);

            console.error('\n==========================================\n');

            // 暂时关闭健康上报（atlisp.cn 遥测），需要时恢复此行
            // startHealthReporter();

            // 内存变化监控：每 heartbeatInterval（默认 15s）采样，RSS/堆变化 ≥1MB 时打印一行
            stopMemWatcher = startLocalMemWatcher({ intervalMs: config.heartbeatInterval, thresholdMB: 1 });

            /* 后台中继：配置过（页面配对过 / RELAY_TOKEN）就连服务端。
               没有配置时是 no-op，不影响纯本地使用。 */
            try {
                const { startRelayClient } = await import('./relay-client.js');
                startRelayClient();
            } catch (e) {
                logError(`[relay] 启动失败: ${e.message}`);
            }
        });

        async function shutdown(signal) {
            console.error(`\n收到 ${signal}，正在优雅关闭...`);
            const { stopRelayClient } = await import('./relay-client.js');
            stopRelayClient();
            const { stopHealthReporter } = await import('./health-reporter.js');
            stopHealthReporter();
            const { stopErrorReporter } = await import('./error-reporter.js');
            await stopErrorReporter();
            if (stopMemWatcher) { stopMemWatcher(); stopMemWatcher = null; }
            stopPluginWatcher();
            peerManager.stop();
            if (promptsWatcher) { promptsWatcher.close(); promptsWatcher = null; }
            sessionManager.closeAll();
            for (const [sid] of sessionServers) {
                removeSessionServer(sid);
            }
            const { closeStreamableHttpServer } = await import('./streamable-http.js');
            await closeStreamableHttpServer();
            releasePortLock(config.port);
            await cad.disconnect();
            closeLog();
            httpServer.close(() => {
                if (httpsServer) httpsServer.close(() => process.exit(0));
                else process.exit(0);
            });
            setTimeout(() => process.exit(1), 5000);
        }
        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('exit', () => releasePortLock(config.port));
    }
}

    onDocumentChanged((info) => {
        const uris = [
            'atlisp://dwg/name',
            'atlisp://dwg/path',
            'atlisp://cad/dwgs',
            'atlisp://dwg/tbl',
            'atlisp://dwg/entities',
            'atlisp://dwg/block-refs',
            'atlisp://dwg/text-content',
            'atlisp://dwg/groups',
            'atlisp://dwg/frames',
        ];
        for (const uri of uris) {
            clearCache(uri);
            subMgr.notify(uri, { docName: info.docName, docPath: info.docPath });
        }
    });

if (!process.env.VITEST) {
    await startServer();
}

export { CAD_PLATFORMS, FILE_EXTENSIONS } from './constants.js';
export const LOG_LEVELS = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'];