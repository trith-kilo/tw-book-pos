/**
 * next-autosync.js — 知識達文化圖書銷售系統 自動同步模組
 *
 * 模組用途：監聽 localStorage 可同步 key 的變更，透過 Supabase REST 或 supabase-sync.js client
 * 自動上傳/下載資料，含衝突偵測、離線佇列、debounce 排程、UI 面板。
 *
 * 作者：QQK NVIDIA Qwen4（qwen/qwen4-35b-a3b，free）撰寫核心與 UI；PM 修復佇列清除/retry 繞衝突/
 *   手動上傳 force/patch 未比舊值等問題並補 Node 自測（原稿自測段遭輸出上限截斷）
 *
 * 整合方式：script 標籤放在 supabase-sync.js 之後
 *   <script src="supabase-sync.js"></script>
 *   <script src="next-autosync.js"></script>
 *
 * 安全說明：
 *   - 只使用 Supabase publishable key（anon key），不使用任何 secret key
 *   - session key（twBookPosSupabaseSessionV1）與 config key（twBookPosBackendConfigV1）
 *     不在可同步範圍內，不會上傳至雲端
 *   - 本模組自身狀態 key 不以 twBookPos 開頭，避免被同步到其他裝置覆蓋
 */

;(function (root, factory) {
  'use strict';
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    var api = factory();
    root.TwBookPosAutoSync = api;
    if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { api.mount(); });
      } else {
        api.mount();
      }
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /* ===== 常數 ===== */
  /* NEXT20 P0 契約接線（fail-open）：push 結果過 next-contract.js checkWrite 邊界
     （supabase 表 tw_book_pos_sync）＋ logLine 結構化 log（遮罩、只記筆數）。
     契約模組缺席/拋錯/邊界不符一律只 console.warn，不擋同步——不可因契約壞掉斷同步。 */
  function _contractLog(counts, code, message) {
    try {
      var C = (typeof globalThis !== 'undefined') ? globalThis.NextContract : null;
      if (!C || typeof C.checkWrite !== 'function' || typeof C.logLine !== 'function') {
        if (typeof console !== 'undefined' && console.warn)
          console.warn('[next-contract] 契約模組缺席，fail-open 不擋同步（module=next-autosync）');
        return;
      }
      var chk = C.checkWrite('next-autosync', { kind: 'supabase', table: 'tw_book_pos_sync' });
      var boundaryOk = !!(chk && chk.ok);
      if (typeof console !== 'undefined' && console.log)
        console.log(C.logLine({ module: 'next-autosync', counts: counts || {},
          code: boundaryOk ? code : ((chk && chk.code) || 'E_BOUNDARY'),
          message: boundaryOk ? message
            : 'checkWrite 邊界警告（fail-open 不擋同步）：' + ((chk && chk.message) || '') }));
    } catch (e) {
      try { console.warn('[next-contract] 契約呼叫失敗，fail-open 不擋同步（module=next-autosync）：' + (e && e.message)); } catch (_) {}
    }
  }
  var SETTINGS_KEY = 'knowderAutoSyncSettingsV1';
  var META_KEY = 'knowderAutoSyncMetaV1';
  var QUEUE_KEY = 'knowderAutoSyncQueueV1';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';
  var CONFIG_KEY = 'twBookPosBackendConfigV1';

  var EXCLUDE_KEYS = [
    'twBookPosSupabaseSessionV1',
    'twBookPosBackendConfigV1',
    'twBookPosBackendQueueV1'
  ];

  var DEFAULT_CONFIG = {
    url: 'https://zkwrlapmsjbdsfyslvab.supabase.co',
    anonKey: 'sb_publishable_6Uu7XIlxfzE_euftKu8CAw_nRAAbSae'
  };

  var DEFAULT_SETTINGS = {
    enabled: true,
    pullOnLoad: true,
    debounceMs: 3000,
    patchSetItem: true
  };

  /* ===== 工具函式 ===== */

  /** 字串 hash（djb2 演算法），回傳字串 */
  function hashValue(str) {
    if (typeof str !== 'string') str = String(str == null ? '' : str);
    var hash = 5381;
    for (var i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
    }
    return String(hash >>> 0);
  }

  /** 判斷 key 是否可同步 */
  function isSyncableKey(key) {
    if (typeof key !== 'string') return false;
    if (key.indexOf('twBookPos') !== 0) return false;
    for (var i = 0; i < EXCLUDE_KEYS.length; i++) {
      if (key === EXCLUDE_KEYS[i]) return false;
    }
    return true;
  }

  /** 從 rows 取最大 updated_at */
  function cloudMaxUpdatedAt(rows) {
    if (!rows || !rows.length) return null;
    var max = null;
    for (var i = 0; i < rows.length; i++) {
      var ua = rows[i] && rows[i].updated_at;
      if (ua && (max === null || ua > max)) max = ua;
    }
    return max;
  }

  /**
   * 衝突偵測純函數
   * @param {Object} p {cloudMax, lastSyncedAt, dirtyKeys, localHasData, cloudDiffers}
   * @returns {{conflict:boolean, cloudNewer:boolean, reason:string}}
   */
  function detectConflict(p) {
    var cloudMax = p.cloudMax || null;
    var lastSyncedAt = p.lastSyncedAt || null;
    var dirtyKeys = p.dirtyKeys || [];
    var localHasData = !!p.localHasData;
    var cloudDiffers = !!p.cloudDiffers;

    var cloudNewer = false;
    if (cloudMax) {
      if (!lastSyncedAt) {
        cloudNewer = true;
      } else {
        cloudNewer = cloudMax > lastSyncedAt;
      }
    }

    // 首次同步保護：無 baseline、本機有資料、雲端值不同 -> 衝突
    if (!lastSyncedAt && localHasData && cloudDiffers) {
      return { conflict: true, cloudNewer: cloudNewer, reason: '首次同步保護：本機已有資料且與雲端不同' };
    }

    // 有 baseline 且雲端較新 + 本機 dirty -> 衝突
    if (cloudNewer && dirtyKeys.length > 0) {
      return { conflict: true, cloudNewer: true, reason: '雲端較新且本機有未上傳變更' };
    }

    return { conflict: false, cloudNewer: cloudNewer, reason: '' };
  }

  /** 退避毫秒 */
  function backoffMs(attempts) {
    if (attempts < 1) attempts = 1;
    var ms = 5000 * Math.pow(2, attempts - 1);
    return Math.min(ms, 300000);
  }

  /** 安全讀 JSON */
  function safeJsonParse(str) {
    if (!str) return null;
    try { return JSON.parse(str); } catch (e) { return null; }
  }

  /** 安全寫 JSON */
  function safeJsonStringify(obj) {
    try { return JSON.stringify(obj); } catch (e) { return '{}'; }
  }

  /** 驗證 anonKey 格式：sb_publishable_ 開頭 或 三段 JWT */
  function isValidAnonKey(key) {
    if (typeof key !== 'string' || !key) return false;
    if (key.indexOf('sb_publishable_') === 0) return true;
    // JWT: xxx.yyy.zzz
    var parts = key.split('.');
    return parts.length === 3;
  }

  /* ===== createAutoSync ===== */

  function createAutoSync(options) {
    options = options || {};
    var storage = options.storage;
    if (!storage) throw new Error('createAutoSync: storage 為必填');

    var fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    var supabaseApi = options.supabaseApi || null;
    var nowFn = options.now || function () { return Date.now(); };
    var setTimeoutImpl = options.setTimeoutImpl || setTimeout;
    var clearTimeoutImpl = options.clearTimeoutImpl || clearTimeout;
    var deviceId = options.deviceId || 'unknown';
    var onStatus = options.onStatus || null;
    var debounceOverride = options.debounceMs;

    /* --- 內部狀態 --- */
    var _applying = false;
    var _state = 'idle';
    var _message = '';
    var _conflict = null;
    var _lastPushAt = null;
    var _lastPullAt = null;
    var _debounceTimer = null;
    var _retryTimers = [];
    var _destroyed = false;

    /* --- 讀寫 helpers --- */
    function readSettings() {
      var raw = storage.getItem(SETTINGS_KEY);
      var s = safeJsonParse(raw);
      if (!s) return Object.assign({}, DEFAULT_SETTINGS);
      // 合併預設
      var result = Object.assign({}, DEFAULT_SETTINGS);
      if (typeof s.enabled === 'boolean') result.enabled = s.enabled;
      if (typeof s.pullOnLoad === 'boolean') result.pullOnLoad = s.pullOnLoad;
      if (typeof s.debounceMs === 'number') result.debounceMs = s.debounceMs;
      if (typeof s.patchSetItem === 'boolean') result.patchSetItem = s.patchSetItem;
      return result;
    }

    function writeSettings(s) {
      storage.setItem(SETTINGS_KEY, safeJsonStringify(s));
    }

    function readMeta() {
      var raw = storage.getItem(META_KEY);
      var m = safeJsonParse(raw);
      return m || {};
    }

    function writeMeta(m) {
      storage.setItem(META_KEY, safeJsonStringify(m));
    }

    function readQueue() {
      var raw = storage.getItem(QUEUE_KEY);
      var q = safeJsonParse(raw);
      return Array.isArray(q) ? q : [];
    }

    function writeQueue(q) {
      storage.setItem(QUEUE_KEY, safeJsonStringify(q));
    }

    function readSession() {
      var raw = storage.getItem(SESSION_KEY);
      return safeJsonParse(raw);
    }

    function readConfig() {
      // 優先 supabaseApi.getConfig
      if (supabaseApi && typeof supabaseApi.getConfig === 'function') {
        try {
          var c = supabaseApi.getConfig(storage);
          if (c && c.url && c.anonKey) return c;
        } catch (e) { /* 忽略 */ }
      }
      var raw = storage.getItem(CONFIG_KEY);
      var c = safeJsonParse(raw);
      if (c && c.url && c.anonKey) return c;
      return Object.assign({}, DEFAULT_CONFIG);
    }

    /* --- 公開方法 --- */

    function getSettings() {
      return readSettings();
    }

    function setSettings(patch) {
      var s = readSettings();
      if (patch && typeof patch === 'object') {
        var keys = Object.keys(patch);
        for (var i = 0; i < keys.length; i++) {
          s[keys[i]] = patch[keys[i]];
        }
      }
      writeSettings(s);
      _notifyStatus();
      return s;
    }

    function isLoggedIn() {
      var session = readSession();
      if (!session) return false;
      var nowSec = Math.floor(nowFn() / 1000);
      // 有 refresh_token 也算登入（supabase client 會 refresh）
      if (session.refresh_token) {
        // 但如果 access_token 過期且無 supabaseApi，自行 fetch 路徑需要有效 token
        if (session.expires_at && session.expires_at <= nowSec && !supabaseApi) {
          return false;
        }
        return true;
      }
      if (session.expires_at && session.expires_at > nowSec) return true;
      return false;
    }

    function getConfig() {
      var c = readConfig();
      if (!isValidAnonKey(c.anonKey)) return null;
      return c;
    }

    function collectLocal() {
      var result = {};
      var len = storage.length || 0;
      for (var i = 0; i < len; i++) {
        var key = storage.key(i);
        if (isSyncableKey(key)) {
          var val = storage.getItem(key);
          if (val !== null) {
            result[key] = val;
          }
        }
      }
      return result;
    }

    function dirtyKeys() {
      var meta = readMeta();
      var hashes = meta.hashes || {};
      var local = collectLocal();
      var dirty = [];

      // 檢查本機所有可同步 key
      var localKeys = Object.keys(local);
      for (var i = 0; i < localKeys.length; i++) {
        var k = localKeys[i];
        var currentHash = hashValue(local[k]);
        if (!hashes[k] || hashes[k] !== currentHash) {
          dirty.push(k);
        }
      }

      // 檢查 meta.hashes 中有但本機已刪除的 key
      var hashKeys = Object.keys(hashes);
      for (var j = 0; j < hashKeys.length; j++) {
        var hk = hashKeys[j];
        if (!(hk in local)) {
          dirty.push(hk);
        }
      }

      return dirty;
    }

    function getStatus() {
      var settings = readSettings();
      var meta = readMeta();
      var queue = readQueue();
      var dk = dirtyKeys();
      return {
        enabled: settings.enabled,
        loggedIn: isLoggedIn(),
        email: (function () {
          var s = readSession();
          return s && s.user ? s.user.email : null;
        })(),
        state: _state,
        message: _message,
        lastPushAt: _lastPushAt || meta.lastPushAt || null,
        lastPullAt: _lastPullAt || meta.lastPullAt || null,
        lastSyncedAt: meta.lastSyncedAt || null,
        queueLength: queue.length,
        dirtyKeys: dk,
        conflict: _conflict
      };
    }

    function _setState(state, message) {
      _state = state;
      _message = message || '';
      _notifyStatus();
    }

    function _notifyStatus() {
      if (onStatus) {
        try { onStatus(getStatus()); } catch (e) { /* 忽略 */ }
      }
    }

    /* --- 取得雲端 rows --- */
    async function _fetchCloudRows() {
      var config = getConfig();
      if (!config) return { ok: false, reason: 'config_invalid', rows: [] };

      // 優先 supabaseApi
      if (supabaseApi && typeof supabaseApi.createClient === 'function') {
        try {
          var client = supabaseApi.createClient({
            storage: storage,
            fetchImpl: fetchImpl,
            deviceId: deviceId
          });
          var result = await client.pullSnapshot(false);
          if (result && result.ok) {
            return { ok: true, rows: result.rows || [] };
          }
          return { ok: false, reason: result && result.message || 'pullSnapshot 失敗', rows: [] };
        } catch (e) {
          return { ok: false, reason: e.message || 'pullSnapshot 例外', rows: [] };
        }
      }

      // 自行 fetch
      var session = readSession();
      if (!session || !session.access_token) {
        return { ok: false, reason: 'no_session', rows: [] };
      }

      var url = config.url + '/rest/v1/tw_book_pos_sync?select=id,payload,updated_at,device_id,version';
      var resp;
      try { /* PM 修：離線時 GET 例外不可往外丟，否則佇列邏輯走不到 */
        resp = await fetchImpl(url, {
          method: 'GET',
          headers: {
            'apikey': config.anonKey,
            'Authorization': 'Bearer ' + session.access_token
          }
        });
      } catch (e) {
        return { ok: false, reason: '連線失敗：' + (e.message || e), rows: [] };
      }

      if (!resp.ok) {
        return { ok: false, reason: 'HTTP ' + resp.status, rows: [] };
      }

      var rows = await resp.json();
      return { ok: true, rows: Array.isArray(rows) ? rows : [] };
    }

    /* --- 上傳（NEXT20 A1：逐列 CAS，禁 upsert 無條件覆寫）---
       先讀遠端 id/version/payload：payload 相同跳過（冪等）、新列 POST insert、
       舊列 PATCH ?id=eq&version=eq 條件更新，0 列=衝突清單回報不覆寫。
       force 僅供 resolveConflict('force-push') 使用者明確確認後覆寫。 */
    async function _doPush(localData, opts) {
      var force = !!(opts && opts.force);
      var config = getConfig();
      if (!config) return { ok: false, reason: 'config_invalid' };

      var nowISO = new Date(nowFn()).toISOString();

      // 優先 supabaseApi（其 pushSnapshot 已 CAS；force 必須傳遞，否則 force-push 仍被擋）
      if (supabaseApi && typeof supabaseApi.createClient === 'function') {
        try {
          var client = supabaseApi.createClient({
            storage: storage,
            fetchImpl: fetchImpl,
            deviceId: deviceId
          });
          var result = await client.pushSnapshot({ force: force });
          if (result && result.ok) {
            _contractLog({ pushed: Array.isArray(result.pushed) ? result.pushed.length : (result.pushed || 0),
              unchanged: Array.isArray(result.unchanged) ? result.unchanged.length : 0, conflicts: 0 },
              null, 'push ok (via supabase-sync)');
            return { ok: true, pushed: Array.isArray(result.pushed) ? result.pushed.length : (result.pushed || 0),
              unchanged: result.unchanged || [], nowISO: nowISO }; /* PM 修：supabase-sync pushed 為 key 陣列 */
          }
          if (result && result.conflict) {
            _contractLog({ pushed: Array.isArray(result.pushed) ? result.pushed.length : 0,
              conflicts: (result.conflicts || []).length }, 'E_CONFLICT', 'push conflict (via supabase-sync)');
            return { ok: false, conflict: true, conflicts: result.conflicts || [],
              pushed: result.pushed || [], message: result.message || '版本衝突，未覆寫' };
          }
          // 失敗分析
          var reason = result && result.reason;
          var message = (result && result.message) || '';
          if (reason) {
            // reason 存在 -> 不入佇列
            return { ok: false, noQueue: true, reason: reason, message: message };
          }
          if (message.indexOf('HTTP 5') !== -1 || message.indexOf('HTTP 429') !== -1 || message.indexOf('連線失敗') !== -1) {
            return { ok: false, queueable: true, message: message };
          }
          return { ok: false, noQueue: true, reason: 'unknown', message: message };
        } catch (e) {
          return { ok: false, queueable: true, message: e.message || '連線失敗' };
        }
      }

      // 自行 fetch：逐列 CAS
      var session = readSession();
      if (!session || !session.access_token) {
        return { ok: false, noQueue: true, reason: 'no_session' };
      }
      var keys = Object.keys(localData);
      if (keys.length === 0) {
        return { ok: true, pushed: 0, unchanged: [], nowISO: nowISO };
      }
      var headers = {
        'apikey': config.anonKey,
        'Authorization': 'Bearer ' + session.access_token,
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      };
      function classify(status) {
        if (status === 401 || status === 403) return { ok: false, noQueue: true, reason: 'auth_failed', message: 'HTTP ' + status };
        if (status >= 500 || status === 429) return { ok: false, queueable: true, message: 'HTTP ' + status };
        return { ok: false, noQueue: true, reason: 'http_error', message: 'HTTP ' + status };
      }

      var remote = {};
      try {
        var curResp = await fetchImpl(
          config.url + '/rest/v1/tw_book_pos_sync?select=id,version,payload',
          { method: 'GET', headers: headers });
        if (!curResp.ok) return classify(curResp.status);
        var curRows = await curResp.json().catch(function () { return null; });
        if (!Array.isArray(curRows)) return { ok: false, queueable: true, message: '遠端版本回應無法解析，未覆寫' };
        curRows.forEach(function (row) { if (row && row.id) remote[row.id] = row; });
      } catch (e) {
        return { ok: false, queueable: true, message: '連線失敗：' + (e.message || e) };
      }

      var pushed = [], conflicts = [], unchanged = [], failed = [];
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var rrow = remote[k];
        if (rrow && rrow.payload && rrow.payload.value === localData[k]) { unchanged.push(k); continue; }
        var body = { payload: { value: localData[k] }, updated_at: nowISO, device_id: deviceId };
        var resp;
        try {
          if (!rrow) {
            body.id = k; body.version = 1;
            resp = await fetchImpl(config.url + '/rest/v1/tw_book_pos_sync',
              { method: 'POST', headers: headers, body: JSON.stringify(body) });
            if (resp.status === 409) { conflicts.push(k); continue; } /* 同時被他裝置建立 */
          } else {
            var ver = (rrow.version == null) ? null : Number(rrow.version);
            body.version = (ver || 0) + 1;
            var q = config.url + '/rest/v1/tw_book_pos_sync?id=eq.' + encodeURIComponent(k) +
              (force ? '' : (ver == null ? '&version=is.null' : '&version=eq.' + encodeURIComponent(ver)));
            resp = await fetchImpl(q, { method: 'PATCH', headers: headers, body: JSON.stringify(body) });
          }
        } catch (e) {
          return { ok: false, queueable: true, pushed: pushed, conflicts: conflicts,
            message: '連線失敗：' + (e.message || e) };
        }
        if (!resp.ok) { failed.push({ key: k, status: resp.status }); continue; }
        if (resp.status === 201 && !rrow) { pushed.push(k); continue; } /* insert 成功以 201 為準 */
        var rowsBack = await resp.json().catch(function () { return null; });
        if (Array.isArray(rowsBack) && rowsBack.length === 0) conflicts.push(k); /* CAS 0 列不覆寫 */
        else if (rowsBack == null) failed.push({ key: k, status: resp.status });
        else pushed.push(k);
      }

      if (conflicts.length) {
        _contractLog({ pushed: pushed.length, conflicts: conflicts.length,
          unchanged: unchanged.length, failed: failed.length }, 'E_CONFLICT', 'push conflict');
        return { ok: false, conflict: true, conflicts: conflicts, pushed: pushed,
          unchanged: unchanged, failed: failed,
          message: '衝突：' + conflicts.length + ' 項已被其他裝置更新，未覆寫（' + conflicts.join('、') + '）' };
      }
      if (failed.length) {
        _contractLog({ pushed: pushed.length, conflicts: 0,
          unchanged: unchanged.length, failed: failed.length }, 'E_HTTP', 'push failed');
        var c = classify(failed[0].status);
        c.pushed = pushed; c.failed = failed;
        return c;
      }
      _contractLog({ pushed: pushed.length, conflicts: 0, unchanged: unchanged.length, failed: 0 },
        null, 'push ok');
      return { ok: true, pushed: pushed.length, unchanged: unchanged, nowISO: nowISO };
    }

    /* --- pullOnLoad --- */
    async function pullOnLoad() {
      var settings = readSettings();
      if (!settings.enabled) {
        return { ok: false, skipped: true, reason: 'disabled' };
      }
      if (!isLoggedIn()) {
        return { ok: false, skipped: true, reason: 'not_logged_in' };
      }

      _setState('syncing', '下載中...');

      var fetchResult = await _fetchCloudRows();
      if (!fetchResult.ok) {
        _setState('error', '下載失敗：' + (fetchResult.reason || ''));
        return { ok: false, message: fetchResult.reason || '下載失敗' };
      }

      var rows = (fetchResult.rows || []).filter(function (r) { return r && isSyncableKey(r.id) && r.payload && typeof r.payload.value === 'string'; }); /* PM 修：非可同步列不計入雲端版本 */
      var cloudMax = cloudMaxUpdatedAt(rows);
      var meta = readMeta();
      var lastSyncedAt = meta.lastSyncedAt || null;
      var dk = dirtyKeys();
      var local = collectLocal();
      var localHasData = Object.keys(local).length > 0;

      // 判斷雲端值是否與本機不同
      var cloudDiffers = false;
      if (rows.length > 0) {
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          if (row.id && row.payload && typeof row.payload.value === 'string') {
            if (local[row.id] !== row.payload.value) {
              cloudDiffers = true;
              break;
            }
          }
        }
      }

      var conflictResult = detectConflict({
        cloudMax: cloudMax,
        lastSyncedAt: lastSyncedAt,
        dirtyKeys: dk,
        localHasData: localHasData,
        cloudDiffers: cloudDiffers
      });

      if (conflictResult.conflict) {
        _conflict = {
          cloudUpdatedAt: cloudMax,
          dirtyKeys: dk
        };
        _setState('conflict', '偵測到衝突：' + conflictResult.reason);
        return {
          ok: false,
          conflict: true,
          cloudUpdatedAt: cloudMax,
          dirtyKeys: dk,
          message: '偵測到衝突，請手動處理'
        };
      }

      // 無衝突且雲端較新 -> 套用
      if (conflictResult.cloudNewer && rows.length > 0) {
        _applying = true;
        var applied = [];
        try {
          for (var j = 0; j < rows.length; j++) {
            var r = rows[j];
            if (r.id && isSyncableKey(r.id) && r.payload && typeof r.payload.value === 'string') {
              storage.setItem(r.id, r.payload.value);
              applied.push(r.id);
            }
          }
        } finally {
          _applying = false;
        }

        // 更新 meta
        var newHashes = {};
        var updatedLocal = collectLocal();
        var ulKeys = Object.keys(updatedLocal);
        for (var k = 0; k < ulKeys.length; k++) {
          newHashes[ulKeys[k]] = hashValue(updatedLocal[ulKeys[k]]);
        }
        var nowISO = new Date(nowFn()).toISOString();
        writeMeta(Object.assign({}, readMeta(), {
          lastSyncedAt: cloudMax || nowISO,
          lastPullAt: nowISO,
          hashes: newHashes
        }));
        _lastPullAt = nowISO;
        _setState('idle', '下載完成，請重新整理頁面');
        return { ok: true, applied: applied, message: '下載完成，請重新整理頁面' };
      }

      // 雲端不比 baseline 新
      _setState('idle', '已是最新');
      return { ok: true, applied: [], message: '已是最新' };
    }

    /* --- pushNow --- */
    async function pushNow(opts) {
      opts = opts || {};
      var force = !!opts.force;
      var reason = opts.reason || 'manual';

      var settings = readSettings();
      if (!settings.enabled) {
        return { ok: false, skipped: true, reason: 'disabled' };
      }
      if (!isLoggedIn()) {
        return { ok: false, skipped: true, reason: 'not_logged_in' };
      }

      /* PM 修：本機無未同步變更時不上傳（結帳 hook/佇列重試重複觸發不浪費請求） */
      if (!force && readMeta().hashes && dirtyKeys().length === 0) {
        writeQueue([]);
        _setState('idle', '本機無變更，免上傳');
        return { ok: true, skipped: true, reason: 'clean', pushed: 0 };
      }
      _setState('syncing', '上傳中...');

      // 衝突偵測
      if (!force) {
        var fetchResult = await _fetchCloudRows();
        if (fetchResult.ok) {
          var rows = fetchResult.rows;
          var cloudMax = cloudMaxUpdatedAt(rows);
          var meta = readMeta();
          var lastSyncedAt = meta.lastSyncedAt || null;
          var dk = dirtyKeys();
          var local = collectLocal();
          var localHasData = Object.keys(local).length > 0;

          var cloudDiffers = false;
          if (rows.length > 0) {
            for (var i = 0; i < rows.length; i++) {
              var row = rows[i];
              if (row.id && row.payload && typeof row.payload.value === 'string') {
                if (local[row.id] !== row.payload.value) {
                  cloudDiffers = true;
                  break;
                }
              }
            }
          }

          var conflictResult = detectConflict({
            cloudMax: cloudMax,
            lastSyncedAt: lastSyncedAt,
            dirtyKeys: dk,
            localHasData: localHasData,
            cloudDiffers: cloudDiffers
          });

          if (conflictResult.conflict) {
            _conflict = {
              cloudUpdatedAt: cloudMax,
              dirtyKeys: dk
            };
            _setState('conflict', '雲端較新，不覆蓋。請手動處理衝突。');
            return {
              ok: false,
              conflict: true,
              cloudUpdatedAt: cloudMax,
              dirtyKeys: dk,
              message: '雲端較新，不覆蓋。請使用 resolveConflict 處理。'
            };
          }
        }
      }

      // 執行上傳
      var localData = collectLocal();
      var pushResult;
      try {
        pushResult = await _doPush(localData, { force: force });
      } catch (e) {
        pushResult = { ok: false, queueable: true, message: e.message || '連線失敗' };
      }

      if (pushResult.ok) {
        // 成功
        var nowISO = pushResult.nowISO || new Date(nowFn()).toISOString();
        var newHashes = {};
        var lk = Object.keys(localData);
        for (var m = 0; m < lk.length; m++) {
          newHashes[lk[m]] = hashValue(localData[lk[m]]);
        }
        writeMeta(Object.assign({}, readMeta(), {
          lastSyncedAt: nowISO,
          lastPushAt: nowISO,
          hashes: newHashes
        }));
        _lastPushAt = nowISO;

        writeQueue([]); /* PM 修：全量快照上傳成功即清佇列（原稿以 reason 比對 key 永遠清不掉） */

        _setState('idle', '上傳成功');
        return { ok: true, pushed: pushResult.pushed || 0 };
      }

      // CAS 衝突：不覆寫、不更新 hashes、不清除離線佇列（保留待使用者處置）
      if (pushResult.conflict) {
        _conflict = { conflicts: pushResult.conflicts || [], dirtyKeys: pushResult.conflicts || [] };
        _setState('conflict', '雲端較新，不覆蓋。請手動處理衝突。');
        return { ok: false, conflict: true, conflicts: pushResult.conflicts || [],
          pushed: pushResult.pushed || [], message: pushResult.message || '版本衝突，未覆寫' };
      }

      // 失敗分析
      if (pushResult.noQueue) {
        if (pushResult.reason === 'auth_failed' || pushResult.reason === 'not_logged_in' || pushResult.reason === 'session_expired') {
          _setState('not-logged-in', '登入已失效，請重新登入');
          return { ok: false, noQueue: true, reason: pushResult.reason, message: pushResult.message || '' };
        }
        _setState('error', '上傳失敗：' + (pushResult.message || pushResult.reason || ''));
        return { ok: false, noQueue: true, reason: pushResult.reason, message: pushResult.message || '' };
      }

      if (pushResult.queueable) {
        // 寫入離線佇列
        var q = readQueue();
        var existing = null;
        for (var p = 0; p < q.length; p++) {
          if (q[p].reason === reason) {
            existing = q[p];
            break;
          }
        }
        if (existing) {
          existing.attempts = (existing.attempts || 0) + 1;
          existing.nextRetryAt = nowFn() + backoffMs(existing.attempts);
        } else {
          q.push({
            id: 'q_' + nowFn() + '_' + Math.random().toString(36).slice(2, 8),
            enqueuedAt: new Date(nowFn()).toISOString(),
            attempts: 1,
            nextRetryAt: nowFn() + backoffMs(1),
            reason: reason
          });
        }
        writeQueue(q);

        // 排程重試
        var lastItem = q[q.length - 1];
        var delay = backoffMs(lastItem.attempts);
        var timer = setTimeoutImpl(function () {
          if (!_destroyed) {
            pushNow({ reason: reason }) /* PM 修：重試不可繞過衝突保護 */;
          }
        }, delay);
        _retryTimers.push(timer);

        _setState('offline-queued', '離線，已排入佇列等待重試');
        return { ok: false, queued: true, message: '離線，已排入佇列' };
      }

      _setState('error', '上傳失敗：' + (pushResult.message || ''));
      return { ok: false, message: pushResult.message || '' };
    }

    /* --- resolveConflict --- */
    async function resolveConflict(action) {
      if (action === 'force-push') {
        _conflict = null;
        return await pushNow({ force: true, reason: 'conflict-force-push' });
      }

      if (action === 'pull-overwrite') {
        _conflict = null;
        var fetchResult = await _fetchCloudRows();
        if (!fetchResult.ok) {
          _setState('error', '下載失敗：' + (fetchResult.reason || ''));
          return { ok: false, message: fetchResult.reason || '下載失敗' };
        }

        var rows = fetchResult.rows;
        _applying = true;
        var applied = [];
        try {
          for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (r.id && isSyncableKey(r.id) && r.payload && typeof r.payload.value === 'string') {
              storage.setItem(r.id, r.payload.value);
              applied.push(r.id);
            }
          }
        } finally {
          _applying = false;
        }

        var cloudMax = cloudMaxUpdatedAt(rows);
        var newHashes = {};
        var updatedLocal = collectLocal();
        var ulKeys = Object.keys(updatedLocal);
        for (var k = 0; k < ulKeys.length; k++) {
          newHashes[ulKeys[k]] = hashValue(updatedLocal[ulKeys[k]]);
        }
        var nowISO = new Date(nowFn()).toISOString();
        writeMeta(Object.assign({}, readMeta(), {
          lastSyncedAt: cloudMax || nowISO,
          lastPullAt: nowISO,
          hashes: newHashes
        }));
        _lastPullAt = nowISO;
        _setState('idle', '已以雲端覆蓋本機，請重新整理頁面');
        return { ok: true, applied: applied, message: '已以雲端覆蓋本機，請重新整理頁面' };
      }

      if (action === 'dismiss') {
        _conflict = null;
        _setState('idle', '衝突已稍後處理');
        return { ok: true, message: '衝突已稍後處理' };
      }

      return { ok: false, message: '未知的 action: ' + action };
    }

    /* --- schedulePush --- */
    function schedulePush(reason) {
      var settings = readSettings();
      if (!settings.enabled) return false;
      if (!isLoggedIn()) return false;

      // 清除既有 timer
      if (_debounceTimer !== null) {
        clearTimeoutImpl(_debounceTimer);
        _debounceTimer = null;
      }

      var delay = debounceOverride || settings.debounceMs || 3000;
      _debounceTimer = setTimeoutImpl(function () {
        _debounceTimer = null;
        if (!_destroyed) {
          pushNow({ reason: reason || 'debounced' });
        }
      }, delay);

      return true;
    }

    /* --- notifyChanged --- */
    function notifyChanged(reason) {
      return schedulePush(reason || 'notify');
    }

    /* --- handleStorageEvent --- */
    function handleStorageEvent(event) {
      if (_applying) return false;
      if (!event || !event.key) return false;
      if (!isSyncableKey(event.key)) return false;
      if (event.newValue === event.oldValue) return false;
      return schedulePush('storage');
    }

    /* --- handleDataChangedEvent --- */
    function handleDataChangedEvent(event) {
      return schedulePush('data-changed');
    }

    /* --- handleCheckoutClick --- */
    function handleCheckoutClick(event) {
      if (!event || !event.target) return false;
      var target = event.target;

      var isCheckout = false;
      if (target.id === 'checkoutBtn' || target.id === 'posCheckout') {
        isCheckout = true;
      }

      if (!isCheckout && typeof target.closest === 'function') {
        if (target.closest('#checkoutBtn,#posCheckout,[data-checkout]')) {
          isCheckout = true;
        }
      }

      if (isCheckout) {
        setTimeoutImpl(function () {
          if (!_destroyed) {
            schedulePush('checkout');
          }
        }, 1500);
        return true;
      }

      return false;
    }

    /* --- processQueue --- */
    async function processQueue() {
      var settings = readSettings();
      if (!settings.enabled) return { ok: false, skipped: true, reason: 'disabled' };
      if (!isLoggedIn()) return { ok: false, skipped: true, reason: 'not_logged_in' };

      var queue = readQueue();
      if (queue.length === 0) return { ok: true, message: '佇列為空' };

      return await pushNow({ reason: 'queue-retry' }); /* PM 修：佇列重試不可繞過衝突保護 */
    }

    /* --- start --- */
    async function start() {
      var settings = readSettings();
      if (!settings.enabled) {
        _setState('disabled', '自動同步已停用');
        return;
      }

      if (!isLoggedIn()) {
        _setState('not-logged-in', '未登入（自動同步待命）');
        return;
      }

      // pullOnLoad
      if (settings.pullOnLoad) {
        var pullResult = await pullOnLoad();
        if (pullResult && pullResult.conflict) {
          return; // 衝突時不繼續
        }
      }

      // 若有 dirty 且無衝突 -> schedulePush
      var dk = dirtyKeys();
      if (dk.length > 0 && _state !== 'conflict') {
        schedulePush('startup-dirty');
      }

      // processQueue
      await processQueue();
    }

    /* --- destroy --- */
    function destroy() {
      _destroyed = true;
      if (_debounceTimer !== null) {
        clearTimeoutImpl(_debounceTimer);
        _debounceTimer = null;
      }
      for (var i = 0; i < _retryTimers.length; i++) {
        clearTimeoutImpl(_retryTimers[i]);
      }
      _retryTimers = [];
    }

    /* --- 內部旗標取得 --- */
    function isApplying() {
      return _applying;
    }

    return {
      getSettings: getSettings,
      setSettings: setSettings,
      getStatus: getStatus,
      isLoggedIn: isLoggedIn,
      getConfig: getConfig,
      collectLocal: collectLocal,
      dirtyKeys: dirtyKeys,
      pullOnLoad: pullOnLoad,
      pushNow: pushNow,
      resolveConflict: resolveConflict,
      schedulePush: schedulePush,
      notifyChanged: notifyChanged,
      handleStorageEvent: handleStorageEvent,
      handleDataChangedEvent: handleDataChangedEvent,
      handleCheckoutClick: handleCheckoutClick,
      processQueue: processQueue,
      start: start,
      destroy: destroy,
      isApplying: isApplying
    };
  }

  /* ===== mount() ===== */
  var _mounted = false;
  var _mountInstance = null;

  function mount() {
    if (_mounted) return _mountInstance;
    if (typeof document === 'undefined' || typeof localStorage === 'undefined') return null;

    // 避免重複注入
    if (document.getElementById('autoSyncPanel')) {
      _mounted = true;
      return _mountInstance;
    }

    var supabaseApi = (typeof window !== 'undefined' && window.TwBookPosSupabase) || null;
    var deviceId = 'unknown';
    if (typeof location !== 'undefined' && location.pathname) {
      var parts = location.pathname.split('/');
      deviceId = parts[parts.length - 1] || 'unknown';
    }

    var autoSync = createAutoSync({
      storage: localStorage,
      supabaseApi: supabaseApi,
      deviceId: deviceId,
      onStatus: function () { updateUI(); } /* PM 修：狀態變化即更新 UI，取代原稿 2 秒輪詢 */
    });

    _mountInstance = autoSync;

    /* --- UI 面板 --- */
    var panel = document.createElement('div');
    panel.id = 'autoSyncPanel';
    panel.style.cssText = 'position:fixed;bottom:16px;left:8px;z-index:9998;font-family:sans-serif;font-size:13px;background:#fff;border:1px solid #ccc;border-radius:0 8px 0 0;box-shadow:2px -2px 6px rgba(0,0,0,0.1);max-width:320px;';

    var header = document.createElement('div');
    header.id = 'autoSyncHeader';
    header.style.cssText = 'padding:6px 12px;cursor:pointer;user-select:none;font-weight:bold;background:#f0f0f0;border-radius:0 8px 0 0;';
    header.textContent = '🔄 自動同步';

    var body = document.createElement('div');
    body.id = 'autoSyncBody';
    body.style.cssText = 'padding:10px 12px;display:none;';

    // 啟用開關
    var enableLabel = document.createElement('label');
    enableLabel.style.cssText = 'display:block;margin-bottom:6px;cursor:pointer;';
    var enableCb = document.createElement('input');
    enableCb.type = 'checkbox';
    enableCb.id = 'autoSyncEnableCb';
    enableCb.style.cssText = 'margin-right:4px;';
    var enableText = document.createTextNode(' 啟用自動同步');
    enableLabel.appendChild(enableCb);
    enableLabel.appendChild(enableText);

    // 狀態文字
    var statusDiv = document.createElement('div');
    statusDiv.id = 'autoSyncStatus';
    statusDiv.style.cssText = 'margin:6px 0;color:#333;';

    // 最後同步時間
    var lastSyncDiv = document.createElement('div');
    lastSyncDiv.id = 'autoSyncLastSync';
    lastSyncDiv.style.cssText = 'margin:4px 0;color:#666;font-size:12px;';

    // 佇列筆數
    var queueDiv = document.createElement('div');
    queueDiv.id = 'autoSyncQueue';
    queueDiv.style.cssText = 'margin:4px 0;color:#666;font-size:12px;';

    // 按鈕區
    var btnDiv = document.createElement('div');
    btnDiv.style.cssText = 'margin:8px 0;';

    var pushBtn = document.createElement('button');
    pushBtn.id = 'autoSyncPushBtn';
    pushBtn.textContent = '立即上傳';
    pushBtn.style.cssText = 'margin-right:6px;padding:4px 10px;cursor:pointer;';

    var pullBtn = document.createElement('button');
    pullBtn.id = 'autoSyncPullBtn';
    pullBtn.textContent = '立即下載';
    pullBtn.style.cssText = 'padding:4px 10px;cursor:pointer;';

    btnDiv.appendChild(pushBtn);
    btnDiv.appendChild(pullBtn);

    // 衝突區
    var conflictDiv = document.createElement('div');
    conflictDiv.id = 'autoSyncConflict';
    conflictDiv.style.cssText = 'margin:8px 0;padding:8px;background:#fff3cd;border:1px solid #ffc107;border-radius:4px;display:none;';

    var conflictMsg = document.createElement('div');
    conflictMsg.id = 'autoSyncConflictMsg';
    conflictMsg.style.cssText = 'margin-bottom:6px;font-size:12px;';

    var conflictBtns = document.createElement('div');
    var forcePushBtn = document.createElement('button');
    forcePushBtn.id = 'autoSyncForcePushBtn';
    forcePushBtn.textContent = '以本機覆蓋雲端';
    forcePushBtn.style.cssText = 'margin-right:4px;margin-bottom:4px;padding:3px 8px;cursor:pointer;font-size:12px;';

    var pullOverwriteBtn = document.createElement('button');
    pullOverwriteBtn.id = 'autoSyncPullOverwriteBtn';
    pullOverwriteBtn.textContent = '以雲端覆蓋本機';
    pullOverwriteBtn.style.cssText = 'margin-right:4px;margin-bottom:4px;padding:3px 8px;cursor:pointer;font-size:12px;';

    var dismissBtn = document.createElement('button');
    dismissBtn.id = 'autoSyncDismissBtn';
    dismissBtn.textContent = '稍後處理';
    dismissBtn.style.cssText = 'margin-bottom:4px;padding:3px 8px;cursor:pointer;font-size:12px;';

    conflictBtns.appendChild(forcePushBtn);
    conflictBtns.appendChild(pullOverwriteBtn);
    conflictBtns.appendChild(dismissBtn);

    conflictDiv.appendChild(conflictMsg);
    conflictDiv.appendChild(conflictBtns);

    body.appendChild(enableLabel);
    body.appendChild(statusDiv);
    body.appendChild(lastSyncDiv);
    body.appendChild(queueDiv);
    body.appendChild(btnDiv);
    body.appendChild(conflictDiv);

    panel.appendChild(header);
    panel.appendChild(body);
    document.body.appendChild(panel);

    /* --- 事件綁定 --- */
    var collapsed = true;
    header.addEventListener('click', function () {
      collapsed = !collapsed;
      body.style.display = collapsed ? 'none' : 'block';
    });

    enableCb.addEventListener('change', function () {
      autoSync.setSettings({ enabled: enableCb.checked });
      updateUI();
    });

    pushBtn.addEventListener('click', function () {
      autoSync.pushNow({ reason: 'manual-ui' }) /* PM 修：手動上傳也走衝突保護，衝突時顯示處理按鈕 */.then(updateUI);
    });

    pullBtn.addEventListener('click', function () {
      autoSync.pullOnLoad().then(updateUI);
    });

    forcePushBtn.addEventListener('click', function () {
      autoSync.resolveConflict('force-push').then(updateUI);
    });

    pullOverwriteBtn.addEventListener('click', function () {
      autoSync.resolveConflict('pull-overwrite').then(updateUI);
    });

    dismissBtn.addEventListener('click', function () {
      autoSync.resolveConflict('dismiss').then(updateUI);
    });

    /* --- 更新 UI --- */
    function updateUI() {
      if (typeof enableCb === 'undefined' || !enableCb) return;
      var status = autoSync.getStatus();
      var settings = autoSync.getSettings();

      enableCb.checked = settings.enabled;

      if (!status.loggedIn) {
        statusDiv.textContent = '未登入（自動同步待命）';
        statusDiv.style.color = '#999';
      } else if (status.state === 'syncing') {
        statusDiv.textContent = '同步中...';
        statusDiv.style.color = '#007bff';
      } else if (status.state === 'conflict') {
        statusDiv.textContent = '⚠️ 衝突';
        statusDiv.style.color = '#dc3545';
      } else if (status.state === 'offline-queued') {
        statusDiv.textContent = '離線（已排入佇列）';
        statusDiv.style.color = '#fd7e14';
      } else if (status.state === 'disabled') {
        statusDiv.textContent = '已停用';
        statusDiv.style.color = '#999';
      } else if (status.state === 'not-logged-in') {
        statusDiv.textContent = '未登入（自動同步待命）';
        statusDiv.style.color = '#999';
      } else if (status.state === 'error') {
        statusDiv.textContent = '錯誤：' + (status.message || '');
        statusDiv.style.color = '#dc3545';
      } else {
        statusDiv.textContent = status.message || '就緒';
        statusDiv.style.color = '#28a745';
      }

      lastSyncDiv.textContent = status.lastSyncedAt
        ? '最後同步：' + status.lastSyncedAt
        : '尚未同步';

      queueDiv.textContent = '佇列筆數：' + (status.queueLength || 0);

      // 衝突顯示
      if (status.conflict) {
        conflictDiv.style.display = 'block';
        conflictMsg.textContent = '雲端更新時間：' + (status.conflict.cloudUpdatedAt || '未知') +
          '，本機未上傳：' + (status.conflict.dirtyKeys || []).length + ' 筆';
      } else {
        conflictDiv.style.display = 'none';
      }
    }

    /* --- 監聽事件 --- */
    window.addEventListener('storage', function (e) {
      autoSync.handleStorageEvent(e);
    });

    window.addEventListener('twBookPosDataChanged', function (e) {
      autoSync.handleDataChangedEvent(e);
    });

    window.addEventListener('online', function () {
      autoSync.processQueue().then(updateUI);
    });

    document.addEventListener('click', function (e) {
      autoSync.handleCheckoutClick(e);
    }, true);

    /* --- patch localStorage.setItem --- */
    var settings = autoSync.getSettings();
    if (settings.patchSetItem) {
      var originalSetItem = localStorage.setItem.bind(localStorage);
      var patched = false;
      // 檢查是否已被 patch
      if (!localStorage.setItem.__autoSyncPatched) {
        localStorage.setItem = function (key, value) {
          var oldVal = null;
          try { oldVal = localStorage.getItem(key); } catch (e) { /* 忽略 */ }
          var ret = originalSetItem(key, value); /* PM 修：先讀舊值、值有變才排程 */
          if (!autoSync.isApplying() && isSyncableKey(key) && String(value) !== oldVal) {
            autoSync.schedulePush('local-write');
          }
          return ret;
        };
        localStorage.setItem.__autoSyncPatched = true;
        patched = true;
      }
    }

    updateUI();

    /* --- 延遲啟動 --- */
    setTimeout(function () {
      if (!_mounted) return;
      autoSync.start().then(updateUI);
    }, 800);

    _mounted = true;
    return autoSync;
  }

  /* ===== 匯出 ===== */
  var exports = {
    createAutoSync: createAutoSync,
    mount: mount,
    isSyncableKey: isSyncableKey,
    hashValue: hashValue,
    cloudMaxUpdatedAt: cloudMaxUpdatedAt,
    detectConflict: detectConflict,
    backoffMs: backoffMs,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    SETTINGS_KEY: SETTINGS_KEY,
    META_KEY: META_KEY,
    QUEUE_KEY: QUEUE_KEY,
    SESSION_KEY: SESSION_KEY,
    CONFIG_KEY: CONFIG_KEY
  };


  /* ===== Node 自測（PM 補：原稿自測段遭輸出上限截斷，核心與 UI 為 NVIDIA Qwen4 原稿）===== */
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    (async function () {
      var assert = require('assert');
      var n = 0;
      function pass(name) { n++; console.log('PASS ' + name); }
      function mem() {
        var m = {};
        return {
          get length() { return Object.keys(m).length; },
          key: function (i) { return Object.keys(m)[i]; },
          getItem: function (k) { return k in m ? m[k] : null; },
          setItem: function (k, v) { m[k] = String(v); },
          removeItem: function (k) { delete m[k]; }
        };
      }
      function timers() {
        var pending = [];
        return {
          pending: pending,
          setTimeout: function (fn, ms) { var t = { fn: fn, ms: ms, cleared: false }; pending.push(t); return t; },
          clearTimeout: function (t) { if (t) t.cleared = true; },
          runAll: function () {
            var list = pending.splice(0, pending.length);
            list.forEach(function (t) { if (!t.cleared) t.fn(); });
            return list.filter(function (t) { return !t.cleared; }).length;
          }
        };
      }
      var NOW = Date.parse('2026-12-18T10:00:00Z');
      function login(st) {
        st.setItem(SESSION_KEY, JSON.stringify({
          access_token: 'AT', refresh_token: 'RT',
          expires_at: Math.floor(NOW / 1000) + 3600, user: { id: 'u1', email: 'shop@example.com' }
        }));
      }
      function resp(status, body) {
        return { ok: status >= 200 && status < 300, status: status, json: async function () { return body; } };
      }
      var tick = function () { return new Promise(function (r) { setImmediate(r); }); };

      // 1 未登入：不 fetch、不丟例外
      var calls1 = 0;
      var a1 = createAutoSync({ storage: mem(), now: function () { return NOW; },
        fetchImpl: async function () { calls1++; return resp(200, []); } });
      assert.strictEqual((await a1.pullOnLoad()).skipped, true);
      assert.strictEqual((await a1.pushNow()).skipped, true);
      assert.strictEqual(a1.schedulePush('x'), false);
      assert.strictEqual(calls1, 0);
      pass('未登入不動作不報錯、零 fetch');

      // 2 已登入開頁下載：雲端較新、本機乾淨 -> 套用
      var st2 = mem(); login(st2);
      st2.setItem('twBookPosCatalogV1', '{"old":1}');
      st2.setItem(META_KEY, JSON.stringify({ lastSyncedAt: '2026-12-18T09:00:00Z',
        hashes: { twBookPosCatalogV1: hashValue('{"old":1}') } }));
      var a2 = createAutoSync({ storage: st2, now: function () { return NOW; },
        fetchImpl: async function (u, o) {
          assert.strictEqual(o.headers.apikey, DEFAULT_CONFIG.anonKey);
          assert.strictEqual(o.headers.Authorization, 'Bearer AT');
          return resp(200, [
            { id: 'twBookPosCatalogV1', payload: { value: '{"new":2}' }, updated_at: '2026-12-18T09:30:00Z' },
            { id: SESSION_KEY, payload: { value: 'evil' }, updated_at: '2026-12-18T09:30:00Z' }
          ]);
        } });
      var r2 = await a2.pullOnLoad();
      assert.strictEqual(r2.ok, true, JSON.stringify(r2));
      assert.strictEqual(st2.getItem('twBookPosCatalogV1'), '{"new":2}');
      assert.strictEqual(JSON.parse(st2.getItem(SESSION_KEY)).access_token, 'AT');
      assert.deepStrictEqual(a2.dirtyKeys(), []);
      pass('開頁自動下載套用雲端較新資料、session 列不覆寫');

      // 3 衝突保護：雲端較新 + 本機 dirty -> 不 POST；force-push 才上傳
      var st3 = mem(); login(st3);
      st3.setItem('twBookPosCatalogV1', '{"local":1}');
      st3.setItem(META_KEY, JSON.stringify({ lastSyncedAt: '2026-12-18T09:00:00Z',
        hashes: { twBookPosCatalogV1: hashValue('{"base":0}') } }));
      var posts3 = 0;
      var a3 = createAutoSync({ storage: st3, now: function () { return NOW; },
        fetchImpl: async function (u, o) {
          if (o.method === 'POST' || o.method === 'PATCH') { posts3++; return resp(200, [{ id: 'twBookPosCatalogV1' }]); }
          return resp(200, [{ id: 'twBookPosCatalogV1', payload: { value: '{"cloud":9}' },
            updated_at: '2026-12-18T09:30:00Z' }]);
        } });
      var r3 = await a3.pushNow();
      assert.strictEqual(r3.conflict, true);
      assert.strictEqual(posts3, 0);
      assert.strictEqual(a3.getStatus().state, 'conflict');
      var r3b = await a3.resolveConflict('force-push');
      assert.strictEqual(r3b.ok, true);
      assert.strictEqual(posts3, 1);
      pass('衝突保護擋上傳、resolveConflict force-push 才覆蓋');

      // 4 上傳成功：headers、body 不含 session/自身 key、dirty 清空
      var st4 = mem(); login(st4);
      st4.setItem('twBookPosCatalogV1', '{"a":1}');
      st4.setItem(SETTINGS_KEY, '{"enabled":true}');
      var seen4 = null;
      var a4 = createAutoSync({ storage: st4, now: function () { return NOW; },
        fetchImpl: async function (u, o) {
          if (o.method === 'POST') { seen4 = { u: u, o: o }; return resp(201, []); }
          return resp(200, []);
        } });
      assert.strictEqual((await a4.pushNow()).ok, true);
      assert.strictEqual(seen4.o.headers.apikey, DEFAULT_CONFIG.anonKey);
      assert.strictEqual(seen4.o.headers.Authorization, 'Bearer AT');
      assert.ok(seen4.o.body.indexOf('twBookPosCatalogV1') > -1);
      assert.strictEqual(seen4.o.body.indexOf(SESSION_KEY), -1);
      assert.strictEqual(seen4.o.body.indexOf('knowderAutoSync'), -1);
      assert.deepStrictEqual(a4.dirtyKeys(), []);
      pass('上傳 headers 正確、body 不含 session/自身狀態 key');

      // 5 debounce：三次只排一次、只 POST 一次
      var st5 = mem(); login(st5);
      st5.setItem('twBookPosSalesV1', '[1]');
      var tm5 = timers(); var posts5 = 0;
      var a5 = createAutoSync({ storage: st5, now: function () { return NOW; },
        setTimeoutImpl: tm5.setTimeout, clearTimeoutImpl: tm5.clearTimeout,
        fetchImpl: async function (u, o) {
          if (o.method === 'POST') { posts5++; return resp(201, []); }
          return resp(200, []);
        } });
      a5.schedulePush('a'); a5.schedulePush('b'); a5.notifyChanged('c');
      assert.strictEqual(tm5.runAll(), 1);
      await tick(); await tick();
      assert.strictEqual(posts5, 1);
      pass('debounce 合併多次變更只上傳一次');

      // 6 離線佇列 + backoff + 恢復重試清佇列
      assert.strictEqual(backoffMs(1), 5000);
      assert.strictEqual(backoffMs(2), 10000);
      assert.strictEqual(backoffMs(99), 300000);
      var st6 = mem(); login(st6);
      st6.setItem('twBookPosSalesV1', '[2]');
      var tm6 = timers(); var online6 = false;
      var a6 = createAutoSync({ storage: st6, now: function () { return NOW; },
        setTimeoutImpl: tm6.setTimeout, clearTimeoutImpl: tm6.clearTimeout,
        fetchImpl: async function (u, o) {
          if (!online6) throw new Error('offline');
          if (o.method === 'POST') return resp(201, []);
          return resp(200, []);
        } });
      var r6 = await a6.pushNow();
      assert.strictEqual(r6.queued, true);
      assert.strictEqual(JSON.parse(st6.getItem(QUEUE_KEY)).length, 1);
      assert.strictEqual(a6.getStatus().state, 'offline-queued');
      online6 = true;
      assert.strictEqual((await a6.processQueue()).ok, true);
      assert.strictEqual(JSON.parse(st6.getItem(QUEUE_KEY)).length, 0);
      pass('離線入佇列、backoff 正確、恢復後重試成功清佇列');

      // 7 storage / 結帳 hook
      var st7 = mem(); login(st7);
      var tm7 = timers();
      var a7 = createAutoSync({ storage: st7, now: function () { return NOW; },
        setTimeoutImpl: tm7.setTimeout, clearTimeoutImpl: tm7.clearTimeout,
        fetchImpl: async function () { return resp(200, []); } });
      assert.strictEqual(a7.handleStorageEvent({ key: 'twBookPosSalesV1', oldValue: '[]', newValue: '[1]' }), true);
      assert.strictEqual(a7.handleStorageEvent({ key: SESSION_KEY, oldValue: 'a', newValue: 'b' }), false);
      assert.strictEqual(a7.handleCheckoutClick({ target: { id: 'checkoutBtn' } }), true);
      assert.strictEqual(a7.handleCheckoutClick({ target: { id: 'otherBtn' } }), false);
      assert.strictEqual(a7.handleDataChangedEvent({}), true);
      pass('storage/自訂事件/結帳按鈕 hook 觸發正確、session 變更不觸發');

      // 8 停用不 fetch；假 supabaseApi 優先呼叫
      var st8 = mem(); login(st8);
      st8.setItem('twBookPosCatalogV1', '{"a":1}');
      var calls8 = 0;
      var a8 = createAutoSync({ storage: st8, now: function () { return NOW; },
        fetchImpl: async function () { calls8++; return resp(200, []); } });
      a8.setSettings({ enabled: false });
      assert.strictEqual((await a8.pushNow()).skipped, true);
      assert.strictEqual(calls8, 0);
      var apiCalls = [];
      var fakeApi = {
        getConfig: function () { return { url: DEFAULT_CONFIG.url, anonKey: DEFAULT_CONFIG.anonKey }; },
        createClient: function () {
          return {
            pullSnapshot: async function (apply) { apiCalls.push('pull:' + apply); return { ok: true, rows: [], applied: [] }; },
            pushSnapshot: async function () { apiCalls.push('push'); return { ok: true, pushed: ['twBookPosCatalogV1'] }; }
          };
        }
      };
      var st8b = mem(); login(st8b);
      st8b.setItem('twBookPosCatalogV1', '{"a":1}');
      var a8b = createAutoSync({ storage: st8b, supabaseApi: fakeApi, now: function () { return NOW; },
        fetchImpl: async function () { throw new Error('不應直接 fetch'); } });
      assert.strictEqual((await a8b.pushNow()).ok, true);
      assert.deepStrictEqual(apiCalls, ['pull:false', 'push']);
      pass('停用不動作；有 TwBookPosSupabase 時優先用其 pull/push 公開函式');

      // 9 NEXT20 A1 CAS：PATCH 0 列衝突不覆寫回清單＋佇列保留；相同 payload 跳過
      var st9 = mem(); login(st9);
      st9.setItem('twBookPosCatalogV1', '{"local":1}');
      st9.setItem('twBookPosSalesV1', '[9]');
      st9.setItem(META_KEY, JSON.stringify({ lastSyncedAt: '2026-12-18T09:00:00Z',
        hashes: { twBookPosCatalogV1: hashValue('{"base":0}'), twBookPosSalesV1: hashValue('[8]') } }));
      st9.setItem(QUEUE_KEY, JSON.stringify([{ id: 'q_old', reason: 'offline', attempts: 1 }]));
      var patchUrls9 = [];
      var a9 = createAutoSync({ storage: st9, now: function () { return NOW; },
        fetchImpl: async function (u, o) {
          if (o.method === 'PATCH') { patchUrls9.push(u); return resp(200, []); } /* CAS 0 列 */
          if (o.method === 'POST') return resp(201, [{ id: 'x' }]);
          return resp(200, [
            { id: 'twBookPosCatalogV1', version: 7, payload: { value: '{"cloud":9}' }, updated_at: '2026-12-18T08:00:00Z' },
            { id: 'twBookPosSalesV1', version: 3, payload: { value: '[9]' }, updated_at: '2026-12-18T08:00:00Z' }
          ]);
        } });
      var r9 = await a9.pushNow({ reason: 'cas-test' });
      assert.strictEqual(r9.conflict, true, JSON.stringify(r9));
      assert.deepStrictEqual(r9.conflicts, ['twBookPosCatalogV1'], '衝突清單只含 0 列者');
      assert.strictEqual(patchUrls9.length, 1, '相同 payload 的 sales 不發 PATCH（冪等跳過）');
      assert.ok(patchUrls9[0].indexOf('id=eq.twBookPosCatalogV1') > -1 &&
                patchUrls9[0].indexOf('version=eq.7') > -1, 'PATCH 帶 version 條件：' + patchUrls9[0]);
      assert.strictEqual(JSON.parse(st9.getItem(QUEUE_KEY)).length, 1, '衝突保留離線佇列');
      assert.strictEqual(a9.getStatus().state, 'conflict');
      pass('CAS 0 列衝突回清單不覆寫、佇列保留、相同 payload 跳過');

      // 10 冪等連跑：遠端已是本機值 -> 第二次 pushed 0、零寫入請求
      var st10 = mem(); login(st10);
      st10.setItem('twBookPosCatalogV1', '{"a":1}');
      st10.setItem(META_KEY, JSON.stringify({ lastSyncedAt: '2026-12-18T09:00:00Z',
        hashes: { twBookPosCatalogV1: hashValue('{"base":0}') } }));
      var writes10 = 0;
      var a10 = createAutoSync({ storage: st10, now: function () { return NOW; },
        fetchImpl: async function (u, o) {
          if (o.method === 'PATCH' || o.method === 'POST') { writes10++; return resp(200, [{ id: 'x' }]); }
          return resp(200, [{ id: 'twBookPosCatalogV1', version: 5,
            payload: { value: '{"a":1}' }, updated_at: '2026-12-18T08:00:00Z' }]);
        } });
      var r10 = await a10.pushNow();
      assert.strictEqual(r10.ok, true, JSON.stringify(r10));
      assert.strictEqual(r10.pushed, 0, '冪等：變更 0');
      assert.strictEqual(writes10, 0, '冪等：零寫入請求');
      pass('冪等連跑第二次變更 0');

      console.log('ALL PASS (' + n + ')');
    })().catch(function (e) { console.error('SELF-TEST FAILED:', e); process.exit(1); });
  }

  return exports;
});
