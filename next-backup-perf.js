/**
 * next-backup-perf.js — 知識達文化圖書銷售系統 自動備份排程 + 復原演練 + 效能檢查
 * 作者：三多利 PM 子任務自寫（QQK NVIDIA Qwen4 qwen/qwen4-35b-a3b free 已呼叫，
 *       回傳 content 為空，依分工指示改自寫並註明；未用付費模型）
 *
 * 任務 5（效能與備份）：
 *   1. 自動備份排程設計：間隔設定（小時）、到期檢查、快照產生/下載 JSON、
 *      保留份數（索引 pruning）。
 *   2. 復原演練：把備份還原到暫存物件驗證筆數/總額/checksum，
 *      絕不覆寫真資料（不寫 storage）。
 *   3. 效能檢查：localStorage 用量估算、資料筆數、檔案大小提示。
 *
 * PM 整合方式（本模組不自動 mount、不改四頁 HTML）：
 *   script 載入後呼叫 TwBookPosBackupPerf.mountBackupPerfPanel({ storage: localStorage })；
 *   或頁面啟動時呼叫 maybeAutoBackup(localStorage) 檢查到期，
 *   到期時回傳 snapshot，由頁面提示使用者下載（見誠實限制）。
 *
 * 誠實限制：
 *   - 瀏覽器頁面未開啟時不會執行任何排程；「自動備份」是頁面開啟時檢查到期，
 *     不是背景常駐排程，也不能保證靜默存檔到使用者電腦（下載需使用者手勢/
 *     瀏覽器允許），所以設計為「到期產生快照 + 明確提示下載」。
 *   - 備份索引只存中繼資料（時間/大小/checksum），不把整份備份再塞回
 *     localStorage（會吃光約 5MB 配額、且與原資料同生共死不算備份）；
 *     真備份檔是下載的 JSON，請存到裝置外（雲端硬碟/隨身碟）。
 *   - localStorage 配額各瀏覽器不同（常見約 5MB/來源），用量為估算值。
 *   - 快照不含 session token / 後端設定 / 佇列（排除清單），還原後需重新登入。
 *   - 復原演練只驗證「備份檔可還原且筆數/總額對得上」，不做真還原；
 *     真還原應由 PM 整合時加二次確認後另行實作。
 */
'use strict';

;(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TwBookPosBackupPerf = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  var SETTINGS_KEY = 'twBookPosBackupSettingsV1';
  var META_KEY = 'twBookPosBackupMetaV1';
  var EXCLUDE_KEYS = [
    'twBookPosSupabaseSessionV1',   // session token，絕不備份
    'twBookPosBackendConfigV1',     // 後端設定（含 key 欄位）
    'twBookPosBackendQueueV1',      // 待送佇列
    SETTINGS_KEY,                   // 備份設定本身（避免還原時互相覆蓋排程）
    META_KEY                        // 備份索引本身
  ];
  var DEFAULT_SETTINGS = { enabled: true, intervalHours: 24, keepCount: 7, lastBackupAt: '', nextDueAt: '' };
  var DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024;
  var SNAPSHOT_APP = 'knowder-tw-book-pos';
  var SNAPSHOT_VERSION = 1;

  // 已知資料 key 的中文標籤與金額欄位（效能/演練筆數統計用；未知 key 仍會備份）
  var KNOWN_KEYS = {
    'twBookPosCatalogV1': '書目/商品',
    'twBookPosSalesV1': '銷售',
    'twBookPosDailyV1': '日結',
    'twBookPosCustomersV1': '客戶',
    'twBookPosMembersV1': '會員',
    'twBookPosSuppliersV1': '供應商',
    'twBookPosPurchaseOrdersV1': '進貨單',
    'twBookPosSupplierReturnsV1': '供應商退貨',
    'twBookPosSalesReturnsV1': '銷貨退回',
    'twBookPosReceivablesV1': '應收',
    'twBookPosLedgerV1': '異動台帳',
    'twBookPosStocktakesV1': '盤點',
    'twBookPosPreordersV1': '客訂',
    'twBookPosTransfersV1': '調撥',
    'twBookPosShopOrdersV1': '網路書店訂單',
    'twBookPosInvoicesV1': '發票紀錄',
    'twBookPosPromosV1': '促銷',
    'twBookPosStoresV1': '門市',
    'twBookPosWarehousesV1': '倉庫',
    'twBookPosStaffV1': '員工'
  };
  var AMOUNT_FIELDS = ['total', 'grandTotal', 'amount', 'payable', 'totalAmount'];

  /* ── 基礎純函數 ─────────────────────────────────────────── */

  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  /** 是否納入備份：twBookPos* / knowder* 且不在排除清單 */
  function isBackupKey(key) {
    if (typeof key !== 'string') return false;
    if (key.indexOf('twBookPos') !== 0 && key.indexOf('knowder') !== 0) return false;
    return EXCLUDE_KEYS.indexOf(key) === -1;
  }

  /** djb2 hash（與 next-autosync / next-realtime 一致） */
  function hashValue(str) {
    if (typeof str !== 'string') str = String(str == null ? '' : str);
    var hash = 5381;
    for (var i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
    }
    return String(hash >>> 0);
  }

  /** UTF-8 位元組估算（TextEncoder 優先，退回 unescape 法） */
  function utf8Bytes(str) {
    var s = String(str == null ? '' : str);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(s).length;
    }
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length; }
  }

  /** localStorage 實際佔用估算：多數瀏覽器以 UTF-16 存，key+value 各 2 bytes/字元 */
  function storageBytes(key, value) {
    return (String(key).length + String(value == null ? '' : value).length) * 2;
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  /** 列舉 storage 所有 key（支援 localStorage 介面與一般物件） */
  function listKeys(storage) {
    var keys = [];
    if (!storage) return keys;
    if (typeof storage.key === 'function' && typeof storage.length === 'number') {
      for (var i = 0; i < storage.length; i++) {
        var k = storage.key(i);
        if (k) keys.push(k);
      }
    } else if (isPlainObject(storage)) {
      keys = Object.keys(storage);
    }
    return keys;
  }

  function safeGet(storage, key) {
    try {
      if (storage && typeof storage.getItem === 'function') return storage.getItem(key);
      return isPlainObject(storage) && key in storage ? storage[key] : null;
    } catch (e) { return null; }
  }

  function tryParseJson(raw) {
    if (typeof raw !== 'string') return { ok: false, value: null };
    try { return { ok: true, value: JSON.parse(raw) }; } catch (e) { return { ok: false, value: null }; }
  }

  /**
   * 筆數統計：陣列取長度；物件找常見陣列欄位；其餘物件取 key 數。
   * 回傳 null 代表無法判讀（非 JSON / 純值）。
   */
  function countRecords(parsed) {
    if (Array.isArray(parsed)) return parsed.length;
    if (isPlainObject(parsed)) {
      var fields = ['items', 'books', 'products', 'sales', 'orders', 'records', 'list', 'data'];
      for (var i = 0; i < fields.length; i++) {
        if (Array.isArray(parsed[fields[i]])) return parsed[fields[i]].length;
      }
      return Object.keys(parsed).length;
    }
    return null;
  }

  /** 金額總計：陣列逐筆取第一個可判讀的金額欄位加總；無金額回 null */
  function sumAmounts(parsed) {
    var arr = null;
    if (Array.isArray(parsed)) arr = parsed;
    else if (isPlainObject(parsed)) {
      var fields = ['items', 'sales', 'orders', 'records', 'list', 'data'];
      for (var i = 0; i < fields.length; i++) {
        if (Array.isArray(parsed[fields[i]])) { arr = parsed[fields[i]]; break; }
      }
    }
    if (!arr) return null;
    var total = 0;
    var found = false;
    arr.forEach(function (row) {
      if (!isPlainObject(row)) return;
      for (var j = 0; j < AMOUNT_FIELDS.length; j++) {
        var v = Number(row[AMOUNT_FIELDS[j]]);
        if (isFinite(v) && row[AMOUNT_FIELDS[j]] != null && row[AMOUNT_FIELDS[j]] !== '') {
          total += v; found = true; break;
        }
      }
    });
    return found ? Math.round(total * 100) / 100 : null;
  }

  /** 單一 key 的摘要：筆數 / 總額 / 大小 */
  function summarizeValue(key, raw) {
    var parsed = tryParseJson(raw);
    return {
      key: key,
      label: KNOWN_KEYS[key] || key,
      bytes: storageBytes(key, raw),
      jsonOk: parsed.ok,
      count: parsed.ok ? countRecords(parsed.value) : null,
      totalAmount: parsed.ok ? sumAmounts(parsed.value) : null
    };
  }

  /* ── 備份排程設定 ───────────────────────────────────────── */

  function normalizeSettings(raw) {
    var s = isPlainObject(raw) ? raw : {};
    var interval = Number(s.intervalHours);
    if (!isFinite(interval) || interval <= 0) interval = DEFAULT_SETTINGS.intervalHours;
    interval = Math.max(1, Math.min(24 * 30, Math.round(interval)));
    var keep = Number(s.keepCount);
    if (!isFinite(keep) || keep <= 0) keep = DEFAULT_SETTINGS.keepCount;
    keep = Math.max(1, Math.min(100, Math.round(keep)));
    return {
      enabled: s.enabled !== false,
      intervalHours: interval,
      keepCount: keep,
      lastBackupAt: typeof s.lastBackupAt === 'string' ? s.lastBackupAt : '',
      nextDueAt: typeof s.nextDueAt === 'string' ? s.nextDueAt : ''
    };
  }

  function loadSettings(storage) {
    var parsed = tryParseJson(safeGet(storage, SETTINGS_KEY));
    return normalizeSettings(parsed.ok ? parsed.value : null);
  }

  function saveSettings(storage, settings) {
    var s = normalizeSettings(settings);
    try { storage.setItem(SETTINGS_KEY, JSON.stringify(s)); return { ok: true, settings: s }; }
    catch (e) { return { ok: false, message: '儲存備份設定失敗：' + (e.message || e), settings: s }; }
  }

  /** 下次到期時間（ISO）：以 lastBackupAt + intervalHours 計；無紀錄回 ''（視同到期） */
  function computeNextDueAt(settings) {
    var s = normalizeSettings(settings);
    var last = Date.parse(s.lastBackupAt);
    if (!isFinite(last)) return '';
    return new Date(last + s.intervalHours * 3600 * 1000).toISOString();
  }

  /**
   * 到期檢查：{ due, reason, nextDueAt, overdueMs }
   * 停用 → 不到期；從未備份 → 到期；now >= nextDueAt → 到期。
   */
  function isBackupDue(settings, nowMs) {
    var s = normalizeSettings(settings);
    var now = nowMs != null ? Number(nowMs) : Date.now();
    if (!s.enabled) return { due: false, reason: 'disabled', nextDueAt: computeNextDueAt(s), overdueMs: 0 };
    var nextDueAt = computeNextDueAt(s);
    if (!nextDueAt) return { due: true, reason: 'never-backed-up', nextDueAt: '', overdueMs: 0 };
    var dueMs = Date.parse(nextDueAt);
    if (now >= dueMs) return { due: true, reason: 'interval-elapsed', nextDueAt: nextDueAt, overdueMs: now - dueMs };
    return { due: false, reason: 'not-yet', nextDueAt: nextDueAt, overdueMs: 0 };
  }

  /* ── 快照產生 / 索引 / 保留份數 ─────────────────────────── */

  /** 快照 checksum：對排序後的 key=value 串接取 hash（順序無關、可驗證竄改/截斷） */
  function snapshotChecksum(keysObj) {
    var names = Object.keys(keysObj || {}).sort();
    var parts = names.map(function (k) { return k + '=' + keysObj[k]; });
    return hashValue(parts.join('\n'));
  }

  /**
   * createSnapshot(storage, { now, deviceId }) -> snapshot
   * 只收 isBackupKey 的 key；summary 含每 key 筆數/總額與總量，供演練比對。
   */
  function createSnapshot(storage, options) {
    var opts = options || {};
    var nowMs = opts.now != null ? Number(opts.now) : Date.now();
    var keysObj = {};
    listKeys(storage).forEach(function (k) {
      if (!isBackupKey(k)) return;
      var v = safeGet(storage, k);
      if (typeof v === 'string') keysObj[k] = v;
    });
    var perKey = {};
    var totalBytes = 0;
    Object.keys(keysObj).forEach(function (k) {
      var s = summarizeValue(k, keysObj[k]);
      perKey[k] = { count: s.count, totalAmount: s.totalAmount, bytes: s.bytes, jsonOk: s.jsonOk };
      totalBytes += s.bytes;
    });
    var snapshot = {
      app: SNAPSHOT_APP,
      kind: 'backup',
      version: SNAPSHOT_VERSION,
      createdAt: new Date(nowMs).toISOString(),
      deviceId: opts.deviceId || '',
      keys: keysObj,
      summary: {
        keyCount: Object.keys(keysObj).length,
        totalBytes: totalBytes,
        perKey: perKey
      }
    };
    snapshot.checksum = snapshotChecksum(keysObj);
    snapshot.summary.jsonBytes = utf8Bytes(JSON.stringify(snapshot));
    return snapshot;
  }

  function snapshotFilename(snapshot) {
    var d = new Date(Date.parse(snapshot && snapshot.createdAt) || Date.now());
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    return 'knowder-backup-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.json';
  }

  /**
   * downloadSnapshot(snapshot, { document, URLImpl }) ->
   *   瀏覽器：觸發下載回 { ok:true, filename, jsonBytes }
   *   無 document（Node/測試）：回 { ok:false, reason:'no-document', filename, json }
   *   讓呼叫端自行存檔；不假裝已下載。
   */
  function downloadSnapshot(snapshot, options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var json = JSON.stringify(snapshot, null, 2);
    var filename = snapshotFilename(snapshot);
    if (!doc || typeof Blob === 'undefined') {
      return { ok: false, reason: 'no-document', filename: filename, json: json, jsonBytes: utf8Bytes(json) };
    }
    var urlImpl = opts.URLImpl || (typeof URL !== 'undefined' ? URL : null);
    if (!urlImpl || !urlImpl.createObjectURL) {
      return { ok: false, reason: 'no-object-url', filename: filename, json: json, jsonBytes: utf8Bytes(json) };
    }
    var blob = new Blob([json], { type: 'application/json' });
    var url = urlImpl.createObjectURL(blob);
    var a = doc.createElement('a');
    a.href = url;
    a.download = filename;
    doc.body.appendChild(a);
    a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
    if (urlImpl.revokeObjectURL) {
      setTimeout(function () { try { urlImpl.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 1000);
    }
    return { ok: true, filename: filename, jsonBytes: utf8Bytes(json) };
  }

  /** 保留份數 pruning（純函數）：list 依 createdAt 新到舊排序，保留前 keepCount */
  function pruneBackups(list, keepCount) {
    var keep = Math.max(1, Math.min(100, Math.round(Number(keepCount) || DEFAULT_SETTINGS.keepCount)));
    var sorted = (Array.isArray(list) ? list.slice() : []).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    return { keep: sorted.slice(0, keep), removed: sorted.slice(keep) };
  }

  function loadMeta(storage) {
    var parsed = tryParseJson(safeGet(storage, META_KEY));
    if (parsed.ok && isPlainObject(parsed.value) && Array.isArray(parsed.value.backups)) {
      return parsed.value;
    }
    return { backups: [] };
  }

  /**
   * recordBackup(storage, snapshot) -> { ok, kept, removed, settings }
   * 把快照中繼資料寫入索引（不存整份內容）、依 keepCount pruning、
   * 更新 settings.lastBackupAt / nextDueAt。
   */
  function recordBackup(storage, snapshot) {
    var settings = loadSettings(storage);
    var meta = loadMeta(storage);
    meta.backups.push({
      createdAt: snapshot.createdAt,
      filename: snapshotFilename(snapshot),
      keyCount: snapshot.summary ? snapshot.summary.keyCount : Object.keys(snapshot.keys || {}).length,
      jsonBytes: snapshot.summary ? snapshot.summary.jsonBytes : null,
      checksum: snapshot.checksum || ''
    });
    var pruned = pruneBackups(meta.backups, settings.keepCount);
    meta.backups = pruned.keep;
    settings.lastBackupAt = snapshot.createdAt;
    settings.nextDueAt = computeNextDueAt(settings);
    try {
      storage.setItem(META_KEY, JSON.stringify(meta));
      storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {
      return { ok: false, message: '寫入備份索引失敗：' + (e.message || e), kept: meta.backups, removed: pruned.removed, settings: settings };
    }
    return { ok: true, kept: meta.backups, removed: pruned.removed, settings: settings };
  }

  /**
   * maybeAutoBackup(storage, { now, deviceId }) ->
   *   到期：{ due:true, snapshot, record }（已記錄索引；下載由呼叫端提示使用者）
   *   未到期：{ due:false, reason, nextDueAt }
   */
  function maybeAutoBackup(storage, options) {
    var opts = options || {};
    var nowMs = opts.now != null ? Number(opts.now) : Date.now();
    var settings = loadSettings(storage);
    var check = isBackupDue(settings, nowMs);
    if (!check.due) {
      return { due: false, reason: check.reason, nextDueAt: check.nextDueAt, settings: settings };
    }
    var snapshot = createSnapshot(storage, { now: nowMs, deviceId: opts.deviceId });
    var record = recordBackup(storage, snapshot);
    return {
      due: true, reason: check.reason, snapshot: snapshot, record: record,
      settings: record.settings,
      message: '備份已到期（' + check.reason + '），快照已產生，請下載 JSON 並存到裝置外。'
    };
  }

  /* ── 復原演練（不覆寫真資料）───────────────────────────── */

  /**
   * restoreDrill(snapshotOrJson) -> {
   *   ok, checks: [{name, ok, message}], restoredKeyCount,
   *   perKey: { key: {count, totalAmount, jsonOk} }, warnings: []
   * }
   * 還原到暫存物件後逐 key 驗證：格式、checksum、排除清單、
   * 與 summary 比對筆數/總額。全程不寫任何 storage。
   */
  function restoreDrill(snapshotOrJson) {
    var checks = [];
    var warnings = [];
    function check(name, ok, message) { checks.push({ name: name, ok: !!ok, message: message }); return !!ok; }

    var snapshot = snapshotOrJson;
    if (typeof snapshotOrJson === 'string') {
      var parsed = tryParseJson(snapshotOrJson);
      if (!check('json-parse', parsed.ok, parsed.ok ? '備份檔 JSON 可解析' : '備份檔不是合法 JSON（可能截斷或損壞）')) {
        return { ok: false, checks: checks, restoredKeyCount: 0, perKey: {}, warnings: warnings };
      }
      snapshot = parsed.value;
    }

    var formatOk = isPlainObject(snapshot) && snapshot.app === SNAPSHOT_APP &&
      snapshot.kind === 'backup' && isPlainObject(snapshot.keys);
    check('format', formatOk,
      formatOk ? '格式正確（' + SNAPSHOT_APP + ' backup v' + snapshot.version + '，建立於 ' + snapshot.createdAt + '）'
               : '格式不符：不是本系統的備份檔');
    if (!formatOk) {
      return { ok: false, checks: checks, restoredKeyCount: 0, perKey: {}, warnings: warnings };
    }
    if (snapshot.version !== SNAPSHOT_VERSION) {
      warnings.push('備份版本 v' + snapshot.version + ' 與目前 v' + SNAPSHOT_VERSION + ' 不同，演練仍繼續，請人工確認相容性。');
    }

    // 排除清單檢查：備份檔不應含 session 等敏感 key；含了就標記且演練不還原該 key
    var forbidden = Object.keys(snapshot.keys).filter(function (k) {
      return EXCLUDE_KEYS.indexOf(k) !== -1;
    });
    check('no-secret-keys', forbidden.length === 0,
      forbidden.length === 0 ? '不含 session/設定等敏感 key'
        : '警告：備份檔含敏感 key（' + forbidden.join(', ') + '），演練已略過，請勿散布此檔');

    // checksum 驗證
    if (snapshot.checksum) {
      var actual = snapshotChecksum(snapshot.keys);
      check('checksum', actual === snapshot.checksum,
        actual === snapshot.checksum ? 'checksum 相符，內容未被竄改/截斷'
          : 'checksum 不符（預期 ' + snapshot.checksum + '，實際 ' + actual + '），備份檔可能損壞');
    } else {
      warnings.push('備份檔無 checksum，無法驗證完整性。');
    }

    // 還原到暫存物件（不碰真 storage）
    var staging = {};
    Object.keys(snapshot.keys).forEach(function (k) {
      if (EXCLUDE_KEYS.indexOf(k) !== -1) return;
      if (typeof snapshot.keys[k] === 'string') staging[k] = snapshot.keys[k];
    });

    var perKey = {};
    var badJson = [];
    Object.keys(staging).forEach(function (k) {
      var s = summarizeValue(k, staging[k]);
      perKey[k] = { count: s.count, totalAmount: s.totalAmount, jsonOk: s.jsonOk, bytes: s.bytes };
      if (!s.jsonOk) badJson.push(k);
    });
    check('values-json', badJson.length === 0,
      badJson.length === 0 ? '所有還原值皆為合法 JSON'
        : '以下 key 的值不是合法 JSON：' + badJson.join(', '));

    // 與 summary 比對筆數/總額
    var summary = isPlainObject(snapshot.summary) ? snapshot.summary : null;
    if (summary && isPlainObject(summary.perKey)) {
      var mismatches = [];
      Object.keys(summary.perKey).forEach(function (k) {
        if (EXCLUDE_KEYS.indexOf(k) !== -1) return;
        var expect = summary.perKey[k];
        var got = perKey[k];
        if (!got) { mismatches.push(k + ' 缺失'); return; }
        if (expect.count != null && got.count !== expect.count) {
          mismatches.push(k + ' 筆數預期 ' + expect.count + ' 實際 ' + got.count);
        }
        if (expect.totalAmount != null && got.totalAmount !== expect.totalAmount) {
          mismatches.push(k + ' 總額預期 ' + expect.totalAmount + ' 實際 ' + got.totalAmount);
        }
      });
      check('summary-match', mismatches.length === 0,
        mismatches.length === 0 ? '筆數/總額與備份摘要相符'
          : '與摘要不符：' + mismatches.join('；'));
    } else {
      warnings.push('備份檔無 summary，僅驗證格式與 JSON，未比對筆數/總額。');
    }

    var ok = checks.every(function (c) { return c.ok; });
    return {
      ok: ok,
      checks: checks,
      restoredKeyCount: Object.keys(staging).length,
      perKey: perKey,
      warnings: warnings,
      message: ok
        ? '復原演練通過：可還原 ' + Object.keys(staging).length + ' 個 key（未覆寫真資料）'
        : '復原演練未通過，請看檢查明細（未覆寫真資料）'
    };
  }

  /* ── 效能檢查 ───────────────────────────────────────────── */

  /**
   * perfCheck(storage, { quotaBytes }) -> {
   *   totalBytes, quotaBytes, usagePct, level: 'ok'|'warn'|'critical',
   *   keyCount, perKey: [{key,label,bytes,count,totalAmount,jsonOk}]（大到小）,
   *   hints: []
   * }
   * 用量以 UTF-16 估算；配額預設 5MB（各瀏覽器不同，僅供提示）。
   */
  function perfCheck(storage, options) {
    var opts = options || {};
    var quota = Number(opts.quotaBytes) > 0 ? Number(opts.quotaBytes) : DEFAULT_QUOTA_BYTES;
    var perKey = listKeys(storage).map(function (k) {
      return summarizeValue(k, safeGet(storage, k) || '');
    }).sort(function (a, b) { return b.bytes - a.bytes; });

    var totalBytes = perKey.reduce(function (sum, x) { return sum + x.bytes; }, 0);
    var usagePct = quota > 0 ? Math.round((totalBytes / quota) * 1000) / 10 : 0;
    var level = usagePct >= 90 ? 'critical' : (usagePct >= 70 ? 'warn' : 'ok');

    var hints = [];
    if (level === 'critical') {
      hints.push('localStorage 用量已達估算配額 ' + usagePct + '%，接近上限：' +
        '新資料可能寫入失敗。請先下載備份，再清理舊資料或封存。');
    } else if (level === 'warn') {
      hints.push('localStorage 用量已達估算配額 ' + usagePct + '%，建議近期備份並評估清理。');
    } else {
      hints.push('localStorage 用量約 ' + usagePct + '%（估算），尚在安全範圍。');
    }
    if (perKey.length && perKey[0].bytes > 1024 * 1024) {
      hints.push('最大 key「' + perKey[0].label + '」佔 ' + formatBytes(perKey[0].bytes) +
        '（常見原因是書封 base64 圖片內嵌於書目），同步與備份檔都會跟著變大。');
    }
    var badJson = perKey.filter(function (x) { return !x.jsonOk; });
    if (badJson.length) {
      hints.push('有 ' + badJson.length + ' 個 key 的值不是合法 JSON（' +
        badJson.map(function (x) { return x.key; }).join(', ') + '），請檢查資料是否損壞。');
    }
    hints.push('備份 JSON 檔大小約等於資料總量（目前約 ' + formatBytes(totalBytes) +
      ' 量級）；檔案越大，下載/上傳同步越慢，建議定期封存舊銷售紀錄。');
    hints.push('配額以 ' + formatBytes(quota) + ' 估算，各瀏覽器實際值不同；此為提示非精確量測。');

    return {
      totalBytes: totalBytes,
      totalFormatted: formatBytes(totalBytes),
      quotaBytes: quota,
      usagePct: usagePct,
      level: level,
      keyCount: perKey.length,
      perKey: perKey,
      hints: hints
    };
  }

  /** 效能/備份狀態純文字（面板共用） */
  function renderStatusText(storage, nowMs) {
    var settings = loadSettings(storage);
    var due = isBackupDue(settings, nowMs);
    var meta = loadMeta(storage);
    var perf = perfCheck(storage);
    var lines = [];
    lines.push('💾 備份與效能');
    lines.push('自動備份：' + (settings.enabled ? '啟用' : '停用') +
      '，每 ' + settings.intervalHours + ' 小時，保留 ' + settings.keepCount + ' 份索引');
    lines.push('上次備份：' + (settings.lastBackupAt || '從未'));
    lines.push('下次到期：' + (due.nextDueAt || '立即（從未備份）') +
      (due.due ? '（已到期：' + due.reason + '）' : ''));
    lines.push('備份索引：' + meta.backups.length + ' 份（真備份檔請下載 JSON 存到裝置外）');
    lines.push('localStorage：' + perf.totalFormatted + ' / 約 ' + formatBytes(perf.quotaBytes) +
      '（' + perf.usagePct + '%，' + perf.level + '），共 ' + perf.keyCount + ' 個 key');
    perf.perKey.slice(0, 5).forEach(function (x) {
      lines.push('・' + x.label + '：' + formatBytes(x.bytes) +
        (x.count != null ? '，' + x.count + ' 筆' : '') +
        (x.totalAmount != null ? '，總額 ' + x.totalAmount : ''));
    });
    perf.hints.forEach(function (h) { lines.push('提示：' + h); });
    return lines.join('\n');
  }

  /* ── 面板 UI ────────────────────────────────────────────── */

  /**
   * mountBackupPerfPanel(options) -> { refresh, destroy, panel } | null
   * options: { storage, document, deviceId }
   * 按鈕：產生備份並下載 / 復原演練（選備份檔，只演練不覆寫）/ 效能檢查（刷新）
   */
  function mountBackupPerfPanel(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!doc || !doc.body || !storage) return null;
    if (doc.getElementById && doc.getElementById('backupPerfPanel')) return null;

    function el(tag, id, text, css) {
      var e = doc.createElement(tag);
      if (id) e.id = id;
      if (text != null) e.textContent = text;
      if (css) e.style.cssText = css;
      return e;
    }
    var btnCss = 'width:100%;padding:6px;margin-top:6px;border-radius:4px;font-size:13px;cursor:pointer;';

    var panel = el('div', 'backupPerfPanel', null,
      'position:fixed;bottom:12px;left:12px;width:300px;max-width:92vw;max-height:90vh;overflow:auto;' +
      'z-index:9997;background:#fff;border:1px solid #e1e1e1;box-shadow:0 4px 12px rgba(0,0,0,.15);' +
      'font-family:system-ui,sans-serif;color:#333;');
    var title = el('button', 'backupPerfToggle', '💾 備份與效能',
      'width:100%;padding:8px 12px;background:#f8f8f8;border:none;border-bottom:1px solid #e1e1e1;' +
      'color:#555;font-size:13px;font-weight:600;text-align:left;cursor:pointer;');
    var content = el('div', 'backupPerfContent', null, 'padding:12px;display:none;');
    var body = el('div', 'backupPerfBody', '',
      'font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;');
    var backupBtn = el('button', 'backupPerfNow', '立即備份並下載 JSON',
      btnCss + 'background:#1890ff;color:#fff;border:none;');
    var drillLabel = el('div', null, '復原演練（選備份檔，只驗證不覆寫真資料）：',
      'font-size:12px;margin-top:10px;');
    var fileInput = el('input', 'backupPerfFile', null, 'width:100%;margin-top:4px;font-size:12px;');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    var out = el('div', 'backupPerfOut', '',
      'margin-top:8px;font-size:12px;white-space:pre-wrap;word-break:break-word;');

    [body, backupBtn, drillLabel, fileInput, out].forEach(function (e) { content.appendChild(e); });
    panel.appendChild(title);
    panel.appendChild(content);
    doc.body.appendChild(panel);

    function refresh() {
      body.textContent = renderStatusText(storage);
      var due = isBackupDue(loadSettings(storage));
      title.textContent = '💾 備份與效能' + (due.due ? '（備份已到期）' : '');
      return due;
    }

    title.onclick = function () {
      var open = content.style.display === 'none';
      content.style.display = open ? 'block' : 'none';
      if (open) refresh();
    };

    backupBtn.onclick = function () {
      var snapshot = createSnapshot(storage, { deviceId: opts.deviceId || '' });
      var dl = downloadSnapshot(snapshot, { document: doc });
      var rec = recordBackup(storage, snapshot);
      out.textContent = dl.ok
        ? '✅ 備份已下載：' + dl.filename + '（' + formatBytes(dl.jsonBytes) + '），請存到裝置外。' +
          (rec.removed.length ? '索引已依保留份數移除 ' + rec.removed.length + ' 份舊紀錄（不刪你已下載的檔案）。' : '')
        : '❌ 下載未完成（' + dl.reason + '），快照已產生但未存檔，請換瀏覽器重試。';
      refresh();
    };

    fileInput.onchange = function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (typeof FileReader === 'undefined') {
        out.textContent = '❌ 此環境不支援讀檔，無法演練。';
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var drill = restoreDrill(String(reader.result || ''));
        var lines = [(drill.ok ? '✅ ' : '❌ ') + drill.message];
        drill.checks.forEach(function (c) { lines.push((c.ok ? '・✓ ' : '・✗ ') + c.message); });
        drill.warnings.forEach(function (w) { lines.push('・⚠️ ' + w); });
        out.textContent = lines.join('\n');
      };
      reader.onerror = function () { out.textContent = '❌ 讀取備份檔失敗。'; };
      reader.readAsText(file);
    };

    refresh();

    return {
      panel: panel,
      refresh: refresh,
      destroy: function () {
        if (panel.parentNode) panel.parentNode.removeChild(panel);
      }
    };
  }

  return {
    SETTINGS_KEY: SETTINGS_KEY,
    META_KEY: META_KEY,
    EXCLUDE_KEYS: EXCLUDE_KEYS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_QUOTA_BYTES: DEFAULT_QUOTA_BYTES,
    KNOWN_KEYS: KNOWN_KEYS,
    isBackupKey: isBackupKey,
    hashValue: hashValue,
    utf8Bytes: utf8Bytes,
    storageBytes: storageBytes,
    formatBytes: formatBytes,
    countRecords: countRecords,
    sumAmounts: sumAmounts,
    normalizeSettings: normalizeSettings,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    computeNextDueAt: computeNextDueAt,
    isBackupDue: isBackupDue,
    snapshotChecksum: snapshotChecksum,
    createSnapshot: createSnapshot,
    snapshotFilename: snapshotFilename,
    downloadSnapshot: downloadSnapshot,
    pruneBackups: pruneBackups,
    loadMeta: loadMeta,
    recordBackup: recordBackup,
    maybeAutoBackup: maybeAutoBackup,
    restoreDrill: restoreDrill,
    perfCheck: perfCheck,
    renderStatusText: renderStatusText,
    mountBackupPerfPanel: mountBackupPerfPanel
  };
});

/* ── Node 自測（mock storage，不碰真資料）─────────────────── */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  try { (function () {
    var assert = require('assert');
    var mod = module.exports;
    var n = 0;
    function pass(name) { n++; console.log('PASS ' + name); }

    function mem(init) {
      var m = Object.assign({}, init || {});
      return {
        get length() { return Object.keys(m).length; },
        key: function (i) { return Object.keys(m)[i]; },
        getItem: function (k) { return k in m ? m[k] : null; },
        setItem: function (k, v) { m[k] = String(v); },
        removeItem: function (k) { delete m[k]; },
        _dump: function () { return Object.assign({}, m); }
      };
    }
    var NOW = Date.parse('2026-12-18T08:00:00.000Z');

    function sampleStorage() {
      return mem({
        twBookPosCatalogV1: JSON.stringify([{ id: 'b1', title: '書一' }, { id: 'b2', title: '書二' }, { id: 'b3', title: '書三' }]),
        twBookPosSalesV1: JSON.stringify([{ id: 's1', total: 500 }, { id: 's2', total: 750 }, { id: 's3', amount: 250 }]),
        twBookPosCustomersV1: JSON.stringify([{ id: 'c1' }]),
        twBookPosSupabaseSessionV1: JSON.stringify({ access_token: 'TOKEN_SHOULD_NOT_LEAK' }),
        twBookPosBackendConfigV1: JSON.stringify({ url: 'x', anonKey: 'y' }),
        otherAppKey: 'ignore-me'
      });
    }

    // 1 排程：預設/正規化/到期判斷
    var s0 = mod.normalizeSettings(null);
    assert.strictEqual(s0.intervalHours, 24); assert.strictEqual(s0.keepCount, 7);
    assert.strictEqual(mod.normalizeSettings({ intervalHours: 0, keepCount: 999 }).keepCount, 100);
    assert.strictEqual(mod.isBackupDue(s0, NOW).due, true);
    assert.strictEqual(mod.isBackupDue(s0, NOW).reason, 'never-backed-up');
    var s1 = { enabled: true, intervalHours: 24, keepCount: 7, lastBackupAt: new Date(NOW).toISOString() };
    assert.strictEqual(mod.isBackupDue(s1, NOW + 3600 * 1000).due, false);
    assert.strictEqual(mod.isBackupDue(s1, NOW + 25 * 3600 * 1000).due, true);
    assert.strictEqual(mod.isBackupDue({ enabled: false, lastBackupAt: '' }, NOW).due, false);
    assert.strictEqual(mod.computeNextDueAt(s1), new Date(NOW + 24 * 3600 * 1000).toISOString());
    pass('備份排程設定正規化與到期檢查（從未/未到期/已到期/停用）');

    // 2 快照：排除敏感 key、summary 筆數/總額、checksum
    var st = sampleStorage();
    var snap = mod.createSnapshot(st, { now: NOW, deviceId: 'test' });
    assert.ok(!('twBookPosSupabaseSessionV1' in snap.keys));
    assert.ok(!('twBookPosBackendConfigV1' in snap.keys));
    assert.ok(!('otherAppKey' in snap.keys));
    assert.strictEqual(snap.summary.keyCount, 3);
    assert.strictEqual(snap.summary.perKey.twBookPosCatalogV1.count, 3);
    assert.strictEqual(snap.summary.perKey.twBookPosSalesV1.count, 3);
    assert.strictEqual(snap.summary.perKey.twBookPosSalesV1.totalAmount, 1500);
    assert.strictEqual(snap.checksum, mod.snapshotChecksum(snap.keys));
    assert.ok(JSON.stringify(snap).indexOf('TOKEN_SHOULD_NOT_LEAK') === -1);
    assert.ok(/^knowder-backup-\d{8}-\d{6}\.json$/.test(mod.snapshotFilename(snap)));
    pass('快照產生（排除 session/設定、筆數/總額摘要、checksum、檔名）');

    // 3 下載：Node 無 document 誠實回報並附 json
    var dl = mod.downloadSnapshot(snap, {});
    assert.strictEqual(dl.ok, false); assert.strictEqual(dl.reason, 'no-document');
    assert.ok(dl.json.indexOf('knowder-tw-book-pos') > -1);
    pass('下載 JSON（無 document 時不假裝成功、回傳 json 供存檔）');

    // 4 保留份數 pruning + recordBackup 更新排程
    var list = [];
    for (var i = 0; i < 10; i++) list.push({ createdAt: new Date(NOW + i * 1000).toISOString() });
    var pruned = mod.pruneBackups(list, 7);
    assert.strictEqual(pruned.keep.length, 7); assert.strictEqual(pruned.removed.length, 3);
    assert.strictEqual(pruned.keep[0].createdAt, new Date(NOW + 9000).toISOString());
    var st2 = sampleStorage();
    mod.saveSettings(st2, { enabled: true, intervalHours: 12, keepCount: 2 });
    var rec1 = mod.recordBackup(st2, mod.createSnapshot(st2, { now: NOW }));
    assert.strictEqual(rec1.ok, true);
    assert.strictEqual(mod.loadSettings(st2).lastBackupAt, new Date(NOW).toISOString());
    assert.strictEqual(mod.loadSettings(st2).nextDueAt, new Date(NOW + 12 * 3600 * 1000).toISOString());
    mod.recordBackup(st2, mod.createSnapshot(st2, { now: NOW + 1000 }));
    var rec3 = mod.recordBackup(st2, mod.createSnapshot(st2, { now: NOW + 2000 }));
    assert.strictEqual(rec3.kept.length, 2); assert.strictEqual(rec3.removed.length, 1);
    pass('保留份數 pruning 與備份索引/排程更新');

    // 5 maybeAutoBackup：到期產生、未到期不產生
    var st3 = sampleStorage();
    var auto1 = mod.maybeAutoBackup(st3, { now: NOW });
    assert.strictEqual(auto1.due, true); assert.ok(auto1.snapshot);
    var auto2 = mod.maybeAutoBackup(st3, { now: NOW + 3600 * 1000 });
    assert.strictEqual(auto2.due, false);
    var auto3 = mod.maybeAutoBackup(st3, { now: NOW + 25 * 3600 * 1000 });
    assert.strictEqual(auto3.due, true);
    pass('maybeAutoBackup 到期檢查整合');

    // 6 復原演練：通過且不覆寫真資料
    var st4 = sampleStorage();
    var before = st4._dump();
    var drill = mod.restoreDrill(JSON.stringify(snap));
    assert.strictEqual(drill.ok, true);
    assert.strictEqual(drill.restoredKeyCount, 3);
    assert.strictEqual(drill.perKey.twBookPosSalesV1.totalAmount, 1500);
    assert.deepStrictEqual(st4._dump(), before, '演練不得覆寫真資料');
    pass('復原演練通過（筆數/總額比對、不覆寫真資料）');

    // 7 復原演練：損壞/竄改/含敏感 key 應抓出
    assert.strictEqual(mod.restoreDrill('{not json').ok, false);
    assert.strictEqual(mod.restoreDrill(JSON.stringify({ app: 'other', kind: 'backup', keys: {} })).ok, false);
    var tampered = JSON.parse(JSON.stringify(snap));
    tampered.keys.twBookPosSalesV1 = JSON.stringify([{ id: 's1', total: 99999 }]);
    var drillBad = mod.restoreDrill(tampered);
    assert.strictEqual(drillBad.ok, false);
    assert.ok(drillBad.checks.some(function (c) { return c.name === 'checksum' && !c.ok; }));
    assert.ok(drillBad.checks.some(function (c) { return c.name === 'summary-match' && !c.ok; }));
    var withSecret = JSON.parse(JSON.stringify(snap));
    withSecret.keys.twBookPosSupabaseSessionV1 = '{"access_token":"x"}';
    withSecret.checksum = mod.snapshotChecksum(withSecret.keys);
    var drillSecret = mod.restoreDrill(withSecret);
    assert.strictEqual(drillSecret.ok, false);
    assert.ok(drillSecret.checks.some(function (c) { return c.name === 'no-secret-keys' && !c.ok; }));
    assert.strictEqual(drillSecret.restoredKeyCount, 3, '敏感 key 不還原到暫存');
    pass('復原演練抓損壞/竄改（checksum+總額不符）/含敏感 key');

    // 8 效能檢查：用量/等級/筆數/提示
    var perf = mod.perfCheck(sampleStorage());
    assert.strictEqual(perf.level, 'ok');
    assert.ok(perf.totalBytes > 0); assert.ok(perf.usagePct < 70);
    var catalogRow = perf.perKey.filter(function (x) { return x.key === 'twBookPosCatalogV1'; })[0];
    assert.strictEqual(catalogRow.count, 3);
    var big = mem({ twBookPosCatalogV1: JSON.stringify([{ cover: 'x'.repeat(3 * 1024 * 1024) }]) });
    var perfBig = mod.perfCheck(big);
    assert.strictEqual(perfBig.level, 'critical');
    assert.ok(perfBig.hints.some(function (h) { return h.indexOf('接近上限') > -1; }));
    assert.ok(perfBig.hints.some(function (h) { return h.indexOf('base64') > -1; }));
    var perfWarn = mod.perfCheck(mem({ twBookPosSalesV1: 'x'.repeat(2 * 1024 * 1024) }));
    assert.strictEqual(perfWarn.level, 'warn');
    assert.strictEqual(mod.formatBytes(1536), '1.5 KB');
    pass('效能檢查（用量估算、ok/warn/critical、筆數、檔案大小提示）');

    // 9 狀態文字 + 面板 mount（fake DOM）
    var txt = mod.renderStatusText(sampleStorage(), NOW);
    assert.ok(txt.indexOf('備份已到期') > -1 || txt.indexOf('已到期') > -1);
    assert.ok(txt.indexOf('TOKEN_SHOULD_NOT_LEAK') === -1);
    function fakeEl(tag) {
      return {
        tagName: tag, id: '', textContent: '', style: {}, children: [], parentNode: null,
        appendChild: function (c) { c.parentNode = this; this.children.push(c); return c; },
        removeChild: function (c) { this.children = this.children.filter(function (x) { return x !== c; }); }
      };
    }
    var fakeDoc = {
      body: fakeEl('body'),
      createElement: function (tag) { return fakeEl(tag); },
      getElementById: function () { return null; }
    };
    var mounted = mod.mountBackupPerfPanel({ document: fakeDoc, storage: sampleStorage() });
    assert.ok(mounted && mounted.panel);
    var allText = JSON.stringify(mounted.panel, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(allText.indexOf('備份與效能') > -1);
    assert.ok(allText.indexOf('TOKEN_SHOULD_NOT_LEAK') === -1);
    mounted.destroy();
    assert.strictEqual(fakeDoc.body.children.length, 0);
    pass('狀態文字與面板 mount/destroy（不洩 token）');

    console.log('ALL PASS (' + n + ')');
  })(); } catch (e) { console.error('SELF-TEST FAILED:', e); process.exit(1); }
}
