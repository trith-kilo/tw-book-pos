/* next-golive-drill.js — 任務2 真營運匯入：匯入演練模式＋真資料檢查清單＋示範資料清除驗證
作者: 🐧QQ團 deepseek-v4.1-flash（dpsV4.1 F，free，credit 0）產出 findDuplicateBarcodes；
hy4flash-free 本次回空（推理吃滿 helper 256 tokens 上限，credit 0），其餘邏輯與自測由
PM（三多利執行 subagent）撰寫。待 PM 整合進 admin.html，勿直接改四頁。
設計原則: 本模組全部是純函式——演練只在暫存物件上跑，永遠不讀寫真 localStorage；
真正匯入請走 next-import-wizard.js / next-golive.js，演練通過後再做。
整合方式: admin.html 加 <script src="next-golive-drill.js">，全域 NextGoLiveDrill；
Node 直接 require 亦可，node next-golive-drill.js 跑自測。 */
(function (root, factory) {
if (typeof module === 'object' && module.exports) module.exports = factory();
else root.NextGoLiveDrill = factory();
})(typeof self!== 'undefined'? self: this, function () {
'use strict';

/* 與 next-golive.js 一致的示範品（24 本知識達書是真書目，不在此列） */
var DEMO_CODES = ['9789572899007', '9770317847001+12', '4711234567899'];
var DEMO_TITLES = { '9789572899007': 'python程式設計', '9770317847001+12': '程式雜誌', '4711234567899': '示範商品'};
var KEYS = { catalog: 'twBookPosCatalogV1', suppliers: 'twBookPosSuppliersV1',
customers: 'twBookPosCustomersV1', sales: 'twBookPosSalesV1', shopOrders: 'twBookPosShopOrdersV1'};

/* 範例 CSV（與 templates/ 三個範本同欄位；演練預設用這份，也可傳自己的 CSV 文字） */
var SAMPLE_CSV = {
inventory: 'barcode,title,price,stock,safetyStock,location\n' +
'9786269316106,土地登記實務學霸筆記書,650,10,3,A1\n' +
'9786269316113,民法概要學霸筆記書,580,8,3,A1\n',
suppliers: 'name,contact,phone,email,discountRate\n' +
'範例出版社,王小明,02-12345678,example@example.com,0.7\n',
customers: 'name,contact,phone,email,level,discountRate\n' +
'範例書店,陳小華,0912345678,shop@example.com,批發,0.85\n'
};

function clone(v) { return v == null? v: JSON.parse(JSON.stringify(v));}
function s(v) { return v == null? '': String(v).trim();}
function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);}

/* 簡易 CSV 解析：支援 BOM、引號包覆、引號內逗號與 "" 跳脫、CRLF */
function parseCsv(text) {
var src = String(text == null? '': text).replace(/^﻿/, '');
var rows = [], row = [], field = '', inQ = false, i, c;
for (i = 0; i < src.length; i++) {
c = src[i];
if (inQ) {
if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++;} else inQ = false;}
else field += c;
} else if (c === '"') inQ = true;
else if (c === ',') { row.push(field); field = '';}
else if (c === '\n' || c === '\r') {
if (c === '\r' && src[i + 1] === '\n') i++;
row.push(field); field = '';
if (row.length > 1 || s(row[0])!== '') rows.push(row);
row = [];
} else field += c;
}
row.push(field);
if (row.length > 1 || s(row[0])!== '') rows.push(row);
if (!rows.length) return { headers: [], records: []};
var headers = rows[0].map(s);
var records = rows.slice(1).map(function (r, idx) {
var o = { __row: idx + 2}; /* 試算表列號：表頭是第 1 列 */
headers.forEach(function (h, j) { o[h] = r[j] == null? '': r[j];});
return o;
});
return { headers: headers, records: records};
}

/* 各類必填/格式驗證。回傳 problems 陣列（空=合法） */
function validateRecord(kind, r) {
var p = [];
if (kind === 'inventory') {
if (s(r.barcode).length < 8) p.push('barcode 必填且至少 8 碼');
if (!s(r.title)) p.push('title（書名）必填');
var price = Number(r.price);
if (s(r.price) === '' ||!isFinite(price) || price <= 0) p.push('price（售價）必須是 >0 的數字');
var stock = Number(r.stock);
if (s(r.stock) === '' ||!isFinite(stock) || Math.floor(stock)!== stock) p.push('stock（庫存）必須是整數');
else if (stock < 0) p.push('stock（庫存）不可為負數（負庫存）');
if (s(r.safetyStock)!== '' &&!(Number(r.safetyStock) >= 0)) p.push('safetyStock（安全庫存）必須是 >=0 的數字');
} else if (kind === 'suppliers') {
if (!s(r.name)) p.push('name（供應商名稱）必填');
if (s(r.email) &&!isEmail(s(r.email))) p.push('email 格式不正確');
if (s(r.discountRate)!== '' &&!(Number(r.discountRate) > 0 && Number(r.discountRate) <= 1))
p.push('discountRate（折扣率）必須在 0 與 1 之間（如 0.7）');
} else if (kind === 'customers') {
if (!s(r.name)) p.push('name（客戶名稱）必填');
if (!s(r.phone) &&!s(r.email)) p.push('phone 或 email 至少填一項（聯絡方式必填）');
if (s(r.email) &&!isEmail(s(r.email))) p.push('email 格式不正確');
if (s(r.discountRate)!== '' &&!(Number(r.discountRate) > 0 && Number(r.discountRate) <= 1))
p.push('discountRate（折扣率）必須在 0 與 1 之間（如 0.85）');
} else p.push('未知匯入種類: ' + kind);
return p;
}

/* 匯入演練：在暫存物件上模擬匯入，產驗證報告與錯誤列清單，不寫真 localStorage、
不修改傳入的 existing。kind: inventory|suppliers|customers；
csvText 省略時用 SAMPLE_CSV[kind]；opts.existing 為現有資料（inventory 是條碼物件，
suppliers/customers 是陣列），只用來模擬合併結果與偵測「將覆蓋既有」。 */
function drillImport(kind, csvText, opts) {
opts = opts || {};
var text = csvText == null? SAMPLE_CSV[kind]: csvText;
if (text == null) return { ok: false, kind: kind, error: '未知匯入種類: ' + kind, wroteRealStorage: false};
var parsed = parseCsv(text);
var temp = clone(opts.existing!= null? opts.existing: (kind === 'inventory'? {}: []));
var errors = [], warnings = [], okRows = [], seen = {};
parsed.records.forEach(function (r) {
var problems = validateRecord(kind, r);
var key = kind === 'inventory'? s(r.barcode): s(r.name);
if (key) {
if (seen[key]) problems.push((kind === 'inventory'? '重複條碼': '重複名稱') + ': ' + key + '（與第 ' + seen[key] + ' 列重複）');
else seen[key] = r.__row;
}
if (problems.length) { errors.push({ row: r.__row, key: key, problems: problems}); return;}
okRows.push(r.__row);
/* 模擬合併到暫存物件 */
if (kind === 'inventory') {
if (Object.prototype.hasOwnProperty.call(temp, key))
warnings.push('第 ' + r.__row + ' 列條碼 ' + key + ' 已存在，正式匯入將覆蓋既有商品');
temp[key] = { id: key, title: s(r.title), price: Number(r.price), stock: Number(r.stock),
safetyStock: s(r.safetyStock) === ''? 0: Number(r.safetyStock), location: s(r.location)};
} else {
var rec = clone(r); delete rec.__row;
var at = -1;
temp.forEach(function (x, i) { if (s(x && x.name) === key) at = i;});
if (at >= 0) { warnings.push('第 ' + r.__row + ' 列「' + key + '」已存在，正式匯入將覆蓋'); temp[at] = rec;}
else temp.push(rec);
}
});
var report = {
ok: errors.length === 0, kind: kind, headers: parsed.headers,
totalRows: parsed.records.length, okCount: okRows.length, errorCount: errors.length,
errors: errors, warnings: warnings,
previewCount: kind === 'inventory'? Object.keys(temp).length: temp.length,
preview: temp, wroteRealStorage: false
};
report.reportText = formatDrillReport(report);
return report;
}

function formatDrillReport(r) {
var lines = ['[匯入演練報告] 種類: ' + r.kind + '（暫存演練，未寫入真資料）',
'總列數 ' + r.totalRows + '，合法 ' + r.okCount + '，錯誤 ' + r.errorCount +
'，模擬合併後共 ' + r.previewCount + ' 筆'];
r.errors.forEach(function (e) { lines.push('✗ 第 ' + e.row + ' 列' + (e.key? '（' + e.key + '）': '') + ': ' + e.problems.join('；'));});
r.warnings.forEach(function (w) { lines.push('⚠ ' + w);});
lines.push(r.ok? '✓ 演練通過，可進行正式匯入': '✗ 演練未通過，請修正錯誤列後重新演練，不要直接正式匯入');
return lines.join('\n');
}

/* 🐧QQ團 dpsV4.1 F 產出（PM 僅補 null 防護）: 條碼 key 與 id 不一致、多 key 同 id */
function findDuplicateBarcodes(catalog) {
var out = [], seen = {}, k, id;
for (k in catalog) {
if (!Object.prototype.hasOwnProperty.call(catalog, k)) continue;
id = catalog[k] && catalog[k].id;
if (String(id)!== k) out.push('條碼' + k + '與id' + id + '不一致');
if (Object.prototype.hasOwnProperty.call(seen, id)) out.push('id' + id + '被多個條碼重複使用：' + seen[id] + '、' + k);
else seen[id] = k;
}
return out;
}

function asList(v) { return Array.isArray(v)? v: (v && typeof v === 'object'? Object.keys(v).map(function (k) { return v[k];}): []);}

/* 真資料檢查清單：state = {catalog, suppliers, customers, sales}
回傳 {ready, blockers:[id], items:[{id,label,ok,detail,problems}]} */
function checkRealData(state) {
state = state || {};
var catalog = state.catalog || {};
var codes = Object.keys(catalog);
var suppliers = asList(state.suppliers), customers = asList(state.customers);
var items = [];

var reqProblems = [], negProblems = [];
codes.forEach(function (code) {
var it = catalog[code] || {};
if (!s(it.title)) reqProblems.push(code + ' 缺書名/名稱');
if (!(Number(it.price) > 0)) reqProblems.push(code + ' 售價未填或 <=0');
if (it.stock == null || it.stock === '' ||!isFinite(Number(it.stock))) reqProblems.push(code + ' 庫存未填');
else if (Number(it.stock) < 0) negProblems.push(code + '（' + s(it.title) + '）庫存 ' + it.stock);
});
items.push({ id: 'inventory-required', label: '庫存必填完整（書名/售價/庫存）',
ok: codes.length > 0 && reqProblems.length === 0,
detail: codes.length === 0? '商品清單是空的': (reqProblems.length? reqProblems.length + ' 項缺漏': codes.length + ' 件商品必填齊全'),
problems: reqProblems});
items.push({ id: 'negative-stock', label: '無負庫存', ok: negProblems.length === 0,
detail: negProblems.length? negProblems.length + ' 件負庫存': '無負庫存', problems: negProblems});

var dupProblems = findDuplicateBarcodes(catalog);
items.push({ id: 'duplicate-barcode', label: '無重複/不一致條碼', ok: dupProblems.length === 0,
detail: dupProblems.length? dupProblems.length + ' 項條碼問題': '條碼唯一且與 id 一致', problems: dupProblems});

var supProblems = [];
suppliers.forEach(function (x, i) {
if (!s(x && x.name)) supProblems.push('第 ' + (i + 1) + ' 家供應商缺名稱');
if (x && s(x.email) &&!isEmail(s(x.email))) supProblems.push(s(x.name) + ' email 格式不正確');
});
items.push({ id: 'suppliers-required', label: '供應商必填完整（至少 1 家、名稱必填）',
ok: suppliers.length > 0 && supProblems.length === 0,
detail: suppliers.length === 0? '尚無供應商': suppliers.length + ' 家供應商', problems: supProblems});

var cusProblems = [];
customers.forEach(function (x, i) {
if (!s(x && x.name)) cusProblems.push('第 ' + (i + 1) + ' 位客戶缺名稱');
else if (!s(x.phone) &&!s(x.email)) cusProblems.push(s(x.name) + ' 缺聯絡方式（phone/email）');
});
items.push({ id: 'customers-required', label: '客戶必填完整（名稱＋聯絡方式）',
ok: cusProblems.length === 0,
detail: customers.length === 0? '尚無客戶（可營運後再建）': customers.length + ' 位客戶', problems: cusProblems});

var demo = detectDemo(state);
items.push({ id: 'demo-absent', label: '示範資料已清除', ok: demo.products.length === 0,
detail: demo.products.length? '仍有示範品: ' + demo.products.map(function (d) { return d.title;}).join('、'): '無示範品',
problems: demo.products.map(function (d) { return d.code + ' ' + d.title;})});

var blockers = items.filter(function (i) { return!i.ok;}).map(function (i) { return i.id;});
return { ready: blockers.length === 0, blockers: blockers, items: items};
}

function saleLines(sale) {
if (!sale) return [];
return sale.items || sale.lines || sale.details || [];
}

/* 示範資料偵測：demo 產品＋含示範品的銷售/訂單（銷售只偵測、不建議刪除，見清除計畫） */
function detectDemo(state) {
state = state || {};
var catalog = state.catalog || {};
var products = DEMO_CODES.filter(function (c) { return Object.prototype.hasOwnProperty.call(catalog, c);})
.map(function (c) { return { code: c, title: s(catalog[c] && catalog[c].title) || DEMO_TITLES[c]};});
function demoSalesOf(list) {
return asList(list).filter(function (sale) {
return saleLines(sale).some(function (l) { return DEMO_CODES.indexOf(l && (l.barcode || l.id)) >= 0;});
}).map(function (sale) { return sale.id || '(無編號)';});
}
return { products: products, demoSales: demoSalesOf(state.sales), demoOrders: demoSalesOf(state.shopOrders)};
}

/* 清除前計畫＋備份提示（只產生計畫，不動資料） */
function clearDemoPlan(state) {
var demo = detectDemo(state);
return {
willRemove: demo.products,
demoSales: demo.demoSales, demoOrders: demo.demoOrders,
backupWarning: '⚠ 清除前請先在後台「匯出備份」並確認備份檔可開啟；清除只刪示範商品，' +
'不刪銷售/訂單紀錄（含示範品的歷史銷售會保留，供對帳；如需一併清掉請先匯出再人工處理）。',
needsBackup: demo.products.length > 0
};
}

/* 純函式模擬清除（回傳新 state，不改原 state、不寫 storage） */
function applyDemoClear(state) {
var next = clone(state || {});
next.catalog = next.catalog || {};
DEMO_CODES.forEach(function (c) { delete next.catalog[c];});
return next;
}

/* 清除後驗證：示範品全消失、真商品一件不少、銷售筆數不變 */
function verifyDemoCleared(before, after) {
var problems = [];
var demoAfter = detectDemo(after);
if (demoAfter.products.length) problems.push('仍殘留示範品: ' + demoAfter.products.map(function (d) { return d.code;}).join(', '));
var beforeReal = Object.keys((before && before.catalog) || {}).filter(function (c) { return DEMO_CODES.indexOf(c) < 0;});
var afterCatalog = (after && after.catalog) || {};
var lost = beforeReal.filter(function (c) { return!Object.prototype.hasOwnProperty.call(afterCatalog, c);});
if (lost.length) problems.push('真商品被誤刪: ' + lost.join(', '));
var salesBefore = asList(before && before.sales).length, salesAfter = asList(after && after.sales).length;
if (salesBefore!== salesAfter) problems.push('銷售筆數改變: ' + salesBefore + ' → ' + salesAfter + '（清除不應動銷售紀錄）');
return { ok: problems.length === 0, problems: problems,
removedCount: detectDemo(before).products.length - demoAfter.products.length,
realProductsKept: beforeReal.length - lost.length, salesKept: salesAfter};
}

function formatChecklist(result) {
var lines = ['[真資料檢查清單] ' + (result.ready? '✓ 全部通過，可真營運': '✗ 未通過: ' + result.blockers.join(', '))];
result.items.forEach(function (i) {
lines.push((i.ok? '✓ ': '✗ ') + i.label + ' — ' + i.detail);
i.problems.forEach(function (p) { lines.push(' · ' + p);});
});
return lines.join('\n');
}

return { DEMO_CODES: DEMO_CODES, DEMO_TITLES: DEMO_TITLES, KEYS: KEYS, SAMPLE_CSV: SAMPLE_CSV,
parseCsv: parseCsv, validateRecord: validateRecord, drillImport: drillImport,
formatDrillReport: formatDrillReport, findDuplicateBarcodes: findDuplicateBarcodes,
checkRealData: checkRealData, formatChecklist: formatChecklist,
detectDemo: detectDemo, clearDemoPlan: clearDemoPlan,
applyDemoClear: applyDemoClear, verifyDemoCleared: verifyDemoCleared};
});

/* ================= Node 自測 ================= */
if (typeof require!== 'undefined' && typeof module!== 'undefined' && require.main === module) {
const assert = require('assert');
const D = module.exports;

// 1) 範例 CSV 演練三種都通過，且不寫真 storage（API 不接受 storage、旗標為 false）
for (const kind of ['inventory', 'suppliers', 'customers']) {
const r = D.drillImport(kind);
assert.strictEqual(r.ok, true, kind + ' 範例演練應通過: ' + r.reportText);
assert.strictEqual(r.wroteRealStorage, false);
assert.ok(r.okCount >= 1 && r.errorCount === 0);
}

// 2) 錯誤列清單：缺書名、負庫存、重複條碼、售價 0 各一列
const bad = 'barcode,title,price,stock\n' +
'9786269316106,土地登記實務學霸筆記書,650,10\n' +
'9786269316113,,580,8\n' +
'9786269316120,民法概要,580,-3\n' +
'9786269316106,重複的那本,650,5\n' +
'9786269316137,免費書,0,5\n';
const rb = D.drillImport('inventory', bad);
assert.strictEqual(rb.ok, false);
assert.strictEqual(rb.okCount, 1);
assert.strictEqual(rb.errorCount, 4);
assert.deepStrictEqual(rb.errors.map(e => e.row), [3, 4, 5, 6]);
assert.ok(rb.errors[1].problems.join().includes('負'));
assert.ok(rb.errors[2].problems.join().includes('重複條碼'));
assert.ok(rb.reportText.includes('第 4 列'));

// 3) 演練不修改傳入的 existing，覆蓋只出警告
const existing = { '9786269316106': { id: '9786269316106', title: '舊書名', price: 600, stock: 1}};
const snapshot = JSON.stringify(existing);
const rw = D.drillImport('inventory', null, { existing});
assert.strictEqual(JSON.stringify(existing), snapshot, 'existing 不可被演練修改');
assert.ok(rw.warnings.some(w => w.includes('覆蓋')));
assert.strictEqual(rw.preview['9786269316106'].title, '土地登記實務學霸筆記書');

// 4) 供應商/客戶必填驗證
const rs = D.drillImport('suppliers', 'name,email,discountRate\n,not-an-email,1.5\n');
assert.strictEqual(rs.errorCount, 1);
assert.strictEqual(rs.errors[0].problems.length, 3);
const rc = D.drillImport('customers', 'name,phone,email\n無聯絡方式客戶,,\n');
assert.ok(rc.errors[0].problems.join().includes('聯絡方式'));

// 5) 真資料檢查清單：全過 vs 多項未過
const good = {
catalog: { '9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: 10}},
suppliers: [{ name: '範例出版社', email: 'example@example.com'}],
customers: [{ name: '範例書店', phone: '0912345678'}], sales: []
};
assert.strictEqual(D.checkRealData(good).ready, true, D.formatChecklist(D.checkRealData(good)));
const messy = {
catalog: {
'9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: -2},
'4711234567899': { id: '9999999999999', title: '示範商品', price: 120, stock: 20}
},
suppliers: [], customers: [{ name: '沒電話的客戶'}], sales: []
};
const chk = D.checkRealData(messy);
assert.strictEqual(chk.ready, false);
for (const id of ['negative-stock', 'duplicate-barcode', 'suppliers-required', 'customers-required', 'demo-absent'])
assert.ok(chk.blockers.includes(id), '應擋下 ' + id + ': ' + chk.blockers);

// 6) 示範偵測 → 清除計畫（備份提示）→ 模擬清除 → 清除後驗證
const state = {
catalog: {
'9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: 10},
'4711234567899': { id: '4711234567899', title: '示範商品', price: 120, stock: 20},
'9789572899007': { id: '9789572899007', title: 'python程式設計', price: 500, stock: 5}
},
sales: [{ id: 'S1', items: [{ barcode: '4711234567899', qty: 1}]},
{ id: 'S2', items: [{ barcode: '9786269316106', qty: 1}]}],
shopOrders: []
};
const demo = D.detectDemo(state);
assert.strictEqual(demo.products.length, 2);
assert.deepStrictEqual(demo.demoSales, ['S1']);
const plan = D.clearDemoPlan(state);
assert.strictEqual(plan.needsBackup, true);
assert.ok(plan.backupWarning.includes('備份'));
const cleared = D.applyDemoClear(state);
assert.strictEqual(Object.keys(state.catalog).length, 3, 'applyDemoClear 不可改原 state');
const ver = D.verifyDemoCleared(state, cleared);
assert.strictEqual(ver.ok, true, JSON.stringify(ver));
assert.strictEqual(ver.removedCount, 2);
assert.strictEqual(ver.realProductsKept, 1);
assert.strictEqual(ver.salesKept, 2);
// 驗證函式抓得到「沒清乾淨」與「誤刪真商品」
assert.strictEqual(D.verifyDemoCleared(state, state).ok, false);
const overCleared = D.applyDemoClear(state); delete overCleared.catalog['9786269316106'];
assert.ok(D.verifyDemoCleared(state, overCleared).problems.join().includes('誤刪'));

console.log('next-golive-drill.js 自測 PASS（演練/錯誤列/檢查清單/示範清除驗證）');
console.log(D.drillImport('inventory', bad).reportText);
}
