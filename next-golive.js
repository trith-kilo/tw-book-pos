/* next-golive.js — 模組2 真營運上線：移除示範資料、真庫存匯入檢查、營運模式切換
   作者: 🐧QQ團 hy4flash-free 產出 blockersOf/canGoLive（其餘多次回空：推理吃滿 helper 256 tokens 上限，
   credit 皆 0）；其餘邏輯與自測由 PM（三多利執行 subagent）組裝。待 PM 整合進 admin.html，勿直接改四頁。
   ⚠️ 整合必做（否則功能不成立）:
   1) index/admin 載入時合併 defaultProducts（含 3 件示範品）→ 合併後若
      settings.demoDataRemoved===true 或 mode==='production'，必須濾掉 DEMO_CODES，否則刪了又長回來。
   2) 後台「匯出備份」成功後呼叫 NextGoLive.markBackupDone(localStorage)，否則備份檢查永遠不過。
   3) 真庫存匯入 UI 呼叫 parseStockCsv + importRealStock（先 dryRun 預覽、確認後套用）。
   資料仍在 localStorage 單機；production 只是本機營運旗標＋上線門檻，不是伺服器端控管。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextGoLive = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
var KEYS = {
  catalog: 'twBookPosCatalogV1', suppliers: 'twBookPosSuppliersV1',
  settings: 'twBookPosSettingsV1', mode: 'twBookPosOperationModeV1',
  sales: 'twBookPosSalesV1', shopOrders: 'twBookPosShopOrdersV1'
};
/* 四頁 defaultProducts 中的示範品（24 本知識達書是真書目、庫存 10 是假設值，不在此列） */
var DEMO_CODES = ['9789572899007', '9770317847001+12', '4711234567899'];
var DEMO_TITLES = { '9789572899007': 'python程式設計', '9770317847001+12': '程式雜誌', '4711234567899': '示範商品' };

function load(storage, key, fallback) {
  try { var v = JSON.parse(storage.getItem(key) || 'null'); return v == null ? fallback : v; }
  catch (_) { return fallback; }
}
function save(storage, key, value) { storage.setItem(key, JSON.stringify(value)); }
function readState(storage) {
  return {
    catalog: load(storage, KEYS.catalog, {}),
    suppliers: load(storage, KEYS.suppliers, []),
    settings: load(storage, KEYS.settings, {})
  };
}

/* --- hy4flash-free 產出（原樣） --- */
function blockersOf(items){return items.filter(item=>item.required&&!item.ok).map(item=>item.id)}
function canGoLive(items){return blockersOf(items).length===0}

/* --- PM 組裝 --- */
function buildChecklist(state, now, opts) {
  opts = opts || {};
  var maxAgeDays = opts.backupMaxAgeDays == null ? 7 : opts.backupMaxAgeDays;
  var catalog = (state && state.catalog) || {};
  var suppliers = Array.isArray(state && state.suppliers) ? state.suppliers : [];
  var settings = (state && state.settings) || {};
  var items = Object.values(catalog);
  var unverified = items.filter(function (p) { return !p || p.stockVerified !== true; }).length;
  var badPrice = items.filter(function (p) { return !p || !(Number(p.price) > 0); }).length;
  var supOk = suppliers.some(function (s) { return s && s.name && (s.phone || s.email); });
  var bak = settings.lastBackupAt ? Date.parse(settings.lastBackupAt) : NaN;
  var bakOk = isFinite(bak) && bak <= now && (now - bak) <= maxAgeDays * 864e5;
  var demoPresent = DEMO_CODES.filter(function (c) { return Object.prototype.hasOwnProperty.call(catalog, c); });
  return [
    { id: 'catalog', label: '書目非空', required: true, ok: items.length > 0,
      detail: items.length + ' 件商品' },
    { id: 'demo', label: '示範資料已移除', required: true,
      ok: settings.demoDataRemoved === true && demoPresent.length === 0,
      detail: demoPresent.length ? '仍有示範品: ' + demoPresent.join(', ') :
        (settings.demoDataRemoved === true ? '已移除' : '尚未執行移除示範資料') },
    { id: 'stock', label: '真庫存已確認', required: true,
      ok: items.length > 0 && (unverified === 0 || !!settings.stockConfirmedAt),
      detail: unverified === 0 ? '全部已驗證' : unverified + '/' + items.length + ' 件未驗證（預設庫存 10 為假設值，須匯入真庫存或全數確認）' },
    { id: 'suppliers', label: '供應商已建檔', required: true, ok: supOk,
      detail: suppliers.length + ' 家' + (supOk ? '' : '（至少 1 家需名稱＋電話或 email）') },
    { id: 'backup', label: '近期備份', required: true, ok: bakOk,
      detail: settings.lastBackupAt ? '上次備份 ' + settings.lastBackupAt + '（須 ' + maxAgeDays + ' 天內）' : '尚未備份' },
    { id: 'price', label: '售價皆大於 0', required: false, ok: badPrice === 0,
      detail: badPrice ? badPrice + ' 件售價異常' : '正常' },
    { id: 'password', label: '後台密碼已設定', required: false, ok: !!settings.adminPasswordHash,
      detail: settings.adminPasswordHash ? '已設定' : '未設定（建議上線前設定）' }
  ];
}
function checklistFromStorage(storage, now, opts) {
  return buildChecklist(readState(storage), now == null ? Date.now() : now, opts);
}

function getMode(storage) {
  var m = load(storage, KEYS.mode, null);
  return (m && (m.mode === 'production' || m.mode === 'demo')) ? m.mode : 'demo';
}
/* production 前檢查庫存/供應商/備份等 required 項；force=true 可強制（紀錄 blockers 供稽核） */
function setMode(storage, mode, opts) {
  opts = opts || {};
  if (mode !== 'demo' && mode !== 'production') return { ok: false, error: '模式須為 demo 或 production' };
  var now = opts.now == null ? Date.now() : opts.now;
  var checklist = checklistFromStorage(storage, now, opts);
  var blockers = blockersOf(checklist);
  if (mode === 'production' && blockers.length && !opts.force) {
    return { ok: false, mode: getMode(storage), error: '上線檢查未通過: ' + blockers.join(', '), blockers: blockers, checklist: checklist };
  }
  var rec = { mode: mode, switchedAt: new Date(now).toISOString() };
  if (mode === 'production' && blockers.length) { rec.forced = true; rec.blockers = blockers; }
  save(storage, KEYS.mode, rec);
  var settings = load(storage, KEYS.settings, {});
  settings.operationMode = mode;
  save(storage, KEYS.settings, settings);
  return { ok: true, mode: mode, forced: !!rec.forced, blockers: blockers, checklist: checklist };
}

function countDemoData(storage) {
  var catalog = load(storage, KEYS.catalog, {});
  var present = DEMO_CODES.filter(function (c) { return Object.prototype.hasOwnProperty.call(catalog, c); });
  return { present: present, count: present.length,
    titles: present.map(function (c) { return (catalog[c] && catalog[c].title) || DEMO_TITLES[c]; }) };
}
function demoReferences(storage) {
  function countIn(key) {
    var arr = load(storage, key, []);
    if (!Array.isArray(arr)) return 0;
    return arr.filter(function (rec) {
      var lines = (rec && (rec.items || rec.lines)) || [];
      return Array.isArray(lines) && lines.some(function (l) { return DEMO_CODES.indexOf(l && (l.barcode || l.id)) >= 0; });
    }).length;
  }
  return { sales: countIn(KEYS.sales), shopOrders: countIn(KEYS.shopOrders) };
}
/* 移除示範資料開關：刪 catalog 示範品＋設 demoDataRemoved 旗標（頁面合併 defaults 時據此濾除）。
   銷售/訂單歷史不刪，只回報引用筆數。dryRun 只預覽。 */
function removeDemoData(storage, opts) {
  opts = opts || {};
  var before = countDemoData(storage);
  var refs = demoReferences(storage);
  if (opts.dryRun) return { ok: true, dryRun: true, wouldRemove: before.present, titles: before.titles, references: refs };
  var catalog = load(storage, KEYS.catalog, {});
  before.present.forEach(function (c) { delete catalog[c]; });
  save(storage, KEYS.catalog, catalog);
  var settings = load(storage, KEYS.settings, {});
  settings.demoDataRemoved = true;
  settings.demoRemovedAt = new Date(opts.now == null ? Date.now() : opts.now).toISOString();
  save(storage, KEYS.settings, settings);
  return { ok: true, removed: before.present, titles: before.titles, references: refs };
}
/* 開關切回（demo 模式想還原示範品時清旗標，頁面重載會再合併 defaults） */
function setDemoRemoved(storage, removed) {
  var settings = load(storage, KEYS.settings, {});
  settings.demoDataRemoved = !!removed;
  if (!removed) delete settings.demoRemovedAt;
  save(storage, KEYS.settings, settings);
  return { ok: true, demoDataRemoved: !!removed };
}

function markBackupDone(storage, now) {
  var settings = load(storage, KEYS.settings, {});
  settings.lastBackupAt = new Date(now == null ? Date.now() : now).toISOString();
  save(storage, KEYS.settings, settings);
  return { ok: true, lastBackupAt: settings.lastBackupAt };
}
function confirmAllStock(storage, now) {
  var catalog = load(storage, KEYS.catalog, {});
  var at = new Date(now == null ? Date.now() : now).toISOString();
  Object.values(catalog).forEach(function (p) { if (p) { p.stockVerified = true; p.stockVerifiedAt = at; } });
  save(storage, KEYS.catalog, catalog);
  var settings = load(storage, KEYS.settings, {});
  settings.stockConfirmedAt = at;
  save(storage, KEYS.settings, settings);
  return { ok: true, count: Object.keys(catalog).length, stockConfirmedAt: at };
}

/* 真庫存匯入：CSV（header: barcode,stock[,price,cost,location,title] 或 條碼,庫存,售價,成本,倉位,書名） */
var HEADER_MAP = { barcode: 'barcode', '條碼': 'barcode', isbn: 'barcode', stock: 'stock', '庫存': 'stock',
  price: 'price', '售價': 'price', cost: 'cost', '成本': 'cost', location: 'location', '倉位': 'location',
  title: 'title', '書名': 'title' };
function splitCsvLine(line) {
  var out = [], cur = '', q = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
function parseStockCsv(text) {
  var lines = String(text || '').split(/\r?\n/).filter(function (l) { return l.trim(); });
  if (!lines.length) return { rows: [], errors: ['CSV 為空'] };
  var head = splitCsvLine(lines[0]).map(function (h) { return HEADER_MAP[h.toLowerCase()] || HEADER_MAP[h] || null; });
  if (head.indexOf('barcode') < 0 || head.indexOf('stock') < 0) {
    return { rows: [], errors: ['表頭須含 barcode/條碼 與 stock/庫存，收到: ' + lines[0]] };
  }
  var rows = [], errors = [];
  for (var i = 1; i < lines.length; i++) {
    var cells = splitCsvLine(lines[i]), row = {};
    head.forEach(function (k, j) { if (k) row[k] = cells[j]; });
    if (!row.barcode) { errors.push('第 ' + (i + 1) + ' 行缺條碼'); continue; }
    rows.push(row);
  }
  return { rows: rows, errors: errors };
}
/* 全有全無：任一列錯誤即不套用。未知條碼預設擋下；createMissing 且有 title+price 才建新品。 */
function importRealStock(storage, rows, opts) {
  opts = opts || {};
  if (!Array.isArray(rows) || !rows.length) return { ok: false, applied: 0, errors: ['無匯入列'] };
  var catalog = load(storage, KEYS.catalog, {});
  var errors = [], seen = {}, plan = [];
  rows.forEach(function (r, i) {
    var code = String((r && r.barcode) || '').trim();
    var label = '第 ' + (i + 1) + ' 列 ' + (code || '(無條碼)');
    if (!code) { errors.push(label + ': 缺條碼'); return; }
    if (seen[code]) { errors.push(label + ': 條碼重複'); return; }
    seen[code] = true;
    var stock = Number(r.stock);
    if (!Number.isInteger(stock) || stock < 0) { errors.push(label + ': 庫存須為非負整數，收到 ' + r.stock); return; }
    var exists = Object.prototype.hasOwnProperty.call(catalog, code);
    if (!exists && !(opts.createMissing && r.title && Number(r.price) > 0)) {
      errors.push(label + ': 書目不存在（建新品需 createMissing＋書名＋售價）'); return;
    }
    ['price', 'cost'].forEach(function (k) {
      if (r[k] != null && r[k] !== '' && !(Number(r[k]) >= 0)) errors.push(label + ': ' + k + ' 須為非負數');
    });
    plan.push({ code: code, stock: stock, isNew: !exists,
      from: exists ? catalog[code].stock : null, row: r });
  });
  if (errors.length) return { ok: false, applied: 0, errors: errors, plan: plan };
  if (opts.dryRun) return { ok: true, dryRun: true, applied: 0, plan: plan.map(stripRow) };
  var at = new Date(opts.now == null ? Date.now() : opts.now).toISOString();
  plan.forEach(function (p) {
    var item = catalog[p.code] || { id: p.code, title: p.row.title, type: 'book' };
    item.stock = p.stock;
    item.stockVerified = true;
    item.stockVerifiedAt = at;
    if (p.row.price != null && p.row.price !== '') item.price = Number(p.row.price);
    if (p.row.cost != null && p.row.cost !== '') item.cost = Number(p.row.cost);
    if (p.row.location) item.location = String(p.row.location);
    catalog[p.code] = item;
  });
  save(storage, KEYS.catalog, catalog);
  return { ok: true, applied: plan.length, plan: plan.map(stripRow) };
  function stripRow(p) { return { code: p.code, from: p.from, to: p.stock, isNew: p.isNew }; }
}

return { KEYS: KEYS, DEMO_CODES: DEMO_CODES, DEMO_TITLES: DEMO_TITLES,
  readState: readState, buildChecklist: buildChecklist, checklistFromStorage: checklistFromStorage,
  blockersOf: blockersOf, canGoLive: canGoLive, getMode: getMode, setMode: setMode,
  countDemoData: countDemoData, removeDemoData: removeDemoData, setDemoRemoved: setDemoRemoved,
  markBackupDone: markBackupDone, confirmAllStock: confirmAllStock,
  parseStockCsv: parseStockCsv, importRealStock: importRealStock };
});

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const G = module.exports;
  const fake = () => { const m = new Map(); return {
    getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k), _m: m }; };
  const now = Date.parse('2026-12-18T10:00:00+08:00');
  const st = fake();
  const catalog = {
    '9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: 10, type: 'book' },
    '9786269316113': { id: '9786269316113', title: '民法概要學霸筆記書', price: 580, stock: 10, type: 'book' },
    '4711234567899': { id: '4711234567899', title: '示範商品', price: 120, stock: 20, type: 'product' }
  };
  st.setItem(G.KEYS.catalog, JSON.stringify(catalog));
  st.setItem(G.KEYS.sales, JSON.stringify([{ id: 'S1', items: [{ barcode: '4711234567899', qty: 1 }] }]));

  // 初始：demo/stock/suppliers/backup 四 blocker，production 被擋
  let items = G.checklistFromStorage(st, now);
  assert.deepStrictEqual(G.blockersOf(items).sort(), ['backup', 'demo', 'stock', 'suppliers']);
  assert.strictEqual(G.canGoLive(items), false);
  assert.strictEqual(G.getMode(st), 'demo');
  const blocked = G.setMode(st, 'production', { now });
  assert.strictEqual(blocked.ok, false); assert.strictEqual(G.getMode(st), 'demo', '被擋不得切換');
  assert.strictEqual(G.setMode(st, 'prod', { now }).ok, false, '非法模式擋下');

  // 移除示範：dryRun 不寫、真移除刪品＋旗標、銷售引用只回報不刪
  const dry = G.removeDemoData(st, { dryRun: true });
  assert.deepStrictEqual(dry.wouldRemove, ['4711234567899']);
  assert.strictEqual(G.countDemoData(st).count, 1, 'dryRun 不得刪除');
  const rm = G.removeDemoData(st, { now });
  assert.deepStrictEqual(rm.removed, ['4711234567899']);
  assert.strictEqual(rm.references.sales, 1);
  assert.strictEqual(G.countDemoData(st).count, 0);
  assert.strictEqual(JSON.parse(st.getItem(G.KEYS.sales)).length, 1, '銷售歷史不刪');

  // 真庫存匯入：錯誤全有全無 / dryRun / 套用標 verified
  const bad = G.importRealStock(st, [{ barcode: '9786269316106', stock: 7 }, { barcode: '999', stock: 1 }], { now });
  assert.strictEqual(bad.ok, false); assert.strictEqual(bad.applied, 0);
  assert.strictEqual(JSON.parse(st.getItem(G.KEYS.catalog))['9786269316106'].stock, 10, '有錯不得部分套用');
  assert.strictEqual(G.importRealStock(st, [{ barcode: '9786269316106', stock: -1 }]).ok, false);
  assert.strictEqual(G.importRealStock(st, [{ barcode: '9786269316106', stock: 1 }, { barcode: '9786269316106', stock: 2 }]).ok, false, '重複條碼擋下');
  const csv = G.parseStockCsv('條碼,庫存,成本,倉位\n9786269316106,7,420,A1\n9786269316113,0,,\n');
  assert.deepStrictEqual(csv.errors, []); assert.strictEqual(csv.rows.length, 2);
  assert.strictEqual(G.parseStockCsv('foo,bar\n1,2').errors.length, 1, '表頭錯誤擋下');
  const preview = G.importRealStock(st, csv.rows, { dryRun: true, now });
  assert.strictEqual(preview.ok, true); assert.deepStrictEqual(preview.plan[0], { code: '9786269316106', from: 10, to: 7, isNew: false });
  assert.strictEqual(JSON.parse(st.getItem(G.KEYS.catalog))['9786269316106'].stock, 10, 'dryRun 不寫入');
  const applied = G.importRealStock(st, csv.rows, { now });
  assert.strictEqual(applied.applied, 2);
  const after = JSON.parse(st.getItem(G.KEYS.catalog));
  assert.strictEqual(after['9786269316106'].stock, 7);
  assert.strictEqual(after['9786269316106'].stockVerified, true);
  assert.strictEqual(after['9786269316106'].cost, 420);
  assert.strictEqual(after['9786269316113'].stock, 0);

  // 供應商＋備份補齊後可上線；備份過期又擋
  st.setItem(G.KEYS.suppliers, JSON.stringify([{ id: 'SUP1', name: '知識達文化', phone: '02-0000-0000' }]));
  items = G.checklistFromStorage(st, now);
  assert.deepStrictEqual(G.blockersOf(items), ['backup']);
  G.markBackupDone(st, now - 8 * 864e5);
  assert.deepStrictEqual(G.blockersOf(G.checklistFromStorage(st, now)), ['backup'], '8 天前備份過期');
  G.markBackupDone(st, now);
  items = G.checklistFromStorage(st, now);
  assert.strictEqual(G.canGoLive(items), true);
  const go = G.setMode(st, 'production', { now });
  assert.strictEqual(go.ok, true); assert.strictEqual(G.getMode(st), 'production');
  assert.strictEqual(JSON.parse(st.getItem(G.KEYS.settings)).operationMode, 'production');
  assert.strictEqual(G.setMode(st, 'demo', { now }).ok, true, '切回 demo 不受檢查擋');
  // force 強制上線留稽核紀錄
  const st2 = fake(); st2.setItem(G.KEYS.catalog, JSON.stringify(catalog));
  const forced = G.setMode(st2, 'production', { now, force: true });
  assert.strictEqual(forced.ok, true); assert.strictEqual(forced.forced, true);
  assert.ok(forced.blockers.includes('demo'));
  assert.strictEqual(JSON.parse(st2.getItem(G.KEYS.mode)).forced, true);
  // confirmAllStock 替代路徑
  const st3 = fake(); st3.setItem(G.KEYS.catalog, JSON.stringify(catalog));
  G.removeDemoData(st3, { now }); G.confirmAllStock(st3, now);
  assert.ok(!G.blockersOf(G.checklistFromStorage(st3, now)).includes('stock'));
  console.log('next-golive self-test PASS (checklist blockers, production gate/force/demo-back, demo remove dryRun+refs-kept, stock import csv/all-or-nothing/dryRun/verified, backup expiry, confirmAllStock)');
}
