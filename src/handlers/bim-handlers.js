import { cad } from '../cad.js';
import { mcpSuccess, mcpError, ensureCadConnected, escapeLispString } from '../handler-utils.js';

const BIM_HINT = '（请先安装 at-bim 包：install_package "at-bim"，或命令行 @I at-bim）';

/** 执行 LISP 并把 at-bim 未加载的错误翻译成人话。 */
async function run(code) {
    try {
        return await cad.sendCommandWithResult(code);
    } catch (e) {
        const m = String(e && e.message ? e.message : e);
        if (/at-bim/i.test(m) && /(function|定义)/i.test(m)) {
            throw new Error('at-bim 未加载' + BIM_HINT, { cause: e });
        }
        throw e;
    }
}

function lispValue(v) {
    if (typeof v === 'number') return String(v);
    if (v === true) return 'T';
    if (v === false) return 'nil';
    return `"${escapeLispString(String(v))}"`;
}

export async function bimModelSummary() {
    try {
        await ensureCadConnected();
        const sync = await run('(at-bim:ai-sync)');
        const sched = await run('(at-bim:ai-schedule)');
        return mcpSuccess(`${sync}\n${sched}`);
    } catch (e) {
        return mcpError(`BIM 摘要失败: ${e.message}`);
    }
}

export async function bimSchedule() {
    try {
        await ensureCadConnected();
        return mcpSuccess(await run('(at-bim:ai-schedule)'));
    } catch (e) {
        return mcpError(`工程量统计失败: ${e.message}`);
    }
}

export async function bimExportIfc(path = null) {
    try {
        await ensureCadConnected();
        const arg = path ? `"${escapeLispString(path)}"` : 'nil';
        return mcpSuccess(await run(`(at-bim:ai-export-ifc ${arg})`));
    } catch (e) {
        return mcpError(`导出 IFC 失败: ${e.message}`);
    }
}

export async function bimExportJson(path = null) {
    try {
        await ensureCadConnected();
        const arg = path ? `"${escapeLispString(path)}"` : 'nil';
        return mcpSuccess(await run(`(at-bim:ai-export-json ${arg})`));
    } catch (e) {
        return mcpError(`导出 JSON 失败: ${e.message}`);
    }
}

export async function bimImportJson(path) {
    try {
        if (!path) return mcpError('缺少 path');
        await ensureCadConnected();
        return mcpSuccess(await run(`(at-bim:ai-import-json "${escapeLispString(path)}")`));
    } catch (e) {
        return mcpError(`导入 JSON 失败: ${e.message}`);
    }
}

export async function bimLevels() {
    try {
        await ensureCadConnected();
        return mcpSuccess(await run('(at-bim:ai-level-list)'));
    } catch (e) {
        return mcpError(`读取楼层失败: ${e.message}`);
    }
}

export async function bimAddLevel(id, name, elevation, height) {
    try {
        if (!id) return mcpError('缺少楼层 id');
        await ensureCadConnected();
        const code = `(progn (at-bim:level-add "${escapeLispString(id)}" ` +
            `"${escapeLispString(name || id)}" ${Number(elevation) || 0} ${Number(height) || 3000}) ` +
            `(at-bim:ai-level-list))`;
        return mcpSuccess(await run(code));
    } catch (e) {
        return mcpError(`新增楼层失败: ${e.message}`);
    }
}

export async function bimRecognize(level = null, height = 3000) {
    try {
        await ensureCadConnected();
        const lv = level ? `"${escapeLispString(level)}"` : '(at-bim:default-level)';
        return mcpSuccess(await run(`(at-bim:ai-recognize-all nil ${lv} ${Number(height) || 3000})`));
    } catch (e) {
        return mcpError(`识别失败: ${e.message}`);
    }
}

export async function bimSetPset(handle, key, value) {
    try {
        if (!handle || !key) return mcpError('缺少 handle 或 key');
        await ensureCadConnected();
        const code = `(progn (setq e (handent "${escapeLispString(handle)}")) ` +
            `(at-bim:ai-pset-set e "${escapeLispString(key)}" ${lispValue(value)}))`;
        return mcpSuccess(await run(code));
    } catch (e) {
        return mcpError(`设置属性失败: ${e.message}`);
    }
}
