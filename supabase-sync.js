'use strict';

/**
 * supabase-sync.js — 知識達文化圖書銷售系統 Supabase Auth 登入 + 雲端同步
 * 作者分工（2026-12-18，只用 free 模型）：
 *   - 👹 QQK NVIDIA Qwen4：makeAuth（signIn/refresh/signOut Auth REST）
 *   - 🦸 QQK AMD Qwen4：session 保存/過期判斷/isSyncableKey（尾段截斷，PM 補完）
 *   - 🦍 QQK Kilo lightning：mountSyncPanel 登入/同步面板 UI（PM 修未登入顯示等問題）
 *   - 🐧 QQ團 deepseek-v4.1-flash（hy4flash-free 回空，備援代打）：架構審查
 *   - 三多利 PM：預設設定、refresh 串行化、push/pull、整合與自測
 *
 * 狀態：Supabase 專案已建（knowder-pos），表 tw_book_pos_sync 已建，
 * RLS 僅 authenticated select/insert/update（無 delete）。
 * 店用帳號待建：未登入時同步一律擋下並提示先登入。
 * 安全：前端只放 publishable key（公開）；service_role 絕不入前端。
 * session token 只存本機，isSyncableKey 排除，絕不上傳同步。
 */

;(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TwBookPosSupabase = factory();
    if (typeof document !== 'undefined') {
      var boot = function () { root.TwBookPosSupabase.mount(); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
      else boot();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  var CONFIG_KEY = 'twBookPosBackendConfigV1';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';
  var SYNC_TABLE = 'tw_book_pos_sync';
  var DEFAULT_CONFIG = {
    url: 'https://zkwrlapmsjbdsfyslvab.supabase.co',
    anonKey: 'sb_publishable_6Uu7XIlxfzE_euftKu8CAw_nRAAbSae'
  };
  var EXCLUDE_SYNC_KEYS = [SESSION_KEY, CONFIG_KEY, 'twBookPosBackendQueueV1'];
  /* NEXT20 P0 契約接線（fail-open）：push 結果過 next-contract.js checkWrite 邊界
     （supabase 表 tw_book_pos_sync）＋ logLine 結構化 log（遮罩、只記筆數）。
     契約模組缺席/拋錯/邊界不符一律只 console.warn，不擋同步——不可因契約壞掉斷同步。 */
  function _contractLog(counts, code, message) {
    try {
      var C = (typeof globalThis !== 'undefined') ? globalThis.NextContract : null;
      if (!C || typeof C.checkWrite !== 'function' || typeof C.logLine !== 'function') {
        if (typeof console !== 'undefined' && console.warn)
          console.warn('[next-contract] 契約模組缺席，fail-open 不擋同步（module=supabase-sync）');
        return;
      }
      var chk = C.checkWrite('supabase-sync', { kind: 'supabase', table: 'tw_book_pos_sync' });
      var boundaryOk = !!(chk && chk.ok);
      if (typeof console !== 'undefined' && console.log)
        console.log(C.logLine({ module: 'supabase-sync', counts: counts || {},
          code: boundaryOk ? code : ((chk && chk.code) || 'E_BOUNDARY'),
          message: boundaryOk ? message
            : 'checkWrite 邊界警告（fail-open 不擋同步）：' + ((chk && chk.message) || '') }));
    } catch (e) {
      try { console.warn('[next-contract] 契約呼叫失敗，fail-open 不擋同步（module=supabase-sync）：' + (e && e.message)); } catch (_) {}
    }
  }

  // ─── 設定（預設填入，可改）──────────────────────────────────────────────
  function getConfig(storage) {
    try {
      var raw = storage && storage.getItem(CONFIG_KEY);
      if (raw) {
        var cfg = JSON.parse(raw);
        if (cfg && cfg.url && cfg.anonKey) return { url: String(cfg.url).replace(/\/+$/, ''), anonKey: cfg.anonKey };
      }
    } catch (e) { /* 壞 JSON 用預設 */ }
    return { url: DEFAULT_CONFIG.url, anonKey: DEFAULT_CONFIG.anonKey };
  }

  function saveConfig(storage, cfg) {
    var url = String((cfg && cfg.url) || '').trim().replace(/\/+$/, '');
    var anonKey = String((cfg && cfg.anonKey) || '').trim();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) {
      return { ok: false, message: 'URL 格式不正確，需 https://xxxx.supabase.co' };
    }
    if (anonKey.indexOf('sb_secret_') === 0) {
      return { ok: false, message: '不可填入 secret / service_role key，只能用 publishable / anon key' };
    }
    if (anonKey.indexOf('sb_publishable_') !== 0 && anonKey.split('.').length !== 3) {
      return { ok: false, message: 'key 格式不正確，請填 publishable / anon key' };
    }
    try {
      storage.setItem(CONFIG_KEY, JSON.stringify({ url: url, anonKey: anonKey }));
      return { ok: true, message: '設定已儲存' };
    } catch (e) {
      return { ok: false, message: '儲存失敗：' + e.message };
    }
  }

  // ─── session 保存（🦸 AMD Qwen4，PM 補完尾段）──────────────────────────
  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }

  function saveSession(storage, session) {
    if (!isPlainObject(session) || !isNonEmptyString(session.access_token)) return false;
    try { storage.setItem(SESSION_KEY, JSON.stringify(session)); return true; } catch (e) { return false; }
  }
  function loadSession(storage) {
    try {
      var raw = storage.getItem(SESSION_KEY);
      if (!isNonEmptyString(raw)) return null;
      var parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || !isNonEmptyString(parsed.access_token)) return null;
      return parsed;
    } catch (e) { return null; }
  }
  function clearSession(storage) {
    try { storage.removeItem(SESSION_KEY); return true; } catch (e) { return false; }
  }
  function sessionState(session, nowSec) {
    if (!isPlainObject(session) || !isNonEmptyString(session.access_token)) return 'none';
    var exp = Number(session.expires_at);
    if (!isFinite(exp)) return 'expired';
    var now = isFinite(Number(nowSec)) && nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
    return exp - now <= 60 ? 'expired' : 'valid';
  }
  function isSyncableKey(key) {
    if (!isNonEmptyString(key)) return false;
    if (key.indexOf('twBookPos') !== 0) return false;
    return EXCLUDE_SYNC_KEYS.indexOf(key) === -1;
  }
  function syncGuard(session, nowSec) {
    var st = sessionState(session, nowSec);
    if (st === 'valid') return { ok: true, accessToken: session.access_token };
    return {
      ok: false,
      reason: st === 'none' ? 'not_logged_in' : 'session_expired',
      message: st === 'none' ? '請先登入店用帳號再同步' : '登入已過期，請重新登入店用帳號再同步'
    };
  }
  function authHeaders(anonKey, accessToken) {
    return { apikey: anonKey, Authorization: 'Bearer ' + accessToken, Accept: 'application/json' };
  }

  // ─── Auth REST（👹 NVIDIA Qwen4，PM 改繁中訊息）────────────────────────
  function makeAuth(deps) {
    var url = deps.url, anonKey = deps.anonKey, fetchImpl = deps.fetchImpl;
    function headers(extra) {
      return Object.assign({ apikey: anonKey, 'Content-Type': 'application/json' }, extra || {});
    }
    function errMsg(data, status) {
      if (data) {
        if (data.error_description) return data.error_description;
        if (data.msg) return data.msg;
        if (data.message) return data.message;
        if (typeof data.error === 'string') return data.error;
        if (data.error && data.error.message) return data.error.message;
      }
      return 'HTTP ' + status;
    }
    function mapSession(data) {
      return {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: { id: data.user && data.user.id, email: data.user && data.user.email }
      };
    }
    async function token(grantType, body) {
      try {
        var res = await fetchImpl(url + '/auth/v1/token?grant_type=' + grantType, {
          method: 'POST', headers: headers(), body: JSON.stringify(body)
        });
        var data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.access_token) {
          return { ok: false, error: errMsg(data, res.status) };
        }
        return { ok: true, session: mapSession(data) };
      } catch (e) {
        return { ok: false, error: '連線失敗：' + (e.message || e) };
      }
    }
    return {
      signIn: function (email, password) {
        if (!isNonEmptyString(email)) return Promise.resolve({ ok: false, error: '請輸入 email' });
        if (!password) return Promise.resolve({ ok: false, error: '請輸入密碼' });
        return token('password', { email: email.trim(), password: password });
      },
      refresh: function (refreshToken) {
        if (!isNonEmptyString(refreshToken)) return Promise.resolve({ ok: false, error: '無 refresh token' });
        return token('refresh_token', { refresh_token: refreshToken });
      },
      signOut: async function (accessToken) {
        try {
          var res = await fetchImpl(url + '/auth/v1/logout', {
            method: 'POST',
            headers: headers({ Authorization: 'Bearer ' + accessToken })
          });
          if (!res.ok) return { ok: true, warning: 'HTTP ' + res.status };
          return { ok: true };
        } catch (e) {
          return { ok: true, warning: e.message || String(e) };
        }
      }
    };
  }

  // ─── 同步 client（PM 膠水，依 🐧QQ團審查：refresh 串行、401 只重試一次）──
  function createClient(options) {
    options = options || {};
    var storage = options.storage;
    var fetchImpl = options.fetchImpl || function (u, o) { return fetch(u, o); };
    var deviceId = options.deviceId || 'web';
    var refreshPromise = null;

    function cfg() { return getConfig(storage); }
    function auth() {
      var c = cfg();
      return makeAuth({ url: c.url, anonKey: c.anonKey, fetchImpl: fetchImpl });
    }

    async function ensureSession() {
      var session = loadSession(storage);
      var st = sessionState(session);
      if (st === 'valid') return { ok: true, session: session };
      if (st === 'expired' && session && session.refresh_token) {
        if (!refreshPromise) {
          refreshPromise = auth().refresh(session.refresh_token).then(function (r) {
            refreshPromise = null;
            if (r.ok) { saveSession(storage, r.session); return { ok: true, session: r.session }; }
            clearSession(storage);
            return { ok: false, reason: 'session_expired', message: '登入已過期，請重新登入店用帳號再同步' };
          });
        }
        return refreshPromise;
      }
      var g = syncGuard(session);
      return { ok: false, reason: g.reason, message: g.message };
    }

    async function rest(path, init, retry401) {
      var s = await ensureSession();
      if (!s.ok) return s;
      var c = cfg();
      var headers = Object.assign(authHeaders(c.anonKey, s.session.access_token), (init && init.headers) || {});
      var res;
      try {
        res = await fetchImpl(c.url + path, Object.assign({}, init, { headers: headers }));
      } catch (e) {
        return { ok: false, message: '連線失敗：' + (e.message || e) };
      }
      if (res.status === 401 && retry401 !== false) {
        // token 可能已被輪替：強制 refresh 一次再重試
        var session = loadSession(storage);
        if (session && session.refresh_token) {
          var r = await auth().refresh(session.refresh_token);
          if (r.ok) {
            saveSession(storage, r.session);
            return rest(path, init, false);
          }
        }
        clearSession(storage);
        return { ok: false, reason: 'session_expired', message: '登入已過期，請重新登入店用帳號再同步' };
      }
      return { ok: true, res: res };
    }

    function collectLocal() {
      var store = {};
      for (var i = 0; i < storage.length; i++) {
        var k = storage.key(i);
        if (k && isSyncableKey(k)) store[k] = storage.getItem(k);
      }
      return store;
    }

    return {
      getConfig: cfg,
      saveConfig: function (c) { return saveConfig(storage, c); },
      getSession: function () { return loadSession(storage); },
      ensureSession: ensureSession, /* FLOAT-SYNC-FIX：供 realtime 主動續期 */
      isLoggedIn: function () { return sessionState(loadSession(storage)) !== 'none'; },
      signIn: async function (email, password) {
        var r = await auth().signIn(email, password);
        if (!r.ok) return { ok: false, message: '登入失敗：' + r.error };
        saveSession(storage, r.session);
        return { ok: true, message: '登入成功：' + (r.session.user.email || email), session: r.session };
      },
      signOut: async function () {
        var session = loadSession(storage);
        if (session && session.access_token) await auth().signOut(session.access_token);
        clearSession(storage);
        return { ok: true, message: '已登出' };
      },
      pushSnapshot: async function (opts) {
        // NEXT19 R3 CAS：先讀遠端 version，逐列 PATCH eq version 條件更新；
        // 0 列=他裝置已更新→衝突清單回報不覆寫（opts.force 才覆寫，須 UI 明確確認）。
        var store = collectLocal();
        var keys = Object.keys(store);
        var nowISO = new Date().toISOString();
        var cur = await rest('/rest/v1/' + SYNC_TABLE + '?select=id,version,payload', { method: 'GET' });
        if (!cur.ok) return cur;
        if (!cur.res.ok) return { ok: false, message: '讀取遠端版本失敗 HTTP ' + cur.res.status };
        var remote = {};
        (await cur.res.json().catch(function () { return []; })).forEach(function (row) { remote[row.id] = row; });
        var pushed = [], conflicts = [], failed = [], unchanged = [];
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          /* NEXT20 A1 冪等：遠端 payload 與本機相同跳過不寫 */
          if (remote[k] && remote[k].payload && remote[k].payload.value === store[k]) { unchanged.push(k); continue; }
          var body = { payload: { value: store[k] }, updated_at: nowISO, device_id: deviceId };
          var r;
          if (remote[k] == null) {
            r = await rest('/rest/v1/' + SYNC_TABLE, { method: 'POST',
              headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
              body: JSON.stringify(Object.assign({ id: k, version: 1 }, body)) });
          } else {
            var ver = (remote[k].version == null) ? null : Number(remote[k].version);
            body.version = (ver || 0) + 1;
            var q = '/rest/v1/' + SYNC_TABLE + '?id=eq.' + encodeURIComponent(k) +
              ((opts && opts.force) ? '' : (ver == null ? '&version=is.null' : '&version=eq.' + encodeURIComponent(ver)));
            r = await rest(q, { method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
              body: JSON.stringify(body) });
          }
          if (!r.ok) { failed.push(k); continue; }
          if (r.res.status === 409) { conflicts.push(k); continue; } /* insert 時已被他裝置建立 */
          if (!r.res.ok) { failed.push(k + '(HTTP ' + r.res.status + ')'); continue; }
          if (r.res.status === 201 && !remote[k]) { pushed.push(k); continue; } /* insert 以 201 為準 */
          var rows = await r.res.json().catch(function () { return []; });
          if (Array.isArray(rows) && rows.length === 0) conflicts.push(k); else pushed.push(k);
        }
        if (conflicts.length) { _contractLog({ pushed: pushed.length, conflicts: conflicts.length,
            unchanged: unchanged.length, failed: failed.length }, 'E_CONFLICT', 'push conflict');
          return { ok: false, conflict: true, conflicts: conflicts, pushed: pushed, unchanged: unchanged,
          message: '衝突：' + conflicts.length + ' 項已被其他裝置更新，未覆寫（' + conflicts.join('、') + '）。請先下載同步再上傳，或確認後強制覆寫。' }; }
        if (failed.length) { _contractLog({ pushed: pushed.length, conflicts: 0,
            unchanged: unchanged.length, failed: failed.length }, 'E_HTTP', 'push failed');
          return { ok: false, pushed: pushed, message: '上傳失敗 ' + failed.length + ' 項：' + failed.join('、') }; }
        _contractLog({ pushed: pushed.length, conflicts: 0, unchanged: unchanged.length, failed: 0 },
          null, 'push ok');
        return { ok: true, message: '上傳完成 ' + pushed.length + ' 項（CAS version 條件更新）', pushed: pushed, unchanged: unchanged };
      },
      pullSnapshot: async function (apply) {
        var r = await rest('/rest/v1/' + SYNC_TABLE + '?select=id,payload,updated_at,device_id,version', { method: 'GET' });
        if (!r.ok) return r;
        if (!r.res.ok) return { ok: false, message: '下載失敗 HTTP ' + r.res.status };
        var rows = await r.res.json().catch(function () { return []; });
        if (!Array.isArray(rows)) rows = [];
        var applied = [];
        rows.forEach(function (row) {
          if (row && isSyncableKey(row.id) && row.payload && row.payload.value !== undefined) {
            if (apply) storage.setItem(row.id, row.payload.value);
            applied.push(row.id);
          }
        });
        return { ok: true, message: (apply ? '下載並套用完成 ' : '雲端有 ') + applied.length + ' 項', rows: rows, applied: applied };
      }
    };
  }

  // ─── 面板 UI（🦍 Kilo lightning，PM 修：未登入仍顯示同步鈕並提示、預設收合、id、details）──
  function mountSyncPanel(api, doc) {
    doc = doc || document;
    if (doc.getElementById('sbSyncPanel')) return null;
    var panel = doc.createElement('div');
    panel.id = 'sbSyncPanel';
    panel.style.cssText = 'position:fixed;bottom:16px;right:8px;width:280px;max-width:92vw;max-height:90vh;overflow:auto;z-index:9999;background:#fff;border:1px solid #e1e1e1;box-shadow:0 4px 12px rgba(0,0,0,.15);font-family:system-ui,sans-serif;color:#333;';
    var title = doc.createElement('button');
    title.id = 'sbSyncToggle';
    title.textContent = '☁️ 雲端同步';
    title.style.cssText = 'width:100%;padding:8px 12px;background:#f8f8f8;border:none;border-bottom:1px solid #e1e1e1;color:#555;font-size:13px;font-weight:600;text-align:left;cursor:pointer;';
    var content = doc.createElement('div');
    content.id = 'sbSyncContent';
    content.style.cssText = 'padding:12px;display:none;';
    title.onclick = function () {
      content.style.display = content.style.display === 'none' ? 'block' : 'none';
    };
    function el(tag, id, text, css) {
      var e = doc.createElement(tag);
      if (id) e.id = id;
      if (text != null) e.textContent = text;
      if (css) e.style.cssText = css;
      return e;
    }
    var inputCss = 'width:100%;padding:6px;margin-bottom:6px;box-sizing:border-box;border:1px solid #ddd;border-radius:4px;';
    var btnCss = 'width:100%;padding:6px;margin-top:6px;border-radius:4px;font-size:13px;cursor:pointer;';
    var status = el('div', 'sbSyncStatus', '', 'margin-bottom:8px;font-size:12px;color:#666;');
    var emailInput = el('input', 'sbSyncEmail', null, inputCss);
    emailInput.type = 'email'; emailInput.placeholder = '店用帳號 email'; emailInput.autocomplete = 'username';
    var pwdInput = el('input', 'sbSyncPassword', null, inputCss);
    pwdInput.type = 'password'; pwdInput.placeholder = '密碼'; pwdInput.autocomplete = 'current-password';
    var loginBtn = el('button', 'sbSyncLogin', '登入', btnCss + 'background:#1890ff;color:#fff;border:none;');
    var logoutBtn = el('button', 'sbSyncLogout', '登出', btnCss + 'background:#fff;color:#1890ff;border:1px solid #1890ff;');
    var pushBtn = el('button', 'sbSyncPush', '上傳同步', btnCss + 'background:#f5222d;color:#fff;border:none;');
    var pullBtn = el('button', 'sbSyncPull', '下載同步', btnCss + 'background:#52c41a;color:#fff;border:none;');
    var message = el('div', 'sbSyncMsg', '', 'margin-top:8px;padding-top:8px;border-top:1px solid #eee;font-size:12px;color:#666;white-space:pre-wrap;');
    var details = doc.createElement('details');
    details.style.marginTop = '8px';
    var summary = el('summary', null, '連線設定（可改）', 'font-size:12px;cursor:pointer;');
    var urlLabel = el('div', null, 'Supabase URL', 'font-size:12px;margin:6px 0 4px;');
    var urlInput = el('input', 'sbSyncUrl', null, inputCss);
    var keyLabel = el('div', null, 'publishable key', 'font-size:12px;margin-bottom:4px;');
    var keyInput = el('input', 'sbSyncKey', null, inputCss);
    var saveBtn = el('button', 'sbSyncSaveConfig', '儲存設定', btnCss + 'background:#722ed1;color:#fff;border:none;');
    details.appendChild(summary); details.appendChild(urlLabel); details.appendChild(urlInput);
    details.appendChild(keyLabel); details.appendChild(keyInput); details.appendChild(saveBtn);
    [status, emailInput, pwdInput, loginBtn, logoutBtn, pushBtn, pullBtn, message, details]
      .forEach(function (e) { content.appendChild(e); });
    panel.appendChild(title); panel.appendChild(content);
    doc.body.appendChild(panel);

    function refresh() {
      var st = api.getState();
      status.textContent = st.loggedIn ? '登入中：' + (st.email || '') : '未登入（店用帳號待建，同步需先登入）';
      emailInput.style.display = st.loggedIn ? 'none' : '';
      pwdInput.style.display = st.loggedIn ? 'none' : '';
      loginBtn.style.display = st.loggedIn ? 'none' : '';
      logoutBtn.style.display = st.loggedIn ? '' : 'none';
      urlInput.value = st.url || '';
      keyInput.value = st.anonKey || '';
    }
    function show(r) { message.textContent = (r && r.message) || ''; refresh(); }
    loginBtn.onclick = async function () { show(await api.onLogin(emailInput.value, pwdInput.value)); pwdInput.value = ''; };
    logoutBtn.onclick = async function () { show(await api.onLogout()); };
    pushBtn.onclick = async function () { show(await api.onPush()); };
    pullBtn.onclick = async function () { show(await api.onPull()); };
    saveBtn.onclick = async function () { show(await api.onSaveConfig(urlInput.value, keyInput.value)); };
    refresh();
    return { refresh: refresh, panel: panel };
  }

  function mount() {
    if (typeof document === 'undefined' || typeof localStorage === 'undefined') return null;
    var client = createClient({ storage: localStorage, deviceId: location.pathname.split('/').pop() || 'web' });
    return mountSyncPanel({
      getState: function () {
        var s = client.getSession();
        var c = client.getConfig();
        return {
          loggedIn: sessionState(s) !== 'none',
          email: s && s.user && s.user.email,
          url: c.url, anonKey: c.anonKey
        };
      },
      onLogin: function (email, password) { return client.signIn(email, password); },
      onLogout: function () { return client.signOut(); },
      onPush: function () { return client.pushSnapshot(); },
      onPull: async function () {
        var peek = await client.pullSnapshot(false);
        if (!peek.ok) return peek;
        if (typeof confirm === 'function' &&
            !confirm('雲端有 ' + peek.applied.length + ' 項，下載將覆蓋本機同名資料，確定套用？')) {
          return { ok: false, message: '已取消下載' };
        }
        var r = await client.pullSnapshot(true);
        if (r.ok) r.message += '，請重新整理頁面查看';
        return r;
      },
      onSaveConfig: function (url, key) { return Promise.resolve(client.saveConfig({ url: url, anonKey: key })); }
    });
  }

  var exports = {
    CONFIG_KEY: CONFIG_KEY, SESSION_KEY: SESSION_KEY, SYNC_TABLE: SYNC_TABLE,
    DEFAULT_CONFIG: DEFAULT_CONFIG, EXCLUDE_SYNC_KEYS: EXCLUDE_SYNC_KEYS,
    getConfig: getConfig, saveConfig: saveConfig,
    saveSession: saveSession, loadSession: loadSession, clearSession: clearSession,
    sessionState: sessionState, isSyncableKey: isSyncableKey, syncGuard: syncGuard,
    authHeaders: authHeaders, makeAuth: makeAuth, createClient: createClient,
    mountSyncPanel: mountSyncPanel, mount: mount
  };

  // ─── Node 自測（PM，mock fetch，不連真 Supabase）────────────────────────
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
      // 1 預設設定 + 可改 + 拒 secret
      var st = mem();
      assert.strictEqual(getConfig(st).url, DEFAULT_CONFIG.url);
      assert.ok(getConfig(st).anonKey.indexOf('sb_publishable_') === 0);
      assert.strictEqual(saveConfig(st, { url: 'https://other.supabase.co', anonKey: 'sb_publishable_0123456789abcdef' }).ok, true);
      assert.strictEqual(getConfig(st).url, 'https://other.supabase.co');
      assert.strictEqual(saveConfig(st, { url: DEFAULT_CONFIG.url, anonKey: 'sb_' + 'secret_x' }).ok, false);
      pass('預設 URL/publishable、可改、拒 secret');

      // 2 session 狀態與守門
      var now = Math.floor(Date.now() / 1000);
      assert.strictEqual(sessionState(null), 'none');
      assert.strictEqual(sessionState({ access_token: 'a', expires_at: now + 3600 }), 'valid');
      assert.strictEqual(sessionState({ access_token: 'a', expires_at: now + 30 }), 'expired');
      assert.strictEqual(syncGuard(null).message, '請先登入店用帳號再同步');
      assert.strictEqual(isSyncableKey(SESSION_KEY), false);
      assert.strictEqual(isSyncableKey(CONFIG_KEY), false);
      assert.strictEqual(isSyncableKey('twBookPosCatalogV1'), true);
      assert.strictEqual(isSyncableKey('other'), false);
      assert.deepStrictEqual(authHeaders('pk', 'tok'),
        { apikey: 'pk', Authorization: 'Bearer tok', Accept: 'application/json' });
      pass('session 狀態/守門/排除 token 同步/headers');

      // 3 登入→上傳帶 Bearer+apikey、且不含 session key；登出清 session
      var seen = [];
      var st2 = mem();
      st2.setItem('twBookPosCatalogV1', '{"a":1}');
      var fetchMock = async function (u, o) {
        seen.push({ u: u, o: o });
        if (u.indexOf('/auth/v1/token?grant_type=password') > -1) {
          return { ok: true, status: 200, json: async function () {
            return { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, user: { id: 'u1', email: 'shop@example.com' } };
          } };
        }
        if (u.indexOf('/auth/v1/logout') > -1) return { ok: true, status: 204, json: async function () { return {}; } };
        if (o.method === 'POST') return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
        if (u.indexOf('select=id,version,payload') > -1) return { ok: true, status: 200, json: async function () { return []; } };
        return { ok: true, status: 200, json: async function () {
          return [
            { id: 'twBookPosSalesV1', payload: { value: '[1]' } },
            { id: SESSION_KEY, payload: { value: 'evil' } }
          ];
        } };
      };
      var client = createClient({ storage: st2, fetchImpl: fetchMock });
      // 未登入擋同步且不發 fetch
      var blocked = await client.pushSnapshot();
      assert.strictEqual(blocked.ok, false);
      assert.strictEqual(blocked.message, '請先登入店用帳號再同步');
      assert.strictEqual(seen.length, 0);
      var login = await client.signIn('shop@example.com', 'pw');
      assert.strictEqual(login.ok, true);
      assert.strictEqual(loadSession(st2).access_token, 'AT');
      var push = await client.pushSnapshot();
      assert.strictEqual(push.ok, true);
      var pushCall = seen[seen.length - 1];
      assert.strictEqual(pushCall.o.headers.apikey, DEFAULT_CONFIG.anonKey);
      assert.strictEqual(pushCall.o.headers.Authorization, 'Bearer AT');
      assert.ok(pushCall.o.body.indexOf('twBookPosCatalogV1') > -1);
      assert.strictEqual(pushCall.o.body.indexOf(SESSION_KEY), -1);
      assert.strictEqual(pushCall.o.body.indexOf('AT'), -1);
      var pull = await client.pullSnapshot(true);
      assert.strictEqual(pull.ok, true);
      assert.strictEqual(st2.getItem('twBookPosSalesV1'), '[1]');
      assert.strictEqual(loadSession(st2).access_token, 'AT'); // 遠端 session 列不得覆寫
      await client.signOut();
      assert.strictEqual(loadSession(st2), null);
      pass('未登入擋同步/登入/上傳 headers 不含 token/下載過濾/登出清 session');

      // 4 過期自動 refresh
      var st3 = mem();
      saveSession(st3, { access_token: 'OLD', refresh_token: 'RT2', expires_at: now - 10, user: { email: 's@e.c' } });
      st3.setItem('twBookPosCatalogV1', '{}');
      var refreshCalls = 0;
      var client3 = createClient({ storage: st3, fetchImpl: async function (u, o) {
        if (u.indexOf('grant_type=refresh_token') > -1) {
          refreshCalls++;
          return { ok: true, status: 200, json: async function () {
            return { access_token: 'NEW', refresh_token: 'RT3', expires_in: 3600, user: { email: 's@e.c' } };
          } };
        }
        assert.strictEqual(o.headers.Authorization, 'Bearer NEW');
        if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return []; } };
        return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
      } });
      assert.strictEqual((await client3.pushSnapshot()).ok, true);
      assert.strictEqual(refreshCalls, 1);
      assert.strictEqual(loadSession(st3).access_token, 'NEW');
      pass('過期自動 refresh 後同步');

      // 5 NEXT20 A1 CAS：PATCH 0 列衝突不覆寫；payload 相同冪等跳過
      var st5 = mem();
      saveSession(st5, { access_token: 'AT5', refresh_token: 'RT5', expires_at: now + 3600, user: { email: 's@e.c' } });
      st5.setItem('twBookPosCatalogV1', '{"local":1}');
      st5.setItem('twBookPosSalesV1', '[9]');
      var patch5 = [];
      var client5 = createClient({ storage: st5, fetchImpl: async function (u, o) {
        if (o.method === 'GET') return { ok: true, status: 200, json: async function () { return [
          { id: 'twBookPosCatalogV1', version: 7, payload: { value: '{"cloud":9}' } },
          { id: 'twBookPosSalesV1', version: 3, payload: { value: '[9]' } }
        ]; } };
        if (o.method === 'PATCH') { patch5.push(u); return { ok: true, status: 200, json: async function () { return []; } }; }
        return { ok: true, status: 201, json: async function () { return [JSON.parse(o.body)]; } };
      } });
      var push5 = await client5.pushSnapshot();
      assert.strictEqual(push5.ok, false);
      assert.strictEqual(push5.conflict, true);
      assert.deepStrictEqual(push5.conflicts, ['twBookPosCatalogV1']);
      assert.deepStrictEqual(push5.unchanged, ['twBookPosSalesV1'], '相同 payload 冪等跳過');
      assert.strictEqual(patch5.length, 1);
      assert.ok(patch5[0].indexOf('version=eq.7') > -1, patch5[0]);
      pass('CAS 0 列衝突清單不覆寫、冪等跳過');

      console.log('ALL PASS (' + n + ')');
    })().catch(function (e) { console.error('SELF-TEST FAILED:', e); process.exit(1); });
  }

  return exports;
});
