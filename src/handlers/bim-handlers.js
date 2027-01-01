import { cad } from '../cad.js';
import { mcpSuccess, mcpError, ensureCadConnected, escapeLispString } from '../handler-utils.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);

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


export async function bimFloor(level = null, thickness = 100, mode = 'whole') {
    try {
        await ensureCadConnected();
        const lv = level ? `"${escapeLispString(String(level))}"` : 'nil';
        const th = Number.isFinite(Number(thickness)) && Number(thickness) > 0 ? Number(thickness) : 100;
        const rooms = String(mode || '').toLowerCase() === 'rooms';
        const fn = rooms ? 'at-bim:ai-floor-rooms' : 'at-bim:ai-floor';
        const fnUpper = rooms ? 'AT-BIM:AI-FLOOR-ROOMS' : 'AT-BIM:AI-FLOOR';
        const resultText = rooms ? '(itoa @bim:r)' : '(vl-prin1-to-string @bim:r)';
        const code = `(progn
  (setq @bim:has-floor
    (vl-some (quote (lambda (a) (= "${fnUpper}"
                                  (strcase (if (= (quote str) (type a)) a (vl-symbol-name a))))))
             (atoms-family 1)))
  (if @bim:has-floor
    (progn
      (setq @bim:r (vl-catch-all-apply (quote ${fn}) (list ${lv} ${th.toFixed(1)} nil)))
      (if (vl-catch-all-error-p @bim:r)
        (progn (princ (strcat "\\n[at-bim] 楼地面生成失败: " (vl-catch-all-error-message @bim:r))) nil)
        (if (null @bim:r)
          (progn (princ "\\n[at-bim] 楼地面生成失败（无可用轮廓或楼层）") nil)
          (progn (princ (strcat "\\n已生成楼地面（${level || '默认楼层'}，厚 ${th.toFixed(1)} mm）：" ${resultText})) @bim:r))))
    (progn (princ "\\n[at-bim] 缺少 ${fn}（请安装/更新 at-bim 包）") nil)))`;
        return mcpSuccess(await run(code));
    } catch (e) {
        return mcpError(`生成楼地面失败: ${e.message}`);
    }
}

function resolveBimAuditScript() {
    const explicit = String(process.env.ATLISP_BIM_AUDIT_SCRIPT || '').trim();
    if (explicit) {
        // 显式覆盖时严格按指定路径，不存在即报错，不静默回退到仓库默认脚本
        return fs.existsSync(explicit) ? explicit : null;
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
        path.resolve(here, '../../../packages/at-bim/scripts/ifc_quality_audit.py'),
        path.resolve(here, '../../packages/at-bim/scripts/ifc_quality_audit.py'),
        path.resolve(process.cwd(), 'packages/at-bim/scripts/ifc_quality_audit.py'),
        path.resolve(process.cwd(), '../packages/at-bim/scripts/ifc_quality_audit.py'),
        path.join(os.homedir(), 'atlisp/packages/at-bim/scripts/ifc_quality_audit.py'),
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || null;
}

export async function bimIfcAudit(params = {}) {
    try {
        const ifcPath = params && (params.ifcPath || params.path);
        if (!ifcPath) return mcpError('缺少 ifcPath');
        const script = resolveBimAuditScript();
        if (!script) {
            return mcpError('找不到 at-bim 的 ifc_quality_audit.py；请设置 ATLISP_BIM_AUDIT_SCRIPT 或安装 at-bim 仓库');
        }
        if (!fs.existsSync(ifcPath)) return mcpError(`IFC 文件不存在: ${ifcPath}`);
        const args = [script, ifcPath, '--json'];
        if (params.mapPath) {
            if (!fs.existsSync(params.mapPath)) return mcpError(`映射表不存在: ${params.mapPath}`);
            args.push('--map', params.mapPath);
        }
        const slow = !!(params.schemaValidate || params.expressRules);
        if (params.expressRules) args.push('--express-rules');
        else if (params.schemaValidate) args.push('--schema-validate');
        const { stdout } = await execFileAsync(process.env.PYTHON || 'python3', args, {
            timeout: slow ? 600000 : 180000,
            maxBuffer: 32 * 1024 * 1024,
        });
        const raw = String(stdout || '');
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start < 0 || end < start) return mcpError(`IFC 质量审查未返回 JSON: ${raw.slice(0, 300)}`);
        const result = JSON.parse(raw.slice(start, end + 1));
        const res = mcpSuccess(result.report || JSON.stringify(result.summary || {}));
        res.structuredContent = result;
        return res;
    } catch (e) {
        const detail = String(e?.stderr || e?.message || e).slice(0, 1000);
        return mcpError(`IFC 质量审查失败: ${detail}`);
    }
}


export async function bimLevelCopy(from, to, dz = null) {
    try {
        await ensureCadConnected();
        if (!from || !to) return mcpError('缺少 from/to 楼层 ID');
        const fromS = escapeLispString(String(from));
        const toS = escapeLispString(String(to));
        const hasDz = dz !== null && dz !== undefined && Number.isFinite(Number(dz)) && Math.abs(Number(dz)) > 0.001;
        const dzExpr = hasDz ? Number(dz).toFixed(1) : 'nil';
        const code = `(progn
  (setq @bim:has-copy
    (vl-some (quote (lambda (a) (= "AT-BIM:AI-LEVEL-COPY"
                                  (strcase (if (= (quote str) (type a)) a (vl-symbol-name a))))))
             (atoms-family 1)))
  (setq @bim:has-elev
    (vl-some (quote (lambda (a) (= "AT-BIM:LEVEL-ELEV"
                                  (strcase (if (= (quote str) (type a)) a (vl-symbol-name a))))))
             (atoms-family 1)))
  (if (and @bim:has-copy (or ${hasDz ? 'T' : 'nil'} @bim:has-elev))
    (progn
      (setq @bim:dz ${dzExpr})
      (if (null @bim:dz)
        (progn
          (setq @bim:e1 (vl-catch-all-apply (quote at-bim:level-elev) (list "${fromS}")))
          (setq @bim:e2 (vl-catch-all-apply (quote at-bim:level-elev) (list "${toS}")))
          (if (or (vl-catch-all-error-p @bim:e1) (vl-catch-all-error-p @bim:e2) (null @bim:e1) (null @bim:e2))
            (setq @bim:dz nil)
            (setq @bim:dz (- @bim:e2 @bim:e1)))))
      (if (or (null @bim:dz) (equal @bim:dz 0.0 0.001))
        (progn (princ "\\n[at-bim] 无法确定标高差：请先定义目标楼层，或显式传 dz。") nil)
        (progn
          (setq @bim:r (vl-catch-all-apply (quote at-bim:ai-level-copy)
                                           (list "${fromS}" "${toS}" @bim:dz)))
          (if (vl-catch-all-error-p @bim:r)
            (progn (princ (strcat "\\n[at-bim] 楼层复制失败: " (vl-catch-all-error-message @bim:r))) nil)
            (if (null @bim:r)
              (progn (princ "\\n[at-bim] 楼层复制失败（源楼层无构件或参数不合法）") nil)
              (progn (princ (strcat "\\n已复制楼层 ${fromS} → ${toS}：" (itoa (length @bim:r))
                                    " 个构件，标高差 " (rtos @bim:dz 2 1) " mm。")) @bim:r))))))
    (progn (princ "\\n[at-bim] 缺少 at-bim:ai-level-copy / level-elev（请安装/更新 at-bim 包）") nil)))`;
        return mcpSuccess(await run(code));
    } catch (e) {
        return mcpError(`复制楼层失败: ${e.message}`);
    }
}


export async function bimClash(level = null) {
    try {
        await ensureCadConnected();
        const lv = level ? `"${escapeLispString(String(level))}"` : 'nil';
        const out = await run(`(at-bim:ai-clash ${lv})`);
        return mcpSuccess(String(out ?? ''));
    } catch (e) {
        return mcpError(`碰撞检查失败: ${e.message}`);
    }
}

export async function bimAlignLevels(level = null) {
    try {
        await ensureCadConnected();
        const lv = level ? `"${escapeLispString(String(level))}"` : 'nil';
        const out = await run(`(at-bim:ai-level-align-fix ${lv})`);
        return mcpSuccess(`楼层栅格对齐完成，移动构件数：${out ?? 0}`);
    } catch (e) {
        return mcpError(`楼层对齐失败: ${e.message}`);
    }
}

export async function bimScheduleCsv(csvPath = null) {
    try {
        await ensureCadConnected();
        const arg = csvPath
            ? `"${escapeLispString(String(csvPath))}"`
            : '(strcat (getvar "DWGPREFIX") (vl-filename-base (getvar "DWGNAME")) "-schedule.csv")';
        const out = await run(`(at-bim:ai-schedule-csv ${arg})`);
        if (!out) return mcpError('工程量 CSV 导出失败（无法写入路径）');
        return mcpSuccess(`工程量 CSV 已导出：${out}`);
    } catch (e) {
        return mcpError(`导出工程量 CSV 失败: ${e.message}`);
    }
}

export async function bimSetWallLayers(spec) {
    try {
        if (!spec) return mcpError('缺少材料层规格 spec（示例 C30:200,XPS:50）');
        await ensureCadConnected();
        const out = await run(`(at-bim:ai-set-wall-layers-spec "${escapeLispString(String(spec))}")`);
        return mcpSuccess(`墙体材料层已设置：${out}`);
    } catch (e) {
        return mcpError(`设置墙体材料层失败: ${e.message}`);
    }
}
