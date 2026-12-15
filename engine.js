/* 来图核对引擎 v0.1 —— 浏览器与 Node 共用，纯规则，不联网。
 * 输入：PDF 文字块（pdf.js getTextContent 的结果）+ 表单域、STEP 文本、报价表二维数组
 * 输出：三份文件各自的字段（带出处）、交叉核对发现项、给客户/内部的问题、ERP 录入字段 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LTC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const VERSION = '0.1.0';
  const MM = 25.4, LB = 0.45359237;
  const T = (s) => (s == null ? '' : String(s)).trim();
  const up = (s) => T(s).toUpperCase();
  const alnum = (s) => up(s).replace(/[^A-Z0-9]/g, '');
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fmt = (v, d = 2) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(d));

  /* ============================ PDF ============================ */
  function compress(s) {
    const t = T(s);
    if (/\d/.test(t) && /^[\d.+\-±X\s]+$/.test(t)) return t.replace(/\s+/g, '');
    return t.replace(/\s+/g, ' ');
  }
  function pdfItems(textContent) {
    const out = [];
    for (const it of textContent.items) {
      if (!it.str || !it.str.trim()) continue;
      const [a, b, c, d, e, f] = it.transform;
      const fs = Math.hypot(a, b) || Math.hypot(c, d) || 1;
      out.push({ s: compress(it.str), raw: it.str, x: e, y: f, w: it.width || 0, h: it.height || fs, fs,
        rot: Math.abs(b) > 0.02 * Math.abs(a) + 1e-6, i: out.length });
    }
    return out;
  }
  function buildLines(items) {
    const its = items.filter((i) => !i.rot).sort((a, b) => b.y - a.y || a.x - b.x);
    const rows = [];
    for (const it of its) {
      let row = null;
      for (let k = rows.length - 1; k >= 0 && k >= rows.length - 40; k--) {
        const r = rows[k];
        if (Math.abs(r.y - it.y) <= Math.max(1, 0.3 * Math.min(r.fs, it.fs)) && Math.max(r.fs, it.fs) / Math.min(r.fs, it.fs) < 1.6) { row = r; break; }
      }
      if (!row) { row = { y: it.y, fs: it.fs, items: [] }; rows.push(row); }
      row.items.push(it);
    }
    const lines = [];
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      let cur = null;
      for (const it of r.items) {
        if (cur && it.x - cur.x2 <= 2.2 * it.fs) { cur.items.push(it); cur.x2 = Math.max(cur.x2, it.x + it.w); }
        else { cur = { items: [it], x: it.x, x2: it.x + it.w, y: r.y, fs: r.fs }; lines.push(cur); }
      }
    }
    for (const l of lines) l.text = l.items.map((i) => i.s).join(' ');
    return lines;
  }
  const box = (its) => (its || []).filter(Boolean).map((i) => [i.x, i.y - 0.22 * i.fs, Math.max(i.w, 2), i.fs * 1.1]);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const LABEL = /^(DWG\.?\s*NO\.?|DRAWING\s*NO\.?|REV\.?|SIZE|CAGE\s*CODE|SCALE:?|SHEET.*|CALCULATED WEIGHT|PROJ ENG|STRESS|PROCESS|PROJECT\/?|CONTRACT NO\.?)$/i;

  function valueBelow(items, lab, re, o = {}) {
    const dxL = o.dxL ?? 45, dxR = o.dxR ?? 120, dy = o.dy ?? 30;
    const c = items.filter((i) => i !== lab && !i.rot && i.y < lab.y - 0.5 && i.y > lab.y - dy &&
      i.x + i.w > lab.x - dxL && i.x < lab.x + lab.w + dxR && re.test(i.s) && !LABEL.test(i.s));
    c.sort((a, b) => (b.fs - a.fs) || (dist(a, lab) - dist(b, lab)));
    return c[0] || null;
  }
  function revKey(r) {
    r = up(r);
    if (/^\d+$/.test(r)) return 1000 + +r;
    if (r === '-' || r === 'NC' || r === 'IR') return 0;
    let k = 0;
    for (const ch of r) k = k * 27 + (ch.charCodeAt(0) - 64);
    return k;
  }
  function parseUSDate(s) {
    const m = T(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) {
      let [, a, b, y] = m; a = +a; b = +b; y = +y; if (y < 100) y += 2000;
      const [mo, d] = a > 12 ? [b, a] : [a, b];
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    const n = T(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return n ? `${n[1]}-${n[2]}-${n[3]}` : null;
  }
  function pdfDate(s) {
    const m = T(s).match(/D:(\d{4})(\d{2})(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }
  const PUBLIC = /^(ASME|ANSI|ISO|SAE|AMS|ASTM|MIL|NAS|MS|AN|DIN|EN|GB|QQ|FED)\b/;

  function parseMaterial(s) {
    const u = up(s);
    const alloy = (u.match(/\b(\d{4})(?=-?T\d|\b)/) || [])[1] || (u.match(/\b(TI-?6AL-?4V|17-4\s?PH|15-5\s?PH|\d{3}\s?SS)\b/) || [])[1] || null;
    const tempers = new Set();
    for (const m of u.matchAll(/\b\d{4}-(T\d{1,4}(?:\/T\d{1,4})*)/g)) m[1].split('/').forEach((t) => tempers.add(t));
    const specs = new Set();
    for (const m of u.matchAll(/\(([A-Z][A-Z0-9\-\/. ]{2,})\)/g)) if (/\d/.test(m[1])) specs.add(m[1].trim().replace(/\s+/g, '-'));
    for (const m of u.matchAll(/\b(AMS-QQ-[A-Z]-\d+(?:\/\d+)?|QQ-[A-Z]-\d+(?:\/\d+)?|AMS\s?\d{4}[A-Z]?|ASTM\s?[A-Z]\d+|MIL-[A-Z]+-\d+[A-Z]?|BMS\s?\d+-\d+)\b/g))
      specs.add(m[1].replace(/\s+/g, ''));
    const clad = /\bBARE\b/.test(u) ? 'BARE（无包铝）' : /\bCLAD/.test(u) ? 'CLAD（包铝）' : null;
    return { raw: T(s), alloy, tempers: [...tempers], specs: [...specs], clad };
  }

  function parseDrawing(src) {
    const items = src.items || [];
    const lines = buildLines(items);
    const F = {};
    const put = (k, v, its, extra) => { if (v == null || v === '') return; F[k] = Object.assign({ v, boxes: box(its) }, extra || {}); };
    const find = (re) => items.filter((i) => !i.rot && re.test(i.s));
    const page = src.page || { w: 1584, h: 1224 };
    const corner = (a, b) => (b.x - b.y) - (a.x - a.y);

    // ---- title block
    const lbDwg = find(/^(DWG\.?\s*NO\.?|DRAWING\s*(NO\.?|NUMBER))$/i).sort(corner)[0];
    let vDwg = null;
    if (lbDwg) { vDwg = valueBelow(items, lbDwg, /^(?=.*\d)[A-Z0-9][A-Z0-9\-./]{2,}$/i); if (vDwg) put('pn', up(vDwg.s), [vDwg, lbDwg]); }
    const near = (arr) => (lbDwg ? arr.sort((a, b) => dist(a, lbDwg) - dist(b, lbDwg)) : arr.sort(corner))[0];
    const lbRev = near(find(/^REV\.?$/i).filter((i) => !lbDwg || dist(i, lbDwg) < 250));
    if (lbRev) { const v = valueBelow(items, lbRev, /^([A-Z]{1,2}|\d{1,2}|-)$/, { dxL: 15, dxR: 30 }); if (v) put('rev', up(v.s), [v, lbRev]); }
    const lbCage = near(find(/^CAGE\s*CODE$/i));
    if (lbCage) { const v = valueBelow(items, lbCage, /^[A-Z0-9]{5}$/i, { dxL: 15, dxR: 40 }); if (v) put('cage', up(v.s), [v, lbCage]); }
    const lbSize = near(find(/^SIZE$/i));
    if (lbSize) { const v = valueBelow(items, lbSize, /^([A-F]|A\d)$/, { dxL: 10, dxR: 15 }); if (v) put('size', v.s, [v, lbSize]); }
    const lbScale = near(find(/^SCALE:?$/i));
    if (lbScale) {
      const v = items.filter((i) => i !== lbScale && Math.abs(i.y - lbScale.y) < 2 && i.x > lbScale.x && i.x < lbScale.x + lbScale.w + 40 && /^(\d+:\d+|NONE)$/i.test(i.s))[0];
      if (v) put('scale', v.s, [v, lbScale]);
    }
    const sh = find(/^SHEET\s+\d+\s+OF\s+\d+$/i)[0];
    if (sh) put('sheet', sh.s, [sh]);
    if (lbDwg) {
      const xMin = lbCage ? lbCage.x - 25 : lbDwg.x - 110;
      const tt = items.filter((i) => !i.rot && i.y > lbDwg.y + 3 && i.y < lbDwg.y + 50 && i.x >= xMin && i.x + i.w < page.w - 16 && i.fs >= 9 && !LABEL.test(i.s) && !/^\(?\d*\.\d+\)?$/.test(i.s) && !/^[A-Z]$/.test(i.s))
        .sort((a, b) => b.y - a.y || a.x - b.x);
      if (tt.length) {
        let s = '';
        for (const i of tt) s += s && !s.endsWith('-') ? ' ' + i.s : i.s;
        put('title', s, tt);
      }
    }
    // ---- calc weight
    const lbW = find(/^CALC(ULATED|\.)?\s*WEIGHT$/i)[0];
    if (lbW) {
      const c = items.filter((i) => i !== lbW && i.y < lbW.y - 2 && i.y > lbW.y - 38 && i.x > lbW.x - 15 && i.x < lbW.x + lbW.w + 60 && /^\(?\d*\.\d+\)?$/.test(i.s))
        .sort((a, b) => dist(a, lbW) - dist(b, lbW))[0];
      if (c) {
        const num = c.s.replace(/[()]/g, '');
        const dec = (num.split('.')[1] || '').length;
        const dash = items.find((i) => /^-\d{2,3}$/.test(i.s) && Math.abs(i.y - c.y) < 3 && i.x < c.x && i.x > c.x - 70);
        put('weight', +num, [c, lbW], { raw: c.s, dec, ref: /^\(/.test(c.s), dash: dash ? dash.s : null });
      }
    }
    // ---- texts
    const allText = lines.map((l) => l.text).join('\n');
    const lineOf = (re) => lines.find((l) => re.test(l.text));
    const uL = lineOf(/DIMENSIONS\s+ARE\s+IN\s+(INCH|MILLIMET|MM)/i);
    if (uL) put('unit', /INCH/i.test(uL.text) ? 'in' : 'mm', uL.items, { raw: uL.text });
    const pL = lineOf(/(THIRD|FIRST)\s+ANGLE\s+PROJECTION/i);
    if (pL) put('proj', /THIRD/i.test(pL.text) ? '第三角' : '第一角', pL.items);
    // general tolerances
    const gt = {};
    for (const l of lines) {
      const sq = l.text.replace(/\s+/g, '');
      const m = sq.match(/^(\.X{1,4}|X\.X{1,3}|X)±(\d*\.?\d+)/);
      if (!m) continue;
      const key = m[1];
      const places = key === 'X' ? 0 : key.replace(/^X/, '').length - 1;
      gt[places] = { v: +m[2], key, boxes: box(l.items) };
      const a = l.text.match(/±\s*(\d+)\s*°?\s+(\d+)\s*'/) || l.text.match(/±\s*(\d+)°\s*(\d+)'/);
      if (a) gt.ang = { v: `±${a[1]}°${a[2]}′`, boxes: box(l.items) };
    }
    for (const k of Object.keys(gt)) put(k === 'ang' ? 'tolAng' : 'tol' + k, gt[k].v, [], { key: gt[k].key, boxesRaw: gt[k].boxes });
    for (const k of Object.keys(F)) if (F[k].boxesRaw) { F[k].boxes = F[k].boxesRaw; delete F[k].boxesRaw; }
    // roughness
    const lbR = find(/ROUGHNESS/i)[0];
    if (lbR) {
      const v = items.filter((i) => /^\d+(\.\d+)?$/.test(i.s) && i.x > lbR.x - 20 && i.x < lbR.x + 110 && i.y > lbR.y - 12 && i.y < lbR.y + 14)
        .sort((a, b) => dist(a, lbR) - dist(b, lbR))[0];
      const std = (allText.match(/ASME\s*B46\.1(-\d{4})?|ISO\s*1302/) || [])[0];
      if (v) put('rough', v.s, [v, lbR], { std });
    }
    // ---- revision table
    const revTable = [];
    for (const h of find(/^REV$/i)) {
      const desc = items.find((i) => /^DESCRIPTION$/i.test(i.s) && Math.abs(i.y - h.y) < 3 && i.x > h.x && i.x < h.x + 220);
      if (!desc) continue;
      for (const r of items.filter((i) => i !== h && Math.abs(i.x - h.x) < 12 && i.y < h.y - 2 && i.y > h.y - 140 && /^([A-Z]{1,2}|\d{1,2}|-)$/.test(i.s))) {
        const date = items.find((i) => Math.abs(i.y - r.y) < 2.5 && i.x > r.x && /^\d{1,2}\/\d{1,2}\/\d{2,4}$|^\d{4}-\d{2}-\d{2}$/.test(i.s));
        const ds = items.filter((i) => Math.abs(i.y - r.y) < 2.5 && i.x > r.x + 5 && (!date || i.x < date.x - 3)).sort((a, b) => a.x - b.x);
        revTable.push({ rev: up(r.s), date: date ? parseUSDate(date.s) : null, dateRaw: date ? date.s : null, desc: ds.map((i) => i.s).join(' '), boxes: box([r, date, ...ds]) });
      }
      break;
    }
    if (revTable.length) {
      const last = revTable.slice().sort((a, b) => revKey(b.rev) - revKey(a.rev))[0];
      F.revLatest = { v: last.rev, boxes: last.boxes, date: last.date, dateRaw: last.dateRaw, desc: last.desc };
    }
    // ---- PLM stamp (form fields)
    for (const a of src.annots || []) {
      const v = T(a.fieldValue || (a.contentsObj && a.contentsObj.str) || a.contents);
      const m = v.match(/^(\S+?)\s*-\s*(Released|Approved|In Work|Preliminary|Frozen|Obsolete|Draft)\b/i);
      if (m) {
        const pnrev = up(m[1]);
        let rev = null;
        if (F.pn && pnrev.startsWith(F.pn.v)) rev = pnrev.slice(F.pn.v.length).replace(/^[-_ ]/, '') || null;
        F.stamp = { v: m[2], raw: v, rev, boxes: a.rect ? [[a.rect[0], a.rect[1], a.rect[2] - a.rect[0], a.rect[3] - a.rect[1]]] : [] };
        break;
      }
    }
    // ---- notes
    const notes = [];
    for (const l of lines) {
      if (l.items.length !== 1 || !/^\d{1,2}\.?$/.test(l.items[0].s)) continue;
      const nx = lines.filter((m) => m !== l && !m.dead && Math.abs(m.y - l.y) < 1.5 && m.x > l.x2 && m.x - l.x2 < 45).sort((a, b) => a.x - b.x)[0];
      if (nx) { l.items.push(...nx.items); l.x2 = nx.x2; l.text = l.items.map((i) => i.s).join(' '); nx.dead = true; }
    }
    for (let k = lines.length - 1; k >= 0; k--) if (lines[k].dead) lines.splice(k, 1);
    const sortedL = lines.slice().sort((a, b) => b.y - a.y || a.x - b.x);
    const isNum = (l) => /^\d{1,2}\.?$/.test(l.items[0].s) && l.items.length > 1;
    for (const l of sortedL) {
      if (!isNum(l)) continue;
      const body = l.items.slice(1).map((i) => i.s).join(' ');
      if (body.length < 12 || body.split(/\s+/).length < 3 || !/[A-Z]{3}/.test(body)) continue;
      notes.push({ n: parseInt(l.items[0].s, 10), x: l.items[1].x, y: l.y, lastY: l.y, fs: l.fs, text: body, its: [...l.items] });
    }
    for (const l of sortedL) {
      if (isNum(l) || /NOTES:?$|UNLESS OTHERWISE/i.test(l.text)) continue;
      for (const n of notes) {
        if (Math.abs(l.x - n.x) <= 12 && l.y < n.lastY && l.y >= n.lastY - 2.2 * n.fs && Math.abs(l.fs - n.fs) < 2) {
          n.text += ' ' + l.text; n.lastY = l.y; n.its.push(...l.items); break;
        }
      }
    }
    notes.sort((a, b) => a.n - b.n);
    const noteList = notes.map((n) => ({ n: n.n, text: n.text, boxes: box(n.its) }));
    const noteText = noteList.map((n) => n.text).join('\n');
    // weight unit
    const wu = noteText.match(/WEIGHT\s+(?:IS\s+)?IN\s+(LBS?|POUNDS?|KGS?|KILOGRAMS?|GRAMS?|G)\b/i);
    if (F.weight) {
      const u = wu ? (/^(LB|POUND)/i.test(wu[1]) ? 'lb' : /^(KG|KILO)/i.test(wu[1]) ? 'kg' : 'g') : null;
      F.weight.unit = u;
      if (u) { const n = noteList.find((x) => /WEIGHT\s+(IS\s+)?IN/i.test(x.text)); F.weight.unitNote = n ? n.n : null; }
    }
    // material
    const mN = noteList.find((n) => /^MATERIAL\b/i.test(n.text));
    let matl = mN ? mN.text.replace(/^MATERIAL\s*:?\s*/i, '').replace(/\.\s*$/, '') : null;
    if (matl) put('material', matl, [], { note: mN.n, parsed: parseMaterial(matl), boxesN: mN.boxes });
    if (F.material) { F.material.boxes = F.material.boxesN; delete F.material.boxesN; }
    // finish
    const lbF = find(/^FINISH$/i)[0];
    if (lbF) {
      const v = items.filter((i) => i !== lbF && Math.abs(i.x - lbF.x) < 25 && ((i.y > lbF.y && i.y < lbF.y + 45) || (i.y < lbF.y && i.y > lbF.y - 30)) && /^[A-Z]{1,4}-?\d+(\.\d+)*[A-Z]?$/i.test(i.s))
        .sort((a, b) => dist(a, lbF) - dist(b, lbF))[0];
      if (v) put('finish', up(v.s), [v, lbF]);
    }
    if (!F.finish) { const fN = noteList.find((n) => /^FINISH\b/i.test(n.text)); if (fN) put('finish', fN.text.replace(/^FINISH\s*:?\s*/i, ''), [], { note: fN.n }); }
    // block tolerance to 3D
    const bt = noteList.find((n) => /UNDIMENSIONED/i.test(n.text) && /3D/i.test(n.text));
    if (bt) {
      const m = bt.text.match(/(?:\+\/-|±)\s*(\d*\.?\d+)\s*("|IN\b|INCH|MM\b)?/i);
      const u = m && m[2] ? (/MM/i.test(m[2]) ? 'mm' : 'in') : (F.unit ? F.unit.v : 'in');
      if (m) F.blockTol = { v: +m[1], unit: u, note: bt.n, boxes: bt.boxes, raw: bt.text };
    }
    // ---- specs & hardware
    const specs = new Map(), hardware = new Map();
    const addSpec = (code, ctx, kind) => {
      code = code.replace(/\s+/g, ' ').replace(/\.$/, '');
      if (F.pn && alnum(code) === alnum(F.pn.v)) return;
      if (!specs.has(code)) specs.set(code, { code, public: PUBLIC.test(code), ctx: [], kind });
      if (ctx && !specs.get(code).ctx.includes(ctx)) specs.get(code).ctx.push(ctx);
    };
    const srcs = noteList.map((n) => ({ t: n.text, ctx: '注' + n.n }))
      .concat(lines.filter((l) => !notes.some((n) => n.its.includes(l.items[0]))).map((l) => ({ t: l.text, ctx: '标题栏/图面' })));
    for (const { t, ctx } of srcs) {
      const u = up(t);
      for (const m of u.matchAll(/\b(MS\d{5}[A-Z]?[A-Z0-9-]*|NAS\d{3,5}[A-Z0-9-]*|AN\d{2,4}[A-Z0-9-]*)\b/g)) {
        const code = m[1];
        const type = /INSERT/.test(u) ? '螺套' : /NUT/.test(u) ? '螺母' : /BOLT|SCREW/.test(u) ? '螺钉' : /PIN\b/.test(u) ? '销' : /BUSHING/.test(u) ? '衬套' : '标准件';
        const act = /PREPARE\s+HOLE/.test(u) ? '只备孔' : /INSTALL/.test(u) ? '安装' : '';
        const via = (u.match(/PER\s+([A-Z]{2,5}-\d{2,5}[A-Z]?)/) || [])[1] || null;
        if (!hardware.has(code)) hardware.set(code, { code, type, act, via, ctx });
      }
      for (const m of u.matchAll(/\b(ASME\s+[A-Z]?\d+(?:\.\d+)*(?:-\d{4})?|ISO\s?\d{3,5}(?:-\d+)?(?:-[A-Z]+)?|SAE\s+AS\d+|AMS\s?\d{4}[A-Z]?|MIL-[A-Z]+-\d+[A-Z]?)\b/g)) addSpec(m[1], ctx, 'std');
      for (const m of u.matchAll(/CRITERIA\s+([A-Z]-?\d+)/g)) addSpec(m[1], ctx, 'design');
      for (const m of u.matchAll(/\b([A-Z]{2,5}-\d{2,5}[A-Z]?)\b(?![-.\/]?\d)/g)) {
        if (/^(MS|NAS|AN|QTY|REV|DWG|ITEM|SHEET|SCALE|SIZE|VIEW|SECTION|DETAIL|ZONE|DASH)$/.test(m[1].split('-')[0])) continue;
        if (F.pn && alnum(F.pn.v).startsWith(alnum(m[1]))) continue;
        if (/^[A-Z]-[A-Z]$/.test(m[1])) continue;
        addSpec(m[1], ctx, /MATERIAL/.test(u) ? 'material' : 'process');
      }
    }
    if (F.material) for (const sp of F.material.parsed.specs) addSpec(sp, '注' + F.material.note, 'material');
    // ---- toleranced dims
    const NUM = /^\d*\.\d+$|^\d+\.\d*$/, PLUS = /^\+\d*\.?\d+$/, MINUS = /^-\d*\.?\d+$/, SYM = /^±\d*\.?\d+$/;
    const used = new Set();
    const dims = [];
    const flat = items.filter((i) => !i.rot);
    for (const N of flat) {
      if (!NUM.test(N.s) || N.fs < 6) continue;
      const rx = N.x + N.w;
      const P = flat.find((i) => PLUS.test(i.s) && i.x >= rx - 2 && i.x <= rx + 18 && i.y >= N.y - 1 && i.y <= N.y + N.fs * 0.9);
      const M = flat.find((i) => MINUS.test(i.s) && Math.abs(i.x - (P ? P.x : rx + 4)) < 6 && i.y <= N.y + 1 && i.y >= N.y - N.fs * 0.8);
      let S = flat.find((i) => SYM.test(i.s) && i.x >= rx - 2 && i.x <= rx + 18 && Math.abs(i.y - N.y) < N.fs * 0.6);
      let sv = S ? +S.s.slice(1) : null, S2 = null;
      if (!S) {
        const pm = flat.find((i) => i.s === '±' && i.x >= rx - 2 && i.x <= rx + 15 && Math.abs(i.y - N.y) < 2);
        if (pm) { S2 = flat.find((i) => NUM.test(i.s) && i.x > pm.x && i.x < pm.x + pm.w + 15 && Math.abs(i.y - pm.y) < 2); if (S2) { S = pm; sv = +S2.s; } }
      }
      if (!(P && M) && !S) continue;
      const cnt = flat.find((i) => /^\d+X$/i.test(i.s) && Math.abs(i.y - N.y) < 2 && i.x + i.w <= N.x + 1 && i.x + i.w >= N.x - 50);
      const tp = P && M ? +P.s.slice(1) : sv, tm = P && M ? Math.abs(+M.s) : sv;
      const below = lines.find((l) => l.y < N.y - 4 && l.y > N.y - 18 && Math.abs(l.x - N.x) < 60 && /DEPTH/i.test(l.text));
      const d = { nom: +N.s, raw: N.s, tp, tm, sym: !(P && M), count: cnt ? parseInt(cnt.s, 10) : 1, kind: below ? 'depth' : (P && M && tp > tm ? 'hole?' : 'size'), its: [N, P, M, S, S2, cnt] };
      dims.push(d);
      d.its.forEach((i) => i && used.add(i));
    }
    for (const d of dims) {
      if (d.kind !== 'hole?') continue;
      const N = d.its[0];
      const dep = flat.find((i) => NUM.test(i.s) && !used.has(i) && i.y < N.y - 10 && i.y > N.y - 25 && Math.abs(i.x - N.x) < 35);
      if (dep) { d.depth = +dep.s; d.its.push(dep); used.add(dep); }
    }
    for (const d of dims) { d.boxes = box(d.its); delete d.its; }
    // ---- reference dims
    const refDims = [];
    for (const p of flat.filter((i) => i.s === '(')) {
      const n = flat.find((i) => NUM.test(i.s) && Math.abs(i.y - p.y) < 2 && i.x >= p.x + p.w - 2 && i.x <= p.x + p.w + 25);
      if (!n) continue;
      const q = flat.find((i) => i.s === ')' && Math.abs(i.y - n.y) < 2 && i.x >= n.x + n.w - 2 && i.x <= n.x + n.w + 20);
      if (q) refDims.push({ v: +n.s, raw: n.s, dec: (n.s.split('.')[1] || '').length, boxes: box([p, n, q]) });
    }
    for (const i of flat) {
      const m = i.s.match(/^\((\d*\.\d+)\)$/);
      if (m && !(F.weight && F.weight.raw === i.s)) refDims.push({ v: +m[1], raw: m[1], dec: m[1].split('.')[1].length, boxes: box([i]) });
    }
    // ---- meta
    const info = src.info || {};
    return {
      fields: F, notes: noteList, specs: [...specs.values()], hardware: [...hardware.values()], dims, refDims, revTable,
      meta: { creator: info.Creator || null, created: pdfDate(info.CreationDate), modified: pdfDate(info.ModDate), items: items.length, page },
    };
  }

  /* ============================ STEP ============================ */
  function splitArgs(s) {
    let i = 0;
    const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    function val() {
      ws();
      const c = s[i];
      if (c === "'") {
        let out = ''; i++;
        while (i < s.length) { if (s[i] === "'") { if (s[i + 1] === "'") { out += "'"; i += 2; continue; } i++; break; } out += s[i++]; }
        return out;
      }
      if (c === '#') { let j = i + 1; while (j < s.length && s[j] >= '0' && s[j] <= '9') j++; const r = { ref: +s.slice(i + 1, j) }; i = j; return r; }
      if (c === '(') {
        i++; const arr = []; ws();
        if (s[i] === ')') { i++; return arr; }
        for (;;) { arr.push(val()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ')') { i++; break; } break; }
        return arr;
      }
      if (c === '.') { const j = s.indexOf('.', i + 1); const e = { en: s.slice(i + 1, j) }; i = j + 1; return e; }
      if (c === '$' || c === '*') { i++; return null; }
      if (/[A-Z_]/.test(c)) { let j = i; while (j < s.length && /[A-Z0-9_]/.test(s[j])) j++; const name = s.slice(i, j); i = j; ws(); const v = s[i] === '(' ? val() : null; return { typed: name, v }; }
      let j = i; while (j < s.length && /[0-9eE+\-.]/.test(s[j])) j++;
      const n = parseFloat(s.slice(i, j)); i = j; return n;
    }
    return val();
  }

  function parseStep(text) {
    const hEnd = text.indexOf('ENDSEC');
    const header = text.slice(0, hEnd > 0 ? hEnd : 4000);
    const F = {};
    const fn = header.match(/FILE_NAME\s*(\([\s\S]*?\))\s*;/);
    if (fn) {
      try {
        const a = splitArgs(fn[1]);
        F.fileName = { v: String(a[0] || '').split(/[\\/]/).pop(), hasPath: /[\\/]/.test(a[0] || '') };
        F.stamp = { v: a[1] || null };
        F.system = { v: [a[4], a[5]].filter((x) => x && x !== 'none').join(' / ') || null };
      } catch (e) { /* ignore */ }
    }
    const sc = header.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/);
    if (sc) {
      const s = sc[1].toUpperCase();
      F.schema = { v: s.split(' ')[0], ap: /CONFIG_CONTROL/.test(s) ? 'AP203' : /AUTOMOTIVE/.test(s) ? 'AP214' : /AP242|MANAGED_MODEL/.test(s) ? 'AP242' : '' };
    }
    const ds = text.indexOf('DATA;');
    const body = text.slice(ds + 5);
    const raw = new Map();
    const re = /#(\d+)\s*=\s*([\s\S]*?);\s*(?=#\d+\s*=|ENDSEC)/g;
    let m;
    const typeCount = {};
    while ((m = re.exec(body))) {
      const id = +m[1];
      const e = m[2];
      const tm = e.match(/^([A-Z0-9_]+)\s*\(/);
      const type = tm ? tm[1] : 'COMPLEX';
      raw.set(id, { type, s: e });
      typeCount[type] = (typeCount[type] || 0) + 1;
    }
    const cache = new Map();
    const args = (id) => {
      if (cache.has(id)) return cache.get(id);
      const r = raw.get(id);
      if (!r) return null;
      let a = null;
      try { a = r.type === 'COMPLEX' ? null : splitArgs(r.s.slice(r.type.length).trim()); } catch (e) { a = null; }
      cache.set(id, a);
      return a;
    };
    const ofType = (t) => { const out = []; for (const [id, r] of raw) if (r.type === t) out.push(id); return out; };
    // product / version / approval
    const prods = ofType('PRODUCT');
    if (prods.length) {
      const a = args(prods[0]);
      F.pn = { v: T(a[0]), ref: '#' + prods[0] };
      F.name = { v: T(a[1]), ref: '#' + prods[0] };
      F.products = { v: prods.length };
    }
    const form = [...ofType('PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE'), ...ofType('PRODUCT_DEFINITION_FORMATION')][0];
    if (form) { const a = args(form); F.rev = { v: T(a[0]) || null, ref: '#' + form, type: raw.get(form).type }; }
    const ap = ofType('APPROVAL_STATUS')[0];
    if (ap) F.status = { v: T(args(ap)[0]), ref: '#' + ap };
    const cd = ofType('CALENDAR_DATE')[0];
    if (cd) { const a = args(cd); F.date = { v: `${a[0]}-${String(a[2]).padStart(2, '0')}-${String(a[1]).padStart(2, '0')}`, ref: '#' + cd }; }
    // units: geometric context -> GLOBAL_UNIT_ASSIGNED_CONTEXT
    let unit = null, factor = 1, uref = null;
    const unitOf = (id) => {
      const r = raw.get(id); if (!r) return null;
      const s = r.s.toUpperCase();
      if (!/LENGTH_UNIT/.test(s)) return null;
      const cb = s.match(/CONVERSION_BASED_UNIT\s*\(\s*'([^']+)'/);
      if (cb) { const n = cb[1].toUpperCase(); return n.startsWith('INCH') ? ['in', MM] : n.startsWith('FOOT') ? ['ft', 304.8] : [n.toLowerCase(), null]; }
      const si = s.match(/SI_UNIT\s*\(\s*(\.[A-Z]+\.|\$)\s*,\s*\.METRE\./);
      if (si) { const p = si[1]; return p === '.MILLI.' ? ['mm', 1] : p === '.CENTI.' ? ['cm', 10] : p === '$' ? ['m', 1000] : p === '.MICRO.' ? ['µm', 0.001] : [p, null]; }
      return null;
    };
    for (const [id, r] of raw) {
      if (r.type !== 'COMPLEX' || !/GLOBAL_UNIT_ASSIGNED_CONTEXT/.test(r.s)) continue;
      const g = r.s.match(/GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/);
      if (!g) continue;
      for (const ref of g[1].match(/#\d+/g) || []) { const u = unitOf(+ref.slice(1)); if (u) { [unit, factor] = u; uref = ref; break; } }
      const ug = r.s.match(/GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/);
      if (ug) {
        const ur = (ug[1].match(/#\d+/) || [])[0];
        if (ur) { const a = args(+ur.slice(1)); if (a && a[0] && a[0].v) { const v = Array.isArray(a[0].v) ? a[0].v[0] : a[0].v; F.uncertainty = { v: +v, mm: +v * (factor || 1), desc: T(a[3]), ref: ur }; } }
      }
      if (unit) break;
    }
    if (!unit) for (const [id] of raw) { const u = unitOf(id); if (u) { [unit, factor] = u; uref = '#' + id; break; } }
    F.unit = { v: unit, factor, ref: uref };
    const f = factor || 1;
    // geometry
    const pt = (id) => { const a = args(id); return a && a[1] ? a[1].map((x) => x * f) : null; };
    const dir = (id) => { const a = args(id); return a && a[1] ? a[1] : null; };
    const vtx = (id) => { const a = args(id); return a ? pt(a[1].ref) : null; };
    const faces = ofType('ADVANCED_FACE');
    const byType = {};
    const cyl = new Map();
    for (const fid of faces) {
      const a = args(fid);
      const sref = a && a[2] && a[2].ref;
      const st = sref ? raw.get(sref).type : '?';
      byType[st] = (byType[st] || 0) + 1;
      if (st === 'CYLINDRICAL_SURFACE') {
        const d = r3(args(sref)[2] * 2 * f);
        const k = d.toFixed(3);
        cyl.set(k, (cyl.get(k) || 0) + 1);
      }
    }
    // wireframe
    const P = [];
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    const grow = (p) => { for (let k = 0; k < 3; k++) { if (p[k] < mn[k]) mn[k] = p[k]; if (p[k] > mx[k]) mx[k] = p[k]; } };
    const seg = (a, b) => { P.push(a[0], a[1], a[2], b[0], b[1], b[2]); grow(a); grow(b); };
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const nrm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
    const place = (id) => {
      const a = args(id);
      const o = pt(a[1].ref);
      const z = nrm(a[2] ? dir(a[2].ref) : [0, 0, 1]);
      let x = a[3] ? dir(a[3].ref) : (Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
      x = nrm(sub(x, z.map((v) => v * dot(x, z))));
      return { o, z, x, y: crs(z, x) };
    };
    let edges = 0;
    for (const eid of ofType('EDGE_CURVE')) {
      edges++;
      const a = args(eid);
      if (!a) continue;
      const v1 = vtx(a[1].ref), v2 = vtx(a[2].ref);
      if (!v1 || !v2) continue;
      let cid = a[3].ref, ct = raw.get(cid).type;
      if (ct === 'SURFACE_CURVE' || ct === 'SEAM_CURVE') { cid = args(cid)[1].ref; ct = raw.get(cid).type; }
      const sense = !(a[4] && a[4].en === 'F');
      try {
        if (ct === 'CIRCLE' || ct === 'ELLIPSE') {
          const ca = args(cid);
          const pl = place(ca[1].ref);
          const r1 = ca[2] * f, r2 = (ct === 'ELLIPSE' ? ca[3] : ca[2]) * f;
          const ang = (p) => { const q = sub(p, pl.o); return Math.atan2(dot(q, pl.y) / r2, dot(q, pl.x) / r1); };
          const a1 = ang(v1);
          let d = ang(v2) - a1;
          const same = Math.hypot(...sub(v1, v2)) < 1e-6 * Math.max(1, r1);
          if (sense) { while (d <= 1e-9) d += 2 * Math.PI; if (same) d = 2 * Math.PI; }
          else { while (d >= -1e-9) d -= 2 * Math.PI; if (same) d = -2 * Math.PI; }
          const n = Math.max(2, Math.ceil(Math.abs(d) / (Math.PI / 18)));
          let prev = v1;
          for (let k = 1; k <= n; k++) {
            const t = a1 + (d * k) / n;
            const c = Math.cos(t) * r1, s = Math.sin(t) * r2;
            const p = [0, 1, 2].map((j) => pl.o[j] + pl.x[j] * c + pl.y[j] * s);
            seg(prev, p); prev = p;
          }
        } else if (ct === 'B_SPLINE_CURVE_WITH_KNOTS' || ct === 'B_SPLINE_CURVE' || ct === 'RATIONAL_B_SPLINE_CURVE') {
          const ca = args(cid);
          const cps = (ca && ca[2] || []).map((r) => pt(r.ref)).filter(Boolean);
          let prev = v1;
          for (const p of cps.slice(1, -1)) { seg(prev, p); prev = p; }
          seg(prev, v2);
        } else seg(v1, v2);
      } catch (e) { seg(v1, v2); }
    }
    const size = mx[0] > -Infinity ? [0, 1, 2].map((k) => mx[k] - mn[k]) : null;
    const center = size ? [0, 1, 2].map((k) => (mx[k] + mn[k]) / 2) : [0, 0, 0];
    const pos = new Float32Array(P.length);
    for (let k = 0; k < P.length; k++) pos[k] = P[k] - center[k % 3];
    const pmi = (typeCount.DIMENSIONAL_SIZE || 0) + (typeCount.DIMENSIONAL_LOCATION || 0) + Object.keys(typeCount).filter((k) => /TOLERANCE$/.test(k) && k !== 'UNCERTAINTY_MEASURE_WITH_UNIT').reduce((s, k) => s + typeCount[k], 0);
    return {
      fields: F,
      stats: { entities: raw.size, faces: faces.length, byType, edges, vertices: typeCount.VERTEX_POINT || 0, solids: (typeCount.MANIFOLD_SOLID_BREP || 0) + (typeCount.BREP_WITH_VOIDS || 0), pmi },
      bbox: size ? { min: mn, max: mx, size } : null,
      sizeSorted: size ? size.slice().sort((a, b) => b - a) : null,
      cyl: [...cyl.entries()].map(([d, n]) => ({ d: +d, faces: n })).sort((a, b) => a.d - b.d),
      wire: { pos, n: pos.length / 6 },
    };
  }

  /* ============================ 报价表 ============================ */
  const QH = {
    customer: /^客户代码$/, seq: /^序号$/, pn: /^(产品号|零件号|料号|PARTNO\.?|P\/N)$/i, rev: /^(版本|版次|REV\.?)$/i, dwg: /^(图纸号|图号)$/,
    qty: /^项目数量/, annual: /^年用量$/, moq: /^(最小起订量|MOQ)$/i, matl: /^材料$/, finish: /^(表面处理|表处)$/, netw: /^成品净重/,
    L: /^长$/, W: /^宽$/, T: /^(厚|高)$/, density: /^(材料比重|比重|密度)$/, util: /^利用率$/, blankw: /^材料重量$/, price: /^报出单价[（(]出厂价[)）]$/,
  };
  const colName = (c) => { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
  function parseQuote(src, wantPn) {
    const rows = src.rows || [];
    const r0 = (src.origin && src.origin.r) || 0, c0 = (src.origin && src.origin.c) || 0;
    const cell = (r, c) => colName(c + c0) + (r + r0 + 1);
    const nh = (v) => T(v).replace(/\s+/g, '');
    let hr = -1;
    for (let r = 0; r < Math.min(rows.length, 15); r++) if ((rows[r] || []).some((v) => QH.pn.test(nh(v)))) { hr = r; break; }
    if (hr < 0) return { ok: false, error: '没找到表头（需要有“产品号”或“零件号”列）' };
    const H = rows[hr].map(nh);
    const cols = {};
    for (const [k, re] of Object.entries(QH)) { const i = H.findIndex((h) => re.test(h)); if (i >= 0) cols[k] = i; }
    const stdCols = [];
    H.forEach((h, i) => { const m = h.match(/^标准件(\d+)$/); if (m) stdCols.push({ n: +m[1], name: i, qty: H.indexOf('数量' + m[1]), price: H.indexOf('配件单价' + m[1]) }); });
    const data = [];
    for (let r = hr + 1; r < rows.length; r++) { const v = (rows[r] || [])[cols.pn]; if (T(v)) data.push({ r, pn: T(v), rev: T((rows[r] || [])[cols.rev]) }); }
    if (!data.length) return { ok: false, error: '表头下面没有数据行' };
    let pick = data[0], matched = false;
    if (wantPn) { const hit = data.find((d) => alnum(d.pn) === alnum(wantPn)); if (hit) { pick = hit; matched = true; } }
    return { ok: true, headerRow: hr + r0 + 1, cols, stdCols, rows: data.map((d) => ({ row: d.r + r0 + 1, pn: d.pn, rev: d.rev })), ...pickRow(pick.r), matched };
    function pickRow(r) {
      const row = rows[r] || [];
      const F = {};
      for (const [k, i] of Object.entries(cols)) {
        const v = row[i];
        F[k] = { v: v == null || v === '' ? null : (typeof v === 'string' ? T(v) : v), cell: cell(r, i), header: rows[hr][i] };
      }
      const std = [];
      for (const s of stdCols) { const name = T(row[s.name]); if (name) std.push({ name, qty: row[s.qty], price: row[s.price], cell: cell(r, s.name) }); }
      return { row: r + r0 + 1, fields: F, std };
    }
  }

  /* ============================ 交叉核对 ============================ */
  const RHO = { 1100: 2.71, 2014: 2.8, 2024: 2.78, 5052: 2.68, 6061: 2.7, 6082: 2.7, 7050: 2.83, 7075: 2.81, 7175: 2.8 };
  const STATUS = { conflict: '不一致', check: '需确认', gap: '缺资料', info: '提示', ok: '一致' };

  function check(D, S, Q, opts = {}) {
    const out = [];
    const df = (D && D.fields) || {}, sf = (S && S.fields) || {}, qf = (Q && Q.ok && Q.fields) || {};
    const dv = (k) => (df[k] ? df[k].v : null), sv = (k) => (sf[k] ? sf[k].v : null), qv = (k) => (qf[k] ? qf[k].v : null);
    const dUnit = dv('unit') || 'in';
    const toMM = (v) => (dUnit === 'in' ? v * MM : v);
    const add = (o) => out.push(o);
    const pdf = (k) => (df[k] ? { kind: 'pdf', boxes: df[k].boxes } : null);
    const xl = (k) => (qf[k] ? { kind: 'xlsx', cell: qf[k].cell } : null);
    const st = (k) => (sf[k] && sf[k].ref ? { kind: 'step', ref: sf[k].ref } : { kind: 'step' });
    const genTol = (dec) => { const g = df['tol' + dec]; return g ? toMM(g.v) : null; };

    // R01 图号
    {
      const vals = [['图纸', dv('pn'), pdf('pn')], ['数模', sv('pn'), st('pn')], ['报价表·产品号', qv('pn'), xl('pn')]];
      if (qv('dwg')) vals.push(['报价表·图纸号', qv('dwg'), xl('dwg')]);
      const have = vals.filter((v) => v[1]);
      let status = 'ok', msg;
      if (!dv('pn')) { status = 'gap'; msg = '图纸上没识别到图号，无法关联三份文件。'; }
      else {
        const bad = have.filter((v) => up(v[1]) !== up(dv('pn')));
        const hard = bad.filter((v) => alnum(v[1]) !== alnum(dv('pn')));
        if (hard.length) { status = 'conflict'; msg = hard.map((v) => `${v[0]}写的是 ${v[1]}`).join('；') + `，图纸是 ${dv('pn')}。`; }
        else if (bad.length) { status = 'check'; msg = '只差分隔符或大小写：' + bad.map((v) => `${v[0]} ${v[1]}`).join('，'); }
        else msg = `${have.length} 处都是 ${dv('pn')}，三份文件可以关联。`;
        if (Q && Q.ok && !Q.matched) msg += ` 报价表里没有图号为 ${dv('pn')} 的行，用的是第 ${Q.row} 行。`;
      }
      add({ id: 'R01', topic: '图号', status, msg, vals: vals.map(([s, v, r]) => ({ s, v, ref: r })),
        ask: status === 'conflict' ? { to: '内部', zh: `报价表图号与来图不符（${hard_(vals, dv('pn'))}），请核对是否填错行或填错号。` } : null });
    }
    // R02 版本
    {
      const vals = [['图纸标题栏', dv('rev'), pdf('rev')], ['图纸修订栏最新', dv('revLatest'), pdf('revLatest')]];
      if (df.stamp) vals.push(['图纸发布戳', df.stamp.rev, { kind: 'pdf', boxes: df.stamp.boxes }]);
      vals.push(['数模', sv('rev'), st('rev')], ['报价表', qv('rev'), xl('rev')]);
      const ref = dv('rev') || dv('revLatest');
      let status = 'ok', msg;
      const inner = vals.slice(0, df.stamp ? 3 : 2).filter((v) => v[1] && v[1] !== ref);
      if (!ref) { status = 'gap'; msg = D ? '图纸上没识别到版本。' : '还没有图纸。'; }
      else if (inner.length) { status = 'conflict'; msg = `图纸内部版本不一致：标题栏 ${dv('rev') || '—'}，${inner.map((v) => v[0].replace('图纸', '') + ' ' + v[1]).join('，')}。`; }
      else {
        const bad = vals.slice(df.stamp ? 3 : 2).filter((v) => v[1] && up(v[1]) !== up(ref));
        if (bad.length) { status = 'conflict'; msg = bad.map((v) => `${v[0]}是 ${v[1]} 版`).join('，') + `，图纸是 ${ref} 版。`; }
        else if (!S) { status = 'gap'; msg = `图纸 ${ref} 版；还没有数模文件。`; }
        else if (!sv('rev')) { status = 'gap'; msg = `图纸 ${ref} 版；数模里没有版本字段，不能确认数模是 ${ref} 版。`; }
        else msg = `图纸、数模、报价表都是 ${ref} 版。数模版本取自 STEP 的 ${sf.rev.type}（${sf.rev.ref}）。`;
      }
      add({ id: 'R02', topic: '版本', status, msg, vals: vals.map(([s, v, r]) => ({ s, v, ref: r })),
        ask: status === 'conflict' ? { to: S && sv('rev') && up(sv('rev')) !== up(ref || '') ? '客户' : '内部', zh: `版本对不上（${msg}）请确认以哪一版为准，并提供对应版本的数模。`, en: `The drawing is Rev ${ref}, but the STEP model we received is Rev ${sv('rev') || 'unknown'}. Please confirm the governing revision and send the matching Rev ${ref} 3D model.` }
          : status === 'gap' && ref ? { to: '客户', zh: `数模里没有版本信息，请确认这份 STEP 对应图纸 ${ref} 版。`, en: `The STEP file carries no revision. Please confirm it corresponds to drawing Rev ${ref}.` } : null });
    }
    // R03 名称
    {
      const a = alnum(dv('title')), b = alnum(sv('name'));
      let status = 'ok', msg;
      if (!a || !b) { status = 'info'; msg = '名称只在一份文件里有，无法比对。'; }
      else if (a === b || a.includes(b) || b.includes(a)) msg = `名称一致：${dv('title')}`;
      else { status = 'check'; msg = `图纸名称 ${dv('title')}，数模名称 ${sv('name')}。`; }
      add({ id: 'R03', topic: '名称', status, msg, vals: [{ s: '图纸', v: dv('title'), ref: pdf('title') }, { s: '数模', v: sv('name'), ref: st('name') }] });
    }
    // R04 单位
    {
      const du = dv('unit'), su = sv('unit');
      let status = 'ok', msg;
      if (!du) { status = 'gap'; msg = '图纸上没找到 “DIMENSIONS ARE IN …”，单位按英寸假设。'; }
      else if (!su) { status = 'gap'; msg = '数模单位没识别出来。'; }
      else if (du !== su) { status = 'info'; msg = `图纸 ${du === 'in' ? '英寸' : '毫米'}、数模 ${su === 'in' ? '英寸' : su === 'mm' ? '毫米' : su}：下面的比较统一换算成毫米（1 in = 25.4 mm），原值保留。`; }
      else msg = `图纸和数模都是 ${du === 'in' ? '英寸' : '毫米'}。`;
      add({ id: 'R04', topic: '单位', status, msg, vals: [{ s: '图纸', v: du, ref: pdf('unit') }, { s: '数模', v: su, ref: st('unit') }] });
    }
    // R05 毛坯余量
    {
      const p = S && S.sizeSorted;
      const b = ['L', 'W', 'T'].map((k) => +qv(k)).filter((x) => x > 0).sort((x, y) => y - x);
      let status = 'ok', msg, worst = null;
      if (!p || b.length < 3) { status = 'gap'; msg = !p ? '数模外形没算出来。' : '报价表没有完整的毛坯长宽厚。'; }
      else {
        const al = b.map((x, i) => (x - p[i]) / 2);
        worst = Math.min(...al);
        const tx = `毛坯 ${b.join('×')} mm，零件外形 ${p.map((x) => fmt(x, 1)).join('×')} mm，单边余量 ${al.map((x) => fmt(x, 1)).join(' / ')} mm`;
        if (worst < 0) { status = 'conflict'; msg = tx + '：毛坯比零件还小。'; }
        else if (worst < 1) { status = 'check'; msg = tx + '：最小余量不到 1 mm。'; }
        else msg = tx + '，够用。';
      }
      add({ id: 'R05', topic: '毛坯余量', status, msg, vals: [{ s: '数模外形', v: p ? p.map((x) => fmt(x, 1)).join('×') + ' mm' : null, ref: { kind: 'step3d' } },
        { s: '报价表毛坯', v: b.length ? b.join('×') + ' mm' : null, ref: xl('L') }],
        ask: status === 'conflict' ? { to: '内部', zh: msg + ' 请报价工程师核对毛坯尺寸。' } : null });
    }
    // R06 参考外形尺寸
    {
      const p = S && S.sizeSorted;
      const refs = (D && D.refDims || []).map((r) => ({ ...r, mm: toMM(r.v) }));
      let status = 'info', msg = '图上没有可以和数模外形对比的参考尺寸。';
      const rows = [];
      if (p && refs.length) {
        const cand = refs.filter((r) => r.mm >= 0.3 * p[0]);
        for (const r of cand) {
          const n = p.slice().sort((a, b) => Math.abs(a - r.mm) - Math.abs(b - r.mm))[0];
          const tol = (genTol(r.dec) || 0.76) + 0.05;
          rows.push({ r, n, ok: Math.abs(n - r.mm) <= tol, tol });
        }
        if (rows.length) {
          const bad = rows.filter((x) => !x.ok);
          status = bad.length ? 'check' : 'ok';
          msg = rows.map((x) => `(${x.r.raw}) = ${fmt(x.r.mm, 2)} mm ↔ 数模 ${fmt(x.n, 2)} mm${x.ok ? '' : `，差 ${fmt(x.n - x.r.mm, 2)} mm，超出一般公差 ±${fmt(x.tol - 0.05, 2)}`}`).join('；') + '。';
          if (bad.length) msg += ' 参考尺寸不是验收尺寸，但对不上通常说明数模和图纸不是同一状态。';
        }
      }
      add({ id: 'R06', topic: '参考外形', status, msg, vals: rows.map((x) => ({ s: '图纸 (' + x.r.raw + ')', v: fmt(x.r.mm, 2) + ' mm', ref: { kind: 'pdf', boxes: x.r.boxes } })),
        ask: status === 'check' ? { to: '客户', zh: '图纸参考外形尺寸与数模不符，请确认数模是否为最新状态。', en: 'Reference envelope dimensions on the drawing do not match the 3D model. Please confirm the model reflects the current drawing.' } : null });
    }
    // R07 带公差直径 vs 数模圆柱面
    {
      const cyl = (S && S.cyl) || [];
      const cand = (D && D.dims || []).filter((d) => d.kind === 'hole?');
      const rows = cand.map((d) => {
        const nom = toMM(d.nom), lo = nom - toMM(d.tm), hi = nom + toMM(d.tp);
        const inb = cyl.filter((c) => c.d >= lo - 0.003 && c.d <= hi + 0.003);
        const near = cyl.filter((c) => Math.abs(c.d - nom) / nom < 0.12).sort((a, b) => Math.abs(a.d - nom) - Math.abs(b.d - nom));
        return { d, nom, lo, hi, hit: inb[0] || null, near: near.slice(0, 2), res: inb.length ? 'ok' : near.length ? 'bad' : 'none' };
      });
      let status = 'ok', msg;
      if (!cand.length) { status = 'info'; msg = '图上没识别到带上下偏差的直径尺寸。'; }
      else if (!cyl.length) { status = 'gap'; msg = '数模里没有圆柱面信息。'; }
      else {
        const bad = rows.filter((x) => x.res === 'bad'), none = rows.filter((x) => x.res === 'none');
        const ok = rows.filter((x) => x.res === 'ok');
        msg = `图上 ${rows.length} 处带上下偏差的尺寸，${ok.length} 处在数模里找到同径圆柱面（数模按名义值建模）。`;
        if (bad.length) { status = 'conflict'; msg += ' ' + bad.map((x) => `${x.d.count > 1 ? x.d.count + 'X ' : ''}${x.d.raw}（${fmt(x.nom, 3)} mm，公差带 ${fmt(x.lo, 3)}–${fmt(x.hi, 3)}）在数模里最接近的是 Ø${x.near.map((n) => fmt(n.d, 3)).join(' / Ø')}，不在公差带内`).join('；') + '。'; }
        else if (none.length) { status = 'check'; msg += ` ${none.map((x) => x.d.raw).join('、')} 在数模里找不到相近圆柱面，可能不是直径尺寸。`; }
      }
      add({ id: 'R07', topic: '孔径', status, msg, holes: rows.map((x) => ({ raw: x.d.raw, count: x.d.count, tp: x.d.tp, tm: x.d.tm, depth: x.d.depth, nom: x.nom, lo: x.lo, hi: x.hi, hit: x.hit, near: x.near, res: x.res, boxes: x.d.boxes })),
        vals: [], ask: status === 'conflict' ? { to: '客户', zh: '数模孔径与图纸标注不符，按图纸注释未注尺寸以数模为准，请确认以哪个为准。', en: 'Some hole diameters in the 3D model fall outside the drawing tolerance. Please confirm which governs and provide a corrected model if needed.' } : null });
    }
    // R08 重量
    {
      const w = df.weight, q = +qv('netw');
      let status = 'ok', msg, range = null, kg = null;
      if (!w) { status = 'gap'; msg = '图纸上没找到计算重量。'; }
      else if (!w.unit) { status = 'gap'; msg = `图纸计算重量 ${w.raw}，但没注明单位。`; }
      else {
        const k = w.unit === 'lb' ? LB : w.unit === 'g' ? 0.001 : 1;
        kg = w.v * k;
        const half = 0.5 * Math.pow(10, -w.dec);
        range = [(w.v - half) * k, (w.v + half) * k];
        const tx = `图纸计算重量 ${w.raw} ${w.unit} = ${fmt(kg * 1000, 1)} g（按 ${w.dec} 位小数取整，真实值在 ${fmt(range[0] * 1000, 1)}–${fmt(range[1] * 1000, 1)} g）`;
        if (!(q > 0)) { status = 'gap'; msg = tx + '；报价表没有成品净重。'; }
        else {
          const ratio = q / kg;
          const qtx = `报价表成品净重 ${q}（按 kg）`;
          if (q >= range[0] - 1e-9 && q <= range[1] + 1e-9) msg = `${tx}，${qtx}，在取整范围内。`;
          else if ((ratio > 700 && ratio < 1400) || (ratio > 0.0007 && ratio < 0.0014)) { status = 'conflict'; msg = `${tx}，${qtx}，差了约 1000 倍，疑似把克当千克填了。`; }
          else { status = Math.abs(ratio - 1) > 0.2 ? 'conflict' : 'check'; msg = `${tx}，${qtx} = ${fmt(q * 1000, 1)} g，比图纸名义值${ratio < 1 ? '轻' : '重'} ${fmt(Math.abs(ratio - 1) * 100, 1)}%，超出取整范围。`; }
        }
      }
      add({ id: 'R08', topic: '重量', status, msg, vals: [{ s: '图纸', v: w ? `${w.raw} ${w.unit || '?'}` : null, ref: pdf('weight') }, { s: '报价表', v: qv('netw') != null ? qv('netw') + ' kg' : null, ref: xl('netw') }],
        ask: status === 'check' || status === 'conflict' ? { to: '内部', zh: `成品净重 ${q} kg 与图纸计算重量 ${w ? w.raw + ' ' + w.unit : ''}（≈${fmt((kg || 0) * 1000, 1)} g）不符，请报价工程师说明净重来源（数模测量、经验值还是换算），并确认报价用哪个。` } : null });
    }
    // R09 材料
    {
      const dm = df.material ? df.material.parsed : null;
      const qm = qv('matl') ? parseMaterial(qv('matl')) : null;
      let status = 'ok', msg; const parts = [];
      if (!dm) { status = 'gap'; msg = '图纸上没找到材料注释。'; }
      else if (!qm) { status = 'gap'; msg = '报价表材料为空。'; }
      else {
        if (dm.alloy && qm.alloy && dm.alloy !== qm.alloy) { status = 'conflict'; parts.push(`牌号不同：图纸 ${dm.alloy}，报价表 ${qm.alloy}`); }
        else parts.push(`牌号 ${dm.alloy || '?'} 一致`);
        const tq = qm.tempers.filter((t) => !dm.tempers.includes(t));
        if (status !== 'conflict' && tq.length && dm.tempers.length) { status = 'conflict'; parts.push(`状态不同：图纸 ${dm.tempers.join('/')}，报价表 ${qm.tempers.join('/')}`); }
        else if (dm.tempers.length > 1 && qm.tempers.length) parts.push(`图纸允许 ${dm.tempers.join(' 或 ')}，报价取 ${qm.tempers.join('/')}`);
        if (status !== 'conflict') {
          const extra = qm.specs.filter((s) => !dm.specs.map(alnum).includes(alnum(s)));
          const miss = dm.specs.filter((s) => !qm.specs.map(alnum).includes(alnum(s)));
          if (extra.length) { status = 'check'; parts.push(`报价表多出 ${extra.join('、')}，图纸只写 ${dm.specs.join('、') || '（无标准）'}`); }
          if (miss.length) { status = 'check'; parts.push(`报价表没写图纸要求的 ${miss.join('、')}`); }
        }
        const rho = RHO[qm.alloy || dm.alloy];
        const qd = +qv('density');
        if (rho && qd && Math.abs(qd - rho) > 0.05) { if (status === 'ok') status = 'check'; parts.push(`报价表比重 ${qd}，${qm.alloy || dm.alloy} 应约 ${rho}`); }
        else if (rho && qd) parts.push(`比重 ${qd} 合理`);
        if (dm.clad) parts.push(`图纸 ${dm.clad}`);
        msg = parts.join('；') + '。';
      }
      add({ id: 'R09', topic: '材料', status, msg, vals: [{ s: '图纸', v: dm ? dm.raw : null, ref: pdf('material') }, { s: '报价表', v: qv('matl'), ref: xl('matl') }],
        ask: status === 'check' ? { to: '客户', zh: `图纸材料为 ${dm ? dm.raw : ''}；报价按 ${qm ? `${qm.alloy}${qm.tempers.length ? '-' + qm.tempers.join('/') : ''}，标准 ${qm.specs.join(' / ')}` : ''} 备料，请确认材料标准可以接受。`, en: `The drawing calls out ${dm ? dm.raw : ''}. Our quote assumes ${qm ? `${qm.alloy}${qm.tempers.length ? '-' + qm.tempers.join('/') : ''} certified to ${qm.specs.join(' and ')}` : ''}. Please confirm this is acceptable.` }
          : status === 'conflict' ? { to: '内部', zh: `报价表材料与图纸不符（${parts[0]}），请改正后重新计算材料费。` } : null });
    }
    // R10 表处
    {
      const codes = (s) => [...up(s).matchAll(/\b([A-Z]{1,3})\s?-?\s?(\d+(?:\.\d+)+|\d+)\b/g)].map((m) => m[1] + m[2]).filter((c) => /\d\.\d/.test(c) || /^[A-Z]{1,3}\d{2,}$/.test(c));
      const dc = df.finish ? codes(df.finish.v) : [], qtext = T(qv('finish'));
      const qc = codes(qtext.replace(/[一-龥]/g, ' '));
      const internal = (qtext.match(/\b([A-Z]{2,}(?:-[A-Z0-9]+){1,})\b/g) || []).filter((x) => !dc.includes(alnum(x)));
      let status = 'ok', msg;
      if (!dc.length) { status = 'gap'; msg = '图纸上没识别到表面处理代号。'; }
      else if (!qtext) { status = 'gap'; msg = `图纸表处 ${df.finish.v}，报价表为空。`; }
      else if (!qc.some((c) => dc.includes(c))) { status = 'conflict'; msg = `图纸表处 ${df.finish.v}，报价表写的是「${qtext}」，代号对不上。`; }
      else if (internal.length || /见|参见|详见/.test(qtext)) { status = 'gap'; msg = `代号一致（${df.finish.v}）。报价表把它解释为「${qtext.replace(/;$/, '')}」，依据是内部文件 ${internal.join('、') || '（未写编号）'}；需要一张“客户表处代号 → 内部工艺”的映射表才能自动核对含义。`; }
      else msg = `代号一致：${df.finish.v}。`;
      add({ id: 'R10', topic: '表面处理', status, msg, vals: [{ s: '图纸', v: df.finish ? df.finish.v : null, ref: pdf('finish') }, { s: '报价表', v: qtext || null, ref: xl('finish') }],
        ask: status === 'conflict' ? { to: '内部', zh: `表处代号与图纸不符（图纸 ${df.finish.v}），请核对。` } : status === 'gap' && dc.length ? { to: '客户', zh: `请提供表面处理规范 ${df.finish.v} 的正文或适用版本。`, en: `Please provide the finish specification for code ${df.finish.v} (applicable revision).` } : null });
    }
    // R11 引用规范
    {
      const have = (opts.haveSpecs || []).map(alnum);
      const sp = (D && D.specs) || [];
      const cust = sp.filter((s) => !s.public && !have.includes(alnum(s.code)));
      const pub = sp.filter((s) => s.public);
      let status = cust.length ? 'gap' : 'ok';
      const msg = (cust.length ? `客户自有规范 ${cust.length} 份不在手上：${cust.map((s) => s.code).join('、')}。` : '图纸引用的客户规范都已在资料库。') +
        (pub.length ? ` 公开标准 ${pub.map((s) => s.code).join('、')} 可自行获取。` : '');
      add({ id: 'R11', topic: '引用规范', status, msg, specs: sp, vals: [],
        ask: cust.length ? { to: '客户', zh: `请提供图纸引用的规范：${cust.map((s) => s.code).join('、')}。`, en: `Please provide the following specifications referenced on the drawing (current revisions): ${cust.map((s) => s.code).join(', ')}.` } : null });
    }
    // R12 标准件
    {
      const hw = (D && D.hardware) || [];
      const qs = (Q && Q.ok && Q.std) || [];
      const miss = hw.filter((h) => !qs.some((q) => alnum(q.name).includes(alnum(h.code)) || alnum(h.code).includes(alnum(q.name))));
      const extra = qs.filter((q) => !hw.some((h) => alnum(q.name).includes(alnum(h.code)) || alnum(h.code).includes(alnum(q.name))));
      let status = 'ok', msg;
      if (!hw.length && !qs.length) msg = '图纸和报价表都没有标准件。';
      else if (miss.length) {
        status = 'check';
        msg = `图纸要求 ${miss.map((h) => `${h.code}（${h.type}，${h.ctx}${h.act ? '，' + h.act : ''}）`).join('、')}，报价表标准件栏为空或没有对应项。`;
        if (miss.some((h) => h.act === '只备孔')) msg += ' 注释写的是“为螺套备孔”，螺套由谁采购、谁安装需要确认；如果由我方装，要补标准件费和安装工时。';
      } else if (extra.length) { status = 'check'; msg = `报价表列了图纸上没有的 ${extra.map((q) => q.name).join('、')}。`; }
      else msg = `标准件一致：${hw.map((h) => h.code).join('、')}。`;
      add({ id: 'R12', topic: '标准件', status, msg, vals: hw.map((h) => ({ s: '图纸 ' + h.ctx, v: h.code })).concat(qs.map((q) => ({ s: '报价表', v: `${q.name} ×${q.qty ?? '?'}`, ref: { kind: 'xlsx', cell: q.cell } }))),
        ask: status === 'check' && miss.length ? { to: '客户', zh: `图纸 ${[...new Set(miss.map((h) => h.ctx))].join('、')} 要求为 ${miss.map((h) => h.code).join('、')} 备孔，请确认螺套是否由我方提供并安装。`, en: `${[...new Set(miss.map((h) => h.ctx.replace('注', 'Note ')))].join(' and ')} ${new Set(miss.map((h) => h.ctx)).size > 1 ? 'call' : 'calls'} for preparing holes for ${miss.map((h) => h.code).join(' and ')} inserts${miss[0].via ? ' per ' + miss[0].via : ''}. Please confirm whether the inserts are to be supplied and installed by us.` } : null });
    }
    // R13 公差口径
    {
      const bt = df.blockTol, u = sf.uncertainty;
      const parts = [];
      if (u) parts.push(`STEP 里的 ${u.mm < 0.001 ? u.mm.toExponential(1) : fmt(u.mm, 4).replace(/0+$/, '')} mm 是建模/交换精度（${u.desc || 'uncertainty'}），不是制造公差`);
      if (bt) parts.push(`图纸注 ${bt.note}：未注尺寸按两位小数处理，相对 3D 数模 ±${bt.v} ${bt.unit === 'in' ? 'in' : 'mm'}（±${fmt(bt.unit === 'in' ? bt.v * MM : bt.v, 2)} mm）`);
      const gt = ['tol1', 'tol2', 'tol3'].filter((k) => df[k]).map((k) => `${df[k].key} ±${df[k].v}`);
      if (gt.length) parts.push(`一般公差 ${gt.join('，')}${df.tolAng ? '，角度 ' + df.tolAng.v : ''}`);
      add({ id: 'R13', topic: '公差口径', status: 'info', msg: parts.length ? parts.join('；') + '。' : '没识别到公差说明。',
        vals: [{ s: '图纸注释', v: bt ? `±${bt.v} ${bt.unit}` : null, ref: bt ? { kind: 'pdf', boxes: bt.boxes } : null }, { s: '数模', v: u ? `${u.v} (${sv('unit')})` : null, ref: u ? { kind: 'step', ref: u.ref } : null }] });
    }
    // R14 数模受控状态
    {
      const s = sv('status');
      const ctrl = !!df.blockTol;
      let status = 'ok', msg;
      if (!S) { status = 'gap'; msg = '还没有数模文件。'; }
      else if (!s) { status = ctrl ? 'check' : 'info'; msg = '数模里没有审批状态。'; }
      else if (/^(approved|released)$/i.test(s)) msg = `数模审批状态 ${s}。`;
      else { status = ctrl ? 'check' : 'info'; msg = `数模审批状态是 ${s}${df.stamp ? `，而图纸已 ${df.stamp.v}` : ''}。CATIA 等软件导出常带这个默认值，但`; msg += ctrl ? `图纸注 ${df.blockTol.note} 把数模当作未注尺寸的依据，数模必须是受控发布版。` : '图纸没有把数模当作依据，影响较小。'; }
      if (S && (!s || !/^(approved|released)$/i.test(s)) && !ctrl) status = 'info';
      add({ id: 'R14', topic: '数模受控状态', status, msg, vals: [{ s: '数模', v: s, ref: st('status') }, { s: '图纸发布戳', v: df.stamp ? df.stamp.raw : null, ref: df.stamp ? { kind: 'pdf', boxes: df.stamp.boxes } : null }],
        ask: status === 'check' && S ? { to: '客户', zh: `图纸注 ${df.blockTol ? df.blockTol.note : ''} 规定未注尺寸以 3D 数模为准，但收到的 STEP 审批状态为 ${s || '空'}，请确认这份 STEP 就是 ${dv('rev') || ''} 版受控发布数模。`, en: `Note ${df.blockTol ? df.blockTol.note : ''} controls undimensioned features to the 3D math data, but the STEP file we received carries approval status "${s || 'none'}". Please confirm it is the released Rev ${dv('rev') || ''} dataset.` } : null });
    }
    // R15 几何统计
    if (S) {
      const s = S.stats, bt = s.byType;
      const cylF = bt.CYLINDRICAL_SURFACE || 0;
      add({ id: 'R15', topic: '几何统计', status: 'info',
        msg: `${s.faces} 个面，其中圆柱面 ${cylF} 个、平面 ${bt.PLANE || 0} 个${bt.B_SPLINE_SURFACE_WITH_KNOTS ? `、B 样条面 ${bt.B_SPLINE_SURFACE_WITH_KNOTS} 个` : ''}；按直径归并后 ${S.cyl.length} 种。孔壁、圆角、凸台都会产生圆柱面，圆柱面数不等于孔数。${s.pmi ? ` 数模带 ${s.pmi} 条 PMI 标注。` : ' 数模不带 PMI（尺寸公差只在 PDF 上）。'}`, vals: [] });
    }
    // R16 报价表字段
    if (Q && Q.ok) {
      const need = { pn: '产品号', rev: '版本', dwg: '图纸号', matl: '材料', finish: '表面处理', netw: '成品净重', L: '毛坯长', W: '毛坯宽', T: '毛坯厚' };
      const empty = Object.entries(need).filter(([k]) => Q.cols[k] != null && (qv(k) == null || qv(k) === '')).map(([k, n]) => `${n}（${qf[k].cell}）`);
      add({ id: 'R16', topic: '报价表字段', status: empty.length ? 'gap' : 'ok', msg: empty.length ? `报价表第 ${Q.row} 行这些字段是空的：${empty.join('、')}。录 ERP 前要补上。` : `报价表第 ${Q.row} 行关键字段齐全。`, vals: [] });
    }
    // R17 时间线
    {
      const rd = df.revLatest && df.revLatest.date;
      const sd = (sv('stamp') || '').slice(0, 10) || sv('date');
      let status = 'ok', msg;
      if (!rd || !sd) { status = 'info'; msg = '日期信息不全，跳过。'; }
      else if (sd < rd) { status = 'check'; msg = `数模导出于 ${sd}，早于图纸 ${df.revLatest.v} 版修订日期 ${rd}，数模可能是旧版导出的。`; }
      else msg = `图纸 ${df.revLatest.v} 版修订日期 ${rd}${D.meta.modified ? `，PDF 最后修改 ${D.meta.modified}` : ''}；数模导出 ${sd}，晚于修订日期。`;
      add({ id: 'R17', topic: '时间线', status, msg, vals: [{ s: '图纸修订', v: rd, ref: pdf('revLatest') }, { s: '数模导出', v: sd, ref: { kind: 'step' } }] });
    }
    return out;
  }
  function hard_(vals, pn) { return vals.filter((v) => v[1] && alnum(v[1]) !== alnum(pn)).map((v) => `${v[0]} ${v[1]}`).join('，'); }

  /* ============================ 输出 ============================ */
  function erp(D, S, Q) {
    const df = (D && D.fields) || {}, sf = (S && S.fields) || {}, qf = (Q && Q.ok && Q.fields) || {};
    const m = df.material ? df.material.parsed : {};
    const w = df.weight;
    const kg = w && w.unit ? w.v * (w.unit === 'lb' ? LB : w.unit === 'g' ? 0.001 : 1) : null;
    const rows = [
      ['图号', df.pn && df.pn.v, '图纸标题栏'], ['版本', (df.rev || df.revLatest || {}).v, '图纸标题栏/修订栏'], ['名称', df.title && df.title.v, '图纸标题栏'],
      ['客户 CAGE', df.cage && df.cage.v, '图纸标题栏'], ['图幅/比例', [df.size && df.size.v, df.scale && df.scale.v].filter(Boolean).join(' / '), '图纸标题栏'],
      ['尺寸单位', df.unit && (df.unit.v === 'in' ? '英寸' : '毫米'), '图纸'], ['材料牌号', m.alloy, '图纸注释'], ['材料状态', (m.tempers || []).join('/'), '图纸注释'],
      ['材料标准', (m.specs || []).join('、'), '图纸注释'], ['表面处理代号', df.finish && df.finish.v, '图纸明细栏'], ['计算重量(kg)', kg ? kg.toFixed(4) : null, '图纸（换算）'],
      ['一般公差', ['tol1', 'tol2', 'tol3'].filter((k) => df[k]).map((k) => `${df[k].key} ±${df[k].v}`).join('  '), '图纸'],
      ['粗糙度', df.rough && `${df.rough.v}${df.unit && df.unit.v === 'in' ? ' µin' : ' µm'}`, '图纸'],
      ['关键公差尺寸数', D && D.dims ? String(D.dims.length) : null, '图纸'], ['标准件', (D && D.hardware || []).map((h) => h.code).join('、'), '图纸注释'],
      ['引用规范', (D && D.specs || []).map((s) => s.code).join('、'), '图纸'],
      ['零件外形(mm)', S && S.sizeSorted ? S.sizeSorted.map((x) => x.toFixed(1)).join('×') : null, '数模'],
      ['数模版本/状态', sf.rev ? `${sf.rev.v || '无'} / ${sf.status ? sf.status.v : '无'}` : null, '数模'],
      ['年用量 / 起订量', qf.annual ? `${qf.annual.v ?? ''} / ${qf.moq ? qf.moq.v ?? '' : ''}` : null, '报价表'],
      ['毛坯(mm)', qf.L ? [qf.L.v, qf.W && qf.W.v, qf.T && qf.T.v].join('×') : null, '报价表'],
    ];
    return rows.map(([k, v, s]) => ({ k, v: v == null || v === '' ? null : String(v), s }));
  }

  function summarize(findings) {
    const c = { conflict: 0, check: 0, gap: 0, info: 0, ok: 0 };
    findings.forEach((f) => c[f.status]++);
    return c;
  }

  return { VERSION, STATUS, pdfItems, buildLines, parseDrawing, parseStep, parseQuote, parseMaterial, check, erp, summarize, colName };
});
