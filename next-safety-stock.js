'use strict';
/* next-safety-stock.js 安全庫存自動採購草稿 + 呆滯庫存分析 (NEXT17, 第5階)
   軍師孔明 plan: 確認前唯讀;草稿獨立狀態 pending 不寫 stock 主檔不入庫不真送;
   負/異常庫存 clamp 0 標記;倍數 1~5 無效回落 2;同日同清單雜湊冪等;
   呆滯以台北日曆日計 90 天;占用 cost 缺回落 price,再缺標未估。零 outbound。 */
(function (root) {
const CATKEY = 'twBookPosCatalogV1', SALESKEY = 'twBookPosSalesV1',
      POKEY = 'twBookPosPurchaseOrdersV1', BUNDLEKEY = 'twBookPosWarehouseBundleV1';
function load(s, k, d) { try { const v = JSON.parse(s.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function taipeiDate(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(now == null ? Date.now() : now));
}
function dayDiff(fromDateStr, toDateStr) { /* 日曆日差, 以 UTC 午夜計避免 DST */
  const a = Date.parse(String(fromDateStr).slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(toDateStr).slice(0, 10) + 'T00:00:00Z');
  if (!isFinite(a) || !isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}
function normMultiplier(m) { const n = Number(m); return (isFinite(n) && n >= 1 && n <= 5) ? n : 2; }

/* 補貨清單: stock<=safetyStock(預設3); 建議量=補到 safety*倍數; 異常庫存標記 */
function replenishment(catalog, multiplier) {
  const mult = normMultiplier(multiplier == null ? 2 : multiplier);
  const out = [];
  if (!catalog || typeof catalog !== 'object') return out;
  for (const bc of Object.keys(catalog)) {
    const p = catalog[bc] || {};
    let safety = Number(p.safetyStock);
    if (p.safetyStock == null || !isFinite(safety) || safety < 0) safety = 3;
    safety = Math.floor(safety);
    let stock = Number(p.stock), abnormal = false;
    if (!isFinite(stock) || stock < 0) { stock = 0; abnormal = true; }
    stock = Math.floor(stock);
    if (stock <= safety) {
      const target = Math.ceil(safety * mult);
      const suggestQty = Math.max(0, target - stock);
      if (suggestQty > 0) out.push({
        barcode: bc, title: p.title || '', stock, safetyStock: safety,
        suggestQty, cost: (p.cost != null && isFinite(Number(p.cost)) && Number(p.cost) >= 0) ? Number(p.cost) : null,
        abnormal
      });
    }
  }
  return out.sort((a, b) => a.stock - b.stock || (a.barcode < b.barcode ? -1 : 1));
}
function listHash(items) { /* 簡單穩定雜湊, 冪等鍵用 */
  const s = items.map(i => i.barcode + 'x' + i.suggestQty + '@' + (i.cost == null ? '' : i.cost)).sort().join('|');
  let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
/* 建待驗收採購草稿: 同日+同清單雜湊冪等; 只寫 PO+bundle 鏡像, 不動庫存 */
function createDraft(storage, items, now) {
  now = now == null ? Date.now() : now;
  if (!items || !items.length) return { ok: false, error: '無補貨品項,不建單' };
  if (items.some(i => !i.barcode || !Number.isInteger(i.suggestQty) || i.suggestQty <= 0))
    return { ok: false, error: '品項或建議量異常,不可建單' };
  let pos;
  try { const raw = storage.getItem(POKEY); pos = raw == null ? [] : JSON.parse(raw); }
  catch (e) { return { ok: false, error: '既有進貨單資料損壞,請先備份修復' }; }
  if (!Array.isArray(pos)) return { ok: false, error: '既有進貨單資料損壞,請先備份修復' };
  const date = taipeiDate(now), key = 'safety-stock|' + date + '|' + listHash(items);
  const dup = pos.find(x => x && x.idempotencyKey === key);
  if (dup) return { ok: true, duplicate: true, po: dup, error: '同日同清單已建草稿,擋重複' };
  const poItems = items.map(i => ({ barcode: i.barcode, title: i.title || '', qty: i.suggestQty, cost: i.cost == null ? 0 : i.cost }));
  const po = {
    id: 'POSAFE' + now + '-' + Math.random().toString(36).slice(2, 8),
    supplierId: '', supplierName: '(安全庫存自動採購,待指定供應商)', date,
    items: poItems, total: poItems.reduce((a, i) => a + i.qty * i.cost, 0),
    status: 'pending', source: 'safety-stock', idempotencyKey: key,
    createdAt: new Date(now).toISOString()
  };
  pos.push(po); storage.setItem(POKEY, JSON.stringify(pos));
  try {
    const b = JSON.parse(storage.getItem(BUNDLEKEY) || 'null');
    if (b && typeof b === 'object') { b.purchases = pos; storage.setItem(BUNDLEKEY, JSON.stringify(b)); }
  } catch (e) {}
  try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('twBookPosSafetyStockDraft')); } catch (e) {}
  return { ok: true, duplicate: false, po };
}
/* 呆滯: stock>0 且 (無銷售紀錄 或 最後銷售距今 > days 天, 預設90) */
function stagnant(catalog, sales, now, days) {
  const threshold = (isFinite(Number(days)) && Number(days) > 0) ? Number(days) : 90;
  const today = taipeiDate(now);
  const last = {};
  (Array.isArray(sales) ? sales : []).forEach(s => {
    const d = String((s && (s.date || s.createdAt)) || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    ((s && s.items) || []).forEach(it => {
      if (it && it.barcode && (!last[it.barcode] || d > last[it.barcode])) last[it.barcode] = d;
    });
  });
  const out = [];
  if (!catalog || typeof catalog !== 'object') return out;
  for (const bc of Object.keys(catalog)) {
    const p = catalog[bc] || {};
    let stock = Number(p.stock); if (!isFinite(stock) || stock <= 0) continue;
    stock = Math.floor(stock);
    const lastSold = last[bc] || null;
    const idleDays = lastSold ? dayDiff(lastSold, today) : null;
    if (lastSold && idleDays != null && idleDays <= threshold) continue;
    const unit = (p.cost != null && isFinite(Number(p.cost)) && Number(p.cost) >= 0) ? Number(p.cost)
      : (p.price != null && isFinite(Number(p.price)) && Number(p.price) >= 0) ? Number(p.price) : null;
    out.push({
      barcode: bc, title: p.title || '', stock, lastSold,
      idleDays, unitValue: unit, tiedAmount: unit == null ? null : stock * unit
    });
  }
  return out.sort((a, b) => (b.tiedAmount || 0) - (a.tiedAmount || 0));
}
function mount(el, deps) {
  if (!el || typeof document === 'undefined') return null; deps = deps || {};
  const storage = deps.storage || root.localStorage;
  el.innerHTML = '<h2>安全庫存自動採購＋呆滯庫存分析</h2>'
    + '<p>庫存 ≤ 安全庫存（預設 3）列補貨清單，建議補到安全庫存×倍數。確認後只建待驗收採購單草稿，不真送供應商、不自動入庫。呆滯為 90 天未售或無銷售紀錄且仍有庫存，純本機計算。</p>'
    + '<label>補貨倍數 <input id="ssMult" type="number" min="1" max="5" step="0.5" value="2" style="width:60px"></label> '
    + '<button id="ssScan">掃描補貨＋呆滯</button> <button id="ssCreate" disabled>確認建待驗收採購草稿</button>'
    + '<div id="ssResult"></div>';
  let lastItems = null;
  el.querySelector('#ssMult').addEventListener('input', () => { lastItems = null; el.querySelector('#ssCreate').disabled = true; });
  el.querySelector('#ssScan').addEventListener('click', () => {
    const cat = load(storage, CATKEY, {});
    const sales = load(storage, SALESKEY, []);
    lastItems = replenishment(cat, el.querySelector('#ssMult').value);
    const stag = stagnant(cat, sales);
    const tied = stag.reduce((a, i) => a + (i.tiedAmount || 0), 0);
    el.querySelector('#ssResult').innerHTML =
      '<h3>補貨清單（' + lastItems.length + ' 項）</h3>'
      + (lastItems.length ? lastItems.map(i => '<p>' + esc(i.barcode) + ' ' + esc(i.title)
          + ' 庫存' + i.stock + '／安全' + i.safetyStock + ' 建議補 ' + i.suggestQty
          + (i.abnormal ? '（庫存異常已以0計）' : '') + '</p>').join('')
        : '<p>目前無低於安全庫存商品，不需採購。</p>')
      + '<h3>呆滯庫存（' + stag.length + ' 項，占用約 ' + tied + ' 元）</h3>'
      + (stag.length ? stag.map(i => '<p>' + esc(i.barcode) + ' ' + esc(i.title)
          + ' 庫存' + i.stock + ' 最後銷售' + esc(i.lastSold || '無紀錄')
          + (i.idleDays != null ? '（' + i.idleDays + ' 天前）' : '')
          + ' 占用' + (i.tiedAmount == null ? '未估' : i.tiedAmount + '元') + '</p>').join('')
        : '<p>無呆滯庫存。</p>');
    el.querySelector('#ssCreate').disabled = !lastItems.length;
  });
  el.querySelector('#ssCreate').addEventListener('click', e => {
    e.target.disabled = true; /* 防連點 */
    const r = createDraft(storage, lastItems);
    el.querySelector('#ssResult').innerHTML += '<p>' + esc(r.ok
      ? (r.duplicate ? r.error + ' ' + r.po.id : '已建待驗收採購草稿 ' + r.po.id + '，共 ' + r.po.items.length + ' 項，未真送、未入庫')
      : r.error) + '</p>';
    if (!r.ok) e.target.disabled = false;
  });
  return { replenishment, stagnant, createDraft };
}
const api = { replenishment, stagnant, createDraft, mount, listHash, taipeiDate, dayDiff, CATKEY, SALESKEY, POKEY };
if (typeof module !== 'undefined' && module.exports) module.exports = api; root.NextSafetyStock = api;
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, _m: m }; };
  const cat = {
    '9786269316106': { title: '土地登記', stock: 2, safetyStock: 3, cost: 400, price: 650 },
    '9786269316113': { title: '充足書', stock: 10, safetyStock: 3, cost: 300, price: 500 },
    '9786269316120': { title: '預設安全', stock: 3, cost: 200, price: 350 },
    '9786269316137': { title: '負庫存', stock: -5, safetyStock: 2, price: 100 },
    '9786269316144': { title: '零安全', stock: 0, safetyStock: 0, price: 100 }
  };
  let items = replenishment(cat, 2);
  assert.strictEqual(items.length, 3, '低於/等於安全列入,充足與零安全不列');
  assert.strictEqual(items.find(i => i.barcode.endsWith('6106')).suggestQty, 4, '補到3x2=6,現2補4');
  assert.strictEqual(items.find(i => i.barcode.endsWith('6120')).suggestQty, 3, '預設安全3');
  const neg = items.find(i => i.barcode.endsWith('6137'));
  assert.ok(neg.abnormal && neg.stock === 0 && neg.suggestQty === 4, '負庫存clamp0標記');
  assert.strictEqual(replenishment(cat, 99).find(i => i.barcode.endsWith('6106')).suggestQty, 4, '倍數無效回落2');
  assert.strictEqual(replenishment(cat, 1).find(i => i.barcode.endsWith('6106')).suggestQty, 1, '倍數1補到3');
  assert.deepStrictEqual(replenishment(null), []); assert.deepStrictEqual(replenishment('壞'), []);
  const s = mem(); s.setItem(BUNDLEKEY, JSON.stringify({ purchases: [] }));
  const now = Date.parse('2026-12-21T10:00:00+08:00');
  let r = createDraft(s, items, now);
  assert.ok(r.ok && r.po.status === 'pending' && r.po.source === 'safety-stock');
  assert.strictEqual(JSON.parse(s.getItem(POKEY)).length, 1);
  assert.strictEqual(JSON.parse(s.getItem(BUNDLEKEY)).purchases.length, 1, 'bundle鏡像');
  r = createDraft(s, items, now + 3600000);
  assert.ok(r.duplicate && JSON.parse(s.getItem(POKEY)).length === 1, '同日同清單冪等');
  r = createDraft(s, items, now + 86400000);
  assert.ok(r.ok && !r.duplicate, '隔日可再建');
  assert.ok(!createDraft(mem(), [], now).ok, '空清單擋');
  const bad = mem(); bad.setItem(POKEY, '{壞');
  assert.ok(!createDraft(bad, items, now).ok, '既有資料損壞擋');
  /* 呆滯 */
  const sales = [
    { date: '2026-12-20', items: [{ barcode: '9786269316113', qty: 1 }] },
    { date: '2026-08-01', items: [{ barcode: '9786269316106', qty: 2 }] },
    { date: '壞日期', items: [{ barcode: '9786269316120', qty: 1 }] }
  ];
  const stag = stagnant(cat, sales, now, 90);
  assert.ok(!stag.some(i => i.barcode.endsWith('6113')), '近期有售不呆滯');
  const old = stag.find(i => i.barcode.endsWith('6106'));
  assert.ok(old && old.idleDays === 142 && old.tiedAmount === 800, '142天未售占用2x400');
  const never = stag.find(i => i.barcode.endsWith('6120'));
  assert.ok(never && never.lastSold === null && never.tiedAmount === 600, '無銷售占用3x200');
  assert.ok(!stag.some(i => i.barcode.endsWith('6137')), '負庫存不列呆滯');
  assert.strictEqual(dayDiff('2026-12-21', '2026-12-21'), 0);
  assert.strictEqual(taipeiDate(Date.parse('2026-12-21T16:30:00Z')), '2026-12-22', '台北日期');
  console.log('next-safety-stock selftest PASS');
}
})(typeof window !== 'undefined' ? window : globalThis);
