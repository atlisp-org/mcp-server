import { AsyncLocalStorage } from 'async_hooks';

/**
 * 任务控制上下文：把 task_submit 的取消/超时信号透传给长操作处理器。
 * 单独放一个轻量模块，避免处理器为了读信号而引入 mcp-server-state → mcp-tools 的依赖环。
 */
export const taskControlContext = new AsyncLocalStorage();

export function runWithTaskSignal(signal, fn) {
  return taskControlContext.run({ signal: signal || null }, fn);
}

export function getTaskSignal() {
  return taskControlContext.getStore()?.signal || null;
}

export function isTaskCancelled() {
  const signal = getTaskSignal();
  return Boolean(signal?.aborted);
}
