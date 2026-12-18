/* next-golive-final.js — 任務1 真營運上線（最終檢查版）
   作者: 🐧QQ團 hy4flash-free 產出 isDemoItem（credit 0）；deepseek-v4.1-flash (dpsV4.1 F)
   產出 diffStock 核心（credit 0）；hy4flash-free 首呼叫回空（256 tokens 推理吃滿）。
   其餘邏輯/自測由 PM 組裝。只用 free 模型。
   軍師原則: 先備份、示範 is_demo 隔離、匯入 diff 確認、無備份不清庫。
   ⚠️ 本模組不真刪資料、不真匯入: 只做檢查/清單/diff 預覽/清除計畫(plan)；
      唯一寫入是營運模式旗標，且需檢查全過 + 輸入確認字串。PM 整合進 admin（本檔不改 admin）。
   資料仍在 localStorage 單機；production 只是本機旗標，不是伺服器端控管。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextGoliveFinal = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
var KEYS = {
  catalog: 'twBookPosCatalogV1', settings: 'twBookPosSettingsV1',
  backupMeta: 'twBookPosBackupMetaV1', mode: 'twBookPosOperationModeV1',
  sales: 'twBookPosSalesV1', shopOrders: 'twBookPosShopOrdersV1'
};
var CONFIRM_TEXT = '正式營運';
/* 已知示範品代碼（與 next-golive.js 一致）；24 本知識達真書不在此列 */
var DEMO_CODES = ['9789572899007', '9770317847001+12', '4711234567899'];

function load(storage, key, fallback) {
  try { var v = JSON.parse(storage.getItem(key) || 'null'); return v == null ? fallback : v; }
  catch (_) { return fallback; }
}
function save(storage, key, value) { storage.setItem(key, JSON.stringify(value)); }

/* --- hy4flash-free 產出（原樣） --- */
function isDemoItem(p){return !!(p&&(p.is_demo||p.isDemo||/示範|demo/i.test(p.title||'')))}

function isDemoEntry(id, p) {
  return DEMO_CODES.indexOf(String(id)) >= 0 || isDemoItem(p) ||
    !!(p && (p.demo === true || p.source === 'demo'));
}
/* 示範資料清單（只列不刪）: catalog 示範品 + 銷售/訂單中引用示範品的筆數 */
function listDemoData(storage) {
  var catalog = load(storage, KEYS.catalog, {});
  var items = Object.keys(catalog).filter(function (id) { return isDemoEntry(id, catalog[id]); })
    .map(function (id) { return { id: id, title: (catalog[id] && catalog[id].title) || '', is_demo: true }; });
  function refs(key) {
    var arr = load(storage, key, []);
    if (!Array.isArray(arr)) return 0;
    return arr.filter(function (rec) {
      var lines = (rec && (rec.items || rec.lines)) || [];
      return Array.isArray(lines) && lines.some(function (l) {
        return l && (DEMO_CODES.indexOf(String(l.barcode || l.id)) >= 0 || l.is_demo === true);
      });
    }).length;
  }
  return { items: items, count: items.length,
    references: { sales: refs(KEYS.sales), shopOrders: refs(KEYS.shopOrders) } };
}

/* 備份存在檢查: settings.lastBackupAt 或 backupMeta 任一，須在 maxAgeDays 內且不晚於現在 */
function backupStatus(storage, now, maxAgeDays) {
  now = now == null ? Date.now() : now;
  maxAgeDays = maxAgeDays == null ? 7 : maxAgeDays;
  var settings = load(storage, KEYS.settings, {});
  var meta = load(storage, KEYS.backupMeta, {});
  var stamps = [settings.lastBackupAt, meta && (meta.lastBackupAt || meta.at || meta.createdAt)]
    .map(function (s) { return s ? Date.parse(s) : NaN; }).filter(isFinite);
  var latest = stamps.length ? Math.max.apply(null, stamps) : NaN;
  var ok = isFinite(latest) && latest <= now && (now - latest) <= maxAgeDays * 864e5;
  return { ok: ok, exists: isFinite(latest),
    lastBackupAt: isFinite(latest) ? new Date(latest).toISOString() : null, maxAgeDays: maxAgeDays };
}

/* --- deepseek-v4.1-flash 產出 diffStock 核心，PM 擴充 missing/invalid（不改原物件） --- */
function diffStock(catalog, rows) {
  catalog = catalog || {}; rows = Array.isArray(rows) ? rows : [];
  var added = [], changed = [], invalid = [], unchanged = 0, seen = {};
  rows.forEach(function (r) {
    var id = r && String(r.id != null ? r.id : (r.barcode != null ? r.barcode : r.isbn || ''));
    var stock = r ? Number(r.stock) : NaN;
    if (!id || !isFinite(stock) || stock < 0 || Math.floor(stock) !== stock) {
      invalid.push({ id: id || null, stock: r && r.stock }); return;
    }
    seen[id] = true;
    var prev = catalog[id];
    if (prev === undefined) added.push(id);
    else if (Number(prev.stock) !== stock) changed.push({ id: id, from: prev.stock, to: stock });
    else unchanged++;
  });
  var missing = Object.keys(catalog).filter(function (id) { return !seen[id]; });
  return { added: added, changed: changed, missing: missing, invalid: invalid, unchanged: unchanged };
}
/* 解析匯入文字: JSON 陣列，或 CSV（表頭 id/isbn/barcode,stock 或無表頭兩欄） */
function parseStockRows(text) {
  text = String(text == null ? '' : text).trim();
  if (!text) return { ok: false, error: '匯入內容空白', rows: [] };
  if (text[0] === '[' || text[0] === '{') {
    try {
      var v = JSON.parse(text);
      var arr = Array.isArray(v) ? v : Object.keys(v).map(function (id) {
        return { id: id, stock: v[id] && v[id].stock };
      });
      return { ok: true, rows: arr };
    } catch (e) { return { ok: false, error: 'JSON 解析失敗: ' + e.message, rows: [] }; }
  }
  var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
  var rows = [], start = 0;
  if (/id|isbn|barcode|條碼/i.test(lines[0])) start = 1;
  for (var i = start; i < lines.length; i++) {
    var parts = lines[i].split(/[,\t;]/).map(function (s) { return s.trim(); });
    if (parts.length >= 2) rows.push({ id: parts[0], stock: Number(parts[1]) });
  }
  return rows.length ? { ok: true, rows: rows } : { ok: false, error: 'CSV 無有效列', rows: [] };
}
/* 真庫存匯入 diff 預覽（只預覽、不寫入）；確認後由 PM/後台既有匯入流程套用 */
function previewImport(storage, textOrRows) {
  var parsed = Array.isArray(textOrRows) ? { ok: true, rows: textOrRows } : parseStockRows(textOrRows);
  if (!parsed.ok) return { ok: false, error: parsed.error, applied: false };
  var catalog = load(storage, KEYS.catalog, {});
  var diff = diffStock(catalog, parsed.rows);
  return { ok: diff.invalid.length === 0, applied: false, diff: diff,
    summary: '新增 ' + diff.added.length + '、變更 ' + diff.changed.length +
      '、未變 ' + diff.unchanged + '、匯入檔未涵蓋 ' + diff.missing.length +
      '、無效 ' + diff.invalid.length + '（僅預覽，未匯入）' };
}

/* 清除示範資料「計畫」: 無近期備份直接拒絕（無備份不清庫）；有備份也只回計畫、不刪 */
function planClearDemo(storage, opts) {
  opts = opts || {};
  var bak = backupStatus(storage, opts.now, opts.backupMaxAgeDays);
  var demo = listDemoData(storage);
  if (!bak.ok) return { ok: false, applied: false, error: '無近期備份，拒絕清除示範資料（先備份）',
    backup: bak, demo: demo };
  return { ok: true, applied: false, backup: bak, demo: demo,
    plan: demo.items.map(function (d) { return '將移除示範品 ' + d.id + ' ' + d.title; }),
    note: '僅計畫未執行；銷售/訂單歷史不刪（引用 sales ' + demo.references.sales +
      ' 筆、shopOrders ' + demo.references.shopOrders + ' 筆）' };
}

/* 上線前檢查清單 */
function checklist(storage, opts) {
  opts = opts || {};
  var now = opts.now == null ? Date.now() : opts.now;
  var catalog = load(storage, KEYS.catalog, {});
  var items = Object.values(catalog);
  var real = items.filter(function (p, i) { return !isDemoEntry(Object.keys(catalog)[i], p); });
  var bak = backupStatus(storage, now, opts.backupMaxAgeDays);
  var demo = listDemoData(storage);
  var unverified = real.filter(function (p) { return !p || p.stockVerified !== true; }).length;
  var settings = load(storage, KEYS.settings, {});
  var list = [
    { id: 'backup', label: '近期備份存在', required: true, ok: bak.ok,
      detail: bak.lastBackupAt ? '上次備份 ' + bak.lastBackupAt : '尚未備份' },
    { id: 'demo', label: '示範資料已隔離/清除', required: true, ok: demo.count === 0,
      detail: demo.count ? '仍有 ' + demo.count + ' 件示範品: ' +
        demo.items.map(function (d) { return d.id; }).join(', ') : '無示範品' },
    { id: 'catalog', label: '真書目非空', required: true, ok: real.length > 0,
      detail: real.length + ' 件真商品' },
    { id: 'stock', label: '真庫存已確認（非預設假設值）', required: true,
      ok: real.length > 0 && (unverified === 0 || !!settings.stockConfirmedAt),
      detail: unverified ? unverified + '/' + real.length + ' 件未驗證，先匯入 diff 預覽確認' : '全部已驗證' },
    { id: 'importDiff', label: '匯入 diff 已預覽確認', required: false,
      ok: !!settings.importDiffConfirmedAt,
      detail: settings.importDiffConfirmedAt || '尚未記錄 diff 確認（previewImport 後由後台標記）' }
  ];
  return { items: list, blockers: list.filter(function (i) { return i.required && !i.ok; })
    .map(function (i) { return i.id; }), backup: bak, demo: demo };
}
function getMode(storage) {
  var m = load(storage, KEYS.mode, null);
  return (m && (m.mode === 'production' || m.mode === 'demo')) ? m.mode : 'demo';
}
/* 營運模式開關: 切 production 需檢查全過 + confirmText === CONFIRM_TEXT；只寫旗標不刪不匯入 */
function switchMode(storage, mode, opts) {
  opts = opts || {};
  if (mode !== 'demo' && mode !== 'production')
    return { ok: false, error: '模式須為 demo 或 production' };
  if (mode === 'production') {
    if (opts.confirmText !== CONFIRM_TEXT)
      return { ok: false, mode: getMode(storage),
        error: '需輸入確認字串「' + CONFIRM_TEXT + '」才可切正式營運' };
    var check = checklist(storage, opts);
    if (check.blockers.length)
      return { ok: false, mode: getMode(storage), blockers: check.blockers,
        error: '上線檢查未通過: ' + check.blockers.join(', ') + '（無備份不清庫、不強制）' };
  }
  var now = opts.now == null ? Date.now() : opts.now;
  save(storage, KEYS.mode, { mode: mode, switchedAt: new Date(now).toISOString() });
  var settings = load(storage, KEYS.settings, {});
  settings.operationMode = mode;
  save(storage, KEYS.settings, settings);
  return { ok: true, mode: mode };
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
  return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function renderChecklistHtml(storage, opts) {
  var c = checklist(storage, opts);
  return '<section class="next-golive-final"><h3>真營運上線檢查</h3><ul>' +
    c.items.map(function (i) {
      return '<li>' + (i.ok ? '✅' : '⛔') + ' ' + esc(i.label) + ' — ' + esc(i.detail) + '</li>';
    }).join('') + '</ul><p>目前模式: ' + esc(getMode(storage)) +
    '；切正式營運需輸入「' + CONFIRM_TEXT + '」且檢查全過。本面板不刪資料、不匯入。</p></section>';
}
function mount(el, storage, opts) {
  if (!el) return { ok: false, error: 'mount 元素不存在' };
  el.innerHTML = renderChecklistHtml(storage || (typeof localStorage !== 'undefined' ? localStorage : null), opts);
  return { ok: true };
}

return { KEYS: KEYS, CONFIRM_TEXT: CONFIRM_TEXT, DEMO_CODES: DEMO_CODES,
  isDemoItem: isDemoItem, isDemoEntry: isDemoEntry, listDemoData: listDemoData,
  backupStatus: backupStatus, diffStock: diffStock, parseStockRows: parseStockRows,
  previewImport: previewImport, planClearDemo: planClearDemo, checklist: checklist,
  getMode: getMode, switchMode: switchMode, renderChecklistHtml: renderChecklistHtml, mount: mount };
});

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const G = module.exports;
  const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); }, _m: m }; };
  const now = Date.parse('2026-12-18T12:00:00+08:00');
  let s = mem();
  s.setItem(G.KEYS.catalog, JSON.stringify({
    '9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', stock: 10 },
    '4711234567899': { id: '4711234567899', title: '示範商品', stock: 5 },
    'x1': { id: 'x1', title: '某書', stock: 3, is_demo: true } }));
  s.setItem(G.KEYS.sales, JSON.stringify([{ items: [{ barcode: '4711234567899' }] }, { items: [] }]));
  // 示範清單: 代碼 + is_demo 都抓到，真書不誤抓
  let demo = G.listDemoData(s);
  assert.strictEqual(demo.count, 2); assert.strictEqual(demo.references.sales, 1);
  // 無備份: 清庫計畫拒絕、切正式營運拒絕（即使確認字串正確）
  assert.strictEqual(G.planClearDemo(s, { now }).ok, false);
  assert.strictEqual(G.switchMode(s, 'production', { now, confirmText: '正式營運' }).ok, false);
  // diff 預覽不寫入
  const before = s.getItem(G.KEYS.catalog);
  let pv = G.previewImport(s, 'id,stock\n9786269316106,7\n9786000000001,2\nbad,-1');
  assert.strictEqual(pv.applied, false); assert.deepStrictEqual(pv.diff.changed, [{ id: '9786269316106', from: 10, to: 7 }]);
  assert.deepStrictEqual(pv.diff.added, ['9786000000001']); assert.strictEqual(pv.diff.invalid.length, 1);
  assert.strictEqual(s.getItem(G.KEYS.catalog), before, '預覽不得改 catalog');
  assert.strictEqual(G.parseStockRows('[{"id":"a","stock":1}]').rows[0].stock, 1);
  // 有備份但仍有示範品: 計畫可出但不刪、模式仍擋
  s.setItem(G.KEYS.settings, JSON.stringify({ lastBackupAt: new Date(now - 864e5).toISOString() }));
  let plan = G.planClearDemo(s, { now });
  assert.strictEqual(plan.ok, true); assert.strictEqual(plan.applied, false);
  assert.strictEqual(s.getItem(G.KEYS.catalog), before, '計畫不得刪資料');
  assert.ok(G.checklist(s, { now }).blockers.includes('demo'));
  // 全過 + 確認字串錯誤仍擋；正確才切
  s.setItem(G.KEYS.catalog, JSON.stringify({
    '9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', stock: 7, stockVerified: true } }));
  assert.strictEqual(G.switchMode(s, 'production', { now, confirmText: 'yes' }).ok, false);
  assert.strictEqual(G.getMode(s), 'demo');
  assert.strictEqual(G.switchMode(s, 'production', { now, confirmText: '正式營運' }).ok, true);
  assert.strictEqual(G.getMode(s), 'production');
  assert.strictEqual(G.switchMode(s, 'demo', { now }).ok, true);
  // 過期備份不算
  s.setItem(G.KEYS.settings, JSON.stringify({ lastBackupAt: new Date(now - 30 * 864e5).toISOString() }));
  assert.strictEqual(G.backupStatus(s, now).ok, false);
  console.log('next-golive-final self-test PASS (demo list, no-backup refusal, diff preview no-write, confirm-text gate, stale backup)');
}
