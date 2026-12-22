'use strict';
/* next-import-partners.js NEXT19（N1 供應商/客戶匯入 + N2 真庫存前置 dry-run 強化）
UMD 參照 next-logistics.js：root.NextImportPartners + node module.exports + node selftest。
不改其他檔案；UI 接線（admin 分頁）不在本模組範圍，待 PM 另派。

N1 語意（對齊 admin.html 現行資料形狀）：
- supplier 寫 twBookPosSuppliersV1：{id,name,contact,phone,email,payRate,taxId,address,note}
payRate = 進價佔定價百分比（70 = 七折），範圍 (0,100]；輸入 0<x<=1 視為小數比例換算
（舊 templates/suppliers-template.csv 的 discountRate 0.7 → payRate 70，discountRate 為其別名欄）。
空值：新增預設 100，更新保留原值。
- customer 寫 twBookPosCustomersV1：{id,name,contact,phone,email,level,discountRate,address,note}
discountRate = 折扣百分比（10 = 九折，admin 顯示為 %、預設 0、VIP 範例 10），範圍 [0,100]。
注意：舊 templates/customers-template.csv 範例 0.85 在此語意下是「折 0.85%」而非 85 折，
範本檔未在本模組修改範圍，匯入前請人工確認該欄意圖。
- 去重 key = 名稱正規化（NFKC/小寫/去空白與常見標點）+ 電話數字正規化（+886→0 開頭）。
同名不同電話視為不同筆；同 key 檔案內重複進 dupes（首列勝出），與既有同 key 則為更新。
- 部分成功：錯誤列/重複列跳過並報告，其餘照常匯入；applyPartners 冪等，
同 key 更新不新增、內容未變計 skipped(unchanged)，重跑 created=0。
- 損壞 JSON（或非陣列）擋下不覆寫；dryRun 只算不寫；寫入失敗（quota 等）回 ok:false。
- 更新只覆蓋 CSV 有填的欄位，空欄不清空既有值（避免誤刪），id 永遠保留。

N2 語意：
- dryRunStock 只驗證與算 diff，絕不寫入庫存、不修改傳入 catalog（無 storage 參數）。
- 五類錯誤 gate 全攔截（任一類 >0 即 ok:false，禁止進正式匯入）：
ean（EAN-13 格式/檢查碼錯）/ duplicate（重複條碼）/ stock（負數、小數、非數字、缺庫存）
/ unknown（EAN 合法但目錄無此條碼）/ missing（目錄有、CSV 無此列）。
另有 schema（缺 barcode/stock 欄）為前置錯誤，同樣攔截。
- diffHash 為 FNV-1a 64-bit 內容指紋（綁定 barcode/before/after 與缺列清單），
僅供「dry-run 看過的這份 diff」比對，非密碼學簽章；正式匯入閘門仍走既有 runbook。
- localStorage 無 CAS/原子交易為已知 P1，本模組不宣稱解決。 */
(function (root) {
const KEYS = { supplier: 'twBookPosSuppliersV1', customer: 'twBookPosCustomersV1'};

/* ---------- 共用小工具 ---------- */
function fnv1a64(str) {
let h = 0xcbf29ce484222325n;
const prime = 0x100000001b3n, mask = 0xffffffffffffffffn;
for (let i = 0; i < str.length; i++) {
h ^= BigInt(str.charCodeAt(i) & 0xff); h = (h * prime) & mask;
h ^= BigInt(str.charCodeAt(i) >> 8); h = (h * prime) & mask;
}
return h.toString(16).padStart(16, '0');
}
function normName(s) {
return String(s == null? '': s).normalize('NFKC').trim().toLowerCase()
.replace(/[\s\-_·・.,，。、()（）\[\]]/g, '');
}
function normPhoneDigits(s) {
let d = String(s == null? '': s).replace(/\D/g, '');
if (d.length === 12 && d.indexOf('886') === 0) d = '0' + d.slice(3); /* +886912345678 → 0912345678 */
return d;
}
function partnerKey(name, phone) { return normName(name) + '|' + normPhoneDigits(phone);}
function loadArr(storage, key) {
const raw = storage.getItem(key);
if (raw == null) return { ok: true, value: []};
try {
const v = JSON.parse(raw);
return Array.isArray(v)? { ok: true, value: v}
: { ok: false, error: key + ' 資料格式損壞（非陣列），已擋下不覆寫'};
} catch (e) { return { ok: false, error: key + ' 資料損壞，已擋下不覆寫'};}
}

/* ---------- CSV 解析：引號/跳脫雙引號/欄內逗號與換行/BOM/CRLF/CR ---------- */
function parseCsv(text) {
const src = String(text == null? '': text).replace(/^\uFEFF/, '');
const rows = [], errors = [];
let row = [], field = '', inQuotes = false, quoted = false, line = 1, rowLine = 1;
function pushField() { row.push(quoted? field: field.trim()); field = ''; quoted = false;}
function pushRow() {
pushField();
if (row.some(f => String(f).trim()!== '')) rows.push({ line: rowLine, values: row});
row = [];
}
for (let i = 0; i < src.length; i++) {
const c = src[i];
if (inQuotes) {
if (c === '"') {
if (src[i + 1] === '"') { field += '"'; i++;} else inQuotes = false;
} else { if (c === '\n') line++; field += c;}
} else if (c === '"' && field.trim() === '') { inQuotes = true; quoted = true; field = '';}
else if (c === ',') pushField();
else if (c === '\r' || c === '\n') {
if (c === '\r' && src[i + 1] === '\n') i++;
pushRow(); line++; rowLine = line;
} else field += c;
}
if (inQuotes) errors.push({ line: rowLine, field: 'csv', msg: '引號未閉合', message: '引號未閉合'});
if (field!== '' || row.length) pushRow();
if (!rows.length) return { headers: [], rows: [], errors};
const headers = rows[0].values.map(h => String(h).trim());
const seenH = {};
headers.forEach(h => {
const k = h.toLowerCase();
if (h && seenH[k]) errors.push({ line: rows[0].line, field: 'csv', msg: '表頭重複：' + h, message: '表頭重複：' + h});
seenH[k] = 1;
});
const dataRows = rows.slice(1).map(r => {
const record = {};
headers.forEach((h, j) => { if (h &&!(h in record)) record[h] = r.values[j] == null? '': r.values[j];});
return { line: r.line, values: r.values, record};
});
return { headers, rows: dataRows, errors};
}

/* ---------- N1 欄位定義 / 範本 ---------- */
const templates = {
supplier: {
kind: 'supplier', key: KEYS.supplier, label: '供應商',
fields: [
{ key: 'name', label: '名稱', aliases: ['名稱', '供應商', 'name'], required: true, type: 'text'},
{ key: 'contact', label: '聯絡人', aliases: ['聯絡人', 'contact'], required: false, type: 'text', default: ''},
{ key: 'phone', label: '電話', aliases: ['電話', 'phone', 'tel'], required: false, type: 'phone', default: ''},
{ key: 'email', label: 'Email', aliases: ['email', '信箱', 'e-mail'], required: false, type: 'email', default: ''},
{ key: 'payRate', label: '進價折數%', aliases: ['payRate', '進價折數', '折數', 'discountRate'], required: false, type: 'rate', range: '(0,100]，0<x<=1 視為比例換算', default: 100},
{ key: 'taxId', label: '統一編號', aliases: ['統一編號', '統編', 'taxId'], required: false, type: 'text', default: ''},
{ key: 'address', label: '地址', aliases: ['地址', 'address'], required: false, type: 'text', default: ''},
{ key: 'note', label: '備註', aliases: ['備註', 'note'], required: false, type: 'text', default: ''}
],
csv: 'name,contact,phone,email,payRate,taxId,address,note\n範例出版社,王小明,02-12345678,example@example.com,70,,台北市範例路1號,\n'
},
customer: {
kind: 'customer', key: KEYS.customer, label: '客戶',
fields: [
{ key: 'name', label: '名稱', aliases: ['名稱', '客戶', 'name'], required: true, type: 'text'},
{ key: 'contact', label: '聯絡人', aliases: ['聯絡人', 'contact'], required: false, type: 'text', default: ''},
{ key: 'phone', label: '電話', aliases: ['電話', 'phone', 'tel', '手機'], required: false, type: 'phone', default: ''},
{ key: 'email', label: 'Email', aliases: ['email', '信箱', 'e-mail'], required: false, type: 'email', default: ''},
{ key: 'level', label: '等級', aliases: ['等級', 'level'], required: false, type: 'text', default: '一般'},
{ key: 'discountRate', label: '折扣%', aliases: ['discountRate', '折扣', '折扣率'], required: false, type: 'rate', range: '[0,100]（10=九折）', default: 0},
{ key: 'address', label: '地址', aliases: ['地址', 'address'], required: false, type: 'text', default: ''},
{ key: 'note', label: '備註', aliases: ['備註', 'note'], required: false, type: 'text', default: ''}
],
csv: 'name,contact,phone,email,level,discountRate,address,note\n範例書店,陳小華,0912345678,shop@example.com,批發,10,新北市範例路2號,\n'
}
};
function templateCsv(kind) { return templates[kind]? templates[kind].csv: null;}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function validPhone(v) {
if (!/^[+()\-.\s\d]+$/.test(v)) return false;
const d = normPhoneDigits(v);
return d.length >= 8 && d.length <= 15;
}
/* 單列驗證：raw 為 {fieldKey: 原始值}；回 {row(僅含已填欄位), errors:[{line,field,msg,message}]} */
function validatePartnerRow(kind, raw, line) {
const tpl = templates[kind], errors = [], row = {};
const err = (field, msg) => errors.push({ line, field, msg, message: msg});
for (const f of tpl.fields) {
const v = raw[f.key] == null? '': String(raw[f.key]).trim();
if (v === '') { if (f.required) err(f.key, f.label + '必填'); continue;}
if (f.type === 'email') {
if (!EMAIL_RE.test(v)) { err(f.key, 'email 格式不正確：' + v); continue;}
row[f.key] = v;
} else if (f.type === 'phone') {
if (!validPhone(v)) { err(f.key, '電話格式不正確：' + v); continue;}
row[f.key] = v;
} else if (f.key === 'payRate') {
const n = Number(v);
if (!isFinite(n) || n <= 0 || n > 100) { err(f.key, 'payRate 須在 (0,100]（或 0~1 比例）：' + v); continue;}
row[f.key] = n <= 1? Math.round(n * 10000) / 100: n; /* 0.7 → 70 */
} else if (f.key === 'discountRate') {
const n = Number(v);
if (!isFinite(n) || n < 0 || n > 100) { err(f.key, 'discountRate 須在 [0,100]：' + v); continue;}
row[f.key] = n;
} else row[f.key] = v;
}
return { row, errors};
}

function dryRunPartners(kind, csvText, existing) {
if (!templates[kind]) {
const msg = '未知匯入類型：' + kind + '（須 supplier/customer）';
return { ok: false, kind, rows: [], errors: [{ line: 0, field: 'kind', msg, message: msg}], dupes: [], warnings: [],
summary: { total: 0, valid: 0, invalid: 0, duplicates: 0, create: 0, update: 0}};
}
const tpl = templates[kind];
const parsed = parseCsv(csvText);
const errors = parsed.errors.slice(), warnings = [], rows = [], dupes = [];
/* 表頭 → 欄位對映（大小寫不敏感、別名） */
const colOf = {};
parsed.headers.forEach((h, i) => {
const lh = h.toLowerCase();
const f = tpl.fields.find(x => x.key.toLowerCase() === lh || x.aliases.some(a => a.toLowerCase() === lh));
if (f) { if (colOf[f.key] == null) colOf[f.key] = i;}
else if (h) warnings.push({ line: 1, field: h, msg: '未知欄位將忽略：' + h, message: '未知欄位將忽略：' + h});
});
if (colOf.name == null) {
const msg = '缺少必填欄位：name（名稱）';
errors.push({ line: 1, field: 'name', msg, message: msg});
return { ok: false, kind, rows: [], errors, dupes, warnings,
summary: { total: parsed.rows.length, valid: 0, invalid: parsed.rows.length, duplicates: 0, create: 0, update: 0}};
}
const existingKeys = new Set((Array.isArray(existing)? existing: [])
.filter(x => x && x.name).map(x => partnerKey(x.name, x.phone)));
const seen = new Map(); /* key -> 首列 line */
let invalid = 0;
for (const r of parsed.rows) {
if (r.values.length!== parsed.headers.length) {
const msg = '欄位數不符（表頭 ' + parsed.headers.length + ' 欄，此列 ' + r.values.length + ' 欄）';
errors.push({ line: r.line, field: '_row', msg, message: msg}); invalid++; continue;
}
const raw = {};
for (const f of tpl.fields) if (colOf[f.key]!= null) raw[f.key] = r.values[colOf[f.key]];
const v = validatePartnerRow(kind, raw, r.line);
if (v.errors.length) { errors.push.apply(errors, v.errors); invalid++; continue;}
const key = partnerKey(v.row.name, v.row.phone);
if (seen.has(key)) {
dupes.push({ line: r.line, key, firstLine: seen.get(key), name: v.row.name,
msg: '檔案內重複（同名稱+電話，首列第 ' + seen.get(key) + ' 行勝出）',
message: '檔案內重複（同名稱+電話，首列第 ' + seen.get(key) + ' 行勝出）'});
continue;
}
seen.set(key, r.line);
v.row._line = r.line; v.row._key = key;
v.row.action = existingKeys.has(key)? 'update': 'create';
rows.push(v.row);
}
const summary = { total: parsed.rows.length, valid: rows.length, invalid,
duplicates: dupes.length,
create: rows.filter(r => r.action === 'create').length,
update: rows.filter(r => r.action === 'update').length};
return { ok: errors.length === 0 && dupes.length === 0, kind, rows, errors, dupes, warnings, summary};
}

function applyPartners(storage, kind, rows, opts) {
opts = opts || {};
const dryRun =!!opts.dryRun;
const list = Array.isArray(rows)? rows: [];
const base = { ok: false, kind, dryRun, created: 0, updated: 0, skipped: 0, unchanged: 0, invalid: 0, errors: []};
if (!templates[kind]) { base.error = '未知匯入類型：' + kind; base.skipped = list.length; return base;}
if (!storage || typeof storage.getItem!== 'function' || typeof storage.setItem!== 'function') {
base.error = 'storage 無效（須 getItem/setItem）'; base.skipped = list.length; return base;
}
const key = KEYS[kind];
const loaded = loadArr(storage, key);
if (!loaded.ok) { base.error = loaded.error; base.skipped = list.length; return base;}
const arr = loaded.value.map(x => Object.assign({}, x));
const indexByKey = new Map();
arr.forEach((x, i) => { if (x && x.name &&!indexByKey.has(partnerKey(x.name, x.phone))) indexByKey.set(partnerKey(x.name, x.phone), i);});
const usedIds = new Set(arr.map(x => x && x.id).filter(Boolean));
const prefix = kind === 'supplier'? 'SUP': 'CUS';
for (const input of list) {
const line = input && input._line!= null? input._line: null;
const v = validatePartnerRow(kind, input || {}, line); /* 套用前再驗，錯誤列跳過（部分成功） */
if (v.errors.length) { base.errors.push.apply(base.errors, v.errors); base.invalid++; continue;}
const k = partnerKey(v.row.name, v.row.phone);
const idx = indexByKey.get(k);
if (idx == null) {
const rec = {};
for (const f of templates[kind].fields) rec[f.key] = v.row[f.key]!= null? v.row[f.key]: (f.default!= null? f.default: '');
let id = prefix + '-' + fnv1a64(kind + '|' + k).slice(0, 10), n = 2;
while (usedIds.has(id)) id = prefix + '-' + fnv1a64(kind + '|' + k).slice(0, 10) + '-' + (n++);
rec.id = id; usedIds.add(id);
indexByKey.set(k, arr.length); arr.push(rec); base.created++;
} else {
const before = arr[idx], merged = Object.assign({}, before, v.row); /* 只覆蓋已填欄位，保留 id 與其餘 */
if (JSON.stringify(merged) === JSON.stringify(before)) base.unchanged++;
else { arr[idx] = merged; base.updated++;}
}
}
base.skipped = base.invalid + base.unchanged;
if (!dryRun && (base.created > 0 || base.updated > 0)) {
try { storage.setItem(key, JSON.stringify(arr));}
catch (e) {
return { ok: false, kind, dryRun, created: 0, updated: 0, skipped: list.length,
unchanged: base.unchanged, invalid: base.invalid, errors: base.errors,
planned: { created: base.created, updated: base.updated},
error: '寫入 ' + key + ' 失敗（未持久化）：' + (e && e.message? e.message: e)};
}
}
base.ok = true; base.total = arr.length;
return base;
}
/* 一站式：dry-run 驗證後部分成功匯入（錯誤/重複列跳過並報告） */
function importPartners(storage, kind, csvText, opts) {
opts = opts || {};
let existing = [];
if (templates[kind] && storage && typeof storage.getItem === 'function') {
const loaded = loadArr(storage, KEYS[kind]);
if (!loaded.ok) return { ok: false, kind, dryRun:!!opts.dryRun, created: 0, updated: 0, skipped: 0,
rows: [], errors: [], dupes: [], error: loaded.error};
existing = loaded.value;
}
const plan = dryRunPartners(kind, csvText, existing);
const applied = applyPartners(storage, kind, plan.rows, opts);
return Object.assign({}, applied, {
ok: applied.ok, planOk: plan.ok, rows: plan.rows, errors: plan.errors.concat(applied.errors),
dupes: plan.dupes, warnings: plan.warnings, summary: plan.summary,
skipped: applied.skipped + plan.summary.invalid + plan.dupes.length
});
}

/* ---------- N2 真庫存 dry-run ---------- */
const stockSchema = {
label: '真庫存',
fields: [
{ key: 'barcode', label: '條碼', aliases: ['barcode', '條碼', 'ISBN', 'isbn', 'ean', 'EAN'], required: true, type: 'ean13'},
{ key: 'title', label: '書名', aliases: ['title', '書名', '品名', '名稱'], required: false, type: 'text'},
{ key: 'price', label: '定價', aliases: ['price', '售價', '定價'], required: false, type: 'money'},
{ key: 'stock', label: '庫存', aliases: ['stock', '庫存', '帳面庫存', '數量'], required: true, type: 'nonNegInt'},
{ key: 'safetyStock', label: '安全庫存', aliases: ['safetyStock', '安全庫存'], required: false, type: 'nonNegInt'},
{ key: 'location', label: '倉位', aliases: ['location', '倉位', '庫位'], required: false, type: 'text'}
],
csv: 'barcode,title,price,stock,safetyStock,location\n9786269316106,土地登記實務學霸筆記書,650,10,3,A1\n',
gates: ['ean', 'duplicate', 'stock', 'unknown', 'missing']
};
function normBarcode(s) { return String(s == null? '': s).replace(/[-\s]/g, '').toUpperCase();}
function ean13CheckOk(digits) {
if (!/^[0-9]{13}$/.test(digits)) return false;
let sum = 0;
for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0? 1: 3);
return (10 - (sum % 10)) % 10 === Number(digits[12]);
}
function normalizeCatalog(catalog) {
const map = new Map();
const put = (code, rec) => {
const bc = normBarcode(code);
if (bc &&!map.has(bc)) map.set(bc, { barcode: bc, title: (rec && rec.title) || '',
stock: rec && isFinite(Number(rec.stock))? Number(rec.stock): 0,
price: rec && rec.price!= null? Number(rec.price): null});
};
if (Array.isArray(catalog)) catalog.forEach(r => { if (r) put(r.barcode || r.isbn || r.ean, r);});
else if (catalog && typeof catalog === 'object') Object.keys(catalog).forEach(k => put(k, catalog[k]));
return map;
}
function dryRunStock(csvText, catalog) {
const cat = normalizeCatalog(catalog);
const parsed = parseCsv(csvText);
const errors = [], warnings = [], rows = [], diff = [];
const byCategory = { ean: 0, duplicate: 0, stock: 0, unknown: 0, missing: 0, schema: 0};
const err = (line, field, code, barcode, msg) => {
byCategory[code]++; errors.push({ line, field, code, category: code, barcode: barcode || '', msg, message: msg});
};
parsed.errors.forEach(e => err(e.line, 'csv', 'schema', '', e.msg));
const colOf = {};
parsed.headers.forEach((h, i) => {
const lh = h.toLowerCase();
const f = stockSchema.fields.find(x => x.key.toLowerCase() === lh || x.aliases.some(a => a.toLowerCase() === lh));
if (f && colOf[f.key] == null) colOf[f.key] = i;
});
for (const req of ['barcode', 'stock']) {
if (colOf[req] == null) err(1, req, 'schema', '', '缺少必填欄位：' + req);
}
const seen = new Map(), present = new Set();
if (colOf.barcode!= null && colOf.stock!= null) {
for (const r of parsed.rows) {
const get = k => colOf[k] == null? '': String(r.values[colOf[k]] == null? '': r.values[colOf[k]]).trim();
const code = normBarcode(get('barcode'));
let bad = false;
if (r.values.length!== parsed.headers.length) {
err(r.line, '_row', 'schema', code, '欄位數不符（表頭 ' + parsed.headers.length + ' 欄，此列 ' + r.values.length + ' 欄）'); bad = true;
}
/* gate1 EAN */
const eanOk = ean13CheckOk(code);
if (!eanOk) {
err(r.line, 'barcode', 'ean', code,
!code? '缺條碼':!/^[0-9]{13}$/.test(code)? '條碼須 13 碼數字：' + code: 'EAN-13 檢查碼錯誤：' + code);
bad = true;
}
/* gate2 重複 */
if (code) {
if (seen.has(code)) { err(r.line, 'barcode', 'duplicate', code, '重複條碼（首列第 ' + seen.get(code) + ' 行）：' + code); bad = true;}
else seen.set(code, r.line);
present.add(code);
}
/* gate3 庫存負數/小數/非數字/缺值（含 safetyStock 若有填） */
const stockRaw = get('stock');
let stock = null;
if (!/^-?\d+(\.\d+)?$/.test(stockRaw)) { err(r.line, 'stock', 'stock', code, '庫存須為非負整數：' + (stockRaw || '（空）')); bad = true;}
else if (stockRaw.indexOf('.') >= 0) { err(r.line, 'stock', 'stock', code, '庫存不可為小數：' + stockRaw); bad = true;}
else if (Number(stockRaw) < 0) { err(r.line, 'stock', 'stock', code, '庫存不可為負數：' + stockRaw); bad = true;}
else stock = Number(stockRaw);
const safetyRaw = get('safetyStock');
if (safetyRaw!== '' &&!/^\d+$/.test(safetyRaw)) {
err(r.line, 'safetyStock', 'stock', code, '安全庫存須為非負整數：' + safetyRaw); bad = true;
}
/* gate4 未知條碼（僅 EAN 合法者，避免與 gate1 重複計） */
const known = eanOk && cat.has(code);
if (eanOk &&!known) { err(r.line, 'barcode', 'unknown', code, '未知條碼（目錄無此書）：' + code); bad = true;}
if (bad) continue;
const before = cat.get(code).stock;
const title = get('title') || cat.get(code).title;
if (get('title') && cat.get(code).title && get('title')!== cat.get(code).title)
warnings.push({ line: r.line, field: 'title', barcode: code, msg: '書名與目錄不符（目錄：' + cat.get(code).title + '）', message: '書名與目錄不符（目錄：' + cat.get(code).title + '）'});
const priceRaw = get('price');
if (priceRaw!== '' && cat.get(code).price!= null && Number(priceRaw)!== cat.get(code).price)
warnings.push({ line: r.line, field: 'price', barcode: code, msg: '定價與目錄不符（目錄：' + cat.get(code).price + '）', message: '定價與目錄不符（目錄：' + cat.get(code).price + '）'});
rows.push({ line: r.line, barcode: code, title, stock,
safetyStock: safetyRaw === ''? null: Number(safetyRaw), location: get('location')});
diff.push({ barcode: code, title, before, after: stock, delta: stock - before});
}
}
/* gate5 缺列：目錄有、CSV 無 */
const missing = [];
for (const code of cat.keys()) {
if (!present.has(code)) {
missing.push(code);
err(null, 'barcode', 'missing', code, '缺列（目錄有、CSV 無）：' + code + (cat.get(code).title? ' ' + cat.get(code).title: ''));
}
}
diff.sort((a, b) => a.barcode < b.barcode? -1: 1);
const diffHash = fnv1a64(JSON.stringify({
diff: diff.map(d => [d.barcode, d.before, d.after]), missing: missing.slice().sort()
}));
const stats = { total: parsed.rows.length, valid: rows.length,
errorRows: parsed.rows.length - rows.length, errors: errors.length,
catalogTotal: cat.size, covered: cat.size - missing.length, missing: missing.length,
totalStock: rows.reduce((a, r) => a + r.stock, 0),
changed: diff.filter(d => d.delta!== 0).length, byCategory};
return { ok: errors.length === 0, rows, errors, warnings, missing, diff, diffHash, stats, dryRun: true};
}

const api = { parseCsv, templates, templateCsv, dryRunPartners, applyPartners, importPartners,
partnerKey, normName, normPhoneDigits, stockSchema, dryRunStock, ean13CheckOk, normBarcode, KEYS};
if (typeof module!== 'undefined' && module.exports) module.exports = api;
root.NextImportPartners = api;

if (typeof require!== 'undefined' && typeof module!== 'undefined' && require.main === module) {
const assert = require('assert');
const mem = () => { const m = {}; return { getItem: k => (k in m? m[k]: null),
setItem: (k, v) => { m[k] = String(v);}, _m: m};};

/* parseCsv：BOM/CRLF/引號逗號/跳脫引號/欄內換行 */
const p = parseCsv('\uFEFFname,note\r\n"甲,乙","他說""好""\r\n第二行"\r\n丙,普通\n');
assert.deepStrictEqual(p.headers, ['name', 'note'], 'BOM 表頭');
assert.strictEqual(p.rows[0].record.name, '甲,乙', '引號內逗號');
assert.ok(p.rows[0].record.note.indexOf('他說"好"') === 0, '跳脫引號');
assert.strictEqual(p.rows[1].line, 4, '欄內換行後行號正確');

/* N1：10 筆含錯跳錯（2 錯誤列 + 1 重複列 → 7 筆匯入） */
const s = mem();
const supCsv = [
'name,contact,phone,email,payRate',
'甲出版社,王一,02-11111111,a@example.com,70',
'乙出版社,王二,02-22222222,b@example.com,0.65',
'丙出版社,王三,0912345678,c@example.com,80',
',無名,02-33333333,d@example.com,70',
'丁出版社,王四,02-44444444,not-an-email,70',
'甲出版社,王一,0211111111,a@example.com,72',
'戊出版社,王五,+886 912-345-679,e@example.com,75',
'己出版社,王六,02-66666666,f@example.com,',
'庚出版社,王七,02-77777777,g@example.com,90',
'辛出版社,王八,02-88888888,h@example.com,100'
].join('\r\n');
const plan = dryRunPartners('supplier', supCsv, []);
assert.strictEqual(plan.summary.total, 10, '共10筆');
assert.strictEqual(plan.rows.length, 7, '有效7筆');
assert.strictEqual(plan.errors.length, 2, '錯誤2列（缺名/email）');
assert.strictEqual(plan.dupes.length, 1, '重複1列（同名+電話數字）');
assert.ok(plan.errors.every(e => e.line && e.field && e.msg), 'errors 含 line/field/msg');
assert.strictEqual(plan.rows[1].payRate, 65, 'payRate 0.65 比例換算 65');
let r = importPartners(s, 'supplier', supCsv);
assert.ok(r.ok && r.created === 7 && r.updated === 0, '部分成功新增7');
assert.strictEqual(r.skipped, 3, '跳過3（2錯+1重複）');
let sups = JSON.parse(s.getItem(KEYS.supplier));
assert.strictEqual(sups.length, 7, '寫入7筆');
assert.strictEqual(sups.find(x => x.name === '己出版社').payRate, 100, 'payRate 空值預設100');
assert.ok(sups.every(x => x.id), '皆有 id');

/* 冪等重跑：created=0、內容未變不重複新增 */
r = importPartners(s, 'supplier', supCsv);
assert.strictEqual(r.created, 0, '重跑 created=0');
assert.strictEqual(r.updated, 0, '重跑無變更 updated=0');
assert.strictEqual(JSON.parse(s.getItem(KEYS.supplier)).length, 7, '重跑仍7筆');
/* 同 key 改值 → 更新保留 id、空欄不清空 */
const idBefore = sups.find(x => x.name === '甲出版社').id;
r = importPartners(s, 'supplier', 'name,phone,email,payRate\n甲出版社,02-11111111,,68\n');
assert.strictEqual(r.created, 0, '同key不新增'); assert.strictEqual(r.updated, 1, '同key更新1');
sups = JSON.parse(s.getItem(KEYS.supplier));
const jia = sups.find(x => x.name === '甲出版社');
assert.strictEqual(jia.id, idBefore, '更新保留 id');
assert.strictEqual(jia.payRate, 68, 'payRate 已更新');
assert.strictEqual(jia.email, 'a@example.com', '空欄不清空 email');

/* dryRun 不寫入 */
const s2 = mem();
r = importPartners(s2, 'customer', templates.customer.csv, { dryRun: true});
assert.ok(r.ok && r.created === 1 && s2.getItem(KEYS.customer) === null, 'dryRun 只算不寫');
/* 客戶 discountRate 範圍 + 電話驗證 */
const custPlan = dryRunPartners('customer',
'name,phone,email,level,discountRate\n好客戶,0912345678,a@example.com,VIP,10\n壞折扣,0912345679,b@example.com,一般,150\n壞電話,abc,c@example.com,一般,0\n', []);
assert.strictEqual(custPlan.rows.length, 1, '客戶有效1筆');
assert.strictEqual(custPlan.errors.length, 2, 'discountRate 超界+電話錯');
/* 損壞 JSON 擋下不覆寫 */
const broken = mem(); broken.setItem(KEYS.supplier, '{壞');
r = importPartners(broken, 'supplier', supCsv);
assert.ok(!r.ok && broken.getItem(KEYS.supplier) === '{壞', '損壞JSON不覆寫');
const notArr = mem(); notArr.setItem(KEYS.customer, '{"a":1}');
assert.ok(!applyPartners(notArr, 'customer', [{ name: 'x'}]).ok, '非陣列擋下');
assert.ok(!dryRunPartners('nope', 'name\nx', []).ok, '未知 kind 擋');

/* N2：五類錯誤全攔截 */
const catalog = {
'9786269316106': { title: '土地登記', stock: 10, price: 650},
'9786269316113': { title: '民法概要', stock: 2, price: 580},
'9786269316120': { title: '缺列書', stock: 5, price: 500}
};
const catalogSnapshot = JSON.stringify(catalog);
const stockCsv = [
'barcode,title,price,stock',
'9786269316106,土地登記,650,12',
'9786269316107,檢查碼錯,650,1',
'9786269316113,民法概要,580,-3',
'9786269316113,民法概要,580,2.5',
'9789571234564,未知書,100,1'
].join('\n');
assert.ok(ean13CheckOk('9789571234564'), '未知條碼本身 EAN 合法（測 unknown 分類）');
const gate = dryRunStock(stockCsv, catalog);
assert.ok(!gate.ok, '有錯 gate 不通過');
assert.strictEqual(gate.stats.byCategory.ean, 1, 'gate ean=1');
assert.strictEqual(gate.stats.byCategory.duplicate, 1, 'gate duplicate=1');
assert.strictEqual(gate.stats.byCategory.stock, 2, 'gate stock=2（負數+小數）');
assert.strictEqual(gate.stats.byCategory.unknown, 1, 'gate unknown=1');
assert.strictEqual(gate.stats.byCategory.missing, 1, 'gate missing=1');
assert.deepStrictEqual(gate.missing, ['9786269316120'], '缺列條碼');
assert.strictEqual(gate.rows.length, 1, '僅1列有效');
assert.strictEqual(JSON.stringify(catalog), catalogSnapshot, 'catalog 未被修改（只 dry-run）');
/* 全對 CSV：ok、diff/diffHash 確定性、內容變 hash 變 */
const goodCsv = 'barcode,stock\n9786269316106,12\n9786269316113,2\n9786269316120,0\n';
const good = dryRunStock(goodCsv, catalog);
assert.ok(good.ok && good.stats.valid === 3 && good.stats.changed === 2, '全對通過、2筆有異動');
assert.strictEqual(good.diff.find(d => d.barcode === '9786269316106').delta, 2, 'diff delta 10→12');
assert.strictEqual(dryRunStock(goodCsv, catalog).diffHash, good.diffHash, 'diffHash 確定性');
assert.notStrictEqual(dryRunStock(goodCsv.replace(',12', ',13'), catalog).diffHash, good.diffHash, '內容變 hash 變');
assert.ok(dryRunStock('', catalog).stats.byCategory.missing === 3, '空CSV全缺列攔截');
assert.ok(!dryRunStock('barcode\n9786269316106\n', catalog).ok, '缺 stock 欄攔截');

console.log('next-import-partners selftest PASS');
}
})(typeof window!== 'undefined'? window: globalThis);
