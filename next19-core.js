'use strict';
/* next19-core.js NEXT19 R1前台P1-3 + R2銷退綁原單（2026-12-22，軍師孔明先審後修）
   R1: 找不到商品明確報錯不靜默跳過、saleId 裝置前綴+隨機+碰撞有界重生、ledger 口徑 v2 版本化。
   R2: 銷退必填原單 saleId、累計可退以原單為界、退款上限=原單折後單價×qty；
       歷史無原單走 legacy 例外：須原因+核准人+金額上限，寫 audit 欄位（前端旗標非安全邊界，註明）。
   ledger 口徑 v2 定義：amount=含稅折後金額（sale 正、salesReturn 負）、qty 出庫負/入庫正、
   ref=來源單號（saleId/SRET/PO…）、date=台北日期、v:2 標記；v1 舊紀錄讀取相容不回填改寫。 */
(function (root) {
  var LEDGER_SPEC = {
    version: 2,
    amount: '含稅折後金額，sale 為正、salesReturn/supplierReturn 為負、stocktake/transfer 為 0',
    qty: '入庫正、出庫負（sale 負、salesReturn 正）',
    ref: '來源單號：sale 用 saleId、銷退用 SRET id 並另存 saleId 綁原單',
    date: 'Asia/Taipei 日期 YYYY-MM-DD，歸月以 date 為準',
    compat: 'v1 紀錄無 v 欄位，報表讀取同口徑合併，不回填改寫歷史'
  };
  var seq = 0;
  function deviceTag(storage) {
    try {
      var t = storage && storage.getItem('twBookPosDeviceTagV1');
      if (!t) { t = Math.random().toString(36).slice(2, 6); if (storage) storage.setItem('twBookPosDeviceTagV1', t); }
      return t;
    } catch (e) { return 'dev0'; }
  }
  function newSaleId(existingIds, now, storage) {
    var taken = {};
    (existingIds || []).forEach(function (id) { if (id) taken[id] = 1; });
    var dev = deviceTag(storage);
    for (var i = 0; i < 50; i++) {
      var id = 'SALE' + (now || Date.now()).toString(36) + dev +
        Math.random().toString(36).slice(2, 8) + (++seq).toString(36);
      if (!taken[id]) return { ok: true, id: id, attempts: i + 1 };
    }
    return { ok: false, error: 'saleId 碰撞重生 50 次仍失敗，結帳中止（購物車保留）' };
  }
  // cartItems: {barcode:qty} 或 [{barcode,qty}]；catalog: {barcode:product}
  function validateCart(cartItems, catalog) {
    var entries = Array.isArray(cartItems)
      ? cartItems.map(function (it) { return [it.barcode, it.qty]; })
      : Object.entries(cartItems || {});
    var missing = [], badQty = [];
    entries.forEach(function (e) {
      if (!catalog || !catalog[e[0]]) missing.push(e[0]);
      else if (!Number.isInteger(Number(e[1])) || Number(e[1]) <= 0) badQty.push(e[0]);
    });
    if (missing.length) return { ok: false, missing: missing, error: '找不到商品（已保留購物車，請移除或換品）：' + missing.join('、') };
    if (badQty.length) return { ok: false, badQty: badQty, error: '數量須為正整數：' + badQty.join('、') };
    if (!entries.length) return { ok: false, error: '購物車是空的' };
    return { ok: true, count: entries.length };
  }
  function ledgerEntry(o) {
    return {
      id: o.id, v: 2, time: o.time || new Date().toISOString(), date: o.date,
      type: o.type, barcode: o.barcode, title: o.title || o.barcode,
      qty: o.qty, before: o.before, after: o.after,
      amount: Math.round((Number(o.amount) || 0) * 100) / 100,
      ref: o.ref || '', saleId: o.saleId || '', note: o.note || ''
    };
  }
  // R2 驗證：state{sales,salesReturns,catalog} r{barcode,qty,amount,saleId,legacy{reason,approvedBy,amountCap}}
  function validateSalesReturn(state, r) {
    r = r || {};
    var p = state && state.catalog && state.catalog[r.barcode];
    if (!p) return { ok: false, error: '找不到商品：' + r.barcode };
    var qty = Number(r.qty);
    if (!Number.isInteger(qty) || qty <= 0) return { ok: false, error: '銷退數量須為正整數' };
    var amount = (r.amount == null || r.amount === '') ? null : Number(r.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) return { ok: false, error: '退款金額須為有限非負數字' };
    if (!r.saleId) {
      var lg = r.legacy || {};
      if (!lg.reason || !lg.approvedBy || !(Number(lg.amountCap) > 0) || !Number.isFinite(Number(lg.amountCap)) || Number(lg.amountCap) > 10000000)
        return { ok: false, error: '銷退必須綁原銷售單號；歷史無原單須填例外原因、核准人與金額上限' };
      var capAmt = amount == null ? qty * (Number(p.price) || 0) : amount;
      if (capAmt > Number(lg.amountCap)) return { ok: false, error: 'legacy 例外退款 ' + capAmt + ' 超過核准上限 ' + lg.amountCap };
      return { ok: true, legacy: true, amount: capAmt, audit: { reason: lg.reason, approvedBy: lg.approvedBy, amountCap: Number(lg.amountCap) } };
    }
    var sale = (state.sales || []).find(function (s) { return s.id === r.saleId || s.ref === r.saleId; });
    if (!sale) return { ok: false, error: '找不到原銷售單：' + r.saleId + '（無原單拒件，歷史單請走 legacy 例外）' };
    var item = (sale.items || []).find(function (it) { return it.barcode === r.barcode && Number(it.qty) > 0; });
    if (!item) return { ok: false, error: '原單 ' + r.saleId + ' 無此商品：' + r.barcode };
    var soldQty = (sale.items || []).filter(function (it) { return it.barcode === r.barcode; })
      .reduce(function (a, it) { return a + (Number(it.qty) || 0); }, 0);
    var returnedQty = (state.salesReturns || []).filter(function (x) { return x.saleId === r.saleId && x.barcode === r.barcode; })
      .reduce(function (a, x) { return a + (Number(x.qty) || 0); }, 0);
    if (qty > soldQty - returnedQty)
      return { ok: false, error: '累計銷退不可超過原單：原售 ' + soldQty + '、已退 ' + returnedQty + '、可退 ' + Math.max(0, soldQty - returnedQty) };
    // 原折後單價：item.subtotal 為折前，sale.total 為折後；以 total/折前總額比例分攤（口徑 v2）
    var gross = (sale.items || []).reduce(function (a, it) { return a + (Number(it.subtotal) || (Number(it.qty) || 0) * (Number(it.unit_price || it.price) || 0)); }, 0);
    var ratio = gross > 0 ? Math.min(1, (Number(sale.total) || gross) / gross) : 1;
    var unitNet = ((Number(item.subtotal) || (Number(item.qty) || 0) * (Number(item.unit_price || item.price) || 0)) / (Number(item.qty) || 1)) * ratio;
    var maxAmount = Math.round(unitNet * qty * 100) / 100;
    var finalAmount = amount == null ? maxAmount : amount;
    if (finalAmount > maxAmount + 0.01)
      return { ok: false, error: '退款 ' + finalAmount + ' 超過原單折後上限 ' + maxAmount + '（折後單價 ' + Math.round(unitNet * 100) / 100 + '）' };
    return { ok: true, legacy: false, amount: finalAmount, maxAmount: maxAmount, sale: sale };
  }
  var api = { LEDGER_SPEC: LEDGER_SPEC, newSaleId: newSaleId, validateCart: validateCart, ledgerEntry: ledgerEntry, validateSalesReturn: validateSalesReturn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Next19Core = api;
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    var assert = require('assert');
    var mem = {}; var storage = { getItem: function (k) { return mem[k] || null; }, setItem: function (k, v) { mem[k] = v; } };
    var ids = {}; for (var i = 0; i < 500; i++) { var r = newSaleId(Object.keys(ids), Date.now(), storage); assert(r.ok && !ids[r.id]); ids[r.id] = 1; }
    assert.strictEqual(validateCart({ '9786269316106': 1 }, { '9786269316106': {} }).ok, true);
    var miss = validateCart({ '000': 1 }, {}); assert(!miss.ok && /找不到商品/.test(miss.error));
    var state = { catalog: { A: { price: 650, stock: 5 } },
      sales: [{ id: 'SALE1', total: 1170, items: [{ barcode: 'A', qty: 2, unit_price: 650, subtotal: 1300 }] }],
      salesReturns: [{ saleId: 'SALE1', barcode: 'A', qty: 1, amount: 585 }] };
    assert(!validateSalesReturn(state, { barcode: 'A', qty: 1 }).ok, '無原單拒件');
    assert(!validateSalesReturn(state, { barcode: 'A', qty: 2, saleId: 'SALE1' }).ok, '累計超退拒');
    assert(!validateSalesReturn(state, { barcode: 'A', qty: 1, saleId: 'SALE1', amount: 650 }).ok, '超折後上限拒');
    var okR = validateSalesReturn(state, { barcode: 'A', qty: 1, saleId: 'SALE1' });
    assert(okR.ok && okR.amount === 585, '折後上限 585 實得 ' + okR.amount);
    assert(!validateSalesReturn(state, { barcode: 'A', qty: 1, saleId: 'NOPE' }).ok);
    assert(validateSalesReturn(state, { barcode: 'A', qty: 1, legacy: { reason: '歷史單', approvedBy: 'Jesus', amountCap: 650 } }).ok);
    assert(!validateSalesReturn(state, { barcode: 'A', qty: 2, legacy: { reason: 'x', approvedBy: 'y', amountCap: 650 } }).ok);
    var le = ledgerEntry({ id: 'L1', date: '2026-12-22', type: 'sale', barcode: 'A', qty: -1, before: 5, after: 4, amount: 585, ref: 'SALE1' });
    assert(le.v === 2 && le.amount === 585);
    console.log('next19-core selftest PASS');
  }
})(typeof window !== 'undefined' ? window : globalThis);
