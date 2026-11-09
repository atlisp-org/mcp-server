import { describe, it, expect } from 'vitest';
import {
    KEY_CODES,
    buildKeyScript,
    keyCode,
    normalizePlatform,
    sendKeyDirect,
} from '../src/direct-input.js';

describe('direct-input', () => {
    it('maps ESC / Enter virtual key codes', () => {
        expect(keyCode('esc')).toBe(0x1b);
        expect(keyCode('escape')).toBe(0x1b);
        expect(keyCode('ENTER')).toBe(0x0d);
        expect(keyCode('return')).toBe(0x0d);
        expect(keyCode('F1')).toBeNull();
        expect(KEY_CODES.ESC).toBe(0x1b);
    });

    it('normalizes platform names', () => {
        expect(normalizePlatform('autocad')).toBe('AutoCAD');
        expect(normalizePlatform('ZWCAD')).toBe('ZWCAD');
        expect(normalizePlatform('')).toBe('');
        expect(normalizePlatform('unknown')).toBe('');
    });

    it('builds a PowerShell script that targets modal dialogs', () => {
        const esc = buildKeyScript('ESC');
        expect(esc).toContain('$vk = 27');
        expect(esc).toContain('#32770');
        expect(esc).toContain('SendInput');
        expect(esc).toContain('PostMessage');
        expect(esc).toContain('acad');

        const enter = buildKeyScript('ENTER', 'ZWCAD');
        expect(enter).toContain('$vk = 13');
        expect(enter).toContain("$platform = 'ZWCAD'");
        expect(enter).toContain('zwcad');
    });

    it('rejects unknown keys before spawning PowerShell', () => {
        expect(() => buildKeyScript('F1')).toThrow(/不支持的按键/);
    });

    it.skipIf(process.platform === 'win32')('reports unsupported on non-Windows', async () => {
        const result = await sendKeyDirect('ESC');
        expect(result.ok).toBe(false);
        expect(result.supported).toBe(false);
        expect(result.error).toMatch(/Windows/);
    });
});
