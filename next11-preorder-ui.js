'use strict';
/* next11-preorder-ui.js 知識達文化圖書銷售系統 NEXT11：客訂追蹤看板 UI（🦁OP獅團份）
   掛載方式（admin 整合由 PM 另行接，本檔不改 admin.html）：
     <script src="next-preorder-track.js"></script>
     <script src="next11-preorder-ui.js"></script>
     Next11PreorderUI.mount(document.getElementById('preorderBoard'),
       { storage: window.localStorage, onNotify: function (ev) {} });
   opts：{ storage（localStorage 相容 getItem/setItem，預設 window.localStorage）、
           role（'admin'|'staff' 字串或函式；未給讀 sessionStorage twBookPosRoleV1，
                 皆無預設 admin，與既有 admin role() 一致）、
           now（Date/毫秒/ISO 或函式，測試用）、
           onNotify（通知事件 sink，見下）、track（注入 NextPreorderTrack，測試用）、
           key（預設 twBookPosPreordersV1）、
           window/eventTarget（注入事件目標，測試用；未給用全域 window） }
   mount 回傳 { refresh, destroy }。
   即時同步：mount 時監聽 window 'twBookPosPreordersChanged'（同頁上方客訂
   建立/變更後由建立端 dispatch）與 'storage'（key=twBookPosPreordersV1，
   跨分頁變更；key 為 null 的 clear() 亦同步），觸發 refresh 免重載；
   destroy 移除兩監聽。無 window/addEventListener（假 DOM/Node）時靜默略過不 throw。

   依賴 NEXT10 next-preorder-track.js 全域 NextPreorderTrack
   （create/transition/isOverdue/listOverdue/notifyEvent/summary，狀態
   ordered→supplier_ordered→arrived→notified→picked，任一未取貨→cancelled）。
   track 缺席時用本檔內建同表 fallback（transition/summary/isOverdue/notifyEvent），
   看板不因載入順序整個掛掉；有 track 時一律優先用 track，不另搞一套狀態機。

   軍師條件落實：
   - 空態/錯誤態：無客訂顯示空態；JSON 損壞/非陣列/含非物件條目/storage 讀寫失敗
     顯示錯誤態且「不覆寫」原資料（附重新載入鈕），不假裝沒事。
   - 權限：staff 可看、可推進（supplier_ordered/arrived/notified/picked），
     不可取消（不渲染取消鈕，且 click handler 再驗一次，偽造點擊也擋）；
     取消僅 admin。未知角色唯讀（無任何動作鈕）。
     誠實限制：本機介面控管可被開發者工具繞過，非後端授權。
   - 舊 phone 清除遷移：載入時把完整 phone 轉 phoneMasked（***末3碼）並刪除
     phone 欄位寫回；phoneMasked 若誤存完整號碼一併遮罩。遷移有變更才寫回。
     整合注意：舊 admin 到貨待通知列讀 p.phone，遷移後該欄不存在，
     PM 接看板時該列應改讀 phoneMasked，否則顯示空白。
   - 逾期標記：track.isOverdue 判定，卡片加「逾期」徽章並排最前，summary 計逾期數。
   - 通知去重：推進到 arrived/notified（或按「產生到貨通知事件」）且有 onNotify 時，
     經 track.notifyEvent 產事件（同單同狀態重複回 null）＋本 mount session 內
     orderId+status 已送集合雙重去重；事件標記隨訂單寫回，下次載入也不重產。
     未給 onNotify 時不呼叫 notifyEvent、不消耗去重標記，留給下游 outbox 補產。
     本檔只產事件物件、不真送、不連網、無 secret；事件只帶遮罩電話。
   - transition 失敗（非法轉移/權限/找不到訂單）顯示錯誤且不寫入 storage：
     先 clone 訂單轉移成功才替換並 persist，失敗連遷移也不順手寫。
   - XSS：所有插值（書名/客戶/id/電話/日期/狀態）一律 escapeHtml，qty 強制數字。
   - 手機卡片式：scoped style、卡片 grid、窄螢幕單欄、按鈕 min-height 44px。

   🦁OP獅團代打紀錄（誠實註明）：2026-12-18 經 custom.openrouter 呼叫
   nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free 兩次產草稿（glm 429 改 nano-omni），
   兩次皆回空 content（helper max_tokens 256 全被 reasoning 吃掉，content=None，
   3.31s/3.42s），無可用草稿；本檔由 PM（三多利）依軍師條件直接撰寫並自測。 */
var N11_KEY = 'twBookPosPreordersV1';
var N11_STATUSES = ['ordered', 'supplier_ordered', 'arrived', 'notified', 'picked', 'cancelled'];
var N11_LABELS = {
  ordered: '已訂', supplier_ordered: '已向供應商訂', arrived: '到貨',
  notified: '已通知', picked: '已取貨', cancelled: '已取消'
};
var N11_NEXT = {
  ordered: 'supplier_ordered', supplier_ordered: 'arrived',
  arrived: 'notified', notified: 'picked'
};
var N11_ACTION_LABELS = {
  supplier_ordered: '標記已向供應商訂', arrived: '標記到貨',
  notified: '標記已通知', picked: '標記已取貨', cancelled: '取消客訂'
};
var N11_DAY_MS = 86400000;

function n11Str(v) { return v == null ? '' : String(v).trim(); }
function n11EscapeHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
/* 與 NEXT10 ptMaskPhone 同規則：只留末 3 碼，不足 4 碼一律 ***，已遮罩冪等。 */
function n11MaskPhone(phone) {
  var raw = String(phone == null ? '' : phone).trim();
  if (/^\*\*\*\d{3}$/.test(raw)) return raw;
  var digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return digits ? '***' : '';
  return '***' + digits.slice(-3);
}
function n11Clone(o) { return JSON.parse(JSON.stringify(o)); }

/* migrateOrders(orders)：純函式，不改輸入。回 {orders, changed, migratedCount}。
   每筆：有 phone 欄位 → 無 phoneMasked 時以遮罩值補上（已有則保留原遮罩），
   一律 delete phone；phoneMasked 誤存完整號碼 → 遮罩。 */
function n11MigrateOrders(orders) {
  var list = Array.isArray(orders) ? orders : [];
  var changed = false, count = 0;
  var out = list.map(function (o) {
    if (!o || typeof o !== 'object') return o;
    var copy = {};
    Object.keys(o).forEach(function (k) { copy[k] = o[k]; });
    var touched = false;
    if (Object.prototype.hasOwnProperty.call(copy, 'phone')) {
      var masked = n11MaskPhone(copy.phone);
      if (!n11Str(copy.phoneMasked) && masked) copy.phoneMasked = masked;
      delete copy.phone;
      touched = true;
    }
    if (n11Str(copy.phoneMasked) && !/^\*\*\*\d{3}$/.test(n11Str(copy.phoneMasked))) {
      copy.phoneMasked = n11MaskPhone(copy.phoneMasked);
      touched = true;
    }
    if (touched) { changed = true; count += 1; }
    return copy;
  });
  return { orders: out, changed: changed, migratedCount: count };
}

/* nextActions(status, role)：合法下一步。admin 含 cancelled；staff 僅推進；
   其他角色（含未知）唯讀回 []；終態/未知狀態回 []。 */
function n11NextActions(status, role) {
  var s = n11Str(status), r = n11Str(role).toLowerCase();
  if (N11_STATUSES.indexOf(s) === -1 || s === 'picked' || s === 'cancelled') return [];
  if (r !== 'admin' && r !== 'staff') return [];
  var acts = [{ action: N11_NEXT[s], label: N11_ACTION_LABELS[N11_NEXT[s]], danger: false }];
  if (r === 'admin') acts.push({ action: 'cancelled', label: N11_ACTION_LABELS.cancelled, danger: true });
  return acts;
}

/* ---- track 缺席 fallback（與 NEXT10 同規則的最小版） ---- */
function n11FallbackTransition(order, action, now) {
  var current = n11Str(order && order.status), target = n11Str(action);
  var allowed = [];
  if (N11_NEXT[current]) allowed.push(N11_NEXT[current]);
  if (current && current !== 'picked' && current !== 'cancelled'
      && N11_STATUSES.indexOf(current) !== -1) allowed.push('cancelled');
  if (allowed.indexOf(target) === -1) {
    throw new Error('非法狀態轉換：' + (current || '(空)') + ' 不可直接轉移至 ' + target
      + '；合法下一步：' + (allowed.join(' / ') || '（無，終態）'));
  }
  var at = new Date(now == null ? Date.now()
    : (now instanceof Date ? now.getTime() : (typeof now === 'number' ? now : Date.parse(now)))).toISOString();
  if (!Array.isArray(order.history)) order.history = [];
  order.status = target;
  order.history.push({ status: target, at: at });
  order.updatedAt = at;
  if (target === 'supplier_ordered') order.supplierOrderedAt = at;
  if (target === 'arrived') { order.arrivedAt = at; order.arrivedDate = at.slice(0, 10); }
  if (target === 'notified') {
    if (!order.notifiedAt) order.notifiedAt = at;
    if (order.notifiedEventStatus !== 'notified') order.notifiedEventPending = true;
  }
  if (target === 'picked') order.pickedAt = at;
  if (target === 'cancelled') order.cancelledAt = at;
  return order;
}
function n11TimeMs(v) {
  if (v == null || v === '') return null;
  var t = v instanceof Date ? v.getTime() : (typeof v === 'number' ? v : Date.parse(String(v)));
  return isNaN(t) ? null : t;
}
function n11FallbackIsOverdue(order, now) {
  if (!order || typeof order !== 'object') return false;
  var s = n11Str(order.status);
  var nowMs = n11TimeMs(now == null ? Date.now() : now);
  var base = null, limit = null;
  if (s === 'arrived' || s === 'notified') {
    base = n11TimeMs(order.arrivedAt) || n11TimeMs(order.arrivedDate)
      || n11TimeMs(order.notifiedAt) || n11TimeMs(order.createdAt) || n11TimeMs(order.date);
    limit = 7;
  } else if (s === 'ordered' || s === 'supplier_ordered') {
    base = n11TimeMs(order.createdAt) || n11TimeMs(order.date);
    limit = 14;
  } else return false;
  if (base == null || nowMs == null) return false;
  return (nowMs - base) > limit * N11_DAY_MS;
}
function n11FallbackSummary(orders, now) {
  var out = { total: 0, ordered: 0, supplier_ordered: 0, arrived: 0, notified: 0, picked: 0, cancelled: 0, overdue: 0 };
  (Array.isArray(orders) ? orders : []).forEach(function (o) {
    out.total += 1;
    var s = o && n11Str(o.status);
    if (N11_STATUSES.indexOf(s) !== -1) out[s] += 1;
    if (n11FallbackIsOverdue(o, now)) out.overdue += 1;
  });
  return out;
}
function n11FallbackNotifyEvent(order, now) {
  if (!order || typeof order !== 'object') return null;
  var s = n11Str(order.status);
  if (s !== 'arrived' && s !== 'notified') return null;
  if (order.notifiedEventStatus === s) return null;
  if (order.notifiedAt && !order.notifiedEventStatus && !order.notifiedEventPending) return null;
  if (!order.notifiedAt) order.notifiedAt = new Date(n11TimeMs(now == null ? Date.now() : now)).toISOString();
  order.notifiedEventStatus = s;
  order.notifiedEventPending = false;
  return { type: 'preorder_arrived', orderId: String(order.id || ''),
    title: String(order.title || ''), phoneMasked: n11MaskPhone(order.phoneMasked) };
}

function n11ResolveTrack(opts) {
  if (opts && Object.prototype.hasOwnProperty.call(opts, 'track')) return opts.track || null;
  if (typeof window !== 'undefined' && window.NextPreorderTrack) return window.NextPreorderTrack;
  if (typeof globalThis !== 'undefined' && globalThis.NextPreorderTrack) return globalThis.NextPreorderTrack;
  if (typeof require !== 'undefined' && typeof module !== 'undefined') {
    try { return require('./next-preorder-track.js'); } catch (e) { return null; }
  }
  return null;
}
function n11ResolveStorage(opts) {
  var st = opts && opts.storage;
  if (!st && typeof window !== 'undefined') st = window.localStorage;
  if (!st) return null;
  if (typeof st.getItem === 'function' && typeof st.setItem === 'function') return st;
  if (typeof st === 'object') { /* plain object map 轉接 */
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(st, k) ? st[k] : null; },
      setItem: function (k, v) { st[k] = String(v); }
    };
  }
  return null;
}
function n11ResolveRole(opts) {
  var r = null;
  try {
    if (opts && typeof opts.role === 'function') r = opts.role();
    else if (opts && opts.role != null) r = opts.role;
    else if (opts && typeof opts.getRole === 'function') r = opts.getRole();
    else if (typeof sessionStorage !== 'undefined') r = sessionStorage.getItem('twBookPosRoleV1');
  } catch (e) { r = null; }
  r = n11Str(r).toLowerCase();
  if (!r) return 'admin'; /* 與既有 admin role() 預設一致 */
  return (r === 'admin' || r === 'staff') ? r : 'viewer';
}
function n11ResolveNow(opts) {
  var n = opts && opts.now;
  return typeof n === 'function' ? n() : n;
}

/* loadOrders：回 {orders} 或 {error}。損壞/非陣列/非物件條目一律 error、不覆寫。 */
function n11LoadOrders(storage, key) {
  var raw;
  try { raw = storage.getItem(key); }
  catch (e) { return { error: '讀取客訂資料失敗：' + (e && e.message ? e.message : e) }; }
  if (raw == null || raw === '') return { orders: [] };
  var parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) { return { error: '客訂資料損壞（JSON 解析失敗），未覆寫原資料：' + e.message }; }
  if (!Array.isArray(parsed)) return { error: '客訂資料格式錯誤（應為陣列），未覆寫原資料。' };
  for (var i = 0; i < parsed.length; i++) {
    if (!parsed[i] || typeof parsed[i] !== 'object' || Array.isArray(parsed[i])) {
      return { error: '客訂資料含非物件條目（第 ' + (i + 1) + ' 筆），未覆寫原資料。' };
    }
  }
  return { orders: parsed };
}

var N11_STYLE = '<style>'
  + '.n11po{font-family:inherit;color:inherit}'
  + '.n11po-sum{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}'
  + '.n11po-chip{border:1px solid #ccc;border-radius:999px;padding:2px 10px;font-size:13px}'
  + '.n11po-chip b{font-size:15px}'
  + '.n11po-chip-over{border-color:#c0392b;color:#c0392b;font-weight:700}'
  + '.n11po-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}'
  + '.n11po-card{border:1px solid #ddd;border-radius:10px;padding:12px;background:var(--card,#fff)}'
  + '.n11po-card-over{border-color:#c0392b;box-shadow:inset 3px 0 0 #c0392b}'
  + '.n11po-title{font-weight:700;font-size:16px;margin:0 0 4px;word-break:break-word}'
  + '.n11po-meta{font-size:13px;color:#555;line-height:1.6;word-break:break-word}'
  + '.n11po-badge{display:inline-block;border-radius:4px;padding:1px 7px;font-size:12px;background:#eef;color:#224;margin-right:4px}'
  + '.n11po-badge-over{background:#c0392b;color:#fff;font-weight:700}'
  + '.n11po-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}'
  + '.n11po-btn{min-height:44px;padding:8px 14px;border:1px solid #888;border-radius:8px;background:#fff;cursor:pointer;font-size:14px}'
  + '.n11po-btn-danger{border-color:#c0392b;color:#c0392b}'
  + '.n11po-empty,.n11po-error,.n11po-notice{border-radius:10px;padding:16px;text-align:center}'
  + '.n11po-empty{border:1px dashed #bbb;color:#666}'
  + '.n11po-error{border:1px solid #c0392b;background:#fdf0ef;color:#922}'
  + '.n11po-notice{border:1px solid #2e7d32;background:#eef7ee;color:#1b5e20;padding:10px;margin:0 0 10px;text-align:left}'
  + '.n11po-role{font-size:13px;color:#666;margin:0 0 8px}'
  + '@media (max-width:640px){.n11po-grid{grid-template-columns:1fr}'
  + '.n11po-btn{flex:1 1 auto}}'
  + '</style>';

function n11RenderHtml(state) {
  var esc = n11EscapeHtml;
  var html = N11_STYLE + '<div class="n11po">';
  var roleText = state.role === 'admin' ? '管理員（可推進、可取消）'
    : state.role === 'staff' ? '店員（可看、可推進，不可取消）' : '唯讀（不可推進或取消）';
  html += '<p class="n11po-role">目前角色：' + esc(roleText) + '</p>';
  if (state.notice) html += '<div class="n11po-notice" role="status">' + esc(state.notice) + '</div>';
  if (state.error) {
    html += '<div class="n11po-error" role="alert"><p>' + esc(state.error) + '</p>'
      + '<button type="button" class="n11po-btn" data-n11-reload="1">重新載入</button></div></div>';
    return html;
  }
  var sum = state.summary;
  html += '<div class="n11po-sum">'
    + '<span class="n11po-chip">總計 <b>' + sum.total + '</b></span>'
    + N11_STATUSES.map(function (s) {
        return '<span class="n11po-chip">' + esc(N11_LABELS[s]) + ' <b>' + (sum[s] || 0) + '</b></span>';
      }).join('')
    + '<span class="n11po-chip' + (sum.overdue ? ' n11po-chip-over' : '') + '">逾期 <b>' + sum.overdue + '</b></span>'
    + '</div>';
  if (!state.orders.length) {
    html += '<div class="n11po-empty"><p>目前沒有客訂</p>'
      + '<p>新客訂建立後會出現在這裡，可在此推進到貨與取貨狀態。</p></div></div>';
    return html;
  }
  html += '<div class="n11po-grid">' + state.orders.map(function (o) {
    var overdue = state.isOverdue(o);
    var status = n11Str(o.status);
    var qty = Math.max(0, Math.floor(Number(o.qty) || 0));
    var dateText = n11Str(o.date) || n11Str(o.createdAt).slice(0, 10);
    var acts = n11NextActions(status, state.role).map(function (a) {
      return '<button type="button" class="n11po-btn' + (a.danger ? ' n11po-btn-danger' : '')
        + '" data-n11-action="' + esc(a.action) + '" data-n11-id="' + esc(o.id) + '">'
        + esc(a.label) + '</button>';
    }).join('');
    if (state.canNotify && (status === 'arrived' || status === 'notified')
        && o.notifiedEventStatus !== status && state.role !== 'viewer') {
      acts += '<button type="button" class="n11po-btn" data-n11-notify="1" data-n11-id="'
        + esc(o.id) + '">產生到貨通知事件</button>';
    }
    return '<article class="n11po-card' + (overdue ? ' n11po-card-over' : '') + '">'
      + '<p class="n11po-title">' + esc(o.title || '（無書名）') + '</p>'
      + '<div><span class="n11po-badge">' + esc(N11_LABELS[status] || status || '未知狀態') + '</span>'
      + (overdue ? '<span class="n11po-badge n11po-badge-over">逾期</span>' : '') + '</div>'
      + '<p class="n11po-meta">客戶：' + esc(o.customerName || o.customer || '（未填）')
      + '<br>電話：' + esc(o.phoneMasked || '（無）')
      + '<br>數量：' + qty + (dateText ? '<br>訂購日：' + esc(dateText) : '')
      + '<br>單號：' + esc(o.id || '') + '</p>'
      + (acts ? '<div class="n11po-acts">' + acts + '</div>' : '')
      + '</article>';
  }).join('') + '</div></div>';
  return html;
}

function n11Mount(el, opts) {
  opts = opts || {};
  if (!el || typeof el !== 'object') throw new Error('Next11PreorderUI.mount 需要 DOM 元素');
  var storage = n11ResolveStorage(opts);
  var key = n11Str(opts.key) || N11_KEY;
  var track = n11ResolveTrack(opts);
  var onNotify = typeof opts.onNotify === 'function' ? opts.onNotify : null;
  var seenNotify = {}; /* 本 mount session 通知去重：orderId:status */
  var notice = '', error = '';

  function isOverdue(o) {
    var now = n11ResolveNow(opts);
    return track && track.isOverdue ? track.isOverdue(o, now) : n11FallbackIsOverdue(o, now);
  }
  function summaryOf(orders) {
    var now = n11ResolveNow(opts);
    return track && track.summary ? track.summary(orders, now) : n11FallbackSummary(orders, now);
  }
  function render(orders) {
    var sorted = orders.slice().sort(function (a, b) {
      var oa = isOverdue(a) ? 0 : 1, ob = isOverdue(b) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      var da = n11Str(a.date) || n11Str(a.createdAt), db = n11Str(b.date) || n11Str(b.createdAt);
      return da < db ? -1 : da > db ? 1 : 0;
    });
    el.innerHTML = n11RenderHtml({
      orders: sorted, summary: summaryOf(orders), role: n11ResolveRole(opts),
      error: error, notice: notice, isOverdue: isOverdue, canNotify: !!onNotify
    });
  }
  function refresh() {
    if (!storage) {
      error = '找不到可用的 storage（localStorage），客訂看板無法載入，未寫入任何資料。';
      render([]);
      return;
    }
    var loaded = n11LoadOrders(storage, key);
    if (loaded.error) { error = loaded.error; render([]); return; }
    error = '';
    var mig = n11MigrateOrders(loaded.orders);
    if (mig.changed) {
      try { storage.setItem(key, JSON.stringify(mig.orders)); }
      catch (e) {
        error = '舊電話遷移寫回失敗（完整電話可能仍在 storage）：'
          + (e && e.message ? e.message : e);
      }
    }
    render(mig.orders);
  }
  /* 通知事件：雙重去重。回 'sent'|'deduped'|'none'；sink 丟錯往外拋，由呼叫端回復標記。 */
  function emitNotify(order) {
    if (!onNotify) return 'none';
    var dedupKey = String(order.id || '') + ':' + n11Str(order.status);
    if (seenNotify[dedupKey]) return 'deduped';
    var now = n11ResolveNow(opts);
    var ev = track && track.notifyEvent ? track.notifyEvent(order, now)
      : n11FallbackNotifyEvent(order, now);
    if (!ev) { seenNotify[dedupKey] = true; return 'deduped'; }
    onNotify(ev);
    seenNotify[dedupKey] = true;
    return 'sent';
  }
  function fail(msg, orders) { error = msg; notice = ''; render(orders || []); }

  function onClick(ev) {
    var target = ev && ev.target;
    if (!target) return;
    var btn = null;
    if (typeof target.closest === 'function') {
      btn = target.closest('[data-n11-action],[data-n11-notify],[data-n11-reload]');
    } else if (typeof target.getAttribute === 'function'
        && (target.getAttribute('data-n11-action') || target.getAttribute('data-n11-notify')
          || target.getAttribute('data-n11-reload'))) {
      btn = target;
    }
    if (!btn || typeof btn.getAttribute !== 'function') return;
    if (btn.getAttribute('data-n11-reload')) { error = ''; notice = ''; refresh(); return; }
    if (!storage) { fail('找不到可用的 storage，未寫入任何資料。'); return; }
    var id = btn.getAttribute('data-n11-id');
    var action = btn.getAttribute('data-n11-action');
    var wantNotify = !!btn.getAttribute('data-n11-notify');
    var role = n11ResolveRole(opts);
    var loaded = n11LoadOrders(storage, key);
    if (loaded.error) { fail(loaded.error); return; }
    var mig = n11MigrateOrders(loaded.orders); /* 先在記憶體遷移，成功才連同寫回 */
    var orders = mig.orders;
    var idx = -1;
    for (var i = 0; i < orders.length; i++) {
      if (String(orders[i].id) === String(id)) { idx = i; break; }
    }
    if (idx === -1) { fail('找不到客訂單號：' + id + '（未寫入）', orders); return; }
    if (role === 'viewer') { fail('目前角色唯讀，不可推進或取消客訂（未寫入）', orders); return; }
    if (action === 'cancelled' && role !== 'admin') {
      fail('店員不可取消客訂，取消僅限管理員（未寫入）', orders); return;
    }
    var order = n11Clone(orders[idx]);
    var prevEventStatus = order.notifiedEventStatus;
    var prevPending = order.notifiedEventPending;
    var prevNotifiedAt = order.notifiedAt;
    try {
      if (action) {
        var now = n11ResolveNow(opts);
        if (track && track.transition) track.transition(order, action, now);
        else n11FallbackTransition(order, action, now);
      }
      var notifyResult = 'none';
      if (wantNotify || action === 'arrived' || action === 'notified') {
        notifyResult = emitNotify(order);
      }
      orders[idx] = order;
      storage.setItem(key, JSON.stringify(orders));
      error = '';
      notice = action
        ? '客訂 ' + id + ' 已更新為「' + (N11_LABELS[order.status] || order.status) + '」'
        : '客訂 ' + id + ' 通知事件處理完成';
      if (notifyResult === 'sent') notice += '；已產生到貨通知事件交下游 outbox（未真送）';
      else if (notifyResult === 'deduped') notice += '；通知事件已產生過，去重未重送';
      else if ((action === 'arrived' || action === 'notified') && !onNotify) {
        notice += '；未設定 onNotify，通知事件留待下游 outbox 產生';
      }
      render(orders);
    } catch (e) {
      /* transition/notify/persist 任一失敗：回復通知標記（記憶體），storage 未寫入 */
      order.notifiedEventStatus = prevEventStatus;
      order.notifiedEventPending = prevPending;
      order.notifiedAt = prevNotifiedAt;
      fail('操作失敗，未寫入：' + (e && e.message ? e.message : e), mig.orders);
    }
  }

  /* 即時同步：上方客訂建立後免重載。監聽目標優先 opts.window/eventTarget（測試注入），
     否則全域 window；假 DOM/Node 無 window 或無 addEventListener 時靜默略過不 throw。 */
  var destroyed = false;
  var win = null;
  try {
    win = (opts.window || opts.eventTarget)
      || (typeof window !== 'undefined' ? window : null);
  } catch (e) { win = null; }
  function onPreordersChanged() {
    if (destroyed) return;
    error = '';
    refresh();
  }
  function onStorage(ev) {
    if (destroyed) return;
    /* 只認本看板的 key（預設 twBookPosPreordersV1）；key=null 為 clear() 全清，一併同步 */
    if (ev && ev.key != null && ev.key !== key) return;
    error = '';
    refresh();
  }
  try {
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('twBookPosPreordersChanged', onPreordersChanged);
      win.addEventListener('storage', onStorage);
    }
  } catch (e) { /* 監聽掛不上不擋看板本體，destroy 仍會嘗試移除 */ }

  try {
    if (typeof el.addEventListener === 'function') el.addEventListener('click', onClick);
  } catch (e) { /* 假 DOM addEventListener 異常不 throw */ }
  refresh();
  return {
    refresh: function () { error = ''; refresh(); },
    destroy: function () {
      destroyed = true; /* 即使 removeEventListener 缺席/失敗，殘留 handler 也不再觸發 */
      try {
        if (typeof el.removeEventListener === 'function') el.removeEventListener('click', onClick);
      } catch (e) { /* 略過 */ }
      try {
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('twBookPosPreordersChanged', onPreordersChanged);
          win.removeEventListener('storage', onStorage);
        }
      } catch (e) { /* 略過 */ }
    }
  };
}

var Next11PreorderUI = {
  PREORDERS_KEY: N11_KEY,
  STATUSES: N11_STATUSES,
  STATUS_LABELS: N11_LABELS,
  mount: n11Mount,
  escapeHtml: n11EscapeHtml,
  maskPhone: n11MaskPhone,
  migrateOrders: n11MigrateOrders,
  nextActions: n11NextActions,
  renderHtml: n11RenderHtml
};
if (typeof module !== 'undefined' && module.exports) module.exports = Next11PreorderUI;
if (typeof window !== 'undefined') window.Next11PreorderUI = Next11PreorderUI;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  var NOW = Date.UTC(2026, 11, 18, 9, 0, 0);

  /* escape */
  assert.strictEqual(n11EscapeHtml('<script>"x"\'&</script>'),
    '&lt;script&gt;&quot;x&quot;&#39;&amp;&lt;/script&gt;');
  assert.strictEqual(n11EscapeHtml(null), '');

  /* migrate：完整 phone 轉遮罩並刪除、輸入不被改、冪等 */
  var rawIn = [
    { id: 'PRE1', customer: '王小明', title: '土地登記', phone: '0912-345-678', status: 'ordered' },
    { id: 'PRE2', customer: '李小姐', title: '民法概要', phone: '***999', status: 'arrived' },
    { id: 'PRE3', customer: '陳先生', title: '測量學', phone: '0987654321', phoneMasked: '***111', status: 'ordered' },
    { id: 'PRE4', customer: '林小姐', title: '估價實務', phoneMasked: '0933555777', status: 'notified' },
    { id: 'PRE5', customer: '張先生', title: '地政法規', phoneMasked: '***222', status: 'picked' }
  ];
  var mig = n11MigrateOrders(rawIn);
  assert.strictEqual(mig.changed, true);
  assert.strictEqual(mig.migratedCount, 4);
  assert.strictEqual(mig.orders[0].phoneMasked, '***678');
  assert.ok(!('phone' in mig.orders[0]), 'phone 欄位應刪除');
  assert.strictEqual(mig.orders[1].phoneMasked, '***999', '已遮罩 phone 轉入 phoneMasked');
  assert.ok(!('phone' in mig.orders[1]));
  assert.strictEqual(mig.orders[2].phoneMasked, '***111', '既有 phoneMasked 保留');
  assert.ok(!('phone' in mig.orders[2]));
  assert.strictEqual(mig.orders[3].phoneMasked, '***777', 'phoneMasked 誤存完整號碼要遮罩');
  assert.strictEqual(rawIn[0].phone, '0912-345-678', '輸入不可被改');
  var mig2 = n11MigrateOrders(mig.orders);
  assert.strictEqual(mig2.changed, false, '遷移冪等');

  /* nextActions：合法下一步、權限、終態 */
  function acts(s, r) { return n11NextActions(s, r).map(function (a) { return a.action; }); }
  assert.deepStrictEqual(acts('ordered', 'admin'), ['supplier_ordered', 'cancelled']);
  assert.deepStrictEqual(acts('ordered', 'staff'), ['supplier_ordered']);
  assert.deepStrictEqual(acts('supplier_ordered', 'staff'), ['arrived']);
  assert.deepStrictEqual(acts('arrived', 'staff'), ['notified']);
  assert.deepStrictEqual(acts('notified', 'admin'), ['picked', 'cancelled']);
  assert.deepStrictEqual(acts('picked', 'admin'), []);
  assert.deepStrictEqual(acts('cancelled', 'admin'), []);
  assert.deepStrictEqual(acts('ordered', 'viewer'), []);
  assert.deepStrictEqual(acts('bogus', 'admin'), []);

  /* fake DOM/storage mount 整合 */
  function fakeEl() {
    return { innerHTML: '', _fn: null,
      addEventListener: function (t, f) { this._fn = f; },
      removeEventListener: function () { this._fn = null; },
      click: function (attrs) {
        this._fn({ target: { getAttribute: function (k) { return attrs[k] || null; } } });
      } };
  }
  function fakeStorage(seed) {
    var data = {}, writes = 0;
    if (seed != null) data[N11_KEY] = seed;
    return { data: data,
      get writes() { return writes; },
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { writes += 1; data[k] = String(v); } };
  }
  var seed = JSON.stringify([
    { id: 'PRE1', customer: '<b>王小明</b>', title: '<script>alert(1)</script>土地登記',
      phone: '0912345678', qty: 2, status: 'ordered', date: '2026-12-17' },
    { id: 'PRE2', customer: '李小姐', title: '民法概要', phone: '0987654321',
      qty: 1, status: 'arrived', date: '2026-11-20', arrivedDate: '2026-11-25' }
  ]);
  var st = fakeStorage(seed), el = fakeEl(), events = [];
  n11Mount(el, { storage: st, role: 'staff', now: NOW,
    onNotify: function (ev) { events.push(ev); } });
  assert.ok(el.innerHTML.indexOf('&lt;script&gt;') !== -1, 'XSS 應 escape');
  assert.ok(el.innerHTML.indexOf('<script>alert') === -1);
  assert.ok(el.innerHTML.indexOf('逾期') !== -1, 'arrived 超過 holdDays 應標逾期');
  assert.ok(el.innerHTML.indexOf('總計 <b>2</b>') !== -1, 'summary 總計');
  assert.ok(el.innerHTML.indexOf('data-n11-action="supplier_ordered"') !== -1, 'staff 可推進 supplier_ordered');
  assert.ok(el.innerHTML.indexOf('data-n11-action="notified"') !== -1, 'staff 可推進 notified');
  assert.ok(el.innerHTML.indexOf('data-n11-action="cancelled"') === -1, 'staff 不渲染取消鈕');
  var stored = JSON.parse(st.data[N11_KEY]);
  assert.ok(!('phone' in stored[0]) && stored[0].phoneMasked === '***678', '載入遷移寫回刪 phone');

  /* staff 推進 ordered→supplier_ordered 成功寫入 */
  el.click({ 'data-n11-action': 'supplier_ordered', 'data-n11-id': 'PRE1' });
  stored = JSON.parse(st.data[N11_KEY]);
  assert.strictEqual(stored[0].status, 'supplier_ordered');
  assert.ok(el.innerHTML.indexOf('已更新為') !== -1);

  /* staff 偽造取消：錯誤顯示且不寫入 */
  var beforeRaw = st.data[N11_KEY], beforeWrites = st.writes;
  el.click({ 'data-n11-action': 'cancelled', 'data-n11-id': 'PRE1' });
  assert.strictEqual(st.data[N11_KEY], beforeRaw, 'staff 取消不可寫入');
  assert.strictEqual(st.writes, beforeWrites);
  assert.ok(el.innerHTML.indexOf('店員不可取消') !== -1);

  /* 非法轉移 supplier_ordered→picked：錯誤且不寫入 */
  el.click({ 'data-n11-action': 'picked', 'data-n11-id': 'PRE1' });
  assert.strictEqual(st.data[N11_KEY], beforeRaw, '非法轉移不可寫入');
  assert.strictEqual(st.writes, beforeWrites);
  assert.ok(el.innerHTML.indexOf('操作失敗，未寫入') !== -1);

  /* 通知去重：arrived 按產生事件一次，偽造再按不重送 */
  el.click({ 'data-n11-notify': '1', 'data-n11-id': 'PRE2' });
  assert.strictEqual(events.length, 1);
  assert.deepStrictEqual(events[0], { type: 'preorder_arrived', orderId: 'PRE2',
    title: '民法概要', phoneMasked: '***321' });
  el.click({ 'data-n11-notify': '1', 'data-n11-id': 'PRE2' });
  assert.strictEqual(events.length, 1, '通知去重不可重送');
  /* 推進 notified 再產一次 notified 狀態事件，之後 picked */
  el.click({ 'data-n11-action': 'notified', 'data-n11-id': 'PRE2' });
  assert.strictEqual(events.length, 2);
  el.click({ 'data-n11-action': 'picked', 'data-n11-id': 'PRE2' });
  stored = JSON.parse(st.data[N11_KEY]);
  assert.strictEqual(stored[1].status, 'picked');

  /* admin 可取消；空態；損壞錯誤態不覆寫；fallback track 缺席可推進 */
  var st2 = fakeStorage(JSON.stringify([
    { id: 'PRE9', customer: '陳先生', title: '測量學', phoneMasked: '***111', qty: 1, status: 'ordered', date: '2026-12-18' }
  ])), el2 = fakeEl();
  n11Mount(el2, { storage: st2, role: 'admin', now: NOW, track: null });
  assert.ok(el2.innerHTML.indexOf('data-n11-action="cancelled"') !== -1, 'admin 有取消鈕');
  el2.click({ 'data-n11-action': 'cancelled', 'data-n11-id': 'PRE9' });
  assert.strictEqual(JSON.parse(st2.data[N11_KEY])[0].status, 'cancelled', 'fallback transition 可用');

  var st3 = fakeStorage(null), el3 = fakeEl();
  n11Mount(el3, { storage: st3, role: 'staff', now: NOW });
  assert.ok(el3.innerHTML.indexOf('目前沒有客訂') !== -1, '空態');
  assert.strictEqual(st3.writes, 0, '空態不寫入');

  var st4 = fakeStorage('{broken json'), el4 = fakeEl();
  n11Mount(el4, { storage: st4, role: 'admin', now: NOW });
  assert.ok(el4.innerHTML.indexOf('未覆寫原資料') !== -1, '錯誤態');
  assert.strictEqual(st4.data[N11_KEY], '{broken json', '損壞資料不可覆寫');
  assert.strictEqual(st4.writes, 0);

  /* 即時同步：twBookPosPreordersChanged / storage(key 相符) 觸發 refresh，
     storage 其他 key 不觸發，destroy 後兩事件皆不觸發 */
  function fakeWindow() {
    var handlers = {};
    return { handlers: handlers,
      addEventListener: function (t, f) { (handlers[t] = handlers[t] || []).push(f); },
      removeEventListener: function (t, f) {
        handlers[t] = (handlers[t] || []).filter(function (h) { return h !== f; });
      },
      dispatch: function (t, ev) {
        (handlers[t] || []).slice().forEach(function (h) { h(ev || {}); });
      } };
  }
  function preOrder(id, title) {
    return { id: id, customer: '測試客', title: title, phoneMasked: '***111',
      qty: 1, status: 'ordered', date: '2026-12-18' };
  }
  var st5 = fakeStorage(JSON.stringify([preOrder('PRE6', '第一本')])),
    el5 = fakeEl(), win5 = fakeWindow();
  var board5 = n11Mount(el5, { storage: st5, role: 'admin', now: NOW, window: win5 });
  assert.strictEqual((win5.handlers.twBookPosPreordersChanged || []).length, 1,
    'mount 應監聽 twBookPosPreordersChanged');
  assert.strictEqual((win5.handlers.storage || []).length, 1, 'mount 應監聽 storage');
  assert.ok(el5.innerHTML.indexOf('總計 <b>1</b>') !== -1);
  /* 模擬上方建立新客訂寫入 storage 後 dispatch 自訂事件：免重載即時出現 */
  st5.data[N11_KEY] = JSON.stringify([preOrder('PRE6', '第一本'), preOrder('PRE7', '第二本')]);
  win5.dispatch('twBookPosPreordersChanged');
  assert.ok(el5.innerHTML.indexOf('總計 <b>2</b>') !== -1, '自訂事件應觸發 refresh');
  assert.ok(el5.innerHTML.indexOf('第二本') !== -1, '新客訂應即時顯示');
  /* storage 其他 key 不觸發；key=twBookPosPreordersV1 才觸發 */
  st5.data[N11_KEY] = JSON.stringify(
    [preOrder('PRE6', '第一本'), preOrder('PRE7', '第二本'), preOrder('PRE8', '第三本')]);
  win5.dispatch('storage', { key: 'twBookPosOtherV1' });
  assert.ok(el5.innerHTML.indexOf('總計 <b>2</b>') !== -1, 'storage 其他 key 不應觸發');
  win5.dispatch('storage', { key: N11_KEY });
  assert.ok(el5.innerHTML.indexOf('總計 <b>3</b>') !== -1, 'storage 本 key 應觸發 refresh');
  assert.ok(el5.innerHTML.indexOf('第三本') !== -1);
  /* destroy 移除監聽，之後事件不觸發 */
  board5.destroy();
  assert.strictEqual((win5.handlers.twBookPosPreordersChanged || []).length, 0,
    'destroy 應移除 twBookPosPreordersChanged 監聽');
  assert.strictEqual((win5.handlers.storage || []).length, 0, 'destroy 應移除 storage 監聽');
  st5.data[N11_KEY] = JSON.stringify([preOrder('PRE6', '第一本')]);
  win5.dispatch('twBookPosPreordersChanged');
  win5.dispatch('storage', { key: N11_KEY });
  assert.ok(el5.innerHTML.indexOf('總計 <b>3</b>') !== -1, 'destroy 後事件不應觸發 refresh');

  /* 假 DOM 無 window/addEventListener：mount/destroy 不 throw（Node 無全域 window） */
  var el6 = { innerHTML: '' }, st6 = fakeStorage(null);
  var board6 = n11Mount(el6, { storage: st6, role: 'admin', now: NOW });
  assert.ok(el6.innerHTML.indexOf('目前沒有客訂') !== -1, '無 window 仍可 mount 渲染');
  board6.destroy();
  var el7 = fakeEl(), st7 = fakeStorage(null);
  var board7 = n11Mount(el7, { storage: st7, role: 'admin', now: NOW,
    window: { /* 無 addEventListener/removeEventListener */ } });
  board7.destroy(); /* 不 throw 即過 */

  console.log('next11-preorder-ui self-test PASS'
    + ' (escape/migrate/nextActions/mount/staff權限/非法不寫入/通知去重/空態/錯誤態/fallback'
    + '/事件即時同步/destroy移除監聽/無window不throw)');
}
