/**
 * 🦁 OP獅團工程師 - 知識達文化圖書銷售系統 LINE 通知設定精靈
 * 作者：🦁OP獅團 nvidia/nemotron-3.5-super-vl:free 代打（主力 ~z-ai/glm-latest:free 於 2026-12-18 派工回 HTTP 429 upstream rate-limited，依指示改派 super-vl:free；custom.openrouter，只用 free）
 *
 * 誠實限制：
 * - 未部署 Edge Function 前不會真正送出 LINE 訊息。
 * - 未在 Edge Function secret 設定 LINE Channel Access Token + userId 前不會真送。
 * - token 絕不進前端，本精靈不收 token，也不顯示 token。
 * - 本檔案僅負責前端設定精靈 UI 與狀態檢查，實際發送由後端 Edge Function 執行。
 * - 三多利（PM）小修：sessionToken 明確傳 null 時不回退讀 storage（自測抓到）。
 */
'use strict';

const WIZARD_KEY = 'twBookPosLineWizardV1';
const CONFIG_KEY = 'twBookPosLineConfigV1';
const SESSION_KEY = 'twBookPosSupabaseSessionV1';

const WIZARD_ALLOWED_KEYS = [
  'channelCreated',
  'friendConfirmed',
  'lastStatusCheckAt',
  'lastBackendReady',
  'lastTestAt',
  'lastTestOk'
];

let nextLine;
if (typeof window !== 'undefined' && window.TwBookPosLine) {
  nextLine = window.TwBookPosLine;
} else {
  try {
    nextLine = require('./next-line.js');
  } catch (e) {
    nextLine = null;
  }
}

if (!nextLine) {
  nextLine = {
    CONFIG_KEY: CONFIG_KEY,
    SESSION_KEY: SESSION_KEY,
    validateConfig(cfg) {
      const errors = [];
      let normalized = null;
      if (!cfg || typeof cfg.functionUrl !== 'string' || cfg.functionUrl.trim() === '') {
        errors.push('functionUrl 未填寫');
      } else {
        try {
          const u = new URL(cfg.functionUrl.trim());
          if (u.protocol !== 'https:') errors.push('functionUrl 必須是 https');
          if (!u.pathname.includes('/functions/v1/')) errors.push('functionUrl 路徑需含 /functions/v1/');
          if (u.searchParams.has('token')) errors.push('functionUrl 不得包含 token 參數');
          if (errors.length === 0) normalized = { functionUrl: u.toString() };
        } catch (err) {
          errors.push('functionUrl 格式無效');
        }
      }
      return { ok: errors.length === 0, errors, normalized };
    },
    loadConfig(storage) {
      try {
        const raw = storage ? storage.getItem(this.CONFIG_KEY) : null;
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    },
    saveConfig(storage, cfg) {
      try {
        storage.setItem(this.CONFIG_KEY, JSON.stringify(cfg));
        return true;
      } catch (err) {
        return false;
      }
    },
    getSessionToken(storage) {
      try {
        const raw = storage ? storage.getItem(this.SESSION_KEY) : null;
        if (!raw) return null;
        const session = JSON.parse(raw);
        return session && session.access_token ? session.access_token : null;
      } catch (err) {
        return null;
      }
    }
  };
}

function sanitizeWizardState(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') {
    for (const key of WIZARD_ALLOWED_KEYS) out[key] = null;
    return out;
  }
  for (const key of WIZARD_ALLOWED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      const val = raw[key];
      if (key === 'lastStatusCheckAt' || key === 'lastTestAt') {
        out[key] = val == null || typeof val === 'string' ? val : null;
      } else {
        out[key] = val === true ? true : val === false ? false : null;
      }
    } else {
      out[key] = null;
    }
  }
  return out;
}

function loadWizardState(storage) {
  try {
    const raw = storage ? storage.getItem(WIZARD_KEY) : null;
    if (!raw) return sanitizeWizardState(null);
    return sanitizeWizardState(JSON.parse(raw));
  } catch (err) {
    return sanitizeWizardState(null);
  }
}

function saveWizardState(storage, state) {
  if (!storage) return false;
  const clean = sanitizeWizardState(state);
  try {
    storage.setItem(WIZARD_KEY, JSON.stringify(clean));
    return true;
  } catch (err) {
    return false;
  }
}

function getSessionInfo(storage, nowSec) {
  if (nowSec == null) nowSec = Math.floor(Date.now() / 1000);
  let session = null;
  try {
    const raw = storage ? storage.getItem(SESSION_KEY) : null;
    session = raw ? JSON.parse(raw) : null;
  } catch (err) {
    session = null;
  }
  const loggedIn = !!(session && session.access_token);
  let expired = true;
  if (loggedIn && typeof session.expires_at === 'number') {
    expired = nowSec >= session.expires_at - 60;
  }
  let email = '';
  if (session) {
    email = (session.user && session.user.email) || session.email || '';
  }
  return { loggedIn, expired, email: email || '' };
}

function computeChecklist(input) {
  input = input || {};
  const config = input.config || {};
  const session = input.session || { loggedIn: false, expired: true, email: '' };
  const wizardState = input.wizardState || {};
  const backend = input.backend || { checked: false, ready: false, configured: null, error: '' };

  const urlValidation = nextLine.validateConfig(config);
  const items = [];

  items.push({
    id: 'channel',
    label: '已建立 LINE 官方帳號與 Messaging API channel',
    status: wizardState.channelCreated === true ? 'done' : 'todo',
    hint: '請在 LINE Developers 確認已建立官方帳號並啟用 Messaging API；此為手動確認項目。'
  });

  items.push({
    id: 'friend',
    label: '收件人已加官方帳號好友 / 官方帳號已入群',
    status: wizardState.friendConfirmed === true ? 'done' : 'todo',
    hint: '請確認收件人已加入好友，或官方帳號已加入目標群組。userId 為 U 開頭，不是 @ 開頭的 LINE ID。'
  });

  if (urlValidation.ok) {
    items.push({
      id: 'url',
      label: 'Edge Function URL 已填且格式正確',
      status: 'done',
      hint: 'URL 已通過格式驗證。'
    });
  } else {
    items.push({
      id: 'url',
      label: 'Edge Function URL 已填且格式正確',
      status: 'todo',
      hint: '需先部署 Edge Function 並填 URL；需 LINE Channel Access Token 設在 Edge Function secret。'
    });
  }

  if (session.loggedIn && !session.expired) {
    items.push({
      id: 'login',
      label: '已登入店用帳號',
      status: 'done',
      hint: '店用帳號登入狀態正常。'
    });
  } else if (session.loggedIn && session.expired) { // PM 修：未登入是 todo 不是過期 warn
    items.push({
      id: 'login',
      label: '已登入店用帳號',
      status: 'warn',
      hint: '會話已過期，請重新登入店用帳號。'
    });
  } else {
    items.push({
      id: 'login',
      label: '已登入店用帳號',
      status: 'todo',
      hint: '請先登入店用帳號。'
    });
  }

  if (backend.checked === true && backend.ready === true) {
    items.push({
      id: 'backend',
      label: '後端 secrets 已設定',
      status: 'done',
      hint: '後端已就緒，可發送通知。'
    });
  } else if (backend.checked === true) {
    const configured = backend.configured || {};
    const missing = [];
    if (!configured.channelToken) missing.push('channelToken');
    if (!configured.notifyTo) missing.push('notifyTo');
    if (!configured.allowedEmails) missing.push('allowedEmails'); // 後端 configured 為布林（PM 修）
    items.push({
      id: 'backend',
      label: '後端 secrets 已設定',
      status: 'todo',
      hint: '後端尚未就緒，缺少：' + (missing.length ? missing.join('、') : '未知項目') + '。'
    });
  } else {
    items.push({
      id: 'backend',
      label: '後端 secrets 已設定',
      status: 'unknown',
      hint: '尚未檢查後端狀態，請點擊「檢查後端狀態」。'
    });
  }

  if (wizardState.lastTestOk === true) {
    items.push({
      id: 'test',
      label: '測試訊息已送達',
      status: 'done',
      hint: '上次測試訊息已成功送達。'
    });
  } else if (wizardState.lastTestOk === false) {
    items.push({
      id: 'test',
      label: '測試訊息已送達',
      status: 'warn',
      hint: '上次測試訊息失敗，請檢查錯誤訊息後重試。'
    });
  } else {
    items.push({
      id: 'test',
      label: '測試訊息已送達',
      status: 'todo',
      hint: '尚未發送測試訊息。'
    });
  }

  return items;
}

function checklistSummary(list) {
  list = list || [];
  const done = list.filter(i => i.status === 'done').length;
  const total = list.length;
  const byId = {};
  list.forEach(i => { byId[i.id] = i.status; });
  const readyToSend = byId.url === 'done' && byId.login === 'done' && byId.backend === 'done';
  return { done, total, readyToSend };
}

async function checkBackendStatus(opts) {
  opts = opts || {};
  const config = opts.config || {};
  const storage = opts.storage;
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  const sessionToken = ('sessionToken' in opts) ? opts.sessionToken : (storage ? nextLine.getSessionToken(storage) : null); // PM 修：明確傳 null 代表無 session，不回退 storage

  const validation = nextLine.validateConfig(config);
  if (!validation.ok) {
    return {
      ok: false,
      reason: 'not_configured',
      message: '尚未設定 Edge Function URL 或格式不正確。需先部署 Edge Function，並在 Edge Function secret 設定 LINE Channel Access Token，本精靈不會收取或顯示 token。'
    };
  }

  if (!sessionToken) {
    return { ok: false, reason: 'not_logged_in', message: '請先登入店用帳號' };
  }

  const url = (validation.normalized && validation.normalized.functionUrl) ? validation.normalized.functionUrl : config.functionUrl;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action: 'status' })
    });

    let body = {};
    try { body = await res.json(); } catch (err) { body = {}; }

    if (res.ok) {
      return {
        ok: true,
        ready: !!body.ready,
        configured: body.configured || null,
        email: body.email || ''
      };
    } else {
      let message = body.message || '後端回應錯誤';
      if (body.error === 'forbidden_email') {
        message = '此店用帳號電子郵件不在店用白名單內，請聯絡管理員加入允許清單。';
      }
      return {
        ok: false,
        reason: body.error || 'http_error',
        status: res.status,
        message: message
      };
    }
  } catch (err) {
    return { ok: false, reason: 'network_error', message: (err && err.message) || '網路錯誤，無法連線至後端' };
  }
}

async function sendTestMessage(opts) {
  opts = opts || {};
  const config = opts.config || {};
  const storage = opts.storage;
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  const sessionToken = ('sessionToken' in opts) ? opts.sessionToken : (storage ? nextLine.getSessionToken(storage) : null); // PM 修：明確傳 null 代表無 session，不回退 storage

  const validation = nextLine.validateConfig(config);
  if (!validation.ok) {
    return {
      ok: false,
      reason: 'not_configured',
      message: '尚未設定 Edge Function URL。需在 Edge Function secret 設定 LINE Channel Access Token 與 LINE_NOTIFY_TO（userId），未送出任何訊息；本精靈不會收取 token。'
    };
  }

  if (!sessionToken) {
    return { ok: false, reason: 'not_logged_in', message: '請先登入店用帳號' };
  }

  const url = (validation.normalized && validation.normalized.functionUrl) ? validation.normalized.functionUrl : config.functionUrl;
  const text = '知識達文化圖書銷售系統 LINE 通知測試：若收到此訊息，代表 Edge Function 與 LINE channel 已接通。';

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ event: 'test', text: text })
    });

    let body = {};
    try { body = await res.json(); } catch (err) { body = {}; }

    if (res.ok) {
      return { ok: true, status: res.status };
    } else {
      let message = body.message || '後端回應錯誤';
      if (res.status === 503 && body.error === 'not_configured') {
        message = '後端未設定 LINE Channel Access Token 與 LINE_NOTIFY_TO（userId），未送出任何訊息。請在 Edge Function secret 完成設定後再試。';
      }
      return {
        ok: false,
        reason: body.error || 'http_error',
        status: res.status,
        message: message
      };
    }
  } catch (err) {
    return { ok: false, reason: 'network_error', message: (err && err.message) || '網路錯誤，無法送出測試訊息' };
  }
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderWizardHtml(state) {
  state = state || {};
  const config = state.config || {};
  const wizardState = state.wizardState || {};
  const checklist = state.checklist || [];
  const statusMessage = state.statusMessage || '';
  const urlValue = escapeHtml(config.functionUrl || '');

  let checklistHtml = '';
  checklist.forEach(item => {
    let icon = '?';
    if (item.status === 'done') icon = '✓';
    else if (item.status === 'todo') icon = '○';
    else if (item.status === 'warn') icon = '⚠';

    let fieldHtml = '';
    if (item.id === 'channel' || item.id === 'friend') {
      const key = item.id === 'channel' ? 'channelCreated' : 'friendConfirmed';
      const checked = wizardState[key] === true ? 'checked' : '';
      fieldHtml = '<label><input type="checkbox" data-wizard-check="' + escapeHtml(item.id) + '" ' + checked + '> ' + escapeHtml(item.label) + '</label>';
    } else {
      fieldHtml = '<span>' + escapeHtml(item.label) + '</span>';
    }

    checklistHtml += '<div class="tw-item" data-id="' + escapeHtml(item.id) + '">' +
      '<span class="tw-icon">' + icon + '</span>' +
      fieldHtml +
      '<span class="tw-hint">' + escapeHtml(item.hint || '') + '</span>' +
      '</div>';
  });

  return '<div class="tw-line-wizard">' +
    '<h2>LINE 通知設定精靈</h2>' +
    '<div class="tw-checklist">' + checklistHtml + '</div>' +
    '<div class="tw-url-section">' +
    '<label for="twLineWizardUrl">Edge Function URL</label>' +
    '<input id="twLineWizardUrl" type="text" value="' + urlValue + '" placeholder="https://example.supabase.co/functions/v1/...">' +
    '</div>' +
    '<div class="tw-actions">' +
    '<button id="twLineWizardSave">儲存 URL</button>' +
    '<button id="twLineWizardCheck">檢查後端狀態</button>' +
    '<button id="twLineWizardTest">送測試訊息</button>' +
    '</div>' +
    '<div id="twLineWizardStatus" class="tw-status">' + escapeHtml(statusMessage) + '</div>' +
    '<p class="tw-honest">需 LINE Channel Access Token 設在 Edge Function secret；token 絕不進前端，本精靈不收 token，未設定前不會真的送出。</p>' +
    '</div>';
}

function mount(target, deps) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;

  deps = deps || {};
  const storage = deps.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  const fetchImpl = deps.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);

  let el;
  if (typeof target === 'string') el = document.querySelector(target);
  else if (target && target.nodeType) el = target;
  else el = null;
  if (!el) return false;

  const container = el.querySelector('#twLineWizard') || (el.id === 'twLineWizard' ? el : null);
  if (!container) return false;

  let lastBackend = null; // PM 修：保留最近一次 configured 布林供清單顯示
  function setStatus(msg) {
    const area = container.querySelector('#twLineWizardStatus');
    if (area) area.textContent = msg;
    container.dataset.wizardStatus = msg || '';
  }

  function bindEvents() {
    container.querySelectorAll('input[data-wizard-check]').forEach(cb => {
      cb.addEventListener('change', (e) => {
        const id = e.target.getAttribute('data-wizard-check');
        const wizardState = loadWizardState(storage);
        if (id === 'channel') wizardState.channelCreated = e.target.checked === true;
        if (id === 'friend') wizardState.friendConfirmed = e.target.checked === true;
        saveWizardState(storage, wizardState);
        render();
      });
    });

    const saveBtn = container.querySelector('#twLineWizardSave');
    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        const input = container.querySelector('#twLineWizardUrl');
        const value = input ? input.value.trim() : '';
        const prev = nextLine.loadConfig(storage) || {};
        const res = nextLine.saveConfig(storage, { functionUrl: value, enabled: prev.enabled });
        setStatus(res && res.ok ? 'URL 已儲存' : 'URL 儲存失敗：' + ((res && res.errors) || []).join('，')); // PM 修：saveConfig 回物件、保留事件開關
        render();
      });
    }

    const checkBtn = container.querySelector('#twLineWizardCheck');
    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        const config = nextLine.loadConfig(storage) || {};
        const sessionToken = nextLine.getSessionToken(storage);
        const result = await checkBackendStatus({ config, storage, fetchImpl, sessionToken });
        const wizardState = loadWizardState(storage);
        wizardState.lastStatusCheckAt = new Date().toISOString();
        wizardState.lastBackendReady = result.ok && result.ready === true;
        lastBackend = { checked: true, ready: result.ok && result.ready === true, configured: result.configured || null, error: result.ok ? '' : (result.reason || '') };
        saveWizardState(storage, wizardState);
        setStatus(result.ok ? '後端狀態：就緒（ready=' + result.ready + '）' : '後端檢查失敗：' + result.message);
        render();
      });
    }

    const testBtn = container.querySelector('#twLineWizardTest');
    if (testBtn) {
      testBtn.addEventListener('click', async () => {
        const config = nextLine.loadConfig(storage) || {};
        const sessionToken = nextLine.getSessionToken(storage);
        const result = await sendTestMessage({ config, storage, fetchImpl, sessionToken });
        const wizardState = loadWizardState(storage);
        wizardState.lastTestAt = new Date().toISOString();
        wizardState.lastTestOk = result.ok === true;
        saveWizardState(storage, wizardState);
        setStatus(result.ok ? '測試訊息已送出（status=' + result.status + '）' : '測試訊息失敗：' + result.message);
        render();
      });
    }
  }

  function render() {
    const wizardState = loadWizardState(storage);
    const config = nextLine.loadConfig(storage) || {};
    const now = Math.floor(Date.now() / 1000);
    const session = getSessionInfo(storage, now);
    const backend = lastBackend || {
      checked: wizardState.lastStatusCheckAt != null,
      ready: wizardState.lastBackendReady === true,
      configured: null,
      error: ''
    };
    const checklist = computeChecklist({ config, session, wizardState, backend });
    const html = renderWizardHtml({
      config,
      session,
      wizardState,
      backend,
      checklist,
      statusMessage: container.dataset.wizardStatus || ''
    });
    container.innerHTML = html;
    bindEvents();
  }

  render();
  return true;
}

function autoBoot() {
  if (typeof document === 'undefined') return;
  const run = () => { if (document.querySelector('#twLineWizard') === null) return; mount('#twLineWizard', {
    storage: typeof localStorage !== 'undefined' ? localStorage : null,
    fetchImpl: typeof fetch !== 'undefined' ? fetch : null
  }); };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
}

const api = {
  WIZARD_KEY,
  loadWizardState,
  saveWizardState,
  getSessionInfo,
  computeChecklist,
  checklistSummary,
  checkBackendStatus,
  sendTestMessage,
  renderWizardHtml,
  escapeHtml,
  mount,
  autoBoot
};

if (typeof window !== 'undefined') {
  window.TwBookPosLineWizard = api;
  autoBoot();
}

if (typeof module !== 'undefined' && module.exports) module.exports = api; // PM 修：瀏覽器無 module

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  (async () => {
    const assert = require('assert');

    const mem = {};
    const storage = {
      getItem(k) { return mem[k] === undefined ? null : String(mem[k]); },
      setItem(k, v) { mem[k] = String(v); },
      removeItem(k) { delete mem[k]; }
    };

    let lastFetchUrl = null;
    let lastFetchOpts = null;
    let fetchCallCount = 0;

    function mockFetch(response) {
      return async function(url, opts) {
        fetchCallCount++;
        lastFetchUrl = url;
        lastFetchOpts = opts;
        if (response instanceof Error) throw response;
        return {
          ok: response.ok === true,
          status: response.status || 200,
          json: async () => response.body || {}
        };
      };
    }

    try {
      // 1. wizard state sanitize roundtrip
      saveWizardState(storage, {
        channelCreated: true,
        friendConfirmed: false,
        token: 'must-be-dropped',
        secret: 'must-be-dropped',
        lastStatusCheckAt: '2024-01-01T00:00:00Z',
        lastBackendReady: true,
        lastTestAt: '2024-01-02T00:00:00Z',
        lastTestOk: true,
        extra: 'drop'
      });
      const w1 = loadWizardState(storage);
      assert.strictEqual(w1.channelCreated, true);
      assert.strictEqual(w1.friendConfirmed, false);
      assert.strictEqual(w1.token, undefined);
      assert.strictEqual(w1.secret, undefined);
      assert.strictEqual(w1.extra, undefined);
      assert.strictEqual(w1.lastStatusCheckAt, '2024-01-01T00:00:00Z');
      assert.strictEqual(w1.lastBackendReady, true);
      assert.strictEqual(w1.lastTestAt, '2024-01-02T00:00:00Z');
      assert.strictEqual(w1.lastTestOk, true);

      // 2. getSessionInfo
      delete mem[SESSION_KEY];
      const s0 = getSessionInfo(storage, 1000);
      assert.strictEqual(s0.loggedIn, false);
      assert.strictEqual(s0.expired, true);
      assert.strictEqual(s0.email, '');

      mem[SESSION_KEY] = JSON.stringify({ access_token: 'abc', expires_at: 9999999999, user: { email: 'shop@example.com' } });
      const s1 = getSessionInfo(storage, 1000);
      assert.strictEqual(s1.loggedIn, true);
      assert.strictEqual(s1.expired, false);
      assert.strictEqual(s1.email, 'shop@example.com');

      mem[SESSION_KEY] = JSON.stringify({ access_token: 'abc', expires_at: 1000 + 30 });
      const s2 = getSessionInfo(storage, 1000);
      assert.strictEqual(s2.expired, true);

      mem[SESSION_KEY] = JSON.stringify({ access_token: 'abc', expires_at: 1000 + 120 });
      const s3 = getSessionInfo(storage, 1000);
      assert.strictEqual(s3.expired, false);

      // 3. computeChecklist
      const emptyList = computeChecklist({
        config: {},
        session: { loggedIn: false, expired: true, email: '' },
        wizardState: {},
        backend: { checked: false, ready: false, configured: null, error: '' }
      });
      assert.strictEqual(emptyList.find(i => i.id === 'url').status, 'todo');
      assert.strictEqual(emptyList.find(i => i.id === 'backend').status, 'unknown');
      assert.strictEqual(checklistSummary(emptyList).readyToSend, false);
      assert.strictEqual(emptyList.find(i => i.id === 'login').status, 'todo', '未登入應 todo 非 warn');
      const partialList = computeChecklist({ config: { functionUrl: 'https://example.supabase.co/functions/v1/line' }, session: { loggedIn: true, expired: false, email: 'shop@example.com' }, wizardState: {}, backend: { checked: true, ready: false, configured: { channelToken: false, notifyTo: true, allowedEmails: true }, error: '' } });
      const backendHint = partialList.find(i => i.id === 'backend').hint;
      assert.ok(backendHint.indexOf('channelToken') !== -1 && backendHint.indexOf('allowedEmails') === -1, 'configured 布林判斷');

      const fullList = computeChecklist({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        session: { loggedIn: true, expired: false, email: 'shop@example.com' },
        wizardState: { channelCreated: true, friendConfirmed: true, lastTestOk: true },
        backend: { checked: true, ready: true, configured: { channelToken: 't', notifyTo: 'U123', allowedEmails: ['shop@example.com'] }, error: '' }
      });
      assert.strictEqual(checklistSummary(fullList).readyToSend, true);

      // 4. checkBackendStatus
      fetchCallCount = 0;
      const r1 = await checkBackendStatus({
        config: {},
        storage,
        fetchImpl: mockFetch({ ok: true, status: 200, body: {} }),
        sessionToken: 'tok'
      });
      assert.strictEqual(r1.ok, false);
      assert.strictEqual(r1.reason, 'not_configured');
      assert.strictEqual(fetchCallCount, 0);
      assert.ok(/Edge Function secret/.test(r1.message));

      fetchCallCount = 0;
      const r2 = await checkBackendStatus({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch({ ok: true, status: 200, body: {} }),
        sessionToken: null
      });
      assert.strictEqual(r2.ok, false);
      assert.strictEqual(r2.reason, 'not_logged_in');
      assert.strictEqual(fetchCallCount, 0);

      fetchCallCount = 0;
      const r3 = await checkBackendStatus({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch({ ok: true, status: 200, body: { ready: true, configured: { channelToken: 't', notifyTo: 'U1', allowedEmails: ['a@b.com'] }, email: 'a@b.com' } }),
        sessionToken: 'tok'
      });
      assert.strictEqual(r3.ok, true);
      assert.strictEqual(r3.ready, true);
      assert.strictEqual(fetchCallCount, 1);
      assert.strictEqual(lastFetchOpts.headers.Authorization, 'Bearer tok');
      assert.strictEqual(lastFetchOpts.body, JSON.stringify({ action: 'status' }));

      fetchCallCount = 0;
      const r4 = await checkBackendStatus({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch({ ok: false, status: 403, body: { error: 'forbidden_email', message: 'email not allowed' } }),
        sessionToken: 'tok'
      });
      assert.strictEqual(r4.ok, false);
      assert.strictEqual(r4.reason, 'forbidden_email');
      assert.strictEqual(r4.status, 403);
      assert.ok(/白名單/.test(r4.message));

      // 5. sendTestMessage
      fetchCallCount = 0;
      const r5 = await sendTestMessage({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch({ ok: true, status: 200, body: {} }),
        sessionToken: 'tok'
      });
      assert.strictEqual(r5.ok, true);
      assert.strictEqual(fetchCallCount, 1);
      assert.ok(lastFetchOpts.body.includes('"event":"test"'));
      assert.ok(!lastFetchOpts.body.includes('token'));
      assert.ok(!lastFetchOpts.body.includes('notifyTo'));

      fetchCallCount = 0;
      const r6 = await sendTestMessage({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch({ ok: false, status: 503, body: { error: 'not_configured' } }),
        sessionToken: 'tok'
      });
      assert.strictEqual(r6.ok, false);
      assert.ok(/LINE Channel Access Token/.test(r6.message));
      assert.ok(/LINE_NOTIFY_TO/.test(r6.message));
      assert.ok(/未送出/.test(r6.message));

      fetchCallCount = 0;
      const r7 = await sendTestMessage({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        storage,
        fetchImpl: mockFetch(new Error('down')),
        sessionToken: 'tok'
      });
      assert.strictEqual(r7.ok, false);
      assert.strictEqual(r7.reason, 'network_error');

      // 6. renderWizardHtml
      const checklistForHtml = computeChecklist({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        session: { loggedIn: true, expired: false, email: 'a@b.com' },
        wizardState: { channelCreated: false, friendConfirmed: false, lastTestOk: null },
        backend: { checked: false, ready: false, configured: null, error: '' }
      });
      const html = renderWizardHtml({
        config: { functionUrl: 'https://example.supabase.co/functions/v1/line' },
        session: { loggedIn: true, expired: false, email: 'a@b.com' },
        wizardState: { channelCreated: false, friendConfirmed: false, lastTestOk: null },
        backend: { checked: false, ready: false, configured: null, error: '' },
        checklist: checklistForHtml,
        statusMessage: ''
      });
      assert.ok(html.includes('儲存 URL'));
      assert.ok(html.includes('檢查後端狀態'));
      assert.ok(html.includes('送測試訊息'));
      assert.ok(html.includes('twLineWizard'));
      assert.ok(html.includes('需 LINE Channel Access Token 設在 Edge Function secret'));
      assert.ok(!html.includes('type="password"'));
      assert.ok(html.includes('data-wizard-check'));

      console.log('next-line-wizard self-test PASS...');
    } catch (err) {
      console.error('next-line-wizard self-test FAIL:', err);
      process.exit(1);
    }
  })();
}
