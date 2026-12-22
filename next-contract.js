'use strict';
/* next-contract.js NEXT20 A1 模組契約層（schema 凍結 → dry-run/log → autosync CAS）
   目的：每個 next-*.js 模組一份契約——輸入 schema（簡版驗證）、寫入邊界
   （localStorage key / Supabase 表）、冪等鍵、錯誤碼；寫入前可 dry-run 出 diff，
   執行 log 為 JSON 一行且個資遮罩。無契約模組不許新增寫入（規劃 A1 Gate）。

   ⚠️ 限制（誠實標示）：
   1) 接線狀態（NEXT20 P0 修，2026-12-22）：四頁已以 <script src> 在
      supabase-sync/autosync 內嵌副本之前載入本檔；next-autosync、
      next-backend、supabase-sync（含四頁內嵌副本、admin 內嵌 backend）
      的 push 路徑已呼叫 checkWrite（supabase 表 tw_book_pos_sync 邊界）
      ＋ logLine（遮罩、只記 pushed/conflicts/unchanged/failed 筆數）。
      契約缺席/拋錯/邊界不符一律 fail-open 只 console.warn 不擋同步
      （不可因契約壞掉斷同步）；故邊界檢查為「記錄＋警告」非強制攔截，
      payload schema 亦未在 push 路徑強制驗證（payload 為不透明字串），
      其餘模組寫入未全面過 schema，不宣稱全面強制。
   2) schema 為簡版（type/required/enum/min/max/pattern/items/fields），
      不支援 $ref/oneOf/format 等完整 JSON Schema 語意。
   3) 遮罩為欄位名＋常見格式（email/手機/身分證字號樣式）比對，
      自由文字內的個資無法保證全遮；log 仍應只放筆數與代碼，不放內容。 */
(function (root) {

/* ── 錯誤碼（全模組共用，新增錯誤先登記於此）────────────────────────── */
var ERROR_CODES = {
  E_SCHEMA: '輸入不符合契約 schema',
  E_BOUNDARY: '寫入目標超出契約邊界',
  E_CONFLICT: '版本衝突（CAS 0 列），未覆寫',
  E_CORRUPT: '既有資料損壞（JSON 解析失敗），未覆寫',
  E_DUPLICATE: '冪等鍵已執行過，跳過重複寫入',
  E_AUTH: '未登入或登入失效',
  E_OFFLINE: '連線失敗，已排入離線佇列',
  E_HTTP: '遠端 HTTP 錯誤',
  E_UNKNOWN_MODULE: '模組未登記契約'
};

/* ── 遮罩 ────────────────────────────────────────────────────────────── */
var SENSITIVE_KEY = /(name|phone|mobile|tel|email|mail|address|addr|id_?card|idcard|national|passport|birth|password|passwd|token|secret|apikey|api_key|authorization|member|姓名|電話|手機|信箱|地址|身分證|生日|密碼)/i;

function maskString(s) {
  return String(s)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***')
    .replace(/\b09\d{8}\b/g, '09********')
    .replace(/\b[A-Z][12]\d{8}\b/g, '**********')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
}

/* maskValue(v)：深拷貝並遮罩。敏感欄位名整值遮罩；字串內 email/手機/身分證樣式遮罩。 */
function maskValue(v, keyHint) {
  if (keyHint && SENSITIVE_KEY.test(keyHint)) return '***';
  if (typeof v === 'string') return maskString(v);
  if (Array.isArray(v)) return v.map(function (x) { return maskValue(x); });
  if (v && typeof v === 'object') {
    var out = {};
    Object.keys(v).forEach(function (k) { out[k] = maskValue(v[k], k); });
    return out;
  }
  return v;
}

/* ── 簡版 schema 驗證 ──────────────────────────────────────────────────
   schema 形狀：{ field: {type:'string|number|integer|boolean|array|object|any',
     required:bool, enum:[...], min, max, minLength, pattern:'regex',
     items:{...同欄位規格}, fields:{...巢狀物件} } }
   validate(input, schema) -> {ok, errors:[{path, code:'E_SCHEMA', message}]} */
function typeOk(v, t) {
  if (!t || t === 'any') return true;
  if (t === 'array') return Array.isArray(v);
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'number') return typeof v === 'number' && isFinite(v);
  if (t === 'object') return !!v && typeof v === 'object' && !Array.isArray(v);
  return typeof v === t;
}

function validateField(v, spec, path, errors) {
  if (v === undefined || v === null) {
    if (spec.required) errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 為必填' });
    return;
  }
  if (!typeOk(v, spec.type)) {
    errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 型別應為 ' + spec.type });
    return;
  }
  if (spec.enum && spec.enum.indexOf(v) === -1)
    errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 不在允許值內' });
  if (typeof v === 'number') {
    if (spec.min != null && v < spec.min) errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 小於下限 ' + spec.min });
    if (spec.max != null && v > spec.max) errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 大於上限 ' + spec.max });
  }
  if (typeof v === 'string') {
    if (spec.minLength != null && v.length < spec.minLength)
      errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 長度不足 ' + spec.minLength });
    if (spec.pattern && !(new RegExp(spec.pattern)).test(v))
      errors.push({ path: path, code: 'E_SCHEMA', message: path + ' 格式不符' });
  }
  if (Array.isArray(v) && spec.items)
    v.forEach(function (x, i) { validateField(x, spec.items, path + '[' + i + ']', errors); });
  if (spec.fields && typeOk(v, 'object'))
    validateInto(v, spec.fields, path, errors);
}

function validateInto(input, schema, prefix, errors) {
  Object.keys(schema).forEach(function (k) {
    validateField(input ? input[k] : undefined, schema[k], prefix ? prefix + '.' + k : k, errors);
  });
}

function validate(input, schema) {
  var errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { ok: false, errors: [{ path: '(root)', code: 'E_SCHEMA', message: '輸入須為物件' }] };
  validateInto(input, schema || {}, '', errors);
  return { ok: errors.length === 0, errors: errors };
}

/* ── 契約 registry ─────────────────────────────────────────────────────
   contract = { module, risk:'R0|R1|R2', input:{schema},
     writeBoundary:{ localStorage:{allow:[prefix或exact], deny:[exact]},
                     supabase:{tables:[...]} },
     idempotencyKey:[欄位名...] 或 '說明字串', errorCodes:[...] } */
var registry = {};

function register(contract) {
  if (!contract || !contract.module) return { ok: false, code: 'E_SCHEMA', message: 'contract.module 必填' };
  registry[contract.module] = contract;
  return { ok: true, module: contract.module };
}
function getContract(module) { return registry[module] || null; }
function listContracts() { return Object.keys(registry).sort(); }

/* checkWrite(module, target)：target={kind:'localStorage', key} 或 {kind:'supabase', table}
   allow 條目以 '*' 結尾為前綴比對，否則 exact；deny exact 優先。 */
function checkWrite(module, target) {
  var c = registry[module];
  if (!c) return { ok: false, code: 'E_UNKNOWN_MODULE', message: module + ' 未登記契約，不許新增寫入' };
  var b = c.writeBoundary || {};
  if (target && target.kind === 'localStorage') {
    var ls = b.localStorage || {};
    if ((ls.deny || []).indexOf(target.key) !== -1)
      return { ok: false, code: 'E_BOUNDARY', message: target.key + ' 在 ' + module + ' 契約 deny 清單' };
    var okLs = (ls.allow || []).some(function (a) {
      return a.slice(-1) === '*' ? String(target.key).indexOf(a.slice(0, -1)) === 0 : a === target.key;
    });
    return okLs ? { ok: true }
      : { ok: false, code: 'E_BOUNDARY', message: target.key + ' 超出 ' + module + ' localStorage 寫入邊界' };
  }
  if (target && target.kind === 'supabase') {
    var tables = (b.supabase && b.supabase.tables) || [];
    return tables.indexOf(target.table) !== -1 ? { ok: true }
      : { ok: false, code: 'E_BOUNDARY', message: target.table + ' 超出 ' + module + ' Supabase 寫入邊界' };
  }
  return { ok: false, code: 'E_BOUNDARY', message: 'target.kind 須為 localStorage 或 supabase' };
}

/* ── 冪等鍵 ──────────────────────────────────────────────────────────── */
function hashStr(s) { /* FNV-1a 32bit，穩定非加密雜湊（僅供冪等比對） */
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(function (k) {
    return JSON.stringify(k) + ':' + stableStringify(v[k]);
  }).join(',') + '}';
}
/* makeIdempotencyKey(module, parts)：同輸入恆同鍵（欄位順序無關）。 */
function makeIdempotencyKey(module, parts) {
  return module + ':' + hashStr(stableStringify(parts == null ? null : parts));
}
/* createIdempotencyStore(storage?, key?)：seen(key)/record(key)；
   有 storage（getItem/setItem）則持久化，損壞時回 E_CORRUPT 且不覆寫原值。 */
function createIdempotencyStore(storage, storeKey) {
  var KEY = storeKey || 'knowderContractIdempotencyV1';
  var mem = {};
  function load() {
    if (!storage) return { ok: true, map: mem };
    var raw;
    try { raw = storage.getItem(KEY); } catch (e) { return { ok: false, code: 'E_CORRUPT', message: e.message }; }
    if (raw == null) return { ok: true, map: {} };
    try { var p = JSON.parse(raw); return { ok: true, map: (p && typeof p === 'object') ? p : {} }; }
    catch (e) { return { ok: false, code: 'E_CORRUPT', message: '冪等紀錄損壞，未覆寫' }; }
  }
  return {
    seen: function (key) { var r = load(); return r.ok ? !!r.map[key] : false; },
    /* record 回 {ok:true, duplicate:bool}；已存在 duplicate:true（呼叫端應跳過寫入） */
    record: function (key) {
      var r = load();
      if (!r.ok) return r;
      if (r.map[key]) return { ok: true, duplicate: true, code: 'E_DUPLICATE' };
      r.map[key] = new Date().toISOString();
      if (storage) {
        try { storage.setItem(KEY, JSON.stringify(r.map)); }
        catch (e) { return { ok: false, code: 'E_CORRUPT', message: '冪等紀錄寫入失敗：' + e.message }; }
      } else mem = r.map;
      return { ok: true, duplicate: false };
    }
  };
}

/* ── dry-run diff ──────────────────────────────────────────────────────
   dryRunDiff(beforeRows, afterRows, keyField)：以 keyField 對齊，
   回 {ok, counts:{added,updated,deleted,unchanged}, samples:{added:[前10遮罩],...}}
   輸入非陣列/缺 key → {ok:false, code:'E_SCHEMA'}，不產生 diff、不動資料。 */
function dryRunDiff(beforeRows, afterRows, keyField) {
  if (!Array.isArray(beforeRows) || !Array.isArray(afterRows) || !keyField)
    return { ok: false, code: 'E_SCHEMA', message: 'dryRunDiff 需 before/after 陣列與 keyField' };
  function index(rows, label) {
    var map = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || typeof r !== 'object' || r[keyField] == null)
        return { error: label + '[' + i + '] 缺 ' + keyField };
      map[String(r[keyField])] = r;
    }
    return { map: map };
  }
  var b = index(beforeRows, 'before'), a = index(afterRows, 'after');
  if (b.error || a.error) return { ok: false, code: 'E_SCHEMA', message: b.error || a.error };
  var counts = { added: 0, updated: 0, deleted: 0, unchanged: 0 };
  var samples = { added: [], updated: [], deleted: [] };
  Object.keys(a.map).forEach(function (k) {
    if (!(k in b.map)) { counts.added++; if (samples.added.length < 10) samples.added.push(maskValue(a.map[k])); }
    else if (stableStringify(b.map[k]) !== stableStringify(a.map[k])) {
      counts.updated++;
      if (samples.updated.length < 10)
        samples.updated.push({ key: k, before: maskValue(b.map[k]), after: maskValue(a.map[k]) });
    } else counts.unchanged++;
  });
  Object.keys(b.map).forEach(function (k) {
    if (!(k in a.map)) { counts.deleted++; if (samples.deleted.length < 10) samples.deleted.push(maskValue(b.map[k])); }
  });
  return { ok: true, dryRun: true, counts: counts, samples: samples };
}

/* safeParseRows(raw)：解析既有 JSON 陣列；損壞回 E_CORRUPT，呼叫端不得覆寫。 */
function safeParseRows(raw) {
  if (raw == null) return { ok: true, rows: [] };
  var v;
  try { v = JSON.parse(raw); }
  catch (e) { return { ok: false, code: 'E_CORRUPT', message: '既有資料損壞（JSON 解析失敗），未覆寫' }; }
  if (!Array.isArray(v)) return { ok: false, code: 'E_CORRUPT', message: '既有資料非陣列，未覆寫' };
  return { ok: true, rows: v };
}

/* ── 結構化 log：JSON 一行 ─────────────────────────────────────────────
   logLine({module, env, git, runId?, counts?, code?, message?, extra?})
   -> '{"ts":...,"run_id":...,"module":...,"env":...,"git":...,"counts":{...}}'
   全部欄位經 maskValue；message 內個資樣式遮罩。 */
var runSeq = 0;
function logLine(opts) {
  opts = opts || {};
  runSeq++;
  var entry = {
    ts: opts.ts || new Date().toISOString(),
    run_id: opts.runId || ('run-' + Date.now().toString(36) + '-' + runSeq),
    module: opts.module || 'unknown',
    env: opts.env || (typeof window !== 'undefined' ? 'browser' : 'node'),
    git: opts.git || 'unknown'
  };
  if (opts.counts) entry.counts = opts.counts;
  if (opts.code) entry.code = opts.code;
  if (opts.message) entry.message = opts.message;
  if (opts.extra) entry.extra = opts.extra;
  return JSON.stringify(maskValue(entry));
}

/* ── 已登記契約（NEXT20 A1 首批：同步三件套＋CAS＋本檔）──────────────── */
var SYNC_INPUT = {
  store: { type: 'object', required: true },
  force: { type: 'boolean' }
};
register({
  module: 'next-autosync', risk: 'R2',
  input: SYNC_INPUT,
  writeBoundary: {
    localStorage: { allow: ['knowderAutoSync*', 'twBookPos*'],
      deny: ['twBookPosSupabaseSessionV1', 'twBookPosBackendConfigV1', 'twBookPosBackendQueueV1'] },
    supabase: { tables: ['tw_book_pos_sync'] }
  },
  idempotencyKey: '每列 id（localStorage key）＋payload 內容雜湊；遠端 payload 相同即跳過不寫',
  errorCodes: ['E_CONFLICT', 'E_AUTH', 'E_OFFLINE', 'E_HTTP', 'E_BOUNDARY']
});
register({
  module: 'next-backend', risk: 'R2',
  input: SYNC_INPUT,
  writeBoundary: {
    localStorage: { allow: ['twBookPosBackendQueueV1', 'twBookPosBackendConfigV1'],
      deny: ['twBookPosSupabaseSessionV1'] },
    supabase: { tables: ['tw_book_pos_sync'] }
  },
  idempotencyKey: '每列 id＋payload 內容；遠端相同跳過，佇列 op 重送不重複覆寫',
  errorCodes: ['E_CONFLICT', 'E_AUTH', 'E_OFFLINE', 'E_HTTP', 'E_SCHEMA']
});
register({
  module: 'supabase-sync', risk: 'R2',
  input: { force: { type: 'boolean' } },
  writeBoundary: {
    localStorage: { allow: ['twBookPos*'], deny: [] },
    supabase: { tables: ['tw_book_pos_sync'] }
  },
  idempotencyKey: '每列 id＋payload 內容；遠端相同跳過',
  errorCodes: ['E_CONFLICT', 'E_AUTH', 'E_HTTP']
});
register({
  module: 'next-cas', risk: 'R1',
  input: { key: { type: 'string', required: true, minLength: 1 },
           expectedRev: { type: 'integer', required: true, min: 0 } },
  writeBoundary: { localStorage: { allow: ['*'], deny: [] }, supabase: { tables: [] } },
  idempotencyKey: 'key＋expectedRev（rev 不符即衝突不寫）',
  errorCodes: ['E_CONFLICT', 'E_CORRUPT', 'E_SCHEMA']
});
register({
  module: 'next-contract', risk: 'R0',
  input: {},
  writeBoundary: { localStorage: { allow: ['knowderContractIdempotencyV1'], deny: [] },
                   supabase: { tables: [] } },
  idempotencyKey: 'makeIdempotencyKey(module, parts)',
  errorCodes: ['E_SCHEMA', 'E_BOUNDARY', 'E_DUPLICATE', 'E_CORRUPT']
});

var api = {
  ERROR_CODES: ERROR_CODES,
  register: register, getContract: getContract, listContracts: listContracts,
  validate: validate, checkWrite: checkWrite,
  maskValue: maskValue, maskString: maskString,
  makeIdempotencyKey: makeIdempotencyKey, createIdempotencyStore: createIdempotencyStore,
  dryRunDiff: dryRunDiff, safeParseRows: safeParseRows, logLine: logLine
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.NextContract = api;

/* ── Node 自測 ───────────────────────────────────────────────────────── */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  var n = 0;
  function pass(name) { n++; console.log('PASS ' + name); }

  /* 1 契約 registry＋寫入邊界 */
  assert.deepStrictEqual(listContracts(),
    ['next-autosync', 'next-backend', 'next-cas', 'next-contract', 'supabase-sync']);
  assert.strictEqual(checkWrite('next-autosync', { kind: 'supabase', table: 'tw_book_pos_sync' }).ok, true);
  assert.strictEqual(checkWrite('next-autosync', { kind: 'supabase', table: 'orders' }).code, 'E_BOUNDARY');
  assert.strictEqual(checkWrite('next-autosync', { kind: 'localStorage', key: 'twBookPosCatalogV1' }).ok, true);
  assert.strictEqual(checkWrite('next-autosync', { kind: 'localStorage', key: 'twBookPosSupabaseSessionV1' }).code, 'E_BOUNDARY');
  assert.strictEqual(checkWrite('next-unknown', { kind: 'supabase', table: 'tw_book_pos_sync' }).code, 'E_UNKNOWN_MODULE');
  pass('registry 登記＋寫入邊界 allow/deny/未登記擋');

  /* 2 schema 驗證：必填/型別/enum/範圍/巢狀 */
  var schema = {
    isbn: { type: 'string', required: true, pattern: '^97[89]' },
    qty: { type: 'integer', required: true, min: 0, max: 9999 },
    kind: { type: 'string', enum: ['book', 'magazine'] },
    supplier: { type: 'object', fields: { name: { type: 'string', required: true } } }
  };
  assert.strictEqual(validate({ isbn: '9786260000000', qty: 3, kind: 'book', supplier: { name: '甲' } }, schema).ok, true);
  var bad = validate({ isbn: '123', qty: -1, kind: 'dvd', supplier: {} }, schema);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.errors.length, 4, JSON.stringify(bad.errors));
  assert.ok(bad.errors.every(function (e) { return e.code === 'E_SCHEMA'; }));
  assert.strictEqual(validate(null, schema).ok, false);
  assert.strictEqual(validate({ qty: 1.5 }, { qty: { type: 'integer' } }).ok, false);
  pass('schema 驗證必填/型別/enum/範圍/pattern/巢狀');

  /* 3 dry-run diff：筆數＋前10樣本＋遮罩＋冪等（同資料第二次變更 0） */
  var before = [], after = [];
  for (var i = 0; i < 15; i++) before.push({ id: 'b' + i, qty: 1, phone: '0912345678' });
  for (var j = 0; j < 15; j++) after.push({ id: 'b' + j, qty: j < 12 ? 2 : 1, phone: '0912345678' });
  after = after.slice(0, 14);                       /* b14 刪除 */
  after.push({ id: 'new1', qty: 5, email: 'a@b.com' }); /* 新增 */
  var d = dryRunDiff(before, after, 'id');
  assert.strictEqual(d.ok, true);
  assert.deepStrictEqual(d.counts, { added: 1, updated: 12, deleted: 1, unchanged: 2 });
  assert.strictEqual(d.samples.updated.length, 10, '樣本上限前 10');
  assert.strictEqual(d.samples.updated[0].before.phone, '***', '樣本個資遮罩');
  assert.strictEqual(d.samples.added[0].email, '***');
  var d2 = dryRunDiff(after, after, 'id');
  assert.deepStrictEqual(d2.counts, { added: 0, updated: 0, deleted: 0, unchanged: 15 },
    '冪等：同資料再跑 diff 變更 0');
  assert.strictEqual(dryRunDiff([{ qty: 1 }], [], 'id').code, 'E_SCHEMA');
  pass('dry-run diff 筆數/前10樣本/遮罩/冪等變更0');

  /* 4 log JSON 一行＋遮罩 */
  var line = logLine({ module: 'next-autosync', env: 'node', git: '750c8fa',
    counts: { added: 1, updated: 2, deleted: 0 },
    message: '聯絡 a@b.com 或 0912345678',
    extra: { memberName: '王小明', token: 'abc123' } });
  assert.strictEqual(line.indexOf('\n'), -1, 'log 一行');
  var parsed = JSON.parse(line);
  assert.strictEqual(parsed.module, 'next-autosync');
  assert.strictEqual(parsed.git, '750c8fa');
  assert.ok(parsed.run_id && parsed.ts, 'run_id/ts 存在');
  assert.deepStrictEqual(parsed.counts, { added: 1, updated: 2, deleted: 0 });
  assert.strictEqual(line.indexOf('a@b.com'), -1);
  assert.strictEqual(line.indexOf('0912345678'), -1);
  assert.strictEqual(line.indexOf('王小明'), -1);
  assert.strictEqual(line.indexOf('abc123'), -1);
  pass('結構化 log JSON 一行＋個資/token 遮罩');

  /* 5 冪等鍵＋store：同輸入同鍵、第二次 duplicate、損壞不覆寫 */
  var k1 = makeIdempotencyKey('next-autosync', { id: 'twBookPosCatalogV1', v: 'x' });
  var k2 = makeIdempotencyKey('next-autosync', { v: 'x', id: 'twBookPosCatalogV1' });
  assert.strictEqual(k1, k2, '欄位順序無關');
  assert.notStrictEqual(k1, makeIdempotencyKey('next-autosync', { id: 'twBookPosCatalogV1', v: 'y' }));
  var store = createIdempotencyStore();
  assert.strictEqual(store.record(k1).duplicate, false);
  assert.strictEqual(store.record(k1).duplicate, true, '第二次執行視為重複跳過');
  var m = { knowderContractIdempotencyV1: '{壞' };
  var fakeStorage = { getItem: function (k) { return k in m ? m[k] : null; },
                      setItem: function (k, v) { m[k] = String(v); } };
  var store2 = createIdempotencyStore(fakeStorage);
  assert.strictEqual(store2.record(k1).code, 'E_CORRUPT');
  assert.strictEqual(m.knowderContractIdempotencyV1, '{壞', '損壞不覆寫');
  pass('冪等鍵穩定/store 重複跳過/損壞不覆寫');

  /* 6 safeParseRows 損壞不覆寫語意 */
  assert.strictEqual(safeParseRows('{壞').code, 'E_CORRUPT');
  assert.strictEqual(safeParseRows('{"a":1}').code, 'E_CORRUPT');
  assert.deepStrictEqual(safeParseRows(null), { ok: true, rows: [] });
  assert.deepStrictEqual(safeParseRows('[1]').rows, [1]);
  pass('safeParseRows 損壞回 E_CORRUPT');

  console.log('ALL PASS (' + n + ')');
}
})(typeof window !== 'undefined' ? window : globalThis);
