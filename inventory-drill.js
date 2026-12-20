#!/usr/bin/env node
/* 進銷存全流程隔離演練：抽 admin.html WH-CORE 於 vm 跑虛構 state。
   不碰 localStorage/Supabase/真資料；fetch/localStorage 陷阱計數須為 0。 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const crypto = require('crypto');

const admin = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
const m = admin.match(/\/\/ WH-CORE-START([\s\S]*?)\/\/ WH-CORE-END/);
if (!m) { console.error('WH-CORE not found'); process.exit(1); }

const counters = { fetch: 0, storage: 0 };
const sandbox = {
  console, Intl, Date, Math, JSON, Number, String, Object, Array,
  fetch: () => { counters.fetch++; throw new Error('fetch forbidden in drill'); },
  localStorage: { getItem: () => { counters.storage++; throw new Error('storage forbidden'); },
                  setItem: () => { counters.storage++; throw new Error('storage forbidden'); } },
};
vm.createContext(sandbox);
vm.runInContext(m[1] + '\n;this.WH = WH;', sandbox);
const WH = sandbox.WH;

let pass = 0, fail = 0; const warns = []; const lines = [];
function ok(name, cond, detail) {
  if (cond) { pass++; lines.push(`PASS ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; lines.push(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
function throws(name, fn) {
  try { fn(); ok(name, false, '未擋下'); } catch (e) { ok(name, true, e.message); }
}
function warn(name, detail) { warns.push(`${name} — ${detail}`); lines.push(`WARN ${name} — ${detail}`); }

const A = '9786269316106', B = '9786269316113', C = '9786269982875';
function freshState() {
  return {
    catalog: {
      [A]: { title: '土地登記實務學霸筆記書(演練)', price: 650, cost: 455, stock: 10 },
      [B]: { title: '民法概要學霸筆記書(演練)', price: 580, cost: 406, stock: 8 },
      [C]: { title: '決戰30天不動產估價概要(演練)', price: 500, cost: 350, stock: 0 },
    },
    suppliers: [], purchases: [], supplierReturns: [], ledger: [], stocktakes: [],
    customers: [], receivables: [], salesReturns: [], sales: [],
  };
}
const seedHash = crypto.createHash('sha256').update(JSON.stringify(freshState().catalog)).digest('hex').slice(0, 12);
const st = freshState();
const initial = { [A]: 10, [B]: 8, [C]: 0 };

// 1 進貨：建單 pending 不入庫
const sup = WH.addSupplier(st, { name: '演練供應商', payRate: 70 });
const po = WH.createPurchase(st, sup.id, [
  { barcode: A, qty: 20 }, { barcode: B, qty: 10 }, { barcode: C, qty: 15 }]);
ok('進貨建單pending不入庫', po.status === 'pending' && st.catalog[A].stock === 10 && st.catalog[C].stock === 0);
ok('進貨單金額', po.total === 18410, `total=${po.total} (20*455+10*406+15*350)`);
WH.receivePurchase(st, po.id);
ok('驗收入庫', st.catalog[A].stock === 30 && st.catalog[B].stock === 18 && st.catalog[C].stock === 15,
   `A30 B18 C15`);
ok('驗收後庫存值', WH.inventoryValue(st) === 26208, `=${WH.inventoryValue(st)}`);
throws('重複驗收擋下', () => WH.receivePurchase(st, po.id));
ok('重複驗收庫存不變', st.catalog[A].stock === 30);

// 2 銷售：模擬 index 結帳（購物車庫存上限 + 扣庫存 + sale 台帳 + sales 紀錄）
function checkout(state, cart) {
  const items = [];
  for (const [barcode, qty] of Object.entries(cart)) {
    const p = state.catalog[barcode];
    if (!p || qty > p.stock) throw new Error('庫存不足 ' + barcode);
    items.push({ barcode, title: p.title, qty, unit_price: p.price, subtotal: p.price * qty });
  }
  const total = items.reduce((a, i) => a + i.subtotal, 0);
  const saleId = 'SALE-DRILL-1';
  for (const item of items) {
    const p = state.catalog[item.barcode]; p.stock -= item.qty;
    state.ledger.push({ id: 'L-' + item.barcode, time: new Date().toISOString(), date: WH.today(),
      type: 'sale', barcode: item.barcode, title: item.title, qty: -item.qty,
      before: p.stock + item.qty, after: p.stock, amount: item.subtotal, ref: saleId, note: '櫃檯銷售(演練)' });
  }
  state.sales.push({ id: saleId, date: WH.today(), items, total, payment: 'cash' });
  return total;
}
const saleTotal = checkout(st, { [A]: 5, [B]: 3, [C]: 4 });
ok('銷售扣庫存', st.catalog[A].stock === 25 && st.catalog[B].stock === 15 && st.catalog[C].stock === 11);
ok('銷售金額', saleTotal === 6990, `=${saleTotal}`);
throws('超庫存結帳擋下', () => checkout(st, { [C]: 99 }));

// 3 退貨：銷貨退回 + 退供應商
WH.salesReturn(st, { barcode: A, qty: 2, amount: 1300, customerName: '演練客', reason: '演練' });
ok('銷退加庫存', st.catalog[A].stock === 27);
throws('銷退超額擋下', () => WH.salesReturn(st, { barcode: A, qty: 1, amount: 651 }));
WH.supplierReturn(st, { barcode: B, qty: 2, supplierId: sup.id, kind: 'defective' });
ok('退供扣庫存', st.catalog[B].stock === 13);
throws('退供超庫存擋下', () => WH.supplierReturn(st, { barcode: B, qty: 99, supplierId: sup.id }));

// 4 盤點：A 少1、C 多1、B 無差異
const rec = WH.stocktake(st, { [A]: 26, [B]: 13, [C]: 12 }, '演練盤點');
ok('盤點調整', st.catalog[A].stock === 26 && st.catalog[B].stock === 13 && st.catalog[C].stock === 12);
ok('盤點差異紀錄', rec.items.filter(i => i.diff !== 0).length === 2);
throws('盤點負數擋下', () => WH.stocktake(st, { [A]: -1 }));

// 5 對帳三方：state vs 台帳淨額 vs 月報
for (const code of [A, B, C]) {
  const net = st.ledger.filter(x => x.barcode === code).reduce((a, x) => a + x.qty, 0);
  ok(`對帳台帳淨額 ${code.slice(-4)}`, initial[code] + net === st.catalog[code].stock,
     `期初${initial[code]}+淨額${net}=${initial[code] + net} state=${st.catalog[code].stock}`);
  let bal = initial[code], cont = true;
  for (const x of st.ledger.filter(y => y.barcode === code)) {
    if (x.before !== bal || x.after !== bal + x.qty) cont = false;
    bal = x.after;
  }
  ok(`台帳before/after連續 ${code.slice(-4)}`, cont && bal === st.catalog[code].stock);
}
ok('台帳筆數', st.ledger.length === 10, `=${st.ledger.length} (進3+銷3+銷退1+退供1+盤2)`);
const month = WH.today().slice(0, 7);
const rep = WH.monthlyReport(st, month);
ok('月報進貨', rep.inQty === 45 && rep.inAmt === 18410, `inQty=${rep.inQty} inAmt=${rep.inAmt}`);
ok('月報銷售淨額', rep.saleQty === 10 && rep.saleAmt === 5690, `saleQty=${rep.saleQty} saleAmt=${rep.saleAmt} (毛12/6990-銷退2/1300)`);
ok('月報退貨量', rep.retQty === 4, `retQty=${rep.retQty} (退供2+銷退2)`);
ok('月報庫存值', rep.inventoryValue === 21308 && WH.inventoryValue(st) === 21308, `=${rep.inventoryValue}`);
ok('月報熱賣', rep.bestSellers[0].barcode === C && rep.bestSellers[0].qty === 4,
   JSON.stringify(rep.bestSellers.map(b => [b.barcode.slice(-4), b.qty, b.amount])));

// 6 負向/原子性
const st2 = freshState();
const sup2 = WH.addSupplier(st2, { name: '演練供應商2', payRate: 70 });
const po2 = WH.createPurchase(st2, sup2.id, [{ barcode: A, qty: 5 }, { barcode: B, qty: 5 }]);
delete st2.catalog[B];
throws('進貨單商品已刪整單擋下', () => WH.receivePurchase(st2, po2.id));
ok('原子性未部分入庫', st2.catalog[A].stock === 10 && po2.status === 'pending');
throws('進貨數量0擋下', () => WH.createPurchase(st2, sup2.id, [{ barcode: A, qty: 0 }]));
throws('銷退小數擋下', () => WH.salesReturn(st2, { barcode: A, qty: 1.5, amount: 100 }));

// 7 已知缺口探測（WARN 不計 FAIL，須在報告揭露）
const st3 = freshState();
checkout(st3, { [A]: 2 });
WH.salesReturn(st3, { barcode: A, qty: 2, amount: 1300 });
try { WH.salesReturn(st3, { barcode: A, qty: 2, amount: 1300 });
  warn('累計銷退超原銷售未擋', `原銷2本卻累計退4本，庫存=${st3.catalog[A].stock}（期初10）— 無原單連結/累計上限`);
} catch (e) { ok('累計銷退超原銷售擋下', true, e.message); }
const st4 = freshState();
try { const p4 = WH.createPurchase(st4, WH.addSupplier(st4, { name: 's', payRate: 70 }).id, [{ barcode: A, qty: 1.5 }]);
  warn('進貨小數數量未擋', `qty=1.5 建單成功 total=${p4.total}`);
} catch (e) { ok('進貨小數擋下', true, e.message); }
const st5 = freshState();
try { WH.stocktake(st5, { [A]: 2.5 }); warn('盤點小數未擋', `實盤2.5後庫存=${st5.catalog[A].stock}`); }
catch (e) { ok('盤點小數擋下', true, e.message); }
const st6 = freshState();
const sup6 = WH.addSupplier(st6, { name: 's6', payRate: 70 });
WH.receivePurchase(st6, WH.createPurchase(st6, sup6.id, [{ barcode: A, qty: 10, cost: 600 }]).id);
ok('驗收成本加權平均', st6.catalog[A].cost===527.5, `cost=${st6.catalog[A].cost} (10*455+10*600)/20`);

const st7 = freshState();
WH.stocktake(st7, { [A]: '' }); ok('盤點空白跳過不歸零', st7.catalog[A].stock===10, `stock=${st7.catalog[A].stock}`);
WH.stocktake(st7, { [A]: 0 }); ok('盤點顯式0歸零', st7.catalog[A].stock===0);
const st8 = freshState();
try { const p8 = WH.createPurchase(st8, WH.addSupplier(st8, { name: 's8', payRate: 70 }).id, [{ barcode: A, qty: 5, cost: -100 }]);
  warn('進貨負成本未擋', `cost=-100 建單 total=${p8.total}`); }
catch (e) { ok('進貨負成本擋下', true, e.message); }
const st9 = freshState();
try { WH.supplierReturn(st9, { barcode: A, qty: 1.5 }); warn('退供小數未擋', `退1.5後庫存=${st9.catalog[A].stock}`); }
catch (e) { ok('退供小數擋下', true, e.message); }
ok('月報retQty拆分', rep.supplierRetQty===2 && rep.salesRetQty===2 && rep.retQty===4, `退供${rep.supplierRetQty}/銷退${rep.salesRetQty}`);
ok('跨分頁bundle+storage重讀(靜態)', admin.includes('twBookPosWarehouseBundleV1') && admin.includes("addEventListener('storage'"));

ok('隔離fetch=0', counters.fetch === 0, `fetch=${counters.fetch}`);
ok('隔離storage=0', counters.storage === 0, `storage=${counters.storage}`);

console.log(`進銷存演練 seedHash=${seedHash} month=${month}`);
console.log(lines.join('\n'));
console.log(`\n結果 PASS=${pass} FAIL=${fail} WARN=${warns.length}`);
console.log(`期末庫存 A=${st.catalog[A].stock} B=${st.catalog[B].stock} C=${st.catalog[C].stock} 庫存值=${WH.inventoryValue(st)}`);
process.exit(fail ? 1 : 0);
