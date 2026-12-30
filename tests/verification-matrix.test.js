import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLATFORMS,
  KEY_CAPABILITIES,
  VERIFICATION_LAYERS,
  environmentFingerprint,
  environmentMatches,
  validateEvidence,
  checkSnapshotFreshness,
  evaluatePlatform,
  evaluateMatrix,
  evaluatePerformance,
  buildVerificationMatrixReport,
  PERFORMANCE_BASELINE,
} from '../src/verification-matrix.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MATRIX_FILE = path.join(ROOT, 'docs', 'platform-smoke-matrix.json');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function env(overrides = {}) {
  return {
    layer: 'live',
    platform: 'AutoCAD',
    version: '24.1s (LMS Tech)',
    node: process.version,
    packageVersion: pkg.version,
    ...overrides,
  };
}

function verifiedChecks() {
  return Object.fromEntries(KEY_CAPABILITIES.map(c => [c, { ok: true }]));
}

function verifiedPlatform(platform, overrides = {}) {
  const environment = env({ platform, version: '24.1s (LMS Tech)' });
  return {
    status: 'verified',
    verifiedAt: '2026-12-30T10:00:00Z',
    environment: { ...environment, fingerprint: environmentFingerprint(environment) },
    checks: verifiedChecks(),
    unverified: [],
    ...overrides,
  };
}

const NOW = Date.parse('2026-12-30T12:00:00Z');

describe('verification-matrix · 环境绑定与旧证据失效', () => {
  it('环境指纹随层/平台/版本/包版本变化，匹配要求平台与版本一致', () => {
    const a = env();
    const b = env({ platform: 'ZWCAD' });
    const c = env({ version: '25.0' });
    expect(environmentFingerprint(a)).not.toBe(environmentFingerprint(b));
    expect(environmentFingerprint(a)).not.toBe(environmentFingerprint(c));

    expect(environmentMatches(a, env()).match).toBe(true);
    const wrongPlatform = environmentMatches(a, env({ platform: 'ZWCAD' }));
    expect(wrongPlatform.match).toBe(false);
    expect(wrongPlatform.reasons.join(' ')).toContain('平台不匹配');
    const wrongVersion = environmentMatches(a, env({ version: '25.0' }));
    expect(wrongVersion.match).toBe(false);
    expect(wrongVersion.reasons.join(' ')).toContain('CAD 版本不匹配');
    const wrongLayer = environmentMatches(a, env({ layer: 'offline', platform: null, version: null }));
    expect(wrongLayer.match).toBe(false);
    expect(wrongLayer.reasons.join(' ')).toContain('验证层不匹配');
  });

  it('证据过期、环境不匹配、代码哈希变化都会失效', () => {
    const environment = env();
    const fresh = {
      generatedAt: '2026-12-30T10:00:00Z',
      environment: { ...environment, fingerprint: environmentFingerprint(environment) },
      artifactHash: 'abc123',
    };
    expect(validateEvidence(fresh, { environment, now: NOW, currentArtifactHash: 'abc123' }).valid).toBe(true);

    const expired = validateEvidence(fresh, { environment, now: NOW + 20 * 24 * 3600 * 1000 });
    expect(expired.valid).toBe(false);
    expect(expired.reasons.join(' ')).toContain('过期');

    const mismatch = validateEvidence(fresh, { environment: env({ platform: 'ZWCAD' }), now: NOW });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.reasons.join(' ')).toContain('平台不匹配');

    const changedCode = validateEvidence(fresh, { environment, now: NOW, currentArtifactHash: 'changed' });
    expect(changedCode.valid).toBe(false);
    expect(changedCode.reasons.join(' ')).toContain('旧证据失效');

    const noEnv = validateEvidence({ generatedAt: '2026-12-30T10:00:00Z' }, { environment, now: NOW });
    expect(noEnv.valid).toBe(false);
    expect(noEnv.reasons.join(' ')).toContain('缺少环境绑定');
  });

  it('旧快照按时间戳与环境检查新鲜度', () => {
    const environment = env({ layer: 'offline', platform: null, version: null });
    const snapshot = { timestamp: '2026-12-30T10:00:00Z', environment };
    expect(checkSnapshotFreshness(snapshot, { environment, now: NOW }).valid).toBe(true);
    const old = checkSnapshotFreshness(
      { timestamp: '2026-11-01T10:00:00Z', environment },
      { environment, now: NOW },
    );
    expect(old.stale).toBe(true);
    expect(old.reasons.join(' ')).toContain('过期');
    expect(checkSnapshotFreshness({}, { environment, now: NOW }).stale).toBe(true);
  });
});

describe('verification-matrix · 通过率与能力状态', () => {
  it('平台能力通过率 ≥90% 才标 verified，且状态绑定验证环境', () => {
    const entry = verifiedPlatform('AutoCAD');
    const ok = evaluatePlatform('AutoCAD', entry, { environment: env(), now: NOW });
    expect(ok.status).toBe('verified');
    expect(ok.passRate).toBe(1);
    expect(ok.passed).toBe(KEY_CAPABILITIES.length);
    expect(ok.capabilities.pagination.verifiedIn).toMatchObject({ platform: 'AutoCAD', layer: 'live' });

    const otherPlatform = evaluatePlatform('AutoCAD', entry, { environment: env({ platform: 'ZWCAD' }), now: NOW });
    expect(otherPlatform.status).toBe('verified');
    expect(otherPlatform.effectiveStatus).toBe('different_environment');
    expect(otherPlatform.applicableToCurrentEnvironment).toBe(false);
    expect(otherPlatform.capabilities.connect.applicableToCurrentEnvironment).toBe(false);

    const stale = evaluatePlatform('AutoCAD', entry, { environment: env(), now: NOW + 30 * 24 * 3600 * 1000 });
    expect(stale.status).toBe('stale');
    expect(stale.evidence.reasons.join(' ')).toContain('过期');

    const upgraded = evaluatePlatform('AutoCAD', entry, {
      environment: env({ packageVersion: '9.9.9' }),
      now: NOW,
    });
    expect(upgraded.status).toBe('stale');
    expect(upgraded.evidence.reasons.join(' ')).toContain('版本不一致');
  });

  it('单个关键能力失败时通过率低于 90%，未验证项显式记录', () => {
    const entry = verifiedPlatform('AutoCAD');
    entry.checks.pagination = { ok: false, error: '分页未收敛' };
    const result = evaluatePlatform('AutoCAD', entry, { environment: env(), now: NOW });
    expect(result.status).toBe('unverified');
    expect(result.passed).toBe(KEY_CAPABILITIES.length - 1);
    expect(result.passRate).toBeLessThan(0.9);
    expect(result.meetsThreshold).toBe(false);
    expect(result.unverifiedCapabilities).toEqual([
      { platform: 'AutoCAD', capability: 'pagination', reason: '分页未收敛' },
    ]);
  });

  it('四平台矩阵汇总通过率、未验证范围与验证命令', () => {
    const matrix = {
      platforms: {
        AutoCAD: verifiedPlatform('AutoCAD', { unverified: ['超时/取消未在真机阻塞验证'] }),
        ZWCAD: { status: 'unverified', reason: '无实机端点', unverified: ['全部实机项'] },
        GStarCAD: { status: 'unverified', reason: '无实机端点', unverified: ['全部实机项'] },
        BricsCAD: { status: 'unverified', reason: '无实机端点', unverified: ['全部实机项'] },
      },
      layers: {
        offline: { status: 'verified', verifiedAt: '2026-12-30T10:00:00Z', environment: env({ layer: 'offline', platform: null, version: null }) },
        ci: { status: 'unverified', command: 'npm test' },
        live: { status: 'unverified', reason: '仅 AutoCAD' },
      },
      performanceBaseline: PERFORMANCE_BASELINE,
    };
    const report = evaluateMatrix(matrix, { environment: env(), now: NOW });
    expect(report.summary.platformCount).toBe(4);
    expect(report.summary.verifiedPlatforms).toBe(1);
    expect(report.summary.passed).toBe(KEY_CAPABILITIES.length);
    expect(report.summary.meetsThreshold).toBe(false);
    expect(report.summary.fullyVerified).toBe(false);
    expect(report.platforms.ZWCAD.status).toBe('unverified');
    expect(report.unverifiedScope.some(u => u.platform === 'ZWCAD' && u.capability === 'connect')).toBe(true);
    expect(report.unverifiedScope.some(u => u.platform === 'AutoCAD' && u.capability === 'scope')).toBe(true);
    expect(report.unverifiedScope.some(u => u.platform === 'AutoCAD' && u.capability === '*')).toBe(false);
    expect(report.verificationCommands.offline).toBeTruthy();
    expect(report.verificationCommands.ci).toBeTruthy();
    expect(report.verificationCommands.live).toBeTruthy();
    expect(report.layers.offline.status).toBe('verified');
    expect(report.layers.offline.evidence.valid).toBe(true);
  });

  it('四平台各自在自身环境验证通过时 fullyVerified=true，并标注当前环境适用性', () => {
    const platforms = Object.fromEntries(PLATFORMS.map(p => [p, verifiedPlatform(p, {
      environment: { ...env({ platform: p }), fingerprint: environmentFingerprint(env({ platform: p })) },
    })]));
    const fixture = { platforms, layers: {}, performanceBaseline: PERFORMANCE_BASELINE };
    const report = evaluateMatrix(fixture, { environment: env(), now: NOW });
    expect(report.summary.verifiedPlatforms).toBe(4);
    expect(report.summary.fullyVerified).toBe(true);
    expect(report.summary.meetsThreshold).toBe(true);
    expect(report.summary.overallPassRate).toBe(1);
    expect(report.summary.currentEnvironmentVerifiedPlatforms).toEqual(['AutoCAD']);
    expect(report.summary.unverifiedCount).toBe(0);
    expect(report.notCurrentEnvironment.map(n => n.platform).sort()).toEqual(['BricsCAD', 'GStarCAD', 'ZWCAD']);
    expect(report.platforms.ZWCAD.effectiveStatus).toBe('different_environment');
    expect(report.platforms.AutoCAD.effectiveStatus).toBe('verified');

    const incomplete = evaluateMatrix({ platforms: { AutoCAD: verifiedPlatform('AutoCAD') } }, {
      environment: env(),
      now: NOW,
    });
    expect(incomplete.summary.meetsThreshold).toBe(false); // 缺少其他三平台记录
    expect(incomplete.summary.fullyVerified).toBe(false);
  });

  it('buildVerificationMatrixReport 按当前 CAD 连接情况选择真机/离线环境', () => {
    const fixture = { platforms: { AutoCAD: verifiedPlatform('AutoCAD') }, layers: {} };
    const live = buildVerificationMatrixReport({
      matrix: fixture,
      cadState: { connected: true, platform: 'AutoCAD', version: '24.1s (LMS Tech)' },
      now: NOW,
    });
    expect(live.environment.layer).toBe('live');
    expect(live.platforms.AutoCAD.status).toBe('verified');

    const offline = buildVerificationMatrixReport({
      matrix: fixture,
      cadState: { connected: false },
      now: NOW,
    });
    expect(offline.environment.layer).toBe('offline');
    expect(offline.platforms.AutoCAD.status).toBe('verified');
    expect(offline.platforms.AutoCAD.effectiveStatus).toBe('different_environment');
    expect(offline.summary.currentEnvironmentVerifiedPlatforms).toEqual([]);
    expect(offline.notCurrentEnvironment.some(n => n.platform === 'AutoCAD')).toBe(true);
  });

  it('性能基线判定', () => {
    expect(evaluatePerformance({ singlePageMs: 100, paginationMs: 2000, totalMs: 5000 }).ok).toBe(true);
    const slow = evaluatePerformance({ singlePageMs: 9000, paginationMs: 90000, totalMs: 200000 });
    expect(slow.ok).toBe(false);
    expect(Object.values(slow.checks).filter(v => v === false)).toHaveLength(3);
  });
});

describe('docs/platform-smoke-matrix.json · 证据治理字段', () => {
  it('覆盖四平台、三层验证、性能基线与环境绑定', () => {
    const matrix = JSON.parse(fs.readFileSync(MATRIX_FILE, 'utf8'));
    expect(matrix.schema).toBe('atlisp.verification-matrix.v1');
    expect(Object.keys(matrix.platforms).sort()).toEqual([...PLATFORMS].sort());
    for (const p of PLATFORMS) {
      const entry = matrix.platforms[p];
      expect(['verified', 'unverified']).toContain(entry.status);
      expect(entry.environment).toBeTruthy();
      expect(entry.environment.layer).toBe('live');
      expect(entry.environment.platform).toBe(p);
      expect(entry.environment.packageVersion).toBe(pkg.version);
      expect(Array.isArray(entry.unverified)).toBe(true);
      expect(entry.unverified.length).toBeGreaterThan(0);
    }
    for (const layer of VERIFICATION_LAYERS) {
      expect(matrix.layers[layer]).toBeTruthy();
      expect(matrix.layers[layer].environment.layer).toBe(layer);
      expect(matrix.layers[layer].command).toBeTruthy();
    }
    expect(matrix.performanceBaseline.largeDrawingEntities).toBeGreaterThanOrEqual(1000);
    expect(matrix.performanceBaseline.pageSizeMax).toBe(5000);
    expect(matrix.offlineVerified.length).toBeGreaterThan(0);
  });
});
