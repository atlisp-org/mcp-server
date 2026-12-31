import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../src/config.js', () => ({ default: { metricsEnabled: true } }));

const {
  metrics, trackRequest, trackToolCall, trackToolContext, trackPeerForward,
  setTaskQueueMetrics, trackCadCommand, trackError, setActiveSessions, setCadConnected,
} = await import('../src/metrics.js');

describe('metrics', () => {
  beforeEach(() => { metrics.reset(); });

  it('trackRequest increments requests_total', () => {
    trackRequest();
    trackRequest();
    expect(metrics.getMetrics()).toContain('atlisp_mcp_requests_total 2');
  });

  it('trackToolCall tracks per-tool counters', () => {
    trackToolCall('eval_lisp', 50, true);
    trackToolCall('get_info', 10, false);
    const out = metrics.getMetrics();
    expect(out).toContain('tool="eval_lisp"');
    expect(out).toContain('result="error"');
  });

  it('trackToolCall records histogram with percentiles', () => {
    for (let i = 1; i <= 100; i++) trackToolCall('p_tool', i, true);
    const out = metrics.getMetrics();
    expect(out).toContain('_p50');
    expect(out).toContain('_p90');
    expect(out).toContain('_p99');
    expect(out).toContain('_min');
    expect(out).toContain('_max');
  });

  it('trackCadCommand increments counter', () => {
    trackCadCommand();
    expect(metrics.getMetrics()).toContain('atlisp_mcp_cad_commands_total 1');
  });

  it('trackError increments errors_total', () => {
    trackError();
    expect(metrics.getMetrics()).toContain('atlisp_mcp_errors_total 1');
  });

  it('setActiveSessions sets gauge', () => {
    setActiveSessions(5);
    expect(metrics.getMetrics()).toContain('atlisp_mcp_sessions_active 5');
  });

  it('setCadConnected sets gauge', () => {
    setCadConnected(true);
    expect(metrics.getMetrics()).toContain('atlisp_mcp_cad_connected 1');
    setCadConnected(false);
    expect(metrics.getMetrics()).toContain('atlisp_mcp_cad_connected 0');
  });

  it('outputs valid prometheus format', () => {
    const out = metrics.getMetrics();
    expect(out).toContain('HELP');
    expect(out).toContain('TYPE');
    expect(out).toContain('atlisp_mcp_uptime');
  });

  it('prometheus format with alphabetical labels', () => {
    trackToolCall('my_tool', 42, true);
    const out = metrics.getMetrics();
    expect(out).toContain('atlisp_mcp_tool_call_total{result="success",tool="my_tool"} 1');
  });

  it('trackToolContext records instance, duration and correlationId', () => {
    trackToolContext({
      tool: 'drawing_extract_facts',
      durationMs: 123,
      success: false,
      instance: 'inst-a',
      correlationId: 'corr-123',
    });
    const out = metrics.getMetrics();
    expect(out).toContain('atlisp_mcp_tool_instance_call_total{instance="inst-a",result="error",tool="drawing_extract_facts"} 1');
    expect(out).toContain('atlisp_mcp_tool_instance_duration_ms_count{instance="inst-a",tool="drawing_extract_facts"} 1');
    expect(out).toContain('atlisp_mcp_tool_last_call_info{correlationId="corr-123",instance="inst-a",result="error",tool="drawing_extract_facts"} 1');
    expect(out).toContain('atlisp_mcp_tool_last_call_duration_ms{correlationId="corr-123",instance="inst-a",result="error",tool="drawing_extract_facts"} 123');
  });

  it('trackToolContext updates last call per tool+instance and escapes labels', () => {
    trackToolContext({ tool: 'eval_lisp', durationMs: 5, success: true, instance: 'a"b', correlationId: 'c1' });
    trackToolContext({ tool: 'eval_lisp', durationMs: 9, success: true, instance: 'a"b', correlationId: 'c2' });
    const out = metrics.getMetrics();
    expect(out).toContain('correlationId="c2"');
    expect(out).not.toContain('correlationId="c1"');
    expect(out).toContain('instance="a\\"b"');
    expect(out).toContain('atlisp_mcp_tool_instance_call_total{instance="a\\"b",result="success",tool="eval_lisp"} 2');
  });

  it('trackPeerForward records success rate counters and latency histogram', () => {
    trackPeerForward('remote-1', true, 40);
    trackPeerForward('remote-1', false, 100);
    const out = metrics.getMetrics();
    expect(out).toContain('atlisp_mcp_peer_forward_total{peer="remote-1",result="error"} 1');
    expect(out).toContain('atlisp_mcp_peer_forward_total{peer="remote-1",result="success"} 1');
    expect(out).toContain('atlisp_mcp_peer_forward_duration_ms_count{peer="remote-1"} 2');
    expect(out).toContain('atlisp_mcp_peer_forward_duration_ms_sum{peer="remote-1"} 140.00');
  });

  it('setTaskQueueMetrics exposes queue depth gauges', () => {
    setTaskQueueMetrics({ queued: 3, running: 2, concurrency: 2 });
    const out = metrics.getMetrics();
    expect(out).toContain('atlisp_mcp_task_queue_depth{state="queued"} 3');
    expect(out).toContain('atlisp_mcp_task_queue_depth{state="running"} 2');
    expect(out).toContain('atlisp_mcp_task_queue_concurrency 2');
  });

  it('Grafana 看板包含新增可观测性面板', () => {
    const file = path.resolve(process.cwd(), 'deploy/grafana/atlisp-mcp-dashboard.json');
    const dashboard = JSON.parse(fs.readFileSync(file, 'utf8'));
    const exprs = dashboard.panels
      .flatMap((panel) => panel.targets || [])
      .map((target) => target.expr || '')
      .join('\n');
    expect(dashboard.panels.length).toBeGreaterThanOrEqual(15);
    expect(exprs).toContain('atlisp_mcp_tool_call_total{result=\"error\"}');
    expect(exprs).toContain('atlisp_mcp_tool_instance_call_total');
    expect(exprs).toContain('atlisp_mcp_tool_last_call_info');
    expect(exprs).toContain('atlisp_mcp_task_queue_depth');
    expect(exprs).toContain('atlisp_mcp_peer_forward_total');
  });
});
