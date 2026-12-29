import './config.js';
import v8 from 'v8';
import { metrics as otelMetrics } from '@opentelemetry/api';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {  error as logError } from './logger.js';

const MAX_HISTORY_VALUES = 1000;

let otelMeter = null;
let otelInitDone = false;

function initOtel() {
  if (otelInitDone) return;
  otelInitDone = true;
  try {
    const exporter = new PrometheusExporter({
      port: 9464,
      endpoint: '/metrics',
      preventServerStart: false,
    });
    const meterProvider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 10000 })],
    });
    otelMetrics.setGlobalMeterProvider(meterProvider);
    otelMeter = otelMetrics.getMeter('atlisp-mcp');
  } catch (e) {
    logError('OpenTelemetry init error:', e.message);
  }
}

function getOtelMeter() {
  if (!otelMeter) initOtel();
  return otelMeter;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil(p * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

function escapeLabelValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

class Metrics {
    constructor() {
        this.counters = new Map();
        this.histograms = new Map();
        this.startTime = Date.now();
        this.otelCounterCache = new Map();
        this.otelHistogramCache = new Map();
        // 最近一次工具调用摘要（按 tool+instance 去重，规模有界），
        // 用于在 /metrics 里暴露 correlationId / 实例 / 最近耗时。
        this.lastCallInfo = new Map();
    }

    getOtelCounter(name, labels = {}) {
        try {
            const meter = getOtelMeter();
            if (!meter) return null;
            const key = `${name}:${Object.entries(labels).sort().map(([k,v])=>`${k}=${v}`).join(',')}`;
            if (this.otelCounterCache.has(key)) return this.otelCounterCache.get(key);
            const counter = meter.createCounter(name, { description: name });
            this.otelCounterCache.set(key, counter);
            return counter;
        } catch { return null; }
    }

    getOtelHistogram(name, labels = {}) {
        try {
            const meter = getOtelMeter();
            if (!meter) return null;
            const key = `${name}:${Object.entries(labels).sort().map(([k,v])=>`${k}=${v}`).join(',')}`;
            if (this.otelHistogramCache.has(key)) return this.otelHistogramCache.get(key);
            const hist = meter.createHistogram(name, { description: name, unit: 'ms' });
            this.otelHistogramCache.set(key, hist);
            return hist;
        } catch { return null; }
    }

    increment(name, labels = {}, value = 1) {
        const key = this.makeKey(name, labels);
        const current = this.counters.get(key) || 0;
        this.counters.set(key, current + value);
        const otelCounter = this.getOtelCounter(name.replace(/-/g,'_'), labels);
        if (otelCounter) otelCounter.add(value, labels);
    }

    histogram(name, value, labels = {}) {
        const key = this.makeKey(name, labels);
        const bucket = this.histograms.get(key) || {
            count: 0,
            sum: 0,
            min: Infinity,
            max: -Infinity,
            values: [],
        };
        bucket.count++;
        bucket.sum += value;
        bucket.min = Math.min(bucket.min, value);
        bucket.max = Math.max(bucket.max, value);
        bucket.values.push(value);
        if (bucket.values.length > MAX_HISTORY_VALUES) {
            bucket.values.shift();
        }
        this.histograms.set(key, bucket);
        const otelHist = this.getOtelHistogram(name.replace(/-/g,'_'), labels);
        if (otelHist) otelHist.record(value, labels);
    }

    makeKey(name, labels) {
        const labelStr = Object.entries(labels).sort()
            .map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',');
        return labelStr ? `${name}{${labelStr}}` : name;
    }

    /**
     * 拆出 "name{labels}" 的 name 与 labels。
     * Prometheus 要求直方图后缀（_count/_sum）在标签之前，不能拼在右花括号后面。
     */
    static splitKey(key) {
        const idx = key.indexOf('{');
        return idx < 0 ? [key, ''] : [key.slice(0, idx), key.slice(idx)];
    }

    _renderHistogramBlock(lines, namePrefix, metricName, help) {
        const keys = [...this.histograms.keys()].filter((key) => key.startsWith(namePrefix));
        if (keys.length === 0) return;
        lines.push(`# HELP atlisp_mcp_${metricName} ${help}`);
        lines.push(`# TYPE atlisp_mcp_${metricName} histogram`);
        for (const key of keys) {
            const bucket = this.histograms.get(key);
            const avg = bucket.count > 0 ? bucket.sum / bucket.count : 0;
            const sorted = [...bucket.values].sort((a, b) => a - b);
            const p50 = percentile(sorted, 0.5);
            const p90 = percentile(sorted, 0.9);
            const p95 = percentile(sorted, 0.95);
            const p99 = percentile(sorted, 0.99);
            // 后缀必须在标签之前（Prometheus 文本格式要求），否则 scrape 报错。
            const [name, labels] = Metrics.splitKey(key);
            lines.push(`atlisp_mcp_${name}_count${labels} ${bucket.count}`);
            lines.push(`atlisp_mcp_${name}_sum${labels} ${bucket.sum.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_avg${labels} ${avg.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_min${labels} ${bucket.min.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_max${labels} ${bucket.max.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_p50${labels} ${p50.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_p90${labels} ${p90.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_p95${labels} ${p95.toFixed(2)}`);
            lines.push(`atlisp_mcp_${name}_p99${labels} ${p99.toFixed(2)}`);
        }
    }

    getMetrics() {
        const lines = [];
        const uptime = Math.floor((Date.now() - this.startTime) / 1000);

        lines.push('# HELP atlisp_mcp_uptime Server uptime in seconds');
        lines.push('# TYPE atlisp_mcp_uptime gauge');
        lines.push(`atlisp_mcp_uptime ${uptime}`);

        lines.push('# HELP atlisp_mcp_requests_total Total number of requests');
        lines.push('# TYPE atlisp_mcp_requests_total counter');
        lines.push(`atlisp_mcp_requests_total ${this.counters.get('requests_total') || 0}`);

        lines.push('# HELP atlisp_mcp_tool_calls_total Total number of tool calls');
        lines.push('# TYPE atlisp_mcp_tool_calls_total counter');
        for (const [key, value] of this.counters) {
            if (key.startsWith('tool_call') || key.startsWith('mcp_method')
                || key.startsWith('sampling_')) {
                lines.push(`atlisp_mcp_${key} ${value}`);
            }
        }

        lines.push('# HELP atlisp_mcp_tool_duration_ms Tool call duration in milliseconds');
        lines.push('# TYPE atlisp_mcp_tool_duration_ms histogram');
        for (const [key, bucket] of this.histograms) {
            if (key.startsWith('tool_duration')) {
                const avg = bucket.count > 0 ? bucket.sum / bucket.count : 0;
                const sorted = [...bucket.values].sort((a, b) => a - b);
                const p50 = percentile(sorted, 0.5);
                const p90 = percentile(sorted, 0.9);
                const p95 = percentile(sorted, 0.95);
                const p99 = percentile(sorted, 0.99);
                // 后缀必须在标签之前（Prometheus 文本格式要求），否则 scrape 报错。
                const [name, labels] = Metrics.splitKey(key);
                lines.push(`atlisp_mcp_${name}_count${labels} ${bucket.count}`);
                lines.push(`atlisp_mcp_${name}_sum${labels} ${bucket.sum.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_avg${labels} ${avg.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_min${labels} ${bucket.min.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_max${labels} ${bucket.max.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_p50${labels} ${p50.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_p90${labels} ${p90.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_p95${labels} ${p95.toFixed(2)}`);
                lines.push(`atlisp_mcp_${name}_p99${labels} ${p99.toFixed(2)}`);
            }
        }

        lines.push('# HELP atlisp_mcp_tool_instance_call_total Tool calls by instance');
        lines.push('# TYPE atlisp_mcp_tool_instance_call_total counter');
        for (const [key, value] of this.counters) {
            if (key.startsWith('tool_instance_call_total')) {
                lines.push(`atlisp_mcp_${key} ${value}`);
            }
        }

        this._renderHistogramBlock(
            lines, 'tool_instance_duration_ms',
            'tool_instance_duration_ms', 'Tool call duration in milliseconds by instance',
        );

        lines.push('# HELP atlisp_mcp_tool_last_call_info Last observed tool call (correlationId / instance)');
        lines.push('# TYPE atlisp_mcp_tool_last_call_info gauge');
        lines.push('# HELP atlisp_mcp_tool_last_call_duration_ms Last observed tool call duration in milliseconds');
        lines.push('# TYPE atlisp_mcp_tool_last_call_duration_ms gauge');
        const lastCalls = [...this.lastCallInfo.values()]
            .sort((a, b) => `${a.tool}:${a.instance}`.localeCompare(`${b.tool}:${b.instance}`));
        for (const info of lastCalls) {
            const labels = `correlationId="${escapeLabelValue(info.correlationId)}",instance="${escapeLabelValue(info.instance)}",result="${info.success ? 'success' : 'error'}",tool="${escapeLabelValue(info.tool)}"`;
            lines.push(`atlisp_mcp_tool_last_call_info{${labels}} 1`);
            lines.push(`atlisp_mcp_tool_last_call_duration_ms{${labels}} ${info.durationMs}`);
        }

        lines.push('# HELP atlisp_mcp_peer_forward_total Total peer forward attempts');
        lines.push('# TYPE atlisp_mcp_peer_forward_total counter');
        for (const [key, value] of this.counters) {
            if (key.startsWith('peer_forward_total')) {
                lines.push(`atlisp_mcp_${key} ${value}`);
            }
        }
        this._renderHistogramBlock(
            lines, 'peer_forward_duration_ms',
            'peer_forward_duration_ms', 'Peer forward duration in milliseconds',
        );

        lines.push('# HELP atlisp_mcp_task_queue_depth Task queue depth by state');
        lines.push('# TYPE atlisp_mcp_task_queue_depth gauge');
        lines.push(`atlisp_mcp_task_queue_depth{state="queued"} ${this.counters.get('task_queue_queued') || 0}`);
        lines.push(`atlisp_mcp_task_queue_depth{state="running"} ${this.counters.get('task_queue_running') || 0}`);
        lines.push('# HELP atlisp_mcp_task_queue_concurrency Task engine concurrency limit');
        lines.push('# TYPE atlisp_mcp_task_queue_concurrency gauge');
        lines.push(`atlisp_mcp_task_queue_concurrency ${this.counters.get('task_queue_concurrency') || 0}`);

        lines.push('# HELP atlisp_mcp_cad_commands_total Total CAD commands sent');
        lines.push('# TYPE atlisp_mcp_cad_commands_total counter');
        lines.push(`atlisp_mcp_cad_commands_total ${this.counters.get('cad_commands_total') || 0}`);

        lines.push('# HELP atlisp_mcp_errors_total Total number of errors');
        lines.push('# TYPE atlisp_mcp_errors_total counter');
        lines.push(`atlisp_mcp_errors_total ${this.counters.get('errors_total') || 0}`);

        lines.push('# HELP atlisp_mcp_sessions_active Active sessions');
        lines.push('# TYPE atlisp_mcp_sessions_active gauge');
        lines.push(`atlisp_mcp_sessions_active ${this.counters.get('sessions_active') || 0}`);

        lines.push('# HELP atlisp_mcp_cad_connected CAD connection status');
        lines.push('# TYPE atlisp_mcp_cad_connected gauge');
        lines.push(`atlisp_mcp_cad_connected ${this.counters.get('cad_connected') || 0}`);

        // 进程内存：常驻服务一旦出现无界缓存，这里是唯一的早期信号
        // （OOM 前兆是 heapUsed 单调上升，而不是 errors_total 变大）。
        // 注意：heapSizeLimit 不在 process.memoryUsage() 中，必须走 v8。
        const mem = process.memoryUsage();
        const heapLimit = v8.getHeapStatistics().heap_size_limit;
        lines.push('# HELP atlisp_mcp_memory_bytes Process memory usage in bytes');
        lines.push('# TYPE atlisp_mcp_memory_bytes gauge');
        lines.push(`atlisp_mcp_memory_bytes{type="rss"} ${mem.rss}`);
        lines.push(`atlisp_mcp_memory_bytes{type="heapTotal"} ${mem.heapTotal}`);
        lines.push(`atlisp_mcp_memory_bytes{type="heapUsed"} ${mem.heapUsed}`);
        lines.push(`atlisp_mcp_memory_bytes{type="external"} ${mem.external}`);
        lines.push('# HELP atlisp_mcp_heap_limit_bytes Configured V8 heap limit in bytes');
        lines.push('# TYPE atlisp_mcp_heap_limit_bytes gauge');
        lines.push(`atlisp_mcp_heap_limit_bytes ${heapLimit}`);
        lines.push('# HELP atlisp_mcp_heap_used_ratio heapUsed / heapSizeLimit');
        lines.push('# TYPE atlisp_mcp_heap_used_ratio gauge');
        lines.push(`atlisp_mcp_heap_used_ratio ${heapLimit > 0 ? (mem.heapUsed / heapLimit).toFixed(6) : '0'}`);

        return lines.join('\n');
    }

    reset() {
        this.counters.clear();
        this.histograms.clear();
        this.lastCallInfo.clear();
        this.startTime = Date.now();
    }
}

export const metrics = new Metrics();

export function trackRequest() {
    metrics.increment('requests_total');
}

export function trackMcpMethod(method) {
    metrics.increment('mcp_method_total', { method });
}

export function trackToolCall(toolName, durationMs, success = true) {
    metrics.increment('tool_call_total', { tool: toolName, result: success ? 'success' : 'error' });
    metrics.histogram('tool_duration_ms', durationMs, { tool: toolName });
}

export function trackToolContext({
    tool,
    durationMs = 0,
    success = true,
    instance = 'default',
    correlationId = '',
} = {}) {
    const toolName = tool || 'unknown';
    const inst = instance || 'default';
    const result = success ? 'success' : 'error';
    metrics.increment('tool_instance_call_total', { tool: toolName, result, instance: inst });
    metrics.histogram('tool_instance_duration_ms', durationMs, { tool: toolName, instance: inst });
    metrics.lastCallInfo.set(`${toolName}\u0000${inst}`, {
        tool: toolName,
        instance: inst,
        success: Boolean(success),
        durationMs,
        correlationId: correlationId || '',
    });
}

export function trackPeerForward(peerId, success, latencyMs = 0) {
    const peer = peerId || 'unknown';
    const result = success ? 'success' : 'error';
    metrics.increment('peer_forward_total', { peer, result });
    metrics.histogram('peer_forward_duration_ms', Math.max(0, Number(latencyMs) || 0), { peer });
}

export function setTaskQueueMetrics({ queued = 0, running = 0, concurrency = 0 } = {}) {
    metrics.counters.set('task_queue_queued', Math.max(0, Number(queued) || 0));
    metrics.counters.set('task_queue_running', Math.max(0, Number(running) || 0));
    metrics.counters.set('task_queue_concurrency', Math.max(0, Number(concurrency) || 0));
}

export function trackCadCommand() {
    metrics.increment('cad_commands_total');
}

export function trackError() {
    metrics.increment('errors_total');
}

export function setActiveSessions(count) {
    metrics.counters.set('sessions_active', count);
}

export function setCadConnected(connected) {
    metrics.counters.set('cad_connected', connected ? 1 : 0);
}