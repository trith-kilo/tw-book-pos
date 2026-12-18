'use strict';
/* next11-insights-ui.js 知識達文化圖書銷售系統 — NEXT11 報表洞察 UI（獨立模組，未改 admin.html）
   作者/模型結果（誠實註明）：QQK 三路皆未產出可用完整草稿，PM 組裝。
     - NVIDIA qwen/qwen4-35b-a3b（free）：content 回空（helper max_tokens=64，finish_reason=length）。
     - AMD Qwen3.8-Flash-Next（free）：回空（None）；AMD Qwen4-35B-A3B（free）：僅回截斷的
       escapeHtml 片段（helper max_tokens=256），其跳脫字元集（& < > " '）已採入下方實作。
     - Kilo nemotron-3.5-lightning:free：免費清單已輪替，Model not found，未改用付費模型。
   用途：window.Next11InsightsUI.mount(el, {storage}) 渲染 NEXT10 洞察。
     依賴全域 NextInsights.analyze(sales, catalog, opts)
       -> {sufficient, insights:[{type,severity,title,evidence,action}], note, sample}
     （next-insights.js 須先載入；未載入時顯示錯誤態，不假裝有資料。）
   資料：唯讀 localStorage twBookPosSalesV1 / twBookPosCatalogV1，只呼叫 getItem、絕不寫入。
   權限：sessionStorage twBookPosRoleV1；'staff'（及任何非 'admin' 的非空值）不顯示
     毛利洞察（type='margin_anomaly'），且不顯示被隱藏的筆數，避免洩漏是否存在毛利異常。
     缺值比照 admin.html 既有慣例視為 'admin'。誠實限制：此為本機介面層控管，
     可被開發者工具繞過，非後端權限；毛利數字本身仍在本機資料中。
   置信度：洞察門檻為經驗值（趨勢 ±10/20%、毛利率 <10% 等），非統計檢定、無信賴區間，
     UI 明示此說明與樣本天數；資料不足（sufficient=false）顯示空態，不編造結論。
   安全/版面：所有動態文字經 escapeHtml 跳脫；CSS 全 scoped（n11- 前綴）、
     max-width:100% + overflow-wrap:anywhere + flex-wrap，手機不跑版、不用表格。
   誠實限制：未做真瀏覽器點擊測試（node self-test 以 fake DOM/storage 驗證邏輯）。 */

;(function (root) {
  var SALES_KEY = 'twBookPosSalesV1';
  var CATALOG_KEY = 'twBookPosCatalogV1';
  var ROLE_KEY = 'twBookPosRoleV1';
  var MARGIN_TYPE = 'margin_anomaly';
  var DISCLAIMER = '置信度說明：本頁洞察由本機規則引擎以經驗門檻判定' +
    '（例如營收趨勢 ±10/20%、毛利率 <10%、安全庫存量），非統計檢定、無信賴區間，' +
    '僅供營運參考；樣本天數不足時請勿過度解讀。';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* 只有 admin（或缺值，比照 admin.html 慣例）可看毛利；staff 與其他非空值一律過濾 */
  function canSeeMargin(role) { return !role || role === 'admin'; }
  function filterForRole(insights, role) {
    var list = Array.isArray(insights) ? insights : [];
    if (canSeeMargin(role)) return list.slice();
    return list.filter(function (x) { return x && x.type !== MARGIN_TYPE; });
  }

  function severityLabel(sev) {
    if (sev === 'alert') return '警示';
    if (sev === 'warn') return '注意';
    return '資訊';
  }
  function typeLabel(type) {
    var map = {
      revenue_trend: '營收趨勢', hot_sellers: '熱銷品項', slow_moving: '滯銷品項',
      low_stock_hot: '低庫存熱銷', avg_order_value: '客單價',
      payment_mix: '付款方式', margin_anomaly: '毛利異常'
    };
    return map[type] || String(type || '洞察');
  }

  /* evidence 泛用呈現：只顯示數字/短字串證據，巢狀清單限 10 筆，避免爆版 */
  function fmtVal(v) {
    if (v == null) return '—';
    if (typeof v === 'number') return isFinite(v) ? String(Math.round(v * 100) / 100) : '—';
    if (typeof v === 'boolean') return v ? '是' : '否';
    return String(v);
  }
  function evidenceRows(evidence) {
    var rows = [];
    if (!evidence || typeof evidence !== 'object') return rows;
    Object.keys(evidence).forEach(function (k) {
      var v = evidence[k];
      if (Array.isArray(v)) {
        v.slice(0, 10).forEach(function (item, i) {
          if (item && typeof item === 'object') {
            var parts = Object.keys(item).filter(function (f) {
              return item[f] == null || typeof item[f] !== 'object';
            }).map(function (f) { return f + '=' + fmtVal(item[f]); });
            rows.push({ k: k + '[' + (i + 1) + ']', v: parts.join('，') });
          } else {
            rows.push({ k: k + '[' + (i + 1) + ']', v: fmtVal(item) });
          }
        });
        if (v.length > 10) rows.push({ k: k, v: '…共 ' + v.length + ' 筆，僅顯示前 10 筆' });
      } else if (v && typeof v === 'object') {
        Object.keys(v).forEach(function (f) {
          if (v[f] == null || typeof v[f] !== 'object') {
            rows.push({ k: k + '.' + f, v: fmtVal(v[f]) });
          }
        });
      } else {
        rows.push({ k: k, v: fmtVal(v) });
      }
    });
    return rows;
  }

  var CSS = [
    '.n11-wrap{box-sizing:border-box;max-width:100%;font-size:14px;line-height:1.55;color:inherit}',
    '.n11-wrap *{box-sizing:border-box;max-width:100%}',
    '.n11-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px}',
    '.n11-title{font-size:16px;font-weight:700;overflow-wrap:anywhere}',
    '.n11-btn{cursor:pointer;border:1px solid #888;border-radius:6px;padding:6px 14px;background:transparent;color:inherit;font-size:14px;min-height:36px}',
    '.n11-meta,.n11-note{overflow-wrap:anywhere;word-break:break-word;margin:4px 0}',
    '.n11-badge{display:inline-block;border:1px solid #888;border-radius:999px;padding:1px 10px;margin-right:6px;font-size:12px;white-space:nowrap}',
    '.n11-disclaimer{border:1px dashed #b58900;border-radius:8px;padding:8px 10px;margin:8px 0;overflow-wrap:anywhere}',
    '.n11-empty,.n11-error{border:1px solid #888;border-radius:8px;padding:16px 12px;text-align:center;overflow-wrap:anywhere}',
    '.n11-error{border-color:#c0392b;color:#c0392b}',
    '.n11-card{border:1px solid #bbb;border-left:6px solid #888;border-radius:8px;padding:10px 12px;margin:8px 0;overflow-wrap:anywhere;word-break:break-word}',
    '.n11-card.n11-alert{border-left-color:#c0392b}',
    '.n11-card.n11-warn{border-left-color:#e67e22}',
    '.n11-card.n11-info{border-left-color:#2e86c1}',
    '.n11-card h4{margin:0 0 4px;font-size:15px;overflow-wrap:anywhere}',
    '.n11-ev{display:flex;flex-wrap:wrap;gap:4px 16px;margin:6px 0;padding:0;list-style:none}',
    '.n11-ev li{overflow-wrap:anywhere;word-break:break-word}',
    '.n11-action{margin:6px 0 0;overflow-wrap:anywhere}',
    '@media (max-width:480px){.n11-head{flex-direction:column;align-items:stretch}',
    '.n11-btn{width:100%}.n11-ev{flex-direction:column;gap:2px}}'
  ].join('\n');

  function ensureStyle(doc) {
    if (!doc || !doc.createElement || !doc.head) return;
    if (doc.getElementById && doc.getElementById('n11-insights-style')) return;
    var st = doc.createElement('style');
    st.id = 'n11-insights-style';
    st.textContent = CSS;
    doc.head.appendChild(st);
  }

  /* 純渲染：view = {state:'ok'|'empty'|'error', message?, result?, role, updatedAt?} */
  function renderHtml(view) {
    view = view || {};
    var role = view.role || '';
    var head = '<div class="n11-head"><span class="n11-title">報表洞察</span>' +
      '<button type="button" class="n11-btn" data-n11-refresh="1">重新整理</button></div>';
    var disclaimer = '<div class="n11-disclaimer">' + escapeHtml(DISCLAIMER) + '</div>';
    var roleNote = canSeeMargin(role) ? '' :
      '<p class="n11-note">目前為店員模式：毛利相關洞察不顯示。</p>';
    var updated = view.updatedAt ?
      '<p class="n11-meta">更新時間：' + escapeHtml(view.updatedAt) + '</p>' : '';

    if (view.state === 'error') {
      return '<div class="n11-wrap">' + head + updated +
        '<div class="n11-error" role="alert">洞察載入失敗：' +
        escapeHtml(view.message || '未知錯誤') +
        '<br>請確認資料未損壞後按「重新整理」再試；原始銷售/目錄資料未被修改。</div>' +
        disclaimer + '</div>';
    }

    var result = view.result || {};
    var insights = filterForRole(result.insights, role);
    var sample = result.sample || {};
    var sampleLine = '<p class="n11-meta"><span class="n11-badge">' +
      (result.sufficient ? '樣本充足' : '樣本不足') + '</span>' +
      '樣本：' + escapeHtml(fmtVal(sample.orders)) + ' 筆訂單、' +
      escapeHtml(fmtVal(sample.days)) + ' 天' +
      (sample.from || sample.to ?
        '（' + escapeHtml(sample.from || '—') + ' ～ ' + escapeHtml(sample.to || '—') + '）' : '') +
      '</p>';
    var note = result.note ?
      '<p class="n11-note">' + escapeHtml(result.note) + '</p>' : '';

    if (!insights.length) {
      var emptyMsg = result.sufficient
        ? '目前沒有觸發任何洞察規則，營運指標在經驗門檻內。'
        : '尚無足夠銷售資料產生洞察。累積銷售紀錄（建議至少 14 天）後再回來查看，' +
          '在此之前不編造結論。';
      return '<div class="n11-wrap">' + head + updated + sampleLine + note + roleNote +
        '<div class="n11-empty">' + escapeHtml(emptyMsg) + '</div>' +
        disclaimer + '</div>';
    }

    var cards = insights.map(function (x) {
      var sev = (x.severity === 'alert' || x.severity === 'warn') ? x.severity : 'info';
      var rows = evidenceRows(x.evidence).map(function (r) {
        return '<li>' + escapeHtml(r.k) + '：' + escapeHtml(r.v) + '</li>';
      }).join('');
      return '<article class="n11-card n11-' + sev + '">' +
        '<h4><span class="n11-badge">' + escapeHtml(severityLabel(sev)) + '</span>' +
        '<span class="n11-badge">' + escapeHtml(typeLabel(x.type)) + '</span>' +
        escapeHtml(x.title || '') + '</h4>' +
        (rows ? '<ul class="n11-ev">' + rows + '</ul>' : '') +
        (x.action ? '<p class="n11-action">建議動作：' + escapeHtml(x.action) + '</p>' : '') +
        '</article>';
    }).join('');

    return '<div class="n11-wrap">' + head + updated + sampleLine + note + roleNote +
      cards + disclaimer + '</div>';
  }

  function readJson(storage, key, fallback) {
    var raw = storage.getItem(key); // 唯讀：只 getItem
    if (raw == null || raw === '') return fallback;
    if (typeof raw === 'object') return raw;
    return JSON.parse(raw); // 損壞時 throw，由 buildView 轉錯誤態
  }

  /* 組 view（不碰 DOM，可測）：opts {storage, sessionStorage, analyze, role} */
  function buildView(opts) {
    opts = opts || {};
    var storage = opts.storage ||
      (typeof localStorage !== 'undefined' ? localStorage : null);
    var session = opts.sessionStorage ||
      (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
    var analyze = opts.analyze ||
      (root.NextInsights && root.NextInsights.analyze);
    var role = opts.role;
    if (role == null && session) {
      try { role = session.getItem(ROLE_KEY) || ''; } catch (e) { role = 'staff'; }
    }
    var base = { role: role || '', updatedAt: new Date().toLocaleString('zh-TW') };
    if (!storage || typeof storage.getItem !== 'function') {
      base.state = 'error'; base.message = '找不到可讀取的儲存空間（localStorage）。';
      return base;
    }
    if (typeof analyze !== 'function') {
      base.state = 'error';
      base.message = '洞察引擎未載入：請先載入 next-insights.js（NextInsights.analyze）。';
      return base;
    }
    var sales, catalog;
    try { sales = readJson(storage, SALES_KEY, []); }
    catch (e) {
      base.state = 'error';
      base.message = '銷售資料（' + SALES_KEY + '）格式損壞，無法解析。';
      return base;
    }
    try { catalog = readJson(storage, CATALOG_KEY, {}); }
    catch (e2) {
      base.state = 'error';
      base.message = '書目資料（' + CATALOG_KEY + '）格式損壞，無法解析。';
      return base;
    }
    if (!Array.isArray(sales)) sales = [];
    try {
      base.result = analyze(sales, catalog, opts.analyzeOpts || {});
    } catch (e3) {
      base.state = 'error';
      base.message = '洞察分析執行失敗：' + (e3 && e3.message ? e3.message : e3);
      return base;
    }
    if (!base.result || typeof base.result !== 'object') {
      base.state = 'error'; base.message = '洞察分析回傳格式異常。';
      return base;
    }
    base.state = filterForRole(base.result.insights, base.role).length ? 'ok' : 'empty';
    return base;
  }

  /* mount(el, {storage, sessionStorage, analyze, role, analyzeOpts}) -> {refresh, destroy} | null */
  function mount(el, opts) {
    opts = opts || {};
    var node = el;
    if (typeof el === 'string' && typeof document !== 'undefined') {
      node = document.getElementById(el);
    }
    if (!node || typeof node !== 'object') return null;
    if (typeof document !== 'undefined') ensureStyle(document);

    function refresh() {
      node.innerHTML = renderHtml(buildView(opts));
      return node;
    }
    function onClick(ev) {
      var t = ev && ev.target;
      while (t && t !== node) {
        if (t.getAttribute && t.getAttribute('data-n11-refresh')) { refresh(); return; }
        t = t.parentNode;
      }
      if (t === node && node.getAttribute && node.getAttribute('data-n11-refresh')) refresh();
    }
    if (typeof node.addEventListener === 'function') {
      node.addEventListener('click', onClick);
    }
    refresh();
    return {
      refresh: refresh,
      destroy: function () {
        if (typeof node.removeEventListener === 'function') {
          node.removeEventListener('click', onClick);
        }
        node.innerHTML = '';
      }
    };
  }

  var api = {
    mount: mount,
    renderHtml: renderHtml,
    buildView: buildView,
    escapeHtml: escapeHtml,
    filterForRole: filterForRole,
    canSeeMargin: canSeeMargin,
    DISCLAIMER: DISCLAIMER,
    _css: CSS
  };
  root.Next11InsightsUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);

/* node self-test：node next11-insights-ui.js */
if (typeof require !== 'undefined' && typeof module !== 'undefined' &&
    require.main === module) {
  var assert = require('assert');
  var UI = module.exports;

  /* escape */
  assert.strictEqual(UI.escapeHtml('<script>alert("x")&\'</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&amp;&#39;&lt;/script&gt;');
  assert.strictEqual(UI.escapeHtml(null), '');

  /* staff 過濾：margin_anomaly 移除、其他保留、不改原陣列；admin/缺值全看 */
  var sampleInsights = [
    { type: 'margin_anomaly', severity: 'alert', title: '毛利異常標題', evidence: { count: 1 }, action: '調價' },
    { type: 'hot_sellers', severity: 'info', title: '熱銷', evidence: {}, action: '補貨' }
  ];
  assert.strictEqual(UI.filterForRole(sampleInsights, 'staff').length, 1);
  assert.strictEqual(UI.filterForRole(sampleInsights, 'staff')[0].type, 'hot_sellers');
  assert.strictEqual(UI.filterForRole(sampleInsights, 'admin').length, 2);
  assert.strictEqual(UI.filterForRole(sampleInsights, '').length, 2);
  assert.strictEqual(UI.filterForRole(sampleInsights, 'unknown-role').length, 1);
  assert.strictEqual(sampleInsights.length, 2, 'filter 不改原陣列');

  function fakeStorage(map) {
    return {
      map: map, writes: 0,
      getItem: function (k) { return k in map ? map[k] : null; },
      setItem: function () { this.writes++; throw new Error('唯讀模組不應寫入'); }
    };
  }
  var NextInsights = require('./next-insights.js');

  /* 空態：無銷售資料 -> empty + 空態文案 + 經驗門檻/非統計檢定明示 + 重新整理鈕 */
  var emptyStore = fakeStorage({});
  var emptyView = UI.buildView({ storage: emptyStore, analyze: NextInsights.analyze, role: 'admin' });
  assert.strictEqual(emptyView.state, 'empty');
  var emptyHtml = UI.renderHtml(emptyView);
  assert.ok(emptyHtml.indexOf('尚無足夠銷售資料') !== -1, '空態文案');
  assert.ok(emptyHtml.indexOf('經驗門檻') !== -1 && emptyHtml.indexOf('非統計檢定') !== -1, '置信度明示');
  assert.ok(emptyHtml.indexOf('data-n11-refresh') !== -1, '重新整理按鈕');
  assert.strictEqual(emptyStore.writes, 0, '唯讀不寫入');

  /* 錯誤態：JSON 損壞 / 引擎未載入 / analyze throw，皆不 crash */
  var badView = UI.buildView({
    storage: fakeStorage({ twBookPosSalesV1: '{壞掉' }),
    analyze: NextInsights.analyze, role: 'admin'
  });
  assert.strictEqual(badView.state, 'error');
  assert.ok(UI.renderHtml(badView).indexOf('洞察載入失敗') !== -1);
  assert.strictEqual(UI.buildView({ storage: fakeStorage({}), analyze: null, role: 'admin' }).state,
    typeof NextInsights !== 'undefined' && globalThis.NextInsights ? 'empty' : 'error');
  var throwView = UI.buildView({
    storage: fakeStorage({}), role: 'admin',
    analyze: function () { throw new Error('boom'); }
  });
  assert.strictEqual(throwView.state, 'error');
  assert.ok(UI.renderHtml(throwView).indexOf('boom') !== -1);

  /* XSS：title/evidence/action 內的標籤全跳脫 */
  var xssHtml = UI.renderHtml({
    state: 'ok', role: 'admin',
    result: {
      sufficient: true, note: '<b>note</b>', sample: { orders: 1, days: 14 },
      insights: [{
        type: 'hot_sellers', severity: 'warn',
        title: '<script>alert(1)</script>',
        evidence: { top: '<img src=x onerror=alert(1)>' },
        action: '"><svg onload=alert(1)>'
      }]
    }
  });
  assert.ok(xssHtml.indexOf('<script>') === -1 && xssHtml.indexOf('<img') === -1 &&
    xssHtml.indexOf('<svg') === -1, 'XSS 全跳脫');
  assert.ok(xssHtml.indexOf('&lt;script&gt;') !== -1);

  /* staff 渲染看不到毛利、admin 看得到；staff 不洩漏隱藏筆數 */
  var marginResult = {
    sufficient: true, note: '', sample: { orders: 5, days: 14 },
    insights: sampleInsights
  };
  var staffHtml = UI.renderHtml({ state: 'ok', role: 'staff', result: marginResult });
  assert.ok(staffHtml.indexOf('毛利異常標題') === -1, 'staff 不見毛利洞察');
  assert.ok(staffHtml.indexOf('店員模式') !== -1);
  assert.ok(UI.renderHtml({ state: 'ok', role: 'admin', result: marginResult })
    .indexOf('毛利異常標題') !== -1, 'admin 見毛利洞察');

  /* 真引擎整合：低毛利合成資料，admin 有 margin_anomaly、staff 被過濾 */
  var sales = [], i;
  for (i = 0; i < 14; i++) {
    sales.push({
      date: '2026-12-' + ('0' + (i + 1)).slice(-2), total: 400, payment: '現金',
      items: [{ isbn: 'B001', title: '低毛利書B', qty: 1, unit_price: 400, amount: 400 }]
    });
  }
  var store = fakeStorage({
    twBookPosSalesV1: JSON.stringify(sales),
    twBookPosCatalogV1: JSON.stringify({
      B001: { title: '低毛利書B', stock: 20, price: 400, cost: 380 }
    })
  });
  var adminView = UI.buildView({ storage: store, analyze: NextInsights.analyze, role: 'admin' });
  assert.ok(adminView.result.insights.some(function (x) { return x.type === 'margin_anomaly'; }),
    '真引擎產毛利洞察');
  var staffView = UI.buildView({ storage: store, analyze: NextInsights.analyze, role: 'staff' });
  assert.ok(UI.renderHtml(staffView).indexOf('毛利率低於') === -1, 'staff 渲染無毛利內容');
  assert.strictEqual(store.writes, 0);

  /* mount + 重新整理：fake DOM，點擊委派觸發重讀 */
  var listeners = {};
  var fakeEl = {
    innerHTML: '',
    addEventListener: function (t, fn) { listeners[t] = fn; },
    removeEventListener: function (t) { delete listeners[t]; }
  };
  var mountStore = fakeStorage({});
  var handle = UI.mount(fakeEl, { storage: mountStore, analyze: NextInsights.analyze, role: 'staff' });
  assert.ok(handle && fakeEl.innerHTML.indexOf('尚無足夠銷售資料') !== -1, 'mount 空態');
  mountStore.map.twBookPosSalesV1 = JSON.stringify(sales);
  mountStore.map.twBookPosCatalogV1 = store.map.twBookPosCatalogV1;
  listeners.click({ target: { getAttribute: function (k) {
    return k === 'data-n11-refresh' ? '1' : null;
  }, parentNode: fakeEl } });
  assert.ok(fakeEl.innerHTML.indexOf('尚無足夠銷售資料') === -1, '重新整理後更新');
  assert.ok(fakeEl.innerHTML.indexOf('毛利率低於') === -1, 'staff 重新整理後仍無毛利');
  handle.destroy();
  assert.strictEqual(fakeEl.innerHTML, '');
  assert.strictEqual(UI.mount(null, {}), null, '無容器回 null 不 crash');

  /* 手機不跑版 CSS 關鍵字 */
  assert.ok(UI._css.indexOf('max-width:100%') !== -1 &&
    UI._css.indexOf('overflow-wrap:anywhere') !== -1 &&
    UI._css.indexOf('flex-wrap:wrap') !== -1 &&
    UI._css.indexOf('@media (max-width:480px)') !== -1, '手機 CSS');

  console.log('next11-insights-ui self-test PASS ' +
    '(escape/空態/錯誤態/staff過濾/XSS/唯讀/mount重新整理/手機CSS)');
}
