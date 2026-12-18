'use strict';
/* next-preorder-track.js 知識達文化圖書銷售系統：客訂追蹤狀態機（強化追蹤層）
   既有客訂存在 localStorage twBookPosPreordersV1，舊形狀：
     {id:'PRE…', customer, phone, barcode, title, qty, price, status, date, arrivedDate?}
   admin FF_A.preorderTransition 雛形只有 arrive/pick/cancel 三動作。
   本模組不改既有檔、不破壞舊資料形狀：所有新欄位皆為附加（history、phoneMasked、
   customerName、isbn、createdAt、各狀態時間戳），transition 保留訂單上所有既有欄位原值。

   狀態機（僅合法轉移，非法 throw Error 含原因）：
     ordered 已訂 → supplier_ordered 已向供應商訂 → arrived 到貨
       → notified 已通知 → picked 已取貨（終態）
     任一未取貨狀態（ordered/supplier_ordered/arrived/notified）→ cancelled 取消（終態）
     overdue 逾期是衍生標記、不是手動狀態，不可 transition 到 overdue：
       - arrived/notified 超過 holdDays（預設 7 天）未取貨
       - ordered/supplier_ordered 訂購超過 etaDays（預設 14 天）未到貨
   動作名稱：目標狀態名（supplier_ordered/arrived/notified/picked/cancelled）
     與動詞別名（supplier_order/arrive/notify/pick/cancel）皆可。

   軍師邊界：
     - 通知走既有 next-notify-center.js outbox 概念：本模組只產出通知事件物件、
       不真送、不連網、無 secret；事件入 outbox 時可用 orderId+type 冪等去重。
     - 個資最小化：create 只存遮罩電話（phoneMasked，末 3 碼），不存完整電話；
       通知事件只帶 {type, orderId, title, phoneMasked}，不帶姓名/完整電話。
       （舊資料若已有完整 phone 欄位，本模組不刪除既有欄位，但通知事件一律遮罩輸出。）
     - notifyEvent 去重：同一訂單同狀態重複呼叫回 null（靠 order.notifiedAt +
       notifiedEventStatus 記錄）；arrived 產過事件後轉 notified，可再產一次
       notified 狀態事件，下游 outbox 以 orderId+type 冪等擋重複真送。
   誠實限制：本機狀態機非後端交易，並發/多裝置同時改同一訂單仍靠既有同步層；
     逾期以本機時間與訂單時間戳推導，舊資料缺時間戳時以 date/createdAt 回退，
     皆缺則不判逾期（不假裝）。 */
var PT_PREORDERS_KEY = 'twBookPosPreordersV1';
var PT_DAY_MS = 86400000;
var PT_DEFAULT_HOLD_DAYS = 7;
var PT_DEFAULT_ETA_DAYS = 14;
var PT_STATUSES = ['ordered', 'supplier_ordered', 'arrived', 'notified', 'picked', 'cancelled'];
var PT_STATUS_LABELS = {
  ordered: '已訂', supplier_ordered: '已向供應商訂', arrived: '到貨',
  notified: '已通知', picked: '已取貨', cancelled: '已取消'
};
/* 合法轉移表：key 目前狀態 → 可達目標狀態陣列。picked/cancelled 為終態（空陣列）。 */
var PT_TRANSITIONS = {
  ordered: ['supplier_ordered', 'cancelled'],
  supplier_ordered: ['arrived', 'cancelled'],
  arrived: ['notified', 'cancelled'],
  notified: ['picked', 'cancelled'],
  picked: [],
  cancelled: []
};
var PT_ACTION_ALIASES = {
  supplier_ordered: 'supplier_ordered', supplier_order: 'supplier_ordered',
  order_supplier: 'supplier_ordered',
  arrived: 'arrived', arrive: 'arrived',
  notified: 'notified', notify: 'notified',
  picked: 'picked', pick: 'picked', pickup: 'picked',
  cancelled: 'cancelled', canceled: 'cancelled', cancel: 'cancelled'
};
var ptSeq = 0;

function ptNowMs(now) {
  if (now == null) return Date.now();
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number') return now;
  var t = Date.parse(String(now));
  return isNaN(t) ? Date.now() : t;
}
function ptIso(now) { return new Date(ptNowMs(now)).toISOString(); }
function ptTimeMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === 'number') return isFinite(v) ? v : null;
  var t = Date.parse(String(v));
  return isNaN(t) ? null : t;
}
/* 電話遮罩：只留末 3 碼，如 0912345678 → ***678；不足 4 碼一律 ***（不洩漏短號全碼）。 */
function ptMaskPhone(phone) {
  var raw = String(phone == null ? '' : phone).trim();
  if (/^\*\*\*\d{3}$/.test(raw)) return raw; /* 已遮罩：冪等，不再遮罩 */
  var digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return digits ? '***' : '';
  return '***' + digits.slice(-3);
}
function ptStr(v) { return v == null ? '' : String(v).trim(); }

/* create(input, now)：產新客訂。input 可用新欄位名（isbn/customerName/phone）
   或舊欄位名（barcode/customer）。只存遮罩電話；同時附舊形狀別名欄位
   （customer/barcode/date/phone=遮罩）讓既有 admin 列表可直接顯示，不存完整電話。 */
function ptCreate(input, now) {
  var inp = (input && typeof input === 'object') ? input : {};
  var title = ptStr(inp.title);
  var customerName = ptStr(inp.customerName != null ? inp.customerName
    : (inp.customer != null ? inp.customer : inp.name));
  if (!title) throw new Error('建立客訂失敗：書名 title 必填');
  if (!customerName) throw new Error('建立客訂失敗：客戶姓名 customerName 必填');
  var qty = Math.floor(Number(inp.qty == null ? 1 : inp.qty));
  if (!isFinite(qty) || qty < 1) throw new Error('建立客訂失敗：qty 必須為正整數');
  var isbn = ptStr(inp.isbn != null ? inp.isbn : inp.barcode);
  var atMs = ptNowMs(now);
  var at = new Date(atMs).toISOString();
  ptSeq += 1;
  var id = ptStr(inp.id) || ('PO-' + atMs.toString(36).toUpperCase() + '-'
    + ptSeq.toString(36).toUpperCase()
    + Math.floor(Math.random() * 1679616).toString(36).toUpperCase());
  var phoneMasked = ptMaskPhone(inp.phone != null ? inp.phone : inp.phoneMasked);
  var order = {
    id: id,
    isbn: isbn,
    barcode: isbn,
    title: title,
    qty: qty,
    customerName: customerName,
    customer: customerName,
    phoneMasked: phoneMasked,
    phone: phoneMasked,
    status: 'ordered',
    history: [{ status: 'ordered', at: at }],
    createdAt: at,
    updatedAt: at,
    date: at.slice(0, 10)
  };
  if (inp.price != null && isFinite(Number(inp.price))) order.price = Number(inp.price);
  if (inp.holdDays != null && isFinite(Number(inp.holdDays))) order.holdDays = Number(inp.holdDays);
  if (inp.etaDays != null && isFinite(Number(inp.etaDays))) order.etaDays = Number(inp.etaDays);
  return order;
}

/* transition(order, action, now)：合法才轉移並 append history，非法 throw Error 含原因。
   原地更新並回傳同一訂單物件，方便直接存回 twBookPosPreordersV1 陣列；
   既有欄位（舊形狀 customer/phone/barcode/price/date 等）一律保留原值。 */
function ptTransition(order, action, now) {
  if (!order || typeof order !== 'object') throw new Error('非法狀態轉換：訂單不存在');
  var current = ptStr(order.status);
  var target = PT_ACTION_ALIASES[ptStr(action)];
  if (!target) {
    throw new Error('未知動作：' + String(action)
      + '（可用：supplier_ordered/arrived/notified/picked/cancelled 或 supplier_order/arrive/notify/pick/cancel）');
  }
  if (PT_STATUSES.indexOf(current) === -1) {
    throw new Error('非法狀態轉換：目前狀態「' + (current || '(空)') + '」無法辨識，不可執行 ' + String(action));
  }
  if (current === 'picked' || current === 'cancelled') {
    throw new Error('非法狀態轉換：' + current + '（' + PT_STATUS_LABELS[current]
      + '）為終態，不可再轉移至 ' + target);
  }
  var allowed = PT_TRANSITIONS[current];
  if (allowed.indexOf(target) === -1) {
    throw new Error('非法狀態轉換：' + current + '（' + PT_STATUS_LABELS[current]
      + '）不可直接轉移至 ' + target + '（' + PT_STATUS_LABELS[target]
      + '）；合法下一步：' + allowed.join(' / '));
  }
  var at = ptIso(now);
  if (!Array.isArray(order.history)) order.history = [];
  order.status = target;
  order.history.push({ status: target, at: at });
  order.updatedAt = at;
  if (target === 'supplier_ordered') order.supplierOrderedAt = at;
  if (target === 'arrived') { order.arrivedAt = at; order.arrivedDate = at.slice(0, 10); }
  if (target === 'notified') {
    if (!order.notifiedAt) order.notifiedAt = at;
    /* 標記 notified 狀態的通知事件尚未產出，notifyEvent 可補產一次（見檔頭去重說明）。 */
    if (order.notifiedEventStatus !== 'notified') order.notifiedEventPending = true;
  }
  if (target === 'picked') order.pickedAt = at;
  if (target === 'cancelled') order.cancelledAt = at;
  return order;
}

function ptHistoryTime(order, status) {
  var hist = Array.isArray(order.history) ? order.history : [];
  for (var i = 0; i < hist.length; i++) {
    if (hist[i] && hist[i].status === status) {
      var t = ptTimeMs(hist[i].at);
      if (t != null) return t;
    }
  }
  return null;
}
function ptFirstTime(order, fields, historyStatus) {
  for (var i = 0; i < fields.length; i++) {
    var t = ptTimeMs(order[fields[i]]);
    if (t != null) return t;
  }
  return historyStatus ? ptHistoryTime(order, historyStatus) : null;
}
function ptDaysOpt(opts, order, key, fallback) {
  var v = opts && opts[key] != null ? Number(opts[key])
    : (order && order[key] != null ? Number(order[key]) : fallback);
  return (isFinite(v) && v >= 0) ? v : fallback;
}

/* isOverdue(order, now, opts)：衍生標記，不改訂單狀態。
   arrived/notified：自到貨（無到貨時間則自通知）起超過 holdDays 未取 → true。
   ordered/supplier_ordered：自訂購起超過 etaDays 未到貨 → true。
   picked/cancelled 永遠 false；時間戳皆缺回 false（不假裝逾期）。 */
function ptIsOverdue(order, now, opts) {
  if (!order || typeof order !== 'object') return false;
  var status = ptStr(order.status);
  var nowMs = ptNowMs(now);
  var base = null, limitDays = null;
  if (status === 'arrived' || status === 'notified') {
    base = ptFirstTime(order, ['arrivedAt', 'arrivedDate'], 'arrived');
    if (base == null) base = ptFirstTime(order, ['notifiedAt'], 'notified');
    if (base == null) base = ptFirstTime(order, ['createdAt', 'date'], 'ordered');
    limitDays = ptDaysOpt(opts, order, 'holdDays', PT_DEFAULT_HOLD_DAYS);
  } else if (status === 'ordered' || status === 'supplier_ordered') {
    base = ptFirstTime(order, ['createdAt', 'date'], 'ordered');
    limitDays = ptDaysOpt(opts, order, 'etaDays', PT_DEFAULT_ETA_DAYS);
  } else {
    return false;
  }
  if (base == null) return false;
  return (nowMs - base) > limitDays * PT_DAY_MS;
}

function ptListOverdue(orders, now, opts) {
  return (Array.isArray(orders) ? orders : []).filter(function (o) {
    return ptIsOverdue(o, now, opts);
  });
}

/* notifyEvent(order, now)：只在 arrived/notified 產通知事件物件（不真送，
   交既有 next-notify-center.js outbox 概念入列/冪等）。個資最小化：
   只帶訂單號+書名+遮罩電話末 3 碼，不帶姓名/完整電話。
   同一訂單同狀態重複呼叫靠 order.notifiedAt + notifiedEventStatus 去重回 null；
   其他狀態（ordered/supplier_ordered/picked/cancelled）回 null。 */
function ptNotifyEvent(order, now) {
  if (!order || typeof order !== 'object') return null;
  var status = ptStr(order.status);
  if (status !== 'arrived' && status !== 'notified') return null;
  if (order.notifiedEventStatus === status) return null;
  /* 舊資料已標 notifiedAt 且非本模組 transition 待產事件：視為已通知，不重產。 */
  if (order.notifiedAt && !order.notifiedEventStatus && !order.notifiedEventPending) return null;
  if (!order.notifiedAt) order.notifiedAt = ptIso(now);
  order.notifiedEventStatus = status;
  order.notifiedEventPending = false;
  return {
    type: 'preorder_arrived',
    orderId: String(order.id || ''),
    title: String(order.title || ''),
    phoneMasked: ptMaskPhone(order.phoneMasked != null && order.phoneMasked !== ''
      ? order.phoneMasked : order.phone)
  };
}

/* summary(orders, now, opts)：各狀態計數 + 逾期數。未知狀態只計入 total。 */
function ptSummary(orders, now, opts) {
  var list = Array.isArray(orders) ? orders : [];
  var out = {
    total: list.length,
    ordered: 0, supplier_ordered: 0, arrived: 0,
    notified: 0, picked: 0, cancelled: 0,
    overdue: 0
  };
  list.forEach(function (o) {
    var s = o && ptStr(o.status);
    if (PT_STATUSES.indexOf(s) !== -1) out[s] += 1;
    if (ptIsOverdue(o, now, opts)) out.overdue += 1;
  });
  return out;
}

var NextPreorderTrack = {
  PREORDERS_KEY: PT_PREORDERS_KEY,
  STATUSES: PT_STATUSES,
  STATUS_LABELS: PT_STATUS_LABELS,
  TRANSITIONS: PT_TRANSITIONS,
  DEFAULT_HOLD_DAYS: PT_DEFAULT_HOLD_DAYS,
  DEFAULT_ETA_DAYS: PT_DEFAULT_ETA_DAYS,
  maskPhone: ptMaskPhone,
  create: ptCreate,
  transition: ptTransition,
  isOverdue: ptIsOverdue,
  listOverdue: ptListOverdue,
  notifyEvent: ptNotifyEvent,
  summary: ptSummary
};
if (typeof module !== 'undefined' && module.exports) module.exports = NextPreorderTrack;
if (typeof window !== 'undefined') window.NextPreorderTrack = NextPreorderTrack;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  var T0 = Date.UTC(2026, 11, 18, 9, 0, 0); /* 2026-12-18T09:00:00Z */
  var DAY = PT_DAY_MS;
  function throwsWith(fn, needle) {
    var err = null;
    try { fn(); } catch (e) { err = e; }
    assert.ok(err instanceof Error, '應 throw Error');
    assert.ok(err.message.indexOf(needle) !== -1,
      '錯誤訊息應含「' + needle + '」，實際：' + err.message);
  }

  /* create：形狀、遮罩、不存完整電話 */
  var o = ptCreate({ isbn: '9786269316106', title: '土地登記實務學霸筆記書', qty: 2,
    customerName: '王小明', phone: '0912-345-678', price: 650 }, T0);
  assert.ok(/^PO-/.test(o.id), 'id 應以 PO- 開頭：' + o.id);
  assert.strictEqual(o.status, 'ordered');
  assert.strictEqual(o.qty, 2);
  assert.strictEqual(o.phoneMasked, '***678');
  assert.strictEqual(ptMaskPhone('***678'), '***678', '遮罩冪等');
  assert.strictEqual(ptMaskPhone('123'), '***', '短號不洩漏全碼');
  assert.strictEqual(o.history.length, 1);
  assert.strictEqual(o.history[0].status, 'ordered');
  assert.strictEqual(o.createdAt, new Date(T0).toISOString());
  assert.ok(JSON.stringify(o).indexOf('0912') === -1, '訂單不得含完整電話');
  assert.ok(JSON.stringify(o).indexOf('345678') === -1, '訂單不得含電話中段+末碼');
  assert.strictEqual(o.customer, '王小明', '舊形狀別名 customer');
  assert.strictEqual(o.barcode, '9786269316106', '舊形狀別名 barcode');
  throwsWith(function () { ptCreate({ customerName: '王小明' }, T0); }, 'title');
  throwsWith(function () { ptCreate({ title: '書', customerName: '王小明', qty: 0 }, T0); }, 'qty');

  /* 合法全流程 + history append + 時間戳 */
  ptTransition(o, 'supplier_ordered', T0 + 1 * DAY);
  assert.strictEqual(o.status, 'supplier_ordered');
  assert.ok(o.supplierOrderedAt);
  ptTransition(o, 'arrive', T0 + 3 * DAY); /* 動詞別名 */
  assert.strictEqual(o.status, 'arrived');
  assert.strictEqual(o.arrivedDate, new Date(T0 + 3 * DAY).toISOString().slice(0, 10));
  ptTransition(o, 'notify', T0 + 3 * DAY + 3600000);
  assert.strictEqual(o.status, 'notified');
  assert.ok(o.notifiedAt);
  ptTransition(o, 'pick', T0 + 5 * DAY);
  assert.strictEqual(o.status, 'picked');
  assert.ok(o.pickedAt);
  assert.deepStrictEqual(o.history.map(function (h) { return h.status; }),
    ['ordered', 'supplier_ordered', 'arrived', 'notified', 'picked']);

  /* 非法跳轉 + 終態再轉 + 未知動作 */
  var o2 = ptCreate({ title: '民法概要', customerName: '李小姐', phone: '0987654321' }, T0);
  throwsWith(function () { ptTransition(o2, 'picked', T0); }, '非法狀態轉換');
  throwsWith(function () { ptTransition(o2, 'arrived', T0); }, '非法狀態轉換'); /* 嚴格鏈：須先 supplier_ordered */
  throwsWith(function () { ptTransition(o2, 'overdue', T0); }, '未知動作'); /* overdue 非手動狀態 */
  assert.strictEqual(o2.status, 'ordered', '非法轉移不得改變狀態');
  assert.strictEqual(o2.history.length, 1, '非法轉移不得 append history');
  throwsWith(function () { ptTransition(o, 'cancel', T0 + 6 * DAY); }, '終態'); /* picked 終態 */
  var oCancel = ptCreate({ title: '刑法概要', customerName: '陳先生' }, T0);
  ptTransition(oCancel, 'supplier_order', T0 + DAY);
  ptTransition(oCancel, 'cancelled', T0 + 2 * DAY); /* 未取貨狀態可取消 */
  assert.strictEqual(oCancel.status, 'cancelled');
  throwsWith(function () { ptTransition(oCancel, 'arrived', T0 + 3 * DAY); }, '終態');

  /* 逾期情境一：到貨超過 holdDays(7) 未取 */
  var oHold = ptCreate({ title: '行政法', customerName: '林小姐', phone: '0911111222' }, T0);
  ptTransition(oHold, 'supplier_ordered', T0 + DAY);
  ptTransition(oHold, 'arrived', T0 + 2 * DAY);
  assert.strictEqual(ptIsOverdue(oHold, T0 + 2 * DAY + 6 * DAY), false, '到貨 6 天未逾期');
  assert.strictEqual(ptIsOverdue(oHold, T0 + 2 * DAY + 7 * DAY), false, '剛好 7 天不算超過');
  assert.strictEqual(ptIsOverdue(oHold, T0 + 2 * DAY + 8 * DAY), true, '到貨 8 天逾期');
  ptTransition(oHold, 'notified', T0 + 9 * DAY);
  assert.strictEqual(ptIsOverdue(oHold, T0 + 10 * DAY), true, '已通知仍以到貨日起算保留逾期');
  assert.strictEqual(ptIsOverdue(oHold, T0 + 10 * DAY, { holdDays: 30 }), false, 'opts holdDays 覆寫');

  /* 逾期情境二：訂購超過 etaDays(14) 未到貨；終態不逾期 */
  var oEta = ptCreate({ title: '商事法', customerName: '張先生' }, T0);
  assert.strictEqual(ptIsOverdue(oEta, T0 + 13 * DAY), false);
  assert.strictEqual(ptIsOverdue(oEta, T0 + 14 * DAY), false, '剛好 14 天不算超過');
  assert.strictEqual(ptIsOverdue(oEta, T0 + 15 * DAY), true, '訂購 15 天未到貨逾期');
  ptTransition(oEta, 'supplier_ordered', T0 + 15 * DAY);
  assert.strictEqual(ptIsOverdue(oEta, T0 + 15 * DAY), true, '已向供應商訂仍未到貨照樣逾期');
  assert.strictEqual(ptIsOverdue(o, T0 + 365 * DAY), false, 'picked 不逾期');
  assert.strictEqual(ptIsOverdue(oCancel, T0 + 365 * DAY), false, 'cancelled 不逾期');
  assert.deepStrictEqual(ptListOverdue([oHold, oEta, o, oCancel], T0 + 20 * DAY)
    .map(function (x) { return x.id; }), [oHold.id, oEta.id]);

  /* 通知事件：狀態限制、個資最小化、同狀態去重 */
  var oN = ptCreate({ isbn: '9789570000000', title: '土地法', customerName: '王小明',
    phone: '0912345678' }, T0);
  assert.strictEqual(ptNotifyEvent(oN, T0), null, 'ordered 不產通知');
  ptTransition(oN, 'supplier_ordered', T0 + DAY);
  assert.strictEqual(ptNotifyEvent(oN, T0 + DAY), null, 'supplier_ordered 不產通知');
  ptTransition(oN, 'arrived', T0 + 2 * DAY);
  var ev = ptNotifyEvent(oN, T0 + 2 * DAY);
  assert.deepStrictEqual(ev, { type: 'preorder_arrived', orderId: oN.id,
    title: '土地法', phoneMasked: '***678' });
  assert.ok(JSON.stringify(ev).indexOf('0912345678') === -1, '通知不得含完整電話');
  assert.ok(JSON.stringify(ev).indexOf('王小明') === -1, '通知不得含姓名');
  assert.ok(oN.notifiedAt, '產事件後標記 notifiedAt');
  assert.strictEqual(ptNotifyEvent(oN, T0 + 2 * DAY), null, '同狀態重複呼叫去重回 null');
  ptTransition(oN, 'notified', T0 + 2 * DAY + 3600000);
  var ev2 = ptNotifyEvent(oN, T0 + 2 * DAY + 3600000);
  assert.ok(ev2 && ev2.type === 'preorder_arrived', 'notified 狀態可產一次事件');
  assert.strictEqual(ptNotifyEvent(oN, T0 + 3 * DAY), null, 'notified 同狀態重複去重');
  ptTransition(oN, 'picked', T0 + 4 * DAY);
  assert.strictEqual(ptNotifyEvent(oN, T0 + 4 * DAY), null, 'picked 不產通知');

  /* 先標 notified 再產事件（補產一次）；舊資料已 notifiedAt 不重產 */
  var oN2 = ptCreate({ title: '民訴法', customerName: '劉小姐', phone: '0933555777' }, T0);
  ptTransition(oN2, 'supplier_ordered', T0 + DAY);
  ptTransition(oN2, 'arrived', T0 + 2 * DAY);
  ptTransition(oN2, 'notified', T0 + 2 * DAY);
  assert.ok(ptNotifyEvent(oN2, T0 + 2 * DAY), 'notified 後可補產事件');
  assert.strictEqual(ptNotifyEvent(oN2, T0 + 2 * DAY), null);
  var legacyNotified = { id: 'PRE-OLD1', customer: '舊客', phone: '0912345678',
    barcode: '9781', title: '舊書', qty: 1, price: 100, status: 'notified',
    date: '2026-12-01', notifiedAt: '2026-12-10T00:00:00.000Z' };
  assert.strictEqual(ptNotifyEvent(legacyNotified, T0), null, '舊資料已通知不重產');

  /* 舊資料形狀相容：transition 保留舊欄位、附加 history；通知遮罩舊完整電話 */
  var legacy = { id: 'PRE-OLD2', customer: '舊客二', phone: '0912345678',
    barcode: '9786269316106', title: '土地登記實務學霸筆記書', qty: 1, price: 650,
    status: 'ordered', date: '2026-12-01' };
  ptTransition(legacy, 'supplier_ordered', T0);
  assert.strictEqual(legacy.customer, '舊客二');
  assert.strictEqual(legacy.phone, '0912345678', '既有欄位保留原值（不破壞舊資料）');
  assert.strictEqual(legacy.barcode, '9786269316106');
  assert.strictEqual(legacy.price, 650);
  assert.strictEqual(legacy.date, '2026-12-01');
  assert.strictEqual(legacy.history.length, 1);
  assert.strictEqual(ptIsOverdue(legacy, Date.parse('2026-12-20T00:00:00Z')), true,
    '舊資料以 date 推導 eta 逾期');
  ptTransition(legacy, 'arrived', T0);
  var evLegacy = ptNotifyEvent(legacy, T0);
  assert.strictEqual(evLegacy.phoneMasked, '***678', '舊完整電話通知時遮罩');
  assert.ok(JSON.stringify(evLegacy).indexOf('0912345678') === -1);

  /* summary：各狀態計數 + 逾期數 */
  var sum = ptSummary([o, o2, oCancel, oHold, oEta, oN], T0 + 20 * DAY);
  assert.strictEqual(sum.total, 6);
  assert.strictEqual(sum.picked, 2);          /* o, oN */
  assert.strictEqual(sum.ordered, 1);         /* o2（訂購 20 天 → 逾期） */
  assert.strictEqual(sum.cancelled, 1);
  assert.strictEqual(sum.notified, 1);        /* oHold */
  assert.strictEqual(sum.supplier_ordered, 1); /* oEta */
  assert.strictEqual(sum.arrived, 0);
  assert.strictEqual(sum.overdue, 3);         /* o2, oHold, oEta */
  assert.strictEqual(ptSummary([], T0).total, 0);
  assert.strictEqual(ptSummary(null, T0).overdue, 0);

  console.log('next-preorder-track self-test PASS');
}
