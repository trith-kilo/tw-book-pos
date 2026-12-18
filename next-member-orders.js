/* next-member-orders.js — 任務2 書店會員訂單查詢
   作者：三多利 PM 組裝（本次未派 free 模型輔助，誠實註明）。
   軍師 qwen3.8-flash 原則（防枚舉/個資最小化）落地：
   - 雙因子：訂單編號 + 下單手機末4碼，兩者皆符才顯示；缺一不可查。
   - 防枚舉：訂單不存在與手機末4碼不符回「完全相同」的錯誤訊息，
     不洩漏訂單存在與否；查詢全表掃描不提早 return；面板連續失敗
     5 次冷卻 60 秒，延緩逐筆試號。
   - 個資最小化/遮罩：姓名只留首字、電話只留末4碼、email 遮罩、
     地址不顯示全文、備註不顯示；只呈現訂單狀態/品項/金額。
   誠實限制：資料在本機 localStorage（twBookPosShopOrdersV1），
   本查詢是同裝置的便利查詢與畫面遮罩，不是安全邊界——能操作此
   瀏覽器的人本就能讀 localStorage；跨裝置正式查詢需後端驗證
   （訂單號+手機 OTP 或會員登入）後才算防枚舉，屬後續工作。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextMemberOrders = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
var ORDERS_KEY = 'twBookPosShopOrdersV1';
var GENERIC_ERROR = '查無符合的訂單，請確認訂單編號與手機末4碼後再試';
var FORMAT_ERROR = '請輸入訂單編號與手機末4碼（4 位數字）';
var STATUS_LABELS = {
  pending: '已收到訂單，待確認', confirmed: '已確認，備貨中',
  shipped: '已出貨', delivered: '已送達', completed: '已完成',
  cancelled: '已取消', returned: '已退貨'
};
var MAX_FAILS = 5, COOLDOWN_MS = 60000;

function normOrderId(v) {
  return String(v == null ? '' : v).trim().toUpperCase().replace(/[\s-]/g, '');
}
function digits(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }
function phoneLast4(v) {
  var d = digits(v);
  return d.length >= 4 ? d.slice(-4) : '';
}
/* --- 遮罩（個資最小化）--- */
function maskName(name) {
  var s = String(name == null ? '' : name).trim();
  return s ? s.charAt(0) + '**' : '**';
}
function maskPhone(phone) {
  var last4 = phoneLast4(phone);
  return last4 ? '******' + last4 : '******';
}
function maskEmail(email) {
  var s = String(email == null ? '' : email).trim();
  var at = s.indexOf('@');
  if (at < 1) return s ? '***' : '';
  return s.charAt(0) + '***' + s.slice(at);
}
function statusLabel(status) {
  return STATUS_LABELS[String(status || '')] || '處理中';
}
/* 對外呈現的訂單視圖：白名單欄位，地址/備註/完整個資一律不帶出 */
function toView(order) {
  var items = (Array.isArray(order.items) ? order.items : []).map(function (i) {
    return { title: String((i && i.title) || ''), qty: Number(i && i.qty) || 1,
      subtotal: Number(i && i.subtotal) || 0 };
  });
  return {
    id: String(order.id || ''),
    createdAt: order.createdAt || null,
    status: String(order.status || 'pending'),
    statusLabel: statusLabel(order.status),
    items: items,
    total: Number(order.total) || 0,
    payment: String(order.payment || ''),
    nameMasked: maskName(order.name),
    phoneMasked: maskPhone(order.phone),
    emailMasked: maskEmail(order.email)
    /* address / note / 完整 phone / email:不呈現 */
  };
}
/* 雙因子查詢：全表掃描、兩因子同時比對；失敗一律同一句 GENERIC_ERROR */
function lookup(orders, orderId, last4Input) {
  var id = normOrderId(orderId);
  var last4 = digits(last4Input);
  if (!id || !/^\d{4}$/.test(last4)) return { ok: false, error: FORMAT_ERROR };
  var found = null;
  (Array.isArray(orders) ? orders : []).forEach(function (o) {
    if (!o) return;
    var idOk = normOrderId(o.id) === id;
    var phoneOk = phoneLast4(o.phone) !== '' && phoneLast4(o.phone) === last4;
    if (idOk && phoneOk && !found) found = o; /* 不提早 return，避免時序洩漏 */
  });
  if (!found) return { ok: false, error: GENERIC_ERROR };
  return { ok: true, order: toView(found) };
}
function loadOrders(storage, key) {
  try {
    var v = JSON.parse(storage.getItem(key || ORDERS_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (_) { return []; }
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
/* 面板 mount：獨立 section 附加，不重建/不觸碰購物車 DOM。
   opts {storage, ordersKey, now()}；失敗冷卻防逐筆試號。 */
function mount(el, opts) {
  opts = opts || {};
  if (!el || typeof document === 'undefined') return { ok: false, error: 'mount 元素不存在' };
  var storage = opts.storage ||
    (typeof localStorage !== 'undefined' ? localStorage : null);
  var nowFn = opts.now || function () { return Date.now(); };
  var fails = 0, cooldownUntil = 0;
  el.innerHTML =
    '<section class="next-member-orders" style="background:#fff;border-radius:12px;padding:16px;margin:16px 0">' +
    '<h2>會員訂單查詢</h2>' +
    '<p>輸入訂單編號與下單手機末4碼查詢本機訂單狀態（個資遮罩顯示）。</p>' +
    '<label>訂單編號<input data-mo-id placeholder="如 SHOP…" autocomplete="off"></label> ' +
    '<label>手機末4碼<input data-mo-last4 inputmode="numeric" maxlength="4" ' +
    'placeholder="末4碼" autocomplete="off"></label> ' +
    '<button data-mo-btn type="button">查詢</button>' +
    '<p data-mo-msg role="status"></p><div data-mo-result></div></section>';
  var idInput = el.querySelector('[data-mo-id]');
  var last4Input = el.querySelector('[data-mo-last4]');
  var msg = el.querySelector('[data-mo-msg]');
  var result = el.querySelector('[data-mo-result]');
  el.querySelector('[data-mo-btn]').onclick = function () {
    var now = nowFn();
    if (now < cooldownUntil) {
      msg.textContent = '查詢次數過多，請稍後再試';
      result.innerHTML = '';
      return;
    }
    var orders = storage ? loadOrders(storage, opts.ordersKey) : [];
    var r = lookup(orders, idInput.value, last4Input.value);
    if (!r.ok) {
      fails++;
      if (fails >= MAX_FAILS) { cooldownUntil = now + COOLDOWN_MS; fails = 0; }
      msg.textContent = r.error; /* 不存在/不符同一句，不洩漏 */
      result.innerHTML = '';
      return;
    }
    fails = 0;
    var o = r.order;
    msg.textContent = '';
    result.innerHTML =
      '<p><b>訂單 ' + esc(o.id) + '</b>｜' + esc(o.statusLabel) + '</p>' +
      (o.createdAt ? '<p>下單時間 ' + esc(String(o.createdAt).slice(0, 16).replace('T', ' ')) + '</p>' : '') +
      o.items.map(function (i) {
        return '<div>' + esc(i.title) + ' x' + i.qty + ' = NT$' + i.subtotal + '</div>';
      }).join('') +
      '<p>總計 NT$' + o.total + (o.payment ? '｜付款 ' + esc(o.payment) : '') + '</p>' +
      '<p>訂購人 ' + esc(o.nameMasked) + '｜手機 ' + esc(o.phoneMasked) +
      (o.emailMasked ? '｜' + esc(o.emailMasked) : '') + '</p>';
  };
  return { ok: true };
}

return {
  ORDERS_KEY: ORDERS_KEY, GENERIC_ERROR: GENERIC_ERROR, FORMAT_ERROR: FORMAT_ERROR,
  normOrderId: normOrderId, phoneLast4: phoneLast4,
  maskName: maskName, maskPhone: maskPhone, maskEmail: maskEmail,
  statusLabel: statusLabel, toView: toView, lookup: lookup,
  loadOrders: loadOrders, mount: mount
};
});

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const M = module.exports;
  const orders = [
    { id: 'SHOP1700000000000', createdAt: '2026-12-18T10:00:00.000Z', status: 'pending',
      total: 1300, payment: '貨到付款', name: '王小明', phone: '0912-345-678',
      email: 'wang@example.com', address: '台北市中正區某路1號', note: '勿外洩備註',
      items: [{ barcode: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, qty: 2, subtotal: 1300 }] },
    { id: 'SHOP1700000001111', status: 'shipped', total: 500, name: '陳美玲',
      phone: '0987654321', email: '', address: '高雄市某街2號', items: [] }
  ];
  // 雙因子皆符才查得到（含大小寫/空白正規化）
  const ok = M.lookup(orders, ' shop1700000000000 ', '5678');
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.order.total, 1300);
  assert.strictEqual(ok.order.statusLabel, '已收到訂單，待確認');
  // 防枚舉:訂單不存在 vs 手機不符 vs 兩者皆錯 → 錯誤訊息完全相同
  const eNoId = M.lookup(orders, 'SHOP9999999999999', '5678');
  const eBadPhone = M.lookup(orders, 'SHOP1700000000000', '0000');
  const eBoth = M.lookup(orders, 'SHOP9999999999999', '0000');
  assert.strictEqual(eNoId.ok, false);
  assert.strictEqual(eNoId.error, eBadPhone.error);
  assert.strictEqual(eNoId.error, eBoth.error);
  assert.strictEqual(eNoId.error, M.GENERIC_ERROR);
  // 格式錯誤只提示格式，不洩漏存在與否
  assert.strictEqual(M.lookup(orders, '', '5678').error, M.FORMAT_ERROR);
  assert.strictEqual(M.lookup(orders, 'SHOP1700000000000', '567').error, M.FORMAT_ERROR);
  assert.strictEqual(M.lookup(orders, 'SHOP1700000000000', 'abcd').error, M.FORMAT_ERROR);
  // 遮罩:視圖不含完整姓名/電話/email/地址/備註
  const viewJson = JSON.stringify(ok.order);
  for (const leak of ['王小明', '0912', '345', 'wang@example.com', '台北市', '勿外洩']) {
    assert.ok(!viewJson.includes(leak), 'leak: ' + leak);
  }
  assert.strictEqual(ok.order.nameMasked, '王**');
  assert.strictEqual(ok.order.phoneMasked, '******5678');
  assert.strictEqual(ok.order.emailMasked, 'w***@example.com');
  assert.ok(!('address' in ok.order) && !('note' in ok.order) && !('phone' in ok.order));
  // 第二筆:手機含格式差異仍以末4碼比對
  assert.strictEqual(M.lookup(orders, 'SHOP1700000001111', '4321').order.statusLabel, '已出貨');
  // 空訂單/壞資料不爆
  assert.strictEqual(M.lookup([], 'SHOP1', '1234').error, M.GENERIC_ERROR);
  assert.strictEqual(M.lookup(null, 'SHOP1', '1234').error, M.GENERIC_ERROR);
  assert.deepStrictEqual(M.loadOrders({ getItem: () => 'not-json' }), []);
  console.log('next-member-orders self-test PASS');
}
