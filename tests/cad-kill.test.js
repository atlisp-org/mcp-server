import { describe, it, expect } from 'vitest';
import {
    validateKillRequest,
    buildKillScript,
    parseKillOutput,
    killCadProcesses,
} from '../src/cad-kill.js';

describe('cad-kill', () => {
    it('requires explicit confirmation', () => {
        const result = validateKillRequest({ pid: 123 });
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/confirm:true/);
    });

    it('requires pid or platform', () => {
        const result = validateKillRequest({ confirm: true });
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/pid 或 platform/);
    });

    it('rejects invalid pid and platform', () => {
        expect(validateKillRequest({ confirm: true, pid: 'abc' }).ok).toBe(false);
        expect(validateKillRequest({ confirm: true, pid: -1 }).ok).toBe(false);
        expect(validateKillRequest({ confirm: true, platform: 'unknown' }).ok).toBe(false);
    });

    it('accepts pid or platform', () => {
        expect(validateKillRequest({ confirm: true, pid: 123 })).toMatchObject({ ok: true, pid: 123, platform: '' });
        expect(validateKillRequest({ confirm: true, platform: 'autocad' })).toMatchObject({ ok: true, pid: 0, platform: 'AutoCAD' });
    });

    it('builds a force-kill script', () => {
        const script = buildKillScript({ pid: 4321, platform: 'AutoCAD' });
        expect(script).toContain('$targetPid = 4321');
        expect(script).toContain('CloseMainWindow');
        expect(script).toContain('Stop-Process -Id $id -Force');
        expect(script).toContain("'acad'");
        expect(script).toContain("'acadlt'");
    });

    it('parses killed/error output', () => {
        expect(parseKillOutput('OK|123|acad|closed;OK|456|acad|killed')).toEqual({
            killed: [
                { pid: 123, name: 'acad', method: 'closed' },
                { pid: 456, name: 'acad', method: 'killed' },
            ],
            errors: [],
        });
        expect(parseKillOutput('ERR|进程不存在').errors).toContain('进程不存在');
    });

    it.skipIf(process.platform === 'win32')('reports unsupported on non-Windows', async () => {
        const result = await killCadProcesses({ confirm: true, pid: 123 });
        expect(result.ok).toBe(false);
        expect(result.supported).toBe(false);
        expect(result.error).toMatch(/Windows/);
    });
});
