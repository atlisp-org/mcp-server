// =============================================================================
// verification-matrix.js — 能力状态 / 证据治理与四平台验证矩阵
//
// 约定：
//   - 能力状态必须绑定到真实环境（layer/platform/version/packageVersion），
//     不能只写一个孤立的 verified 布尔值。
//   - 证据有生命周期：时间戳过旧、环境指纹不匹配、代码/脚本哈希变化都会让
//     旧证据失效（stale），失效证据不计入通过率。
//   - 四平台关键流程通过率按「已通过能力数 / 关键能力总数」计算，默认门槛 90%；
//     未验证项始终显式列在 unverifiedScope，不能因为总通过率达标而消失。
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PLATFORMS = ['AutoCAD', 'ZWCAD', 'GStarCAD', 'BricsCAD'];
export const VERIFICATION_LAYERS = ['offline', 'ci', 'live'];
export const KEY_CAPABILITIES = [
  'connect', 'draw', 'pagination', 'batchCommit', 'batchRollback', 'cleanup',
];
export const DEFAULT_PASS_THRESHOLD = 0.9;
export const DEFAULT_EVIDENCE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const MATRIX_FILE = path.resolve(__dirname, '..', 'docs', 'platform-smoke-matrix.json');

export const PERFORMANCE_BASELINE = {
  largeDrawingEntities: 1000,
  pageSizeMax: 5000,
  singlePageMaxMs: 5000,
  paginationMaxMs: 60000,
  smokeMaxMs: 120000,
};

export const VERIFICATION_COMMANDS = {
  offline: 'npx vitest run tests/unit/streaming.test.js tests/unit/task-engine.test.js tests/unit/batch-transaction.test.js tests/unit/platform-smoke-matrix.test.js tests/verification-matrix.test.js',
  ci: 'npm ci && npm run build && npm test && npm run lint',
  live: 'node scripts/platform-smoke.mjs --url <MCP_CAD_URL>/mcp --platform <AutoCAD|ZWCAD|GStarCAD|BricsCAD>',
  report: 'node scripts/verify-matrix.mjs --out docs/verification-report.json',
};

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    return pkg.version || null;
  } catch {
    return null;
  }
}

const PACKAGE_VERSION = readPackageVersion();

export function normalizeEnvironment(env = {}) {
  const layer = VERIFICATION_LAYERS.includes(env.layer) ? env.layer : 'offline';
  return {
    layer,
    platform: env.platform ? String(env.platform) : null,
    version: env.version != null && env.version !== '' ? String(env.version) : null,
    node: env.node ? String(env.node) : process.version,
    packageVersion: env.packageVersion ? String(env.packageVersion) : PACKAGE_VERSION,
  };
}

export function environmentFingerprint(env = {}) {
  const n = normalizeEnvironment(env);
  const material = [n.layer, n.platform || '', n.version || '', n.node, n.packageVersion || ''].join('|');
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
}

export function environmentMatches(recordEnv, currentEnv) {
  const reasons = [];
  if (!recordEnv || typeof recordEnv !== 'object') {
    return { match: false, reasons: ['证据缺少环境绑定'] };
  }
  const rec = normalizeEnvironment(recordEnv);
  const cur = normalizeEnvironment(currentEnv);
  if (rec.layer !== cur.layer) {
    reasons.push(`验证层不匹配（证据 ${rec.layer}，当前 ${cur.layer}）`);
  }
  if (rec.packageVersion && cur.packageVersion && rec.packageVersion !== cur.packageVersion) {
    reasons.push(`版本不一致（证据 ${rec.packageVersion}，当前 ${cur.packageVersion}）`);
  }
  if (rec.layer === 'live') {
    if (!rec.platform) {
      reasons.push('真机证据缺少平台信息');
    } else if (!cur.platform || rec.platform.toLowerCase() !== cur.platform.toLowerCase()) {
      reasons.push(`平台不匹配（证据 ${rec.platform || '无'}，当前 ${cur.platform || '无'}）`);
    }
    if (rec.version && cur.version && rec.version !== cur.version) {
      reasons.push(`CAD 版本不匹配（证据 ${rec.version}，当前 ${cur.version}）`);
    }
    if (rec.platform && cur.platform && !cur.version) {
      reasons.push('当前环境缺少 CAD 版本信息，无法绑定真机证据');
    }
  } else if (rec.node && cur.node && rec.node !== cur.node) {
    reasons.push(`Node 版本不一致（证据 ${rec.node}，当前 ${cur.node}）`);
  }
  if (recordEnv.fingerprint && recordEnv.fingerprint !== environmentFingerprint(rec)) {
    reasons.push('环境指纹与记录内容不一致');
  }
  return { match: reasons.length === 0, reasons };
}

/**
 * 校验一条证据/快照是否仍然有效。
 * stale 判定：缺少时间戳、超过 maxAgeMs、expiresAt 已过、环境不匹配、产物哈希变化。
 */
export function validateEvidence(record, options = {}) {
  const {
    environment = null,
    now = Date.now(),
    maxAgeMs = DEFAULT_EVIDENCE_MAX_AGE_MS,
    currentArtifactHash = null,
  } = options;
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { valid: false, stale: true, reasons: ['无效证据记录'], ageMs: null, checks: {} };
  }
  const reasons = [];
  const checks = {};

  const rawTime = record.generatedAt ?? record.verifiedAt ?? record.attemptedAt ?? record.timestamp ?? null;
  const ts = rawTime ? Date.parse(rawTime) : NaN;
  let ageMs = null;
  if (!Number.isFinite(ts)) {
    checks.timestamp = false;
    reasons.push('缺少可解析的生成时间');
  } else {
    ageMs = now - ts;
    checks.timestamp = ageMs <= maxAgeMs && ageMs >= -5 * 60 * 1000;
    if (ageMs > maxAgeMs) reasons.push(`证据已过期（${Math.round(ageMs / 3600000)} 小时前）`);
    if (ageMs < -5 * 60 * 1000) reasons.push('证据时间戳位于未来');
  }

  if (record.expiresAt) {
    const exp = Date.parse(record.expiresAt);
    checks.expiry = Number.isFinite(exp) ? exp > now : false;
    if (!checks.expiry) reasons.push('证据已超过 expiresAt');
  } else {
    checks.expiry = true;
  }

  if (record.environment) {
    if (environment) {
      const m = environmentMatches(record.environment, environment);
      checks.environment = m.match;
      if (!m.match) reasons.push(...m.reasons);
    } else {
      checks.environment = Boolean(record.environment.layer);
      if (!checks.environment) reasons.push('证据环境缺少 layer');
    }
  } else {
    checks.environment = false;
    reasons.push('证据缺少环境绑定');
  }

  if (record.artifactHash) {
    if (currentArtifactHash) {
      checks.artifact = record.artifactHash === currentArtifactHash;
      if (!checks.artifact) reasons.push('代码/脚本已变化，旧证据失效');
    } else {
      checks.artifact = true;
    }
  } else {
    checks.artifact = true;
  }

  return { valid: reasons.length === 0, stale: reasons.length > 0, reasons, ageMs, checks };
}

/** 旧快照新鲜度检查：快照至少要有时间戳，可选绑定环境/文档指纹。 */
export function checkSnapshotFreshness(snapshot, options = {}) {
  const record = snapshot && typeof snapshot === 'object'
    ? {
      ...snapshot,
      generatedAt: snapshot.generatedAt ?? snapshot.timestamp ?? snapshot.createdAt,
      environment: snapshot.environment ?? options.environment ?? null,
    }
    : snapshot;
  return validateEvidence(record, options);
}

function capabilityOk(value) {
  if (value === true) return true;
  if (value && typeof value === 'object') return value.ok === true;
  return false;
}

function uniq(list) {
  return [...new Set(list.filter(Boolean).map(String))];
}

export function evaluatePlatform(platform, entry = {}, options = {}) {
  const {
    environment,
    now = Date.now(),
    maxAgeMs = DEFAULT_EVIDENCE_MAX_AGE_MS,
    currentArtifactHash = null,
    passThreshold = DEFAULT_PASS_THRESHOLD,
  } = options;
  const raw = entry && typeof entry === 'object' ? entry : {};
  const rawChecks = raw.checks && typeof raw.checks === 'object' ? raw.checks : {};
  const queryEnv = environment ? normalizeEnvironment(environment) : null;
  const recordEnv = raw.environment ? normalizeEnvironment(raw.environment) : null;
  const declared = raw.status === 'verified';
  const evidenceSource = raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : raw;
  // 证据自洽性：按记录自身声明的平台/版本校验环境指纹，同时要求包版本/Node 与当前运行一致
  // （依赖升级后旧证据自动失效）；是否适用于当前查询环境单独由 applicableToCurrentEnvironment 标注。
  const expectedEnv = recordEnv
    ? {
      ...recordEnv,
      node: queryEnv?.node || recordEnv.node,
      packageVersion: queryEnv?.packageVersion || recordEnv.packageVersion,
    }
    : null;
  const evidence = declared
    ? validateEvidence(
      {
        ...evidenceSource,
        environment: evidenceSource.environment || recordEnv || null,
        generatedAt: evidenceSource.generatedAt ?? evidenceSource.verifiedAt ?? raw.verifiedAt ?? raw.attemptedAt,
      },
      { environment: expectedEnv, now, maxAgeMs, currentArtifactHash },
    )
    : { valid: false, stale: false, reasons: [raw.reason || '尚未在真机环境验证'], checks: {} };
  const applicableToCurrentEnvironment = queryEnv && recordEnv
    ? environmentMatches(recordEnv, queryEnv).match
    : null;

  const capabilities = {};
  const unverifiedCapabilities = [];
  let passed = 0;
  for (const cap of KEY_CAPABILITIES) {
    const ok = declared && evidence.valid && capabilityOk(rawChecks[cap]);
    if (ok) passed += 1;
    let status = ok ? 'verified' : 'unverified';
    let reason = null;
    if (!ok) {
      if (declared && !evidence.valid) {
        status = 'stale';
        reason = evidence.reasons.join('; ');
      } else if (declared && rawChecks[cap] !== undefined) {
        const rawCap = rawChecks[cap];
        reason = (rawCap && typeof rawCap === 'object' && rawCap.error)
          ? String(rawCap.error)
          : '能力检查未通过';
      } else if (raw.reason) {
        reason = String(raw.reason);
      } else {
        reason = '未验证';
      }
      unverifiedCapabilities.push({ platform, capability: cap, reason });
    }
    capabilities[cap] = {
      status,
      ok,
      reason,
      verifiedIn: ok ? normalizeEnvironment(evidenceSource.environment || recordEnv) : null,
      applicableToCurrentEnvironment: ok ? applicableToCurrentEnvironment : null,
    };
  }

  const total = KEY_CAPABILITIES.length;
  const passRate = total > 0 ? passed / total : 0;
  const meetsThreshold = passRate >= passThreshold;
  let status = 'unverified';
  if (declared && !evidence.valid) status = 'stale';
  else if (declared && evidence.valid && meetsThreshold) status = 'verified';

  const inheritedUnverified = Array.isArray(raw.unverified) ? raw.unverified.map(String) : [];
  const unverified = uniq([
    ...inheritedUnverified,
    ...unverifiedCapabilities.map(u => `${u.capability}: ${u.reason}`),
  ]);

  return {
    platform,
    status,
    effectiveStatus: status === 'verified' && applicableToCurrentEnvironment === false
      ? 'different_environment'
      : status,
    applicableToCurrentEnvironment,
    passRate: Number(passRate.toFixed(4)),
    passed,
    total,
    meetsThreshold,
    capabilities,
    checks: rawChecks,
    environment: recordEnv,
    evidence: { valid: evidence.valid, stale: evidence.stale, reasons: evidence.reasons, checks: evidence.checks },
    unverified,
    unverifiedCapabilities,
    reason: raw.reason || null,
  };
}

function evaluateLayer(name, record = {}, options = {}) {
  const { environment, now, maxAgeMs, currentArtifactHash } = options;
  const rec = record && typeof record === 'object' ? record : {};
  const recEnv = rec.environment || null;
  // 层记录只要求自身声明的层内环境自洽 + 新鲜；是否适用于当前环境单独标注。
  const expected = recEnv
    ? { ...recEnv, packageVersion: environment?.packageVersion || recEnv.packageVersion, node: environment?.node || recEnv.node }
    : null;
  const validation = expected
    ? validateEvidence(
      {
        ...rec,
        environment: { ...expected, layer: recEnv.layer || name },
        generatedAt: rec.verifiedAt ?? rec.generatedAt ?? rec.attemptedAt,
      },
      { environment: { ...expected, layer: recEnv.layer || name }, now, maxAgeMs, currentArtifactHash },
    )
    : { valid: false, stale: true, reasons: ['缺少层验证环境绑定'], checks: {} };
  const applicable = recEnv
    ? environmentMatches(recEnv, { ...environment, layer: recEnv.layer || name, platform: recEnv.platform || environment?.platform }).match
    : false;
  return {
    layer: name,
    status: rec.status || (validation.valid ? 'verified' : 'unverified'),
    command: rec.command || VERIFICATION_COMMANDS[name] || null,
    verifiedAt: rec.verifiedAt || rec.generatedAt || null,
    environment: recEnv ? normalizeEnvironment(recEnv) : null,
    applicableToCurrentEnvironment: Boolean(applicable),
    evidence: validation,
    unverified: Array.isArray(rec.unverified) ? rec.unverified.map(String) : [],
  };
}

export function evaluateMatrix(matrix = {}, options = {}) {
  const {
    environment = { layer: 'offline' },
    now = Date.now(),
    maxAgeMs = DEFAULT_EVIDENCE_MAX_AGE_MS,
    currentArtifactHash = null,
    passThreshold = DEFAULT_PASS_THRESHOLD,
  } = options;
  const currentEnvironment = normalizeEnvironment(environment);
  const platformEntries = matrix.platforms && typeof matrix.platforms === 'object' ? matrix.platforms : {};
  const platforms = {};
  const unverifiedScope = [];
  let totalPassed = 0;
  let totalChecks = 0;
  let verifiedPlatforms = 0;
  let stalePlatforms = 0;
  const currentEnvironmentVerifiedPlatforms = [];
  const notCurrentEnvironment = [];

  for (const p of PLATFORMS) {
    const result = evaluatePlatform(p, platformEntries[p], {
      environment: currentEnvironment,
      now,
      maxAgeMs,
      currentArtifactHash,
      passThreshold,
    });
    platforms[p] = result;
    totalPassed += result.passed;
    totalChecks += result.total;
    if (result.status === 'verified') verifiedPlatforms += 1;
    if (result.status === 'stale') stalePlatforms += 1;
    if (result.status === 'verified' && result.applicableToCurrentEnvironment !== false) {
      currentEnvironmentVerifiedPlatforms.push(p);
    } else if (result.status === 'verified') {
      notCurrentEnvironment.push({
        platform: p,
        verifiedIn: result.environment,
        reason: '证据仅在自身验证环境有效，与当前查询环境不匹配',
      });
    }
    unverifiedScope.push(...result.unverifiedCapabilities);
    if (!platformEntries[p]) {
      unverifiedScope.push({ platform: p, capability: '*', reason: '矩阵缺少该平台记录' });
    }
    for (const text of result.unverified) {
      if (!result.unverifiedCapabilities.some(u => text.startsWith(`${u.capability}:`))) {
        unverifiedScope.push({ platform: p, capability: 'scope', reason: text });
      }
    }
  }

  const overallPassRate = totalChecks > 0 ? totalPassed / totalChecks : 0;
  const meetsThreshold = overallPassRate >= passThreshold;
  const layers = {};
  const rawLayers = matrix.layers && typeof matrix.layers === 'object' ? matrix.layers : {};
  for (const name of VERIFICATION_LAYERS) {
    layers[name] = evaluateLayer(name, rawLayers[name] || {}, {
      environment: currentEnvironment,
      now,
      maxAgeMs,
      currentArtifactHash,
    });
  }

  const commands = {
    offline: rawLayers.offline?.command || VERIFICATION_COMMANDS.offline,
    ci: rawLayers.ci?.command || VERIFICATION_COMMANDS.ci,
    live: rawLayers.live?.command || VERIFICATION_COMMANDS.live,
    report: VERIFICATION_COMMANDS.report,
  };

  return {
    generatedAt: new Date(now).toISOString(),
    environment: currentEnvironment,
    environmentFingerprint: environmentFingerprint(currentEnvironment),
    passThreshold,
    platforms,
    layers,
    performanceBaseline: matrix.performanceBaseline || PERFORMANCE_BASELINE,
    summary: {
      platformCount: PLATFORMS.length,
      verifiedPlatforms,
      currentEnvironmentVerifiedPlatforms,
      stalePlatforms,
      passed: totalPassed,
      total: totalChecks,
      overallPassRate: Number(overallPassRate.toFixed(4)),
      meetsThreshold,
      fullyVerified: verifiedPlatforms === PLATFORMS.length && meetsThreshold,
      unverifiedCount: unverifiedScope.length,
    },
    unverifiedScope,
    notCurrentEnvironment,
    verificationCommands: commands,
  };
}

export function loadMatrixFile(file = MATRIX_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function buildVerificationMatrixReport(options = {}) {
  const {
    file = MATRIX_FILE,
    cadState = null,
    environment = null,
    now = Date.now(),
    maxAgeMs = DEFAULT_EVIDENCE_MAX_AGE_MS,
  } = options;
  const matrix = options.matrix || loadMatrixFile(file);
  let env = environment;
  if (!env && cadState) {
    env = cadState.connected && cadState.platform
      ? { layer: 'live', platform: cadState.platform, version: cadState.version || null }
      : { layer: 'offline' };
  }
  const report = evaluateMatrix(matrix, { environment: env || { layer: 'offline' }, now, maxAgeMs });
  return {
    ...report,
    scope: matrix.scope || null,
    updatedAt: matrix.updatedAt || null,
    offlineVerified: Array.isArray(matrix.offlineVerified) ? matrix.offlineVerified : [],
  };
}

export function evaluatePerformance(measurement = {}, baseline = PERFORMANCE_BASELINE) {
  const m = measurement && typeof measurement === 'object' ? measurement : {};
  const checks = {};
  if (typeof m.singlePageMs === 'number') checks.singlePageMs = m.singlePageMs <= baseline.singlePageMaxMs;
  if (typeof m.paginationMs === 'number') checks.paginationMs = m.paginationMs <= baseline.paginationMaxMs;
  if (typeof m.totalMs === 'number') checks.totalMs = m.totalMs <= baseline.smokeMaxMs;
  if (typeof m.entities === 'number') checks.entities = m.entities >= 0;
  return {
    ok: Object.values(checks).every(Boolean),
    checks,
    baseline,
    measurement: m,
  };
}

export function writeVerificationReport(report, outFile) {
  const target = path.resolve(outFile);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
  return target;
}
