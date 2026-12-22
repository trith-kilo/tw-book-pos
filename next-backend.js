'use strict';

/**
 * next-backend.js — 知識達文化圖書銷售系統 真後端骨架（Supabase REST）
 * 作者：核心邏輯 NVIDIA Qwen4（qwen/qwen4-35b-a3b，custom.nvidia 免費派工）；
 *       三多利（PM/QA）修補與 Node 自測。
 *
 * 用途：提供前端離線優先架構的雲端同步骨幹，包含設定驗證、衝突解析、
 *       推送/拉取快照、佇列重送等功能。
 *
 * 狀態（2026-12-18 更新）：Supabase 專案 knowder-pos 已建，表 tw_book_pos_sync
 *   已建、RLS 僅 authenticated。預設填入 Project URL + publishable key（可改）。
 *   店用帳號待建；同步需先經 supabase-sync.js 登入（Bearer access_token），
 *   未登入擋下。未經 testConnection 驗證不可宣稱在線。
 *
 * 安全警告：
 *   - 本模組只可存放 anon / publishable key。
 *   - 絕不可存放 service_role key（sb_secret_ 開頭或 JWT role=service_role）。
 *   - service_role key 一旦落地前端即為重大安全漏洞。
 *
 * Supabase 建表 SQL（僅供參考，請在 Supabase SQL Editor 執行）：
 *
 *   CREATE TABLE tw_book_pos_sync (
 *     id         TEXT PRIMARY KEY,
 *     payload    JSONB,
 *     updated_at TIMESTAMPTZ DEFAULT now(),
 *     device_id  TEXT,
 *     version    INT DEFAULT 1
 *   );
 *
 *   ⚠️ 警告：必須啟用 RLS（Row Level Security）並設定適當的 policy，
 *      否則任何持有 anon key 的人皆可讀寫全部資料！
 *      範例：
 *      ALTER TABLE tw_book_pos_sync ENABLE ROW LEVEL SECURITY;
 *      CREATE POLICY "Allow anon select" ON tw_book_pos_sync FOR SELECT USING (true);
 *      CREATE POLICY "Allow anon upsert" ON tw_book_pos_sync FOR INSERT WITH CHECK (true);
 *      CREATE POLICY "Allow anon update" ON tw_book_pos_sync FOR UPDATE USING (true);
 *   ⚠️ 上述 USING(true) 範例等於任何人可讀寫，僅供骨架驗證；
 *      實際專案已改為登入限定 policy（authenticated select/insert/update，無 delete）。
 *
 * 已串接：admin/index/shop/mobile 內嵌 supabase-sync.js 登入/同步面板；
 *   本模組供 admin 後端分頁使用，帶 access_token 同步。
 */

;(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TwBookPosBackend = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  // ─── 常數 ────────────────────────────────────────────────────────────────
  var CONFIG_KEY = 'twBookPosBackendConfigV1';
  /* NEXT20 P0 契約接線（fail-open）：push 結果過 next-contract.js checkWrite 邊界
     （supabase 表 tw_book_pos_sync）＋ logLine 結構化 log（遮罩、只記筆數）。
     契約模組缺席/拋錯/邊界不符一律只 console.warn，不擋同步——不可因契約壞掉斷同步。 */
  function _contractLog(counts, code, message) {
    try {
      var C = (typeof globalThis !== 'undefined') ? globalThis.NextContract : null;
      if (!C || typeof C.checkWrite !== 'function' || typeof C.logLine !== 'function') {
        if (typeof console !== 'undefined' && console.warn)
          console.warn('[next-contract] 契約模組缺席，fail-open 不擋同步（module=next-backend）');
        return;
      }
      var chk = C.checkWrite('next-backend', { kind: 'supabase', table: 'tw_book_pos_sync' });
      var boundaryOk = !!(chk && chk.ok);
      if (typeof console !== 'undefined' && console.log)
        console.log(C.logLine({ module: 'next-backend', counts: counts || {},
          code: boundaryOk ? code : ((chk && chk.code) || 'E_BOUNDARY'),
          message: boundaryOk ? message
            : 'checkWrite 邊界警告（fail-open 不擋同步）：' + ((chk && chk.message) || '') }));
    } catch (e) {
      try { console.warn('[next-contract] 契約呼叫失敗，fail-open 不擋同步（module=next-backend）：' + (e && e.message)); } catch (_) {}
    }
  }
  var QUEUE_KEY = 'twBookPosBackendQueueV1';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';
  var SYNC_TABLE = 'tw_book_pos_sync';
  var DEFAULT_CONFIG = {
    url: 'https://zkwrlapmsjbdsfyslvab.supabase.co',
    anonKey: 'sb_publishable_6Uu7XIlxfzE_euftKu8CAw_nRAAbSae'
  };
  var EXCLUDE_SYNC_KEYS = [SESSION_KEY, CONFIG_KEY, QUEUE_KEY];

  // ─── 工具函式 ────────────────────────────────────────────────────────────

  /**
   * 解析 JWT payload（第二段 base64url），失敗回 null。
   * 僅用於驗證 role，不做簽章驗證。
   */
  function decodeJwtPayload(key) {
    try {
      if (typeof key !== 'string') return null;
      var parts = key.split('.');
      if (parts.length !== 3) return null;
      var payload = parts[1];
      // base64url → base64
      var base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      // 補 padding
      while (base64.length % 4 !== 0) base64 += '=';

      var json;
      if (typeof Buffer !== 'undefined') {
        json = Buffer.from(base64, 'base64').toString('utf-8');
      } else if (typeof atob === 'function') {
        json = decodeURIComponent(
          atob(base64).split('').map(function (c) {
            return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
          }).join('')
        );
      } else {
        return null;
      }
      return JSON.parse(json);
    } catch (e) {
      return null;
    }
  }

  /**
   * 驗證 Supabase 設定。
   * 回 {ok, errors:[], warnings:[], normalized:{url, anonKey}}
   */
  function validateSupabaseConfig(cfg) {
    var errors = [];
    var warnings = [];
    var url = (cfg && cfg.url) || '';
    var anonKey = (cfg && cfg.anonKey) || '';

    // ── url 驗證 ──
    if (!url) {
      errors.push('url 為必填欄位，不可空白。');
    } else {
      try {
        var u = new URL(url);
        if (u.protocol !== 'https:') {
          errors.push('url 必須使用 HTTPS 協定。');
        }
        if (!u.hostname.endsWith('.supabase.co')) {
          errors.push('url 的 hostname 必須以 .supabase.co 結尾。');
        }
        if (u.username || u.password) {
          errors.push('url 不可包含帳號密碼。');
        }
        if (u.search) {
          errors.push('url 不可包含查詢參數（query string）。');
        }
        if (u.hash) {
          errors.push('url 不可包含雜湊（hash）。');
        }
        if (u.pathname && u.pathname !== '/') {
          errors.push('url 的路徑只能為空或 /。');
        }
      } catch (e) {
        errors.push('url 格式無效，無法解析。');
      }
    }

    // ── anonKey 驗證 ──
    if (!anonKey) {
      errors.push('anonKey 為必填欄位，不可空白。');
    } else if (/\s/.test(anonKey)) {
      errors.push('anonKey 不可包含空白字元。');
    } else if (anonKey.startsWith('sb_secret_')) {
      errors.push('anonKey 不可為 service_role / secret key（sb_secret_ 開頭）。本系統絕不可存放 service_role key，請使用 anon 或 publishable key。');
    } else if (anonKey.startsWith('sb_publishable_')) {
      if (anonKey.length < 20) {
        errors.push('sb_publishable_ 開頭的 key 長度至少需 20 字元。');
      }
      // 通過
    } else {
      // 嘗試 JWT 解析
      var payload = decodeJwtPayload(anonKey);
      if (!payload) {
        errors.push('anonKey 格式無效：非 sb_publishable_ 開頭時必須為有效的 JWT。');
      } else if (payload.role === 'service_role') {
        errors.push('anonKey 的 JWT role 為 service_role，本系統絕不可存放 service_role key，請使用 anon key。');
      } else if (payload.role === 'anon') {
        // 檢查過期
        if (payload.exp && payload.exp * 1000 < Date.now()) {
          errors.push('anonKey 的 JWT 已過期（exp 已超過當前時間）。');
        }
      } else {
        errors.push('anonKey 的 JWT role 必須為 "anon"，當前 role 為 "' + (payload.role || 'undefined') + '"。');
      }
    }

    // 正規化 url
    var normalizedUrl = url;
    if (normalizedUrl) {
      normalizedUrl = normalizedUrl.replace(/\/+$/, '');
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      normalized: { url: normalizedUrl, anonKey: anonKey }
    };
  }

  /**
   * 遮罩 key：只露前 4 後 4，中間 ***。短 key 全遮。
   */
  function maskKey(key) {
    if (typeof key !== 'string' || key.length <= 8) {
      return '***';
    }
    return key.slice(0, 4) + '***' + key.slice(-4);
  }

  /**
   * 建立記憶體儲存體（相容 Web Storage API）。
   */
  function createMemoryStorage() {
    var map = {};
    return {
      getItem: function (k) {
        return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
      },
      setItem: function (k, v) {
        map[k] = String(v);
      },
      removeItem: function (k) {
        delete map[k];
      }
    };
  }

  /**
   * 儲存設定（先驗證，service_role 絕不落地）。
   */
  function saveConfig(storage, cfg) {
    var result = validateSupabaseConfig(cfg);
    if (!result.ok) {
      return { ok: false, errors: result.errors };
    }
    storage.setItem(CONFIG_KEY, JSON.stringify({
      url: result.normalized.url,
      anonKey: result.normalized.anonKey
    }));
    return { ok: true };
  }

  /**
   * 載入設定；未儲存或壞 JSON 時回預設（knowder-pos，可改）。
   */
  function loadConfig(storage) {
    try {
      var raw = storage.getItem(CONFIG_KEY);
      if (raw) {
        var cfg = JSON.parse(raw);
        if (cfg && cfg.url && cfg.anonKey) return cfg;
      }
    } catch (e) { /* 用預設 */ }
    return { url: DEFAULT_CONFIG.url, anonKey: DEFAULT_CONFIG.anonKey };
  }

  /**
   * 清除設定。
   */
  function clearConfig(storage) {
    storage.removeItem(CONFIG_KEY);
  }

  /**
   * 衝突解析純函數。
   *
   * @param {Object} localStore - {twBookPosXxxV1: "raw字串", ...}
   * @param {Array} remoteRows - [{id, payload:{value}, updated_at, device_id, version}]
   * @param {Object} opts - {localUpdatedAt, strategy}
   * @returns {Object} {store, conflicts, pushedKeys, pulledKeys}
   */
  function resolveConflicts(localStore, remoteRows, opts) {
    opts = opts || {};
    var strategy = opts.strategy || 'lww';
    var localUpdatedAt = opts.localUpdatedAt || {};

    // 取得全域 localUpdatedAt 或 per-key
    var globalLocalTime = typeof localUpdatedAt === 'string' ? localUpdatedAt : null;

    function getLocalTime(key) {
      if (typeof localUpdatedAt === 'object' && localUpdatedAt !== null && localUpdatedAt[key]) {
        return localUpdatedAt[key];
      }
      return globalLocalTime || null;
    }

    var store = {};
    var conflicts = [];
    var pushedKeys = [];
    var pulledKeys = [];

    // 複製 localStore 中 twBookPos 開頭的 key
    var localKeys = {};
    Object.keys(localStore || {}).forEach(function (k) {
      if (k.startsWith('twBookPos')) {
        localKeys[k] = true;
        store[k] = localStore[k];
      }
    });

    // 建立 remote map
    var remoteMap = {};
    (remoteRows || []).forEach(function (row) {
      if (row.id && row.id.startsWith('twBookPos')) {
        remoteMap[row.id] = row;
      }
    });

    // 處理所有 key（local + remote）
    var allKeys = {};
    Object.keys(localKeys).forEach(function (k) { allKeys[k] = true; });
    Object.keys(remoteMap).forEach(function (k) { allKeys[k] = true; });

    Object.keys(allKeys).forEach(function (key) {
      var inLocal = localKeys[key] === true;
      var inRemote = remoteMap[key] !== undefined;
      var localVal = inLocal ? localStore[key] : undefined;
      var remoteVal = inRemote && remoteMap[key].payload ? remoteMap[key].payload.value : undefined;

      if (inLocal && !inRemote) {
        // 只有本機 → push
        pushedKeys.push(key);
      } else if (!inLocal && inRemote) {
        // 只有遠端 → pull
        store[key] = remoteVal;
        pulledKeys.push(key);
      } else {
        // 兩邊都有
        if (localVal === remoteVal) {
          // 同值，無事
        } else {
          // 不同 → 衝突
          var lTime = getLocalTime(key);
          var rTime = remoteMap[key].updated_at || null;
          var winner = null;

          if (strategy === 'local') {
            winner = 'local';
          } else if (strategy === 'remote') {
            winner = 'remote';
          } else if (strategy === 'manual') {
            winner = null; // 不決定
          } else {
            // lww
            if (!lTime && !rTime) {
              winner = 'local'; // 同時間（皆無）本機贏
            } else if (!lTime) {
              winner = 'remote';
            } else if (!rTime) {
              winner = 'local';
            } else {
              winner = new Date(lTime).getTime() >= new Date(rTime).getTime() ? 'local' : 'remote';
            }
          }

          conflicts.push({
            key: key,
            localValue: localVal,
            remoteValue: remoteVal,
            localUpdatedAt: lTime,
            remoteUpdatedAt: rTime,
            winner: winner
          });

          if (strategy === 'manual') {
            // 保留本機，不覆寫，不 push 不 pull
          } else if (winner === 'local') {
            store[key] = localVal;
            pushedKeys.push(key);
          } else {
            store[key] = remoteVal;
            pulledKeys.push(key);
          }
        }
      }
    });

    return {
      store: store,
      conflicts: conflicts,
      pushedKeys: pushedKeys,
      pulledKeys: pulledKeys
    };
  }

  /**
   * 建立後端客戶端。
   */
  function createBackendClient(options) {
    options = options || {};
    var storedCfg = (!options.url && options.storage) ? loadConfig(options.storage) : null;
    var url = (options.url || (storedCfg && storedCfg.url) || '').replace(/\/+$/, '');
    var anonKey = options.anonKey || (storedCfg && storedCfg.anonKey) || '';
    var requireAuth = !!options.requireAuth;
    function accessToken() {
      var t = typeof options.accessToken === 'function' ? options.accessToken() : options.accessToken;
      return t || null;
    }
    function authBlock() {
      if (requireAuth && !accessToken()) {
        return { ok: false, reason: 'not_logged_in', message: '請先登入店用帳號再同步' };
      }
      return null;
    }
    var fetchImpl = options.fetchImpl || (typeof globalThis !== 'undefined' && globalThis.fetch) || null;
    var storage = options.storage || createMemoryStorage();
    var deviceId = options.deviceId || 'unknown';
    var now = options.now || function () { return new Date(); };

    // 內部狀態
    var _state = 'not_configured';
    var _online = false;
    var _message = '';
    var _lastSyncAt = null;
    var _lastError = null;

    // 初始化設定驗證
    function _validate() {
      return validateSupabaseConfig({ url: url, anonKey: anonKey });
    }

    function _authHeaders() {
      return {
        'apikey': anonKey,
        'Authorization': 'Bearer ' + (accessToken() || anonKey),
        'Accept': 'application/json'
      };
    }

    function _filterStore(store) {
      var filtered = {};
      Object.keys(store || {}).forEach(function (k) {
        if (k.startsWith('twBookPos') && EXCLUDE_SYNC_KEYS.indexOf(k) === -1) {
          filtered[k] = typeof store[k] === 'string' ? store[k] : JSON.stringify(store[k]);
        }
      });
      return filtered;
    }

    // ─── 佇列操作 ──────────────────────────────────────────────────────────

    function _getQueueRaw() {
      var raw = storage.getItem(QUEUE_KEY);
      if (!raw) return [];
      try {
        var parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    }

    function _setQueue(arr) {
      storage.setItem(QUEUE_KEY, JSON.stringify(arr));
    }

    function enqueue(op) {
      var q = _getQueueRaw();
      q.push(op);
      _setQueue(q);
    }

    function getQueue() {
      return _getQueueRaw();
    }

    function clearQueue() {
      storage.removeItem(QUEUE_KEY);
    }

    // ─── 公開方法 ──────────────────────────────────────────────────────────

    function status() {
      var v = _validate();
      var queue = _getQueueRaw();
      return {
        configured: v.ok,
        state: _state,
        online: _online,
        message: _message || (v.ok ? '尚未驗證連線' : '未設定，未上線'),
        queueLength: queue.length,
        lastSyncAt: _lastSyncAt,
        lastError: _lastError
      };
    }

    async function testConnection() {
      var v = _validate();
      if (!v.ok) {
        _state = 'not_configured';
        _online = false;
        _message = '設定無效，未上線。';
        return { ok: false, errors: v.errors };
      }

      var f = fetchImpl;
      if (!f) {
        return { ok: false, error: '無可用的 fetch 實作。' };
      }

      try {
        var res = await f(url + '/rest/v1/', {
          method: 'GET',
          headers: _authHeaders()
        });

        if (res.ok) {
          _state = 'online';
          _online = true;
          _message = '連線成功，已上線。';
          _lastError = null;
          return { ok: true, status: res.status };
        } else if (res.status === 401 || res.status === 403) {
          _state = 'error';
          _online = false;
          _message = '認證失敗，請檢查 anonKey 是否正確。';
          _lastError = '認證失敗 HTTP ' + res.status;
          return { ok: false, error: '認證失敗（HTTP ' + res.status + '），請確認 anonKey 正確且未過期。' };
        } else {
          _state = 'error';
          _online = false;
          _message = '連線異常，HTTP ' + res.status;
          _lastError = 'HTTP ' + res.status;
          return { ok: false, error: '伺服器回應異常，HTTP ' + res.status };
        }
      } catch (e) {
        _state = 'offline';
        _online = false;
        _message = '無法連線至伺服器。';
        _lastError = e.message || String(e);
        return { ok: false, offline: true, error: e.message || String(e) };
      }
    }

    /* NEXT20 A1：逐列 CAS，禁 upsert 無條件覆寫。
       先讀遠端 id/version/payload：payload 相同跳過（冪等）、新列 POST insert、
       舊列 PATCH ?id=eq&version=eq，0 列=衝突清單回報不覆寫、不入佇列
       （重送同一份舊資料不會解衝突，須先 pull/人工處置）。
       opts.force 僅供使用者明確確認後覆寫。離線/5xx 才入佇列。 */
    async function pushSnapshot(store, opts) {
      opts = opts || {};
      var blocked = authBlock();
      if (blocked) return blocked;
      var v = _validate();
      if (!v.ok) {
        return { ok: false, errors: v.errors };
      }

      var f = fetchImpl;
      if (!f) {
        return { ok: false, error: '無可用的 fetch 實作。' };
      }

      var filtered = _filterStore(store);
      var keys = Object.keys(filtered);
      if (keys.length === 0) {
        return { ok: true, pushed: [], unchanged: [] };
      }

      var nowISO = now().toISOString();
      var headers = Object.assign({}, _authHeaders(), {
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      });
      function queueOrFail(err) {
        _contractLog({ queued: keys.length, pushed: 0, conflicts: 0 }, 'E_OFFLINE', 'push queued/failed: ' + err);
        _lastError = err;
        if (!opts.fromQueue) {
          enqueue({ type: 'push', store: filtered, queuedAt: nowISO, attempts: 0 });
          return { ok: false, queued: true, error: err };
        }
        return { ok: false, error: err };
      }

      var remote = {};
      try {
        var cur = await f(url + '/rest/v1/' + SYNC_TABLE + '?select=id,version,payload',
          { method: 'GET', headers: headers });
        if (!cur.ok) return queueOrFail('讀取遠端版本失敗，HTTP ' + cur.status);
        var curRows = (typeof cur.json === 'function')
          ? await cur.json().catch(function () { return null; }) : null;
        if (!Array.isArray(curRows)) return queueOrFail('遠端版本回應無法解析，未覆寫');
        curRows.forEach(function (row) { if (row && row.id) remote[row.id] = row; });
      } catch (e) {
        return queueOrFail(e.message || String(e));
      }

      var pushed = [], conflicts = [], unchanged = [], failed = [];
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var rrow = remote[k];
        if (rrow && rrow.payload && rrow.payload.value === filtered[k]) { unchanged.push(k); continue; }
        var body = { payload: { value: filtered[k] }, updated_at: nowISO, device_id: deviceId };
        var res;
        try {
          if (!rrow) {
            body.id = k; body.version = 1;
            res = await f(url + '/rest/v1/' + SYNC_TABLE,
              { method: 'POST', headers: headers, body: JSON.stringify(body) });
            if (res.status === 409) { conflicts.push(k); continue; }
          } else {
            var ver = (rrow.version == null) ? null : Number(rrow.version);
            body.version = (ver || 0) + 1;
            var q = url + '/rest/v1/' + SYNC_TABLE + '?id=eq.' + encodeURIComponent(k) +
              (opts.force ? '' : (ver == null ? '&version=is.null' : '&version=eq.' + encodeURIComponent(ver)));
            res = await f(q, { method: 'PATCH', headers: headers, body: JSON.stringify(body) });
          }
        } catch (e) {
          var qf = queueOrFail(e.message || String(e));
          qf.pushed = pushed; qf.conflicts = conflicts;
          return qf;
        }
        if (!res.ok) { failed.push({ key: k, status: res.status }); continue; }
        if (res.status === 201 && !rrow) { pushed.push(k); continue; }
        var rowsBack = (typeof res.json === 'function')
          ? await res.json().catch(function () { return null; }) : null;
        if (Array.isArray(rowsBack) && rowsBack.length === 0) conflicts.push(k);
        else if (rowsBack == null) failed.push({ key: k, status: res.status });
        else pushed.push(k);
      }

      if (conflicts.length) {
        _contractLog({ pushed: pushed.length, conflicts: conflicts.length,
          unchanged: unchanged.length, failed: failed.length }, 'E_CONFLICT', 'push conflict');
        _lastError = '版本衝突，未覆寫：' + conflicts.join('、');
        return { ok: false, conflict: true, conflicts: conflicts, pushed: pushed,
          unchanged: unchanged, failed: failed,
          error: '衝突：' + conflicts.length + ' 項已被其他裝置更新，未覆寫（' + conflicts.join('、') + '）' };
      }
      if (failed.length) {
        _contractLog({ pushed: pushed.length, conflicts: 0,
          unchanged: unchanged.length, failed: failed.length }, 'E_HTTP', 'push failed');
        var ff = queueOrFail('推送失敗，HTTP ' + failed[0].status);
        ff.pushed = pushed; ff.failed = failed;
        return ff;
      }
      _contractLog({ pushed: pushed.length, conflicts: 0, unchanged: unchanged.length, failed: 0 },
        null, 'push ok');
      _lastSyncAt = nowISO;
      _lastError = null;
      return { ok: true, pushed: pushed, unchanged: unchanged };
    }

    async function pullSnapshot() {
      var blocked = authBlock();
      if (blocked) return blocked;
      var v = _validate();
      if (!v.ok) {
        return { ok: false, errors: v.errors };
      }

      var f = fetchImpl;
      if (!f) {
        return { ok: false, error: '無可用的 fetch 實作。' };
      }

      try {
        var res = await f(
          url + '/rest/v1/' + SYNC_TABLE + '?select=id,payload,updated_at,device_id,version',
          { method: 'GET', headers: _authHeaders() }
        );

        if (res.ok) {
          var rows = await res.json();
          if (!Array.isArray(rows)) rows = [];
          var store = {};
          rows.forEach(function (row) {
            if (row.id && row.id.startsWith('twBookPos') && EXCLUDE_SYNC_KEYS.indexOf(row.id) === -1 && row.payload && row.payload.value !== undefined) {
              store[row.id] = row.payload.value;
            }
          });
          return { ok: true, rows: rows, store: store };
        } else {
          var err = '拉取失敗，HTTP ' + res.status;
          _lastError = err;
          return { ok: false, error: err };
        }
      } catch (e) {
        var errMsg = e.message || String(e);
        _lastError = errMsg;
        return { ok: false, offline: true, error: errMsg };
      }
    }

    async function sync(localStore, opts) {
      opts = opts || {};
      var pullResult = await pullSnapshot();
      if (!pullResult.ok) {
        return { ok: false, error: pullResult.error, offline: pullResult.offline || false };
      }

      var merged = resolveConflicts(localStore, pullResult.rows, opts);

      // manual 且有未解衝突 → 不 push
      if (opts.strategy === 'manual' && merged.conflicts.length > 0) {
        return {
          ok: false,
          conflicts: merged.conflicts,
          store: merged.store,
          pushedKeys: merged.pushedKeys,
          pulledKeys: merged.pulledKeys
        };
      }

      // push pushedKeys 對應的子集
      var pushResult = { ok: true, pushed: [] };
      if (merged.pushedKeys.length > 0) {
        var pushStore = {};
        merged.pushedKeys.forEach(function (k) {
          if (merged.store[k] !== undefined) {
            pushStore[k] = merged.store[k];
          }
        });
        pushResult = await pushSnapshot(pushStore, opts);
      }

      return {
        ok: pushResult.ok,
        store: merged.store,
        conflicts: merged.conflicts,
        pushedKeys: merged.pushedKeys,
        pulledKeys: merged.pulledKeys,
        pushResult: pushResult
      };
    }

    async function flushQueue() {
      var q = _getQueueRaw();
      if (q.length === 0) {
        return { ok: true, flushed: 0, remaining: 0 };
      }

      var flushed = 0;
      for (var i = 0; i < q.length; i++) {
        var op = q[i];
        if (op.type === 'push') {
          var result = await pushSnapshot(op.store, { fromQueue: true });
          if (result.ok) {
            flushed++;
            // 移除已成功的（從佇列頭部移除）
            q.splice(i, 1);
            _setQueue(q);
            i--; // 因為 splice 後索引前移
          } else {
            // 失敗：attempts+1 保留，停止
            op.attempts = (op.attempts || 0) + 1;
            _setQueue(q); /* 含 CAS 衝突：保留佇列待人工處置，不覆寫 */
            return { ok: false, flushed: flushed, remaining: q.length,
              conflict: !!result.conflict, conflicts: result.conflicts || [] };
          }
        } else {
          // 未知類型，保留並停止
          _setQueue(q);
          return { ok: false, flushed: flushed, remaining: q.length };
        }
      }

      // 全部成功，清空
      clearQueue();
      return { ok: true, flushed: flushed, remaining: 0 };
    }

    // 初始化狀態訊息
    var initV = _validate();
    if (!initV.ok) {
      _state = 'not_configured';
      _online = false;
      _message = '未設定 Supabase 連線參數，未上線。';
    } else {
      _state = 'configured_not_verified';
      _online = false;
      _message = '已設定但尚未驗證連線，不可宣稱在線。';
    }

    return {
      status: status,
      testConnection: testConnection,
      pushSnapshot: pushSnapshot,
      pullSnapshot: pullSnapshot,
      sync: sync,
      enqueue: enqueue,
      getQueue: getQueue,
      clearQueue: clearQueue,
      flushQueue: flushQueue
    };
  }

  // ─── 匯出 ────────────────────────────────────────────────────────────────
  var exports = {
    CONFIG_KEY: CONFIG_KEY,
    QUEUE_KEY: QUEUE_KEY,
    SESSION_KEY: SESSION_KEY,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    SYNC_TABLE: SYNC_TABLE,
    decodeJwtPayload: decodeJwtPayload,
    validateSupabaseConfig: validateSupabaseConfig,
    maskKey: maskKey,
    createMemoryStorage: createMemoryStorage,
    saveConfig: saveConfig,
    loadConfig: loadConfig,
    clearConfig: clearConfig,
    resolveConflicts: resolveConflicts,
    createBackendClient: createBackendClient
  };


  // ─── Node 自測（三多利 QA 撰寫，mock fetch，不連真 Supabase、不含真 key）───
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    (async function selfTest() {
      var assert = require('assert');
      var n = 0;
      function pass(name) { n++; console.log('PASS ' + name); }
      function fakeJwt(role, exp) {
        // 假 JWT，僅供自測，非真 key
        var b64 = function (o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); };
        return b64({ alg: 'HS256', typ: 'JWT' }) + '.' +
               b64({ role: role, exp: exp || 4102444800 }) + '.fake-signature';
      }
      var URL_OK = 'https://demo-project.supabase.co';
      var ANON = fakeJwt('anon');
      var SERVICE = fakeJwt('service_role');

      // 1 設定驗證：anon JWT / publishable 通過
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK + '/', anonKey: ANON }).ok, true);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: ANON }).normalized.url, URL_OK);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: 'sb_publishable_0123456789abcdef' }).ok, true);
      pass('validate anon/publishable 通過、url 正規化');

      // 2 service_role / secret 一律拒絕
      var r1 = validateSupabaseConfig({ url: URL_OK, anonKey: SERVICE });
      assert.strictEqual(r1.ok, false); assert.ok(r1.errors.join(' ').includes('service_role'));
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: 'sb_'+'secret_'+'0123456789abcdef' }).ok, false);
      pass('validate 拒絕 service_role JWT 與 sb_secret_');

      // 3 壞 url / 壞 key / 過期
      assert.strictEqual(validateSupabaseConfig({ url: 'http://demo.supabase.co', anonKey: ANON }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: 'https://evil.example.com', anonKey: ANON }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK + '/rest/v1', anonKey: ANON }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: '', anonKey: '' }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: 'not-a-key' }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: fakeJwt('anon', 1000000000) }).ok, false);
      assert.strictEqual(validateSupabaseConfig({ url: URL_OK, anonKey: fakeJwt('authenticated') }).ok, false);
      pass('validate 拒絕 http/非 supabase 網域/多餘路徑/壞 key/過期/非 anon role');

      // 4 saveConfig 拒存 service_role 且不落地；正常存取與清除
      var st = createMemoryStorage();
      assert.strictEqual(saveConfig(st, { url: URL_OK, anonKey: SERVICE }).ok, false);
      assert.strictEqual(st.getItem(CONFIG_KEY), null);
      assert.strictEqual(saveConfig(st, { url: URL_OK, anonKey: ANON }).ok, true);
      assert.strictEqual(loadConfig(st).url, URL_OK);
      clearConfig(st); assert.strictEqual(loadConfig(st).url, DEFAULT_CONFIG.url);
      st.setItem(CONFIG_KEY, '{壞JSON'); assert.strictEqual(loadConfig(st).url, DEFAULT_CONFIG.url);
      pass('saveConfig 拒存 service_role、load 預設/clear/壞 JSON 回預設');

      // 5 maskKey
      assert.strictEqual(maskKey('abcdefgh1234'), 'abcd***1234');
      assert.strictEqual(maskKey('short'), '***');
      pass('maskKey');

      // 6 未設定：誠實狀態且 testConnection 不呼叫 fetch
      var calls = 0;
      var c0 = createBackendClient({ fetchImpl: async function () { calls++; return { ok: true, status: 200 }; } });
      var s0 = c0.status();
      assert.strictEqual(s0.configured, false); assert.strictEqual(s0.online, false);
      assert.strictEqual(s0.state, 'not_configured');
      assert.ok(s0.message.includes('未設定') && s0.message.includes('未上線'));
      assert.strictEqual((await c0.testConnection()).ok, false);
      assert.strictEqual(calls, 0);
      pass('未設定=未上線、testConnection 不發 fetch');

      // 7 已設定未驗證：不可宣稱在線
      var c1 = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function () { return { ok: true, status: 200 }; } });
      assert.strictEqual(c1.status().state, 'configured_not_verified');
      assert.strictEqual(c1.status().online, false);
      pass('已設定未驗證 online=false');

      // 8 testConnection 成功與 headers；401 認證失敗；throw 離線
      var seen = null;
      var c2 = createBackendClient({ url: URL_OK + '/', anonKey: ANON, fetchImpl: async function (u, o) {
        seen = { u: u, o: o }; return { ok: true, status: 200 };
      } });
      assert.strictEqual((await c2.testConnection()).ok, true);
      assert.strictEqual(seen.u, URL_OK + '/rest/v1/');
      assert.strictEqual(seen.o.headers.apikey, ANON);
      assert.strictEqual(seen.o.headers.Authorization, 'Bearer ' + ANON);
      assert.strictEqual(c2.status().state, 'online'); assert.strictEqual(c2.status().online, true);
      var c401 = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function () { return { ok: false, status: 401 }; } });
      var r401 = await c401.testConnection();
      assert.strictEqual(r401.ok, false); assert.ok(r401.error.includes('認證失敗'));
      assert.strictEqual(c401.status().online, false);
      var cOff = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function () { throw new Error('network down'); } });
      var rOff = await cOff.testConnection();
      assert.strictEqual(rOff.ok, false); assert.strictEqual(rOff.offline, true);
      assert.strictEqual(cOff.status().state, 'offline');
      pass('testConnection 成功/401/離線與 headers');

      // 9 pushSnapshot CAS 成功：先讀版本、新列逐列 POST insert（禁 upsert）、過濾非 twBookPos key
      var pushCalls = [];
      var c3 = createBackendClient({ url: URL_OK, anonKey: ANON, deviceId: 'counter-1',
        now: function () { return new Date('2026-12-18T00:00:00.000Z'); },
        fetchImpl: async function (u, o) {
          pushCalls.push({ u: u, o: o });
          if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return []; } };
          return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
        } });
      var rp = await c3.pushSnapshot({ twBookPosCatalogV1: '{"a":1}', otherKey: 'x', twBookPosSalesV1: [1, 2] });
      assert.strictEqual(rp.ok, true, JSON.stringify(rp));
      assert.deepStrictEqual(rp.pushed.sort(), ['twBookPosCatalogV1', 'twBookPosSalesV1']);
      assert.strictEqual(pushCalls[0].o.method, 'GET');
      assert.ok(pushCalls[0].u.indexOf('select=id,version,payload') > -1);
      var posts9 = pushCalls.filter(function (c) { return c.o.method === 'POST'; });
      assert.strictEqual(posts9.length, 2, '逐列 insert');
      posts9.forEach(function (c) {
        assert.strictEqual(c.u, URL_OK + '/rest/v1/tw_book_pos_sync', '禁 on_conflict upsert');
        assert.strictEqual(c.o.headers.Prefer, 'return=representation');
        var row = JSON.parse(c.o.body);
        assert.strictEqual(row.version, 1);
        assert.strictEqual(row.device_id, 'counter-1');
        assert.strictEqual(row.updated_at, '2026-12-18T00:00:00.000Z');
      });
      assert.strictEqual(c3.status().lastSyncAt, '2026-12-18T00:00:00.000Z');
      pass('pushSnapshot CAS 逐列 insert 與請求格式');

      // 10 push 斷線入列 → flush 成功清空；flush 再失敗 attempts+1 且停住
      var online = false;
      var c4 = createBackendClient({ url: URL_OK, anonKey: ANON, storage: createMemoryStorage(),
        fetchImpl: async function (u, o) {
          if (!online) throw new Error('offline');
          if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return []; } };
          return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
        } });
      var rq = await c4.pushSnapshot({ twBookPosCatalogV1: '{}' });
      assert.strictEqual(rq.ok, false); assert.strictEqual(rq.queued, true);
      assert.strictEqual(c4.getQueue().length, 1);
      assert.strictEqual(c4.status().queueLength, 1);
      var rf1 = await c4.flushQueue();
      assert.strictEqual(rf1.ok, false); assert.strictEqual(rf1.remaining, 1);
      assert.strictEqual(c4.getQueue()[0].attempts, 1);
      online = true;
      var rf2 = await c4.flushQueue();
      assert.deepStrictEqual(rf2, { ok: true, flushed: 1, remaining: 0 });
      assert.strictEqual(c4.getQueue().length, 0);
      pass('離線佇列入列/重送失敗計次/成功清空');

      // 11 pullSnapshot 解析與過濾
      var c5 = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function () {
        return { ok: true, status: 200, json: async function () { return [
          { id: 'twBookPosCatalogV1', payload: { value: '{"b":2}' }, updated_at: '2026-12-18T01:00:00Z', device_id: 'd1', version: 1 },
          { id: 'evilKey', payload: { value: 'x' }, updated_at: '2026-12-18T01:00:00Z', device_id: 'd1', version: 1 }
        ]; } };
      } });
      var rpull = await c5.pullSnapshot();
      assert.strictEqual(rpull.ok, true);
      assert.deepStrictEqual(rpull.store, { twBookPosCatalogV1: '{"b":2}' });
      pass('pullSnapshot 解析並過濾非 twBookPos 列');

      // 12 resolveConflicts：lww 遠端較新贏 / 本機較新贏 / manual 不覆寫 / 只有單邊
      var remote = [
        { id: 'twBookPosA', payload: { value: 'remote-new' }, updated_at: '2026-12-18T02:00:00Z' },
        { id: 'twBookPosOnlyRemote', payload: { value: 'r' }, updated_at: '2026-12-18T02:00:00Z' },
        { id: 'twBookPosBroken', payload: null, updated_at: '2026-12-18T02:00:00Z' }
      ];
      var m1 = resolveConflicts({ twBookPosA: 'local-old', twBookPosOnlyLocal: 'l' }, remote,
        { localUpdatedAt: '2026-12-18T01:00:00Z', strategy: 'lww' });
      assert.strictEqual(m1.store.twBookPosA, 'remote-new');
      assert.ok(m1.pulledKeys.includes('twBookPosA') && m1.pulledKeys.includes('twBookPosOnlyRemote'));
      assert.ok(m1.pushedKeys.includes('twBookPosOnlyLocal'));
      assert.strictEqual(m1.conflicts[0].winner, 'remote');
      var m2 = resolveConflicts({ twBookPosA: 'local-new' }, remote,
        { localUpdatedAt: { twBookPosA: '2026-12-18T03:00:00Z' }, strategy: 'lww' });
      assert.strictEqual(m2.store.twBookPosA, 'local-new');
      assert.ok(m2.pushedKeys.includes('twBookPosA'));
      var m3 = resolveConflicts({ twBookPosA: 'local' }, remote, { strategy: 'manual' });
      assert.strictEqual(m3.store.twBookPosA, 'local');
      assert.strictEqual(m3.conflicts[0].winner, null);
      var m4 = resolveConflicts({ twBookPosA: 'local' }, remote, { strategy: 'remote' });
      assert.strictEqual(m4.store.twBookPosA, 'remote-new');
      pass('resolveConflicts lww/manual/remote/單邊/payload null 不 crash');

      // 13 sync 整合：pull 後本機較新 → push 合併子集
      var syncCalls = [];
      var c6 = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function (u, o) {
        syncCalls.push(o.method + ' ' + u);
        if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return [
          { id: 'twBookPosCatalogV1', payload: { value: 'old' }, updated_at: '2026-12-18T01:00:00Z', device_id: 'd', version: 1 }
        ]; } };
        return { ok: true, status: 200, json: async function () { return [{ id: 'twBookPosCatalogV1', version: 2 }]; } };
      } });
      var rs = await c6.sync({ twBookPosCatalogV1: 'new' },
        { localUpdatedAt: '2026-12-18T02:00:00Z', strategy: 'lww' });
      assert.strictEqual(rs.ok, true);
      assert.strictEqual(rs.store.twBookPosCatalogV1, 'new');
      assert.deepStrictEqual(rs.pushedKeys, ['twBookPosCatalogV1']);
      assert.strictEqual(syncCalls.length, 3, 'GET pull + GET 版本 + PATCH CAS');
      assert.ok(syncCalls[2].indexOf('PATCH') === 0 && syncCalls[2].indexOf('version=eq.1') > -1, syncCalls[2]);
      // manual 衝突不 push
      var c7 = createBackendClient({ url: URL_OK, anonKey: ANON, fetchImpl: async function (u, o) {
        if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return [
          { id: 'twBookPosCatalogV1', payload: { value: 'remote' }, updated_at: '2026-12-18T01:00:00Z', device_id: 'd', version: 1 }
        ]; } };
        throw new Error('manual 衝突不應 push');
      } });
      var rs2 = await c7.sync({ twBookPosCatalogV1: 'local' }, { strategy: 'manual' });
      assert.strictEqual(rs2.ok, false);
      assert.strictEqual(rs2.conflicts.length, 1);
      assert.strictEqual(rs2.store.twBookPosCatalogV1, 'local');
      pass('sync 整合 lww push / manual 衝突不 push');

      // 14 requireAuth：未登入擋 push/pull 不發 fetch；帶 access_token 用 Bearer token
      var authCalls = [];
      var c8 = createBackendClient({ storage: createMemoryStorage(), requireAuth: true,
        accessToken: function () { return null; },
        fetchImpl: async function (u, o) { authCalls.push(o); return { ok: true, status: 201 }; } });
      var rb = await c8.pushSnapshot({ twBookPosCatalogV1: '{}' });
      assert.strictEqual(rb.ok, false); assert.strictEqual(rb.message, '請先登入店用帳號再同步');
      assert.strictEqual((await c8.pullSnapshot()).ok, false);
      assert.strictEqual(authCalls.length, 0);
      assert.strictEqual(c8.status().configured, true); // 預設設定已填
      var c9 = createBackendClient({ storage: createMemoryStorage(), requireAuth: true,
        accessToken: 'USER_TOKEN',
        fetchImpl: async function (u, o) {
          authCalls.push(o);
          if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return []; } };
          return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
        } });
      assert.strictEqual((await c9.pushSnapshot({ twBookPosCatalogV1: '{}', twBookPosSupabaseSessionV1: 'secret' })).ok, true);
      var post14 = authCalls.filter(function (o) { return o.method === 'POST'; })[0];
      assert.strictEqual(post14.headers.Authorization, 'Bearer USER_TOKEN');
      assert.strictEqual(post14.headers.apikey, DEFAULT_CONFIG.anonKey);
      assert.strictEqual(post14.body.indexOf('twBookPosSupabaseSessionV1'), -1);
      pass('requireAuth 未登入擋同步、Bearer access_token、session 不上傳');

      // 15 NEXT20 A1 CAS：PATCH 0 列衝突清單不覆寫不入佇列；相同 payload 冪等；flush 衝突保留
      var patch15 = [];
      var c15 = createBackendClient({ url: URL_OK, anonKey: ANON, storage: createMemoryStorage(),
        fetchImpl: async function (u, o) {
          if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return [
            { id: 'twBookPosCatalogV1', version: 7, payload: { value: 'cloud' } },
            { id: 'twBookPosSalesV1', version: 3, payload: { value: '[9]' } }
          ]; } };
          if (o.method === 'PATCH') { patch15.push(u); return { ok: true, status: 200, json: async function () { return []; } }; }
          return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
        } });
      var r15 = await c15.pushSnapshot({ twBookPosCatalogV1: 'local', twBookPosSalesV1: '[9]' });
      assert.strictEqual(r15.ok, false);
      assert.strictEqual(r15.conflict, true);
      assert.deepStrictEqual(r15.conflicts, ['twBookPosCatalogV1']);
      assert.deepStrictEqual(r15.unchanged, ['twBookPosSalesV1'], '相同 payload 冪等跳過');
      assert.strictEqual(patch15.length, 1);
      assert.ok(patch15[0].indexOf('version=eq.7') > -1, patch15[0]);
      assert.strictEqual(c15.getQueue().length, 0, '衝突不入佇列（重送舊資料無用）');
      var r15b = await c15.pushSnapshot({ twBookPosSalesV1: '[9]' });
      assert.strictEqual(r15b.ok, true);
      assert.deepStrictEqual(r15b.pushed, [], '冪等連跑變更 0');
      c15.enqueue({ type: 'push', store: { twBookPosCatalogV1: 'local' }, attempts: 0 });
      var rf15 = await c15.flushQueue();
      assert.strictEqual(rf15.ok, false);
      assert.strictEqual(rf15.conflict, true);
      assert.deepStrictEqual(rf15.conflicts, ['twBookPosCatalogV1']);
      assert.strictEqual(c15.getQueue().length, 1, 'flush 衝突保留離線佇列');
      pass('CAS 0 列衝突清單/冪等變更0/flush 保留佇列');

      console.log('ALL PASS (' + n + ')');
    })().catch(function (e) { console.error('SELF-TEST FAILED:', e); process.exit(1); });
  }

  return exports;
});
