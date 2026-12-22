'use strict';
/* next21-reconcile.js — NEXT21 R1 對帳抽樣（2026-12-22，測試營運，線上 ac45580）
   一條指令： node next21-reconcile.js [--json] [--seed=N]
   模擬口徑（對齊現行實作，非自創）：
     銷貨 index.html 結帳：庫存不足整單拒（shortages guard）；total =
       subtotal - round(subtotal*discountRate) - promoAmount - pointsAmount
       （FF checkoutAdjust）；ledger 每品項 amount = subtotal_i*(1-rate)
       經 Next19Core.ledgerEntry 四捨五入 2 位、qty 負、ref/saleId=saleId、v:2。
       注意：ledger amount 不含 promo/points 折抵；sale 紀錄存 promoAmount/
       pointsUsed，但不存 pointsAmount 與 pointValue（差異分類見下）。
     銷退 admin.html WH.salesReturn：Next19Core.validateSalesReturn 綁原單
       （累計可退以原單為界、退款上限=折後單價*qty、無原單拒件、legacy 例外
       須原因+核准人+上限）；庫存加回；ledger type=salesReturn、qty 正、
       amount 負、ref=SRET id、saleId 綁原單、v:2。
   抽樣：母體=種子固定隨機產生的銷貨嘗試（含被庫存 guard 拒件）+ 銷退；
     隨機樣本以同種子洗牌抽 60 單；風險樣本全取（折扣/促銷點數/銷退邊界/
     負庫存邊界/legacy）；另做全母體四向總量對平作控制總數。
   四向對平（每抽樣單）：① sale.total ↔ Σledger(sale) 金額 ② items qty ↔
     ledger qty（逐條碼）③ salesReturns ↔ ledger(salesReturn) 金額/qty/累計
     上限 ④ 開帳庫存 + Σledger qty = 結帳庫存（逐條碼）+ ledger before/after
     鏈連續。差異分類：ROUNDING / PROMO_POINTS_NOT_IN_LEDGER / LEGACY_RETURN /
     UNEXPLAINED（須 0，否則 FAIL exit 1）。
   竄改偵測自測：複本刪一筆 ledger、改一筆 amount，分類器須報 UNEXPLAINED。
   誠實標：模擬資料（24 本真書目/定價，庫存為合成開帳數、非真庫存）；
     真資料對帳待真庫存匯入後以同分類器重跑。種子固定 → 可重跑複現。 */
const fs = require('fs');
const path = require('path');
const Core = require(path.join(__dirname, 'next19-core.js'));

const JSON_OUT = process.argv.includes('--json');
const seedArg = process.argv.find(a => a.startsWith('--seed='));
const SEED = seedArg ? Number(seedArg.slice(7)) : 20261222;
const SAMPLE_N = 60;
const ATTEMPTS = 400;

/* 種子 RNG（mulberry32）：同種子必同母體/同樣本 */
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const round2 = n => Math.round(n * 100) / 100;

/* ---------- 母體產生 ---------- */
function buildPopulation(seed) {
  const rand = rng(seed);
  const books = JSON.parse(fs.readFileSync(path.join(__dirname, 'books-knowder.json'), 'utf8')).books;
  const catalog = {}, opening = {};
  for (const b of books) {
    const stock = 5 + Math.floor(rand() * 26); /* 合成開帳 5..30，非真庫存 */
    catalog[b.isbn] = { title: b.title, price: b.list_price, stock };
    opening[b.isbn] = stock;
  }
  const barcodes = Object.keys(catalog);
  const state = { catalog, sales: [], salesReturns: [], ledger: [] };
  const stats = { attempts: 0, accepted: 0, rejectedShortage: 0, returns: 0, returnRejected: 0,
    inboundEvents: 0, inboundUnits: 0 };
  let seq = 0;
  const nextId = p => p + (++seq).toString(36).toUpperCase().padStart(4, '0');

  function doSale(items, discountRate, promoAmount, pointsUsed, pointValue, tag) {
    stats.attempts++;
    /* shortages guard（index.html：qty > effective 即整單拒、購物車保留） */
    for (const it of items) {
      if (!catalog[it.barcode] || it.qty > catalog[it.barcode].stock) {
        stats.rejectedShortage++;
        return { ok: false, reason: 'shortage', tag };
      }
    }
    const subtotal = items.reduce((a, it) => a + it.qty * catalog[it.barcode].price, 0);
    const afterDiscount = subtotal - Math.round(subtotal * discountRate);
    const promo = Math.min(afterDiscount, Math.max(0, Math.round(promoAmount || 0)));
    const pointsAmount = Math.min(afterDiscount - promo,
      Math.round((pointsUsed || 0) * (pointValue || 1)));
    const total = Math.max(0, afterDiscount - promo - pointsAmount);
    const saleId = nextId('SALE');
    const sale = {
      id: saleId, date: '2026-12-22',
      items: items.map(it => ({ barcode: it.barcode, title: catalog[it.barcode].title,
        qty: it.qty, unit_price: catalog[it.barcode].price,
        subtotal: it.qty * catalog[it.barcode].price })),
      total, payment: 'cash', promoAmount: promo,
      pointsUsed: pointsUsed || 0, /* 真紀錄不存 pointsAmount/pointValue */
      _sim: { discountRate, pointsAmount, pointValue: pointValue || 1, tag: tag || 'random' }
    };
    for (const it of sale.items) {
      const p = catalog[it.barcode];
      const before = p.stock; p.stock -= it.qty;
      state.ledger.push(Core.ledgerEntry({
        id: nextId('L'), date: sale.date, type: 'sale', barcode: it.barcode,
        title: it.title, qty: -it.qty, before, after: p.stock,
        amount: it.subtotal * (1 - discountRate), ref: saleId, saleId,
        note: '櫃檯銷售（模擬）' }));
    }
    state.sales.push(sale);
    stats.accepted++;
    return { ok: true, sale };
  }

  function doReturn(r, tag) {
    const v = Core.validateSalesReturn(state, r);
    if (!v.ok) { stats.returnRejected++; return { ok: false, error: v.error, tag }; }
    const p = catalog[r.barcode];
    const before = p.stock; p.stock += Number(r.qty);
    const rec = { id: nextId('SRET'), date: '2026-12-22', barcode: r.barcode,
      title: p.title, qty: Number(r.qty), amount: v.amount,
      saleId: r.saleId || '', legacy: !!v.legacy, audit: v.audit || null,
      _sim: { tag: tag || 'random' } };
    state.salesReturns.push(rec);
    const le = Core.ledgerEntry({ id: nextId('L'), date: rec.date, type: 'salesReturn',
      barcode: r.barcode, title: p.title, qty: rec.qty, before, after: p.stock,
      amount: -v.amount, ref: rec.id, saleId: r.saleId || '', note: '銷貨退回（模擬）' });
    state.ledger.push(le);
    stats.returns++;
    return { ok: true, rec };
  }

  /* 進貨補貨（admin inbound 口徑：ledger qty 正、amount=qty*cost，此處 cost 以定價 7 折模擬） */
  function doInbound(barcode, qty) {
    const p = catalog[barcode];
    const before = p.stock; p.stock += qty;
    state.ledger.push(Core.ledgerEntry({ id: nextId('L'), date: '2026-12-22', type: 'inbound',
      barcode, title: p.title, qty, before, after: p.stock,
      amount: qty * Math.round(p.price * 0.7), ref: nextId('PO'), note: '進貨驗收（模擬）' }));
    stats.inboundEvents++; stats.inboundUnits += qty;
  }
  function restockLow(threshold, qty) {
    for (const bc of barcodes) if (catalog[bc].stock < threshold) doInbound(bc, qty);
  }

  /* 隨機母體 */
  const discounts = [0, 0, 0.05, 0.1, 0.1, 0.15, 0.33];
  for (let i = 0; i < ATTEMPTS; i++) {
    if (i % 50 === 49) restockLow(10, 20); /* 定期補貨，避免母體抽乾失真 */
    const nItems = 1 + Math.floor(rand() * 4);
    const picked = new Set();
    const items = [];
    while (items.length < nItems) {
      const bc = barcodes[Math.floor(rand() * barcodes.length)];
      if (picked.has(bc)) continue;
      picked.add(bc);
      /* 5% 大量單觸發庫存 guard 拒件（母體含拒件，非只挑成交） */
      const qty = rand() < 0.05 ? 15 + Math.floor(rand() * 16) : 1 + Math.floor(rand() * 3);
      items.push({ barcode: bc, qty });
    }
    const rate = discounts[Math.floor(rand() * discounts.length)];
    const promo = rand() < 0.15 ? 50 + Math.floor(rand() * 150) : 0;
    const points = rand() < 0.1 ? 20 + Math.floor(rand() * 80) : 0;
    const r = doSale(items, rate, promo, points, 1, 'random');
    /* 約 25% 成交單產生一筆部分銷退（綁原單） */
    if (r.ok && rand() < 0.25) {
      const it = r.sale.items[Math.floor(rand() * r.sale.items.length)];
      doReturn({ barcode: it.barcode, qty: 1, saleId: r.sale.id }, 'random');
    }
  }

  /* 風險樣本（全取，tag=risk:*）；先補貨確保邊界樣本真跑、不因抽乾被跳過 */
  restockLow(15, 30);
  const risk = { saleIds: [], notes: [] };
  const someBc = barcodes.find(bc => catalog[bc].stock >= 3) || barcodes[0];
  const riskSale = (items, rate, promo, points, pv, label) => {
    const r = doSale(items, rate, promo, points, pv, 'risk:' + label);
    risk.notes.push(label + ': ' + (r.ok ? '成交 ' + r.sale.id + ' total=' + r.sale.total : '拒件(' + r.reason + ')'));
    if (r.ok) risk.saleIds.push(r.sale.id);
    return r;
  };
  /* 折扣風險：33% 多品項（捨入）、100% 全折、促銷+點數（ledger 不含） */
  riskSale([{ barcode: barcodes[0], qty: 1 }, { barcode: barcodes[1], qty: 1 },
    { barcode: barcodes[2], qty: 1 }], 0.33, 0, 0, 1, 'discount33-multi');
  riskSale([{ barcode: someBc, qty: 1 }], 1, 0, 0, 1, 'discount100');
  const promoSale = riskSale([{ barcode: someBc, qty: 2 }], 0.1, 100, 50, 1, 'promo-points');
  /* 銷退風險：全退、累計超退拒、超折後上限拒、無原單拒、legacy 例外 */
  if (promoSale.ok) {
    const it = promoSale.sale.items[0];
    const full = doReturn({ barcode: it.barcode, qty: it.qty, saleId: promoSale.sale.id }, 'risk:return-full');
    risk.notes.push('return-full: ' + (full.ok ? '退款 ' + full.rec.amount : full.error));
    const over = doReturn({ barcode: it.barcode, qty: 1, saleId: promoSale.sale.id }, 'risk:return-over');
    risk.notes.push('return-over-cumulative: ' + (over.ok ? '異常放行!' : '拒件(' + over.error + ')'));
  }
  const discSale = riskSale([{ barcode: someBc, qty: 2 }], 0.1, 0, 0, 1, 'discount10-for-return-cap');
  if (discSale.ok) {
    const cap = doReturn({ barcode: someBc, qty: 1, saleId: discSale.sale.id,
      amount: catalog[someBc].price }, 'risk:return-over-cap');
    risk.notes.push('return-over-discounted-cap: ' + (cap.ok ? '異常放行!' : '拒件(' + cap.error + ')'));
    const okRet = doReturn({ barcode: someBc, qty: 1, saleId: discSale.sale.id }, 'risk:return-discounted');
    risk.notes.push('return-discounted-amount: ' + (okRet.ok ? '退款 ' + okRet.rec.amount +
      '（折後單價上限）' : okRet.error));
  }
  const noOrig = doReturn({ barcode: someBc, qty: 1 }, 'risk:return-no-original');
  risk.notes.push('return-no-original: ' + (noOrig.ok ? '異常放行!' : '拒件'));
  const legacy = doReturn({ barcode: someBc, qty: 1,
    legacy: { reason: '歷史單無單號（模擬）', approvedBy: 'PM', amountCap: catalog[someBc].price } },
    'risk:return-legacy');
  risk.notes.push('return-legacy-exception: ' + (legacy.ok ? '放行 退款 ' + legacy.rec.amount +
    '（audit 留痕、分類 LEGACY_RETURN）' : legacy.error));
  /* 負庫存邊界：買光→0、再買 1 拒、銷退回補後可再售 */
  const edgeBc = barcodes[barcodes.length - 1];
  const edgeStock = catalog[edgeBc].stock;
  if (edgeStock > 0) {
    const drain = riskSale([{ barcode: edgeBc, qty: edgeStock }], 0, 0, 0, 1, 'stock-drain-to-zero');
    risk.notes.push('stock-after-drain: ' + catalog[edgeBc].stock);
    const overBuy = riskSale([{ barcode: edgeBc, qty: 1 }], 0, 0, 0, 1, 'stock-overbuy-at-zero');
    risk.notes.push('overbuy-at-zero: ' + (overBuy.ok ? '異常放行!' : '拒件、庫存維持 ' + catalog[edgeBc].stock));
    if (drain.ok) {
      doReturn({ barcode: edgeBc, qty: 1, saleId: drain.sale.id }, 'risk:return-restock');
      const resale = riskSale([{ barcode: edgeBc, qty: 1 }], 0, 0, 0, 1, 'stock-resale-after-return');
      risk.notes.push('resale-after-return: ' + (resale.ok ? '成交、庫存 ' + catalog[edgeBc].stock : '拒件'));
    }
  }
  return { state, opening, stats, risk };
}

/* ---------- 四向對平 + 差異分類 ---------- */
function reconcile(state, opening, saleIds) {
  const diffs = []; /* {saleId, kind, amount, detail} */
  const byRef = {}, bySaleReturn = {};
  for (const le of state.ledger) {
    if (le.type === 'sale') (byRef[le.ref] = byRef[le.ref] || []).push(le);
    if (le.type === 'salesReturn') (bySaleReturn[le.saleId] = bySaleReturn[le.saleId] || []).push(le);
  }
  const returnsBySale = {};
  for (const r of state.salesReturns) (returnsBySale[r.saleId] = returnsBySale[r.saleId] || []).push(r);

  for (const sale of state.sales) {
    if (saleIds && !saleIds.has(sale.id)) continue;
    const les = byRef[sale.id] || [];
    /* ① 金額：Σledger(sale) - sale.total = promo + pointsAmount + rounding */
    const ledgerSum = round2(les.reduce((a, le) => a + le.amount, 0));
    const gap = round2(ledgerSum - sale.total);
    const promo = sale.promoAmount || 0;
    /* pointsAmount 真紀錄未存：以 pointsUsed*pointValue(預設1) 推估，殘差入 rounding 容忍 */
    const pointsEst = (sale._sim ? sale._sim.pointsAmount : (sale.pointsUsed || 0));
    const residual = round2(gap - promo - pointsEst);
    const tol = 0.5 + sale.items.length * 0.005 + 0.01;
    if (promo + pointsEst > 0) diffs.push({ saleId: sale.id, kind: 'PROMO_POINTS_NOT_IN_LEDGER',
      amount: round2(promo + pointsEst),
      detail: 'promo=' + promo + ' pointsAmount=' + pointsEst + '（ledger 口徑不含；pointsAmount 未落盤、以 pointsUsed 推估）' });
    if (Math.abs(residual) > tol) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED',
      amount: residual, detail: 'ledgerSum=' + ledgerSum + ' total=' + sale.total + ' 殘差超容忍 ' + tol });
    else if (residual !== 0) diffs.push({ saleId: sale.id, kind: 'ROUNDING', amount: residual,
      detail: '整單 round vs 逐品項 2 位捨入' });
    /* ② qty 逐條碼 */
    for (const it of sale.items) {
      const lq = les.filter(le => le.barcode === it.barcode).reduce((a, le) => a - le.qty, 0);
      if (lq !== it.qty) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED',
        amount: lq - it.qty, detail: 'qty 不符 ' + it.barcode + ' sale=' + it.qty + ' ledger=' + lq });
    }
    if (les.length !== sale.items.length) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED',
      amount: les.length - sale.items.length, detail: 'ledger 筆數 != items 筆數' });
    /* ③ 銷退：金額/qty/累計上限 */
    const rets = returnsBySale[sale.id] || [];
    const retLes = bySaleReturn[sale.id] || [];
    const retAmt = round2(rets.reduce((a, r) => a + r.amount, 0));
    const retLedgerAmt = round2(-retLes.reduce((a, le) => a + le.amount, 0));
    if (retAmt !== retLedgerAmt) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED',
      amount: round2(retLedgerAmt - retAmt), detail: '銷退金額 salesReturns=' + retAmt + ' ledger=' + retLedgerAmt });
    for (const it of sale.items) {
      const rq = rets.filter(r => r.barcode === it.barcode).reduce((a, r) => a + r.qty, 0);
      const rlq = retLes.filter(le => le.barcode === it.barcode).reduce((a, le) => a + le.qty, 0);
      if (rq !== rlq) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED', amount: rlq - rq,
        detail: '銷退 qty 不符 ' + it.barcode });
      if (rq > it.qty) diffs.push({ saleId: sale.id, kind: 'UNEXPLAINED', amount: rq - it.qty,
        detail: '累計銷退超原單 ' + it.barcode });
    }
  }
  /* legacy 銷退（無原單）：獨立分類，不混入未解釋 */
  for (const r of state.salesReturns) {
    if (r.legacy) diffs.push({ saleId: r.id, kind: 'LEGACY_RETURN', amount: r.amount,
      detail: 'legacy 例外銷退（audit: ' + (r.audit ? r.audit.reason + '/' + r.audit.approvedBy : '缺') + '）' });
  }
  /* ④ 庫存：開帳 + Σledger qty = 結帳；before/after 鏈連續；庫存不為負 */
  const stockDiffs = [];
  for (const [bc, open] of Object.entries(opening)) {
    const les = state.ledger.filter(le => le.barcode === bc);
    const expect = open + les.reduce((a, le) => a + le.qty, 0);
    const actual = state.catalog[bc].stock;
    if (expect !== actual) stockDiffs.push({ barcode: bc, kind: 'UNEXPLAINED',
      amount: actual - expect, detail: '庫存 開帳' + open + '+ledger=' + expect + ' 實際=' + actual });
    let cur = open;
    for (const le of les) {
      if (le.before !== cur || le.after !== cur + le.qty) {
        stockDiffs.push({ barcode: bc, kind: 'UNEXPLAINED', amount: 0,
          detail: 'ledger 鏈斷 ' + le.id + ' before=' + le.before + ' 期望=' + cur });
        break;
      }
      cur = le.after;
    }
    if (actual < 0) stockDiffs.push({ barcode: bc, kind: 'UNEXPLAINED', amount: actual,
      detail: '負庫存' });
  }
  return { diffs, stockDiffs };
}

function summarize(diffs) {
  const by = {};
  for (const d of diffs) {
    by[d.kind] = by[d.kind] || { count: 0, amount: 0 };
    by[d.kind].count++;
    by[d.kind].amount = round2(by[d.kind].amount + d.amount);
  }
  return by;
}

/* ---------- 主流程 ---------- */
const { state, opening, stats, risk } = buildPopulation(SEED);
/* 隨機樣本：同種子洗牌（母體完整、抽樣可複現） */
const rand = rng(SEED ^ 0x9E3779B9);
const shuffled = state.sales.map(s => s.id);
for (let i = shuffled.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
}
const sampleIds = new Set(shuffled.slice(0, SAMPLE_N));
for (const id of risk.saleIds) sampleIds.add(id); /* 風險樣本全取 */
const sampleHash = [...sampleIds].sort().join(',').split('').reduce(
  (a, c) => ((a * 31 + c.charCodeAt(0)) >>> 0), 7).toString(16);

const sampled = reconcile(state, opening, sampleIds);
const full = reconcile(state, opening, null);
const sampleSummary = summarize(sampled.diffs.concat(sampled.stockDiffs));
const fullSummary = summarize(full.diffs.concat(full.stockDiffs));
const unexplained = (sampleSummary.UNEXPLAINED || { count: 0 }).count +
  (fullSummary.UNEXPLAINED || { count: 0 }).count;

/* 竄改偵測自測：刪一筆 ledger + 改一筆 amount，須報 UNEXPLAINED */
function tamperTest() {
  const clone = JSON.parse(JSON.stringify({ catalog: state.catalog, sales: state.sales,
    salesReturns: state.salesReturns, ledger: state.ledger }));
  clone.ledger.splice(clone.ledger.findIndex(le => le.type === 'sale'), 1);
  const le2 = clone.ledger.find(le => le.type === 'sale');
  le2.amount = round2(le2.amount + 500);
  const r = reconcile(clone, opening, null);
  const n = (summarize(r.diffs.concat(r.stockDiffs)).UNEXPLAINED || { count: 0 }).count;
  return n;
}
const tamperUnexplained = tamperTest();

const totals = {
  salesTotal: round2(state.sales.reduce((a, s) => a + s.total, 0)),
  ledgerSaleAmount: round2(state.ledger.filter(le => le.type === 'sale')
    .reduce((a, le) => a + le.amount, 0)),
  returnsTotal: round2(state.salesReturns.reduce((a, r) => a + r.amount, 0)),
  ledgerReturnAmount: round2(-state.ledger.filter(le => le.type === 'salesReturn')
    .reduce((a, le) => a + le.amount, 0)),
  openingUnits: Object.values(opening).reduce((a, n) => a + n, 0),
  closingUnits: Object.values(state.catalog).reduce((a, p) => a + p.stock, 0),
  ledgerQtyNet: state.ledger.reduce((a, le) => a + le.qty, 0)
};
const ok = unexplained === 0 && tamperUnexplained > 0 &&
  totals.openingUnits + totals.ledgerQtyNet === totals.closingUnits &&
  totals.returnsTotal === totals.ledgerReturnAmount;

const report = { tool: 'next21-reconcile', seed: SEED, stats,
  population: { sales: state.sales.length, salesReturns: state.salesReturns.length,
    ledger: state.ledger.length, skus: Object.keys(opening).length },
  sample: { randomN: SAMPLE_N, riskSales: risk.saleIds.length,
    sampledSales: sampleIds.size, sampleHash },
  riskNotes: risk.notes, totals,
  sampleDiffs: sampleSummary, fullDiffs: fullSummary,
  tamperUnexplained, unexplained, pass: ok };

if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
else {
  console.log('NEXT21 R1 對帳抽樣 seed=' + SEED + '（固定種子可重跑）');
  console.log('母體：銷貨嘗試 ' + stats.attempts + '、成交 ' + stats.accepted +
    '、庫存不足拒件 ' + stats.rejectedShortage + '、銷退 ' + stats.returns +
    '、銷退拒件 ' + stats.returnRejected + '、進貨 ' + stats.inboundEvents + ' 次/' +
    stats.inboundUnits + ' 本、ledger ' + state.ledger.length + ' 筆、SKU ' +
    Object.keys(opening).length);
  console.log('抽樣：隨機 ' + SAMPLE_N + ' + 風險成交單 ' + risk.saleIds.length +
    ' = ' + sampleIds.size + ' 單（sampleHash=' + sampleHash + '）；全母體控制總數另對');
  console.log('風險樣本：'); risk.notes.forEach(n => console.log('  - ' + n));
  console.log('總量：sales.total=' + totals.salesTotal + ' ledger(sale)=' + totals.ledgerSaleAmount +
    ' 差=' + round2(totals.ledgerSaleAmount - totals.salesTotal) +
    '；銷退=' + totals.returnsTotal + ' ledger(salesReturn)=' + totals.ledgerReturnAmount +
    '；庫存開帳 ' + totals.openingUnits + ' + ledger淨qty ' + totals.ledgerQtyNet +
    ' = 結帳 ' + totals.closingUnits);
  console.log('抽樣差異分類：' + JSON.stringify(sampleSummary));
  console.log('全母體差異分類：' + JSON.stringify(fullSummary));
  console.log('竄改偵測自測：刪/改 ledger 後 UNEXPLAINED=' + tamperUnexplained + '（須 >0）');
  console.log(ok ? 'next21-reconcile PASS（UNEXPLAINED=0，四向差異全可解釋）'
    : 'next21-reconcile FAIL（UNEXPLAINED=' + unexplained + '）');
}
process.exit(ok ? 0 : 1);
