'use strict';
/* next21-master-cleanse.js — NEXT21 R2 供客主檔淨化 dry-run 工具（2026-12-22）
   軍師 Gate：去重 / 正規化 / 關聯完整性、淨化前後報表、例外佇列、
   備份審計可逆、無備份不可逆禁止執行真資料。

   本模組定位（R0 純邏輯，唯讀）：
   - 只產「建議 + 例外佇列 + 報表 + audit log 結構」，絕不寫入任何 storage、
     絕不修改傳入 records（自測以深凍結/快照驗證）、絕不刪任何一筆。
   - 去重/名稱/電話正規化複用 next-import-partners.js 既有邏輯
     （normName / normPhoneDigits / partnerKey / templates 欄位語意），不重複造輪；
     node 以 require 載入、瀏覽器讀 root.NextImportPartners，缺失時退回同語意最小實作。
   - 真正套用淨化（改主檔）不在本模組：planApply() 僅在
     backupVerified=true 且有 approvedBy 時回傳「套用計畫」供 PM/軍師審，
     本身仍不執行；無備份證明一律 blocked（無備份不可逆禁止執行真資料）。
   - 判定四級：pass（已乾淨）/ fixable（僅正規化建議可自動修）/
     duplicate（同名稱+電話重複候選，建議人工確認後合併、保留首筆）/
     exception（錯誤或需人工判斷，進例外佇列）。
   - 合格率：before = pass/total；after = (pass+fixable)/total
     （套用正規化建議後；duplicate/exception 不計入，須人工處理後重跑）。
   - 關聯完整性：opts.references = [{label, ids:[被引用主檔 id...]}]
     （如採購單 supplierId、銷售/客訂 customerId）。被引用的重複/例外筆
     升 severity=high（合併/刪除前須先改指向）；引用指向不存在主檔 = orphan 例外。
   - 統一編號檢查碼：權重 1,2,1,2,1,2,4,1，乘積十位+個位相加，
     總和 %10==0；第 7 碼為 7 時總和+1 %10==0 亦合格（財政部規則，
     已以 22099131 / 04595257 驗證演算法）。 */
(function (root) {

/* ---------- 複用 next-import-partners（去重/正規化單一真相來源） ---------- */
let P = null;
if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
  try { P = require('./next-import-partners.js'); } catch (e) { P = null; }
}
if (!P && root && root.NextImportPartners) P = root.NextImportPartners;
/* 退回實作與 next-import-partners 同語意，僅在該模組未載入時使用 */
const normName = (P && P.normName) || function (s) {
  return String(s == null ? '' : s).normalize('NFKC').trim().toLowerCase()
    .replace(/[\s\-_·・.,，。、()（）\[\]]/g, '');
};
const normPhoneDigits = (P && P.normPhoneDigits) || function (s) {
  let d = String(s == null ? '' : s).replace(/\D/g, '');
  if (d.length === 12 && d.indexOf('886') === 0) d = '0' + d.slice(3);
  return d;
};
const partnerKey = (P && P.partnerKey) || function (name, phone) {
  return normName(name) + '|' + normPhoneDigits(phone);
};
const KEYS = (P && P.KEYS) || { supplier: 'twBookPosSuppliersV1', customer: 'twBookPosCustomersV1' };

/* ---------- 小工具 ---------- */
function fnv1a64(str) { /* 同 next-import-partners 的內容指紋（非密碼學簽章） */
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n, mask = 0xffffffffffffffffn;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i) & 0xff); h = (h * prime) & mask;
    h ^= BigInt(str.charCodeAt(i) >> 8); h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}
const str = v => (v == null ? '' : String(v));
const pct = (n, d) => (d === 0 ? 100 : Math.round((n / d) * 1000) / 10);

/* ---------- 欄位正規化（回建議值，不改原值） ---------- */
/* 名稱：NFKC 全半形統一、去零寬字元、全形空白→半形、連續空白壓一格、頭尾去空白 */
function cleanseName(v) {
  return str(v).normalize('NFKC')
    .replace(/[​‌‍﻿]/g, '')
    .replace(/　/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/* 電話：分機（# / ext / 分機）先拆出；+886/886→0；canonical = 純數字（+分機後綴 #ext）
   台灣格式：手機 09 + 8 碼；市話 0[2-8] + 7~8 碼。空值回 {empty:true} 不判錯（另以 warning 提示）。 */
function cleansePhone(v) {
  const raw = str(v).normalize('NFKC').trim();
  if (!raw) return { empty: true, value: '', digits: '', ext: '', valid: true };
  let main = raw, ext = '';
  const m = raw.match(/(?:#|ext\.?|分機)\s*(\d{1,6})\s*$/i);
  if (m) { ext = m[1]; main = raw.slice(0, m.index).trim(); }
  if (!/^[+()\-.\s\d]+$/.test(main)) return { empty: false, value: raw, digits: '', ext, valid: false, reason: '含非法字元' };
  const digits = normPhoneDigits(main);
  const isMobile = /^09\d{8}$/.test(digits);
  const isLandline = /^0[2-8]\d{7,8}$/.test(digits);
  const valid = isMobile || isLandline;
  return { empty: false, digits, ext, valid,
    value: valid ? digits + (ext ? '#' + ext : '') : raw,
    reason: valid ? '' : '非台灣手機(09xxxxxxxx)/市話(0[2-8]xxxxxxx~x)格式' };
}
/* 統一編號：NFKC（全形數字）→去分隔符→8 碼→檢查碼 */
function taxIdCheckOk(digits) {
  if (!/^\d{8}$/.test(digits)) return false;
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  for (let i = 0; i < 8; i++) { const p = Number(digits[i]) * w[i]; sum += Math.floor(p / 10) + (p % 10); }
  return sum % 10 === 0 || (digits[6] === '7' && (sum + 1) % 10 === 0);
}
function cleanseTaxId(v) {
  const raw = str(v).normalize('NFKC').trim();
  if (!raw) return { empty: true, value: '', valid: true };
  const digits = raw.replace(/[\s\-]/g, '');
  if (!/^\d{8}$/.test(digits)) return { empty: false, value: raw, digits, valid: false, reason: '統編須 8 碼數字' };
  if (!taxIdCheckOk(digits)) return { empty: false, value: raw, digits, valid: false, reason: '統編檢查碼錯誤' };
  return { empty: false, value: digits, digits, valid: true };
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/; /* 同 next-import-partners */
function cleanseEmail(v) {
  const raw = str(v).normalize('NFKC').trim();
  if (!raw) return { empty: true, value: '', valid: true };
  const value = raw.toLowerCase();
  return { empty: false, value: EMAIL_RE.test(value) ? value : raw, valid: EMAIL_RE.test(value),
    reason: EMAIL_RE.test(value) ? '' : 'email 格式不正確' };
}

/* ---------- 例外分類（code → 嚴重度/建議動作） ---------- */
const EXCEPTION_CODES = {
  'missing-name':        { severity: 'error',   action: 'manual-review', label: '缺名稱' },
  'missing-id':          { severity: 'error',   action: 'manual-review', label: '缺 id（關聯鍵缺失）' },
  'duplicate-id':        { severity: 'error',   action: 'manual-review', label: 'id 重複' },
  'invalid-phone':       { severity: 'error',   action: 'manual-review', label: '電話格式錯誤' },
  'invalid-taxid':       { severity: 'error',   action: 'manual-review', label: '統編錯誤' },
  'invalid-email':       { severity: 'error',   action: 'manual-review', label: 'email 格式錯誤' },
  'invalid-rate':        { severity: 'error',   action: 'manual-review', label: '折數超出範圍' },
  'duplicate-exact':     { severity: 'warning', action: 'merge-candidate', label: '同名稱+電話重複' },
  'same-taxid':          { severity: 'warning', action: 'merge-candidate', label: '同統編不同名稱' },
  'same-phone-diff-name':{ severity: 'warning', action: 'manual-review', label: '同電話不同名稱' },
  'same-name-diff-phone':{ severity: 'warning', action: 'manual-review', label: '同名稱不同電話' },
  'missing-phone':       { severity: 'warning', action: 'manual-review', label: '缺電話（去重鍵弱）' },
  'missing-taxid':       { severity: 'warning', action: 'manual-review', label: '供應商缺統編' },
  'orphan-reference':    { severity: 'error',   action: 'manual-review', label: '引用指向不存在主檔' },
  'referenced-exception':{ severity: 'high',    action: 'manual-review', label: '被單據引用且屬重複/例外（合併前須改指向）' }
};

/* ---------- 主淨化（dry-run，唯讀） ---------- */
/* kind: 'supplier'|'customer'；records: 主檔陣列（不修改）；
   opts: { now: ISO字串(注入供確定性), actor, references:[{label, ids:[]}] } */
function cleansePartners(kind, records, opts) {
  opts = opts || {};
  if (kind !== 'supplier' && kind !== 'customer') {
    return { ok: false, kind, error: '未知類型：' + kind + '（須 supplier/customer）',
      suggestions: [], exceptions: [], stats: null, audit: null, dryRun: true };
  }
  const list = Array.isArray(records) ? records : [];
  const now = opts.now || new Date().toISOString();
  const actor = opts.actor || 'next21-master-cleanse(dry-run)';
  const refs = Array.isArray(opts.references) ? opts.references : [];
  const referencedIds = new Map(); /* id -> [label...] */
  refs.forEach(r => (Array.isArray(r && r.ids) ? r.ids : []).forEach(id => {
    if (!referencedIds.has(id)) referencedIds.set(id, []);
    referencedIds.get(id).push((r && r.label) || 'reference');
  }));

  const suggestions = [], exceptions = [];
  const byCode = {};
  let excSeq = 0;
  function addException(index, rec, field, code, message, extra) {
    const meta = EXCEPTION_CODES[code] || { severity: 'warning', action: 'manual-review', label: code };
    byCode[code] = (byCode[code] || 0) + 1;
    exceptions.push(Object.assign({
      exceptionId: 'EXC-' + kind.slice(0, 3).toUpperCase() + '-' + String(++excSeq).padStart(3, '0'),
      kind, index, recordId: rec && rec.id != null ? rec.id : null,
      field, code, label: meta.label, severity: meta.severity, action: meta.action,
      message, reversible: true /* 只進佇列不刪不改，人工處理前原資料完好 */
    }, extra || {}));
  }

  /* 第一輪：逐筆正規化建議 + 欄位級例外 */
  const seenKey = new Map(), seenId = new Map(), seenTaxId = new Map(),
        seenPhone = new Map(), seenName = new Map();
  const verdicts = list.map((rec, index) => {
    const r = (rec && typeof rec === 'object') ? rec : {};
    const changes = [];
    let hasError = false, hasWarning = false, isDuplicate = false;
    const flag = (field, code, msg, extra) => {
      addException(index, r, field, code, msg, extra);
      if (EXCEPTION_CODES[code].severity === 'error') hasError = true; else hasWarning = true;
      if (code === 'duplicate-exact') isDuplicate = true;
    };
    const suggest = (field, from, to, rule) => {
      if (str(from) !== str(to)) changes.push({ field, from: from == null ? '' : from, to, rule });
    };

    if (r.id == null || str(r.id).trim() === '') flag('id', 'missing-id', '缺 id，無法被單據穩定引用');
    else if (seenId.has(r.id)) flag('id', 'duplicate-id', 'id 與第 ' + seenId.get(r.id) + ' 筆重複：' + r.id, { firstIndex: seenId.get(r.id) });
    else seenId.set(r.id, index);

    const name = cleanseName(r.name);
    if (!name) flag('name', 'missing-name', '名稱必填（正規化後為空）');
    else suggest('name', r.name, name, 'NFKC全半形/去零寬/空白壓縮');

    const phone = cleansePhone(r.phone);
    if (phone.empty) flag('phone', 'missing-phone', '缺電話，去重鍵僅剩名稱，人工確認');
    else if (!phone.valid) flag('phone', 'invalid-phone', '電話格式錯誤（' + phone.reason + '）：' + str(r.phone));
    else suggest('phone', r.phone, phone.value, '+886→0/去分隔符/分機#ext');

    const email = cleanseEmail(r.email);
    if (!email.empty && !email.valid) flag('email', 'invalid-email', 'email 格式錯誤：' + str(r.email));
    else if (!email.empty) suggest('email', r.email, email.value, 'NFKC/trim/小寫');

    let taxDigits = '';
    if (kind === 'supplier' || str(r.taxId).trim() !== '') {
      const tax = cleanseTaxId(r.taxId);
      if (tax.empty) { if (kind === 'supplier') flag('taxId', 'missing-taxid', '供應商缺統編（個人/免開票請人工註記）'); }
      else if (!tax.valid) flag('taxId', 'invalid-taxid', tax.reason + '：' + str(r.taxId));
      else { taxDigits = tax.digits; suggest('taxId', r.taxId, tax.value, 'NFKC全形數字/去分隔符'); }
    }

    /* 折數語意同 next-import-partners templates：supplier payRate (0,100]、customer discountRate [0,100] */
    const rateField = kind === 'supplier' ? 'payRate' : 'discountRate';
    if (r[rateField] != null && str(r[rateField]).trim() !== '') {
      const n = Number(r[rateField]);
      const bad = !isFinite(n) || (kind === 'supplier' ? (n <= 0 || n > 100) : (n < 0 || n > 100));
      if (bad) flag(rateField, 'invalid-rate', rateField + ' 超出範圍：' + str(r[rateField]));
    }

    /* 去重（名稱+電話，partnerKey 同匯入模組）與近似重複提示——只標候選，絕不自動合併/刪除 */
    const key = partnerKey(name, phone.digits || r.phone);
    if (name && !phone.empty && phone.valid) {
      if (seenKey.has(key)) {
        flag('name+phone', 'duplicate-exact',
          '與第 ' + seenKey.get(key) + ' 筆同名稱+電話，建議人工確認後合併（保留首筆）',
          { firstIndex: seenKey.get(key), key });
      } else seenKey.set(key, index);
    }
    if (taxDigits) {
      if (seenTaxId.has(taxDigits) && seenTaxId.get(taxDigits).nameKey !== normName(name)) {
        flag('taxId', 'same-taxid', '統編 ' + taxDigits + ' 與第 ' + seenTaxId.get(taxDigits).index + ' 筆相同但名稱不同',
          { firstIndex: seenTaxId.get(taxDigits).index });
      } else if (!seenTaxId.has(taxDigits)) seenTaxId.set(taxDigits, { index, nameKey: normName(name) });
    }
    if (phone.valid && phone.digits) {
      if (seenPhone.has(phone.digits) && seenPhone.get(phone.digits).nameKey !== normName(name) && !isDuplicate) {
        flag('phone', 'same-phone-diff-name', '電話 ' + phone.digits + ' 與第 ' + seenPhone.get(phone.digits).index + ' 筆相同但名稱不同（共用電話或重複建檔？）',
          { firstIndex: seenPhone.get(phone.digits).index });
      } else if (!seenPhone.has(phone.digits)) seenPhone.set(phone.digits, { index, nameKey: normName(name) });
    }
    if (name) {
      const nk = normName(name);
      if (seenName.has(nk) && seenName.get(nk).digits !== phone.digits && !isDuplicate) {
        flag('name', 'same-name-diff-phone', '名稱與第 ' + seenName.get(nk).index + ' 筆相同但電話不同（分店或重複建檔？）',
          { firstIndex: seenName.get(nk).index });
      } else if (!seenName.has(nk)) seenName.set(nk, { index, digits: phone.digits });
    }

    const verdict = isDuplicate ? 'duplicate'
      : (hasError || hasWarning) ? 'exception'
      : changes.length ? 'fixable' : 'pass';
    suggestions.push({ index, id: r.id != null ? r.id : null, name: name || str(r.name),
      verdict, changes, key });
    return verdict;
  });

  /* 第二輪：關聯完整性——被引用的 duplicate/exception 升 high；orphan 引用進佇列 */
  const masterIds = new Set(list.map(r => r && r.id).filter(id => id != null && str(id).trim() !== ''));
  suggestions.forEach(s => {
    if (s.id != null && referencedIds.has(s.id) && (s.verdict === 'duplicate' || s.verdict === 'exception')) {
      addException(s.index, list[s.index], 'id', 'referenced-exception',
        '此筆被「' + referencedIds.get(s.id).join('、') + '」引用且判定 ' + s.verdict +
        '，合併/刪除前須先改單據指向，禁止直接刪', { referencedBy: referencedIds.get(s.id).slice() });
    }
  });
  refs.forEach(r => (Array.isArray(r && r.ids) ? r.ids : []).forEach(id => {
    if (!masterIds.has(id)) {
      addException(-1, null, 'id', 'orphan-reference',
        '「' + ((r && r.label) || 'reference') + '」引用不存在的主檔 id：' + id,
        { recordId: id, referencedBy: [(r && r.label) || 'reference'] });
    }
  }));

  const count = v => verdicts.filter(x => x === v).length;
  const stats = {
    kind, key: KEYS[kind], total: list.length,
    pass: count('pass'), fixable: count('fixable'),
    duplicate: count('duplicate'), exception: count('exception'),
    exceptionQueue: exceptions.length, byCode,
    qualifiedBefore: count('pass'),
    qualifiedAfter: count('pass') + count('fixable'),
    qualifiedRateBefore: pct(count('pass'), list.length),
    qualifiedRateAfter: pct(count('pass') + count('fixable'), list.length),
    changesSuggested: suggestions.reduce((a, s) => a + s.changes.length, 0)
  };
  const inputHash = fnv1a64(JSON.stringify(list));
  const audit = {
    runId: 'cleanse-' + kind + '-' + inputHash.slice(0, 10),
    ts: now, actor, mode: 'dry-run', kind, storageKey: KEYS[kind],
    inputHash, total: list.length,
    qualifiedRateBefore: stats.qualifiedRateBefore,
    qualifiedRateAfter: stats.qualifiedRateAfter,
    exceptionQueue: exceptions.length, byCode,
    writes: 0, deletes: 0, reversible: true,
    note: 'dry-run 只產建議/例外佇列，未寫真資料；套用前須備份+核准（planApply gate）',
    entries: [
      { seq: 1, ts: now, action: 'cleanse.dryrun.start', kind, total: list.length, inputHash },
      { seq: 2, ts: now, action: 'cleanse.dryrun.report', kind,
        pass: stats.pass, fixable: stats.fixable, duplicate: stats.duplicate,
        exception: stats.exception, exceptionQueue: exceptions.length },
      { seq: 3, ts: now, action: 'cleanse.dryrun.finish', kind, writes: 0, deletes: 0 }
    ]
  };
  return { ok: true, kind, dryRun: true, suggestions, exceptions, stats, audit };
}

/* 供客合併報表（淨化前後） */
function cleanseAll(input, opts) {
  input = input || {}; opts = opts || {};
  const supplier = cleansePartners('supplier', input.suppliers || [],
    Object.assign({}, opts, { references: (opts.references || {}).supplier || [] }));
  const customer = cleansePartners('customer', input.customers || [],
    Object.assign({}, opts, { references: (opts.references || {}).customer || [] }));
  const total = supplier.stats.total + customer.stats.total;
  const qb = supplier.stats.qualifiedBefore + customer.stats.qualifiedBefore;
  const qa = supplier.stats.qualifiedAfter + customer.stats.qualifiedAfter;
  return { ok: true, dryRun: true, supplier, customer,
    stats: { total, qualifiedBefore: qb, qualifiedAfter: qa,
      qualifiedRateBefore: pct(qb, total), qualifiedRateAfter: pct(qa, total),
      exceptionQueue: supplier.exceptions.length + customer.exceptions.length,
      duplicate: supplier.stats.duplicate + customer.stats.duplicate,
      fixable: supplier.stats.fixable + customer.stats.fixable } };
}

/* 套用計畫 gate：無備份證明/無核准一律擋；即使通過也只回計畫、不執行（執行屬另案 R2 核准） */
function planApply(result, opts) {
  opts = opts || {};
  if (!result || result.dryRun !== true || !result.stats) {
    return { ok: false, blocked: true, executed: false, reason: '須先跑 dry-run 產出報表才可談套用' };
  }
  if (opts.backupVerified !== true) {
    return { ok: false, blocked: true, executed: false,
      reason: '無備份不可逆禁止執行真資料：須先完成備份並驗證可還原（backupVerified=true）' };
  }
  if (!opts.approvedBy) {
    return { ok: false, blocked: true, executed: false,
      reason: 'R2 套用須軍師+Jesus 核准（approvedBy 必填）' };
  }
  const s = result.stats;
  return { ok: true, blocked: false, executed: false,
    plan: { kind: result.kind, storageKey: s.key, approvedBy: opts.approvedBy,
      backupVerified: true, autoFixRecords: s.fixable,
      changesSuggested: s.changesSuggested,
      manualQueue: result.exceptions.length,
      mergeCandidates: s.duplicate,
      steps: ['備份現行主檔並驗證還原', '僅套用 fixable 正規化建議（逐欄 from→to）',
        'duplicate/exception 人工處理（被引用者先改指向）', '重跑 dry-run 確認合格率',
        '寫 audit log（runId/inputHash/操作者/前後合格率）'] },
    note: '本模組不執行套用；執行須另案施工並走 R2 核准' };
}

/* 淨化前後報表（Markdown，PM/軍師審閱用） */
function renderReportMarkdown(all) {
  const line = (label, r) => {
    const s = r.stats;
    return '| ' + label + ' | ' + s.total + ' | ' + s.pass + ' | ' + s.fixable + ' | ' +
      s.duplicate + ' | ' + s.exception + ' | ' + s.qualifiedRateBefore + '% | ' +
      s.qualifiedRateAfter + '% | ' + s.exceptionQueue + ' |';
  };
  const codes = r => Object.keys(r.stats.byCode).sort()
    .map(c => '- `' + c + '`（' + (EXCEPTION_CODES[c] || {}).label + '）：' + r.stats.byCode[c]).join('\n') || '- （無）';
  return [
    '# 主檔淨化 dry-run 報表（唯讀，未寫真資料）', '',
    '| 主檔 | 總筆數 | pass | fixable | duplicate | exception | 合格率(前) | 合格率(套用建議後) | 例外佇列 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    line('供應商', all.supplier), line('客戶', all.customer),
    '| **合計** | **' + all.stats.total + '** | | **' + all.stats.fixable + '** | **' +
      all.stats.duplicate + '** | | **' + all.stats.qualifiedRateBefore + '%** | **' +
      all.stats.qualifiedRateAfter + '%** | **' + all.stats.exceptionQueue + '** |', '',
    '## 例外分類（供應商）', codes(all.supplier), '',
    '## 例外分類（客戶）', codes(all.customer), '',
    '> 可逆保證：本報表僅為建議與例外佇列，未刪除/未修改任何主檔；' +
    '套用前須備份驗證+核准（planApply gate），被單據引用之重複/例外筆合併前須先改指向。'
  ].join('\n');
}

const api = { cleansePartners, cleanseAll, planApply, renderReportMarkdown,
  cleanseName, cleansePhone, cleanseTaxId, cleanseEmail, taxIdCheckOk,
  EXCEPTION_CODES, KEYS, reusesImportPartners: !!P };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.Next21MasterCleanse = api;

/* ---------- 自測：模擬 50 筆含髒資料（供應商 25 + 客戶 25） ---------- */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const NOW = '2026-12-22T18:33:00+08:00';

  /* 單位：統編檢查碼（含第7碼=7特殊規則：12345675 與 12345676 皆合格） */
  assert.ok(taxIdCheckOk('22099131') && taxIdCheckOk('04595257'), '已知統編合格');
  assert.ok(taxIdCheckOk('12345675') && taxIdCheckOk('12345676'), '第7碼7特殊規則');
  assert.ok(!taxIdCheckOk('22099132') && !taxIdCheckOk('1234567') && !taxIdCheckOk('abcdefgh'), '錯碼/長度擋');
  assert.strictEqual(cleanseTaxId('２２０９９１３１').value, '22099131', '全形統編正規化');
  /* 單位：名稱/電話正規化 */
  assert.strictEqual(cleanseName('　ＡＢＣ　 出版社 '), 'ABC 出版社', '全半形+空白');
  assert.strictEqual(cleansePhone('+886 912-345-678').value, '0912345678', '+886 手機');
  assert.strictEqual(cleansePhone('(02)1234-5678 分機 12').value, '0212345678#12', '市話+分機');
  assert.ok(!cleansePhone('12345').valid && !cleansePhone('09-abc').valid, '壞電話擋');
  assert.ok(cleansePhone('').empty, '空電話不判格式錯');

  /* 供應商 25：10乾淨/3名稱髒/3電話髒/2重複/2統編錯/1電話錯/1缺名/1同統編/1同電話/1 email錯 */
  const validTax = ['22099131', '04595257', '87654322', '11111117', '30414174',
    '98765438', '55555550', '24681358', '13579243', '10203047',
    '99887769', '11223345', '55667788', '33445567', '12345676', '12345675'];
  const suppliers = [];
  for (let i = 0; i < 10; i++) suppliers.push({ id: 'SUP-' + i, name: '乾淨供應商' + i,
    phone: '09120000' + String(10 + i), email: 'sup' + i + '@example.com',
    taxId: validTax[i], payRate: 70 });
  suppliers.push({ id: 'SUP-10', name: '　全形　出版社 ', phone: '0912000020', taxId: validTax[10], payRate: 70 });
  suppliers.push({ id: 'SUP-11', name: 'ＡＢＣ書局', phone: '0912000021', taxId: validTax[11], payRate: 70 });
  suppliers.push({ id: 'SUP-12', name: '多  空格  公司', phone: '0912000022', taxId: validTax[12], payRate: 70 });
  suppliers.push({ id: 'SUP-13', name: '國際碼公司', phone: '+886 912-000-023', taxId: validTax[13], payRate: 70 });
  suppliers.push({ id: 'SUP-14', name: '分隔符公司', phone: '0912-000-024', taxId: validTax[14], payRate: 70 });
  suppliers.push({ id: 'SUP-15', name: '市話公司', phone: '(02) 1234-5678', taxId: validTax[15], payRate: 70 });
  suppliers.push({ id: 'SUP-DUP1', name: '乾淨供應商0', phone: '0912-000-010', taxId: validTax[0], payRate: 70 });
  suppliers.push({ id: 'SUP-DUP2', name: '乾淨供應商1 ', phone: '+886912000011', taxId: validTax[1], payRate: 70 });
  suppliers.push({ id: 'SUP-18', name: '統編錯甲', phone: '0912000028', taxId: '22099132', payRate: 70 });
  suppliers.push({ id: 'SUP-19', name: '統編短乙', phone: '0912000029', taxId: '1234567', payRate: 70 });
  suppliers.push({ id: 'SUP-20', name: '電話錯公司', phone: '12345', taxId: '20240106', payRate: 70 });
  suppliers.push({ id: 'SUP-21', name: '  ', phone: '0912000031', taxId: '30303038', payRate: 70 });
  suppliers.push({ id: 'SUP-22', name: '同統編異名公司', phone: '0912000032', taxId: validTax[2], payRate: 70 });
  suppliers.push({ id: 'SUP-23', name: '同電話異名公司', phone: suppliers[3].phone, taxId: '40404041', payRate: 70 });
  suppliers.push({ id: 'SUP-24', name: '信箱錯公司', phone: '0912000034', email: 'not-an-email', taxId: '60606066', payRate: 70 });
  assert.strictEqual(suppliers.length, 25, '供應商模擬 25 筆');

  /* 客戶 25：12乾淨/4可修/2重複/2電話錯/1缺名/1 email錯/1缺id/1 id重複/1同名異電話 */
  const customers = [];
  for (let i = 0; i < 12; i++) customers.push({ id: 'CUS-' + i, name: '乾淨客戶' + i,
    phone: '09330000' + String(10 + i), email: 'cus' + i + '@example.com', discountRate: 10 });
  customers.push({ id: 'CUS-12', name: '　空白客戶 ', phone: '0933000022', discountRate: 0 });
  customers.push({ id: 'CUS-13', name: 'ＸＹＺ書店', phone: '0933000023', discountRate: 0 });
  customers.push({ id: 'CUS-14', name: '全形電話客戶', phone: '０９３３００００２４', discountRate: 0 });
  customers.push({ id: 'CUS-15', name: '大寫信箱客戶', phone: '0933000025', email: 'Shop@Example.COM', discountRate: 0 });
  customers.push({ id: 'CUS-DUP1', name: '乾淨客戶0', phone: '0933-000-010', discountRate: 10 });
  customers.push({ id: 'CUS-DUP2', name: '乾淨客戶1', phone: '+886 933 000 011', discountRate: 10 });
  customers.push({ id: 'CUS-18', name: '電話太短', phone: '0912', discountRate: 0 });
  customers.push({ id: 'CUS-19', name: '電話含字', phone: '09-abcd-efgh', discountRate: 0 });
  customers.push({ id: 'CUS-20', name: '', phone: '0933000030', discountRate: 0 });
  customers.push({ id: 'CUS-21', name: '信箱錯客戶', phone: '0933000031', email: 'a@b', discountRate: 0 });
  customers.push({ name: '缺id客戶', phone: '0933000032', discountRate: 0 });
  customers.push({ id: 'CUS-0', name: 'id重複客戶', phone: '0933000033', discountRate: 0 });
  customers.push({ id: 'CUS-24', name: '乾淨客戶2', phone: '0933999999', discountRate: 0 });
  assert.strictEqual(customers.length, 25, '客戶模擬 25 筆');

  const snapshot = JSON.stringify({ suppliers, customers });
  const all = cleanseAll({ suppliers, customers }, { now: NOW, actor: 'selftest',
    references: {
      supplier: [{ label: '採購單', ids: ['SUP-0', 'SUP-DUP1', 'SUP-GHOST'] }],
      customer: [{ label: '客訂單', ids: ['CUS-0', 'CUS-18'] }]
    } });
  assert.strictEqual(JSON.stringify({ suppliers, customers }), snapshot, '輸入未被修改（唯讀 dry-run）');
  assert.ok(api.reusesImportPartners, '複用 next-import-partners 邏輯');

  const ss = all.supplier.stats, cs = all.customer.stats;
  assert.deepStrictEqual([ss.total, ss.pass, ss.fixable, ss.duplicate, ss.exception],
    [25, 10, 6, 2, 7], '供應商判定 10/6/2/7，實 ' + JSON.stringify(ss));
  assert.deepStrictEqual([cs.total, cs.pass, cs.fixable, cs.duplicate, cs.exception],
    [25, 12, 4, 2, 7], '客戶判定 12/4/2/7，實 ' + JSON.stringify(cs));
  assert.strictEqual(ss.qualifiedRateBefore, 40, '供應商合格率前 40%');
  assert.strictEqual(ss.qualifiedRateAfter, 64, '供應商合格率後 64%');
  assert.strictEqual(cs.qualifiedRateBefore, 48, '客戶合格率前 48%');
  assert.strictEqual(cs.qualifiedRateAfter, 64, '客戶合格率後 64%');
  assert.strictEqual(all.stats.total, 50, '合計 50 筆');
  assert.strictEqual(all.stats.qualifiedRateBefore, 44, '合計合格率前 44%');
  assert.strictEqual(all.stats.qualifiedRateAfter, 64, '合計合格率後 64%');

  /* 例外分類計數 */
  assert.strictEqual(ss.byCode['duplicate-exact'], 2, '供 duplicate-exact=2');
  assert.strictEqual(ss.byCode['invalid-taxid'], 2, '供 invalid-taxid=2');
  assert.strictEqual(ss.byCode['invalid-phone'], 1, '供 invalid-phone=1');
  assert.strictEqual(ss.byCode['missing-name'], 1, '供 missing-name=1');
  assert.strictEqual(ss.byCode['same-taxid'], 1, '供 same-taxid=1');
  assert.strictEqual(ss.byCode['same-phone-diff-name'], 1, '供 same-phone=1');
  assert.strictEqual(ss.byCode['invalid-email'], 1, '供 invalid-email=1');
  assert.strictEqual(ss.byCode['referenced-exception'], 1, '供被引用重複升 high=1');
  assert.strictEqual(ss.byCode['orphan-reference'], 1, '供 orphan=1');
  assert.strictEqual(cs.byCode['duplicate-exact'], 2, '客 duplicate-exact=2');
  assert.strictEqual(cs.byCode['invalid-phone'], 2, '客 invalid-phone=2');
  assert.strictEqual(cs.byCode['missing-id'], 1, '客 missing-id=1');
  assert.strictEqual(cs.byCode['duplicate-id'], 1, '客 duplicate-id=1');
  assert.strictEqual(cs.byCode['same-name-diff-phone'], 1, '客 same-name=1');
  assert.strictEqual(cs.byCode['referenced-exception'], 2, '客被引用例外=2（CUS-0 id重複筆+CUS-18 電話錯）');
  assert.ok(all.supplier.exceptions.every(e => e.exceptionId && e.code && e.severity && e.action && e.reversible),
    '例外佇列結構完整且可逆');
  const high = all.supplier.exceptions.find(e => e.code === 'referenced-exception');
  assert.strictEqual(high.severity, 'high', '被引用例外 severity=high');
  assert.strictEqual(high.recordId, 'SUP-DUP1', '被引用重複筆正確');

  /* 建議內容：from→to 可稽核、fixable 才有 changes、pass 無 changes */
  const fix = all.supplier.suggestions.find(s => s.id === 'SUP-13');
  assert.deepStrictEqual(fix.changes, [{ field: 'phone', from: '+886 912-000-023', to: '0912000023', rule: '+886→0/去分隔符/分機#ext' }], '電話建議 from→to');
  assert.ok(all.supplier.suggestions.filter(s => s.verdict === 'pass').every(s => s.changes.length === 0), 'pass 無建議變更');

  /* audit log 結構 + 確定性 runId */
  const audit = all.supplier.audit;
  assert.ok(audit.runId && audit.inputHash && audit.mode === 'dry-run' && audit.writes === 0 && audit.deletes === 0, 'audit 結構');
  assert.strictEqual(cleansePartners('supplier', suppliers, { now: NOW }).audit.runId, audit.runId, 'runId 確定性');
  assert.strictEqual(audit.entries.length, 3, 'audit entries 三段');

  /* planApply gate：無備份擋、無核准擋、齊備也只回計畫不執行 */
  assert.ok(planApply(all.supplier, {}).blocked, '無備份擋套用');
  assert.ok(/無備份不可逆/.test(planApply(all.supplier, {}).reason), '擋下理由明示無備份不可逆');
  assert.ok(planApply(all.supplier, { backupVerified: true }).blocked, '無核准擋套用');
  const plan = planApply(all.supplier, { backupVerified: true, approvedBy: 'Jesus+軍師' });
  assert.ok(plan.ok && plan.executed === false && plan.plan.autoFixRecords === 6, '齊備只回計畫不執行');
  assert.ok(planApply(null, { backupVerified: true, approvedBy: 'x' }).blocked, '無 dry-run 擋');

  /* 邊界：空主檔、未知 kind、折數超界、缺電話/缺統編 warning */
  const empty = cleansePartners('customer', [], { now: NOW });
  assert.ok(empty.ok && empty.stats.total === 0 && empty.stats.qualifiedRateAfter === 100, '空主檔合格率 100');
  assert.ok(!cleansePartners('nope', []).ok, '未知 kind 擋');
  const misc = cleansePartners('supplier', [
    { id: 'X1', name: '折數超界', phone: '0912000099', taxId: '22099131', payRate: 150 },
    { id: 'X2', name: '缺電話缺統編', phone: '', taxId: '', payRate: 70 }
  ], { now: NOW });
  assert.strictEqual(misc.stats.byCode['invalid-rate'], 1, '折數超界分類');
  assert.strictEqual(misc.stats.byCode['missing-phone'], 1, '缺電話分類');
  assert.strictEqual(misc.stats.byCode['missing-taxid'], 1, '缺統編分類');

  /* 報表 markdown 含前後合格率 */
  const md = renderReportMarkdown(all);
  assert.ok(md.indexOf('44%') >= 0 && md.indexOf('64%') >= 0 && md.indexOf('未寫真資料') >= 0, '報表含前後合格率');

  console.log('next21-master-cleanse selftest PASS (50筆模擬 合格率 44%→64%, 例外佇列 ' +
    all.stats.exceptionQueue + ')');
}
})(typeof window !== 'undefined' ? window : globalThis);
