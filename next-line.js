'use strict';

/*
 * next-line.js - 知識達文化圖書銷售系統 LINE 正式通知前端 client
 * 作者 🦁OP獅團 nvidia/nemotron-3.5-super-vl:free 代打（主力 ~z-ai/glm-latest:free 於 2026-12-18 派工回 HTTP 429 upstream rate-limited，依指示改派 super-vl:free；custom.openrouter，只用 free）
 * 誠實限制：未部署 Edge Function、未設 LINE Channel Access Token 前不會真的送出；token 絕不進前端。
 * 三多利（PM 執行 subagent）補完：模型輸出於自測段截斷，自測與標籤/防呆修補由 PM 補。
 */

const CONFIG_KEY = 'twBookPosLineConfigV1';
const SESSION_KEY = 'twBookPosSupabaseSessionV1';
const EVENTS = ['newOrder', 'lowStock', 'preorderArrived'];
const EVENT_LABELS = {
  newOrder: '新訂單',
  lowStock: '低庫存',
  preorderArrived: '客訂到貨'
};
const DEFAULT_CONFIG = {
  functionUrl: '',
  enabled: {
    newOrder: true,
    lowStock: true,
    preorderArrived: true
  }
};

function isBrowser() {
  return typeof document !== 'undefined' && typeof window !== 'undefined';
}

function getStorage(storage) {
  if (storage) return storage;
  if (isBrowser() && typeof localStorage !== 'undefined') return localStorage;
  return {
    _map: {},
    getItem: function (k) { return this._map[k] === undefined ? null : this._map[k]; },
    setItem: function (k, v) { this._map[k] = String(v); }
  };
}

function defaultConfig() {
  return { functionUrl: '', enabled: { newOrder: true, lowStock: true, preorderArrived: true } };
}

function sanitizeConfig(cfg) {
  const out = defaultConfig();
  if (!cfg || typeof cfg !== 'object') return out;

  const url = String(cfg.functionUrl || '').trim().replace(/\/+$/, '');
  out.functionUrl = url;

  const enabled = {};
  for (const e of EVENTS) {
    if (cfg.enabled && typeof cfg.enabled[e] !== 'undefined') {
      enabled[e] = Boolean(cfg.enabled[e]);
    } else {
      enabled[e] = true;
    }
  }
  out.enabled = enabled;
  return out;
}

function validateConfig(cfg) {
  const errors = [];
  const warnings = [];
  const normalized = sanitizeConfig(cfg);
  let ok = true;

  if (!normalized.functionUrl) {
    errors.push('需 LINE Channel Access Token 設在 Edge Function secret');
    ok = false;
  } else {
    let url;
    try {
      url = new URL(normalized.functionUrl);
    } catch (e) {
      errors.push('LINE 函數網址格式無效');
      ok = false;
      url = null;
    }

    if (url) {
      if (url.protocol !== 'https:') {
        errors.push('LINE 函數網址必須使用 https');
        ok = false;
      }

      const host = url.hostname;
      const isSupabase = host === 'supabase.co' || host.endsWith('.supabase.co');
      if (!isSupabase) {
        errors.push('LINE 函數網址主機必須是 *.supabase.co');
        ok = false;
      }

      if (url.pathname.indexOf('/functions/v1/') === -1) {
        errors.push('LINE 函數網址路徑必須包含 /functions/v1/');
        ok = false;
      }

      const search = url.search.toLowerCase();
      if (search.indexOf('token') !== -1 || search.indexOf('access_token') !== -1 || search.indexOf('secret') !== -1) {
        errors.push('前端網址不得包含 token/access_token/secret 參數');
        ok = false;
      }

      if (url.username || url.password) {
        errors.push('前端網址不得包含帳號密碼');
        ok = false;
      }

      if (normalized.functionUrl.indexOf('sb_secret_') !== -1) {
        errors.push('前端網址不得包含 sb_secret_');
        ok = false;
      }
    }
  }

  return { ok, errors, warnings, normalized };
}

function loadConfig(storage) {
  const st = getStorage(storage);
  let raw = null;
  try { raw = st.getItem(CONFIG_KEY); } catch (e) { raw = null; }
  if (!raw) return defaultConfig();
  try {
    return sanitizeConfig(JSON.parse(raw));
  } catch (e) {
    return defaultConfig();
  }
}

function saveConfig(storage, cfg) {
  const st = getStorage(storage);
  const validation = validateConfig(cfg);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }

  const clean = sanitizeConfig(cfg);
  try {
    st.setItem(CONFIG_KEY, JSON.stringify(clean));
    return { ok: true, normalized: clean };
  } catch (e) {
    return { ok: false, errors: ['儲存失敗：' + String(e.message || e)] };
  }
}

function formatMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function truncate(s, max) {
  s = String(s);
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

function buildMessage(event, data) {
  data = data || {};
  let text = '';

  if (event === 'newOrder') {
    const parts = [];
    if (data.orderId) parts.push('訂單編號：' + String(data.orderId));
    if (data.total !== undefined && data.total !== null) parts.push('金額：' + formatMoney(data.total) + ' 元');
    if (data.itemCount !== undefined && data.itemCount !== null) parts.push('件數：' + String(data.itemCount));
    if (data.customerName) parts.push('客戶：' + String(data.customerName));
    text = '【新訂單通知】\n' + parts.join('\n');
  } else if (event === 'lowStock') {
    const lines = [];
    if (data.items && Array.isArray(data.items)) {
      for (const it of data.items) {
        lines.push('- ' + String(it.title || '') + ' | 條碼：' + String(it.barcode || '') + ' | 庫存：' + String(it.stock || 0) + ' / 安全庫存：' + String(it.safetyStock || 0));
      }
    } else {
      lines.push('- ' + String(data.title || '') + ' | 條碼：' + String(data.barcode || '') + ' | 庫存：' + String(data.stock || 0) + ' / 安全庫存：' + String(data.safetyStock || 0));
    }
    text = '【低庫存通知】\n' + lines.join('\n');
  } else if (event === 'preorderArrived') {
    const parts = [];
    if (data.title) parts.push('書名：' + String(data.title));
    if (data.customerName) parts.push('客戶：' + String(data.customerName));
    if (data.qty !== undefined && data.qty !== null) parts.push('數量：' + String(data.qty));
    text = '【客訂到貨通知】\n' + parts.join('\n');
  } else {
    return null;
  }

  return truncate(text, 4900);
}

function shouldNotify(cfg, event) {
  if (EVENTS.indexOf(event) === -1) return false;
  const c = sanitizeConfig(cfg);
  return c.enabled[event] !== false;
}

function getSessionToken(storage) {
  const st = getStorage(storage);
  let raw = null;
  try { raw = st.getItem(SESSION_KEY); } catch (e) { return ''; }
  if (!raw) return '';
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj.access_token === 'string') return obj.access_token;
    return '';
  } catch (e) {
    return '';
  }
}

async function sendLineNotification(opts) {
  opts = opts || {};
  const config = opts.config;
  const event = opts.event;
  const data = opts.data;
  const storage = opts.storage;
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  const sessionToken = opts.sessionToken;

  const validation = validateConfig(config);
  if (!validation.ok) {
    return {
      ok: false,
      reason: 'not_configured',
      message: '需 LINE Channel Access Token 設在 Edge Function secret；請先在 Edge Function 設定 LINE Channel Access Token，本頁面不收 token。'
    };
  }

  const text = buildMessage(event, data);
  if (text === null) {
    return { ok: false, reason: 'unknown_event' };
  }

  if (!shouldNotify(config, event)) {
    return { ok: false, reason: 'disabled', skipped: true };
  }

  const token = sessionToken || getSessionToken(storage);
  if (!token) {
    return { ok: false, reason: 'not_logged_in', message: '請先登入店用帳號，再傳送 LINE 通知。' };
  }

  if (!fetchImpl) {
    return { ok: false, reason: 'network_error', message: '環境未提供 fetch。' };
  }

  const body = { event, text, data };
  const targetUrl = validation.normalized.functionUrl;

  try {
    const resp = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (resp.ok) {
      return { ok: true, status: resp.status };
    }

    let message = '';
    try {
      const ct = resp.headers && resp.headers.get ? resp.headers.get('content-type') : '';
      if (ct && ct.indexOf('application/json') !== -1) {
        const parsed = await resp.json();
        message = JSON.stringify(parsed);
      } else {
        message = await resp.text();
      }
    } catch (e) {
      message = String(resp.status);
    }

    return { ok: false, reason: 'http_error', status: resp.status, message };
  } catch (e) {
    return { ok: false, reason: 'network_error', message: String(e.message || e) };
  }
}

function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderSettingsHtml(cfg) {
  const c = sanitizeConfig(cfg);
  const urlVal = escapeHtml(c.functionUrl);
  const checkedNew = c.enabled.newOrder !== false ? 'checked' : '';
  const checkedLow = c.enabled.lowStock !== false ? 'checked' : '';
  const checkedPre = c.enabled.preorderArrived !== false ? 'checked' : '';

  return [
    '<section data-tw-line-settings="1">',
    '<h3>LINE 正式通知設定</h3>',
    '<label>Edge Function 網址</label><br>',
    '<input id="twLineFunctionUrl" type="url" value="' + urlVal + '" placeholder="https://xxxx.supabase.co/functions/v1/line-notify"><br>',
    '<label><input type="checkbox" data-event="newOrder" ' + checkedNew + '> ' + escapeHtml(EVENT_LABELS.newOrder) + '</label> ',
    '<label><input type="checkbox" data-event="lowStock" ' + checkedLow + '> ' + escapeHtml(EVENT_LABELS.lowStock) + '</label> ',
    '<label><input type="checkbox" data-event="preorderArrived" ' + checkedPre + '> ' + escapeHtml(EVENT_LABELS.preorderArrived) + '</label><br>',
    '<button id="twLineSave">儲存設定</button> ',
    '<button id="twLineTest">測試新訂單通知</button>',
    '<div id="twLineStatus" style="margin-top:8px;color:#555;"></div>',
    '<p style="font-size:12px;color:#888;">需 LINE Channel Access Token 設在 Edge Function secret；token 絕不進前端，本頁不收 token。</p>',
    '</section>'
  ].join('');
}

function mount(target) {
  if (!isBrowser()) return false;

  let el = null;
  if (target) {
    if (typeof target === 'string') {
      el = document.querySelector(target);
    } else if (target && target.nodeType) {
      el = target;
    }
  }

  if (!el) {
    el = document.querySelector('#twLineSettings') || document.querySelector('[data-tw-line-settings]');
  }

  if (!el) {
    el = document.createElement('section');
    el.id = 'twLineSettings';
    el.setAttribute('data-tw-line-settings', '1');
    document.body.appendChild(el);
  }

  if (el.getAttribute('data-tw-line-mounted') === '1') return el;
  el.setAttribute('data-tw-line-mounted', '1');

  el.innerHTML = renderSettingsHtml(loadConfig());

  const status = el.querySelector('#twLineStatus');
  const saveBtn = el.querySelector('#twLineSave');
  const testBtn = el.querySelector('#twLineTest');
  const urlInput = el.querySelector('#twLineFunctionUrl');

  function showStatus(msg, type) {
    if (!status) return;
    status.textContent = msg;
    status.style.color = type === 'error' ? '#c00' : type === 'ok' ? '#080' : '#555';
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      const cfg = {
        functionUrl: urlInput ? urlInput.value : '',
        enabled: {}
      };
      const boxes = el.querySelectorAll('input[data-event]');
      for (const b of boxes) {
        cfg.enabled[b.getAttribute('data-event')] = b.checked;
      }
      const res = saveConfig(null, cfg);
      if (res.ok) {
        showStatus('設定已儲存（不含 token）。', 'ok');
      } else {
        showStatus('儲存失敗：' + (res.errors && res.errors.join('，')), 'error');
      }
    });
  }

  if (testBtn) {
    testBtn.addEventListener('click', async function () {
      const cfg = { functionUrl: urlInput ? urlInput.value : '', enabled: {} };
      const boxes = el.querySelectorAll('input[data-event]');
      for (const b of boxes) cfg.enabled[b.getAttribute('data-event')] = b.checked;
      const v = validateConfig(cfg);
      if (!v.ok) {
        showStatus(v.errors.join('，'), 'error');
        return;
      }

      const token = getSessionToken(null);
      if (!token) {
        showStatus('請先登入店用帳號。', 'error');
        return;
      }

      const res = await sendLineNotification({
        config: cfg,
        event: 'newOrder',
        data: { orderId: 'TEST-0001', total: 1200, itemCount: 2, customerName: '測試顧客' },
        storage: null,
        sessionToken: token
      });

      if (res.ok) {
        showStatus('測試通知已送出，HTTP ' + res.status, 'ok');
      } else {
        showStatus('測試失敗：' + (res.message || res.reason), 'error');
      }
    });
  }

  return el;
}

function autoBoot() {
  if (!isBrowser()) return;
  const run = function () { mount(); };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
}

const api = {
  CONFIG_KEY: CONFIG_KEY,
  SESSION_KEY: SESSION_KEY,
  EVENTS: EVENTS,
  EVENT_LABELS: EVENT_LABELS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  sanitizeConfig: sanitizeConfig,
  validateConfig: validateConfig,
  loadConfig: loadConfig,
  saveConfig: saveConfig,
  buildMessage: buildMessage,
  shouldNotify: shouldNotify,
  getSessionToken: getSessionToken,
  sendLineNotification: sendLineNotification,
  escapeHtml: escapeHtml,
  renderSettingsHtml: renderSettingsHtml,
  mount: mount,
  autoBoot: autoBoot
};

if (isBrowser()) {
  window.TwBookPosLine = api;
  autoBoot();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}

/* 自測（PM 補完）：node next-line.js 直接執行，假 storage/fetch 不連網 */
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const GOOD = 'https://demo-project.supabase.co/functions/v1/line-notify';
  const mem = () => { const m = {}; return { _m: m, getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };

  // validateConfig
  assert.strictEqual(validateConfig({ functionUrl: '' }).ok, false);
  assert.ok(validateConfig({ functionUrl: '' }).errors.join('').indexOf('需 LINE Channel Access Token 設在 Edge Function secret') !== -1);
  assert.strictEqual(validateConfig({ functionUrl: 'http://demo.supabase.co/functions/v1/line-notify' }).ok, false, '拒 http');
  assert.strictEqual(validateConfig({ functionUrl: 'https://evil.example.com/functions/v1/line-notify' }).ok, false, '拒非 supabase');
  assert.strictEqual(validateConfig({ functionUrl: 'https://demo.supabase.co/rest/v1/x' }).ok, false, '拒非 functions 路徑');
  assert.strictEqual(validateConfig({ functionUrl: GOOD + '?access_token=abc' }).ok, false, '拒 token query');
  assert.strictEqual(validateConfig({ functionUrl: GOOD }).ok, true);

  // sanitize 丟棄 token 欄位、save/load roundtrip 不含 token
  const st = mem();
  const saved = saveConfig(st, { functionUrl: GOOD, enabled: { lowStock: false }, token: 'should-not-save', secret: 'x' });
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(st._m[CONFIG_KEY].indexOf('should-not-save'), -1);
  assert.strictEqual(st._m[CONFIG_KEY].indexOf('token'), -1);
  const loaded = loadConfig(st);
  assert.strictEqual(loaded.functionUrl, GOOD);
  assert.strictEqual(loaded.enabled.lowStock, false);
  assert.strictEqual(loaded.enabled.newOrder, true);
  assert.strictEqual(saveConfig(st, { functionUrl: '' }).ok, false, '壞設定不寫');

  // buildMessage / shouldNotify
  assert.ok(buildMessage('newOrder', { orderId: 'A1', total: 1200, itemCount: 2, customerName: '王小明' }).indexOf('1,200') !== -1);
  assert.ok(buildMessage('lowStock', { items: [{ title: '地政法規', barcode: '978', stock: 1, safetyStock: 5 }] }).indexOf('地政法規') !== -1);
  assert.ok(buildMessage('preorderArrived', { title: '民法概要', customerName: '李小姐', qty: 1 }).indexOf('客訂到貨') !== -1);
  assert.strictEqual(buildMessage('nope', {}), null);
  assert.ok(buildMessage('newOrder', { customerName: 'x'.repeat(6000) }).length <= 4900);
  assert.strictEqual(shouldNotify(loaded, 'lowStock'), false);
  assert.strictEqual(shouldNotify(loaded, 'nope'), false);

  // renderSettingsHtml：三開關、誠實文字、無 token/password 欄位
  const html = renderSettingsHtml(loaded);
  for (const e of EVENTS) assert.ok(html.indexOf('data-event="' + e + '"') !== -1, e);
  assert.ok(html.indexOf('需 LINE Channel Access Token 設在 Edge Function secret') !== -1);
  assert.ok(html.indexOf('本頁不收 token') !== -1);
  assert.strictEqual(html.indexOf('type="password"'), -1);

  (async () => {
    // 未設定 / disabled / 未知事件 / 無 session
    let r = await sendLineNotification({ config: { functionUrl: '' }, event: 'newOrder', data: {} });
    assert.strictEqual(r.reason, 'not_configured');
    assert.ok(r.message.indexOf('需 LINE Channel Access Token 設在 Edge Function secret') !== -1);
    r = await sendLineNotification({ config: loaded, event: 'lowStock', data: {}, sessionToken: 'test-session' });
    assert.strictEqual(r.reason, 'disabled'); assert.strictEqual(r.skipped, true);
    r = await sendLineNotification({ config: loaded, event: 'nope', data: {}, sessionToken: 'test-session' });
    assert.strictEqual(r.reason, 'unknown_event');
    r = await sendLineNotification({ config: loaded, event: 'newOrder', data: {}, storage: mem() });
    assert.strictEqual(r.reason, 'not_logged_in');

    // mock fetch 成功：驗 Authorization、body 無 token 欄位
    let seen = null;
    const okFetch = async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200 }; };
    const st2 = mem(); st2.setItem(SESSION_KEY, JSON.stringify({ access_token: 'test-session' }));
    r = await sendLineNotification({ config: loaded, event: 'newOrder', data: { orderId: 'A1', total: 500 }, storage: st2, fetchImpl: okFetch });
    assert.strictEqual(r.ok, true); assert.strictEqual(r.status, 200);
    assert.strictEqual(seen.url, GOOD);
    assert.strictEqual(seen.opts.headers.Authorization, 'Bearer test-session');
    const body = JSON.parse(seen.opts.body);
    assert.strictEqual(body.event, 'newOrder');
    assert.ok(body.text.indexOf('A1') !== -1);
    assert.strictEqual('token' in body, false);

    // mock 500 / network error
    const errFetch = async () => ({ ok: false, status: 503, headers: { get: () => 'application/json' }, json: async () => ({ error: 'not_configured' }) });
    r = await sendLineNotification({ config: loaded, event: 'newOrder', data: {}, sessionToken: 'test-session', fetchImpl: errFetch });
    assert.strictEqual(r.reason, 'http_error'); assert.strictEqual(r.status, 503);
    r = await sendLineNotification({ config: loaded, event: 'newOrder', data: {}, sessionToken: 'test-session', fetchImpl: async () => { throw new Error('down'); } });
    assert.strictEqual(r.reason, 'network_error');

    console.log('next-line self-test PASS (validate/sanitize-save-no-token/message/shouldNotify/render-no-token-field/send-not-configured-disabled-unknown-not-logged-in-mock-ok-500-network)');
  })().catch(e => { console.error(e); process.exit(1); });
}
