/**
 * next-realtime.js — 知識達文化圖書銷售系統 即時同步模組
 * 作者：👹 QQK NVIDIA Qwen4（qwen/qwen4-35b-a3b，free）
 *
 * 用途：透過 Supabase Realtime（Phoenix Channels 協定）監聽 tw_book_pos_sync 表的
 *       INSERT/UPDATE/DELETE 事件，將遠端變更套用到本機 localStorage，實現跨裝置即時同步。
 *
 * 整合方式：script 放在 supabase-sync.js 與 next-autosync.js 之後載入。
 *
 * 前提：需在 Supabase SQL 編輯器執行：
 *   alter publication supabase_realtime add table public.tw_book_pos_sync;
 *   （若已加入會報錯，可忽略）
 *
 * 防迴圈設計（四重）：
 *   a. markOwnUpload 記錄自己上傳的 key+hash，收到 echo 時跳過
 *   b. 遠端值與本機值完全相同 → 跳過
 *   c. 套用遠端值後同步更新 autosync meta hash，防止 autosync 重上傳
 *   d. 舊 updated_at 事件跳過（last-write-wins）
 *   e. 本機 dirty 變更（autosync meta hash ≠ 本機 hash）→ 不套用，計入 skippedDirty
 *
 * PM 修（2026-12-18）：心跳 phx_reply 不再誤觸 subscribed（以 join ref 區分）、
 *   join-error/重連先關舊 socket 防雙連、start/watchLogin/mount 防重複、
 *   自測改 require.main 才跑（require 不觸發）、sessionState 無 expires_at 視為 expired。
 * 誠實限制：
 *   - 未真連 Supabase 驗證，僅以 mock 自測
 *   - DELETE 事件不套用（只計數），避免誤刪
 *   - 衝突策略為 last-write-wins（以 updated_at 為準）
 *   - 本機未上傳的 dirty 變更（含無 autosync baseline 時本機已有不同值）不被遠端覆蓋，計入 skippedDirty；需 autosync 先建立 baseline
 */
'use strict';

/* ============================================================
 * 常數
 * ============================================================ */
var SYNC_TABLE = 'tw_book_pos_sync';
var SESSION_KEY = 'twBookPosSupabaseSessionV1';
var CONFIG_KEY = 'twBookPosBackendConfigV1';
var AUTOSYNC_META_KEY = 'knowderAutoSyncMetaV1';
var EXCLUDE_KEYS = ['twBookPosSupabaseSessionV1', 'twBookPosBackendConfigV1', 'twBookPosBackendQueueV1'];
var DEFAULT_CONFIG = { url: 'https://zkwrlapmsjbdsfyslvab.supabase.co', anonKey: 'sb_publishable_6Uu7XIlxfzE_euftKu8CAw_nRAAbSae' };
var REALTIME_SQL = '-- 若已加入會報錯，可忽略\nalter publication supabase_realtime add table public.tw_book_pos_sync;';
var OWN_UPLOAD_TTL = 120000;

/* ============================================================
 * 純函數
 * ============================================================ */

/** djb2 hash，與 next-autosync.js 一致 */
function hashValue(str) {
  if (typeof str !== 'string') str = String(str == null ? '' : str); /* PM 修：與 autosync 一致 */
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

/** 指數退避毫秒數 */
function backoffMs(attempt, randomFn) {
  var base = 1000 * Math.pow(2, attempt);
  if (base > 60000) base = 60000;
  var jitter = (randomFn ? randomFn() : 0) * 1000;
  return base + jitter;
}

/** 由 config 建立 WebSocket URL */
function buildWsUrl(config) {
  var host = String(config.url).replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return 'wss://' + host + '/realtime/v1/websocket?apikey=' + encodeURIComponent(config.anonKey) + '&vsn=1.0.0';
}

/** 建立 phx_join 訊息 */
function buildJoinMessage(accessToken, ref) {
  return {
    topic: 'realtime:public:' + SYNC_TABLE,
    event: 'phx_join',
    payload: {
      config: {
        broadcast: { self: false },
        presence: { key: '' },
        postgres_changes: [{ event: '*', schema: 'public', table: SYNC_TABLE }],
        private: false
      },
      access_token: accessToken
    },
    ref: ref
  };
}

/** 解析 postgres_changes 訊息 */
function parseChangeEvent(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.event !== 'postgres_changes') return null;
  var data = msg.payload && msg.payload.data;
  if (!data || !data.type) return null;
  var type = data.type;
  if (type === 'DELETE') {
    return { type: type, record: data.old_record || null };
  }
  return { type: type, record: data.record || null };
}

/** 判斷 session 狀態 */
function sessionState(session, nowSec) {
  if (!session || !session.access_token) return 'none';
  if (nowSec == null) nowSec = Math.floor(Date.now() / 1000);
  if (!isFinite(Number(session.expires_at))) return 'expired'; /* PM 修：比照 supabase-sync */
  if (session.expires_at - nowSec <= 60) return 'expired';
  return 'valid';
}

/** 從 storage 取得後端設定 */
function getConfig(storage) {
  try {
    var raw = storage.getItem(CONFIG_KEY);
    if (!raw) return DEFAULT_CONFIG;
    var obj = JSON.parse(raw);
    if (obj && typeof obj.url === 'string' && typeof obj.anonKey === 'string' && obj.url && obj.anonKey) {
      return { url: obj.url.replace(/\/+$/, ''), anonKey: obj.anonKey };
    }
  } catch (e) { /* ignore */ }
  return { url: DEFAULT_CONFIG.url, anonKey: DEFAULT_CONFIG.anonKey };
}

/** 從 storage 取得 session */
function loadSession(storage) {
  try {
    var raw = storage.getItem(SESSION_KEY);
    if (!raw) return null;
    var s = JSON.parse(raw);
    return (s && typeof s.access_token === 'string' && s.access_token) ? s : null;
  } catch (e) { return null; }
}

/**
 * 判斷是否應套用遠端記錄
 * ctx: { localValue, ownUploads, deviceId, lastAppliedAt, nowMs, autosyncMeta }
 * 回傳 { apply: boolean, reason: string }
 */
function shouldApply(record, ctx) {
  if (!record || !record.id) return { apply: false, reason: 'bad-payload' };
  var id = record.id;
  if (!isSyncableKey(id)) return { apply: false, reason: 'not-syncable' };
  if (!record.payload || typeof record.payload.value !== 'string') return { apply: false, reason: 'bad-payload' };

  var remoteValue = record.payload.value;

  // DELETE 不套用
  if (record._type === 'DELETE') return { apply: false, reason: 'delete' };

  // 自己上傳的 echo
  if (ctx.ownUploads && ctx.ownUploads[id]) {
    var entry = ctx.ownUploads[id];
    if (ctx.nowMs - entry.ts < OWN_UPLOAD_TTL && entry.hash === hashValue(remoteValue)) {
      return { apply: false, reason: 'own-upload' };
    }
  }

  // device_id 相同且 hash 與本機相同（PM 補；device_id 跨裝置可能相同，故須 hash 一併吻合）
  if (ctx.deviceId && record.device_id === ctx.deviceId &&
      hashValue(remoteValue) === hashValue(ctx.localValue == null ? '' : ctx.localValue)) {
    return { apply: false, reason: 'own-upload' };
  }

  // 值相同
  if (remoteValue === ctx.localValue) return { apply: false, reason: 'same-value' };

  // 舊事件
  if (ctx.lastAppliedAt && ctx.lastAppliedAt[id] && record.updated_at <= ctx.lastAppliedAt[id]) {
    return { apply: false, reason: 'stale' };
  }

  // PM 修：無 baseline（meta 無此 key hash）且本機已有不同值 → 視為未上傳資料不覆蓋，
  // 等 autosync pull/push 建立 baseline 後自然恢復；本機無值（新 key）則可套用。
  var metaHash0 = ctx.autosyncMeta && ctx.autosyncMeta.hashes ? ctx.autosyncMeta.hashes[id] : null;
  if (!metaHash0 && ctx.localValue != null && ctx.localValue !== remoteValue) {
    return { apply: false, reason: 'dirty' };
  }
  // 本機 dirty 檢查：若 autosync meta 中該 key 的 hash 與本機值 hash 不同，代表本機有未上傳的變更
  if (ctx.autosyncMeta && ctx.autosyncMeta.hashes && ctx.autosyncMeta.hashes[id]) {
    var localHash = hashValue(ctx.localValue || '');
    var metaHash = ctx.autosyncMeta.hashes[id];
    if (localHash !== metaHash) {
      return { apply: false, reason: 'dirty' };
    }
  }

  return { apply: true, reason: 'ok' };
}

/* ============================================================
 * createRealtime 工廠
 * ============================================================ */
function createRealtime(options) {
  var opts = options || {};
  var storage = opts.storage;
  if (!storage) throw new Error('createRealtime: storage is required');

  var WebSocketImpl = opts.WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
  var _setTimeout = opts.setTimeoutImpl || setTimeout;
  var _clearTimeout = opts.clearTimeoutImpl || clearTimeout;
  var _setInterval = opts.setIntervalImpl || setInterval;
  var _clearInterval = opts.clearIntervalImpl || clearInterval;
  var _now = opts.now || function () { return Date.now(); };
  var _random = opts.random || Math.random;
  var deviceId = opts.deviceId || '';
  var onStatus = opts.onStatus || function () {};
  var onRemoteApplied = opts.onRemoteApplied || function () {};
  var debounceMs = opts.debounceMs != null ? opts.debounceMs : 800;
  var heartbeatMs = opts.heartbeatMs != null ? opts.heartbeatMs : 25000;

  /* --- 內部狀態 --- */
  var state = 'idle';
  var message = '';
  var connectedAt = null;
  var lastEventAt = null;
  var lastAppliedAt = null;
  var appliedCount = 0;
  var skippedOwn = 0;
  var skippedSame = 0;
  var skippedStale = 0;
  var skippedDirty = 0;
  var skippedDelete = 0;
  var reconnectAttempt = 0;
  var pendingCount = 0;

  var ws = null;
  var refCounter = 0;
  var heartbeatTimer = null;
  var tokenCheckTimer = null;
  var reconnectTimer = null;
  var debounceTimer = null;
  var loginPollTimer = null;
  var storageListener = null;
  var stopped = false;
  var ownUploads = {}; // { key: { hash, ts } }
  var lastAppliedMap = {}; // { key: updated_at }
  var pending = {}; // { key: { type, record, updated_at } }
  var lastToken = '';
  var joinRef = null; /* PM 修：區分 join 回覆與心跳回覆 */
  var watching = false;
  var mounted = false;

  /* --- 輔助 --- */
  function nextRef() { return String(++refCounter); }

  /* FLOAT-SYNC-FIX：access_token 過期但 refresh_token 仍在＝可恢復登入，
     不可先顯示 Session 已過期再跳已連線；主動 refresh，期間顯示重新連線中 */
  function hasRefresh(session) {
    return !!(session && typeof session.refresh_token === 'string' && session.refresh_token);
  }
  var refreshPromiseRT = null;
  var lastRefreshTry = 0;
  function tryRefreshSession() {
    if (refreshPromiseRT) return refreshPromiseRT;
    var nowMs = _now();
    if (lastRefreshTry && nowMs - lastRefreshTry < 15000) return null; /* 冷卻防輪詢連打 */
    lastRefreshTry = nowMs;
    var api = (typeof window !== 'undefined' && window.TwBookPosSupabase) || null;
    if (!api || !api.createClient) { setState('session-expired', 'Session 已過期，請重新登入'); return null; }
    setState('refreshing', '登入續期中，重新連線中');
    var client = api.createClient({ storage: storage });
    if (!client.ensureSession) { setState('session-expired', 'Session 已過期，請重新登入'); return null; }
    refreshPromiseRT = client.ensureSession().then(function (r) {
      refreshPromiseRT = null;
      if (r && r.ok && r.session) {
        lastToken = r.session.access_token;
        if (ws && ws.readyState === 1) {
          try { ws.send(JSON.stringify({ topic: 'realtime:public:' + SYNC_TABLE, event: 'access_token', payload: { access_token: r.session.access_token }, ref: nextRef() })); } catch (e) {}
          setState('subscribed', '已訂閱即時同步');
        } else { start(); }
      } else {
        setState('session-expired', 'Session 已過期，請重新登入');
      }
      return r;
    }).catch(function () {
      refreshPromiseRT = null;
      setState('session-expired', 'Session 已過期，請重新登入');
    });
    return refreshPromiseRT;
  }

  function setState(s, msg) {
    state = s;
    message = msg || '';
    onStatus(getStatus());
  }

  function getStatus() {
    return {
      state: state,
      message: message,
      connectedAt: connectedAt,
      lastEventAt: lastEventAt,
      lastAppliedAt: lastAppliedAt,
      appliedCount: appliedCount,
      skippedOwn: skippedOwn,
      skippedSame: skippedSame,
      skippedStale: skippedStale,
      skippedDirty: skippedDirty,
      skippedDelete: skippedDelete,
      reconnectAttempt: reconnectAttempt,
      pendingCount: pendingCount
    };
  }

  /* --- markOwnUpload --- */
  function markOwnUpload(key, value) {
    ownUploads[key] = { hash: hashValue(value), ts: _now() };
  }
  function markOwnUploads(map) {
    var now = _now();
    for (var k in map) {
      if (map.hasOwnProperty(k)) {
        ownUploads[k] = { hash: hashValue(map[k]), ts: now };
      }
    }
  }

  /* --- 讀 autosync meta --- */
  function readAutosyncMeta() {
    try {
      var raw = storage.getItem(AUTOSYNC_META_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) { return null; }
  }

  /* --- 更新 autosync meta --- */
  function updateAutosyncMeta(key, value, updatedAt) {
    var meta = readAutosyncMeta();
    if (!meta || typeof meta !== 'object') {
      meta = { lastSyncedAt: '', lastPullAt: '', hashes: {} };
    }
    if (!meta.hashes) meta.hashes = {};
    meta.hashes[key] = hashValue(value);
    var nowISO = new Date(_now()).toISOString();
    if (!meta.lastSyncedAt || meta.lastSyncedAt < updatedAt) {
      meta.lastSyncedAt = updatedAt;
    }
    meta.lastPullAt = nowISO;
    try { storage.setItem(AUTOSYNC_META_KEY, JSON.stringify(meta)); } catch (e) { /* ignore */ }
  }

  /* --- 套用 pending --- */
  function flushPending() {
    var keys = [];
    var rows = [];
    var nowMs = _now();
    var nowSec = Math.floor(nowMs / 1000);

    for (var key in pending) {
      if (!pending.hasOwnProperty(key)) continue;
      var entry = pending[key];
      var record = entry.record;
      var localValue = null;
      try { localValue = storage.getItem(key); } catch (e) { /* ignore */ }

      var meta = readAutosyncMeta();
      record._type = entry.type;

      var result = shouldApply(record, {
        localValue: localValue,
        ownUploads: ownUploads,
        deviceId: deviceId,
        lastAppliedAt: lastAppliedMap,
        nowMs: nowMs,
        autosyncMeta: meta
      });

      if (!result.apply) {
        if (result.reason === 'own-upload') skippedOwn++;
        else if (result.reason === 'same-value') skippedSame++;
        else if (result.reason === 'stale') skippedStale++;
        else if (result.reason === 'dirty') skippedDirty++;
        else if (result.reason === 'delete') skippedDelete++;
        continue;
      }

      // 套用
      try { storage.setItem(key, record.payload.value); } catch (e) { /* ignore */ }
      updateAutosyncMeta(key, record.payload.value, record.updated_at);
      lastAppliedMap[key] = record.updated_at;
      keys.push(key);
      rows.push(record);
      appliedCount++;
    }

    pending = {};
    pendingCount = 0;

    if (keys.length > 0) {
      lastAppliedAt = new Date(nowMs).toISOString();
      try { onRemoteApplied(keys, rows); } catch (e) { /* PM 修：回呼例外不中斷同步 */ }
      // dispatch CustomEvent（PM 修：發在 window 並 bubbles，頁面 window.addEventListener 才收得到）
      if (typeof CustomEvent !== 'undefined' && typeof window !== 'undefined' && window.dispatchEvent) {
        try {
          window.dispatchEvent(new CustomEvent('twBookPosRemoteApplied', { detail: { keys: keys }, bubbles: true }));
        } catch (e) { /* ignore */ }
      }
    }
  }

  /* --- 處理訊息 --- */
  function handleMessage(raw) {
    var msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || !msg.event) return;

    if (msg.event === 'phx_error' || msg.event === 'phx_close') {
      /* PM 修：頻道被伺服器關閉/錯誤 → 關 socket 走重連 */
      if (ws) { var bad = ws; ws = null; bad.onclose = null; try { bad.close(); } catch (e) {} }
      stopHeartbeat(); stopTokenCheck();
      if (!stopped) scheduleReconnect();
      return;
    }

    if (msg.event === 'phx_reply') {
      /* PM 修：心跳/access_token 的回覆 ref 與 join 不同，不可誤觸 subscribed 並重啟 timer */
      if (msg.ref != null && joinRef != null && String(msg.ref) !== String(joinRef)) return;
      var status = msg.payload && msg.payload.status;
      if (status === 'ok') {
        reconnectAttempt = 0;
        connectedAt = new Date(_now()).toISOString();
        setState('subscribed', '已訂閱即時同步');
        startHeartbeat();
        startTokenCheck();
      } else if (status === 'error') {
        setState('join-error', '加入失敗，請在 Supabase SQL 執行：' + REALTIME_SQL);
        scheduleReconnect(true); /* PM 修：保留 join-error 狀態，不要被 reconnecting 蓋掉 */
      }
      return;
    }

    if (msg.event === 'postgres_changes') {
      lastEventAt = new Date(_now()).toISOString();
      var parsed = parseChangeEvent(msg);
      if (!parsed || !parsed.record) return;

      var rec = parsed.record;
      var id = rec.id;
      if (!id || !isSyncableKey(id)) return;

      if (parsed.type === 'DELETE') {
        skippedDelete++;
        setState(state, '收到 DELETE 事件（已忽略，不刪本機資料）');
        return;
      }

      // 放入 pending，同 key 只留最新 updated_at
      if (!pending[id] || (rec.updated_at && rec.updated_at > pending[id].updated_at)) {
        pending[id] = { type: parsed.type, record: rec, updated_at: rec.updated_at };
      }
      pendingCount = Object.keys(pending).length;

      // debounce
      if (debounceTimer) _clearTimeout(debounceTimer);
      debounceTimer = _setTimeout(function () {
        debounceTimer = null;
        flushPending();
      }, debounceMs);
      return;
    }
  }

  /* --- 心跳 --- */
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = _setInterval(function () {
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: nextRef() }));
        } catch (e) { /* ignore */ }
      }
    }, heartbeatMs);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) { _clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }

  /* --- token 檢查 --- */
  function startTokenCheck() {
    stopTokenCheck();
    tokenCheckTimer = _setInterval(function () {
      var session = loadSession(storage);
      var nowSec = Math.floor(_now() / 1000);
      var ss = sessionState(session, nowSec);
      if (ss === 'none') {
        stop();
        setState('not-logged-in', '已登出');
        return;
      }
      if (ss === 'expired') {
        if (hasRefresh(session)) { tryRefreshSession(); return; }
        stop();
        setState('session-expired', 'Session 已過期');
        return;
      }
      if (session.access_token !== lastToken) {
        lastToken = session.access_token;
        if (ws && ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({
              topic: 'realtime:public:' + SYNC_TABLE,
              event: 'access_token',
              payload: { access_token: session.access_token },
              ref: nextRef()
            }));
          } catch (e) { /* ignore */ }
        }
      }
    }, 30000);
  }
  function stopTokenCheck() {
    if (tokenCheckTimer) { _clearInterval(tokenCheckTimer); tokenCheckTimer = null; }
  }

  /* --- 重連 --- */
  function scheduleReconnect(keepJoinError) {
    if (stopped) return;
    if (reconnectTimer) return; /* PM 修：避免重複排程 */
    if (ws) { /* PM 修：join-error 時舊 socket 還開著，先關掉防雙連/舊 onclose 再排一次 */
      var old = ws; ws = null;
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try { old.close(); } catch (e) { /* ignore */ }
    }
    var delay = backoffMs(reconnectAttempt, _random);
    reconnectAttempt++;
    if (!keepJoinError) setState('reconnecting', '斷線重連中（第 ' + reconnectAttempt + ' 次）');
    reconnectTimer = _setTimeout(function () {
      reconnectTimer = null;
      if (stopped) return;
      // 檢查登入
      var session = loadSession(storage);
      var nowSec = Math.floor(_now() / 1000);
      var ss = sessionState(session, nowSec);
      if (ss === 'none') { setState('not-logged-in', '已登出'); return; }
      if (ss === 'expired') { if (hasRefresh(session)) { tryRefreshSession(); } else { setState('session-expired', 'Session 已過期'); } return; }
      connect();
    }, delay);
  }

  /* --- 連線 --- */
  function connect() {
    var config = getConfig(storage);
    if (config.anonKey && config.anonKey.indexOf('sb_secret_') === 0) {
      setState('error', '安全錯誤：不可使用 sb_secret_ 開頭的 key');
      return;
    }
    if (!WebSocketImpl) {
      setState('error', 'WebSocket 不可用');
      return;
    }

    setState('connecting', '連線中...');
    var url = buildWsUrl(config);
    try {
      ws = new WebSocketImpl(url);
    } catch (e) {
      setState('error', 'WebSocket 建立失敗：' + (e.message || e));
      scheduleReconnect();
      return;
    }

    var myWs = ws; /* PM 修：舊 socket 的事件不可影響新連線 */
    ws.onopen = function () {
      if (ws !== myWs) return;
      var session = loadSession(storage);
      var token = session ? session.access_token : '';
      lastToken = token;
      joinRef = nextRef();
      try {
        myWs.send(JSON.stringify(buildJoinMessage(token, joinRef)));
      } catch (e) { /* ignore */ }
    };

    ws.onmessage = function (evt) {
      if (ws !== myWs) return;
      handleMessage(evt.data);
    };

    ws.onclose = function () {
      if (ws !== myWs) return;
      ws = null;
      stopHeartbeat();
      stopTokenCheck();
      if (!stopped) {
        scheduleReconnect();
      }
    };

    ws.onerror = function () {
      // onclose 會跟隨觸發
    };
  }

  /* --- start --- */
  function start() {
    if (ws && (state === 'connecting' || state === 'subscribed')) return; /* PM 修：防重複連線 */
    stopped = false;
    var session = loadSession(storage);
    var nowSec = Math.floor(_now() / 1000);
    var ss = sessionState(session, nowSec);
    if (ss === 'none') {
      setState('not-logged-in', '未登入，等待登入後自動連線');
      return;
    }
    if (ss === 'expired') {
      if (hasRefresh(session)) { tryRefreshSession(); return; }
      setState('session-expired', 'Session 已過期，請重新登入');
      return;
    }
    connect();
  }

  /* --- stop --- */
  function stop() {
    stopped = true;
    stopHeartbeat();
    stopTokenCheck();
    if (reconnectTimer) { _clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (debounceTimer) { _clearTimeout(debounceTimer); debounceTimer = null; }
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.onopen = null;
      try { ws.close(); } catch (e) { /* ignore */ }
      ws = null;
    }
    pending = {};
    pendingCount = 0;
    setState('stopped', '已停止');
  }

  /* --- watchLogin --- */
  function watchLogin() {
    if (watching) return; /* PM 修：防重複輪詢/監聽 */
    watching = true;
    // 初始檢查
    var session = loadSession(storage);
    var nowSec = Math.floor(_now() / 1000);
    var ss = sessionState(session, nowSec);
    if (ss === 'valid') {
      start();
    } else if (ss === 'expired' && hasRefresh(session)) {
      tryRefreshSession();
    } else if (ss === 'expired') {
      setState('session-expired', 'Session 已過期，請重新登入');
    } else {
      setState('not-logged-in', '未登入，等待登入後自動連線');
    }

    // storage 事件監聽
    if (typeof window !== 'undefined' && window.addEventListener) {
      storageListener = function (e) {
        if (e.key === SESSION_KEY) {
          checkLoginChange();
        }
      };
      window.addEventListener('storage', storageListener);
    }

    // 輪詢（同頁登入不觸發 storage 事件）
    loginPollTimer = _setInterval(function () {
      checkLoginChange();
    }, 5000);
  }

  function checkLoginChange() {
    var session = loadSession(storage);
    var nowSec = Math.floor(_now() / 1000);
    var ss = sessionState(session, nowSec);
    if (ss === 'valid' && (state === 'not-logged-in' || state === 'session-expired' || state === 'idle' || state === 'refreshing')) {
      start();
    } else if (ss === 'expired' && hasRefresh(session) && state !== 'subscribed' && state !== 'connecting' && state !== 'refreshing') {
      tryRefreshSession();
    } else if (ss === 'none' && state !== 'not-logged-in' && state !== 'idle' && state !== 'stopped') {
      stop();
      setState('not-logged-in', '已登出');
    } else if (ss === 'expired' && (state === 'subscribed' || state === 'connecting' || state === 'reconnecting')) {
      stop();
      setState('session-expired', 'Session 已過期');
    }
  }

  /* --- destroy --- */
  function destroy() {
    watching = false; mounted = false;
    stop();
    if (loginPollTimer) { _clearInterval(loginPollTimer); loginPollTimer = null; }
    if (storageListener && typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('storage', storageListener);
      storageListener = null;
    }
    removeBadge();
  }

  /* --- 徽章 UI --- */
  var badgeEl = null;
  var badgeDetailEl = null;
  var badgeExpanded = false;

  function createBadge() {
    if (typeof document === 'undefined') return;
    if (!document.body || document.getElementById('realtimeBadge')) return;
    badgeEl = document.createElement('div');
    badgeEl.id = 'realtimeBadge';
    badgeEl.style.cssText = 'position:fixed;bottom:16px;right:296px;z-index:9998;background:#1a1a2e;color:#e0e0e0;padding:4px 10px;border-radius:6px 6px 0 0;font-size:11px;cursor:pointer;max-width:calc(100vw - 296px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:monospace;user-select:none;';
    badgeEl.textContent = '\uD83D\uDCE1 即時同步：未登入待命';
    badgeEl.addEventListener('click', toggleBadge);
    document.body.appendChild(badgeEl);

    badgeDetailEl = document.createElement('div');
    badgeDetailEl.style.cssText = 'display:none;position:fixed;bottom:56px;right:296px;z-index:9997;background:#16213e;color:#ccc;padding:8px 12px;border-radius:6px;font-size:10px;font-family:monospace;max-width:260px;line-height:1.6;white-space:pre-wrap;';
    document.body.appendChild(badgeDetailEl);
  }

  function removeBadge() {
    if (badgeEl && badgeEl.parentNode) badgeEl.parentNode.removeChild(badgeEl);
    if (badgeDetailEl && badgeDetailEl.parentNode) badgeDetailEl.parentNode.removeChild(badgeDetailEl);
    badgeEl = null;
    badgeDetailEl = null;
  }

  function toggleBadge() {
    badgeExpanded = !badgeExpanded;
    if (badgeDetailEl) badgeDetailEl.style.display = badgeExpanded ? 'block' : 'none';
    updateBadge(); /* PM 修：展開當下就刷新明細 */
  }

  var stateMap = {
    'idle': '待機',
    'not-logged-in': '未登入待命',
    'session-expired': 'Session 過期',
    'refreshing': '重新連線中',
    'connecting': '連線中',
    'subscribed': '已連線',
    'reconnecting': '重連中',
    'join-error': '加入失敗',
    'stopped': '已停止',
    'error': '錯誤'
  };

  function updateBadge() {
    if (!badgeEl) return;
    var st = getStatus();
    var label = stateMap[st.state] || st.state;
    var text = '\uD83D\uDCE1 即時同步：' + label;
    if (st.lastAppliedAt) {
      text += ' (' + st.appliedCount + '筆)';
    }
    badgeEl.textContent = text;

    if (badgeDetailEl && badgeExpanded) {
      var detail = '狀態：' + label + '\n';
      detail += '最後事件：' + (st.lastEventAt || '無') + '\n';
      detail += '套用：' + st.appliedCount + ' 跳過(自身)：' + st.skippedOwn + '\n';
      detail += '跳過(相同)：' + st.skippedSame + ' 跳過(舊)：' + st.skippedStale + '\n';
      detail += '跳過(Dirty)：' + st.skippedDirty + ' 跳過(Delete)：' + st.skippedDelete + '\n';
      detail += '重連次數：' + st.reconnectAttempt + '\n';
      detail += '待處理：' + st.pendingCount;
      badgeDetailEl.textContent = detail;
    }
  }

  /* --- mount --- */
  function mount() {
    if (mounted) return; /* PM 修：防 onStatus 重複包裝 */
    mounted = true;
    createBadge();
    // 包裝 onStatus 以更新徽章
    var origOnStatus = onStatus;
    onStatus = function (s) {
      origOnStatus(s);
      updateBadge();
    };
    watchLogin();
  }

  /* --- 公開 API --- */
  return {
    start: start,
    stop: stop,
    destroy: destroy,
    mount: mount,
    watchLogin: watchLogin,
    getStatus: getStatus,
    markOwnUpload: markOwnUpload,
    markOwnUploads: markOwnUploads,
    handleMessage: handleMessage,
    flushPending: flushPending,
    _ws: function () { return ws; },
    _pending: function () { return pending; }
  };
}

/* ============================================================
 * UMD 包裝
 * ============================================================ */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TwBookPosRealtime = factory();
    // DOMContentLoaded 自動 mount
    if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
          try {
            var inst = root.TwBookPosRealtime.createRealtime({ storage: localStorage });
            root.TwBookPosRealtime._instance = inst;
            inst.mount();
          } catch (e) { /* ignore */ }
        });
      } else {
        try {
          var inst = root.TwBookPosRealtime.createRealtime({ storage: localStorage });
          root.TwBookPosRealtime._instance = inst;
          inst.mount();
        } catch (e) { /* ignore */ }
      }
    }
  }
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this), function () {
  return {
    createRealtime: createRealtime,
    hashValue: hashValue,
    isSyncableKey: isSyncableKey,
    backoffMs: backoffMs,
    buildWsUrl: buildWsUrl,
    buildJoinMessage: buildJoinMessage,
    parseChangeEvent: parseChangeEvent,
    sessionState: sessionState,
    getConfig: getConfig,
    loadSession: loadSession,
    shouldApply: shouldApply,
    REALTIME_SQL: REALTIME_SQL,
    SYNC_TABLE: SYNC_TABLE,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    SESSION_KEY: SESSION_KEY,
    CONFIG_KEY: CONFIG_KEY,
    AUTOSYNC_META_KEY: AUTOSYNC_META_KEY
  };
});

/* ============================================================
 * Node 自測
 * ============================================================ */
/* istanbul ignore next */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) { /* PM 修：require 時不跑自測 */
  (function selfTest() {
    var mod = module.exports;
    var passed = 0;
    var total = 0;
    var failures = [];

    function assert(cond, name) {
      total++;
      if (cond) { passed++; }
      else { failures.push(name); }
    }

    // --- hashValue ---
    assert(mod.hashValue('hello') === mod.hashValue('hello'), 'hashValue consistent');
    assert(mod.hashValue('') === '5381', 'hashValue empty string');
    assert(typeof mod.hashValue('abc') === 'string', 'hashValue returns string');
    // 對照：djb2('a') = ((5381<<5)+5381+97)|0 = (172192+5381+97)|0 = 177670
    assert(mod.hashValue('a') === String(((5381 << 5) + 5381 + 97) | 0 >>> 0) || mod.hashValue('a') === String(177670 >>> 0), 'hashValue a');

    // --- isSyncableKey ---
    assert(mod.isSyncableKey('twBookPosCatalogV1') === true, 'isSyncableKey catalog');
    assert(mod.isSyncableKey('twBookPosSalesV1') === true, 'isSyncableKey sales');
    assert(mod.isSyncableKey('twBookPosSupabaseSessionV1') === false, 'isSyncableKey session excluded');
    assert(mod.isSyncableKey('twBookPosBackendConfigV1') === false, 'isSyncableKey config excluded');
    assert(mod.isSyncableKey('twBookPosBackendQueueV1') === false, 'isSyncableKey queue excluded');
    assert(mod.isSyncableKey('otherKey') === false, 'isSyncableKey non-twBookPos');
    assert(mod.isSyncableKey(null) === false, 'isSyncableKey null');

    // --- backoffMs ---
    var r0 = function () { return 0; };
    assert(mod.backoffMs(0, r0) === 1000, 'backoffMs attempt 0');
    assert(mod.backoffMs(1, r0) === 2000, 'backoffMs attempt 1');
    assert(mod.backoffMs(2, r0) === 4000, 'backoffMs attempt 2');
    assert(mod.backoffMs(5, r0) === 32000, 'backoffMs attempt 5');
    assert(mod.backoffMs(6, r0) === 60000, 'backoffMs attempt 6 capped');
    assert(mod.backoffMs(10, r0) === 60000, 'backoffMs attempt 10 capped');
    assert(mod.backoffMs(0, function () { return 0.5; }) === 1500, 'backoffMs with jitter');

    // --- buildWsUrl ---
    var wsUrl = mod.buildWsUrl({ url: 'https://abc.supabase.co', anonKey: 'key123' });
    assert(wsUrl.indexOf('wss://abc.supabase.co') === 0, 'buildWsUrl wss');
    assert(wsUrl.indexOf('apikey=key123') > -1, 'buildWsUrl apikey');
    assert(wsUrl.indexOf('vsn=1.0.0') > -1, 'buildWsUrl vsn');

    // --- buildJoinMessage ---
    var joinMsg = mod.buildJoinMessage('tok123', '1');
    assert(joinMsg.topic === 'realtime:public:tw_book_pos_sync', 'buildJoinMessage topic');
    assert(joinMsg.event === 'phx_join', 'buildJoinMessage event');
    assert(joinMsg.payload.access_token === 'tok123', 'buildJoinMessage token');
    assert(joinMsg.payload.config.postgres_changes[0].table === 'tw_book_pos_sync', 'buildJoinMessage table');
    assert(joinMsg.ref === '1', 'buildJoinMessage ref');

    // --- parseChangeEvent ---
    var updateMsg = { event: 'postgres_changes', payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: '{"a":1}' }, updated_at: '2024-01-01T00:00:00Z', device_id: 'index.html', version: 1 } } } };
    var parsed = mod.parseChangeEvent(updateMsg);
    assert(parsed !== null && parsed.type === 'UPDATE' && parsed.record.id === 'twBookPosCatalogV1', 'parseChangeEvent UPDATE');
    assert(mod.parseChangeEvent(null) === null, 'parseChangeEvent null');
    assert(mod.parseChangeEvent({ event: 'other' }) === null, 'parseChangeEvent unknown event');
    assert(mod.parseChangeEvent({ event: 'postgres_changes', payload: {} }) === null, 'parseChangeEvent no data');

    var deleteMsg = { event: 'postgres_changes', payload: { data: { type: 'DELETE', schema: 'public', table: 'tw_book_pos_sync', old_record: { id: 'twBookPosCatalogV1', updated_at: '2024-01-01T00:00:00Z' } } } };
    var parsedDel = mod.parseChangeEvent(deleteMsg);
    assert(parsedDel !== null && parsedDel.type === 'DELETE', 'parseChangeEvent DELETE');

    // --- sessionState ---
    assert(mod.sessionState(null, 1000) === 'none', 'sessionState null');
    assert(mod.sessionState({ access_token: 'x', expires_at: 2000 }, 1000) === 'valid', 'sessionState valid');
    assert(mod.sessionState({ access_token: 'x', expires_at: 1050 }, 1000) === 'expired', 'sessionState expired');
    assert(mod.sessionState({ access_token: '', expires_at: 9999 }, 1000) === 'none', 'sessionState empty token');

    // --- shouldApply ---
    var ctx1 = { localValue: '{"a":1}', ownUploads: {}, deviceId: '', lastAppliedAt: {}, nowMs: 100000, autosyncMeta: { hashes: { 'twBookPosCatalogV1': mod.hashValue('{"a":1}') } } };
    var rec1 = { id: 'twBookPosCatalogV1', payload: { value: '{"a":2}' }, updated_at: '2024-06-01T00:00:00Z' };
    assert(mod.shouldApply(rec1, ctx1).apply === true, 'shouldApply ok');
    // PM 補測：無 baseline 且本機已有不同值 → dirty 不覆蓋；本機無值 → 可套用
    var ctxNoBase = { localValue: '{"a":1}', ownUploads: {}, deviceId: '', lastAppliedAt: {}, nowMs: 100000, autosyncMeta: null };
    assert(mod.shouldApply(rec1, ctxNoBase).reason === 'dirty', 'shouldApply no-baseline dirty');
    ctxNoBase.localValue = null;
    assert(mod.shouldApply(rec1, ctxNoBase).apply === true, 'shouldApply no-baseline new key ok');
    assert(mod.shouldApply({ id: 'twBookPosSupabaseSessionV1', payload: { value: 'x' }, updated_at: '2024-01-01T00:00:00Z' }, ctx1).reason === 'not-syncable', 'shouldApply not-syncable');
    assert(mod.shouldApply({ id: 'twBookPosCatalogV1', payload: { value: '{"a":1}' }, updated_at: '2024-06-01T00:00:00Z' }, ctx1).reason === 'same-value', 'shouldApply same-value');
    assert(mod.shouldApply({ id: 'twBookPosCatalogV1', payload: { value: 'x' }, updated_at: '2024-06-01T00:00:00Z', _type: 'DELETE' }, ctx1).reason === 'delete', 'shouldApply delete');

    // own-upload
    var ctx2 = { localValue: '{"a":2}', ownUploads: { 'twBookPosCatalogV1': { hash: mod.hashValue('{"a":2}'), ts: 99000 } }, deviceId: '', lastAppliedAt: {}, nowMs: 100000, autosyncMeta: null };
    assert(mod.shouldApply({ id: 'twBookPosCatalogV1', payload: { value: '{"a":2}' }, updated_at: '2024-06-01T00:00:00Z' }, ctx2).reason === 'own-upload', 'shouldApply own-upload');

    // stale
    var ctx3 = { localValue: '{"a":1}', ownUploads: {}, deviceId: '', lastAppliedAt: { 'twBookPosCatalogV1': '2024-07-01T00:00:00Z' }, nowMs: 100000, autosyncMeta: null };
    assert(mod.shouldApply({ id: 'twBookPosCatalogV1', payload: { value: '{"a":2}' }, updated_at: '2024-06-01T00:00:00Z' }, ctx3).reason === 'stale', 'shouldApply stale');

    // dirty
    var dirtyMeta = { hashes: { 'twBookPosCatalogV1': '99999' }, lastSyncedAt: '', lastPullAt: '' };
    var ctx4 = { localValue: '{"a":1}', ownUploads: {}, deviceId: '', lastAppliedAt: {}, nowMs: 100000, autosyncMeta: dirtyMeta };
    assert(mod.shouldApply({ id: 'twBookPosCatalogV1', payload: { value: '{"a":2}' }, updated_at: '2024-06-01T00:00:00Z' }, ctx4).reason === 'dirty', 'shouldApply dirty');

    // --- 整合自測：未登入 start() 不建 WebSocket ---
    var mockStorage = (function () {
      var store = {};
      return {
        getItem: function (k) { return store[k] || null; },
        setItem: function (k, v) { store[k] = String(v); },
        removeItem: function (k) { delete store[k]; },
        _store: store
      };
    })();

    var wsCreated = [];
    function MockWebSocket(url) {
      this.url = url;
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      this._sent = [];
      wsCreated.push(this);
    }
    MockWebSocket.prototype.send = function (data) { this._sent.push(data); };
    MockWebSocket.prototype.close = function () { this.readyState = 3; };

    var timers = [];
    var intervals = [];
    var mockNow = 1000000;
    var inst1 = mod.createRealtime({
      storage: mockStorage,
      WebSocketImpl: MockWebSocket,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers.length }; timers.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers[id]) timers[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals.length }; intervals.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals[id]) intervals[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {}
    });

    inst1.start();
    assert(inst1.getStatus().state === 'not-logged-in', 'not-logged-in start');
    assert(wsCreated.length === 0, 'not-logged-in no ws');

    // --- 過期 session ---
    mockStorage.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 'tok', expires_at: Math.floor(mockNow / 1000) - 10 }));
    inst1.start();
    assert(inst1.getStatus().state === 'session-expired', 'session-expired start');
    assert(wsCreated.length === 0, 'session-expired no ws');

    // --- 已登入 start ---
    mockStorage.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 'tok123', expires_at: Math.floor(mockNow / 1000) + 3600, user: { id: 'u1', email: 'a@b.c' } }));
    inst1.start();
    assert(inst1.getStatus().state === 'connecting', 'logged-in connecting');
    assert(wsCreated.length === 1, 'logged-in ws created');
    // 模擬 onopen
    wsCreated[0].readyState = 1;
    wsCreated[0].onopen();
    var sentMsgs = wsCreated[0]._sent;
    assert(sentMsgs.length === 1, 'phx_join sent');
    var joinParsed = JSON.parse(sentMsgs[0]);
    assert(joinParsed.event === 'phx_join', 'phx_join event');
    assert(joinParsed.payload.access_token === 'tok123', 'phx_join has token');

    // 模擬 phx_reply ok
    inst1.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'ok', response: { postgres_changes: [1] } } }));
    assert(inst1.getStatus().state === 'subscribed', 'subscribed after reply ok');
    // PM 補測：心跳回覆（ref 不同）不可誤觸 join-error/subscribed 重置
    inst1.handleMessage(JSON.stringify({ event: 'phx_reply', ref: '999', payload: { status: 'error', response: {} } }));
    assert(inst1.getStatus().state === 'subscribed', 'heartbeat reply ignored');
    // 心跳 timer 已註冊
    assert(intervals.length > 0, 'heartbeat timer registered');

    // --- 收到遠端 UPDATE ---
    var remoteValue = JSON.stringify({ title: '新書名' });
    var remoteMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: remoteValue }, updated_at: '2024-06-01T00:00:00Z', device_id: 'other.html', version: 2 } } }
    });
    inst1.handleMessage(remoteMsg);
    assert(inst1.getStatus().pendingCount === 1, 'pending count 1');
    // 觸發 debounce
    var lastTimer = timers[timers.length - 1];
    if (lastTimer && lastTimer.fn) lastTimer.fn();
    assert(inst1.getStatus().appliedCount === 1, 'applied count 1');
    assert(mockStorage.getItem('twBookPosCatalogV1') === remoteValue, 'remote value applied');
    // autosync meta 更新
    var metaAfter = JSON.parse(mockStorage.getItem(mod.AUTOSYNC_META_KEY));
    assert(metaAfter && metaAfter.hashes && metaAfter.hashes['twBookPosCatalogV1'] === mod.hashValue(remoteValue), 'autosync meta hash updated');

    // --- markOwnUpload echo 跳過 ---
    inst1.markOwnUpload('twBookPosCatalogV1', remoteValue);
    var echoMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: remoteValue }, updated_at: '2024-06-02T00:00:00Z', device_id: 'index.html', version: 3 } } }
    });
    inst1.handleMessage(echoMsg);
    var t2 = timers[timers.length - 1];
    if (t2 && t2.fn) t2.fn();
    assert(inst1.getStatus().appliedCount === 1, 'echo not applied');
    assert(inst1.getStatus().skippedOwn >= 1, 'skippedOwn counted');

    // --- 值相同跳過（PM 修測試：catalog 已被 markOwnUpload 攔截，改用 sales key 驗 same-value） ---
    mockStorage.setItem('twBookPosSalesV1', 's0');
    var sameMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosSalesV1', payload: { value: 's0' }, updated_at: '2024-06-03T00:00:00Z', device_id: 'x.html', version: 4 } } }
    });
    inst1.handleMessage(sameMsg);
    var t3 = timers[timers.length - 1];
    if (t3 && t3.fn) t3.fn();
    assert(inst1.getStatus().skippedSame >= 1, 'skippedSame counted');

    // --- 非 syncable key 跳過 ---
    var sessionMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosSupabaseSessionV1', payload: { value: 'hack' }, updated_at: '2024-06-01T00:00:00Z', device_id: 'x.html', version: 1 } } }
    });
    inst1.handleMessage(sessionMsg);
    var t4 = timers[timers.length - 1];
    if (t4 && t4.fn) t4.fn();
    assert(mockStorage.getItem(mod.SESSION_KEY) !== 'hack', 'session key not overwritten');

    // --- 舊 updated_at 跳過 ---
    var staleMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: '{"old":true}' }, updated_at: '2024-05-01T00:00:00Z', device_id: 'x.html', version: 1 } } }
    });
    inst1.handleMessage(staleMsg);
    var t5 = timers[timers.length - 1];
    if (t5 && t5.fn) t5.fn();
    assert(inst1.getStatus().skippedStale >= 1, 'skippedStale counted');

    // --- DELETE 不刪本機 ---
    var delMsg = JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'DELETE', schema: 'public', table: 'tw_book_pos_sync', old_record: { id: 'twBookPosCatalogV1', updated_at: '2024-06-04T00:00:00Z', device_id: 'x.html' } } }
    });
    inst1.handleMessage(delMsg);
    assert(inst1.getStatus().skippedDelete >= 1, 'skippedDelete counted');
    assert(mockStorage.getItem('twBookPosCatalogV1') === remoteValue, 'DELETE not removed local');

    // --- debounce 合併 ---
    var inst2Storage = (function () {
      var store = {};
      return {
        getItem: function (k) { return store[k] || null; },
        setItem: function (k, v) { store[k] = String(v); },
        removeItem: function (k) { delete store[k]; },
        _store: store
      };
    })();
    inst2Storage.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 'tok2', expires_at: Math.floor(mockNow / 1000) + 3600 }));

    var ws2Created = [];
    function MockWS2(url) {
      this.url = url; this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; this._sent = [];
      ws2Created.push(this);
    }
    MockWS2.prototype.send = function (d) { this._sent.push(d); };
    MockWS2.prototype.close = function () { this.readyState = 3; };

    var timers2 = [];
    var intervals2 = [];
    var appliedCalls = [];
    var inst2 = mod.createRealtime({
      storage: inst2Storage,
      WebSocketImpl: MockWS2,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers2.length }; timers2.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers2[id]) timers2[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals2.length }; intervals2.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals2[id]) intervals2[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {},
      onRemoteApplied: function (keys, rows) { appliedCalls.push({ keys: keys, rows: rows }); }
    });
    inst2.start();
    ws2Created[0].readyState = 1;
    ws2Created[0].onopen();
    inst2.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'ok', response: {} } }));

    // 3 筆短時間（含同 key 兩筆）
    inst2.handleMessage(JSON.stringify({ event: 'postgres_changes', payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: 'v1' }, updated_at: '2024-06-01T00:00:00Z', device_id: 'x.html', version: 1 } } } }));
    inst2.handleMessage(JSON.stringify({ event: 'postgres_changes', payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosSalesV1', payload: { value: 's1' }, updated_at: '2024-06-01T00:00:00Z', device_id: 'x.html', version: 1 } } } }));
    inst2.handleMessage(JSON.stringify({ event: 'postgres_changes', payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: 'v2' }, updated_at: '2024-06-02T00:00:00Z', device_id: 'x.html', version: 2 } } } }));

    // 觸發 debounce（最後一個 timer）
    var lastT2 = null;
    for (var ti = timers2.length - 1; ti >= 0; ti--) { if (timers2[ti].fn) { lastT2 = timers2[ti]; break; } }
    if (lastT2) lastT2.fn();

    assert(appliedCalls.length === 1, 'debounce: onRemoteApplied called once');
    assert(appliedCalls[0].keys.length === 2, 'debounce: 2 keys applied');
    assert(inst2Storage.getItem('twBookPosCatalogV1') === 'v2', 'debounce: latest value used');
    assert(inst2Storage.getItem('twBookPosSalesV1') === 's1', 'debounce: other key applied');

    // --- 斷線重連 ---
    var ws3Created = [];
    function MockWS3(url) {
      this.url = url; this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; this._sent = [];
      ws3Created.push(this);
    }
    MockWS3.prototype.send = function (d) { this._sent.push(d); };
    MockWS3.prototype.close = function () { this.readyState = 3; };

    var timers3 = [];
    var intervals3 = [];
    var inst3 = mod.createRealtime({
      storage: inst2Storage,
      WebSocketImpl: MockWS3,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers3.length }; timers3.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers3[id]) timers3[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals3.length }; intervals3.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals3[id]) intervals3[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {}
    });
    inst3.start();
    ws3Created[0].readyState = 1;
    ws3Created[0].onopen();
    inst3.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'ok', response: {} } }));
    assert(inst3.getStatus().state === 'subscribed', 'inst3 subscribed');

    // 模擬 onclose
    ws3Created[0].onclose();
    assert(inst3.getStatus().state === 'reconnecting', 'reconnecting after close');
    // 找到重連 timer
    var reconnectT = null;
    for (var ri = timers3.length - 1; ri >= 0; ri--) { if (timers3[ri].fn && timers3[ri].ms === 1000) { reconnectT = timers3[ri]; break; } }
    assert(reconnectT !== null, 'reconnect timer scheduled with 1000ms');
    // 觸發重連
    if (reconnectT) reconnectT.fn();
    assert(ws3Created.length === 2, 'reconnect created new ws');

    // stop 後 onclose 不重連
    inst3.stop();
    assert(inst3.getStatus().state === 'stopped', 'inst3 stopped');
    var wsCountBefore = ws3Created.length;
    if (ws3Created[1] && ws3Created[1].onclose) ws3Created[1].onclose(); /* PM 修：stop() 已 null 掉 handler */
    assert(ws3Created.length === wsCountBefore, 'no reconnect after stop');

    // --- join error ---
    var ws4Created = [];
    function MockWS4(url) {
      this.url = url; this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; this._sent = [];
      ws4Created.push(this);
    }
    MockWS4.prototype.send = function (d) { this._sent.push(d); };
    MockWS4.prototype.close = function () { this.readyState = 3; };

    var timers4 = [];
    var intervals4 = [];
    var inst4 = mod.createRealtime({
      storage: inst2Storage,
      WebSocketImpl: MockWS4,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers4.length }; timers4.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers4[id]) timers4[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals4.length }; intervals4.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals4[id]) intervals4[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {}
    });
    inst4.start();
    ws4Created[0].readyState = 1;
    ws4Created[0].onopen();
    inst4.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'error', response: {} } }));
    assert(inst4.getStatus().state === 'join-error', 'join-error state');
    assert(inst4.getStatus().message.indexOf('alter publication') > -1, 'join-error message has SQL hint');
    inst4.stop();

    // --- token 更新 ---
    var ws5Created = [];
    function MockWS5(url) {
      this.url = url; this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; this._sent = [];
      ws5Created.push(this);
    }
    MockWS5.prototype.send = function (d) { this._sent.push(d); };
    MockWS5.prototype.close = function () { this.readyState = 3; };

    var timers5 = [];
    var intervals5 = [];
    var inst5 = mod.createRealtime({
      storage: inst2Storage,
      WebSocketImpl: MockWS5,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers5.length }; timers5.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers5[id]) timers5[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals5.length }; intervals5.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals5[id]) intervals5[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {}
    });
    inst5.start();
    ws5Created[0].readyState = 1;
    ws5Created[0].onopen();
    inst5.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'ok', response: {} } }));

    // 更新 token
    inst2Storage.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 'newTok', expires_at: Math.floor(mockNow / 1000) + 3600 }));
    // 找到 tokenCheck interval（30000ms）
    var tokenInterval = null;
    for (var ii = intervals5.length - 1; ii >= 0; ii--) { if (intervals5[ii].fn && intervals5[ii].ms === 30000) { tokenInterval = intervals5[ii]; break; } }
    assert(tokenInterval !== null, 'token check interval registered');
    if (tokenInterval) tokenInterval.fn();
    // 檢查是否送了 access_token 事件
    var foundTokenEvent = false;
    for (var si = 0; si < ws5Created[0]._sent.length; si++) {
      var sm = JSON.parse(ws5Created[0]._sent[si]);
      if (sm.event === 'access_token' && sm.payload.access_token === 'newTok') { foundTokenEvent = true; break; }
    }
    assert(foundTokenEvent, 'access_token event sent on token change');

    // 登出後 tick → 斷線
    inst2Storage.removeItem(mod.SESSION_KEY);
    if (tokenInterval) tokenInterval.fn();
    assert(inst5.getStatus().state === 'not-logged-in', 'logout detected by token check');
    inst5.stop();

    // --- dirty 自測 ---
    var dirtyStorage = (function () {
      var store = {};
      return {
        getItem: function (k) { return store[k] || null; },
        setItem: function (k, v) { store[k] = String(v); },
        removeItem: function (k) { delete store[k]; }
      };
    })();
    dirtyStorage.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 'tok', expires_at: Math.floor(mockNow / 1000) + 3600 }));
    // 本機有未上傳的變更（meta hash 與本機值不同）
    dirtyStorage.setItem('twBookPosCatalogV1', '{"local":true}');
    dirtyStorage.setItem(mod.AUTOSYNC_META_KEY, JSON.stringify({ lastSyncedAt: '2024-01-01T00:00:00Z', lastPullAt: '2024-01-01T00:00:00Z', hashes: { 'twBookPosCatalogV1': '00000' } }));

    var ws6Created = [];
    function MockWS6(url) {
      this.url = url; this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null; this._sent = [];
      ws6Created.push(this);
    }
    MockWS6.prototype.send = function (d) { this._sent.push(d); };
    MockWS6.prototype.close = function () { this.readyState = 3; };

    var timers6 = [];
    var intervals6 = [];
    var dirtyApplied = [];
    var inst6 = mod.createRealtime({
      storage: dirtyStorage,
      WebSocketImpl: MockWS6,
      setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: timers6.length }; timers6.push(t); return t.id; },
      clearTimeoutImpl: function (id) { if (timers6[id]) timers6[id].fn = null; },
      setIntervalImpl: function (fn, ms) { var t = { fn: fn, ms: ms, id: intervals6.length }; intervals6.push(t); return t.id; },
      clearIntervalImpl: function (id) { if (intervals6[id]) intervals6[id].fn = null; },
      now: function () { return mockNow; },
      random: function () { return 0; },
      debounceMs: 100,
      heartbeatMs: 25000,
      onStatus: function () {},
      onRemoteApplied: function (keys, rows) { dirtyApplied.push(keys); }
    });
    inst6.start();
    ws6Created[0].readyState = 1;
    ws6Created[0].onopen();
    inst6.handleMessage(JSON.stringify({ event: 'phx_reply', payload: { status: 'ok', response: {} } }));

    // 收到遠端變更（本機 dirty，應跳過）
    inst6.handleMessage(JSON.stringify({
      event: 'postgres_changes',
      payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: { id: 'twBookPosCatalogV1', payload: { value: '{"remote":true}' }, updated_at: '2024-07-01T00:00:00Z', device_id: 'x.html', version: 5 } } }
    }));
    var dirtyT = null;
    for (var di = timers6.length - 1; di >= 0; di--) { if (timers6[di].fn) { dirtyT = timers6[di]; break; } }
    if (dirtyT) dirtyT.fn();
    assert(inst6.getStatus().skippedDirty >= 1, 'dirty: skippedDirty counted');
    assert(dirtyStorage.getItem('twBookPosCatalogV1') === '{"local":true}', 'dirty: local value preserved');
    assert(dirtyApplied.length === 0, 'dirty: onRemoteApplied not called');
    inst6.stop();

    // --- 結果 ---
    if (failures.length === 0) {
      console.log('ALL PASS (' + total + ')');
    } else {
      console.log('SELF-TEST FAILED:');
      for (var fi = 0; fi < failures.length; fi++) {
        console.log('  ✗ ' + failures[fi]);
      }
      process.exit(1);
    }
  })();
}
