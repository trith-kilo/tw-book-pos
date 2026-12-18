/* next-mobile.js — 模組4 手機盤點/收銀核心邏輯片段, 純邏輯不碰 DOM/localStorage, 待手機 UI 串接
   作者: hy4flash-free (🐧QQ團, custom.workbuddy free) 產出函數片段; PM 組裝 UMD 外殼/checkout 膠水與自測 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextMobile = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
function normalizeCode(s){return String(s||'').replace(/[\s-]/g,'').toUpperCase()}

function buildIndex(catalog){const m=new Map();for(const it of catalog)m.set(normalizeCode(it.barcode),it);return m}
function createStocktake(catalog){const idx=buildIndex(catalog),states=new Map(),unknowns=new Map();const ok=(it,a)=>({ok:true,barcode:it.barcode,title:it.title,system:it.stock,actual:a,diff:a-it.stock});const addUnknown=code=>{unknowns.set(code,(unknowns.get(code)||0)+1);return{ok:false,error:'未知條碼',code}};const api={scan(code,qty=1){const k=normalizeCode(code),it=idx.get(k);if(!it)return addUnknown(k);if(!Number.isInteger(qty)||qty<=0)return{ok:false,error:'數量須為正整數'};let s=states.get(k);if(!s)states.set(k,s={item:it,actual:0});s.actual+=qty;return ok(s.item,s.actual)},setActual(code,n){if(!Number.isInteger(n)||n<0)return{ok:false,error:'數量須為非負整數'};const k=normalizeCode(code),it=idx.get(k);if(!it)return{ok:false,error:'未知條碼',code:k};let s=states.get(k);if(!s)states.set(k,s={item:it,actual:0});s.actual=n;return ok(s.item,s.actual)},summary(){const items=[...states.values()].map(s=>({barcode:s.item.barcode,title:s.item.title,system:s.item.stock,actual:s.actual,diff:s.actual-s.item.stock}));let shortage=0,overage=0;for(const x of items){if(x.diff<0)shortage-=x.diff;else if(x.diff>0)overage+=x.diff}return{items,counted:items.length,shortage,overage,unknowns:[...unknowns].map(([code,count])=>({code,count}))}},toRecord(note){const d=new Date(),p=n=>String(n).padStart(2,'0');return{id:'ST'+Date.now(),date:`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`,items:api.summary().items,note:note||''}}};return api}

function createCart(catalog,opts={}){const idx=buildIndex(catalog),allow=!!(opts&&opts.allowOversell),m=new Map();const item=k=>idx&&typeof idx.get==='function'?idx.get(k):idx&&idx[k];const cp=l=>({barcode:l.barcode,title:l.title,price:l.price,qty:l.qty,amount:l.amount});const put=(k,it,q)=>{const l={barcode:it.barcode??k,title:it.title,price:it.price,qty:q,amount:it.price*q};m.set(k,l);return l};return{add(code,qty=1){const k=normalizeCode(code),it=item(k);if(!it)return{ok:false,error:'未知條碼'};if(!Number.isInteger(qty)||qty<=0)return{ok:false,error:'數量須為正整數'};const inCart=m.get(k)?.qty||0,nq=inCart+qty;if(!allow&&nq>it.stock)return{ok:false,error:'庫存不足',stock:it.stock,inCart};return{ok:true,line:cp(put(k,it,nq))}},setQty(code,qty){if(qty!==0&&(!Number.isInteger(qty)||qty<0))return{ok:false,error:'數量須為正整數'};const k=normalizeCode(code);if(qty===0){m.delete(k);return{ok:true,removed:true}}const it=item(k);if(!it)return{ok:false,error:'未知條碼'};const inCart=m.get(k)?.qty||0;if(!allow&&qty>it.stock)return{ok:false,error:'庫存不足',stock:it.stock,inCart};return{ok:true,line:cp(put(k,it,qty))}},remove(code){return{ok:true,removed:m.delete(normalizeCode(code))}},clear(){m.clear();return{ok:true}},lines(){return [...m.values()].map(cp)},subtotal(){let s=0;for(const l of m.values())s+=l.amount;return s},count(){let n=0;for(const l of m.values())n+=l.qty;return n}}}

const toNumber = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function calcTotals(subtotal, discountPercent = 0, discountAmount = 0) {
  const s = Math.max(0, Math.round(toNumber(subtotal)));
  const p = Math.min(100, Math.max(0, toNumber(discountPercent)));
  const a = Math.max(0, Math.round(toNumber(discountAmount)));
  const discount = Math.min(s, Math.round(s * p / 100) + a);
  const total = s - discount;

  return { subtotal: s, discount, total };
}

function calcChange(total, tendered) {
  total = toNumber(total);
  tendered = toNumber(tendered);

  if (tendered < total) {
    return { ok: false, error: '收款不足', short: total - tendered };
  }

  return { ok: true, change: tendered - total };
}

function buildSale(lines, totals, tendered) {
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  return {
    id: 'S' + Date.now(),
    date,
    items: lines,
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    tendered,
    change: tendered - totals.total
  };
}

// 收銀 totals/checkout: PM 組裝膠水, 內部用 hy4flash-free 的 calcTotals/calcChange/buildSale
function attachCheckout(cart) {
  cart.totals = function (discountPercent, discountAmount) {
    return calcTotals(cart.subtotal(), discountPercent || 0, discountAmount || 0);
  };
  cart.checkout = function (tendered, discountPercent, discountAmount) {
    if (cart.count() === 0) return { ok: false, error: '購物車為空' };
    const totals = cart.totals(discountPercent, discountAmount);
    const ch = calcChange(totals.total, tendered);
    if (!ch.ok) return { ok: false, error: ch.error, short: ch.short, total: totals.total };
    const sale = buildSale(cart.lines(), totals, tendered);
    cart.clear();
    return { ok: true, sale };
  };
  return cart;
}
const _createCart = createCart;
createCart = function (catalog, opts) { return attachCheckout(_createCart(catalog, opts)); };

return { normalizeCode, buildIndex, createStocktake, createCart, calcTotals, calcChange, buildSale };
});

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const { createStocktake, createCart, calcChange } = module.exports;
  const catalog = [
    { barcode: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: 10 },
    { barcode: '9786269316113', title: '民法概要學霸筆記書', price: 580, stock: 3 }
  ];
  // 盤點: 掃描累加 / 連字號正規化 / 未知條碼 / setActual / summary
  const st = createStocktake(catalog);
  assert.strictEqual(st.scan('978-626-931610-6').actual, 1);
  assert.strictEqual(st.scan('9786269316106', 7).diff, -2);
  assert.strictEqual(st.scan('0000000000000').ok, false);
  st.scan('0000000000000');
  assert.strictEqual(st.setActual('9786269316113', 5).diff, 2);
  assert.strictEqual(st.setActual('9786269316113', -1).ok, false);
  const sum = st.summary();
  assert.strictEqual(sum.counted, 2);
  assert.strictEqual(sum.shortage, 2);
  assert.strictEqual(sum.overage, 2);
  assert.deepStrictEqual(sum.unknowns, [{ code: '0000000000000', count: 2 }]);
  const rec = st.toRecord('月盤');
  assert.ok(rec.id.startsWith('ST') && /^\d{4}-\d{2}-\d{2}$/.test(rec.date) && rec.items.length === 2);
  // 收銀: 加入 / 庫存不足擋下 / allowOversell
  const cart = createCart(catalog);
  assert.strictEqual(cart.add('9786269316106', 2).line.amount, 1300);
  const over = cart.add('9786269316113', 4);
  assert.strictEqual(over.ok, false); assert.strictEqual(over.error, '庫存不足'); assert.strictEqual(over.stock, 3);
  assert.strictEqual(cart.count(), 2, '庫存不足不得加入');
  assert.strictEqual(createCart(catalog, { allowOversell: true }).add('9786269316113', 4).ok, true);
  assert.strictEqual(cart.add('9999999999999').error, '未知條碼');
  // setQty 0 移除 / 折扣 / 收款不足不清車 / 結帳找零清車
  cart.add('9786269316113', 1);
  assert.strictEqual(cart.subtotal(), 1880);
  assert.deepStrictEqual(cart.totals(10, 8), { subtotal: 1880, discount: 196, total: 1684 });
  const short = cart.checkout(1000, 10, 8);
  assert.strictEqual(short.ok, false); assert.strictEqual(short.short, 684);
  assert.strictEqual(cart.count(), 3, '收款不足不得清車');
  const done = cart.checkout(2000, 10, 8);
  assert.strictEqual(done.ok, true);
  assert.strictEqual(done.sale.change, 316);
  assert.strictEqual(done.sale.items.length, 2);
  assert.strictEqual(cart.count(), 0, '結帳後清車');
  assert.strictEqual(cart.checkout(2000).error, '購物車為空');
  cart.add('9786269316106'); cart.setQty('9786269316106', 0);
  assert.strictEqual(cart.count(), 0);
  assert.deepStrictEqual(calcChange(1684, 2000), { ok: true, change: 316 });
  console.log('next-mobile self-test PASS (stocktake scan/unknown/setActual/shortage-overage, cart oversell-block/allow, discount, short-tender-keeps-cart, checkout-change-clears)');
}
