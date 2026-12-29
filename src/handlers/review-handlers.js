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

/**
 * 大小写不敏感地读取 LISP alist 转出的对象字段。
 *
 * CAD 的 `vl-prin1-to-string` 把符号按大写输出（`DWGNAME` / `ENTITYCOUNT` /
 * `HANDLE`），而 JS 侧按 camelCase/lowercase 读取；早期实现直接 `raw.dwgName`
 * 在真实 CAD 上永远是 undefined，快照因此返回空图。所有读取都要经过这里。
 */
export function ciGet(obj, ...names) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const name of names) {
    if (name in obj) return obj[name];
    const lower = String(name).toLowerCase();
    for (const key of Object.keys(obj)) {
      if (String(key).toLowerCase() === lower) return obj[key];
    }
  }
  return undefined;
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
  (setq _at:snap-layeritems nil _at:snap-lwmap nil)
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
  (setq _at:snap-lcount 0 _at:snap-lnames nil _at:snap-layeritems nil _at:snap-lwmap nil)
  (setq _at:snap-le (tblnext "layer" t))
  (while _at:snap-le
    (setq _at:snap-lcount (1+ _at:snap-lcount)
          _at:snap-ln (cdr (assoc 2 _at:snap-le))
          _at:snap-lcol (cdr (assoc 62 _at:snap-le))
          _at:snap-ltyp (cdr (assoc 6 _at:snap-le))
          _at:snap-lfl (cdr (assoc 70 _at:snap-le))
          _at:snap-llw (cdr (assoc 370 _at:snap-le)))
    (if (< (length _at:snap-lnames) 200)
      (progn
        (setq _at:snap-lnames (cons _at:snap-ln _at:snap-lnames))
        (setq _at:snap-layeritems
          (cons
            (list
              (cons 'name _at:snap-ln)
              (cons 'color (if (numberp _at:snap-lcol) (abs _at:snap-lcol) 7))
              (cons 'linetype (if (stringp _at:snap-ltyp) _at:snap-ltyp "Continuous"))
              (cons 'off (if (and (numberp _at:snap-lcol) (< _at:snap-lcol 0)) T nil))
              (cons 'frozen (if (and (numberp _at:snap-lfl) (= 1 (logand 1 _at:snap-lfl))) T nil))
              (cons 'lineweight (if (numberp _at:snap-llw) _at:snap-llw -3)))
            _at:snap-layeritems))
        (if (numberp _at:snap-llw)
          (setq _at:snap-lwmap (cons (cons _at:snap-ln _at:snap-llw) _at:snap-lwmap)))))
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
        (setq _at:snap-lw (cdr (assoc 370 _at:snap-ed)))
        (if (null _at:snap-lw)
          (progn
            (setq _at:snap-lwl (cdr (assoc _at:snap-lay _at:snap-lwmap)))
            (if (numberp _at:snap-lwl) (setq _at:snap-lw _at:snap-lwl))))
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
                      (cons 'dimtype (if (numberp _at:snap-dt) _at:snap-dt 0))
                      (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3)))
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
                      (cons 'y (if (and _at:snap-p (numberp (cadr _at:snap-p))) (cadr _at:snap-p) 0.0))
                      (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3)))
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
                          (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                          (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3)))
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
                                (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3))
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
                (setq _at:snap-inspt (cdr (assoc 10 _at:snap-ed))
                      _at:snap-inrot (cdr (assoc 50 _at:snap-ed))
                      _at:snap-bbox nil
                      _at:snap-obj (vl-catch-all-apply 'vlax-ename->vla-object (list _at:snap-e)))
                (if (not (vl-catch-all-error-p _at:snap-obj))
                  (progn
                    (setq _at:snap-mn (vlax-3d-point (list 0.0 0.0 0.0))
                          _at:snap-mx (vlax-3d-point (list 0.0 0.0 0.0)))
                    (if (not (vl-catch-all-error-p
                              (vl-catch-all-apply 'vla-getboundingbox
                                (list _at:snap-obj '_at:snap-mn '_at:snap-mx))))
                      (progn
                        (setq _at:snap-mnl (vl-catch-all-apply 'vlax-safearray->list (list _at:snap-mn))
                              _at:snap-mxl (vl-catch-all-apply 'vlax-safearray->list (list _at:snap-mx)))
                        (if (and (not (vl-catch-all-error-p _at:snap-mnl))
                                 (not (vl-catch-all-error-p _at:snap-mxl))
                                 (listp _at:snap-mnl) (listp _at:snap-mxl))
                          (setq _at:snap-bbox
                            (list (car _at:snap-mnl) (cadr _at:snap-mnl)
                                  (car _at:snap-mxl) (cadr _at:snap-mxl))))))))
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
                    (append
                      (list
                        (cons 'handle (if _at:snap-h _at:snap-h ""))
                        (cons 'name _at:snap-bn)
                        (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                        (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3))
                        (list 'attributes (reverse _at:snap-att)))
                      (if (and _at:snap-inspt (numberp (car _at:snap-inspt)) (numberp (cadr _at:snap-inspt)))
                        (list (cons 'x (car _at:snap-inspt)) (cons 'y (cadr _at:snap-inspt))) nil)
                      (if (numberp _at:snap-inrot) (list (cons 'rotation _at:snap-inrot)) nil)
                      (if _at:snap-bbox (list (list 'bbox _at:snap-bbox)) nil))
                    _at:snap-inserts)))
              (setq _at:snap-inscut 1)))
          ((member _at:snap-typ '("LINE" "CIRCLE" "ARC"))
            (setq _at:snap-gval nil _at:snap-gex nil)
            (cond
              ((= _at:snap-typ "LINE")
                (setq _at:snap-p1 (cdr (assoc 10 _at:snap-ed))
                      _at:snap-p2 (cdr (assoc 11 _at:snap-ed)))
                (if (and _at:snap-p1 _at:snap-p2)
                  (progn
                    (setq _at:snap-gval (distance _at:snap-p1 _at:snap-p2)
                          _at:snap-gex
                          (list
                            (cons 'x1 (car _at:snap-p1)) (cons 'y1 (cadr _at:snap-p1))
                            (cons 'x2 (car _at:snap-p2)) (cons 'y2 (cadr _at:snap-p2))
                            (list 'bbox
                              (list (min (car _at:snap-p1) (car _at:snap-p2))
                                    (min (cadr _at:snap-p1) (cadr _at:snap-p2))
                                    (max (car _at:snap-p1) (car _at:snap-p2))
                                    (max (cadr _at:snap-p1) (cadr _at:snap-p2)))))))))
              ((= _at:snap-typ "CIRCLE")
                (setq _at:snap-p1 (cdr (assoc 10 _at:snap-ed))
                      _at:snap-r (cdr (assoc 40 _at:snap-ed)))
                (if (and _at:snap-p1 (numberp _at:snap-r))
                  (setq _at:snap-gval (* 2.0 _at:snap-r)
                        _at:snap-gex
                        (list
                          (cons 'x (car _at:snap-p1)) (cons 'y (cadr _at:snap-p1))
                          (cons 'radius _at:snap-r)
                          (list 'bbox
                            (list (- (car _at:snap-p1) _at:snap-r)
                                  (- (cadr _at:snap-p1) _at:snap-r)
                                  (+ (car _at:snap-p1) _at:snap-r)
                                  (+ (cadr _at:snap-p1) _at:snap-r)))))))
              ((= _at:snap-typ "ARC")
                (setq _at:snap-p1 (cdr (assoc 10 _at:snap-ed))
                      _at:snap-r (cdr (assoc 40 _at:snap-ed))
                      _at:snap-a1 (cdr (assoc 50 _at:snap-ed))
                      _at:snap-a2 (cdr (assoc 51 _at:snap-ed)))
                (if (and _at:snap-p1 (numberp _at:snap-r))
                  (setq _at:snap-gval _at:snap-r
                        _at:snap-gex
                        (append
                          (list
                            (cons 'x (car _at:snap-p1)) (cons 'y (cadr _at:snap-p1))
                            (cons 'radius _at:snap-r)
                            (list 'bbox
                              (list (- (car _at:snap-p1) _at:snap-r)
                                    (- (cadr _at:snap-p1) _at:snap-r)
                                    (+ (car _at:snap-p1) _at:snap-r)
                                    (+ (cadr _at:snap-p1) _at:snap-r))))
                          (if (numberp _at:snap-a1) (list (cons 'start_angle _at:snap-a1)) nil)
                          (if (numberp _at:snap-a2) (list (cons 'end_angle _at:snap-a2)) nil))))))
            (if (numberp _at:snap-gval)
              (progn
                (setq _at:snap-gcount (1+ _at:snap-gcount))
                (if (< (length _at:snap-geoms) ${maxGeometry})
                  (setq _at:snap-geoms
                    (cons
                      (append
                        (list
                          (cons 'handle (if _at:snap-h _at:snap-h ""))
                          (cons 'layer (if _at:snap-lay _at:snap-lay "0"))
                          (cons 'type _at:snap-typ)
                          (cons 'value _at:snap-gval)
                          (cons 'lineweight (if (numberp _at:snap-lw) _at:snap-lw -3)))
                        _at:snap-gex)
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
      (list 'layerItems (reverse _at:snap-layeritems))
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
    const rawInserts = ciGet(raw, 'inserts');
    const rawTexts = ciGet(raw, 'texts');
    const rawTables = ciGet(raw, 'tables');
    const rawPolygons = ciGet(raw, 'polygons');
    const rawDimensions = ciGet(raw, 'dimensions');
    const rawGeometry = ciGet(raw, 'geometry');
    const rawEntityCounts = ciGet(raw, 'entityCounts');
    const rawBlockCounts = ciGet(raw, 'blockCounts');
    const rawLayerNames = ciGet(raw, 'layerNames');
    const rawLayouts = ciGet(raw, 'layouts');
    const dimItems = alistItems(rawDimensions).map((d) => ({
      handle: String(ciGet(d, 'handle') || ''),
      layer: String(ciGet(d, 'layer') || ''),
      style: String(ciGet(d, 'style') || ''),
      measurement: Number(ciGet(d, 'measurement')) || 0,
      text: String(ciGet(d, 'text') || ''),
      dimtype: Number(ciGet(d, 'dimtype')) || 0,
      lineweight: Number.isFinite(Number(ciGet(d, 'lineweight'))) ? Number(ciGet(d, 'lineweight')) : null,
    }));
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
      dwgName: ciGet(raw, 'dwgName') || '',
      dwgPath: ciGet(raw, 'dwgPath') || '',
      dwgTitle: Number(ciGet(raw, 'dwgTitle')) || 0,
      insunits: Number(ciGet(raw, 'insunits')) || 0,
      currentLayout: ciGet(raw, 'currentLayout') || '',
      entityCount: Number(ciGet(raw, 'entityCount')) || 0,
      entityCounts: rawEntityCounts ? alistToObject(rawEntityCounts) : {},
      layers: {
        count: Number(ciGet(raw, 'layerCount')) || 0,
        names: Array.isArray(rawLayerNames) ? rawLayerNames.map(String) : [],
        items: alistItems(ciGet(raw, 'layerItems')).map((l) => ({
          name: String(ciGet(l, 'name') || ''),
          color: Number.isFinite(Number(ciGet(l, 'color'))) ? Number(ciGet(l, 'color')) : null,
          linetype: ciGet(l, 'linetype') != null ? String(ciGet(l, 'linetype')) : null,
          off: Boolean(ciGet(l, 'off')),
          frozen: Boolean(ciGet(l, 'frozen')),
          lineweight: Number.isFinite(Number(ciGet(l, 'lineweight'))) ? Number(ciGet(l, 'lineweight')) : null,
        })),
      },
      layouts: Array.isArray(rawLayouts) ? rawLayouts.map(String) : [],
      inserts: {
        total: Number(ciGet(raw, 'insertTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'insertsTruncated')),
        byBlock: rawBlockCounts ? alistToObject(rawBlockCounts) : {},
        items: alistItems(rawInserts).map((i) => {
          const ib = ciGet(i, 'bbox');
          const row = {
            handle: String(ciGet(i, 'handle') || ''),
            name: String(ciGet(i, 'name') || ''),
            layer: String(ciGet(i, 'layer') || ''),
            attributes: ciGet(i, 'attributes')
              ? Object.fromEntries(
                  Object.entries(alistToObject(ciGet(i, 'attributes')))
                    .slice(0, 50)
                    .map(([k, v]) => [String(k).slice(0, 64), String(v ?? '').slice(0, 200)]),
                )
              : {},
          };
          const ix = Number(ciGet(i, 'x'));
          const iy = Number(ciGet(i, 'y'));
          const irot = Number(ciGet(i, 'rotation'));
          const ilw = Number(ciGet(i, 'lineweight'));
          if (Number.isFinite(ix) && Number.isFinite(iy)) { row.x = ix; row.y = iy; }
          if (Number.isFinite(irot)) row.rotation = irot;
          if (Number.isFinite(ilw)) row.lineweight = ilw;
          if (Array.isArray(ib) && ib.length >= 4) row.bbox = ib.slice(0, 4).map((v) => Number(v) || 0);
          return row;
        }),
      },
      texts: {
        total: Number(ciGet(raw, 'textTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'textsTruncated')),
        items: alistItems(rawTexts).map((t) => ({
          handle: String(ciGet(t, 'handle') || ''),
          layer: String(ciGet(t, 'layer') || ''),
          type: String(ciGet(t, 'type') || 'TEXT'),
          text: String(ciGet(t, 'text') || '').slice(0, 240),
          height: Number(ciGet(t, 'height')) || 0,
          style: String(ciGet(t, 'style') || ''),
          x: Number(ciGet(t, 'x')) || 0,
          y: Number(ciGet(t, 'y')) || 0,
          lineweight: Number.isFinite(Number(ciGet(t, 'lineweight'))) ? Number(ciGet(t, 'lineweight')) : null,
        })),
      },
      tables: {
        total: Number(ciGet(raw, 'tableTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'tablesTruncated')),
        items: alistItems(rawTables).map((t) => {
          const cells = ciGet(t, 'cells');
          return {
            handle: String(ciGet(t, 'handle') || ''),
            layer: String(ciGet(t, 'layer') || ''),
            rows: Number(ciGet(t, 'rows')) || 0,
            cols: Number(ciGet(t, 'cols')) || 0,
            lineweight: Number.isFinite(Number(ciGet(t, 'lineweight'))) ? Number(ciGet(t, 'lineweight')) : null,
            cells: Array.isArray(cells)
              ? cells.map((row) => (Array.isArray(row) ? row.map((v) => String(v ?? '').slice(0, 120)) : []))
              : [],
          };
        }),
      },
      polygons: {
        total: Number(ciGet(raw, 'polygonTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'polygonsTruncated')),
        items: alistItems(rawPolygons).map((p) => {
          const bbox = ciGet(p, 'bbox');
          return {
            handle: String(ciGet(p, 'handle') || ''),
            layer: String(ciGet(p, 'layer') || ''),
            area: Number(ciGet(p, 'area')) || 0,
            closed: true,
            lineweight: Number.isFinite(Number(ciGet(p, 'lineweight'))) ? Number(ciGet(p, 'lineweight')) : null,
            bbox: Array.isArray(bbox) && bbox.length >= 4 ? bbox.slice(0, 4).map((v) => Number(v) || 0) : null,
          };
        }),
      },
      dimensions: {
        total: Number(ciGet(raw, 'dimensionTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'dimensionsTruncated')),
        items: dimItems,
      },
      geometry: {
        total: Number(ciGet(raw, 'geometryTotal')) || 0,
        truncated: Boolean(ciGet(raw, 'geometryTruncated')),
        items: alistItems(rawGeometry).map((g) => {
          const row = {
            handle: String(ciGet(g, 'handle') || ''),
            layer: String(ciGet(g, 'layer') || ''),
            type: String(ciGet(g, 'type') || ''),
            value: Number(ciGet(g, 'value')) || 0,
          };
          for (const k of ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'radius', 'start_angle', 'end_angle']) {
            const v = Number(ciGet(g, k));
            if (Number.isFinite(v) && ciGet(g, k) !== undefined) row[k] = v;
          }
          const lw = Number(ciGet(g, 'lineweight'));
          if (Number.isFinite(lw)) row.lineweight = lw;
          const gb = ciGet(g, 'bbox');
          if (Array.isArray(gb) && gb.length >= 4) row.bbox = gb.slice(0, 4).map((v) => Number(v) || 0);
          return row;
        }),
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

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function safeString(v, fallback = '') {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
}

function bboxFrom(v) {
  const arr = asArray(v);
  if (arr.length < 4) return [];
  const nums = arr.slice(0, 4).map((x) => Number(x));
  return nums.every((x) => Number.isFinite(x)) ? nums : [];
}

function clampConfidence(v, fallback = 0.5) {
  const n = finiteNumber(v);
  if (n === null) return fallback;
  return Math.min(1, Math.max(0, n));
}

// ===== 语义对象保守启发式（deterministic heuristics, no VLM） =====
// 约定：只在证据明确时产出对象；不确定的字段留空（不臆造），每条带 handle/layer/bbox/confidence。
const ROOM_LAYER_RE = /(^|[-_ ])(room|space|zone|rm|area)([-_ ]|$)|房间|空间/i;
const DOOR_RE = /door|门|(^|[-_ ])(m|fm|jlm|tlm|pm)\d{2,4}($|[-_ ])/i;
const WINDOW_RE = /window|窗|(^|[-_ ])(c|tc|bc|lc|gc)\d{2,4}($|[-_ ])/i;
const WIDTH_KEY_RE = /(width|宽|洞口宽|宽度|^b$|^w$)/i;
const AXIS_LAYER_RE = /(axis|grid|轴|分格)/i;
const GRID_LABEL_RE = /^[A-Za-z0-9]{1,4}(?:[/-][A-Za-z0-9]{1,4}){0,2}$/;
const TITLEBLOCK_FIELD_GROUPS = [
  { key: 'number', re: /^(图号|图号\/版本|number|drawing[_ ]?no\.?|drawing[_ ]?number|sheet[_ ]?no\.?)$/i },
  { key: 'title', re: /^(图名|名称|工程名|title|name|drawing[_ ]?name)$/i },
  { key: 'scale', re: /^(比例|scale)$/i },
  { key: 'date', re: /^(日期|设计日期|出图日期|date|drawn[_ ]?date|issue[_ ]?date)$/i },
];

function isRoomLayer(name) {
  return ROOM_LAYER_RE.test(safeString(name));
}

/** 纯数值/单位文本（如 "12"、"3.500"、"5000"）不当作房间名，避免把标注当房间名。 */
function isNumericLabel(text) {
  const t = safeString(text).trim();
  if (!t) return true;
  return /^[\d\s.,:;+\-*/=<>()（）%#]+$/.test(t);
}

function textInsideBBox(t, bbox) {
  if (!bbox || bbox.length < 4) return false;
  const x = finiteNumber(t?.x);
  const y = finiteNumber(t?.y);
  if (x === null || y === null) return false;
  return x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3];
}

function deriveRooms(polygonItems, textItems) {
  const rooms = [];
  polygonItems.forEach((p, idx) => {
    const layer = safeString(p?.layer);
    const bbox = bboxFrom(p?.bbox);
    const area = finiteNumber(p?.area);
    if (!bbox.length || area === null || area <= 0) return;
    const inside = textItems.filter(
      (t) => textInsideBBox(t, bbox) && !isNumericLabel(t?.text),
    );
    const onRoomLayer = isRoomLayer(layer);
    // 房间图层可直接推导；墙/边界图层仅在 bbox 内存在非数值名称文字时推导，
    // 避免把结构/构造闭合线误当房间（保守启发式）。
    if (!onRoomLayer && inside.length === 0) return;
    const nameText = inside.find((t) => isRoomLayer(t?.layer)) || inside[0];
    const handle = safeString(p?.handle);
    const name = nameText
      ? safeString(nameText.text).trim().slice(0, 120)
      : (handle ? `ROOM-${handle}` : `ROOM-${idx + 1}`);
    const baseConf = nameText ? (isRoomLayer(nameText.layer) ? 0.9 : 0.7) : 0.5;
    const confidence = onRoomLayer ? baseConf : Math.max(0.4, baseConf - 0.15);
    rooms.push({
      id: `R${rooms.length + 1}`,
      name,
      handle,
      layer,
      area,
      bbox,
      confidence: Number(confidence.toFixed(2)),
    });
  });
  return rooms;
}

function classifyInsert(insert) {
  const name = safeString(insert?.name);
  const layer = safeString(insert?.layer);
  const primary = `${name} ${layer}`;
  if (DOOR_RE.test(primary)) return { kind: 'door', confidence: 0.8 };
  if (WINDOW_RE.test(primary)) return { kind: 'window', confidence: 0.8 };
  const attribs = asObject(insert?.attributes);
  const attribText = Object.entries(attribs)
    .map(([k, v]) => `${safeString(k)} ${safeString(v)}`)
    .join(' ');
  if (DOOR_RE.test(attribText)) return { kind: 'door', confidence: 0.6 };
  if (WINDOW_RE.test(attribText)) return { kind: 'window', confidence: 0.6 };
  return null;
}

function extractWidth(attribs) {
  for (const [key, value] of Object.entries(asObject(attribs))) {
    if (!WIDTH_KEY_RE.test(safeString(key))) continue;
    const cleaned = safeString(value).replace(/[^\d.-]/g, '');
    if (!cleaned) continue;
    const n = Number.parseFloat(cleaned);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** 从门窗块名解析模数尺寸（如 M1021 → 1000，C1515 → 1500）作为属性缺失时的回退。 */
function widthFromBlockName(name) {
  const t = safeString(name).toUpperCase().replace(/\s+/g, '');
  if (!t) return null;
  let m = t.match(/^(?:FM|JLM|TLM|PM|M)(\d{2})(\d{2})(?:\D|$)/);
  if (m) return Number(m[1]) * 100;
  m = t.match(/^(?:TC|BC|LC|GC|C)(\d{2})(\d{2})(?:\D|$)/);
  if (m) return Number(m[1]) * 100;
  return null;
}

function roomForInsert(ins, rooms) {
  const bbox = bboxFrom(ins?.bbox);
  let px = finiteNumber(ins?.x);
  let py = finiteNumber(ins?.y);
  if (bbox.length) {
    px = (bbox[0] + bbox[2]) / 2;
    py = (bbox[1] + bbox[3]) / 2;
  }
  if (px === null || py === null) return null;
  const hits = rooms.filter((r) => bboxFrom(r?.bbox).length === 4
    && px >= r.bbox[0] && px <= r.bbox[2] && py >= r.bbox[1] && py <= r.bbox[3]);
  if (!hits.length) return null;
  hits.sort((a, b) => (finiteNumber(a.area) || Infinity) - (finiteNumber(b.area) || Infinity));
  return safeString(hits[0].name) || null;
}

function deriveDoorsWindows(insertItems, rooms = []) {
  const doors = [];
  const windows = [];
  for (const ins of insertItems) {
    const hit = classifyInsert(ins);
    if (!hit) continue;
    const layer = safeString(ins?.layer);
    const handle = safeString(ins?.handle);
    const type = safeString(ins?.name) || layer || hit.kind;
    const item = {
      handle,
      type,
      layer,
      room: roomForInsert(ins, rooms),
      confidence: hit.confidence,
    };
    let width = extractWidth(ins?.attributes);
    if (width !== null) item.width_source = 'attribute';
    if (width === null) {
      width = widthFromBlockName(type);
      if (width !== null) item.width_source = 'block_name';
    }
    if (width !== null) item.width = width;
    const ib = bboxFrom(ins?.bbox);
    if (ib.length) item.bbox = ib;
    if (hit.kind === 'door') doors.push(item);
    else windows.push(item);
  }
  return { doors, windows };
}

function deriveGrids(textItems) {
  const grids = [];
  const seen = new Set();
  for (const t of textItems) {
    const layer = safeString(t?.layer);
    if (!AXIS_LAYER_RE.test(layer)) continue;
    const label = safeString(t?.text).trim();
    if (!label || !GRID_LABEL_RE.test(label) || seen.has(label)) continue;
    seen.add(label);
    const grid = {
      name: label,
      handle: safeString(t?.handle),
      layer,
      confidence: 0.6,
    };
    if (/^\d+$/.test(label)) grid.direction = 'vertical';
    else if (/^[A-Za-z]+$/.test(label)) grid.direction = 'horizontal';
    const x = finiteNumber(t?.x);
    const y = finiteNumber(t?.y);
    if (grid.direction === 'vertical' && x !== null) grid.coordinate = x;
    else if (grid.direction === 'horizontal' && y !== null) grid.coordinate = y;
    grids.push(grid);
  }
  return grids;
}

function validTitleDate(value) {
  const t = safeString(value).trim();
  if (!t) return true;
  const m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/) || t.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function deriveIssues(frames, entities) {
  const issues = [];
  for (const frame of frames) {
    const tb = frame.titleblock;
    if (!tb || typeof tb !== 'object' || Array.isArray(tb)) continue;
    const entries = Object.entries(tb);
    const hasValue = (re) => entries.some(([k, v]) => re.test(k) && safeString(v).trim() !== '');
    const hasCore = TITLEBLOCK_FIELD_GROUPS.some((g) => hasValue(g.re));
    if (!hasCore) continue;
    const missing = TITLEBLOCK_FIELD_GROUPS.filter((g) => !hasValue(g.re)).map((g) => g.key);
    if (!missing.length) continue;
    issues.push({
      rule_id: 'TITLEBLOCK-MISSING-FIELD',
      severity: 'warning',
      message: `图签缺少字段: ${missing.join(', ')}`,
      evidence: {
        frame_handle: frame.handle || '',
        frame_name: frame.name || '',
        missing,
      },
      source: 'mcp-server:drawing_extract_facts',
      confidence: 0.7,
      suggestion: '补齐图签字段或确认图签属性映射',
      category: 'titleblock',
    });
  }
  // 图签日期格式/真实日期校验（参考治理规则 GOV-TITLE-DATE）
  for (const frame of frames) {
    const tb = frame.titleblock;
    if (!tb || typeof tb !== 'object' || Array.isArray(tb)) continue;
    const dateEntry = Object.entries(tb).find(([k, v]) => TITLEBLOCK_FIELD_GROUPS[3].re.test(k)
      && safeString(v).trim() !== '');
    if (!dateEntry) continue;
    if (!validTitleDate(dateEntry[1])) {
      issues.push({
        rule_id: 'GOV-TITLE-DATE',
        severity: 'warning',
        message: `图签日期 ${safeString(dateEntry[1])} 格式或日期非法（需 YYYY-MM-DD/YYYYMMDD）`,
        evidence: {
          handles: [safeString(frame.handle)].filter(Boolean),
          frame_handle: safeString(frame.handle),
          frame_name: safeString(frame.name),
          value: safeString(dateEntry[1]),
        },
        source: 'mcp-server:drawing_extract_facts',
        confidence: 0.9,
        suggestion: '修正图签日期为合法格式',
        category: 'titleblock',
      });
    }
  }
  const zeroLayer = entities.filter((e) => e.layer === '0' && e.type !== 'INSERT');
  if (zeroLayer.length > 0) {
    const types = Array.from(new Set(zeroLayer.map((e) => e.type))).slice(0, 10);
    issues.push({
      rule_id: 'LAYER-ZERO-ENTITY',
      severity: 'info',
      message: `${zeroLayer.length} 个图元位于图层 0（建议归入专业图层）`,
      evidence: {
        count: zeroLayer.length,
        handles: zeroLayer.map((e) => e.handle).filter(Boolean).slice(0, 20),
        types,
      },
      source: 'mcp-server:drawing_extract_facts',
      confidence: 0.6,
      suggestion: '按专业图层归类',
      category: 'layer',
    });
  }
  return issues;
}

export function factsFromSnapshot(snapshot = {}) {
  const s = asObject(snapshot);
  const frameItems = asArray(asObject(s.frames).frames);
  const frames = frameItems.map((raw, i) => {
    const f = asObject(raw);
    const fields = f.fields && typeof f.fields === 'object' && !Array.isArray(f.fields) ? f.fields : null;
    const name = (fields && (fields.title || fields.name || fields.number))
      || f.handle || `frame-${i + 1}`;
    return {
      name: safeString(name, `frame-${i + 1}`),
      handle: safeString(f.handle),
      layout: f.layout ?? (s.currentLayout ? safeString(s.currentLayout) : null),
      bbox: bboxFrom(f.bbox),
      scale: f.scale != null && f.scale !== '' ? safeString(f.scale) : null,
      titleblock: fields,
      confidence: 1.0,
    };
  });

  const layerItemsRaw = asArray(asObject(s.layers).items).map(asObject);
  const layerInfo = new Map();
  for (const li of layerItemsRaw) {
    const nm = safeString(li.name);
    if (nm) layerInfo.set(nm, li);
  }
  let layerNames = asArray(asObject(s.layers).names)
    .map((name) => safeString(name))
    .filter(Boolean);
  if (!layerNames.length) layerNames = Array.from(layerInfo.keys());
  const layers = layerNames.map((name) => {
    const info = layerInfo.get(name) || {};
    const row = { name, count: 0 };
    if (info.color !== undefined && info.color !== null && Number.isFinite(Number(info.color))) row.color = Number(info.color);
    if (info.linetype) row.linetype = safeString(info.linetype);
    if (info.frozen !== undefined) row.frozen = Boolean(info.frozen);
    if (info.off !== undefined) row.off = Boolean(info.off);
    if (info.lineweight !== undefined && info.lineweight !== null && Number.isFinite(Number(info.lineweight))) row.lineweight = Number(info.lineweight);
    return row;
  });

  const insertItems = asArray(asObject(s.inserts).items).map(asObject);
  const textItems = asArray(asObject(s.texts).items).map(asObject);
  const tableItems = asArray(asObject(s.tables).items).map(asObject);
  const dimItems = asArray(asObject(s.dimensions).items).map(asObject);
  const polygonItems = asArray(asObject(s.polygons).items).map(asObject);
  const geometryItems = asArray(asObject(s.geometry).items).map(asObject);

  const entities = [];
  const pushLineweight = (row, src) => {
    const lw = finiteNumber(src?.lineweight);
    if (lw !== null && lw !== -3) row.lineweight = lw;
  };
  for (const i of insertItems) {
    const row = {
      type: 'INSERT',
      handle: safeString(i.handle),
      layer: safeString(i.layer),
      block: safeString(i.name),
      attribs: asObject(i.attributes),
    };
    const ib = bboxFrom(i.bbox);
    if (ib.length) row.bbox = ib;
    const ix = finiteNumber(i.x), iy = finiteNumber(i.y);
    if (ix !== null && iy !== null) row.geometry = { ...(row.geometry || {}), x: ix, y: iy };
    const rot = finiteNumber(i.rotation);
    if (rot !== null) row.geometry = { ...(row.geometry || {}), rotation: rot };
    pushLineweight(row, i);
    entities.push(row);
  }
  for (const t of textItems) {
    const row = {
      type: safeString(t.type, 'TEXT'),
      handle: safeString(t.handle),
      layer: safeString(t.layer),
      text: safeString(t.text),
    };
    pushLineweight(row, t);
    entities.push(row);
  }
  for (const t of tableItems) {
    const row = { type: 'ACAD_TABLE', handle: safeString(t.handle), layer: safeString(t.layer) };
    pushLineweight(row, t);
    entities.push(row);
  }
  for (const d of dimItems) {
    const row = { type: 'DIMENSION', handle: safeString(d.handle), layer: safeString(d.layer) };
    pushLineweight(row, d);
    entities.push(row);
  }
  for (const p of polygonItems) {
    const row = {
      type: 'LWPOLYLINE',
      handle: safeString(p.handle),
      layer: safeString(p.layer),
      bbox: bboxFrom(p.bbox),
      geometry: { closed: p.closed === undefined ? true : Boolean(p.closed) },
    };
    if (finiteNumber(p.area) !== null) row.geometry.area = finiteNumber(p.area);
    pushLineweight(row, p);
    entities.push(row);
  }
  for (const g of geometryItems) {
    const row = {
      type: safeString(g.type, 'GEOMETRY'),
      handle: safeString(g.handle),
      layer: safeString(g.layer),
    };
    const gb = bboxFrom(g.bbox);
    if (gb.length) row.bbox = gb;
    const geom = {};
    for (const k of ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'radius', 'start_angle', 'end_angle']) {
      const n = finiteNumber(g[k]);
      if (n !== null) geom[k] = n;
    }
    if (Object.keys(geom).length) row.geometry = geom;
    pushLineweight(row, g);
    entities.push(row);
  }

  const layerCounts = {};
  for (const e of entities) {
    if (!e.layer) continue;
    layerCounts[e.layer] = (layerCounts[e.layer] || 0) + 1;
  }
  for (const layer of layers) layer.count = layerCounts[layer.name] || 0;

  const byBlock = asObject(asObject(s.inserts).byBlock);
  const counts = {};
  for (const [k, v] of Object.entries(byBlock)) counts[k] = Number(v) || 0;
  if (Object.keys(counts).length === 0) {
    for (const i of insertItems) {
      const k = safeString(i.name) || '?';
      counts[k] = (counts[k] || 0) + 1;
    }
  }
  const attribTags = {};
  for (const i of insertItems) {
    const k = safeString(i.name) || '?';
    attribTags[k] = attribTags[k] || new Set();
    for (const tag of Object.keys(asObject(i.attributes))) attribTags[k].add(tag);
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

  const texts = textItems.map((t) => {
    const row = {
      handle: safeString(t.handle),
      layer: safeString(t.layer),
      type: safeString(t.type, 'TEXT'),
      content: safeString(t.text),
    };
    const x = finiteNumber(t.x);
    const y = finiteNumber(t.y);
    const h = finiteNumber(t.height);
    if (x !== null) row.x = x;
    if (y !== null) row.y = y;
    if (h !== null) row.height = h;
    return row;
  });

  const tables = tableItems.map((t) => ({
    handle: safeString(t.handle),
    layer: safeString(t.layer),
    row_count: Math.max(0, Math.round(Number(t.rows) || 0)),
    col_count: Math.max(0, Math.round(Number(t.cols) || 0)),
    rows: Array.isArray(t.cells)
      ? t.cells.map((row) => (Array.isArray(row) ? row.map((v) => safeString(v)) : []))
      : [],
    source: 'ACAD_TABLE',
  }));

  const dimensions = dimItems.map((d) => ({
    handle: safeString(d.handle),
    layer: safeString(d.layer),
    type: 'DIMENSION',
    text: d.text != null && d.text !== '' ? safeString(d.text) : null,
    measured: finiteNumber(d.measurement),
  }));

  // 语义对象（rooms/doors/windows/grids）与带证据问题（issues）：保守启发式
  const rooms = deriveRooms(polygonItems, textItems);
  const { doors, windows } = deriveDoorsWindows(insertItems, rooms);
  const grids = deriveGrids(textItems);
  const issues = deriveIssues(frames, entities);

  const summary = {
    entity_count: Math.max(0, Math.round(Number(s.entityCount) || 0)),
    layer_count: Math.max(0, Math.round(Number(asObject(s.layers).count) || 0)) || layers.length,
    block_count: blocks.length,
    frame_count: Math.max(0, Math.round(Number(asObject(s.frames).count) || 0)) || frames.length,
    text_count: Math.max(0, Math.round(Number(asObject(s.texts).total) || 0)) || texts.length,
    dimension_count: Math.max(0, Math.round(Number(asObject(s.dimensions).total) || 0)) || dimensions.length,
    table_count: Math.max(0, Math.round(Number(asObject(s.tables).total) || 0)) || tables.length,
    room_count: rooms.length,
    door_count: doors.length,
    window_count: windows.length,
    issue_count: issues.length,
  };

  return {
    schema: 'atlisp.drawing-facts.v1',
    generated: new Date().toISOString(),
    source: {
      drawing: safeString(s.dwgName),
      path: s.dwgPath ? safeString(s.dwgPath) : null,
      units: insunitsName(s.insunits),
      scale: null,
      cad_platform: s.platform ? safeString(s.platform) : null,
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
    rooms,
    doors,
    windows,
    grids,
    issues,
    provenance: {
      pipeline: 'mcp:drawing_audit_snapshot->atlisp.drawing-facts.v1',
      vision_used: false,
      model: '',
      extractor_version: 'mcp-server',
      note: '确定性实体事实 + 保守启发式语义推导（rooms/doors/windows/grids/issues）；无法确定时留空，不臆造；自检不替代专业审查',
      heuristics: [
        'rooms: 房间图层（room/space/zone/area/房间/空间）的闭合多段线，或墙/边界图层上 bbox 内含非数值房名的闭合多段线；名称取 bbox 内文字，无则用 handle 派生',
        'doors/windows: 块名/图层（及属性文本）匹配 door/门/M#### 或 window/窗/C####；宽度优先属性 width/宽，缺失时按块名模数（如 M1021→1000、C1515→1500）回退；按中心点落入房间 bbox 关联 room',
        'grids: 轴网图层（axis/grid/轴）上的短编号文字；数字→vertical，字母→horizontal',
        'issues: 图签缺字段（TITLEBLOCK-MISSING-FIELD）、图签日期非法（GOV-TITLE-DATE）、图层 0 上的非块图元（LAYER-ZERO-ENTITY）',
        'geometry: LINE/CIRCLE/ARC/INSERT/LWPOLYLINE 带 bbox/端点/圆心半径/闭合标记；线宽按图元 370 组码并回退 ByLayer 图层线宽',
        'layers[].count 来自抽样实体明细，超过快照上限时可能小于真实值',
      ],
      disclaimer: '自检结果，不替代专业审查',
    },
  };
}

// ===== atlisp.drawing-facts.v1 轻量 schema 自检（不引入 ajv，只覆盖本契约实际用到的子集） =====
const FACT_SEVERITY_ENUM = new Set(['info', 'warning', 'error', 'critical']);
const FACT_REQUIRED_ARRAYS = ['frames', 'layers', 'entities', 'texts', 'dimensions', 'tables'];
const FACT_OPTIONAL_ARRAYS = ['blocks', 'rooms', 'doors', 'windows', 'grids', 'issues'];
const FACT_SUMMARY_COUNT_KEYS = [
  ['room_count', 'rooms'],
  ['door_count', 'doors'],
  ['window_count', 'windows'],
  ['issue_count', 'issues'],
];

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function checkFactConfidence(errors, path, item) {
  if (!item || item.confidence === undefined || item.confidence === null) return;
  if (typeof item.confidence !== 'number' || !Number.isFinite(item.confidence)
    || item.confidence < 0 || item.confidence > 1) {
    errors.push({ path: `${path}.confidence`, message: 'confidence 必须是 0~1 的数字' });
  }
}

function checkFactBbox(errors, path, item) {
  if (!item || item.bbox === undefined) return;
  if (!Array.isArray(item.bbox)
    || item.bbox.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    errors.push({ path: `${path}.bbox`, message: 'bbox 必须是数字数组' });
  }
}

/**
 * 校验 atlisp.drawing-facts.v1 契约（必填字段/类型/枚举/计数一致）。
 * 返回 { valid, errors: [{path, message}] }；供 handler 入口自检与单测使用。
 */
export function validateDrawingFacts(facts) {
  const errors = [];
  if (!isPlainObject(facts)) {
    return { valid: false, errors: [{ path: '$', message: 'facts 必须是对象' }] };
  }
  if (facts.schema !== 'atlisp.drawing-facts.v1') {
    errors.push({ path: 'schema', message: '必须是 atlisp.drawing-facts.v1' });
  }
  if (typeof facts.generated !== 'string') {
    errors.push({ path: 'generated', message: '必须是字符串' });
  }
  if (!isPlainObject(facts.source)) {
    errors.push({ path: 'source', message: '缺少 source 对象' });
  } else {
    if (typeof facts.source.drawing !== 'string') errors.push({ path: 'source.drawing', message: '必须是字符串' });
    if (typeof facts.source.units !== 'string') errors.push({ path: 'source.units', message: '必须是字符串' });
    if (facts.source.path != null && typeof facts.source.path !== 'string') {
      errors.push({ path: 'source.path', message: '必须是字符串或 null' });
    }
    if (facts.source.scale != null && typeof facts.source.scale !== 'string') {
      errors.push({ path: 'source.scale', message: '必须是字符串或 null' });
    }
  }

  for (const key of FACT_REQUIRED_ARRAYS) {
    if (!Array.isArray(facts[key])) {
      errors.push({ path: key, message: '必须是数组（schema required）' });
    }
  }
  for (const key of FACT_OPTIONAL_ARRAYS) {
    if (facts[key] !== undefined && !Array.isArray(facts[key])) {
      errors.push({ path: key, message: '必须是数组' });
    }
  }

  if (Array.isArray(facts.frames)) {
    facts.frames.forEach((f, i) => {
      const p = `frames[${i}]`;
      if (!isPlainObject(f)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof f.name !== 'string') errors.push({ path: `${p}.name`, message: '缺少必填字段 name' });
      if (f.handle !== undefined && typeof f.handle !== 'string') errors.push({ path: `${p}.handle`, message: '必须是字符串' });
      checkFactBbox(errors, p, f);
      checkFactConfidence(errors, p, f);
    });
  }
  if (Array.isArray(facts.layers)) {
    facts.layers.forEach((l, i) => {
      const p = `layers[${i}]`;
      if (!isPlainObject(l)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof l.name !== 'string') errors.push({ path: `${p}.name`, message: '缺少必填字段 name' });
      if (l.count !== undefined && (!Number.isInteger(l.count) || l.count < 0)) {
        errors.push({ path: `${p}.count`, message: 'count 必须是非负整数' });
      }
      if (l.frozen !== undefined && typeof l.frozen !== 'boolean') errors.push({ path: `${p}.frozen`, message: '必须是布尔值' });
      if (l.off !== undefined && typeof l.off !== 'boolean') errors.push({ path: `${p}.off`, message: '必须是布尔值' });
    });
  }
  if (Array.isArray(facts.entities)) {
    facts.entities.forEach((e, i) => {
      const p = `entities[${i}]`;
      if (!isPlainObject(e)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof e.type !== 'string') errors.push({ path: `${p}.type`, message: '缺少必填字段 type' });
      if (e.handle !== undefined && typeof e.handle !== 'string') errors.push({ path: `${p}.handle`, message: '必须是字符串' });
      if (e.layer !== undefined && typeof e.layer !== 'string') errors.push({ path: `${p}.layer`, message: '必须是字符串' });
      if (e.attribs !== undefined && !isPlainObject(e.attribs)) errors.push({ path: `${p}.attribs`, message: '必须是对象' });
      checkFactBbox(errors, p, e);
    });
  }
  if (Array.isArray(facts.blocks)) {
    facts.blocks.forEach((b, i) => {
      const p = `blocks[${i}]`;
      if (!isPlainObject(b)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof b.name !== 'string') errors.push({ path: `${p}.name`, message: '缺少必填字段 name' });
      if (!Number.isInteger(b.count) || b.count < 0) {
        errors.push({ path: `${p}.count`, message: '缺少必填字段 count（非负整数）' });
      }
      if (b.has_attributes !== undefined && typeof b.has_attributes !== 'boolean') {
        errors.push({ path: `${p}.has_attributes`, message: '必须是布尔值' });
      }
    });
  }
  if (Array.isArray(facts.texts)) {
    facts.texts.forEach((t, i) => {
      const p = `texts[${i}]`;
      if (!isPlainObject(t)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof t.content !== 'string') errors.push({ path: `${p}.content`, message: '缺少必填字段 content' });
      for (const k of ['x', 'y', 'height']) {
        if (t[k] !== undefined && (typeof t[k] !== 'number' || !Number.isFinite(t[k]))) {
          errors.push({ path: `${p}.${k}`, message: '必须是数字' });
        }
      }
    });
  }
  if (Array.isArray(facts.tables)) {
    facts.tables.forEach((t, i) => {
      const p = `tables[${i}]`;
      if (!isPlainObject(t)) { errors.push({ path: p, message: '必须是对象' }); return; }
      for (const k of ['row_count', 'col_count']) {
        if (!Number.isInteger(t[k]) || t[k] < 0) {
          errors.push({ path: `${p}.${k}`, message: `缺少必填字段 ${k}（非负整数）` });
        }
      }
      if (t.rows !== undefined && !Array.isArray(t.rows)) errors.push({ path: `${p}.rows`, message: '必须是数组' });
    });
  }
  if (Array.isArray(facts.dimensions)) {
    facts.dimensions.forEach((d, i) => {
      const p = `dimensions[${i}]`;
      if (!isPlainObject(d)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof d.type !== 'string') errors.push({ path: `${p}.type`, message: '缺少必填字段 type' });
      if (d.measured !== undefined && d.measured !== null && typeof d.measured !== 'number') {
        errors.push({ path: `${p}.measured`, message: '必须是数字或 null' });
      }
    });
  }
  if (Array.isArray(facts.rooms)) {
    facts.rooms.forEach((r, i) => {
      const p = `rooms[${i}]`;
      if (!isPlainObject(r)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof r.name !== 'string') errors.push({ path: `${p}.name`, message: '缺少必填字段 name' });
      if (r.area !== undefined && (typeof r.area !== 'number' || !Number.isFinite(r.area))) {
        errors.push({ path: `${p}.area`, message: 'area 必须是数字' });
      }
      checkFactBbox(errors, p, r);
      checkFactConfidence(errors, p, r);
    });
  }
  for (const key of ['doors', 'windows']) {
    if (!Array.isArray(facts[key])) continue;
    facts[key].forEach((d, i) => {
      const p = `${key}[${i}]`;
      if (!isPlainObject(d)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof d.type !== 'string') errors.push({ path: `${p}.type`, message: '缺少必填字段 type' });
      if (d.width !== undefined && (typeof d.width !== 'number' || !Number.isFinite(d.width))) {
        errors.push({ path: `${p}.width`, message: 'width 必须是数字' });
      }
      checkFactBbox(errors, p, d);
      checkFactConfidence(errors, p, d);
    });
  }
  if (Array.isArray(facts.grids)) {
    facts.grids.forEach((g, i) => {
      const p = `grids[${i}]`;
      if (!isPlainObject(g)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof g.name !== 'string') errors.push({ path: `${p}.name`, message: '缺少必填字段 name' });
      if (g.direction !== undefined && typeof g.direction !== 'string') errors.push({ path: `${p}.direction`, message: '必须是字符串' });
      if (g.coordinate !== undefined && (typeof g.coordinate !== 'number' || !Number.isFinite(g.coordinate))) {
        errors.push({ path: `${p}.coordinate`, message: '必须是数字' });
      }
    });
  }
  if (Array.isArray(facts.issues)) {
    facts.issues.forEach((it, i) => {
      const p = `issues[${i}]`;
      if (!isPlainObject(it)) { errors.push({ path: p, message: '必须是对象' }); return; }
      if (typeof it.rule_id !== 'string' || it.rule_id === '') errors.push({ path: `${p}.rule_id`, message: '缺少必填字段 rule_id' });
      if (!FACT_SEVERITY_ENUM.has(it.severity)) {
        errors.push({ path: `${p}.severity`, message: 'severity 必须是 info|warning|error|critical' });
      }
      if (typeof it.message !== 'string') errors.push({ path: `${p}.message`, message: '缺少必填字段 message' });
      if (it.evidence !== undefined && !isPlainObject(it.evidence)) errors.push({ path: `${p}.evidence`, message: '必须是对象' });
      checkFactConfidence(errors, p, it);
    });
  }

  if (!isPlainObject(facts.summary)) {
    errors.push({ path: 'summary', message: '缺少 summary 对象' });
  } else {
    for (const k of [
      'entity_count', 'layer_count', 'block_count', 'frame_count',
      'text_count', 'dimension_count', 'table_count',
    ]) {
      if (!Number.isInteger(facts.summary[k]) || facts.summary[k] < 0) {
        errors.push({ path: `summary.${k}`, message: '缺少必填字段（非负整数）' });
      }
    }
    for (const [countKey, arrayKey] of FACT_SUMMARY_COUNT_KEYS) {
      const count = facts.summary[countKey];
      if (!Number.isInteger(count) || count < 0) {
        errors.push({ path: `summary.${countKey}`, message: '必须是非负整数' });
      } else if (Array.isArray(facts[arrayKey]) && count !== facts[arrayKey].length) {
        errors.push({
          path: `summary.${countKey}`,
          message: `与 ${arrayKey}.length (${facts[arrayKey].length}) 不一致`,
        });
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** 修正可安全修正的问题（补数组/同步计数/钳制 confidence/枚举），保证输出契约合规。 */
export function normalizeDrawingFacts(facts) {
  const f = isPlainObject(facts) ? facts : {};
  for (const key of [...FACT_REQUIRED_ARRAYS, ...FACT_OPTIONAL_ARRAYS]) {
    if (!Array.isArray(f[key])) f[key] = [];
  }
  f.issues = f.issues.map((it) => {
    const issue = isPlainObject(it) ? { ...it } : {};
    if (!FACT_SEVERITY_ENUM.has(issue.severity)) issue.severity = 'warning';
    if (typeof issue.rule_id !== 'string' || issue.rule_id === '') issue.rule_id = String(issue.rule_id ?? 'UNKNOWN');
    if (typeof issue.message !== 'string') issue.message = String(issue.message ?? '');
    if (issue.confidence != null) issue.confidence = clampConfidence(issue.confidence, 0.5);
    if (issue.evidence !== undefined && !isPlainObject(issue.evidence)) issue.evidence = {};
    return issue;
  });
  for (const key of ['frames', 'rooms', 'doors', 'windows', 'grids']) {
    f[key] = f[key].map((item) => {
      if (!isPlainObject(item)) return item;
      const out = { ...item };
      if (out.confidence != null) out.confidence = clampConfidence(out.confidence, 0.5);
      if (out.bbox != null) out.bbox = bboxFrom(out.bbox);
      return out;
    });
  }
  const summary = isPlainObject(f.summary) ? { ...f.summary } : {};
  const defaults = {
    entity_count: 0,
    layer_count: f.layers.length,
    block_count: f.blocks.length,
    frame_count: f.frames.length,
    text_count: f.texts.length,
    dimension_count: f.dimensions.length,
    table_count: f.tables.length,
  };
  for (const [k, fallback] of Object.entries(defaults)) {
    const n = Math.round(Number(summary[k]));
    summary[k] = Number.isFinite(n) && n >= 0 ? n : fallback;
  }
  for (const [countKey, arrayKey] of FACT_SUMMARY_COUNT_KEYS) {
    summary[countKey] = f[arrayKey].length;
  }
  f.summary = summary;
  return f;
}

export async function drawingExtractFacts(params = {}) {
  const snap = await drawingAuditSnapshot(params);
  if (snap && snap.isError) return snap;
  const snapshot = snap && snap.structuredContent;
  if (!snapshot || typeof snapshot !== 'object' || snapshot.connected === false) {
    return {
      content: [{ type: 'text', text: '提取图纸事实失败：CAD 未连接或快照为空' }],
      isError: true,
    };
  }
  try {
    const facts = normalizeDrawingFacts(factsFromSnapshot(snapshot));
    const check = validateDrawingFacts(facts);
    facts.provenance = {
      ...asObject(facts.provenance),
      schema_check: {
        schema: 'atlisp.drawing-facts.v1',
        valid: check.valid,
        error_count: check.errors.length,
        checked_at: new Date().toISOString(),
      },
    };
    if (!check.valid) {
      const detail = check.errors.slice(0, 10).map((e) => `${e.path}: ${e.message}`).join('; ');
      log(`drawingExtractFacts schema self-check failed: ${detail}`);
      return {
        content: [{ type: 'text', text: `提取图纸事实失败：schema 自检未通过 (${detail})` }],
        structuredContent: { valid: false, errors: check.errors },
        isError: true,
      };
    }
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
