// 回归：discover() 产生的 connection:null 占位条目不得让 connect/disconnect/
// healthCheck/setActive/_scheduleReconnect 抛异常（12-23 releaseResources 崩溃）。
import { describe, it, expect, beforeEach } from 'vitest';
import { pool } from '../src/cad-pool.js';

function placeholder(key) {
  return {
    key,
    connection: null,
    platform: 'AutoCAD',
    pid: 12345,
    connected: false,
    lastPing: Date.now(),
    createdAt: Date.now(),
    label: key,
    autoReconnect: false,
  };
}

describe('cad pool null-connection placeholder', () => {
  beforeEach(async () => {
    for (const key of Array.from(pool._instances.keys())) {
      pool._instances.delete(key);
    }
    pool._activeKey = null;
    pool._reconnectTimers.clear();
    pool._reconnectCounts.clear();
  });

  it('disconnect 对 null connection 条目安全返回 true 并移除', async () => {
    pool._instances.set('autocad-12345', placeholder('autocad-12345'));
    await expect(pool.disconnect('autocad-12345')).resolves.toBe(true);
    expect(pool._instances.has('autocad-12345')).toBe(false);
  });

  it('setActive 拒绝未连接占位条目，不切换 activity', () => {
    pool._instances.set('autocad-12345', placeholder('autocad-12345'));
    expect(pool.setActive('autocad-12345')).toBe(false);
    expect(pool._activeKey).toBeNull();
  });

  it('_scheduleReconnect 对 null connection 不抛异常也不排定时器', () => {
    pool._instances.set('autocad-12345', placeholder('autocad-12345'));
    expect(() => pool._scheduleReconnect('autocad-12345')).not.toThrow();
  });

  it('healthCheck 跳过 null connection 且不报异常', async () => {
    pool._instances.set('autocad-12345', placeholder('autocad-12345'));
    const results = await pool.healthCheck();
    expect(results).toHaveLength(1);
    expect(results[0].connected).toBe(false);
    expect(results[0].error).toMatch(/尚未连接/);
  });
});
