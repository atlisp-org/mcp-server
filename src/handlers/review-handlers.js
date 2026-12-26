// =============================================================================
// review-handlers.js — 施工图深度审查快照实现（只读）
// =============================================================================
import { cad } from '../cad.js';
import { log } from '../logger.js';
import { ensureCad } from './resource-utils.js';
import { parseLispRecursive } from '../handler-utils.js';
import { getFrames } from './resource-snapshot.js';

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** 把 LISP alist（解析后的 [key, value] 数组）转成普通对象。 */
export function alistToObject(value) {
  if (!Array.isArray(value)) return {};
  const out = {};
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length === 0) continue;
    const key = String(pair[0]);
    out[key] = pair.length === 2 ? pair[1] : pair.length > 2 ? pair.slice(1) : null;
  }
  return out;
}

function alistItems(value) {
  if (!Array.isArray(value)) return [];
  return value.map(alistToObject);
}

export function buildAuditSnapshotCode(options = {}) {
  const maxDims = clampInt(options.maxDimensions, 200, 1, 2000);
  const maxTexts = clampInt(options.maxTexts, 300, 1, 1000);
  const maxGeometry = clampInt(options.maxGeometry, 300, 1, 2000);
  const maxTables = clampInt(options.maxTables, 10, 1, 50);
  const maxTableRows = clampInt(options.maxTableRows, 50, 1, 200);
  const maxTableCols = clampInt(options.maxTableCols, 20, 1, 100);
  const maxInserts = clampInt(options.maxInserts, 200, 1, 1000);
  const maxPolygons = clampInt(options.maxPolygons, 100, 1, 500);

  return `(progn
  (vl-load-com)
  (setq _at:snap-ents nil _at:snap-dims nil _at:snap-texts nil _at:snap-geoms nil)
  (setq _at:snap-tables nil)
  (setq _at:snap-polys nil)
  (setq _at:snap-inserts nil)
  (setq _at:snap-blks nil _at:snap-dcount 0 _at:snap-tcount 0 _at:snap-gcount 0 _at:snap-icount 0)
  (setq _at:snap-dcut 0 _at:snap-tcut 0 _at:snap-gcut 0 _at:snap-tbcnt 0 _at:snap-tbcut 0)
  (setq _at:snap-inscut 0 _at:snap-pcount 0 _at:snap-pcut 0)
  (defun _at:snap-inc (key al / p)
    (if (setq p (assoc key al))
      (subst (cons key (1+ (cdr p))) p al)
      (cons (cons key 1) al)))
  (defun _at:snap-table (e / obj rows cols cells r c row v)
    (setq obj (vl-catch-all-apply 'vlax-ename->vla-object (list e)))
    (if (vl-catch-all-error-p obj)
      nil
      (progn
        (setq rows (vl-catch-all-apply 'vlax-get (list obj 'Rows)))
        (setq cols (vl-catch-all-apply 'vlax-get (list obj 'Columns)))
        (if (or (vl-catch-all-error-p rows) (vl-catch-all-error-p cols)
                (not (numberp rows)) (not (numberp cols))
                (<= rows 0) (<= cols 0))
          nil
          (progn
            (setq r 0 cells nil)
            (while (and (< r rows) (< r ${maxTableRows}))
              (setq c 0 row nil)
              (while (and (< c cols) (< c ${maxTableCols}))
                (setq v (vl-catch-all-apply 'vlax-invoke (list obj 'GetText r c)))
                (setq row (cons (if (vl-catch-all-error-p v) "" (if (stringp v) v (vl-princ-to-string v))) row))
                (setq c (1+ c)))
              (setq cells (cons (reverse row) cells))
              (setq r (1+ r)))
            (list (cons 'rows rows) (cons 'cols cols) (cons 'cells (reverse cells))))))))
  (setq _at:snap-lcount 0 _at:snap-lnames nil)
  (setq _at:snap-le (tblnext "layer" t))
  (while _at:snap-le
    (setq _at:snap-lcount (1+ _at:snap-lcount))
    (if (< (length _at:snap-lnames) 200)
      (setq _at:snap-lnames (cons (cdr (assoc 2 _at:snap-le)) _at:snap-lnames)))
    (setq _at:snap-le (tblnext "layer" nil)))
  (setq _at:snap-ss (ssget "_X") _at:snap-total 0)
  (if _at:snap-ss
    (progn
      (setq _at:snap-total (sslength _at:snap-ss) _at:snap-i 0)
      (while (< _at:snap-i _at:snap-total)
        (setq _at:snap-e (ssname _at:snap-ss _at:snap-i)
              _at:snap-ed (entget _at:snap-e)
              _at:snap-typ (cdr (assoc 0 _at:snap-ed))
              _at:snap-lay (cdr (assoc 8 _at:snap-ed))
              _at:snap-h (cdr (assoc 5 _at:snap-ed)))
        (setq _at:snap-ents (_at:snap-inc _at:snap-typ _at:snap-ents))
        (cond
          ((= _at:snap-typ "DIMENSION")
            (setq _at:snap-dcount (1+ _at:snap-dcount))
            (if (< (length _at:snap-dims) ${maxDims})
              (progn
                (setq _at:snap-m (cdr (assoc 42 _at:snap-ed))
                      _at:snap-txt (cdr (assoc 1 _at:snap-ed))
                      _at:snap-sty (cdr (assoc 3 _at:snap-ed))
                      _at:snap-dt (cdr (assoc 70 _at:snap-ed)))
                (setq _at:snap-dims
                  (cons
                    (list
                      (cons 'handle (if _at:snap-h _at:snap-h ""))
                      (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                      (cons 'style (if _at:snap-sty _at:snap-sty ""))
                      (cons 'measurement (if (numberp _at:snap-m) _at:snap-m 0.0))
                      (cons 'text (if _at:snap-txt _at:snap-txt ""))
                      (cons 'dimtype (if (numberp _at:snap-dt) _at:snap-dt 0)))
                    _at:snap-dims)))
              (setq _at:snap-dcut 1)))
          ((member _at:snap-typ '("TEXT" "MTEXT" "ATTRIB"))
            (setq _at:snap-tcount (1+ _at:snap-tcount))
            (if (< (length _at:snap-texts) ${maxTexts})
              (progn
                (setq _at:snap-txt (cdr (assoc 1 _at:snap-ed))
                      _at:snap-hgt (cdr (assoc 40 _at:snap-ed))
                      _at:snap-sty (cdr (assoc 7 _at:snap-ed))
                      _at:snap-p (cdr (assoc 10 _at:snap-ed)))
                (setq _at:snap-texts
                  (cons
                    (list
                      (cons 'handle (if _at:snap-h _at:snap-h ""))
                      (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                      (cons 'type _at:snap-typ)
                      (cons 'text (if _at:snap-txt _at:snap-txt ""))
                      (cons 'height (if (numberp _at:snap-hgt) _at:snap-hgt 0.0))
                      (cons 'style (if _at:snap-sty _at:snap-sty ""))
                      (cons 'x (if (and _at:snap-p (numberp (car _at:snap-p))) (car _at:snap-p) 0.0))
                      (cons 'y (if (and _at:snap-p (numberp (cadr _at:snap-p))) (cadr _at:snap-p) 0.0)))
                    _at:snap-texts)))
              (setq _at:snap-tcut 1)))
          ((= _at:snap-typ "ACAD_TABLE")
            (setq _at:snap-tbcnt (1+ _at:snap-tbcnt))
            (if (< (length _at:snap-tables) ${maxTables})
              (progn
                (setq _at:snap-tinfo (_at:snap-table _at:snap-e))
                (if _at:snap-tinfo
                  (setq _at:snap-tables
                    (cons
                      (append
                        (list
                          (cons 'handle (if _at:snap-h _at:snap-h ""))
                          (cons 'layer (if _at:snap-lay _at:snap-lay "0")))
                        _at:snap-tinfo)
                      _at:snap-tables))
                  nil))
              (setq _at:snap-tbcut 1)))
          ((= _at:snap-typ "LWPOLYLINE")
            (if (and (assoc 70 _at:snap-ed) (= 1 (logand 1 (cdr (assoc 70 _at:snap-ed)))))
              (progn
                (setq _at:snap-pcount (1+ _at:snap-pcount))
                (if (< (length _at:snap-polys) ${maxPolygons})
                  (progn
                    (setq _at:snap-pts nil)
                    (foreach _at:snap-g _at:snap-ed
                      (if (= 10 (car _at:snap-g))
                        (setq _at:snap-pts (cons (cdr _at:snap-g) _at:snap-pts))))
                    (setq _at:snap-pts (reverse _at:snap-pts))
                    (if (>= (length _at:snap-pts) 3)
                      (progn
                        (setq _at:snap-area 0.0 _at:snap-i 0 _at:snap-n (length _at:snap-pts)
                              _at:snap-x1 1e300 _at:snap-y1 1e300 _at:snap-x2 -1e300 _at:snap-y2 -1e300)
                        (while (< _at:snap-i _at:snap-n)
                          (setq _at:snap-p1 (nth _at:snap-i _at:snap-pts)
                                _at:snap-p2 (nth (rem (1+ _at:snap-i) _at:snap-n) _at:snap-pts))
                          (if (and _at:snap-p1 _at:snap-p2
                                   (numberp (car _at:snap-p1)) (numberp (cadr _at:snap-p1))
                                   (numberp (car _at:snap-p2)) (numberp (cadr _at:snap-p2)))
                            (progn
                              (setq _at:snap-area (+ _at:snap-area (- (* (car _at:snap-p1) (cadr _at:snap-p2)) (* (car _at:snap-p2) (cadr _at:snap-p1)))))
                              (setq _at:snap-x1 (min _at:snap-x1 (car _at:snap-p1))
                                    _at:snap-y1 (min _at:snap-y1 (cadr _at:snap-p1))
                                    _at:snap-x2 (max _at:snap-x2 (car _at:snap-p1))
                                    _at:snap-y2 (max _at:snap-y2 (cadr _at:snap-p1)))))
                          (setq _at:snap-i (1+ _at:snap-i)))
                        (setq _at:snap-area (/ (abs _at:snap-area) 2.0))
                        (if (> _at:snap-area 0.0)
                          (setq _at:snap-polys
                            (cons
                              (list
                                (cons 'handle (if _at:snap-h _at:snap-h ""))
                                (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                                (cons 'area _at:snap-area)
                                (list 'bbox (list _at:snap-x1 _at:snap-y1 _at:snap-x2 _at:snap-y2)))
                              _at:snap-polys))))))
                  (setq _at:snap-pcut 1)))))
                    ((= _at:snap-typ "INSERT")
            (setq _at:snap-icount (1+ _at:snap-icount))
            (setq _at:snap-bn (cdr (assoc 2 _at:snap-ed)))
            (if (null _at:snap-bn) (setq _at:snap-bn "?"))
            (setq _at:snap-blks (_at:snap-inc _at:snap-bn _at:snap-blks))
            (if (< (length _at:snap-inserts) ${maxInserts})
              (progn
                (setq _at:snap-att nil _at:snap-sub (entnext _at:snap-e))
                (while (and _at:snap-sub
                            (setq _at:snap-sed (entget _at:snap-sub))
                            (= "ATTRIB" (cdr (assoc 0 _at:snap-sed))))
                  (setq _at:snap-att
                    (cons
                      (cons (cdr (assoc 2 _at:snap-sed))
                            (if (cdr (assoc 1 _at:snap-sed)) (cdr (assoc 1 _at:snap-sed)) ""))
                      _at:snap-att))
                  (setq _at:snap-sub (entnext _at:snap-sub)))
                (setq _at:snap-inserts
                  (cons
                    (list
                      (cons 'handle (if _at:snap-h _at:snap-h ""))
                      (cons 'name _at:snap-bn)
                      (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                      (list 'attributes (reverse _at:snap-att)))
                    _at:snap-inserts)))
              (setq _at:snap-inscut 1)))
          ((member _at:snap-typ '("LINE" "CIRCLE" "ARC"))
            (setq _at:snap-gval nil)
            (cond
              ((= _at:snap-typ "LINE")
                (setq _at:snap-p1 (cdr (assoc 10 _at:snap-ed))
                      _at:snap-p2 (cdr (assoc 11 _at:snap-ed)))
                (if (and _at:snap-p1 _at:snap-p2)
                  (setq _at:snap-gval (distance _at:snap-p1 _at:snap-p2))))
              ((= _at:snap-typ "CIRCLE")
                (setq _at:snap-r (cdr (assoc 40 _at:snap-ed)))
                (if (numberp _at:snap-r) (setq _at:snap-gval (* 2.0 _at:snap-r))))
              ((= _at:snap-typ "ARC")
                (setq _at:snap-r (cdr (assoc 40 _at:snap-ed)))
                (if (numberp _at:snap-r) (setq _at:snap-gval _at:snap-r))))
            (if (numberp _at:snap-gval)
              (progn
                (setq _at:snap-gcount (1+ _at:snap-gcount))
                (if (< (length _at:snap-geoms) ${maxGeometry})
                  (setq _at:snap-geoms
                    (cons
                      (list
                        (cons 'handle (if _at:snap-h _at:snap-h ""))
                        (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                        (cons 'type _at:snap-typ)
                        (cons 'value _at:snap-gval))
                      _at:snap-geoms))
                  (setq _at:snap-gcut 1))))))
        (setq _at:snap-i (1+ _at:snap-i)))))
  (setq _at:snap-layouts (vl-catch-all-apply 'layoutlist nil))
  (if (vl-catch-all-error-p _at:snap-layouts) (setq _at:snap-layouts nil))
  (vl-prin1-to-string
    (list
      (cons 'dwgName (getvar "DWGNAME"))
      (cons 'dwgPath (strcat (getvar "DWGPREFIX") (getvar "DWGNAME")))
      (cons 'dwgTitle (getvar "DWGTITLED"))
      (cons 'insunits (getvar "INSUNITS"))
      (cons 'currentLayout (getvar "CTAB"))
      (cons 'entityCount _at:snap-total)
      (list 'entityCounts _at:snap-ents)
      (cons 'layerCount _at:snap-lcount)
      (list 'layerNames (reverse _at:snap-lnames))
      (list 'layouts _at:snap-layouts)
      (list 'blockCounts _at:snap-blks)
      (cons 'insertTotal _at:snap-icount)
      (list 'inserts (reverse _at:snap-inserts))
      (cons 'insertsTruncated _at:snap-inscut)
      (cons 'textTotal _at:snap-tcount)
      (list 'texts (reverse _at:snap-texts))
      (cons 'textsTruncated _at:snap-tcut)
      (cons 'tableTotal _at:snap-tbcnt)
      (list 'tables (reverse _at:snap-tables))
      (cons 'tablesTruncated _at:snap-tbcut)
      (cons 'polygonTotal _at:snap-pcount)
      (list 'polygons (reverse _at:snap-polys))
      (cons 'polygonsTruncated _at:snap-pcut)
      (cons 'dimensionTotal _at:snap-dcount)
      (list 'dimensions (reverse _at:snap-dims))
      (cons 'dimensionsTruncated _at:snap-dcut)
      (cons 'geometryTotal _at:snap-gcount)
      (list 'geometry (reverse _at:snap-geoms))
      (cons 'geometryTruncated _at:snap-gcut)))
)`;
}

function summarizeFrames(frameResult) {
  if (!frameResult || frameResult.connected === false || frameResult.error) {
    return {
      available: false,
      count: 0,
      unmatchedCount: 0,
      frames: [],
      error: frameResult?.error || '图框识别不可用',
    };
  }
  const all = Array.isArray(frameResult.frames) ? frameResult.frames : [];
  return {
    available: true,
    count: Number.isFinite(Number(frameResult.frameCount)) ? Number(frameResult.frameCount) : all.length,
    unmatchedCount: Number(frameResult.unmatchedCount) || 0,
    sources: frameResult.sources || null,
    frames: all.slice(0, 20).map((f) => ({
      handle: f.handle || '',
      layer: f.layer || '',
      bbox: Array.isArray(f.bbox) && f.bbox.length >= 4 ? f.bbox.slice(0, 4).map((v) => Number(v) || 0) : null,
      paperSize: f.paperSize ?? null,
      elongation: f.elongation || '',
      scale: f.scale ?? null,
      source: f.source || '',
      blockName: f.blockName ?? null,
      fields: f.fields || null,
    })),
  };
}

export async function drawingAuditSnapshot(params = {}) {
  await ensureCad();
  const maxDims = clampInt(params.maxDimensions, 200, 1, 2000);
  const maxTexts = clampInt(params.maxTexts, 300, 1, 1000);
  const maxGeometry = clampInt(params.maxGeometry, 300, 1, 2000);
  const maxTables = clampInt(params.maxTables, 10, 1, 50);
  const maxTableRows = clampInt(params.maxTableRows, 50, 1, 200);
  const maxTableCols = clampInt(params.maxTableCols, 20, 1, 100);
  const maxInserts = clampInt(params.maxInserts, 200, 1, 1000);
  const maxPolygons = clampInt(params.maxPolygons, 100, 1, 500);
  const includeFrames = params.includeFrames !== false;

  try {
    const resultStr = await cad.sendCommandWithResult(
      buildAuditSnapshotCode({
        maxDimensions: maxDims,
        maxTexts,
        maxGeometry,
        maxTables,
        maxTableRows,
        maxTableCols,
        maxInserts,
        maxPolygons,
      }),
    );
    const parsed = parseLispRecursive(resultStr);
    if (!Array.isArray(parsed)) {
      return {
        content: [{ type: 'text', text: '施工图审查快照解析失败' }],
        isError: true,
      };
    }
    const raw = alistToObject(parsed);
    let frames = { available: false, count: 0, unmatchedCount: 0, frames: [] };
    if (includeFrames) {
      try {
        frames = summarizeFrames(await getFrames({ limit: 50, includeUnmatched: true }));
      } catch (e) {
        frames = {
          available: false,
          count: 0,
          unmatchedCount: 0,
          frames: [],
          error: e.message,
        };
      }
    }
    const payload = {
      connected: true,
      platform: cad.getPlatform ? cad.getPlatform() : null,
      dwgName: raw.dwgName || '',
      dwgPath: raw.dwgPath || '',
      dwgTitle: Number(raw.dwgTitle) || 0,
      insunits: Number(raw.insunits) || 0,
      currentLayout: raw.currentLayout || '',
      entityCount: Number(raw.entityCount) || 0,
      entityCounts: raw.entityCounts ? alistToObject(raw.entityCounts) : {},
      layers: {
        count: Number(raw.layerCount) || 0,
        names: Array.isArray(raw.layerNames) ? raw.layerNames.map(String) : [],
      },
      layouts: Array.isArray(raw.layouts) ? raw.layouts.map(String) : [],
      inserts: {
        total: Number(raw.insertTotal) || 0,
        truncated: Boolean(raw.insertsTruncated),
        byBlock: raw.blockCounts ? alistToObject(raw.blockCounts) : {},
        items: alistItems(raw.inserts).map((i) => ({
          handle: String(i.handle || ''),
          name: String(i.name || ''),
          layer: String(i.layer || ''),
          attributes: i.attributes
            ? Object.fromEntries(
                Object.entries(alistToObject(i.attributes))
                  .slice(0, 50)
                  .map(([k, v]) => [String(k).slice(0, 64), String(v ?? '').slice(0, 200)]),
              )
            : {},
        })),
      },
      texts: {
        total: Number(raw.textTotal) || 0,
        truncated: Boolean(raw.textsTruncated),
        items: alistItems(raw.texts).map((t) => ({
          ...t,
          text: String(t.text || '').slice(0, 240),
        })),
      },
      tables: {
        total: Number(raw.tableTotal) || 0,
        truncated: Boolean(raw.tablesTruncated),
        items: alistItems(raw.tables).map((t) => ({
          handle: String(t.handle || ''),
          layer: String(t.layer || ''),
          rows: Number(t.rows) || 0,
          cols: Number(t.cols) || 0,
          cells: Array.isArray(t.cells)
            ? t.cells.map((row) => (Array.isArray(row) ? row.map((v) => String(v ?? '').slice(0, 120)) : []))
            : [],
        })),
      },
      polygons: {
        total: Number(raw.polygonTotal) || 0,
        truncated: Boolean(raw.polygonsTruncated),
        items: alistItems(raw.polygons).map((p) => ({
          handle: String(p.handle || ''),
          layer: String(p.layer || ''),
          area: Number(p.area) || 0,
          bbox: Array.isArray(p.bbox) && p.bbox.length >= 4 ? p.bbox.slice(0, 4).map((v) => Number(v) || 0) : null,
        })),
      },
      dimensions: {
        total: Number(raw.dimensionTotal) || 0,
        truncated: Boolean(raw.dimensionsTruncated),
        items: alistItems(raw.dimensions),
      },
      geometry: {
        total: Number(raw.geometryTotal) || 0,
        truncated: Boolean(raw.geometryTruncated),
        items: alistItems(raw.geometry),
      },
      frames,
      limits: {
        maxDimensions: maxDims,
        maxTexts,
        maxGeometry,
        maxTables,
        maxTableRows,
        maxTableCols,
        maxInserts,
        maxPolygons,
      },
      scannedAt: new Date().toISOString(),
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  } catch (e) {
    log(`drawingAuditSnapshot error: ${e.message}`);
    return {
      content: [{ type: 'text', text: `施工图审查快照失败: ${e.message}` }],
      isError: true,
    };
  }
}

// =============================================================================
// drawing_extract_facts — 统一识图事实契约（atlisp.drawing-facts.v1）
// 复用 drawing_audit_snapshot 的确定性提取，不新增 CAD 端 LISP；把结果映射为
// 稳定契约供 agent / server / KB / 基准评测消费（docs/schemas/atlisp.drawing-facts.v1）。
// =============================================================================

const INSUNITS_NAME = {
  0: 'unitless', 1: 'inches', 2: 'feet', 3: 'miles', 4: 'mm', 5: 'cm', 6: 'm',
  7: 'km', 8: 'microinches', 9: 'mils', 10: 'yards', 11: 'angstroms',
  12: 'nanometers', 13: 'microns', 14: 'decimeters', 15: 'decameters',
  16: 'hectometers', 17: 'gigameters', 18: 'astronomical units',
  19: 'light years', 20: 'parsecs',
};

export function insunitsName(code) {
  const n = Number(code);
  return INSUNITS_NAME[n] || (Number.isFinite(n) ? String(n) : 'unitless');
}

function finiteNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function factsFromSnapshot(snapshot = {}) {
  const s = snapshot || {};
  const frames = ((s.frames && s.frames.frames) || []).map((f, i) => {
    const fields = f.fields && typeof f.fields === 'object' ? f.fields : null;
    const name = (fields && (fields.title || fields.name || fields.number))
      || f.handle || `frame-${i + 1}`;
    return {
      name: String(name),
      handle: String(f.handle || ''),
      layout: f.layout ?? s.currentLayout ?? null,
      bbox: Array.isArray(f.bbox) ? f.bbox.map((v) => Number(v) || 0) : [],
      scale: f.scale != null && f.scale !== '' ? String(f.scale) : null,
      titleblock: fields,
      confidence: 1.0,
    };
  });

  const layers = ((s.layers && s.layers.names) || []).map((name) => ({ name: String(name) }));

  const entities = [];
  for (const i of (s.inserts && s.inserts.items) || []) {
    entities.push({
      type: 'INSERT',
      handle: String(i.handle || ''),
      layer: String(i.layer || ''),
      block: String(i.name || ''),
      attribs: i.attributes || {},
    });
  }
  for (const t of (s.texts && s.texts.items) || []) {
    entities.push({
      type: String(t.type || 'TEXT'),
      handle: String(t.handle || ''),
      layer: String(t.layer || ''),
      text: String(t.text || ''),
    });
  }
  for (const t of (s.tables && s.tables.items) || []) {
    entities.push({ type: 'ACAD_TABLE', handle: String(t.handle || ''), layer: String(t.layer || '') });
  }
  for (const d of (s.dimensions && s.dimensions.items) || []) {
    entities.push({ type: 'DIMENSION', handle: String(d.handle || ''), layer: String(d.layer || '') });
  }
  for (const p of (s.polygons && s.polygons.items) || []) {
    entities.push({
      type: 'LWPOLYLINE',
      handle: String(p.handle || ''),
      layer: String(p.layer || ''),
      bbox: Array.isArray(p.bbox) ? p.bbox.map((v) => Number(v) || 0) : [],
    });
  }
  for (const g of (s.geometry && s.geometry.items) || []) {
    entities.push({
      type: String(g.type || 'GEOMETRY'),
      handle: String(g.handle || ''),
      layer: String(g.layer || ''),
    });
  }

  const byBlock = (s.inserts && s.inserts.byBlock) || {};
  const counts = {};
  for (const [k, v] of Object.entries(byBlock)) counts[k] = Number(v) || 0;
  if (Object.keys(counts).length === 0) {
    for (const i of (s.inserts && s.inserts.items) || []) {
      const k = i.name || '?';
      counts[k] = (counts[k] || 0) + 1;
    }
  }
  const attribTags = {};
  for (const i of (s.inserts && s.inserts.items) || []) {
    const k = i.name || '?';
    attribTags[k] = attribTags[k] || new Set();
    for (const tag of Object.keys(i.attributes || {})) attribTags[k].add(tag);
  }
  const blocks = Object.entries(counts).map(([name, count]) => {
    const tags = Array.from(attribTags[name] || []);
    return {
      name,
      count,
      has_attributes: tags.length > 0,
      attrib_tags: tags,
    };
  });

  const texts = ((s.texts && s.texts.items) || []).map((t) => {
    const row = {
      handle: String(t.handle || ''),
      layer: String(t.layer || ''),
      type: String(t.type || 'TEXT'),
      content: String(t.text || ''),
    };
    const x = finiteNumber(t.x);
    const y = finiteNumber(t.y);
    const h = finiteNumber(t.height);
    if (x !== null) row.x = x;
    if (y !== null) row.y = y;
    if (h !== null) row.height = h;
    return row;
  });

  const tables = ((s.tables && s.tables.items) || []).map((t) => ({
    handle: String(t.handle || ''),
    layer: String(t.layer || ''),
    row_count: Number(t.rows) || 0,
    col_count: Number(t.cols) || 0,
    rows: Array.isArray(t.cells)
      ? t.cells.map((row) => (Array.isArray(row) ? row.map((v) => String(v ?? '')) : []))
      : [],
    source: 'ACAD_TABLE',
  }));

  const dimensions = ((s.dimensions && s.dimensions.items) || []).map((d) => ({
    handle: String(d.handle || ''),
    layer: String(d.layer || ''),
    type: 'DIMENSION',
    text: d.text != null && d.text !== '' ? String(d.text) : null,
    measured: finiteNumber(d.measurement),
  }));

  const summary = {
    entity_count: Number(s.entityCount) || 0,
    layer_count: Number(s.layers && s.layers.count) || layers.length,
    block_count: blocks.length,
    frame_count: Number(s.frames && s.frames.count) || frames.length,
    text_count: Number(s.texts && s.texts.total) || texts.length,
    dimension_count: Number(s.dimensions && s.dimensions.total) || dimensions.length,
    table_count: Number(s.tables && s.tables.total) || tables.length,
    room_count: 0,
    door_count: 0,
    window_count: 0,
    issue_count: 0,
  };

  return {
    schema: 'atlisp.drawing-facts.v1',
    generated: new Date().toISOString(),
    source: {
      drawing: String(s.dwgName || ''),
      path: s.dwgPath ? String(s.dwgPath) : null,
      units: insunitsName(s.insunits),
      scale: null,
      cad_platform: s.platform ? String(s.platform) : null,
      cad_version: null,
      extractor: 'mcp-server:drawing_audit_snapshot',
      extractor_version: 'mcp-server',
      privacy: {},
    },
    summary,
    frames,
    layers,
    entities,
    blocks,
    texts,
    tables,
    dimensions,
    rooms: [],
    doors: [],
    windows: [],
    grids: [],
    issues: [],
    provenance: {
      pipeline: 'mcp:drawing_audit_snapshot->atlisp.drawing-facts.v1',
      vision_used: false,
      model: '',
      extractor_version: 'mcp-server',
      note: '确定性实体事实；语义对象/视觉线索/规则问题由下游分析补充；自检不替代专业审查',
    },
  };
}

export async function drawingExtractFacts(params = {}) {
  const snap = await drawingAuditSnapshot(params);
  if (snap && snap.isError) return snap;
  const snapshot = snap && snap.structuredContent;
  if (!snapshot || snapshot.connected === false) {
    return {
      content: [{ type: 'text', text: '提取图纸事实失败：CAD 未连接' }],
      isError: true,
    };
  }
  try {
    const facts = factsFromSnapshot(snapshot);
    return {
      content: [{ type: 'text', text: JSON.stringify(facts, null, 2) }],
      structuredContent: facts,
    };
  } catch (e) {
    log(`drawingExtractFacts error: ${e.message}`);
    return {
      content: [{ type: 'text', text: `提取图纸事实失败: ${e.message}` }],
      isError: true,
    };
  }
}
