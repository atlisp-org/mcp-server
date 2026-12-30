#!/usr/bin/env node
/**
 * 生成/校验验证矩阵报告。
 * 输出包含：当前验证环境指纹、四平台能力状态与通过率、三层验证记录、
 * 未验证范围（unverifiedScope）与验证命令（verificationCommands）。
 *
 * 用法：
 *   node scripts/verify-matrix.mjs --out docs/verification-report.json
 *   node scripts/verify-matrix.mjs --layer live --platform AutoCAD --version 24.1s --strict
 */
import { pathToFileURL } from 'node:url';
import {
  MATRIX_FILE,
  evaluateMatrix,
  loadMatrixFile,
  writeVerificationReport,
  DEFAULT_EVIDENCE_MAX_AGE_MS,
} from '../src/verification-matrix.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--matrix') args.matrix = argv[++i];
    else if (key === '--out') args.out = argv[++i];
    else if (key === '--layer') args.layer = argv[++i];
    else if (key === '--platform') args.platform = argv[++i];
    else if (key === '--version') args.version = argv[++i];
    else if (key === '--now') args.now = argv[++i];
    else if (key === '--max-age-hours') args.maxAgeHours = Number(argv[++i]);
    else if (key === '--artifact-hash') args.artifactHash = argv[++i];
    else if (key === '--strict') args.strict = true;
  }
  return args;
}

export function buildReportFromArgs(args = {}) {
  const matrix = loadMatrixFile(args.matrix || MATRIX_FILE);
  const now = args.now ? Date.parse(args.now) : Date.now();
  const maxAgeMs = Number.isFinite(args.maxAgeHours) && args.maxAgeHours > 0
    ? args.maxAgeHours * 3600 * 1000
    : DEFAULT_EVIDENCE_MAX_AGE_MS;
  return evaluateMatrix(matrix, {
    environment: {
      layer: args.layer || 'offline',
      platform: args.platform || null,
      version: args.version || null,
    },
    now: Number.isFinite(now) ? now : Date.now(),
    maxAgeMs,
    currentArtifactHash: args.artifactHash || null,
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = buildReportFromArgs(args);
  if (args.out) writeVerificationReport(report, args.out);
  console.log(JSON.stringify(report, null, 2));
  if (args.strict && !report.summary.fullyVerified) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
