import { createCadConnection, setActiveConnection, cad, notifyCadConnected } from './cad.js';
import { log, error as logError } from './logger.js';
import config from './config.js';
import { discoverCadInstances } from './cad-rot-helper.js';
import { setInstanceKey } from './handlers/resource-cache.js';

const POOL_STRATEGIES = {
  ROUND_ROBIN: 'round-robin',
  LEAST_BUSY: 'least-busy',
  MANUAL: 'manual',
};

// 池健康检查的 ping 探测上限：worker 卡死时 ping 最长可等 MESSAGE_TIMEOUT(60s)，
// 逐实例串行 await 会把整个健康检查拖得超过任何合理超时，按实例限住探测时长。
const POOL_HEALTH_PING_TIMEOUT_MS = config.heartbeatPingTimeout || 5000;

class CadConnectionPool {
  _instances = new Map();
  _maxPoolSize = 3;
  _activeKey = null;
  _strategy = POOL_STRATEGIES.MANUAL;
  _reconnectTimers = new Map();
  _reconnectCounts = new Map();
  _maxReconnectAttempts = 10;
  _healthCheckTimer = null;
  _healthCheckInterval = config.heartbeatInterval || 30000;

  constructor() {
    this._maxPoolSize = config.maxPoolSize || 3;
  }

  getConnection(key) {
    return this._instances.get(key)?.connection || null;
  }

  /**
   * Connect to a CAD instance and add it to the pool.
   * @param {string} key - Instance identifier
   * @param {string} [platform] - CAD platform (AutoCAD/ZWCAD/GStarCAD/BricsCAD)
   * @param {object} [options] - Additional options
   * @param {string} [options.label] - Human-readable label
   * @param {boolean} [options.autoReconnect=true] - Auto-reconnect on failure
   * @param {number} [options.pid] - Target process PID (find via ROT)
   * @param {boolean} [options.makeActive=true] - Set as active after connecting
   * @param {boolean} [options.forceLaunch=false] - Launch a NEW CAD process instead of reusing the running instance
   */
  async connect(key = 'default', platform = null, options = {}) {
    const { label, autoReconnect = true, makeActive = true, pid, forceLaunch = false } = options || {};

    if (this._instances.size >= this._maxPoolSize && !this._instances.has(key)) {
      throw new Error(`连接池已满 (${this._maxPoolSize})，无法添加新实例 "${key}"`);
    }

    // If pid given, resolve to moniker via ROT
    if (pid != null) {
      const instances = await discoverCadInstances();
      const match = instances.find(i => i.pid === pid);
      if (!match) {
        logError(`连接池: 未找到 PID ${pid} 的 CAD 实例`);
        return false;
      }
      platform = platform || match.platform;
      if (key === 'default' || key === pid.toString()) {
        key = match.key;
      }
      if (match.moniker) {
        if (!options) options = {};
        options._moniker = match.moniker;
      }
    }

    let entry = this._instances.get(key);
    if (entry && entry.connected && entry.connection) {
      return true;
    }

    if (!entry) {
      entry = {
        key,
        connection: createCadConnection(),
        platform: null,
        version: null,
        connected: false,
        lastPing: Date.now(),
        createdAt: Date.now(),
        label: label || key,
        autoReconnect,
      };
      this._instances.set(key, entry);
    } else if (!entry.connection) {
      // discover() 发现的实例条目 connection 为 null（占位）；首次 connect 时补建连接。
      entry.connection = createCadConnection();
    }
    // 已有条目（连接失败/已断开）时复用它自己的 connection，不要再造一个：
    // 新对象会 spawn 自己的 worker，而旧对象的心跳 setInterval 闭包仍引用着它，
    // 于是每次重试都泄漏一个 CadConnection + worker 进程。

    const conn = entry.connection || (entry.connection = createCadConnection());
    try {
      const moniker = options._moniker || entry.moniker;
      const connectOpts = moniker ? { moniker, key } : {};
      if (forceLaunch) connectOpts.forceLaunch = true;
      const ok = await conn.connect(platform, connectOpts);
      if (ok) {
        entry.connected = true;
        entry.platform = conn.getPlatform();
        entry.version = conn.getVersion();
        entry.lastPing = Date.now();

        if (makeActive) {
          this.setActive(key);
        }

        this._reconnectCounts.delete(key);
        log(`连接池: 实例 "${key}" 已连接 (${entry.platform} ${entry.version})`);
        return true;
      }
      log(`连接池: 实例 "${key}" 连接失败`);
      conn.releaseResources?.();
      return false;
    } catch (e) {
      logError(`连接池: 实例 "${key}" 连接出错: ${e.message}`);
      conn.releaseResources?.();
      return false;
    }
  }

  /**
   * Disconnect and remove an instance from the pool.
   */
  async disconnect(key) {
    const entry = this._instances.get(key);
    if (!entry) return false;

    this._clearReconnectTimer(key);

    try {
      await entry.connection?.disconnect?.();
    } catch (e) {
      logError(`连接池: 断开实例 "${key}" 出错: ${e.message}`);
    }

    this._instances.delete(key);

    if (this._activeKey === key) {
      const remaining = Array.from(this._instances.keys());
      if (remaining.length > 0) {
        this.setActive(remaining[0]);
      } else {
        this._activeKey = null;
      }
    }

    log(`连接池: 实例 "${key}" 已断开并移除`);
    return true;
  }

  /**
   * Set the active instance. All cad.* calls will be routed here.
   */
  setActive(key) {
    const entry = this._instances.get(key);
    if (!entry) {
      logError(`连接池: 实例 "${key}" 不存在`);
      return false;
    }
    if (!entry.connection) {
      logError(`连接池: 实例 "${key}" 只有发现占位、尚未连接，不能切换为活动实例`);
      return false;
    }
    this._activeKey = key;
    setActiveConnection(entry.connection);

    setInstanceKey(key);

    cad.connected = entry.connected;

    log(`连接池: 已切换到实例 "${key}"`);

    // 切换活动实例同样视为「连上了 CAD」：连接池的连接在 connect() 时还不是
    // 活动实例（回调会被跳过），必须在这里补发，否则新实例不会自动装 @lisp。
    if (entry.connected) {
      notifyCadConnected({
        connection: entry.connection,
        platform: entry.platform,
        version: entry.version,
        reason: 'activate',
      });
    }

    if (this._onInstanceSwitch) {
      try { this._onInstanceSwitch(key, entry); } catch (e) { logError(`切换回调用错误: ${e.message}`); }
    }

    return true;
  }

  /**
   * Register a callback invoked after every instance switch.
   * @param {function} fn - (key, entry) => void
   */
  onInstanceSwitch(fn) {
    this._onInstanceSwitch = fn;
  }

  /**
   * Discover and add all running CAD instances.
   * Uses ROT enumeration to find all instances (including multiple of the same platform).
   * Falls back to GetActiveObject per platform when ROT is unavailable.
   */
  async discover() {
    const resultEntries = [];

    const rotInstances = await discoverCadInstances();
    const rotHadResults = rotInstances.length > 0;

    const liveKeys = new Set();
    for (const inst of rotInstances) {
      const key = inst.key;
      liveKeys.add(key);
      const existing = this._instances.get(key);

      // 陈旧池 key 告警：池 key 可能仍指向已死进程（如 autocad-<旧pid>），
      // discover 返回的真实 PID 与 key 后缀不一致时明确告警（恢复路径以真实 PID 为准）。
      const m = /^autocad-(\d+)$/.exec(String(key));
      if (m && inst.pid && m[1] !== String(inst.pid)) {
        logError(`连接池: key=${key} 的 PID 后缀与真实 PID ${inst.pid} 不一致（陈旧 key）`);
      }
      if (existing && existing.pid && inst.pid && existing.pid !== inst.pid) {
        logError(`连接池: 实例 ${key} PID 已变化 ${existing.pid} → ${inst.pid}（刷新池条目）`);
      }

      if (existing && existing.connected && existing.connection) {
        existing.pid = inst.pid ?? existing.pid;
        existing.moniker = inst.moniker ?? existing.moniker;
        resultEntries.push(existing);
        continue;
      }

      this._instances.set(key, {
        key,
        connection: existing?.connection ?? null,
        platform: inst.platform,
        pid: inst.pid,
        version: inst.version,
        moniker: inst.moniker,
        connected: existing?.connected ?? false,
        lastPing: Date.now(),
        createdAt: existing?.createdAt ?? Date.now(),
        label: `${inst.platform} #${inst.pid} ${inst.version || ''}`.trim(),
        autoReconnect: existing?.autoReconnect ?? false,
      });

      log(`连接池: 发现 ${inst.platform} 实例 PID=${inst.pid}`);
      resultEntries.push(this._instances.get(key));
    }
    // 清理已消失的「仅发现占位」陈旧条目（避免死 PID key 长期留在池里）。
    // 有真实 connection 的条目不动，交给健康检查/重连逻辑维护。
    if (rotHadResults) {
      for (const [k, e] of Array.from(this._instances.entries())) {
        if (!liveKeys.has(k) && !e.connection && !e.connected) {
          this._instances.delete(k);
          log(`连接池: 清理陈旧发现占位 ${k}`);
        }
      }
    }

    if (!rotHadResults) {
      const connectWithTimeout = (conn, platform, ms = 4000) =>
        Promise.race([
          conn.connect(platform),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
        ]);

      for (const platform of ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD']) {
        const key = platform.toLowerCase();
        if (this._instances.has(key) && this._instances.get(key).connected) continue;

        const tempConn = createCadConnection();
        try {
          const ok = await connectWithTimeout(tempConn, platform);
          if (ok) {
            const label = `${platform} ${tempConn.getVersion() || ''}`.trim();
            this._instances.set(key, {
              key,
              connection: tempConn,
              platform: tempConn.getPlatform(),
              version: tempConn.getVersion(),
              connected: true,
              lastPing: Date.now(),
              createdAt: Date.now(),
              label,
              autoReconnect: true,
            });
            log(`连接池: 发现 ${label}`);
            resultEntries.push(this._instances.get(key));
            continue;
          }
        } catch {
          // Platform not available, skip
        }
        // 探测失败/超时：tempConn 已经 spawn 过 worker，必须显式回收，
        // 否则这个对象连同它的心跳定时器会一直留在堆里。
        tempConn.releaseResources?.();
      }
    }

    return resultEntries.map(e => ({
      key: e.key,
      connected: e.connected,
      platform: e.platform,
      version: e.version,
      label: e.label,
      lastPingAgo: Date.now() - e.lastPing,
    }));
  }

  /**
   * Health check for all instances.
   */
  async healthCheck() {
    const results = [];
    let anyConnected = false;
    const PING_TIMEOUT = Symbol('pool-ping-timeout');
    for (const [key, entry] of this._instances) {
      if (!entry.connection) {
        entry.connected = false;
        results.push({ key, connected: false, platform: entry.platform, label: entry.label, error: '尚未连接（发现占位）' });
        continue;
      }
      try {
        const r = await Promise.race([
          Promise.resolve(entry.connection.ping()).then(v => Boolean(v)).catch(() => false),
          new Promise(resolve => setTimeout(() => resolve(PING_TIMEOUT), POOL_HEALTH_PING_TIMEOUT_MS)),
        ]);
        if (r === PING_TIMEOUT) {
          // 探测超时 ≠ 实例死亡（CAD 可能只是忙/慢）：保持原有状态、不触发重连，
          // 只在结果里标注，避免对忙碌实例做误判
          results.push({ key, connected: entry.connected, platform: entry.platform, label: entry.label, probeTimedOut: true });
          if (entry.connected) anyConnected = true;
          continue;
        }
        entry.connected = r;
        entry.lastPing = Date.now();
        if (r) anyConnected = true;
        results.push({ key, connected: r, platform: entry.platform, label: entry.label });
        if (!r && entry.autoReconnect) {
          this._scheduleReconnect(key);
        }
      } catch (e) {
        entry.connected = false;
        results.push({ key, connected: false, error: e.message, label: entry.label });
        if (entry.autoReconnect) this._scheduleReconnect(key);
      }
    }

    if (!anyConnected && this._instances.size > 0 && !this._discoverCooldown) {
      this._discoverCooldown = true;
      setTimeout(() => { this._discoverCooldown = false; }, 60000);
      this.discover().catch(e => logError(`连接池: 自动发现失败: ${e.message}`));
    }

    return results;
  }

  /**
   * Start periodic health checks.
   */
  startHealthCheck(intervalMs = 30000) {
    if (this._healthCheckTimer) clearInterval(this._healthCheckTimer);
    this._healthCheckInterval = intervalMs;
    this._healthCheckTimer = setInterval(() => {
      this.healthCheck().catch(e => {
        logError(`连接池: 健康检查出错: ${e.message}`);
      });
    }, intervalMs);
    log(`连接池: 健康检查已启动 (间隔 ${intervalMs}ms)`);
  }

  /**
   * Stop periodic health checks.
   */
  stopHealthCheck() {
    if (this._healthCheckTimer) {
      clearInterval(this._healthCheckTimer);
      this._healthCheckTimer = null;
      log('连接池: 健康检查已停止');
    }
  }

  /**
   * Get the active instance.
   */
  getActive() {
    return this._instances.get(this._activeKey) || null;
  }

  /**
   * Get stats for all instances.
   */
  getStats() {
    if (this._instances.size === 0) {
      return {
        total: 0,
        maxPoolSize: this._maxPoolSize,
        active: null,
        strategy: this._strategy,
        instances: [],
      };
    }
    return {
      total: this._instances.size,
      maxPoolSize: this._maxPoolSize,
      active: this._activeKey,
      strategy: this._strategy,
      instances: Array.from(this._instances.values()).map(i => ({
        key: i.key,
        connected: i.connected,
        platform: i.platform,
        version: i.version,
        label: i.label,
        queueSize: i.connection?._getQueueSize ? i.connection._getQueueSize() : 0,
        stall: i.connection?.getStallInfo ? i.connection.getStallInfo() : { stalled: false, reason: null, remainingMs: 0 },
        lastPingAgo: Date.now() - (i.lastPing || 0),
        uptime: i.connected ? Math.round((Date.now() - i.createdAt) / 1000) : 0,
      })),
    };
  }

  /**
   * List all instances.
   */
  listInstances() {
    if (this._instances.size === 0) return [];
    return Array.from(this._instances.values()).map(i => ({
      key: i.key,
      connected: i.connected,
      platform: i.platform,
      version: i.version,
      label: i.label,
      isActive: i.key === this._activeKey,
      autoReconnect: i.autoReconnect,
    }));
  }

  /**
   * Disconnect all instances in parallel.
   */
  async disconnectAll() {
    this.stopHealthCheck();
    for (const [, timer] of this._reconnectTimers) {
      clearTimeout(timer);
    }
    this._reconnectTimers.clear();
    this._reconnectCounts.clear();

    const entries = Array.from(this._instances.entries());
    this._instances.clear();
    this._activeKey = null;

    await Promise.allSettled(entries.map(async ([key, entry]) => {
      try {
        await entry.connection?.disconnect?.();
      } catch (e) {
        logError(`连接池: 断开 "${key}" 出错: ${e.message}`);
      }
    }));
    log('连接池: 所有实例已断开');
  }

  // --- Internal ---

  _scheduleReconnect(key) {
    if (this._reconnectTimers.has(key)) return;
    const count = this._reconnectCounts.get(key) || 0;
    if (count >= this._maxReconnectAttempts) {
      logError(`连接池: 实例 "${key}" 重试已达上限 (${this._maxReconnectAttempts})，放弃`);
      return;
    }
    this._reconnectCounts.set(key, count + 1);
    const delay = Math.min(5000 * Math.pow(1.5, count), 60000);
    log(`连接池: 计划在 ${delay}ms 后重连 "${key}" (第 ${count + 1}/${this._maxReconnectAttempts} 次)`);
    const timer = setTimeout(async () => {
      this._reconnectTimers.delete(key);
      log(`连接池: 正在重连 "${key}"...`);
      try {
        const entry = this._instances.get(key);
        if (!entry || !entry.connection) return;
        const ok = await entry.connection.connect(entry.platform);
        if (ok) {
          entry.connected = true;
          entry.lastPing = Date.now();
          this._reconnectCounts.delete(key);
          log(`连接池: 实例 "${key}" 重连成功`);
        } else {
          this._scheduleReconnect(key);
        }
      } catch (e) {
        logError(`连接池: 重连 "${key}" 失败: ${e.message}`);
        this._scheduleReconnect(key);
      }
    }, delay);
    this._reconnectTimers.set(key, timer);
  }

  _clearReconnectTimer(key) {
    const timer = this._reconnectTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this._reconnectTimers.delete(key);
    }
    this._reconnectCounts.delete(key);
  }

  /**
   * Set the load-balancing strategy.
   */
  setStrategy(strategy) {
    if (!Object.values(POOL_STRATEGIES).includes(strategy)) {
      throw new Error(`未知策略: ${strategy}，可选: ${Object.values(POOL_STRATEGIES).join(', ')}`);
    }
    this._strategy = strategy;
    log(`连接池: 策略已切换为 "${strategy}"`);
  }
}

export const pool = new CadConnectionPool();
export { POOL_STRATEGIES };
