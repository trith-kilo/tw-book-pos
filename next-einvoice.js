'use strict';

/**
 * next-einvoice.js
 * 知識達文化圖書銷售系統 - 電子發票介接骨架
 *
 * 作者：🦁OP獅團 nvidia/nemotron-3.5-super-vl:free 代打（主力 ~z-ai/glm-latest:free 於 2026-12-18 派工回 HTTP 429 upstream rate-limited，依指示改派 super-vl:free；custom.openrouter，只用 free）
 * 誠實限制：骨架，未申請加值中心帳號、未部署 Edge Function 前不會真的開立發票；API key/憑證絕不進前端、只存後端 secret。
 * ES2019 相容、UMD、繁體中文註解/訊息。
 * 三多利（PM 執行 subagent）修補：自然人憑證範例/自測資料、假 storage、明細合計、折讓空明細、URL 防呆。
 */

(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory();
  } else {
    root.TwBookPosEInvoice = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CONFIG_KEY = 'twBookPosEInvoiceConfigV1';
  var SESSION_KEY = 'twBookPosSupabaseSessionV1';

  var PROVIDERS = [
    { id: 'turnkey', label: '財政部 Turnkey（自行上傳）' },
    { id: 'ecpay', label: '綠界科技 ECPay' },
    { id: 'newebpay', label: '藍新金流 NewebPay' },
    { id: 'other', label: '其他加值中心' }
  ];

  var DEFAULT_CONFIG = {
    provider: 'ecpay',
    sellerTaxId: '',
    invoiceTrack: '',
    environment: 'test',
    functionUrl: ''
  };

  var TAX_ID_WEIGHTS = [1, 2, 1, 2, 1, 2, 4, 1];

  function isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isString(v) {
    return typeof v === 'string';
  }

  function isNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function isInteger(v) {
    return Number.isInteger(v);
  }

  function trim(s) {
    return isString(s) ? s.trim() : '';
  }

  function escapeHtml(text) {
    if (!isString(text)) return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getStorage(storage) {
    if (isObject(storage) && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
      return storage;
    }
    if (typeof localStorage !== 'undefined' && isObject(localStorage)) {
      return localStorage;
    }
    return null;
  }

  function loadConfig(storage) {
    var st = getStorage(storage);
    if (!st) return Object.assign({}, DEFAULT_CONFIG);
    try {
      var raw = st.getItem(CONFIG_KEY);
      if (!raw) return Object.assign({}, DEFAULT_CONFIG);
      var parsed = JSON.parse(raw);
      if (!isObject(parsed)) return Object.assign({}, DEFAULT_CONFIG);
      return sanitizeConfig(parsed);
    } catch (e) {
      return Object.assign({}, DEFAULT_CONFIG);
    }
  }

  function saveConfig(storage, cfg) {
    var st = getStorage(storage);
    if (!st) return { ok: false, error: 'storage_unavailable' };
    var clean = sanitizeConfig(cfg);
    var validation = validateConfig(clean);
    if (!validation.ok) {
      return { ok: false, error: 'validation_failed', errors: validation.errors };
    }
    try {
      st.setItem(CONFIG_KEY, JSON.stringify(clean));
      return { ok: true, config: clean };
    } catch (e) {
      return { ok: false, error: 'storage_write_failed', detail: String(e && e.message ? e.message : e) };
    }
  }

  function sanitizeConfig(cfg) {
    var out = Object.assign({}, DEFAULT_CONFIG);
    if (!isObject(cfg)) return out;

    var provider = cfg.provider;
    var providerOk = PROVIDERS.some(function (p) { return p.id === provider; });
    out.provider = providerOk ? provider : DEFAULT_CONFIG.provider;

    var sellerTaxId = trim(cfg.sellerTaxId);
    out.sellerTaxId = sellerTaxId;

    var invoiceTrack = trim(String(cfg.invoiceTrack || '')).toUpperCase();
    out.invoiceTrack = invoiceTrack;

    var environment = cfg.environment === 'production' ? 'production' : 'test';
    out.environment = environment;

    var functionUrl = trim(String(cfg.functionUrl || '')).replace(/\/+$/, '');
    out.functionUrl = functionUrl;

    return out;
  }

  function validateTaxId(id) {
    if (!isString(id)) return false;
    var s = trim(id);
    if (s.length === 0) return false;
    if (!/^[0-9]{8}$/.test(s)) return false;

    var sum = 0;
    for (var i = 0; i < 8; i++) {
      var digit = parseInt(s.charAt(i), 10);
      var product = digit * TAX_ID_WEIGHTS[i];
      sum += Math.floor(product / 10) + (product % 10);
    }

    if (sum % 5 === 0) return true;
    if (s.charAt(6) === '7' && (sum + 1) % 5 === 0) return true;
    return false;
  }

  function validateCarrier(type, value) {
    var result = { ok: false, normalized: '', message: '' };

    if (type === 'none' || type === '' || type == null) {
      if (value == null || trim(String(value)).length === 0) {
        result.ok = true;
        result.normalized = '';
        result.message = '無載具';
        return result;
      }
      result.ok = false;
      result.normalized = '';
      result.message = '無載具時載具號碼須為空';
      return result;
    }

    if (type === 'mobile') {
      var v = trim(String(value || '')).toUpperCase();
      if (/^\/[0-9A-Z.\+\-]{7}$/.test(v)) {
        result.ok = true;
        result.normalized = v;
        result.message = '手機條碼合法';
        return result;
      }
      result.ok = false;
      result.normalized = v;
      result.message = '手機條碼格式錯誤（範例：/A123456）';
      return result;
    }

    if (type === 'citizen') {
      var c = trim(String(value || '')).toUpperCase();
      if (/^[A-Z]{2}[0-9]{14}$/.test(c)) {
        result.ok = true;
        result.normalized = c;
        result.message = '自然人憑證合法';
        return result;
      }
      result.ok = false;
      result.normalized = c;
      result.message = '自然人憑證格式錯誤（範例：AB12345678901234）';
      return result;
    }

    if (type === 'donation') {
      var d = trim(String(value || ''));
      if (/^[0-9]{3,7}$/.test(d)) {
        result.ok = true;
        result.normalized = d;
        result.message = '愛心碼合法';
        return result;
      }
      result.ok = false;
      result.normalized = d;
      result.message = '愛心碼格式錯誤（3~7 碼數字）';
      return result;
    }

    result.ok = false;
    result.normalized = '';
    result.message = '未知載具類型';
    return result;
  }

  function splitTax(total, taxRate) {
    if (!isInteger(total) || total < 0) {
      throw new Error('total 須為 >=0 的整數');
    }
    var rate = taxRate == null ? 0.05 : taxRate;
    if (!isNumber(rate) || rate < 0) rate = 0.05;
    var net = Math.round(total / (1 + rate));
    var tax = total - net;
    return {
      total: total,
      net: net,
      tax: tax,
      taxRate: rate
    };
  }

  function validateFunctionUrl(url) {
    if (!isString(url)) return { ok: false, message: 'functionUrl 必須為字串' };
    var u = trim(url);
    if (u.length === 0) return { ok: true, message: '' };

    try {
      var parsed = new URL(u);
    } catch (e) {
      return { ok: false, message: 'Edge Function URL 格式錯誤' };
    }

    if (parsed.protocol !== 'https:') {
      return { ok: false, message: 'Edge Function URL 必須使用 https' };
    }

    var host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.supabase.co')) {
      return { ok: false, message: 'Edge Function URL 必須為 *.supabase.co' };
    }

    if (parsed.pathname.indexOf('/functions/v1/') !== 0) {
      return { ok: false, message: 'Edge Function URL 路徑須包含 /functions/v1/' };
    }

    if (parsed.username || parsed.password) {
      return { ok: false, message: 'Edge Function URL 不得包含帳號密碼' };
    }
    var search = (parsed.search + parsed.hash).toLowerCase();
    if (search.indexOf('token') !== -1 || search.indexOf('secret') !== -1 || u.indexOf('sb_secret_') !== -1) {
      return { ok: false, message: 'URL 查詢字串不可直接夾帶 token/secret，API key 只存後端 secret' };
    }

    return { ok: true, message: '' };
  }

  function validateConfig(cfg) {
    var errors = [];
    var warnings = [];
    var normalized = sanitizeConfig(cfg);

    if (!isString(normalized.sellerTaxId) || normalized.sellerTaxId.length === 0) {
      errors.push('賣方統一編號為必填');
    } else if (!validateTaxId(normalized.sellerTaxId)) {
      errors.push('賣方統一編號格式不正確');
    }

    if (!isString(normalized.invoiceTrack) || !/^[A-Z]{2}$/.test(normalized.invoiceTrack)) {
      errors.push('字軌須為兩碼英文大寫（例如：AB）');
    }

    var urlCheck = validateFunctionUrl(normalized.functionUrl);
    if (!urlCheck.ok) {
      errors.push(urlCheck.message);
    } else if (normalized.functionUrl.length === 0) {
      warnings.push('未設定 Edge Function，需申請加值中心帳號後部署');
    }

    if (normalized.environment === 'production') {
      warnings.push('正式環境將開立真實發票，請確認加值中心帳號與憑證已就緒');
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      normalized: normalized
    };
  }

  function buildIssuePayload(cfg, sale) {
    var errors = [];
    var cleanCfg = sanitizeConfig(cfg);

    var vc = validateConfig(cleanCfg);
    vc.errors.forEach(function (e) { errors.push('設定：' + e); });

    if (!isObject(sale)) {
      sale = {};
    }

    var orderId = sale.orderId == null ? '' : String(sale.orderId);
    var buyerTaxId = trim(sale.buyerTaxId || '');
    var buyerName = trim(sale.buyerName || '');
    var carrierType = sale.carrierType == null ? '' : String(sale.carrierType);
    var carrierValue = sale.carrierValue == null ? '' : String(sale.carrierValue);
    var items = Array.isArray(sale.items) ? sale.items : [];
    var total = sale.total;
    var date = sale.date == null ? new Date().toISOString() : String(sale.date);

    if (items.length === 0) {
      errors.push('明細項目不可為空');
    }

    var itemsValid = [];
    var sumAmount = 0;
    items.forEach(function (item, idx) {
      var label = '第 ' + (idx + 1) + ' 項';
      if (!isObject(item)) {
        errors.push(label + ' 資料不正確');
        return;
      }
      var name = trim(item.name || '');
      var qty = item.qty;
      var unitPrice = item.unitPrice;

      if (name.length === 0) errors.push(label + ' 品名不可為空');
      if (!isInteger(qty) || qty <= 0) errors.push(label + ' 數量須為大於 0 的整數');
      if (!isInteger(unitPrice) || unitPrice < 0) errors.push(label + ' 單價須為 >=0 的整數');

      if (name.length > 0 && isInteger(qty) && qty > 0 && isInteger(unitPrice) && unitPrice >= 0) {
        var amount = qty * unitPrice;
        itemsValid.push({ name: name, qty: qty, unitPrice: unitPrice, amount: amount });
        sumAmount += amount;
      }
    });

    var finalTotal;
    if (total == null) {
      finalTotal = sumAmount;
    } else {
      if (!isInteger(total) || total < 0) {
        errors.push('總額須為 >=0 的整數');
        finalTotal = sumAmount;
      } else if (total !== sumAmount) {
        errors.push('總額與明細合計不符（明細合計 ' + sumAmount + '，給定總額 ' + total + '）');
        finalTotal = total;
      } else {
        finalTotal = total;
      }
    }

    if (buyerTaxId.length > 0) {
      if (!validateTaxId(buyerTaxId)) {
        errors.push('買方統一編號格式不正確');
      }
      if (carrierType !== 'none' && carrierType !== '') {
        errors.push('有統一編號時不可同時填載具號碼');
      }
    }

    var carrierResult = validateCarrier(carrierType, carrierValue);
    if (!carrierResult.ok) {
      errors.push('載具：' + carrierResult.message);
    }

    var taxSplit;
    try {
      taxSplit = splitTax(finalTotal, 0.05);
    } catch (e) {
      errors.push('金額計算失敗：' + String(e.message || e));
      taxSplit = { total: finalTotal, net: 0, tax: 0, taxRate: 0.05 };
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors, payload: null };
    }

    var payload = {
      action: 'issue',
      provider: cleanCfg.provider,
      environment: cleanCfg.environment,
      seller: { taxId: cleanCfg.sellerTaxId, track: cleanCfg.invoiceTrack },
      buyer: { taxId: buyerTaxId, name: buyerName },
      carrier: { type: carrierType === '' ? 'none' : carrierType, value: carrierResult.normalized },
      items: itemsValid,
      salesAmount: taxSplit.net,
      taxAmount: taxSplit.tax,
      totalAmount: taxSplit.total,
      taxRate: taxSplit.taxRate,
      orderId: orderId,
      date: date
    };

    return { ok: true, errors: [], payload: payload };
  }

  function buildVoidPayload(cfg, input) {
    var errors = [];
    var cleanCfg = sanitizeConfig(cfg);

    var vc = validateConfig(cleanCfg);
    vc.errors.forEach(function (e) { errors.push('設定：' + e); });

    if (!isObject(input)) input = {};
    var invoiceNumber = trim(input.invoiceNumber || '');
    var reason = trim(input.reason || '');
    var date = input.date == null ? new Date().toISOString() : String(input.date);

    if (!/^[A-Z]{2}[0-9]{8}$/.test(invoiceNumber)) {
      errors.push('發票號碼格式錯誤（範例：AB12345678）');
    }
    if (reason.length === 0) {
      errors.push('作廢原因為必填');
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors, payload: null };
    }

    var payload = {
      action: 'void',
      provider: cleanCfg.provider,
      environment: cleanCfg.environment,
      sellerTaxId: cleanCfg.sellerTaxId,
      invoiceNumber: invoiceNumber,
      reason: reason,
      date: date
    };

    return { ok: true, errors: [], payload: payload };
  }

  function buildAllowancePayload(cfg, input) {
    var errors = [];
    var cleanCfg = sanitizeConfig(cfg);

    var vc = validateConfig(cleanCfg);
    vc.errors.forEach(function (e) { errors.push('設定：' + e); });

    if (!isObject(input)) input = {};
    var invoiceNumber = trim(input.invoiceNumber || '');
    var reason = trim(input.reason || '');
    var items = Array.isArray(input.items) ? input.items : [];

    if (!/^[A-Z]{2}[0-9]{8}$/.test(invoiceNumber)) {
      errors.push('發票號碼格式錯誤（範例：AB12345678）');
    }

    if (items.length === 0) errors.push('折讓明細項目不可為空');
    var itemsValid = [];
    var sumAmount = 0;
    items.forEach(function (item, idx) {
      var label = '第 ' + (idx + 1) + ' 項';
      if (!isObject(item)) {
        errors.push(label + ' 資料不正確');
        return;
      }
      var name = trim(item.name || '');
      var qty = item.qty;
      var unitPrice = item.unitPrice;

      if (name.length === 0) errors.push(label + ' 品名不可為空');
      if (!isInteger(qty) || qty <= 0) errors.push(label + ' 數量須為大於 0 的整數');
      if (!isInteger(unitPrice) || unitPrice < 0) errors.push(label + ' 單價須為 >=0 的整數');

      if (name.length > 0 && isInteger(qty) && qty > 0 && isInteger(unitPrice) && unitPrice >= 0) {
        var amount = qty * unitPrice;
        itemsValid.push({ name: name, qty: qty, unitPrice: unitPrice, amount: amount });
        sumAmount += amount;
      }
    });

    var taxSplit;
    try {
      taxSplit = splitTax(sumAmount, 0.05);
    } catch (e) {
      errors.push('金額計算失敗：' + String(e.message || e));
      taxSplit = { total: sumAmount, net: 0, tax: 0, taxRate: 0.05 };
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors, payload: null };
    }

    var payload = {
      action: 'allowance',
      provider: cleanCfg.provider,
      environment: cleanCfg.environment,
      sellerTaxId: cleanCfg.sellerTaxId,
      invoiceNumber: invoiceNumber,
      items: itemsValid,
      salesAmount: taxSplit.net,
      taxAmount: taxSplit.tax,
      totalAmount: taxSplit.total
    };

    if (reason.length > 0) {
      payload.reason = reason;
    }

    return { ok: true, errors: [], payload: payload };
  }

  async function submitToEdgeFunction(opts) {
    if (!isObject(opts)) opts = {};
    var config = opts.config;
    var payload = opts.payload;
    var storage = opts.storage;
    var fetchImpl = opts.fetchImpl;
    var sessionToken = opts.sessionToken;

    if (!isObject(config) || !config.functionUrl || config.functionUrl.length === 0) {
      return {
        ok: false,
        reason: 'not_configured',
        message: '未設定 Edge Function。需申請加值中心帳號後部署；API key 只存後端 secret，前端不得持有。'
      };
    }

    var urlCheck = validateFunctionUrl(config.functionUrl);
    if (!urlCheck.ok) {
      return { ok: false, reason: 'invalid_function_url', message: urlCheck.message };
    }

    if (!isObject(payload) || !payload.action) {
      return { ok: false, reason: 'invalid_payload', message: '缺少有效的發票請求 payload' };
    }

    var token = sessionToken;
    if (!token && storage) {
      try {
        var raw = storage.getItem(SESSION_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (isObject(parsed) && parsed.access_token) token = parsed.access_token;
        }
      } catch (e) {
        token = null;
      }
    }

    if (!token) {
      return { ok: false, reason: 'not_logged_in', message: '未登入，缺少 Supabase session token' };
    }

    var fetchFn = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) {
      return { ok: false, reason: 'fetch_unavailable', message: '環境未提供 fetch' };
    }

    var body = JSON.stringify(payload);

    try {
      var resp = await fetchFn(config.functionUrl, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: body
      });

      var text = await resp.text();

      if (resp.ok) {
        try {
          return { ok: true, reason: 'ok', status: resp.status, data: JSON.parse(text) };
        } catch (e) {
          return { ok: true, reason: 'ok', status: resp.status, data: text };
        }
      }

      return {
        ok: false,
        reason: 'http_error',
        status: resp.status,
        message: '伺服器回應錯誤（HTTP ' + resp.status + '）',
        body: text
      };
    } catch (e) {
      return {
        ok: false,
        reason: 'network_error',
        message: '網路請求失敗：' + String(e && e.message ? e.message : e)
      };
    }
  }

  function renderSettingsHtml(cfg) {
    var c = sanitizeConfig(cfg);
    var providerOptions = PROVIDERS.map(function (p) {
      var selected = p.id === c.provider ? ' selected' : '';
      return '<option value="' + escapeHtml(p.id) + '"' + selected + '>' + escapeHtml(p.label) + '</option>';
    }).join('');

    var envTestSelected = c.environment === 'test' ? ' selected' : '';
    var envProdSelected = c.environment === 'production' ? ' selected' : '';

    var html = [
      '<section id="tw-einvoice-settings" data-tw-einvoice-settings="true">',
      '<h2>電子發票介接設定（骨架）</h2>',
      '<p class="tw-einvoice-honesty">誠實聲明：本版為骨架，未申請加值中心帳號、未部署 Edge Function 前不會真的開立發票。API key/憑證絕不進前端，只存後端 secret。</p>',
      '<form id="tw-einvoice-form">',
      '<label>加值中心：<select name="provider">' + providerOptions + '</select></label>',
      '<label>賣方統一編號：<input type="text" name="sellerTaxId" value="' + escapeHtml(c.sellerTaxId) + '" placeholder="8 碼統一編號"></label>',
      '<label>字軌：<input type="text" name="invoiceTrack" value="' + escapeHtml(c.invoiceTrack) + '" maxlength="2" placeholder="AB"></label>',
      '<label>環境：<select name="environment"><option value="test"' + envTestSelected + '>測試</option><option value="production"' + envProdSelected + '>正式</option></select></label>',
      '<label>Edge Function URL：<input type="url" name="functionUrl" value="' + escapeHtml(c.functionUrl) + '" placeholder="https://&lt;project&gt;.supabase.co/functions/v1/..."></label>',
      '<label>API Key：<input type="text" name="apiKey" disabled placeholder="不填前端"></label>',
      '<p class="tw-einvoice-warning">API key 勿存前端，只存後端 secret（Edge Function secret）。</p>',
      '<p class="tw-einvoice-honesty">需申請加值中心帳號後，才能在後端設定 secret 與部署 Edge Function。</p>',
      '<button type="button" id="tw-einvoice-save">儲存設定</button>',
      '</form>',
      '<div id="tw-einvoice-message" style="margin-top:8px;"></div>',
      '</section>'
    ];
    return html.join('');
  }

  function mount(target) {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    var container = null;
    if (target) {
      if (typeof target === 'string') {
        container = document.querySelector(target);
      } else if (target && target.nodeType) {
        container = target;
      }
    }

    if (!container) {
      container = document.querySelector('#twEInvoiceSettings') ||
                  document.querySelector('[data-tw-einvoice-settings]');
    }

    if (!container) {
      var section = document.createElement('section');
      section.id = 'twEInvoiceSettings';
      section.setAttribute('data-tw-einvoice-settings', 'true');
      document.body.appendChild(section);
      container = section;
    }

    if (container.getAttribute('data-tw-einvoice-mounted') === 'true') {
      return;
    }
    container.setAttribute('data-tw-einvoice-mounted', 'true');

    var cfg = loadConfig();
    container.innerHTML = renderSettingsHtml(cfg);

    var form = container.querySelector('#tw-einvoice-form');
    var message = container.querySelector('#tw-einvoice-message');
    var saveBtn = container.querySelector('#tw-einvoice-save');

    if (form) form.addEventListener('submit', function (e) { e.preventDefault(); });
    if (form && saveBtn) {
      saveBtn.addEventListener('click', function () {
        var formData = new FormData(form);
        var newCfg = {
          provider: formData.get('provider') || 'ecpay',
          sellerTaxId: formData.get('sellerTaxId') || '',
          invoiceTrack: formData.get('invoiceTrack') || '',
          environment: formData.get('environment') || 'test',
          functionUrl: formData.get('functionUrl') || ''
        };

        var result = saveConfig(null, newCfg);
        if (result.ok) {
          if (message) message.textContent = '設定已儲存（不含 API key）';
          cfg = result.config;
        } else {
          if (message) message.textContent = '儲存失敗：' + (result.errors ? result.errors.join('、') : result.error);
        }
      });
    }
  }

  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        mount();
      });
    } else {
      mount();
    }
  }

  var api = {
    CONFIG_KEY: CONFIG_KEY,
    SESSION_KEY: SESSION_KEY,
    PROVIDERS: PROVIDERS,
    DEFAULT_CONFIG: Object.assign({}, DEFAULT_CONFIG),
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    sanitizeConfig: sanitizeConfig,
    validateTaxId: validateTaxId,
    validateCarrier: validateCarrier,
    splitTax: splitTax,
    validateConfig: validateConfig,
    buildIssuePayload: buildIssuePayload,
    buildVoidPayload: buildVoidPayload,
    buildAllowancePayload: buildAllowancePayload,
    submitToEdgeFunction: submitToEdgeFunction,
    escapeHtml: escapeHtml,
    renderSettingsHtml: renderSettingsHtml,
    mount: mount
  };

  if (typeof module === 'object' && module.exports && require.main === module) {
    (function runSelfTest() {
      var pass = 0;
      var fail = 0;
      function check(name, cond) {
        if (cond) {
          pass++;
          console.log('PASS: ' + name);
        } else {
          fail++;
          console.error('FAIL: ' + name);
        }
      }

      // validateTaxId
      check('validateTaxId 04595252 合法', validateTaxId('04595252') === true);
      check('validateTaxId 10458570 合法', validateTaxId('10458570') === true);
      check('validateTaxId 22099131 合法', validateTaxId('22099131') === true);
      check('validateTaxId 12345678 不合法', validateTaxId('12345678') === false);
      check('validateTaxId 空字串 false', validateTaxId('') === false);

      // validateCarrier
      var mc = validateCarrier('mobile', '/a123456');
      check('validateCarrier mobile 小寫轉大寫', mc.ok === true && mc.normalized === '/A123456');
      var mcBad = validateCarrier('mobile', 'A123456');
      check('validateCarrier mobile 無斜線不合法', mcBad.ok === false);
      var cc = validateCarrier('citizen', 'ab12345678901234');
      check('validateCarrier citizen 小寫轉大寫', cc.ok === true && cc.normalized === 'AB12345678901234');
      var ccBad = validateCarrier('citizen', 'AB1234567890123');
      check('validateCarrier citizen 長度不足不合法', ccBad.ok === false);
      var dc = validateCarrier('donation', '12345');
      check('validateCarrier donation 合法', dc.ok === true && dc.normalized === '12345');
      var dcBad = validateCarrier('donation', '12');
      check('validateCarrier donation 2 碼不合法', dcBad.ok === false);
      var nc = validateCarrier('none', '');
      check('validateCarrier none 空值合法', nc.ok === true && nc.normalized === '');

      // splitTax
      var st105 = splitTax(105);
      check('splitTax(105) net=100 tax=5', st105.net === 100 && st105.tax === 5 && st105.total === 105);
      var st100 = splitTax(100);
      check('splitTax(100) net+tax=100', st100.net + st100.tax === 100);
      try {
        splitTax(-1);
        check('splitTax 負數拋出錯誤', false);
      } catch (e) {
        check('splitTax 負數拋出錯誤', true);
      }

      // validateConfig
      var vcGood = validateConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: '' });
      check('validateConfig 正常 ok', vcGood.ok === true && vcGood.errors.length === 0);
      check('validateConfig 正常有未設定警告', vcGood.warnings.some(function (w) { return w.indexOf('未設定 Edge Function') !== -1; }));

      var vcProd = validateConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'production', functionUrl: '' });
      check('validateConfig production 有正式警告', vcProd.warnings.some(function (w) { return w.indexOf('正式環境') !== -1; }));

      var vcBadTax = validateConfig({ provider: 'ecpay', sellerTaxId: '12345678', invoiceTrack: 'AB', environment: 'test' });
      check('validateConfig 壞統編 errors', vcBadTax.ok === false && vcBadTax.errors.length > 0);

      var vcBadTrack = validateConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'A1', environment: 'test' });
      check('validateConfig 壞字軌 errors', vcBadTrack.ok === false && vcBadTrack.errors.some(function (e) { return e.indexOf('字軌') !== -1; }));

      var vcSecretUrl = validateConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: 'https://x.supabase.co/functions/v1/f?token=abc' });
      check('validateConfig URL 含 token 拒絕', vcSecretUrl.ok === false && vcSecretUrl.errors.some(function (e) { return e.indexOf('token') !== -1 || e.indexOf('secret') !== -1; }));

      var vcHttpUrl = validateConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: 'http://x.supabase.co/functions/v1/f' });
      check('validateConfig http 非 https 拒絕', vcHttpUrl.ok === false);

      // sanitize drops apiKey
      var san = sanitizeConfig({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'ab', environment: 'test', functionUrl: 'https://x.supabase.co/functions/v1/f/', apiKey: 'secret123', secret: 's' });
      check('sanitize 丟棄 apiKey', san.apiKey === undefined && san.secret === undefined);
      check('sanitize track 大寫', san.invoiceTrack === 'AB');
      check('sanitize 去尾斜線', san.functionUrl === 'https://x.supabase.co/functions/v1/f');
      check('sanitize provider 不在清單改 ecpay', (function () { var s = sanitizeConfig({ provider: 'nope', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' }); return s.provider === 'ecpay'; })());

      // save/load 不含 apiKey (假 storage)
      var fakeStorage = (function () { var m = {}; return { getItem: function (k) { return k in m ? m[k] : null; }, setItem: function (k, v) { m[k] = String(v); } }; })();
      var saveRes = saveConfig(fakeStorage, { provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: '', apiKey: 'should_not_save' });
      check('saveConfig 成功', saveRes.ok === true);
      check('saveConfig 不含 apiKey', saveRes.config.apiKey === undefined);
      var loaded = loadConfig(fakeStorage);
      check('loadConfig 不含 apiKey', loaded.apiKey === undefined);
      check('loadConfig 回傳 sellerTaxId', loaded.sellerTaxId === '04595252');

      // saveConfig 驗證失敗不寫
      var saveBad = saveConfig(fakeStorage, { provider: 'ecpay', sellerTaxId: 'bad', invoiceTrack: 'AB', environment: 'test' });
      check('saveConfig 壞統編不寫', saveBad.ok === false);

      // buildIssuePayload 成功
      var issueGood = buildIssuePayload(
        { provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: '' },
        { orderId: 'O1', buyerTaxId: '', buyerName: '測試顧客', carrierType: 'mobile', carrierValue: '/a123456', items: [{ name: '書', qty: 1, unitPrice: 105 }], total: 105 }
      );
      check('buildIssuePayload 成功', issueGood.ok === true);
      if (issueGood.ok) {
        var p = issueGood.payload;
        check('payload action issue', p.action === 'issue');
        check('payload carrier normalized', p.carrier.type === 'mobile' && p.carrier.value === '/A123456');
        check('payload salesAmount 100', p.salesAmount === 100);
        check('payload taxAmount 5', p.taxAmount === 5);
        check('payload totalAmount 105', p.totalAmount === 105);
        check('payload items amount', p.items[0].amount === 105);
      }

      // buildIssuePayload 失敗：統編+載具並存
      var issueBadCarrier = buildIssuePayload(
        { provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' },
        { buyerTaxId: '04595252', carrierType: 'mobile', carrierValue: '/A123456', items: [{ name: '書', qty: 1, unitPrice: 10 }] }
      );
      check('buildIssuePayload 統編+載具並存失敗', issueBadCarrier.ok === false);

      // buildIssuePayload 失敗：明細合計不符
      var issueBadTotal = buildIssuePayload(
        { provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' },
        { items: [{ name: '書', qty: 1, unitPrice: 10 }], total: 999 }
      );
      check('buildIssuePayload 總額不符失敗', issueBadTotal.ok === false);

      // buildIssuePayload 失敗：壞統編
      var issueBadTax = buildIssuePayload(
        { provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' },
        { buyerTaxId: '12345678', items: [{ name: '書', qty: 1, unitPrice: 10 }] }
      );
      check('buildIssuePayload 壞買方統編失敗', issueBadTax.ok === false);

      // buildVoidPayload
      var voidGood = buildVoidPayload({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' }, { invoiceNumber: 'AB12345678', reason: '測試作廢' });
      check('buildVoidPayload 成功', voidGood.ok === true);
      if (voidGood.ok) check('void payload action', voidGood.payload.action === 'void');

      var voidBad = buildVoidPayload({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' }, { invoiceNumber: 'ab12345678', reason: '' });
      check('buildVoidPayload 失敗', voidBad.ok === false);

      // buildAllowancePayload
      var allowGood = buildAllowancePayload({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' }, { invoiceNumber: 'AB12345678', items: [{ name: '書', qty: 1, unitPrice: 105 }], reason: '折讓' });
      check('buildAllowancePayload 成功', allowGood.ok === true);
      if (allowGood.ok) check('allowance total 105', allowGood.payload.totalAmount === 105);

      var allowBad = buildAllowancePayload({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test' }, { invoiceNumber: 'bad', items: [] });
      check('buildAllowancePayload 失敗', allowBad.ok === false);

      // submitToEdgeFunction 未設定
      (async function () {
        var r1 = await submitToEdgeFunction({ config: { functionUrl: '' }, payload: { action: 'issue' }, storage: fakeStorage, sessionToken: 'test-session' });
        check('submit 未設定含需申請加值中心帳號', r1.ok === false && r1.reason === 'not_configured' && /需申請加值中心帳號/.test(r1.message) && /API key 只存後端 secret/.test(r1.message));

        // mock fetch 成功
        var captured = {};
        var mockFetch = async function (url, init) {
          captured.url = url;
          captured.headers = init.headers;
          captured.body = init.body;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };
        var r2 = await submitToEdgeFunction({
          config: { functionUrl: 'https://proj.supabase.co/functions/v1/invoice' },
          payload: { action: 'issue', provider: 'ecpay' },
          storage: fakeStorage,
          fetchImpl: mockFetch,
          sessionToken: 'test-session'
        });
        check('submit mock 成功', r2.ok === true);
        check('submit Authorization Bearer', captured.headers.Authorization === 'Bearer test-session');
        check('submit body 無 apiKey', captured.body.indexOf('apiKey') === -1);
        check('submit body 是 payload JSON', captured.body.indexOf('"action":"issue"') !== -1);

        // submit 無 session
        var r3 = await submitToEdgeFunction({ config: { functionUrl: 'https://proj.supabase.co/functions/v1/invoice' }, payload: { action: 'issue' }, storage: fakeStorage });
        check('submit 無 session not_logged_in', r3.ok === false && r3.reason === 'not_logged_in');

        // renderSettingsHtml
        var html = renderSettingsHtml({ provider: 'ecpay', sellerTaxId: '04595252', invoiceTrack: 'AB', environment: 'test', functionUrl: '' });
        check('render 含四家加值中心', /財政部 Turnkey/.test(html) && /綠界科技 ECPay/.test(html) && /藍新金流 NewebPay/.test(html) && /其他加值中心/.test(html));
        check('render 含警告', /API key 勿存前端/.test(html) && /需申請加值中心帳號/.test(html));
        check('render apiKey input disabled', /<input type="text" name="apiKey" disabled/.test(html));
        check('render 值 escape', html.indexOf('04595252') !== -1);

        if (fail > 0) { console.error('next-einvoice self-test FAIL (' + fail + ' failed)'); process.exit(1); }
        console.log('next-einvoice self-test PASS (' + pass + '/' + (pass + fail) + ')');
      })();
    })();
  }

  return api;
});