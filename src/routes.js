import os from 'os';
import v8 from 'v8';
import 'express';
import { randomUUID, createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import iconv from 'iconv-lite';
import config, { reloadConfig } from './config.js';
import { log, error as logError, logRequest, logResponse } from './logger.js';
import { cad } from './cad.js';
import { pool } from './cad-pool.js';
import peerManager from './peer-manager.js';
import { sessionManager } from './subscription-manager.js';

import { mcpContext, getOrCreateSessionServer, removeSessionServer, sessionServers, touchSession } from './mcp-server-state.js';
import { SseSession, parseLastEventId } from './sse-session.js';
import { subscribeEvents, unsubscribeEvents } from './cad-event-bus.js';
import { metrics, trackRequest, trackMcpMethod } from './metrics.js';
import { createRateLimitMiddleware, getRateLimitStatus, resetRateLimit } from './rate-limiter.js';
import { getVisibleToolsAsync, READ_ONLY_TOOLS } from './tools/index.js';
import { getApiKeyRole, canAccess, resolveApiKeyRole } from './auth.js';
import { SERVER_VERSION } from './constants.js';
import { pairRelay, unpairRelay, getRelayStatus } from './relay-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlDir = path.join(__dirname, 'html');

/* /health 主动探测 CAD 的超时上限。
   - `?probe=1`（显式探测，给编排/peers 用）允许等 8s：实测「冷启动首次 ping」
     与「CAD 刚忙完」都能到 3.5s 以上，3s 会把**正常**的 CAD 判成 down；
   - 普通 /health 只等 HEALTH_FAST_PROBE_MS：托盘的健康检查 HTTP 超时是 2s，
     服务端如果为了 ping 把请求拖到 8s，托盘就会判成「无响应 → 启动中」，
     状态行在「运行中 / 启动中」之间来回跳（真机踩过）。
   两者都可用 HEALTH_PROBE_TIMEOUT_MS / HEALTH_FAST_PROBE_MS 覆盖。 */
const HEALTH_PROBE_TIMEOUT_MS = 8000;
const HEALTH_FAST_PROBE_MS = 1200;

/* 普通 /health 的探测去重：同一时刻只允许一个 ping 在途，且 CAD 忙（命令队列
   非空）时不再往里塞 ping —— 否则 ping 会排在长命令后面，既必然超时又把队列
   越堆越长。此时直接返回缓存状态（status=busy），HTTP 依然是 200。 */
let healthProbeInFlight = false;


function loadHtml(name, replacements = {}) {
    if (!htmlCache[name]) {
        htmlCache[name] = fs.readFileSync(path.join(htmlDir, `${name}.html`), 'utf-8');
    }
    let html = htmlCache[name];
    for (const [key, value] of Object.entries(replacements)) {
        html = html.replaceAll(`__${key}__`, String(value));
    }
    return html;
}

const htmlCache = {};

let cachedToolsJson = null; let cachedToolsJsonAt = 0;
async function getToolsJson() {
    if (cachedToolsJson && Date.now() - cachedToolsJsonAt < 30000) return cachedToolsJson;
    cachedToolsJson = JSON.stringify((await getVisibleToolsAsync()).map(t => ({
        name: t.name, description: t.description, inputSchema: t.inputSchema
    })));
    cachedToolsJsonAt = Date.now();
    return cachedToolsJson;
}

const mcpLimiter = createRateLimitMiddleware();
const pendingMcpRequests = new Map();

const JSON_CONTENT_TYPES = ['application/json', 'application/json-rpc', 'application/vnd.api+json'];

export function createJsonBodyParser() {
    return async (req, res, next) => {
        const ct = (req.headers['content-type'] || '').toLowerCase();
        if (!JSON_CONTENT_TYPES.some(t => ct.startsWith(t))) return next();
        try {
            const chunks = [];
            for await (const chunk of req) {
                chunks.push(chunk);
            }
            const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
            if (totalLength > 10 * 1024 * 1024) {
                throw new Error('Request body too large');
            }
            const buf = Buffer.concat(chunks);
            const m = ct.match(/charset\s*=\s*([^\s;]+)/i);
            let charset = m ? m[1].toLowerCase() : 'utf-8';
            const charsetMap = { 'gb2312': 'gbk', 'gb18030': 'gbk', 'gbk': 'gbk', '936': 'gbk' };
            charset = charsetMap[charset] || charset;
            const str = iconv.decode(buf, charset);
            req.body = JSON.parse(str);
            next();
        } catch (e) {
            res.status(400).json({ error: 'Invalid JSON body', message: e.message });
        }
    };
}

export function createLoggingMiddleware() {
    return (req, res, next) => {
        log(`${req.method} ${req.path}`, { method: req.method, path: req.path, query: req.query });
        next();
    };
}

function extractBearerKey(req) {
    const auth = req.get('Authorization');
    if (!auth) return null;
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : auth.trim();
}

function isLoopbackRequest(req) {
    // 用 TCP 源地址，不看 X-Forwarded-For（可伪造）。
    const ip = (req.socket && req.socket.remoteAddress) || req.ip || '';
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function createAuthMiddleware() {
    // 公开端点：仅保留监控与静态文档。管理/调试类端点（/debug、/health/full 等）
    // 必须经过鉴权，避免泄露会话/内存/环境等运行态信息。
    const PUBLIC_PATHS = ['/health', '/metrics', '/api/docs', '/playground', '/go',
                          '/api/relay/pair', '/api/relay/status', '/api/relay/unpair'];
    return (req, res, next) => {
        // Public GET endpoints are unrestricted
        if (req.method === 'OPTIONS' || PUBLIC_PATHS.includes(req.path)) return next();

        // **回环地址放行**：本机浏览器页面（/agent/chat、/workflow-editor）永远
        // 拿不到 MCP_API_KEY，配了 key 之后它们连一次探测都过不去（401），表现为
        // 「本机 MCP 明明是通的，页面却说连不上」。浏览器这条路的边界是 CORS
        // 白名单（localhost / *.atlisp.cn），key 的作用是挡住**局域网**调用方。
        //
        // 先解析 key 再放行：本机带 admin key 的调用仍需拿到 role（否则
        // /config/reload、/peers/* 这类 admin 端点会对本机管理端返回 403）。
        const key = extractBearerKey(req);
        const role = resolveApiKeyRole(key, config);
        if (role) {
            req.apiKey = key;
            req.role = role;
            return next();
        }

        if (isLoopbackRequest(req)) return next();

        return res.status(401).json({ error: 'Unauthorized' });
    };
}

function createAdminMiddleware() {
    return (req, res, next) => {
        if (req.role === 'admin') return next();
        return res.status(403).json({ error: 'Forbidden: admin role required' });
    };
}

function originMatches(pattern, origin) {
    if (pattern === '*') return true;
    if (!origin) return false;
    const getHost = s => s.replace(/^https?:\/\//, '').replace(/:\d+$/, '').toLowerCase();
    const oHost = getHost(origin);
    const pHost = getHost(pattern);
    if (pHost.startsWith('*.')) {
        const suffix = pHost.slice(1);
        return oHost === suffix.slice(1) || oHost.endsWith(suffix);
    }
    return oHost === pHost;
}

export function createCorsMiddleware() {
    return (req, res, next) => {
        if (!config.enableCors) return next();
        const allowedOrigins = (config.corsOrigin || '').split(',').map(s => s.trim()).filter(Boolean);
        const allowAll = allowedOrigins.includes('*');
        const origin = req.headers.origin;
        const isPnaPreflight = req.method === 'OPTIONS' && req.headers['access-control-request-private-network'] === 'true';
        if (allowAll) {
            if (isPnaPreflight && origin) {
                res.setHeader('Access-Control-Allow-Origin', origin);
                res.setHeader('Vary', 'Origin');
            } else {
                res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
            }
        } else if (origin && allowedOrigins.some(p => originMatches(p, origin))) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
        } else if (!origin) {
            res.setHeader('Access-Control-Allow-Origin', allowedOrigins[0] || '*');
        } else {
            return res.status(403).json({ error: 'Origin not allowed' });
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, CONNECT');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, mcp-session-id, last-event-id');
        res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id, content-type, x-accel-buffering');
        res.setHeader('Access-Control-Max-Age', '86400');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (req.method === 'OPTIONS') return res.status(204).end();
        next();
    };
}

/** 500 响应默认不回显内部错误（路径/堆栈可能泄露）；debug 模式才带 message。 */
function sendInternalError(res, err) {
    const body = { error: 'Internal server error' };
    if (config.debug && err?.message) body.message = err.message;
    res.status(500).json(body);
}

export function createErrorHandler() {
    return (err, req, res, _next) => {
        logError(`Unhandled error: ${err.message}`, { stack: err.stack, path: req.path });
        sendInternalError(res, err);
    };
}

function authorizeRequest(req, toolName) {
    if (req.role) {
        return canAccess(req.role, toolName);
    }
    const role = getApiKeyRole(extractBearerKey(req), config);
    return canAccess(role, toolName);
}

function createRbacMiddleware() {
    return (req, res, next) => {
        // JSON-RPC 批量请求（数组）也要逐个校验，否则 viewer 可用 [{...tools/call...}] 绕过 RBAC
        const bodies = Array.isArray(req.body) ? req.body : [req.body];
        for (const body of bodies) {
            if (body && body.method === 'tools/call' && body.params && body.params.name) {
                const toolName = body.params.name;
                if (!authorizeRequest(req, toolName)) {
                    return res.status(403).json({
                        jsonrpc: '2.0',
                        id: body.id || null,
                        error: { code: -32000, message: 'Forbidden: insufficient permissions' }
                    });
                }
            }
        }
        next();
    };
}

export function setupRoutes(app, { registerMcpRoutes = true } = {}) {
    app.use(createJsonBodyParser());
    app.use(createLoggingMiddleware());
    // CORS 必须在鉴权之前：否则配置了 API Key 时，浏览器预检 OPTIONS 会被 401/403
    // 直接拒绝且不带 CORS 头，跨域请求一步都走不出去。
    app.use(createCorsMiddleware());
    app.use(createAuthMiddleware());

    app.use((req, res, next) => {
        const start = Date.now();
        res.on('finish', () => {
            logRequest(req);
            logResponse(req, res, Date.now() - start);
        });
        trackRequest();
        next();
    });

    app.get('/health', async (req, res) => {
        /* 探测策略：
           - 已连接（缓存 connected=true）→ 每次都 ping，维持原有的"活性探测"语义；
           - 未连接时**默认不探测**（保持快速返回），但支持 `?probe=1` 主动探测。
           为什么需要后者：新进程在第一次 CAD 命令之前，`connected` 还是初始值 false，
           于是 /health 会一直说"未连接"，而同一时刻 dwg/name、frames、block-refs 都能
           正常返回（实测踩过：重启后监控/编排据此误判 CAD 掉线）。
           同时把语义拆清楚：`connected` 仍是**缓存状态**，新增 `status`（ready/down/unknown）
           与 `probed`，消费者不必再拿 connected 当"现在能不能用"。 */
        const wantProbe = req.query.probe === '1' || req.query.probe === 'true';
        let cadResponseTime = 0;
        let probed = false;
        let probeOk = null;
        let probeSkipped = false;

        let probeTimedOut = false;

        const queueSize = cad._getQueueSize ? cad._getQueueSize() : 0;
        /* 命令出队后 pending 仍在 worker 侧执行时队列为空但 CAD 正忙：
           此时再发 ping 只会排队等当前命令结束（必然超时），直接按“忙碌”返回。 */
        const commandInFlight = cad._hasCommandInFlight ? cad._hasCommandInFlight() : false;
        if (cad.connected || wantProbe) {
            /* 忙时（队列非空、真实命令在途）或已有 ping 在途时不排队探测：
               直接按“忙碌”返回，保证 /health 的响应时间远小于托盘 2s 的 HTTP 超时。 */
            probeSkipped = !wantProbe && (queueSize > 0 || commandInFlight || healthProbeInFlight);
            if (!probeSkipped) {
                const t0 = Date.now();
                const envTimeout = Number(process.env.HEALTH_PROBE_TIMEOUT_MS) > 0
                    ? Number(process.env.HEALTH_PROBE_TIMEOUT_MS)
                    : HEALTH_PROBE_TIMEOUT_MS;
                const fastTimeout = Number(process.env.HEALTH_FAST_PROBE_MS) > 0
                    ? Number(process.env.HEALTH_FAST_PROBE_MS)
                    : HEALTH_FAST_PROBE_MS;
                const timeoutMs = wantProbe ? envTimeout : fastTimeout;
                /* 超时用哨兵区分「探测失败」与「探测超时」：worker 卡住时 ping 可能很久不回，
                   但把超时当成 down 是**误报**（CAD 可能只是慢），语义必须是 timeout/unknown。 */
                const TIMEOUT = Symbol('probe-timeout');
                healthProbeInFlight = true;
                try {
                    /* ping 内部已吞异常（失败返回 false） */
                    const r = await Promise.race([
                        Promise.resolve(cad.ping()).then(v => Boolean(v)).catch(() => false),
                        new Promise(resolve => setTimeout(() => resolve(TIMEOUT), timeoutMs)),
                    ]);
                    if (r === TIMEOUT) probeTimedOut = true;
                    else probeOk = r;
                } catch (e) {
                    logError('health ping 失败:', e.message);
                    probeOk = false;
                } finally {
                    healthProbeInFlight = false;
                }
                probed = true;
                cadResponseTime = Date.now() - t0;
            }
        }
        const cadStatus = probeSkipped
            ? ((queueSize > 0 || commandInFlight) ? 'busy' : 'unknown')
            : probeOk === true ? 'ready' : probeOk === false ? 'down' : probeTimedOut ? 'timeout' : 'unknown';

        const memUsage = process.memoryUsage();
        const cpuUsage = process.cpuUsage();

        let sseCount = 0;
        try { sseCount = sessionManager?.count?.() || 0; } catch (e) { logError('获取 SSE 会话数失败:', e.message); }
        res.json({
            status: 'ok',
            cad: {
                connected: cad.connected,
                /* 缓存状态（向后兼容）与真实探测结果分开表达 */
                status: cadStatus,
                probed,
                platform: cad.getPlatform ? cad.getPlatform() : null,
                version: cad.getVersion ? cad.getVersion() : null,
                responseTime: cadResponseTime,
                commandQueueSize: queueSize,
                restartCount: cad._getRestartCount ? cad._getRestartCount() : 0
            },
            system: {
                uptime: process.uptime(),
                memory: {
                    rss: Math.round(memUsage.rss / 1024 / 1024),
                    heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
                    heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024)
                },
                cpu: {
                    user: cpuUsage.user,
                    system: cpuUsage.system
                }
            },
            mcp: {
                sessions: sessionServers.size,
                tools: (await getVisibleToolsAsync()).length,
                sseSessions: sseCount
            },
            pool: {
                total: pool ? pool.getStats().total : 0,
                active: pool ? pool.getStats().active : null,
                instances: pool ? pool.getStats().instances : [],
            }
        });
    });

    app.get('/go', (req, res) => {
        const remoteUrl = 'https://atlisp.cn/agent';
        const cid = config.clientId || os.hostname();
        res.redirect(302, `${remoteUrl}?clientId=${encodeURIComponent(cid)}`);
    });

    app.get('/health/full', async (req, res) => {
        const memUsage = process.memoryUsage();
        // heapSizeLimit 不在 process.memoryUsage() 里，必须走 v8
        const heapSizeLimit = v8.getHeapStatistics().heap_size_limit;
        const poolStats = pool ? pool.getStats() : {};
        let sseCount = 0;
        try { sseCount = sessionManager?.count?.() || 0; } catch (e) { logError('获取 SSE 会话数失败:', e.message); }
        res.json({
            status: 'ok', timestamp: new Date().toISOString(),
            cad: { connected: cad.connected, platform: cad.getPlatform?.(), version: cad.getVersion?.(), commandQueueSize: cad._getQueueSize ? cad._getQueueSize() : 0, restartCount: cad._getRestartCount ? cad._getRestartCount() : 0 },
            system: {
                uptime: process.uptime(),
                memory: {
                    rssMB: Math.round(memUsage.rss / 1024 / 1024),
                    heapUsedMB: Math.round(memUsage.heapUsed / 1024 / 1024),
                    heapTotalMB: Math.round(memUsage.heapTotal / 1024 / 1024),
                    externalMB: Math.round(memUsage.external / 1024 / 1024),
                    arrayBuffersMB: Math.round((memUsage.arrayBuffers || 0) / 1024 / 1024),
                    heapLimitMB: Math.round(heapSizeLimit / 1024 / 1024),
                    heapUsedPct: heapSizeLimit
                        ? Number(((memUsage.heapUsed / heapSizeLimit) * 100).toFixed(1))
                        : null,
                },
                cpu: process.cpuUsage(),
            },
            mcp: { sessions: sessionServers.size, tools: (await getVisibleToolsAsync()).length, sseSessions: sseCount },
            pool: poolStats,
        });
    });

    if (config.metricsEnabled) {
        app.get('/metrics', (req, res) => {
            res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
            res.send(metrics.getMetrics());
        });
    }

    app.post('/config/reload', createAdminMiddleware(), (req, res) => {
        const success = reloadConfig();
        if (success) {
            log('Configuration reloaded');
            res.json({ status: 'ok', message: 'Configuration reloaded' });
        } else {
            res.status(500).json({ error: 'Failed to reload configuration' });
        }
    });

    app.get('/rate-limit/status', (req, res) => {
        const apiKey = extractBearerKey(req);
        const status = getRateLimitStatus(apiKey);
        res.json({
            limit: status.limit,
            remaining: status.remaining,
            resetIn: Math.ceil(status.resetIn / 1000)
        });
    });

    app.post('/rate-limit/reset', createAdminMiddleware(), (req, res) => {
        const apiKey = extractBearerKey(req);
        resetRateLimit(apiKey);
        res.json({ status: 'ok', message: 'Rate limit reset' });
    });

    app.get('/api/docs', async (req, res) => {
        const html = loadHtml('api-docs', {
            VERSION: SERVER_VERSION,
            TOOLS_COUNT: (await getVisibleToolsAsync()).length,
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    });

    app.get('/debug', async (req, res) => {
        const memUsage = process.memoryUsage();
        const uptime = process.uptime();
        let cadConnected = false;
        let cadStatusText = 'Disconnected';
        if (cad.connected) {
            cadConnected = true;
            cadStatusText = `Connected - ${cad.getPlatform ? cad.getPlatform() : 'unknown'} ${cad.getVersion ? cad.getVersion() : 'unknown'}`;
        }
        const html = loadHtml('debug', {
            UPTIME_MIN: Math.floor(uptime / 60),
            MEMORY_RSS_MB: Math.round(memUsage.rss / 1024 / 1024),
            HEAP_USED_MB: Math.round(memUsage.heapUsed / 1024 / 1024),
            SESSIONS_COUNT: sessionServers.size,
            CAD_STATUS_CLASS: cadConnected ? 'status-ok' : 'status-error',
            CAD_STATUS_TEXT: cadStatusText,
            TOOLS_COUNT: (await getVisibleToolsAsync()).length,
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    });

    app.get('/playground', async (req, res) => {
        const html = loadHtml('playground', {
            TOOLS_JSON: await getToolsJson(),
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    });

    /* 后台中继配对：/agent/chat 页面登录后把 token 交给本机常驻的
       atlisp-mcp，由它连接服务端中继。页面关闭后 CAD 仍可被操作。
       安全边界：CORS 白名单（atlisp.cn/localhost）+ token 必须能取到
       用户资料；配置文件 0600。 */
    app.post('/api/relay/pair', async (req, res) => {
        try {
            const status = await pairRelay(req.body || {});
            res.json({ ok: true, ...status });
        } catch (e) {
            res.status(400).json({ ok: false, error: e.message });
        }
    });

    app.get('/api/relay/status', (req, res) => {
        res.json({ ok: true, ...getRelayStatus() });
    });

    app.post('/api/relay/unpair', (req, res) => {
        res.json({ ok: true, ...unpairRelay() });
    });

    if (registerMcpRoutes) {
        // 具体路径必须注册在参数路径之前，否则 /mcp/:path 会先匹配掉 /mcp/stream
        app.get('/mcp/stream', mcpLimiter, createRbacMiddleware(), handleMcpPost);
        app.all('/mcp', mcpLimiter, createRbacMiddleware(), handleMcpPost);
        app.all('/mcp/:path', mcpLimiter, createRbacMiddleware(), handleMcpPost);
    }

    app.get('/sse', mcpLimiter, handleSse);
    app.post('/message', mcpLimiter, createRbacMiddleware(), handleMessage);

    app.get('/cad/events', (req, res) => {
        const sessionId = randomUUID();
        subscribeEvents(sessionId, res);
        req.on('close', () => {
            unsubscribeEvents(sessionId);
        });
    });

    // === Peer Discovery API ===
    app.get('/peers', (req, res) => {
        const stats = peerManager.getStats();
        res.json(stats);
    });

    app.post('/peers/scan', createAdminMiddleware(), async (req, res) => {
        try {
            const found = await peerManager.scanLan(req.body || {});
            res.json({ discovered: found.length, peers: found });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/peers/connect', createAdminMiddleware(), (req, res) => {
        const { host, port, apikey } = req.body || {};
        if (!host) {
            return res.status(400).json({ error: 'host is required' });
        }
        const peer = peerManager.addPeer(host, port || 8110, { apikey });
        res.json({ connected: peer.healthy, peer });
    });

    app.delete('/peers/:id', createAdminMiddleware(), (req, res) => {
        const removed = peerManager.removePeer(req.params.id);
        res.json({ removed });
    });

    app.use(createErrorHandler());

    return app;
}

/* 并发上限受控、保持输出顺序。只用于**只读批处理**：CAD COM 读不可重入，
   3 是页面与 relay-client 已验证的安全值；写操作仍走严格串行。 */
async function runWithConcurrency(items, limit, fn) {
    const out = new Array(items.length);
    let cursor = 0;
    const width = Math.max(1, Math.min(limit, items.length));

    async function worker() {
        for (;;) {
            const i = cursor++;
            if (i >= items.length) return;
            out[i] = await fn(items[i], i);
        }
    }
    await Promise.all(Array.from({ length: width }, worker));
    return out;
}

async function handleMcpPost(req, res) {
    /* 只有客户端**明确带回**会话 id 时才复用会话。
       页面/无状态客户端每次都是裸 POST（不带 mcp-session-id），以前这里给每个
       POST 都 new 一个随机 id 并保留 30 分钟：一个对话几十次调用就能攒出上百个
       完整的 MCP Server + SessionTransport（createMcpServer 会注册全部工具/资源），
       内存单调增长、GC 变频繁，最终表现就是「用一会儿就开始偶发超时/连不上」。
       无会话 id 的请求在响应发出后立刻回收，语义上仍然是「一次性」。 */
    const reusedId = req.headers['mcp-session-id'] || req.query.sessionId;
    const sessionId = reusedId || randomUUID();
    sessionManager.createSession(sessionId);
    if (!reusedId) {
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            removeSessionServer(sessionId);
            sessionManager.removeSession(sessionId);
        };
        // finish = 正常回完；close = 客户端中途断开。两者都可能触发，用 released 去重。
        res.once('finish', release);
        res.once('close', release);
    }
    const body = req.body;
    if (!body) {
        return res.status(400).json({ error: 'Invalid request' });
    }

    if (Array.isArray(body)) {
        /* 只读批量可以并发；以前一律串行 await，9 条读元数据就是 9 次 CAD 往返。
           判定用服务端自己的 READ_ONLY_TOOLS（与 tools/call 的 readOnlyHint 同源）：
           - resources/read：只读；
           - tools/call 且名字在白名单：只读。
           混入任何写工具就退回严格串行，顺序不能动。 */
        const parallelizable =
            body.length > 1 &&
            body.every((s) =>
                s?.method === 'resources/read' ||
                (s?.method === 'tools/call' && READ_ONLY_TOOLS.has(s?.params?.name)));
        const results = new Array(body.length);

        const runOne = async (single, i) => {
            if (!single || !single.method) {
                results[i] = { jsonrpc: '2.0', id: single?.id || null, error: { code: -32600, message: 'Invalid Request' } };
                return;
            }
            try {
                const result = await getMcpResponse(sessionId, single);
                if (result !== undefined) results[i] = result;
            } catch (err) {
                results[i] = { jsonrpc: '2.0', id: single.id || null, error: { code: -32603, message: err.message } };
            }
        };

        if (parallelizable) {
            await runWithConcurrency(body, 3, runOne);
        } else {
            for (let i = 0; i < body.length; i++) await runOne(body[i], i);
        }
        const headers = { 'Content-Type': 'application/json' };
        res.writeHead(200, headers);
        res.end(JSON.stringify(results.filter((r) => r !== undefined)));
        return;
    }

    if (!body.method) {
        return res.status(400).json({ error: 'Invalid request' });
    }
    try {
        const result = await getMcpResponse(sessionId, body);
        if (result !== undefined) {
            const headers = { 'Content-Type': 'application/json' };
            res.writeHead(200, headers);
            res.end(JSON.stringify(result));
        } else {
            if (!res.headersSent) res.status(202).end();
        }
    } catch (err) {
        sendInternalError(res, err);
    }
}

async function getMcpResponse(sessionId, body) {
    trackMcpMethod(body.method);
    if (body.method === 'tools/call') {
        // 去重键必须包含 sessionId：否则不同会话发出内容相同的调用会共享同一个 promise，
        // 导致跨会话结果串用（对破坏性调用尤其危险）。
        const dedupKey = createHash('sha256').update(`${sessionId}:${JSON.stringify(body)}`).digest('hex');
        let promise = pendingMcpRequests.get(dedupKey);
        if (!promise) {
            promise = (async () => {
                const { transport } = await getOrCreateSessionServer(sessionId);
                transport.resetCleanupTimer();
                touchSession(sessionId);
                return mcpContext.run({ sessionId }, async () => {
                    return transport.handleRequest(body);
                });
            })();
            pendingMcpRequests.set(dedupKey, promise);
            promise.finally(() => pendingMcpRequests.delete(dedupKey)).catch(() => {});
        }
        return promise;
    }

    const { transport } = await getOrCreateSessionServer(sessionId);
    transport.resetCleanupTimer();
    touchSession(sessionId);
    return mcpContext.run({ sessionId }, async () => {
        return transport.handleRequest(body);
    });
}

async function handleSse(req, res) {
    const lastEventId = parseLastEventId(req);
    const sessionId = randomUUID();
    let resumeMessages = [];

    if (lastEventId !== null) {
        // Try to find an existing session with this ID (client reconnecting)
        const existingSession = sessionManager.get(sessionId);
        if (existingSession) {
            resumeMessages = existingSession.getMessagesSince(lastEventId);
            sessionManager.remove(sessionId);
        }
    }

    sessionManager.createSession(sessionId);
    getOrCreateSessionServer(sessionId);

    const sseSession = new SseSession(res, { clientId: sessionId, resumeFromId: lastEventId });
    sessionManager.add(sessionId, sseSession);

    // Replay missed messages
    for (const msg of resumeMessages) {
        sseSession.sendResponse(msg.data, msg.id);
    }

    sseSession.sendEndpoint(`/message?sessionId=${sessionId}`);

    req.on('close', () => {
        sessionManager.remove(sessionId);
        removeSessionServer(sessionId);
    });
}

async function handleMessage(req, res) {
    const sessionId = req.query.sessionId;
    if (!sessionId) {
        return res.status(400).json({ error: 'Missing sessionId' });
    }
    const sseSession = sessionManager.get(sessionId);
    if (!sseSession) {
        return res.status(404).json({ error: 'Session not found' });
    }
    sessionManager.createSession(sessionId);
    const { transport } = await getOrCreateSessionServer(sessionId);
    transport.resetCleanupTimer();

    const body = req.body;
    if (body && typeof body === 'object' && !Array.isArray(body) && body.method) {
        try {
            const response = await transport.handleRequest(body);
            if (response) {
                sseSession.sendResponse(response);
            }
            if (!res.headersSent) {
                res.status(202).end();
            }
        } catch (err) {
            logError(`SSE message error [${sessionId}]: ${err.message}`);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Internal server error' });
            }
        }
    } else {
        res.status(400).json({ error: 'Invalid request' });
    }
}