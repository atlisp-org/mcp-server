import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    sendCommandWithResult: vi.fn(),
}));

vi.mock('../../src/cad.js', () => ({
    cad: { sendCommandWithResult: mocks.sendCommandWithResult },
}));

import { streamEntitiesByType, streamTextContent, streamBlockRefs } from '../../src/streaming.js';
import { runWithTaskSignal } from '../../src/task-control.js';

describe('streaming', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('streamEntitiesByType', () => {
        it('returns entities from CAD result', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([2, ['LINE', '100', '0'], ['CIRCLE', '101', '1']])
            );
            const result = await streamEntitiesByType({});
            expect(result.total).toBe(2);
            expect(result.count).toBe(2);
            expect(result.entities).toHaveLength(2);
            expect(result.entities[0]).toEqual({ type: 'LINE', handle: '100', layer: '0' });
        });

        it('filters by type in Lisp expression', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({ type: 'LINE' });
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(cons 0 "LINE")');
        });

        it('生成的 LISP 用 progn 清理全局临时变量（不使用 AutoLISP 不存在的 prog1）', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({});
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp.trim().startsWith('(progn')).toBe(true);
            expect(lisp).not.toMatch(/\(prog1\b/);
            expect(lisp).toContain('(setq ss nil total nil _at:stream-out nil elist nil e nil count nil i nil)');
            expect(lisp.trim().endsWith('_at:stream-res)')).toBe(true);

            // 括号必须平衡，否则 CAD 侧会直接报语法错误
            let depth = 0;
            let minDepth = 0;
            for (const ch of lisp) {
                if (ch === '(') depth++;
                else if (ch === ')') { depth--; minDepth = Math.min(minDepth, depth); }
            }
            expect(depth).toBe(0);
            expect(minDepth).toBe(0);
        });

        it('filters by layer in Lisp expression', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({ layer: 'walls' });
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(cons 8 "walls")');
        });

        it('returns empty result on parse error', async () => {
            mocks.sendCommandWithResult.mockResolvedValue('not json');
            const result = await streamEntitiesByType({});
            expect(result.total).toBe(0);
            expect(result.entities).toEqual([]);
        });

        it('returns error when entity limit exceeded', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([-1, 50000]));
            const result = await streamEntitiesByType({});
            expect(result.error).toContain('超过最大限制');
            expect(result.entities).toEqual([]);
        });

        it('returns warning for unfiltered large result', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([6000, [1, 2, 3, 4, 5, 6]])
            );
            const result = await streamEntitiesByType({});
            expect(result.warning).toContain('未提供过滤条件');
        });

        it('respects offset and limit', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([10]));
            await streamEntitiesByType({ offset: 5, chunk: 3 });
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(setq i 5)');
            expect(lisp).toContain('(< count 3)');
        });

        it('sets hasMore when more entities remain', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([10, ['LINE', '1', '0'], ['LINE', '2', '0']])
            );
            const result = await streamEntitiesByType({ offset: 0, chunk: 2 });
            expect(result.hasMore).toBe(true);
        });

        it('clears hasMore when all entities consumed', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([2, ['LINE', '1', '0'], ['LINE', '2', '0']])
            );
            const result = await streamEntitiesByType({ offset: 0, chunk: 100 });
            expect(result.hasMore).toBe(false);
        });

        it('大图纸分页循环不重不漏（多页收集到 total）', async () => {
            const all = Array.from({ length: 23 }, (_, i) => ['LINE', `H${i}`, '0']);
            mocks.sendCommandWithResult.mockImplementation(async (lisp) => {
                const offset = Number((lisp.match(/\(setq i (\d+)\)/) || [])[1] || 0);
                const limit = Number((lisp.match(/\(< count (\d+)\)/) || [])[1] || 100);
                return JSON.stringify([all.length, ...all.slice(offset, offset + limit)]);
            });

            const handles = [];
            let offset = 0;
            let total;
            let pages = 0;
            for (;;) {
                const page = await streamEntitiesByType({ offset, chunk: 5 });
                total = page.total;
                handles.push(...page.entities.map(e => e.handle));
                pages += 1;
                if (!page.hasMore) break;
                offset += page.count;
                if (pages > 20) throw new Error('分页未收敛');
            }

            expect(total).toBe(23);
            expect(pages).toBe(5);
            expect(handles).toHaveLength(23);
            expect(new Set(handles).size).toBe(23);
        });

        it('分页参数归一化：非法 offset 归零、chunk 限制在 1..5000', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({ offset: -5, chunk: 999999 });
            let lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(setq i 0)');
            expect(lisp).toContain('(< count 5000)');
            expect(lisp).toContain('(if (>= 0 total)');

            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({ offset: 2, chunk: 0 });
            lisp = mocks.sendCommandWithResult.mock.calls[1][0];
            expect(lisp).toContain('(setq i 2)');
            expect(lisp).toContain('(< count 100)');
        });

        it('单页超时参数透传给 CAD 命令（大图纸慢扫描可调大）', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamEntitiesByType({ timeoutMs: 120000 });
            expect(mocks.sendCommandWithResult).toHaveBeenCalledWith(
                expect.any(String), null, false, 120000
            );
        });

        it('任务已取消时快速失败，不再向 CAD 发送扫描命令', async () => {
            const controller = new AbortController();
            controller.abort(new Error('任务被取消'));
            await expect(runWithTaskSignal(controller.signal, () => streamEntitiesByType({})))
                .rejects.toMatchObject({ code: 'TASK_CANCELLED' });
            expect(mocks.sendCommandWithResult).not.toHaveBeenCalled();
        });
    });

    describe('streamTextContent', () => {
        it('searches TEXT and MTEXT with OR filter', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamTextContent({});
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(cons 0 "TEXT")');
            expect(lisp).toContain('(cons 0 "MTEXT")');
            expect(lisp).toContain('<OR');
        });

        it('filters by layer', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamTextContent({ layer: 'text-layer' });
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(cons 8 "text-layer")');
        });

        it('returns mapped text items', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([1, ['A1', 'Hello', '(10.0 20.0 0.0)']])
            );
            const result = await streamTextContent({});
            expect(result.texts[0]).toEqual({ handle: 'A1', text: 'Hello', point: '(10.0 20.0 0.0)' });
        });
    });

    describe('streamBlockRefs', () => {
        it('filters by block name', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(JSON.stringify([0]));
            await streamBlockRefs({ blockName: 'door' });
            const lisp = mocks.sendCommandWithResult.mock.calls[0][0];
            expect(lisp).toContain('(cons 2 "door")');
        });

        it('returns mapped block refs', async () => {
            mocks.sendCommandWithResult.mockResolvedValue(
                JSON.stringify([1, ['door', 'B1', '(0.0 0.0 0.0)']])
            );
            const result = await streamBlockRefs({});
            expect(result.refs[0]).toEqual({ blockName: 'door', handle: 'B1', insertionPoint: '(0.0 0.0 0.0)' });
        });
    });
});
