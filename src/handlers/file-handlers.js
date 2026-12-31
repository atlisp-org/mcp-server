import os from 'node:os';
import path from 'node:path';
import { cad } from '../cad.js';
import { escapeLispString, validateFilePath } from '../handler-utils.js';

export async function openDwg(filePath) {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };

    try {
      validateFilePath(filePath);
    } catch (e) {
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }

    try {
        const result = await cad.openDoc(filePath);
        if (result && result.success) {
            return { content: [{ type: 'text', text: `已打开文件: ${filePath}` }] };
        }
        const err = (result && result.error) || '未知错误';
        if (/not found/i.test(err)) {
            return { content: [{ type: 'text', text: `文件不存在: ${filePath}` }], isError: true };
        }
        return { content: [{ type: 'text', text: `打开失败: ${err}` }], isError: true };
    } catch (e) {
        return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true };
    }
}

export async function saveDwg(filePath = null) {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };

    if (filePath) {
      try {
        validateFilePath(filePath);
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true };
      }
    }

    try {
        const result = await cad.saveDoc(filePath);
        if (result && result.success) {
            return { content: [{ type: 'text', text: filePath ? `已保存为: ${filePath}` : '已保存当前文件' }] };
        }
        const err = (result && result.error) || '未知错误';
        return { content: [{ type: 'text', text: `保存失败: ${err}` }], isError: true };
    } catch (e) {
        return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true };
    }
}

export async function exportPdf(outputPath, layout = 'Model') {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };

    try {
      validateFilePath(outputPath);
    } catch (e) {
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }

    const code = `(progn
        (vl-load-com)
        (vlax-for doc (vla-get-Documents (vla-get-Application (vlax-get-acad-object)))
            (if (or (eq (vla-get-Name doc) "${escapeLispString(layout)}") (eq "${escapeLispString(layout)}" "Model"))
                (progn
                    (vla-Export doc "${escapeLispString(outputPath)}" "pdf")
                    (setq exported T)
                )
            )
        )
        (if exported "EXPORTED" "FAILED")
    )`;
    try {
        const result = await cad.sendCommandWithResult(code);
        if (result === 'EXPORTED' || result === '"EXPORTED"') {
            return { content: [{ type: 'text', text: `已导出 PDF: ${outputPath}` }] };
        }
        return { content: [{ type: 'text', text: `导出失败: ${result}` }], isError: true };
    } catch (e) {
        return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true };
    }
}

export async function closeDwg(save = false) {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };

    const code = `(progn
        (vl-load-com)
        (if ${save ? 'T' : 'nil'}
            (command "._CLOSE" "Y")
            (command "._CLOSE")
        )
        "CLOSED"
    )`;
    try {
        await cad.sendCommandWithResult(code);
        return { content: [{ type: 'text', text: '已关闭图形' }] };
    } catch (e) {
        return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true };
    }
}

export async function exportSvg(outputPath, layout = 'Model') {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };
    try {
        validateFilePath(outputPath);
        const code = `(progn (vl-load-com) (setq doc (vla-get-activedocument (vlax-get-acad-object))) (setq layouts (vla-get-layouts doc)) (setq lay (vla-item layouts "${escapeLispString(layout)}")) (vla-Export lay "${escapeLispString(outputPath)}" "svg") (princ))`;
        await cad.sendCommand(code + '\n');
        return { content: [{ type: 'text', text: `已导出 SVG: ${outputPath}` }] };
    } catch (e) { return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true }; }
}
// 命令返回与文件落盘之间偶尔有几百毫秒延迟，读不到时重试
const SNAPSHOT_READ_ATTEMPTS = 3;
const SNAPSHOT_READ_RETRY_MS = 250;

function formatBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 构造无弹窗的 BMP 导出 LISP。
 *
 * SAVEIMG 是对话框命令，不能用于脚本/LISP：AutoCAD 2024 会弹「渲染输出文件」
 * 对话框，或把随后的 "b" 当命令执行（未知命令 BMP/B），中断自动截图。
 * BMPOUT 在 FILEDIA=0 时走命令行提示（输入文件名 → 选择对象），不会弹窗；
 * 执行前后保存/恢复 FILEDIA、CMDDIA，避免污染用户环境。
 */
function buildBmpOutCommand(outputPath) {
    const p = escapeLispString(outputPath);

    return `(progn
  (setq _atlisp_shot_fd (getvar "FILEDIA"))
  (setq _atlisp_shot_cd (vl-catch-all-apply 'getvar (list "CMDDIA")))
  (setvar "FILEDIA" 0)
  (if (and _atlisp_shot_cd (not (vl-catch-all-error-p _atlisp_shot_cd)))
      (setvar "CMDDIA" 0))
  (setq _atlisp_shot_err
        (vl-catch-all-apply
          '(lambda () (command "_.BMPOUT" "${p}" ""))))
  (setvar "FILEDIA" _atlisp_shot_fd)
  (if (and _atlisp_shot_cd (not (vl-catch-all-error-p _atlisp_shot_cd)))
      (setvar "CMDDIA" _atlisp_shot_cd))
  (cond
    ((vl-catch-all-error-p _atlisp_shot_err)
      (strcat "ERROR:" (vl-catch-all-error-message _atlisp_shot_err)))
    ((findfile "${p}") "OK")
    (T "NOFILE")))`;
}

/**
 * 导出当前视图为 BMP，并把图片转成 base64（PNG）随结果一起回传。
 * 图片回传是增强能力：导出已经成功时，读回/转码失败只降级为文本，不判整个调用失败。
 * @param {string|null} outputPath CAD 所在机器上的输出路径；省略时用 CAD 侧临时目录
 * @param {boolean} [returnBase64=true] false 时只落盘、不占用上下文
 */
export async function exportBmp(outputPath = null, returnBase64 = true) {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };

    /* 省略路径时由本进程决定 CAD 侧临时文件。这在远程部署（agent 在 Linux、
       CAD 在 Windows）时是必需的：agent 不可能猜到 Windows 的合法临时目录。
       自动生成路径不做 validateFilePath —— 它不受 .. / client roots 约束，
       也不该因为客户端 roots 白名单把系统临时目录挡掉。 */
    const autoTemp = !outputPath;
    if (autoTemp) {
        outputPath = path.join(os.tmpdir(), `atlisp-screenshot-${Date.now()}.bmp`);
    }
    try {
        if (!autoTemp) validateFilePath(outputPath);
        const result = String(await cad.sendCommandWithResult(buildBmpOutCommand(outputPath)) || '')
            .trim()
            .replace(/^"(.*)"$/, '$1');
        if (result.startsWith('ERROR:')) {
            return {
                content: [{ type: 'text', text: `导出 BMP 失败: ${result.slice(6).trim()}` }],
                isError: true,
            };
        }
        if (result !== 'OK') {
            return {
                content: [{
                    type: 'text',
                    text: `导出 BMP 失败：未找到导出文件（当前 CAD 可能不支持 BMPOUT，或路径无写权限）${result ? `：${result}` : ''}`,
                }],
                isError: true,
            };
        }
    } catch (e) {
        return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true };
    }

    const structuredContent = { outputPath, embedded: false, persisted: !autoTemp || returnBase64 === false };
    const exportedText = `已导出 BMP: ${outputPath}`;
    if (returnBase64 === false) {
        return { content: [{ type: 'text', text: exportedText }], structuredContent };
    }

    // 只读回 .bmp：导出失败时路径上可能还留着别的文件，不能把无关文件当截图回传
    if (!/\.bmp$/i.test(outputPath)) {
        structuredContent.note = '仅对 .bmp 路径内嵌图片（BMPOUT 可能自动补扩展名，请显式写 .bmp）';
        return {
            content: [{ type: 'text', text: `${exportedText}；图片未内嵌：${structuredContent.note}` }],
            structuredContent,
        };
    }

    let lastError = null;
    for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt++) {
        try {
            /* 自动临时文件读完即删：调用方没有指定路径，留着只会堆在 CAD 机器上。 */
            const image = await cad.readImageBase64(outputPath, { deleteAfterRead: autoTemp });
            structuredContent.embedded = true;
            structuredContent.mimeType = image.mimeType;
            structuredContent.size = image.size;
            structuredContent.bmpSize = image.sourceSize;
            return {
                content: [
                    {
                        type: 'text',
                        text: `${exportedText}（已内嵌 ${image.mimeType}，${formatBytes(image.size)}）`,
                    },
                    { type: 'image', data: image.base64, mimeType: image.mimeType },
                ],
                structuredContent,
            };
        } catch (e) {
            lastError = e;
            // 超过回传上限时重试没有意义（文件已落盘，只是不内嵌）
            if (e.code === 'FILE_TOO_LARGE') break;
            if (attempt < SNAPSHOT_READ_ATTEMPTS - 1) {
                await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_READ_RETRY_MS));
            }
        }
    }

    structuredContent.note = lastError?.code === 'ENOENT'
        ? `未找到导出文件（当前 CAD 可能不支持 BMPOUT，或路径无写权限）：${lastError.message}`
        : (lastError?.message || '读取图片失败');
    if (lastError?.code === 'FILE_TOO_LARGE') structuredContent.persisted = true;
    return {
        content: [{ type: 'text', text: `${exportedText}；图片未内嵌：${structuredContent.note}` }],
        structuredContent,
    };
}
export async function exportStl(outputPath, handle = null) {
    if (!cad.connected) { await cad.connect(); }
    if (!cad.connected) return { content: [{ type: 'text', text: '未连接 CAD' }], isError: true };
    try {
        validateFilePath(outputPath);
        const sel = handle ? `(ssadd (handent "${escapeLispString(handle)}"))` : '(ssget "_X" \'((0 . "3DSOLID")))';
        await cad.sendCommand(`(command "_.EXPORT" "${escapeLispString(outputPath)}" "" ${sel})\n`);
        return { content: [{ type: 'text', text: `已导出 STL: ${outputPath}` }] };
    } catch (e) { return { content: [{ type: 'text', text: `错误: ${e.message}` }], isError: true }; }
}