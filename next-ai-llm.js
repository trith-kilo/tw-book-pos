'use strict';
/**
 * 知識達文化圖書銷售系統 - AI 客服 LLM 前端模組（Edge Function 版）
 *
 * 用途：已登入店用帳號且已設定 Edge Function URL 時，呼叫
 * supabase/functions/ai-chat（伺服器端代理 free LLM）；未登入、未設定、
 * 逾時、429 或任何失敗時，自動 fallback 本機規則版 next-ai.js 的
 * TwBookAI.reply(message, context) 介面回答。
 *
 * 安全原則：
 * - 前端絕不收、不存、不傳 LLM API key；key 只存在 Edge Function secret。
 *   本模組的設定只存 { functionUrl, enabled }，sanitize 會剔除任何
 *   apiKey / token / secret 類欄位，就算有人塞進來也不會被保存或送出。
 * - 只送精簡推薦清單（最多 8 本的書名／分類）給後端，不送完整書目、
 *   銷售紀錄或客戶資料。
 * - 帶的是 Supabase session access token（登入憑證），不是 LLM key。
 *
 * 誠實限制：Edge Function 未部署或 secret 未設定前，本模組一律走本機規則，
 * 不會真正呼叫 LLM；free 模型 429 時也會 fallback，不會卡住客服。
 *
 * 作者：🦁OP獅團（三多利子任務直接撰寫；主力 ~z-ai/glm-latest:free 於
 * 2026-12-18 派工回 HTTP 429，改派 nvidia/nemotron-3.5-super-vl:free
 * 實質題目回空 content（helper max_tokens 256 被 reasoning 吃完），
 * 依指示自己寫並註明；custom.openrouter，只用 free 模型）
 */
(function () {
  var CONFIG_KEY = 'twBookPosAiLlmConfigV1';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';
  var DEFAULT_TIMEOUT_MS = 25000;
  var GENERIC_FALLBACK_TEXT =
    '您可以詢問運費、退換貨、客訂預訂、發票、營業時間，或直接查書／詢問推薦。售價與庫存以門市／系統當期公告為準。';

  var localAI = null;
  if (typeof window !== 'undefined' && window.TwBookAI) {
    localAI = window.TwBookAI;
  } else if (typeof require !== 'undefined') {
    try { localAI = require('./next-ai.js'); } catch (e) { localAI = null; }
  }

  function _isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /** 只保留 functionUrl / enabled；任何 key/token 欄位一律剔除。 */
  function sanitizeConfig(raw) {
    var out = { functionUrl: '', enabled: true };
    if (!_isObject(raw)) return out;
    if (typeof raw.functionUrl === 'string') {
      var url = raw.functionUrl.trim();
      // 只接受 https 的 Edge Function URL，避免把 session token 送去不明主機
      if (/^https:\/\/[^\s]+\/functions\/v1\/ai-chat\/?$/.test(url)) {
        out.functionUrl = url.replace(/\/$/, '');
      }
    }
    if (raw.enabled === false) out.enabled = false;
    return out;
  }

  function loadConfig(storage) {
    try {
      var raw = storage && storage.getItem ? storage.getItem(CONFIG_KEY) : null;
      return sanitizeConfig(raw ? JSON.parse(raw) : null);
    } catch (e) {
      return sanitizeConfig(null);
    }
  }

  function saveConfig(storage, config) {
    var clean = sanitizeConfig(config);
    if (storage && storage.setItem) {
      storage.setItem(CONFIG_KEY, JSON.stringify(clean));
    }
    return clean;
  }

  /** 讀 Supabase session；過期或格式錯誤回 null（視同未登入）。 */
  function getSession(storage, nowSec) {
    try {
      var raw = storage && storage.getItem ? storage.getItem(SESSION_KEY) : null;
      if (!raw) return null;
      var session = JSON.parse(raw);
      if (!_isObject(session) || !session.access_token) return null;
      var now = typeof nowSec === 'number' ? nowSec : Math.floor(Date.now() / 1000);
      if (typeof session.expires_at === 'number' && session.expires_at <= now) return null;
      return session;
    } catch (e) {
      return null;
    }
  }

  /** 本機規則回答（next-ai.js 介面）；本機模組缺席時回通用文字。 */
  function localReply(message, context, ai) {
    var engine = ai || localAI;
    if (engine && typeof engine.reply === 'function') {
      var r = engine.reply(message, context || {});
      return {
        type: r.type || 'fallback',
        text: r.text || GENERIC_FALLBACK_TEXT,
        items: r.items || undefined,
      };
    }
    return { type: 'fallback', text: GENERIC_FALLBACK_TEXT };
  }

  /** 精簡推薦清單：只送書名／分類，最多 8 本。 */
  function buildRecommendations(context, ai) {
    var engine = ai || localAI;
    var ctx = _isObject(context) ? context : {};
    if (!engine || typeof engine.recommend !== 'function') return [];
    try {
      var items = engine.recommend({
        catalog: ctx.catalog || [],
        sales: ctx.sales || [],
        limit: 8,
      }) || [];
      return items.slice(0, 8).map(function (it) {
        return { title: String(it.title || ''), category: String(it.category || '') };
      }).filter(function (it) { return it.title; });
    } catch (e) {
      return [];
    }
  }

  /**
   * ask(message, opts) -> Promise<{source:'llm'|'local', type, text, items?, reason?}>
   * opts: { storage, fetchFn, localAI, context:{catalog,sales,settings},
   *         functionUrl（覆寫設定）, timeoutMs, nowSec }
   * 已登入 + 有 URL + enabled 才呼叫 Edge Function；其餘或失敗一律本機 fallback。
   */
  function ask(message, opts) {
    var o = _isObject(opts) ? opts : {};
    var storage = o.storage ||
      (typeof localStorage !== 'undefined' ? localStorage : null);
    var context = _isObject(o.context) ? o.context : {};
    var ai = o.localAI || localAI;

    function fallback(reason) {
      var r = localReply(message, context, ai);
      r.source = 'local';
      r.reason = reason;
      return r;
    }

    var config = sanitizeConfig({
      functionUrl: typeof o.functionUrl === 'string' ? o.functionUrl : loadConfig(storage).functionUrl,
      enabled: o.enabled === false ? false : loadConfig(storage).enabled,
    });
    if (!config.enabled) return Promise.resolve(fallback('disabled'));
    if (!config.functionUrl) return Promise.resolve(fallback('not_configured'));

    var session = getSession(storage, o.nowSec);
    if (!session) return Promise.resolve(fallback('not_logged_in'));

    var fetchFn = o.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) return Promise.resolve(fallback('no_fetch'));

    var timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0
      ? o.timeoutMs : DEFAULT_TIMEOUT_MS;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;

    var request = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.access_token,
      },
      body: JSON.stringify({
        message: String(message == null ? '' : message).slice(0, 1000),
        context: { recommendations: buildRecommendations(context, ai) },
      }),
    };
    if (controller) request.signal = controller.signal;

    return fetchFn(config.functionUrl, request).then(function (res) {
      if (timer) clearTimeout(timer);
      return res.json().then(function (data) {
        if (res.ok && data && data.ok === true && typeof data.text === 'string' && data.text.trim()) {
          return { source: 'llm', type: 'llm', text: data.text.trim(), model: data.model || undefined };
        }
        // 429 / 503 / 504 / fallback:true 等一律改用本機規則（有書目資料）
        var reason = data && data.error ? String(data.error) : ('http_' + res.status);
        return fallback(reason);
      }, function () {
        return fallback('bad_response');
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      var reason = err && err.name === 'AbortError' ? 'timeout' : 'network_error';
      return fallback(reason);
    });
  }

  /** 查 Edge Function 設定狀態（已登入才查）；不回傳任何 key。 */
  function checkStatus(opts) {
    var o = _isObject(opts) ? opts : {};
    var storage = o.storage ||
      (typeof localStorage !== 'undefined' ? localStorage : null);
    var config = loadConfig(storage);
    if (typeof o.functionUrl === 'string') {
      config = sanitizeConfig({ functionUrl: o.functionUrl, enabled: config.enabled });
    }
    if (!config.functionUrl) {
      return Promise.resolve({ ok: false, ready: false, reason: 'not_configured' });
    }
    var session = getSession(storage, o.nowSec);
    if (!session) {
      return Promise.resolve({ ok: false, ready: false, reason: 'not_logged_in' });
    }
    var fetchFn = o.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) return Promise.resolve({ ok: false, ready: false, reason: 'no_fetch' });
    return fetchFn(config.functionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.access_token,
      },
      body: JSON.stringify({ action: 'status' }),
    }).then(function (res) {
      return res.json().then(function (data) {
        return {
          ok: !!(res.ok && data && data.ok),
          ready: !!(data && data.ready),
          configured: (data && data.configured) || undefined,
          model: (data && data.model) || undefined,
          reason: data && data.error ? String(data.error) : undefined,
        };
      }, function () {
        return { ok: false, ready: false, reason: 'bad_response' };
      });
    }).catch(function () {
      return { ok: false, ready: false, reason: 'network_error' };
    });
  }

  var api = {
    CONFIG_KEY: CONFIG_KEY,
    SESSION_KEY: SESSION_KEY,
    sanitizeConfig: sanitizeConfig,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    getSession: getSession,
    localReply: localReply,
    buildRecommendations: buildRecommendations,
    ask: ask,
    checkStatus: checkStatus,
  };

  if (typeof window !== 'undefined') window.TwBookAILlm = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // ---- node 自測：node next-ai-llm.js ----
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    var assert = require('assert');

    function memStorage(init) {
      var mem = Object.assign({}, init || {});
      return {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        _mem: mem,
      };
    }
    var URL_OK = 'https://example.supabase.co/functions/v1/ai-chat';
    var catalog = [
      { barcode: '1001', title: '學霸筆記書-數學', category: '學霸筆記書', price: 200, stock: 10 },
      { barcode: '1003', title: '狂作題本-國文', category: '狂作題本', price: 150, stock: 20 },
    ];
    var context = { catalog: catalog, sales: [] };
    var loggedIn = memStorage({
      twBookPosSupabaseSessionV1: JSON.stringify({
        access_token: 'session-token', expires_at: 9999999999,
        user: { email: 'shop@example.com' },
      }),
    });

    // sanitize：剔除 apiKey/token、拒絕非 https / 非 ai-chat URL
    var clean = sanitizeConfig({ functionUrl: URL_OK, apiKey: 'sk-secret', token: 'x', enabled: true });
    assert.strictEqual(clean.functionUrl, URL_OK);
    assert.strictEqual('apiKey' in clean, false);
    assert.strictEqual(JSON.stringify(clean).indexOf('sk-secret'), -1);
    assert.strictEqual(sanitizeConfig({ functionUrl: 'http://evil.example/functions/v1/ai-chat' }).functionUrl, '');
    assert.strictEqual(sanitizeConfig({ functionUrl: 'https://evil.example/other' }).functionUrl, '');

    // saveConfig 不存 key
    var st = memStorage();
    saveConfig(st, { functionUrl: URL_OK, apiKey: 'sk-secret' });
    assert.strictEqual(st._mem[CONFIG_KEY].indexOf('sk-secret'), -1);

    // session 過期視同未登入
    var expired = memStorage({
      twBookPosSupabaseSessionV1: JSON.stringify({ access_token: 't', expires_at: 1000 }),
    });
    assert.strictEqual(getSession(expired, 2000), null);
    assert.ok(getSession(loggedIn, 2000));

    var fetchCalls = 0;
    function mockFetch(status, data) {
      return function (url, req) {
        fetchCalls++;
        assert.strictEqual(url, URL_OK);
        assert.strictEqual(req.headers.Authorization, 'Bearer session-token');
        var body = JSON.parse(req.body);
        assert.strictEqual(JSON.stringify(body).indexOf('sk-'), -1);
        return Promise.resolve({
          ok: status >= 200 && status < 300,
          status: status,
          json: function () { return Promise.resolve(data); },
        });
      };
    }

    (async function () {
      // 未登入：不呼叫 fetch，直接本機
      fetchCalls = 0;
      var r1 = await ask('推薦暢銷書', {
        storage: memStorage(), functionUrl: URL_OK, context: context,
        fetchFn: mockFetch(200, { ok: true, text: 'LLM 回答' }),
      });
      assert.strictEqual(fetchCalls, 0);
      assert.strictEqual(r1.source, 'local');
      assert.strictEqual(r1.reason, 'not_logged_in');
      assert.strictEqual(r1.type, 'recommend');

      // 未設定 URL：本機
      var r2 = await ask('運費多少', { storage: loggedIn, context: context, fetchFn: mockFetch(200, {}) });
      assert.strictEqual(r2.source, 'local');
      assert.strictEqual(r2.reason, 'not_configured');

      // 已登入 + LLM 成功
      var r3 = await ask('推薦一本書', {
        storage: loggedIn, functionUrl: URL_OK, context: context,
        fetchFn: mockFetch(200, { ok: true, source: 'llm', model: '~z-ai/glm-latest:free', text: '推薦學霸筆記書-數學。' }),
      });
      assert.strictEqual(r3.source, 'llm');
      assert.strictEqual(r3.text.indexOf('學霸筆記書-數學') !== -1, true);

      // 429：fallback 本機
      var r4 = await ask('推薦暢銷書', {
        storage: loggedIn, functionUrl: URL_OK, context: context,
        fetchFn: mockFetch(429, { ok: false, error: 'llm_rate_limited', fallback: true, text: '通用' }),
      });
      assert.strictEqual(r4.source, 'local');
      assert.strictEqual(r4.reason, 'llm_rate_limited');
      assert.strictEqual(r4.type, 'recommend');

      // 網路錯誤 / 逾時 abort：fallback 本機
      var r5 = await ask('運費多少', {
        storage: loggedIn, functionUrl: URL_OK, context: context,
        fetchFn: function () { return Promise.reject(new Error('boom')); },
      });
      assert.strictEqual(r5.source, 'local');
      assert.strictEqual(r5.reason, 'network_error');
      var abortErr = new Error('aborted'); abortErr.name = 'AbortError';
      var r6 = await ask('運費多少', {
        storage: loggedIn, functionUrl: URL_OK, context: context,
        fetchFn: function () { return Promise.reject(abortErr); },
      });
      assert.strictEqual(r6.reason, 'timeout');

      // 折扣問題本機不承諾（fallback 路徑仍守規則）
      var r7 = await ask('有沒有折扣', { storage: memStorage(), functionUrl: URL_OK, context: context });
      assert.strictEqual(r7.text.indexOf('不承諾') !== -1, true);

      // checkStatus 未登入 / 成功
      var s1 = await checkStatus({ storage: memStorage(), functionUrl: URL_OK });
      assert.strictEqual(s1.reason, 'not_logged_in');
      var s2 = await checkStatus({
        storage: loggedIn, functionUrl: URL_OK,
        fetchFn: mockFetch(200, { ok: true, ready: true, configured: { apiKey: true }, model: '~z-ai/glm-latest:free' }),
      });
      assert.strictEqual(s2.ready, true);

      console.log('next-ai-llm self-test PASS');
    })().catch(function (e) {
      console.error(e);
      process.exit(1);
    });
  }
})();
