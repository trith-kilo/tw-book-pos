/**
 * next-realtime-status.js — 知識達文化圖書銷售系統 Realtime 狀態面板 + 連線測試工具
 * 作者：三多利 PM 子任務自寫（QQK NVIDIA Qwen4 qwen/qwen4-35b-a3b free 已呼叫，
 *       回傳 content 為空，依分工指示改自寫並註明；未用付費模型）
 *
 * 任務 1（Realtime 開通實測準備）前端部分，搭配 docs/REALTIME-SETUP.md。
 *
 * 提供：
 *   - diagnose(status, sessionSt)：把 next-realtime.js 的 getStatus() 判讀成
 *     { level, title, hint }，含 publication 未開通提示。
 *   - testConnection(options)：連線測試工具函式。依序檢查 session → 設定 →
 *     WebSocket 連線 → phx_join 回覆；未登入/過期/secret key 一律不建連線；
 *     逾時處理（預設 8 秒，可調 1–30 秒）；測完即關 socket，不留背景連線。
 *   - mountRealtimeStatusPanel(options)：狀態顯示面板（連線狀態、最後事件、
 *     套用/跳過計數、publication 未開通提示、開通 SQL、測試連線按鈕）。
 *   - readRealtimeStatus(root)：讀 window.TwBookPosRealtime._instance 的狀態（若有）。
 *
 * PM 整合方式（本模組不自動 mount、不改四頁 HTML）：
 *   script 放在 next-realtime.js 之後載入，於頁面呼叫
 *   TwBookPosRealtimeStatus.mountRealtimeStatusPanel({ storage: localStorage });
 *   面板預設收合、右下角定位（避開 supabase-sync 面板與 realtime 徽章位置由 PM 微調）。
 *
 * 安全：不放 secret；面板與測試結果絕不顯示 access_token / 完整 key
 *       （key 只顯示遮罩）；設定若為 sb_secret_ 開頭直接拒絕測試。
 * 誠實限制：未真連 Supabase 驗證，僅 mock 自測；join 成功但收不到事件時，
 *       本模組只能提示檢查 publication，不能從前端證明 publication 已開通
 *       （真開通需 Dashboard 執行 SQL，見 docs/REALTIME-SETUP.md）。
 */
'use strict';

;(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.TwBookPosRealtimeStatus = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  var SYNC_TABLE = 'tw_book_pos_sync';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';
  var CONFIG_KEY = 'twBookPosBackendConfigV1';
  var DEFAULT_CONFIG = {
    url: 'https://zkwrlapmsjbdsfyslvab.supabase.co',
    anonKey: 'sb_publishable_6Uu7XIlxfzE_euftKu8CAw_nRAAbSae'
  };
  var REALTIME_SQL = 'alter publication supabase_realtime add table public.tw_book_pos_sync;';
  var CHECK_SQL = "select pubname, schemaname, tablename from pg_publication_tables " +
    "where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tw_book_pos_sync';";
  var PUBLICATION_HINT = '若一直加入失敗或已訂閱卻收不到事件，可能是 Realtime publication 尚未開通：' +
    '請在 Supabase Dashboard → SQL Editor 執行 ' + REALTIME_SQL +
    '（已加入會報錯可忽略），再用檢查 SQL 確認。詳見 docs/REALTIME-SETUP.md。';

  var STATE_LABELS = {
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

  /* ── 純函數 ─────────────────────────────────────────────── */

  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  function loadSession(storage) {
    try {
      var raw = storage && storage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      return (isPlainObject(s) && typeof s.access_token === 'string' && s.access_token) ? s : null;
    } catch (e) { return null; }
  }

  /** 與 supabase-sync.js / next-realtime.js 一致：無 expires_at 視為 expired */
  function sessionState(session, nowSec) {
    if (!isPlainObject(session) || !session.access_token) return 'none';
    var exp = Number(session.expires_at);
    if (!isFinite(exp)) return 'expired';
    var now = (nowSec != null && isFinite(Number(nowSec))) ? Number(nowSec) : Math.floor(Date.now() / 1000);
    return exp - now <= 60 ? 'expired' : 'valid';
  }

  function getConfig(storage) {
    try {
      var raw = storage && storage.getItem(CONFIG_KEY);
      if (raw) {
        var cfg = JSON.parse(raw);
        if (cfg && typeof cfg.url === 'string' && typeof cfg.anonKey === 'string' && cfg.url && cfg.anonKey) {
          return { url: cfg.url.replace(/\/+$/, ''), anonKey: cfg.anonKey };
        }
      }
    } catch (e) { /* 壞 JSON 用預設 */ }
    return { url: DEFAULT_CONFIG.url, anonKey: DEFAULT_CONFIG.anonKey };
  }

  /** 設定檢查：回傳 { ok, message }；secret key 一律拒絕 */
  function checkConfig(config) {
    if (!isPlainObject(config) || !config.url || !config.anonKey) {
      return { ok: false, message: '缺少 Supabase URL 或 publishable key 設定' };
    }
    if (String(config.anonKey).indexOf('sb_secret_') === 0) {
      return { ok: false, message: '安全錯誤：不可使用 sb_secret_ 開頭的 key，請換回 publishable key 並輪替該 secret' };
    }
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(String(config.url))) {
      return { ok: false, message: 'Supabase URL 格式不正確，需 https://xxxx.supabase.co' };
    }
    return { ok: true, message: '設定格式正常' };
  }

  /** key 遮罩顯示：只露前 12 字元，絕不顯示完整 key / token */
  function maskKey(key) {
    var s = String(key == null ? '' : key);
    if (!s) return '（無）';
    return s.slice(0, 12) + '…（已遮罩）';
  }

  function buildWsUrl(config) {
    var host = String(config.url).replace(/^https?:\/\//, '').replace(/\/+$/, '');
    return 'wss://' + host + '/realtime/v1/websocket?apikey=' +
      encodeURIComponent(config.anonKey) + '&vsn=1.0.0';
  }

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

  /**
   * 判讀 phx_reply：只認 join 的 ref，心跳等其他回覆回 null（不誤判）。
   * 回傳 'ok' | 'error' | null
   */
  function classifyJoinReply(msg, joinRef) {
    if (!isPlainObject(msg) || msg.event !== 'phx_reply') return null;
    if (joinRef != null && msg.ref != null && String(msg.ref) !== String(joinRef)) return null;
    var status = msg.payload && msg.payload.status;
    if (status === 'ok') return 'ok';
    if (status === 'error') return 'error';
    return null;
  }

  /**
   * 狀態判讀：status 為 next-realtime.js getStatus()（可為 null），
   * sessionSt 為 sessionState() 結果。
   * 回傳 { level: 'ok'|'warn'|'error'|'idle', title, hint, showPublicationHint }
   */
  function diagnose(status, sessionSt) {
    if (sessionSt === 'none') {
      return { level: 'idle', title: '未登入待命', showPublicationHint: false,
        hint: '未登入不連線（設計行為）。請先以店用帳號登入，登入後會自動連線。' };
    }
    if (sessionSt === 'expired') {
      return { level: 'warn', title: 'Session 過期', showPublicationHint: false,
        hint: '登入已過期，請重新登入店用帳號後再測。' };
    }
    var state = (status && status.state) || 'idle';
    switch (state) {
      case 'subscribed':
        if (status && status.lastEventAt) {
          return { level: 'ok', title: '已連線', showPublicationHint: false,
            hint: '即時同步運作中。最後事件 ' + status.lastEventAt + '。' };
        }
        return { level: 'ok', title: '已連線', showPublicationHint: true,
          hint: '訂閱成功不代表 publication 已開通。請在另一裝置改一筆資料並確認已上傳；' +
            '若仍無事件，檢查 publication 是否已加入 ' + SYNC_TABLE + '。' };
      case 'refreshing':
        return { level: 'warn', title: '重新連線中', showPublicationHint: false,
          hint: '登入續期中，稍候自動連線。' };
      case 'connecting':
        return { level: 'warn', title: '連線中', showPublicationHint: false,
          hint: '正在建立 WebSocket 並加入頻道，稍候再看；長時間停在此狀態請按「測試連線」。' };
      case 'reconnecting':
        return { level: 'warn', title: '重連中', showPublicationHint: true,
          hint: '連線中斷後自動重連（指數退避）。若反覆重連，檢查網路/防火牆是否擋 WebSocket，' +
            '以及 publication 是否已開通。' };
      case 'join-error':
        return { level: 'error', title: '加入失敗（join-error）', showPublicationHint: true,
          hint: '伺服器拒絕加入頻道。最常見原因是 publication 尚未開通，其次是 token 無效。' +
            '請先重新登入，再依開通文件執行 SQL 後重測。' };
      case 'not-logged-in':
        return { level: 'idle', title: '未登入待命', showPublicationHint: false,
          hint: '請先以店用帳號登入。' };
      case 'session-expired':
        return { level: 'warn', title: 'Session 過期', showPublicationHint: false,
          hint: '請重新登入店用帳號。' };
      case 'stopped':
        return { level: 'idle', title: '已停止', showPublicationHint: false,
          hint: '即時同步已停止（stop()）。重新整理頁面或呼叫 start() 可再啟動。' };
      case 'error':
        return { level: 'error', title: '錯誤', showPublicationHint: false,
          hint: (status && status.message) || '未知錯誤，請按「測試連線」看卡在哪一關。' };
      default:
        return { level: 'idle', title: STATE_LABELS[state] || state, showPublicationHint: false,
          hint: '尚未開始連線。登入後應自動連線；若沒有，請按「測試連線」。' };
    }
  }

  /** 狀態純文字（面板與測試共用；不含 token / 完整 key） */
  function renderStatusText(status, sessionSt, config) {
    var d = diagnose(status, sessionSt);
    var st = status || {};
    var lines = [];
    lines.push('📡 Realtime 即時同步：' + d.title);
    lines.push('判讀：' + d.hint);
    lines.push('最後事件：' + (st.lastEventAt || '無'));
    lines.push('最後套用：' + (st.lastAppliedAt || '無') +
      '（套用 ' + (st.appliedCount || 0) + ' 筆，待處理 ' + (st.pendingCount || 0) + ' 筆）');
    lines.push('跳過：自身 ' + (st.skippedOwn || 0) + '／相同 ' + (st.skippedSame || 0) +
      '／舊事件 ' + (st.skippedStale || 0) + '／本機未上傳 ' + (st.skippedDirty || 0) +
      '／DELETE ' + (st.skippedDelete || 0));
    if (st.reconnectAttempt) lines.push('重連次數：' + st.reconnectAttempt);
    if (config) {
      lines.push('專案：' + config.url + '（key ' + maskKey(config.anonKey) + '）');
    }
    if (d.showPublicationHint) lines.push('⚠️ ' + PUBLICATION_HINT);
    return lines.join('\n');
  }

  /** 讀既有 realtime instance 狀態；沒有就回 null（不自行建立連線） */
  function readRealtimeStatus(rootObj) {
    var r = rootObj || (typeof globalThis !== 'undefined' ? globalThis : null);
    try {
      var inst = r && r.TwBookPosRealtime && r.TwBookPosRealtime._instance;
      if (inst && typeof inst.getStatus === 'function') return inst.getStatus();
    } catch (e) { /* ignore */ }
    return null;
  }

  /* ── 連線測試工具 ───────────────────────────────────────── */

  /**
   * testConnection(options) -> Promise<{
   *   ok, stage, message, hint, sessionState, elapsedMs, checks: [{name, ok, message}]
   * }>
   * stage: 'session' | 'config' | 'websocket' | 'join' | 'subscribed' | 'timeout'
   * options: { storage（必填）, WebSocketImpl, timeoutMs=8000（clamp 1000–30000）,
   *            now, setTimeoutImpl, clearTimeoutImpl }
   * 未登入/過期/設定錯誤：不建立 WebSocket。測完（成功或失敗）一律關 socket。
   * 結果不含 access_token / 完整 key。
   */
  function testConnection(options) {
    var opts = options || {};
    var storage = opts.storage;
    var now = opts.now || function () { return Date.now(); };
    var _setTimeout = opts.setTimeoutImpl || setTimeout;
    var _clearTimeout = opts.clearTimeoutImpl || clearTimeout;
    var timeoutMs = opts.timeoutMs != null ? Number(opts.timeoutMs) : 8000;
    if (!isFinite(timeoutMs)) timeoutMs = 8000;
    timeoutMs = Math.max(1000, Math.min(30000, timeoutMs));
    var startedAt = now();
    var checks = [];

    function result(ok, stage, message, hint, sessionSt) {
      return {
        ok: ok, stage: stage, message: message, hint: hint || '',
        sessionState: sessionSt || null,
        elapsedMs: Math.max(0, now() - startedAt),
        checks: checks
      };
    }

    if (!storage) {
      checks.push({ name: 'storage', ok: false, message: '缺少 storage' });
      return Promise.resolve(result(false, 'session', '缺少 storage，無法檢查登入狀態', '', null));
    }

    // 1) session 檢查（未登入不連）
    var session = loadSession(storage);
    var sessionSt = sessionState(session, Math.floor(now() / 1000));
    if (sessionSt === 'none') {
      checks.push({ name: 'session', ok: false, message: '未登入' });
      return Promise.resolve(result(false, 'session',
        '未登入，未建立連線（設計行為）', '請先以店用帳號登入後再測。', sessionSt));
    }
    if (sessionSt === 'expired') {
      checks.push({ name: 'session', ok: false, message: 'Session 已過期' });
      return Promise.resolve(result(false, 'session',
        'Session 已過期，未建立連線', '請重新登入店用帳號後再測。', sessionSt));
    }
    checks.push({ name: 'session', ok: true, message: '已登入且 session 有效' });

    // 2) 設定檢查（secret 拒絕）
    var config = getConfig(storage);
    var cfgCheck = checkConfig(config);
    checks.push({ name: 'config', ok: cfgCheck.ok, message: cfgCheck.message });
    if (!cfgCheck.ok) {
      return Promise.resolve(result(false, 'config', cfgCheck.message,
        '修正連線設定後再測；前端只能放 publishable key。', sessionSt));
    }

    // 3) WebSocket + join
    var WebSocketImpl = opts.WebSocketImpl ||
      (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!WebSocketImpl) {
      checks.push({ name: 'websocket', ok: false, message: 'WebSocket 不可用' });
      return Promise.resolve(result(false, 'websocket', '此環境沒有 WebSocket，無法測試',
        '請在瀏覽器中執行測試。', sessionSt));
    }

    return new Promise(function (resolve) {
      var settled = false;
      var ws = null;
      var joinRef = 'test-1';
      var stage = 'websocket';

      var timer = _setTimeout(function () {
        finish(false, 'timeout',
          '逾時（' + timeoutMs + 'ms）：卡在「' + (stage === 'join' ? '等待加入回覆' : '建立 WebSocket 連線') + '」',
          '逾時多為網路慢、防火牆擋 WebSocket 或服務無回應，不直接代表 publication 未開通。' +
          '換網路重試；若連線成功但 join 一直無回覆，再查 publication 與 token。');
      }, timeoutMs);

      function finish(ok, stg, message, hint) {
        if (settled) return;
        settled = true;
        _clearTimeout(timer);
        if (ws) {
          ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
          try { ws.close(); } catch (e) { /* ignore */ }
          ws = null;
        }
        resolve(result(ok, stg, message, hint, sessionSt));
      }

      try {
        ws = new WebSocketImpl(buildWsUrl(config));
      } catch (e) {
        checks.push({ name: 'websocket', ok: false, message: '建立失敗：' + (e.message || e) });
        finish(false, 'websocket', 'WebSocket 建立失敗：' + (e.message || e),
          '檢查專案 URL 與網路。');
        return;
      }

      ws.onopen = function () {
        checks.push({ name: 'websocket', ok: true, message: 'WebSocket 已連線' });
        stage = 'join';
        try {
          ws.send(JSON.stringify(buildJoinMessage(session.access_token, joinRef)));
        } catch (e) {
          checks.push({ name: 'join', ok: false, message: '送出 phx_join 失敗：' + (e.message || e) });
          finish(false, 'join', '送出加入訊息失敗：' + (e.message || e), '請重試；持續失敗請重新登入。');
        }
      };

      ws.onmessage = function (evt) {
        var msg;
        try { msg = JSON.parse(evt && evt.data); } catch (e) { return; }
        var verdict = classifyJoinReply(msg, joinRef);
        if (verdict === 'ok') {
          checks.push({ name: 'join', ok: true, message: 'phx_join 成功（已訂閱）' });
          finish(true, 'subscribed', '連線測試通過：已訂閱 ' + SYNC_TABLE + ' 即時事件',
            '訂閱成功不代表 publication 已開通；請再做雙裝置實測（另一裝置改資料、本機收到事件），' +
            '步驟見 docs/REALTIME-SETUP.md。');
        } else if (verdict === 'error') {
          checks.push({ name: 'join', ok: false, message: 'phx_join 被拒（join-error）' });
          finish(false, 'join', '加入頻道失敗（join-error）', PUBLICATION_HINT);
        }
        // 其他訊息（心跳回覆等）忽略，繼續等 join 回覆或逾時
      };

      ws.onerror = function () {
        // 瀏覽器 onerror 後通常跟著 onclose；以 onclose 為準，避免重複結案。
        // 若只有 onerror 沒有 onclose，逾時會結案。
      };

      ws.onclose = function () {
        checks.push({ name: stage, ok: false, message: '連線在完成前關閉' });
        finish(false, stage,
          stage === 'join' ? '加入頻道前連線被關閉' : 'WebSocket 連線被關閉',
          '檢查網路與專案狀態；若反覆發生，確認 publication 已開通且 token 有效後重測。');
      };
    });
  }

  /* ── 狀態面板 UI ────────────────────────────────────────── */

  /**
   * mountRealtimeStatusPanel(options) -> { refresh, destroy, panel } | null
   * options: { storage（必填，預設 localStorage）, document, root,
   *            getStatus（預設讀 TwBookPosRealtime._instance）, testConnectionImpl }
   * 面板只用 textContent 呈現（無 innerHTML 注入風險），不顯示 token/完整 key。
   */
  function mountRealtimeStatusPanel(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var storage = opts.storage ||
      (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!doc || !doc.body || !storage) return null;
    if (doc.getElementById && doc.getElementById('rtStatusPanel')) return null;

    var getStatus = opts.getStatus || function () { return readRealtimeStatus(opts.root); };
    var runTest = opts.testConnectionImpl || testConnection;

    function el(tag, id, text, css) {
      var e = doc.createElement(tag);
      if (id) e.id = id;
      if (text != null) e.textContent = text;
      if (css) e.style.cssText = css;
      return e;
    }

    var panel = el('div', 'rtStatusPanel', null,
      'position:fixed;bottom:12px;left:12px;width:300px;max-width:92vw;max-height:90vh;overflow:auto;' +
      'z-index:9997;background:#fff;border:1px solid #e1e1e1;box-shadow:0 4px 12px rgba(0,0,0,.15);' +
      'font-family:system-ui,sans-serif;color:#333;');
    var title = el('button', 'rtStatusToggle', '📡 Realtime 狀態', 
      'width:100%;padding:8px 12px;background:#f8f8f8;border:none;border-bottom:1px solid #e1e1e1;' +
      'color:#555;font-size:13px;font-weight:600;text-align:left;cursor:pointer;');
    var content = el('div', 'rtStatusContent', null, 'padding:12px;display:none;');
    var body = el('div', 'rtStatusBody', '',
      'font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;');
    var testBtn = el('button', 'rtStatusTest', '測試連線',
      'width:100%;padding:6px;margin-top:8px;border-radius:4px;font-size:13px;cursor:pointer;' +
      'background:#1890ff;color:#fff;border:none;');
    var sqlLabel = el('div', null, '開通 SQL（Supabase Dashboard → SQL Editor 執行）：',
      'font-size:12px;margin-top:10px;');
    var sqlPre = el('pre', 'rtStatusSql', REALTIME_SQL + '\n-- 檢查：\n' + CHECK_SQL,
      'font-size:11px;background:#f5f5f5;padding:8px;border-radius:4px;white-space:pre-wrap;' +
      'word-break:break-all;margin:4px 0;');
    var testOut = el('div', 'rtStatusTestOut', '',
      'margin-top:8px;font-size:12px;white-space:pre-wrap;word-break:break-word;');

    [body, testBtn, sqlLabel, sqlPre, testOut].forEach(function (e) { content.appendChild(e); });
    panel.appendChild(title);
    panel.appendChild(content);
    doc.body.appendChild(panel);

    function refresh() {
      var session = loadSession(storage);
      var sessionSt = sessionState(session);
      var status = null;
      try { status = getStatus(); } catch (e) { status = null; }
      var config = getConfig(storage);
      body.textContent = renderStatusText(status, sessionSt, config);
      var d = diagnose(status, sessionSt);
      title.textContent = '📡 Realtime 狀態：' + d.title;
      return d;
    }

    title.onclick = function () {
      var open = content.style.display === 'none';
      content.style.display = open ? 'block' : 'none';
      if (open) refresh();
    };

    testBtn.onclick = function () {
      testBtn.disabled = true;
      testOut.textContent = '測試中…（未登入不會建立連線）';
      Promise.resolve(runTest({ storage: storage })).then(function (r) {
        testOut.textContent = (r.ok ? '✅ ' : '❌ ') + r.message +
          (r.hint ? '\n' + r.hint : '') +
          '\n（stage: ' + r.stage + '，耗時 ' + r.elapsedMs + 'ms）';
      }).catch(function (e) {
        testOut.textContent = '❌ 測試例外：' + (e && e.message || e);
      }).then(function () {
        testBtn.disabled = false;
        refresh();
      });
    };

    refresh();

    /* 第4階修復：左欄狀態條與膠囊同源輪詢（膠囊靠 onStatus 即時更新，
       本面板原只在掛載/展開/測試後 refresh，連線成功後標題停在連線中）。
       pollMs 預設 2000，0 關閉；setIntervalImpl/clearIntervalImpl 可注入測試；
       分頁隱藏時跳過（document.hidden），回前景下一輪即補。 */
    var pollMs = opts.pollMs != null ? Number(opts.pollMs) : 2000;
    var _setInterval = opts.setIntervalImpl ||
      (typeof setInterval !== 'undefined' ? setInterval : null);
    var _clearInterval = opts.clearIntervalImpl ||
      (typeof clearInterval !== 'undefined' ? clearInterval : null);
    var pollTimer = null;
    if (_setInterval && isFinite(pollMs) && pollMs > 0) {
      pollTimer = _setInterval(function () {
        if (doc.hidden) return;
        try { refresh(); } catch (e) { /* 輪詢失敗不中斷面板 */ }
      }, Math.max(500, pollMs));
    }

    return {
      panel: panel,
      refresh: refresh,
      destroy: function () {
        if (pollTimer != null && _clearInterval) _clearInterval(pollTimer);
        pollTimer = null;
        if (panel.parentNode) panel.parentNode.removeChild(panel);
      }
    };
  }

  return {
    SYNC_TABLE: SYNC_TABLE,
    SESSION_KEY: SESSION_KEY,
    CONFIG_KEY: CONFIG_KEY,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    REALTIME_SQL: REALTIME_SQL,
    CHECK_SQL: CHECK_SQL,
    PUBLICATION_HINT: PUBLICATION_HINT,
    STATE_LABELS: STATE_LABELS,
    loadSession: loadSession,
    sessionState: sessionState,
    getConfig: getConfig,
    checkConfig: checkConfig,
    maskKey: maskKey,
    buildWsUrl: buildWsUrl,
    buildJoinMessage: buildJoinMessage,
    classifyJoinReply: classifyJoinReply,
    diagnose: diagnose,
    renderStatusText: renderStatusText,
    readRealtimeStatus: readRealtimeStatus,
    testConnection: testConnection,
    mountRealtimeStatusPanel: mountRealtimeStatusPanel
  };
});

/* ── Node 自測（mock WebSocket，不連真 Supabase）───────────── */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  (async function () {
    var assert = require('assert');
    var mod = module.exports;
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
    var NOW = 1700000000000;
    function loggedInStorage() {
      var st = mem();
      st.setItem(mod.SESSION_KEY, JSON.stringify({
        access_token: 'TOKEN_SHOULD_NOT_LEAK', expires_at: Math.floor(NOW / 1000) + 3600,
        user: { id: 'u1', email: 'shop@example.com' }
      }));
      return st;
    }
    function mockWsClass(behavior, created) {
      function MockWS(url) {
        this.url = url; this.readyState = 0; this._sent = [];
        this.onopen = this.onmessage = this.onclose = this.onerror = null;
        created.push(this);
        var self = this;
        if (behavior === 'join-ok' || behavior === 'join-error' || behavior === 'silent-join') {
          queueMicrotask(function () {
            self.readyState = 1;
            if (self.onopen) self.onopen();
            if (behavior !== 'silent-join') {
              queueMicrotask(function () {
                if (self.onmessage) self.onmessage({ data: JSON.stringify({
                  event: 'phx_reply', ref: 'test-1',
                  payload: { status: behavior === 'join-ok' ? 'ok' : 'error', response: {} }
                }) });
              });
            }
          });
        } else if (behavior === 'close-early') {
          queueMicrotask(function () { if (self.onclose) self.onclose(); });
        }
        // 'silent'：什麼都不做，等逾時
      }
      MockWS.prototype.send = function (d) { this._sent.push(d); };
      MockWS.prototype.close = function () { this.readyState = 3; this.closed = true; };
      return MockWS;
    }

    // 1 純函數：session / config / mask / join 判讀
    assert.strictEqual(mod.sessionState(null, 1000), 'none');
    assert.strictEqual(mod.sessionState({ access_token: 'x' }, 1000), 'expired');
    assert.strictEqual(mod.sessionState({ access_token: 'x', expires_at: 4600 }, 1000), 'valid');
    assert.strictEqual(mod.checkConfig({ url: mod.DEFAULT_CONFIG.url, anonKey: 'sb_' + 'secret_x' }).ok, false);
    assert.strictEqual(mod.checkConfig(mod.DEFAULT_CONFIG).ok, true);
    assert.ok(mod.maskKey(mod.DEFAULT_CONFIG.anonKey).indexOf(mod.DEFAULT_CONFIG.anonKey) === -1);
    assert.strictEqual(mod.classifyJoinReply({ event: 'phx_reply', ref: '9', payload: { status: 'ok' } }, 'test-1'), null);
    assert.strictEqual(mod.classifyJoinReply({ event: 'phx_reply', ref: 'test-1', payload: { status: 'ok' } }, 'test-1'), 'ok');
    assert.strictEqual(mod.classifyJoinReply({ event: 'phx_reply', ref: 'test-1', payload: { status: 'error' } }, 'test-1'), 'error');
    pass('session/config 檢查、key 遮罩、join 回覆判讀（心跳 ref 不誤判）');

    // 2 diagnose：各狀態 + publication 提示
    assert.strictEqual(mod.diagnose(null, 'none').level, 'idle');
    assert.strictEqual(mod.diagnose({ state: 'join-error' }, 'valid').showPublicationHint, true);
    assert.strictEqual(mod.diagnose({ state: 'subscribed', lastEventAt: null }, 'valid').showPublicationHint, true);
    assert.strictEqual(mod.diagnose({ state: 'subscribed', lastEventAt: '2026-12-18T00:00:00Z' }, 'valid').level, 'ok');
    assert.strictEqual(mod.diagnose({ state: 'subscribed', lastEventAt: '2026-12-18T00:00:00Z' }, 'valid').showPublicationHint, false);
    var text = mod.renderStatusText(
      { state: 'join-error', lastEventAt: null, appliedCount: 2, skippedOwn: 1 },
      'valid', mod.DEFAULT_CONFIG);
    assert.ok(text.indexOf('alter publication supabase_realtime add table public.tw_book_pos_sync;') > -1);
    assert.ok(text.indexOf(mod.DEFAULT_CONFIG.anonKey) === -1, '面板文字不得含完整 key');
    pass('diagnose 判讀與 publication 未開通提示、面板文字不洩 key');

    // 3 未登入 / 過期：不建 WebSocket
    var created1 = [];
    var r1 = await mod.testConnection({ storage: mem(), WebSocketImpl: mockWsClass('join-ok', created1), now: function () { return NOW; } });
    assert.strictEqual(r1.ok, false); assert.strictEqual(r1.stage, 'session');
    assert.strictEqual(created1.length, 0);
    var stExp = mem();
    stExp.setItem(mod.SESSION_KEY, JSON.stringify({ access_token: 't', expires_at: Math.floor(NOW / 1000) - 10 }));
    var r2 = await mod.testConnection({ storage: stExp, WebSocketImpl: mockWsClass('join-ok', created1), now: function () { return NOW; } });
    assert.strictEqual(r2.stage, 'session'); assert.strictEqual(created1.length, 0);
    pass('未登入/過期不建立連線');

    // 4 secret 設定拒絕：不建 WebSocket
    var stSecret = loggedInStorage();
    stSecret.setItem(mod.CONFIG_KEY, JSON.stringify({ url: mod.DEFAULT_CONFIG.url, anonKey: 'sb_' + 'secret_x' }));
    var r3 = await mod.testConnection({ storage: stSecret, WebSocketImpl: mockWsClass('join-ok', created1), now: function () { return NOW; } });
    assert.strictEqual(r3.stage, 'config'); assert.strictEqual(created1.length, 0);
    pass('sb_secret_ 設定拒絕測試且不連線');

    // 5 join 成功
    var created2 = [];
    var r4 = await mod.testConnection({ storage: loggedInStorage(), WebSocketImpl: mockWsClass('join-ok', created2), now: function () { return NOW; } });
    assert.strictEqual(r4.ok, true); assert.strictEqual(r4.stage, 'subscribed');
    assert.strictEqual(created2.length, 1);
    assert.strictEqual(created2[0].closed, true, '測完應關 socket');
    var joinSent = JSON.parse(created2[0]._sent[0]);
    assert.strictEqual(joinSent.event, 'phx_join');
    assert.strictEqual(joinSent.payload.config.postgres_changes[0].table, 'tw_book_pos_sync');
    assert.ok(JSON.stringify(r4).indexOf('TOKEN_SHOULD_NOT_LEAK') === -1, '結果不得含 token');
    assert.ok(r4.hint.indexOf('不代表 publication 已開通') > -1);
    pass('join 成功 → subscribed、測完關 socket、結果不含 token');

    // 6 join-error → publication 提示
    var created3 = [];
    var r5 = await mod.testConnection({ storage: loggedInStorage(), WebSocketImpl: mockWsClass('join-error', created3), now: function () { return NOW; } });
    assert.strictEqual(r5.ok, false); assert.strictEqual(r5.stage, 'join');
    assert.ok(r5.hint.indexOf('alter publication') > -1);
    assert.strictEqual(created3[0].closed, true);
    pass('join-error 判讀與 publication 提示');

    // 7 逾時（mock timer 手動觸發）：連線階段與 join 階段
    function fakeTimers() {
      var timers = [];
      return {
        timers: timers,
        setTimeoutImpl: function (fn, ms) { var t = { fn: fn, ms: ms }; timers.push(t); return t; },
        clearTimeoutImpl: function (t) { if (t) t.fn = null; }
      };
    }
    var ft1 = fakeTimers(); var created4 = [];
    var pTimeout = mod.testConnection({
      storage: loggedInStorage(), WebSocketImpl: mockWsClass('silent', created4),
      timeoutMs: 5000, now: function () { return NOW; },
      setTimeoutImpl: ft1.setTimeoutImpl, clearTimeoutImpl: ft1.clearTimeoutImpl
    });
    assert.strictEqual(ft1.timers[0].ms, 5000);
    ft1.timers[0].fn();
    var r6 = await pTimeout;
    assert.strictEqual(r6.ok, false); assert.strictEqual(r6.stage, 'timeout');
    assert.ok(r6.message.indexOf('建立 WebSocket 連線') > -1);
    assert.strictEqual(created4[0].closed, true);
    // timeoutMs clamp
    var ft2 = fakeTimers();
    var pClamp = mod.testConnection({
      storage: loggedInStorage(), WebSocketImpl: mockWsClass('silent', []),
      timeoutMs: 999999, now: function () { return NOW; },
      setTimeoutImpl: ft2.setTimeoutImpl, clearTimeoutImpl: ft2.clearTimeoutImpl
    });
    assert.strictEqual(ft2.timers[0].ms, 30000);
    ft2.timers[0].fn(); await pClamp;
    pass('逾時處理（階段判讀、關 socket、timeoutMs clamp 1–30 秒）');

    // 8 連線提早關閉
    var r7 = await mod.testConnection({ storage: loggedInStorage(), WebSocketImpl: mockWsClass('close-early', []), now: function () { return NOW; } });
    assert.strictEqual(r7.ok, false); assert.strictEqual(r7.stage, 'websocket');
    pass('連線提早關閉判讀');

    // 9 面板 mount（fake DOM）：顯示狀態、不洩 token、測試按鈕可跑
    function fakeEl(tag) {
      return {
        tagName: tag, id: '', textContent: '', style: {}, children: [], parentNode: null,
        appendChild: function (c) { c.parentNode = this; this.children.push(c); return c; },
        removeChild: function (c) { this.children = this.children.filter(function (x) { return x !== c; }); }
      };
    }
    var byId = {};
    var fakeDoc = {
      body: fakeEl('body'),
      createElement: function (tag) { return fakeEl(tag); },
      getElementById: function (id) { return byId[id] || null; }
    };
    // mount 內以 id 建元素但 fake DOM 不自動註冊；改查 panel 子樹
    var panelStorage = mem();
    panelStorage.setItem(mod.SESSION_KEY, JSON.stringify({
      access_token: 'TOKEN_SHOULD_NOT_LEAK',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'u1', email: 'shop@example.com' }
    }));
    var mounted = mod.mountRealtimeStatusPanel({
      document: fakeDoc, storage: panelStorage,
      getStatus: function () { return { state: 'subscribed', lastEventAt: null, appliedCount: 3 }; },
      testConnectionImpl: function () {
        return Promise.resolve({ ok: true, stage: 'subscribed', message: '連線測試通過', hint: '', elapsedMs: 12 });
      }
    });
    assert.ok(mounted && mounted.panel);
    var allText = JSON.stringify(mounted.panel, function (k, v) { return k === 'parentNode' ? undefined : v; });
    assert.ok(allText.indexOf('Realtime 狀態：已連線') > -1);
    assert.ok(allText.indexOf('alter publication') > -1);
    assert.ok(allText.indexOf('TOKEN_SHOULD_NOT_LEAK') === -1);
    mounted.destroy();
    assert.strictEqual(fakeDoc.body.children.length, 0);
    pass('狀態面板 mount/判讀/SQL 顯示/不洩 token/destroy');

    // 10 輪詢：狀態 connecting→subscribed，左欄標題跟上膠囊；destroy 清 timer；hidden 跳過
    var fakeDoc2 = { body: fakeEl('body'), hidden: false,
      createElement: function (tag) { return fakeEl(tag); },
      getElementById: function () { return null; } };
    var curState = 'connecting', timers = [], cleared = [];
    var mounted2 = mod.mountRealtimeStatusPanel({
      document: fakeDoc2, storage: panelStorage,
      getStatus: function () { return { state: curState, lastEventAt: null }; },
      setIntervalImpl: function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; },
      clearIntervalImpl: function (id) { cleared.push(id); }
    });
    assert.strictEqual(timers.length, 1); assert.strictEqual(timers[0].ms, 2000);
    var titleOf = function (m) { return m.panel.children[0].textContent; };
    assert.ok(titleOf(mounted2).indexOf('連線中') > -1, titleOf(mounted2));
    curState = 'subscribed'; timers[0].fn();
    assert.strictEqual(titleOf(mounted2), '📡 Realtime 狀態：已連線');
    curState = 'reconnecting'; fakeDoc2.hidden = true; timers[0].fn();
    assert.strictEqual(titleOf(mounted2), '📡 Realtime 狀態：已連線', 'hidden 跳過');
    fakeDoc2.hidden = false; timers[0].fn();
    assert.ok(titleOf(mounted2).indexOf('重連中') > -1, '斷線如實顯示');
    mounted2.destroy(); assert.deepStrictEqual(cleared, [1], 'destroy 清 timer');
    pass('輪詢同步標題（連線中→已連線→重連中）、hidden 跳過、destroy 清 timer');

    console.log('ALL PASS (' + n + ')');
  })().catch(function (e) { console.error('SELF-TEST FAILED:', e); process.exit(1); });
}
