'use strict';
/* next-logistics.js 圖書物流 NEXT18（2026-12-22 全團蜂巢，PM 三多利整合）
   軍師孔明先審 64/100 後修：遷移表+守衛、shipmentId+action 冪等鍵、append 既有 ledger 流水、
   freight 整數、carrier 白名單、逾期唯讀派生。localStorage 無 CAS/原子交易為已知 P1，不宣稱解決。
   承運商 API 未介接：追蹤號手填、狀態手動推進、不真送通知。條碼 CSS 條紋模擬，非真 EAN-13。 */
(function (root) {
const SHIPKEY = 'twBookPosShipmentsV1', CATKEY = 'twBookPosCatalogV1', LEDGERKEY = 'twBookPosLedgerV1';
const CARRIERS = { tcat: '黑貓宅急便', hct: '新竹物流', post: '中華郵政', cvs: '超商取貨', pickup: '自取', other: '其他' };
const SOURCES = { order: '訂單', preorder: '客訂', transfer: '調撥', return: '退貨' };
const STATUS = { pending: '待出貨', packed: '已打包', shipped: '已出貨', transit: '運送中', delivered: '已送達', exception: '異常', returned: '退回' };
const TRANSITIONS = {
  pending: ['packed', 'exception'],
  packed: ['shipped', 'pending', 'exception'],
  shipped: ['transit', 'exception', 'returned'],
  transit: ['delivered', 'exception', 'returned'],
  delivered: ['returned'],
  exception: ['transit', 'returned', 'pending'],
  returned: []
};
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function taipeiDate(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(now == null ? Date.now() : now));
}
function dayDiff(a, b) {
  const x = Date.parse(String(a).slice(0, 10) + 'T00:00:00Z'), y = Date.parse(String(b).slice(0, 10) + 'T00:00:00Z');
  return (isFinite(x) && isFinite(y)) ? Math.round((y - x) / 86400000) : null;
}
function loadArr(storage, key) {
  const raw = storage.getItem(key);
  if (raw == null) return { ok: true, value: [] };
  try { const v = JSON.parse(raw); return Array.isArray(v) ? { ok: true, value: v } : { ok: false, error: key + ' 資料格式損壞，已擋下不覆寫' }; }
  catch (e) { return { ok: false, error: key + ' 資料損壞，已擋下不覆寫' }; }
}
function loadObj(storage, key) {
  const raw = storage.getItem(key);
  if (raw == null) return { ok: true, value: {} };
  try { const v = JSON.parse(raw); return (v && typeof v === 'object' && !Array.isArray(v)) ? { ok: true, value: v } : { ok: false, error: key + ' 資料格式損壞，已擋下不覆寫' }; }
  catch (e) { return { ok: false, error: key + ' 資料損壞，已擋下不覆寫' }; }
}
let seq = 0;
function newId(now) { return 'SH' + taipeiDate(now).replace(/-/g, '') + '-' + String(now).slice(-6) + (++seq); }

function validateInput(input, catalog) {
  input = input || {};
  if (!String(input.recipient || '').trim()) return { ok: false, error: '收件人必填' };
  if (!CARRIERS[input.carrier]) return { ok: false, error: '承運商不在白名單' };
  if (input.carrier !== 'pickup' && !String(input.address || '').trim()) return { ok: false, error: '非自取需填地址' };
  const freight = input.freight == null || input.freight === '' ? 0 : Number(input.freight);
  if (!Number.isInteger(freight) || freight < 0) return { ok: false, error: '運費須為非負整數元' };
  if (!Array.isArray(input.items) || !input.items.length) return { ok: false, error: '至少一項書目' };
  const seen = {};
  for (const it of input.items) {
    if (!it || !String(it.barcode || '').trim()) return { ok: false, error: '書目條碼必填' };
    if (!Number.isInteger(it.qty) || it.qty <= 0) return { ok: false, error: '數量須為正整數：' + it.barcode };
    if (seen[it.barcode]) return { ok: false, error: '條碼重複，請合併數量：' + it.barcode };
    seen[it.barcode] = 1;
    if (catalog && !catalog[it.barcode]) return { ok: false, error: '目錄無此條碼：' + it.barcode };
  }
  return { ok: true, freight };
}

function createShipment(storage, input, now) {
  now = now == null ? Date.now() : now;
  const ships = loadArr(storage, SHIPKEY); if (!ships.ok) return ships;
  const cat = loadObj(storage, CATKEY); if (!cat.ok) return cat;
  const v = validateInput(input, cat.value); if (!v.ok) return v;
  const sh = {
    v: 1, rev: 1, id: newId(now),
    source: SOURCES[input.source] ? input.source : 'order', sourceRef: String(input.sourceRef || ''),
    recipient: String(input.recipient).trim(), phone: String(input.phone || '').trim(),
    address: String(input.address || '').trim(), carrier: input.carrier,
    trackingNo: String(input.trackingNo || '').trim(), freight: v.freight,
    status: 'pending', dueDate: input.dueDate || '',
    items: input.items.map(it => ({ barcode: String(it.barcode), title: (cat.value[it.barcode] || {}).title || it.title || '', qty: it.qty, picked: false })),
    history: [{ status: 'pending', at: new Date(now).toISOString(), note: '建立物流單' }],
    stockEvents: [], createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    shippedAt: null, deliveredAt: null
  };
  ships.value.push(sh);
  storage.setItem(SHIPKEY, JSON.stringify(ships.value));
  return { ok: true, shipment: sh };
}

function updateShipment(storage, id, patch, now) {
  now = now == null ? Date.now() : now;
  const ships = loadArr(storage, SHIPKEY); if (!ships.ok) return ships;
  const sh = ships.value.find(s => s.id === id);
  if (!sh) return { ok: false, error: '找不到物流單 ' + id };
  if (['shipped', 'transit', 'delivered', 'returned'].includes(sh.status))
    return { ok: false, error: '已出貨後不可編輯基本資料（狀態 ' + STATUS[sh.status] + '）' };
  const merged = Object.assign({}, sh, patch || {}, { id: sh.id, status: sh.status, items: (patch && patch.items) || sh.items });
  const cat = loadObj(storage, CATKEY); if (!cat.ok) return cat;
  const v = validateInput(merged, cat.value); if (!v.ok) return v;
  ['source', 'sourceRef', 'recipient', 'phone', 'address', 'carrier', 'trackingNo', 'dueDate'].forEach(k => { if (patch && patch[k] != null) sh[k] = String(patch[k]).trim(); });
  if (patch && patch.freight != null) sh.freight = v.freight;
  if (patch && patch.items) {
    sh.items = patch.items.map(it => ({ barcode: String(it.barcode), title: (cat.value[it.barcode] || {}).title || '', qty: it.qty, picked: false }));
    if (sh.status === 'packed') { sh.status = 'pending'; sh.history.push({ status: 'pending', at: new Date(now).toISOString(), note: '品目變更，退回待出貨重新揀貨' }); }
  }
  sh.rev = (sh.rev || 1) + 1; sh.updatedAt = new Date(now).toISOString();
  storage.setItem(SHIPKEY, JSON.stringify(ships.value));
  return { ok: true, shipment: sh };
}

function deleteShipment(storage, id) {
  const ships = loadArr(storage, SHIPKEY); if (!ships.ok) return ships;
  const i = ships.value.findIndex(s => s.id === id);
  if (i < 0) return { ok: false, error: '找不到物流單 ' + id };
  if (ships.value[i].status !== 'pending') return { ok: false, error: '僅待出貨可刪除（已打包請先退回待出貨，已扣庫存須走退回入庫）' };
  ships.value.splice(i, 1);
  storage.setItem(SHIPKEY, JSON.stringify(ships.value));
  return { ok: true };
}

function setPicked(storage, id, barcode, picked) {
  const ships = loadArr(storage, SHIPKEY); if (!ships.ok) return ships;
  const sh = ships.value.find(s => s.id === id);
  if (!sh) return { ok: false, error: '找不到物流單 ' + id };
  if (sh.status !== 'pending') return { ok: false, error: '僅待出貨可揀貨（目前 ' + STATUS[sh.status] + '）' };
  const it = sh.items.find(x => x.barcode === barcode);
  if (!it) return { ok: false, error: '單內無此條碼 ' + barcode };
  it.picked = !!picked; sh.rev = (sh.rev || 1) + 1;
  storage.setItem(SHIPKEY, JSON.stringify(ships.value));
  return { ok: true, shipment: sh, allPicked: sh.items.every(x => x.picked) };
}

/* 狀態遷移：守衛 + 冪等鍵 + ledger 流水。expectedRev 樂觀鎖（選填）。 */
function transition(storage, id, to, now, opts) {
  now = now == null ? Date.now() : now; opts = opts || {};
  if (!STATUS[to]) return { ok: false, error: '未知狀態 ' + to };
  const ships = loadArr(storage, SHIPKEY); if (!ships.ok) return ships;
  const sh = ships.value.find(s => s.id === id);
  if (!sh) return { ok: false, error: '找不到物流單 ' + id };
  if (opts.expectedRev != null && opts.expectedRev !== (sh.rev || 1))
    return { ok: false, error: '資料已被其他分頁修改（rev ' + sh.rev + '），請重新整理' };
  if (!(TRANSITIONS[sh.status] || []).includes(to))
    return { ok: false, error: '非法遷移：' + STATUS[sh.status] + ' → ' + STATUS[to] };
  if (to === 'pending' && sh.status === 'exception' && (sh.stockEvents || []).includes('deduct:' + sh.id))
    return { ok: false, error: '已扣庫存的異常單不可退回待出貨，請走運送中或退回入庫' };
  if (to === 'packed' && !sh.items.every(x => x.picked))
    return { ok: false, error: '揀貨未齊，不可打包：' + sh.items.filter(x => !x.picked).map(x => x.barcode).join(',') };

  const needStock = (to === 'shipped') || (to === 'returned' && (sh.stockEvents || []).includes('deduct:' + sh.id));
  let cat = null, ledger = null;
  if (needStock) {
    cat = loadObj(storage, CATKEY); if (!cat.ok) return cat;
    ledger = loadArr(storage, LEDGERKEY); if (!ledger.ok) return ledger;
  }
  if (to === 'shipped') {
    if ((sh.stockEvents || []).includes('deduct:' + sh.id))
      return { ok: false, error: '已扣過庫存（冪等鍵 deduct:' + sh.id + '），不重複扣' };
    const short = [];
    for (const it of sh.items) {
      const p = cat.value[it.barcode];
      const stock = p && isFinite(Number(p.stock)) ? Math.floor(Number(p.stock)) : 0;
      if (!p || stock < it.qty) short.push(it.barcode + ' 需' + it.qty + ' 存' + stock);
    }
    if (short.length) return { ok: false, error: '庫存不足，整單擋下未扣：' + short.join('；') };
    for (const it of sh.items) {
      const p = cat.value[it.barcode]; const before = Math.floor(Number(p.stock) || 0);
      p.stock = before - it.qty;
      ledger.value.push({ id: 'L' + now + it.barcode, time: new Date(now).toISOString(), date: taipeiDate(now),
        type: 'shipment-out', barcode: it.barcode, title: p.title || it.title, qty: -it.qty, amount: 0,
        ref: sh.id, note: '物流出貨扣庫存 ' + sh.id + '（' + CARRIERS[sh.carrier] + '）' });
    }
    sh.stockEvents = (sh.stockEvents || []).concat('deduct:' + sh.id);
    sh.shippedAt = new Date(now).toISOString();
  }
  if (to === 'returned' && (sh.stockEvents || []).includes('deduct:' + sh.id)) {
    if ((sh.stockEvents || []).includes('return:' + sh.id))
      return { ok: false, error: '已入庫過（冪等鍵 return:' + sh.id + '），不重複入庫' };
    for (const it of sh.items) {
      const p = cat.value[it.barcode] || (cat.value[it.barcode] = { title: it.title, stock: 0 });
      p.stock = Math.floor(Number(p.stock) || 0) + it.qty;
      ledger.value.push({ id: 'L' + now + 'R' + it.barcode, time: new Date(now).toISOString(), date: taipeiDate(now),
        type: 'shipment-return', barcode: it.barcode, title: p.title || it.title, qty: it.qty, amount: 0,
        ref: sh.id, note: '物流退回入庫 ' + sh.id });
    }
    sh.stockEvents = (sh.stockEvents || []).concat('return:' + sh.id);
  }
  if (to === 'delivered') sh.deliveredAt = new Date(now).toISOString();
  sh.status = to; sh.rev = (sh.rev || 1) + 1; sh.updatedAt = new Date(now).toISOString();
  sh.history = (sh.history || []).concat({ status: to, at: new Date(now).toISOString(), note: opts.note || '' });
  /* 同 tick 一次寫入；任一寫入拋錯則回滾（盡力而為，localStorage 非原子為已知限制） */
  const backup = { s: storage.getItem(SHIPKEY), c: storage.getItem(CATKEY), l: storage.getItem(LEDGERKEY) };
  try {
    if (cat) storage.setItem(CATKEY, JSON.stringify(cat.value));
    if (ledger) storage.setItem(LEDGERKEY, JSON.stringify(ledger.value));
    storage.setItem(SHIPKEY, JSON.stringify(ships.value));
  } catch (e) {
    try { if (backup.c != null) storage.setItem(CATKEY, backup.c); if (backup.l != null) storage.setItem(LEDGERKEY, backup.l); if (backup.s != null) storage.setItem(SHIPKEY, backup.s); } catch (_) {}
    return { ok: false, error: '寫入失敗已回滾：' + e.message };
  }
  return { ok: true, shipment: sh };
}

function filterShipments(list, f) {
  f = f || {};
  const q = String(f.q || '').trim().toLowerCase();
  return (list || []).filter(sh => {
    if (f.status && sh.status !== f.status) return false;
    if (f.carrier && sh.carrier !== f.carrier) return false;
    const d = String(sh.createdAt || '').slice(0, 10);
    if (f.from && d < f.from) return false;
    if (f.to && d > f.to) return false;
    if (q && ![sh.id, sh.trackingNo, sh.recipient, sh.phone, sh.sourceRef].some(x => String(x || '').toLowerCase().includes(q))) return false;
    return true;
  });
}
function isOverdue(sh, now) {
  if (!['shipped', 'transit', 'exception'].includes(sh.status)) return false;
  if (!(sh.stockEvents || []).includes('deduct:' + sh.id)) return false;
  const today = taipeiDate(now);
  if (sh.dueDate) return sh.dueDate < today;
  if (sh.shippedAt) { const d = dayDiff(sh.shippedAt, today); return d != null && d > 3; }
  return false;
}
function stats(list, now) {
  now = now == null ? Date.now() : now;
  const byStatus = {}, freightByCarrier = {}; let freightTotal = 0;
  for (const sh of list || []) {
    byStatus[sh.status] = (byStatus[sh.status] || 0) + 1;
    const fr = Number.isInteger(sh.freight) ? sh.freight : 0;
    freightByCarrier[sh.carrier] = (freightByCarrier[sh.carrier] || 0) + fr;
    freightTotal += fr;
  }
  return {
    byStatus, freightByCarrier, freightTotal,
    todayPending: (list || []).filter(s => ['pending', 'packed'].includes(s.status)),
    overdue: (list || []).filter(s => isOverdue(s, now))
  };
}
function barcodeStripes(code) {
  let bars = '', seed = 0; const s = String(code || '');
  for (let i = 0; i < s.length; i++) seed = (seed * 31 + s.charCodeAt(i)) >>> 0;
  for (let i = 0; i < 48; i++) { seed = (seed * 1103515245 + 12345) >>> 0; const w = 1 + (seed % 3); bars += '<span style="display:inline-block;width:' + w + 'px;height:44px;background:' + (i % 2 ? '#fff' : '#000') + '"></span>'; }
  return '<div style="line-height:0">' + bars + '</div><div style="font-family:monospace">' + esc(s) + '</div>';
}
function printHtml(sh) {
  const rows = sh.items.map(it => '<tr><td>' + esc(it.barcode) + '</td><td>' + esc(it.title) + '</td><td>' + it.qty + '</td></tr>').join('');
  return '<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>出貨單 ' + esc(sh.id) + '</title>'
    + '<style>body{font-family:sans-serif;padding:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:6px}.label{border:2px dashed #333;padding:16px;margin-top:24px;max-width:420px}@media print{button{display:none}}</style></head><body>'
    + '<h2>知識達文化 出貨單</h2><p>物流單號：' + esc(sh.id) + '　來源：' + esc(SOURCES[sh.source] || sh.source) + ' ' + esc(sh.sourceRef) + '</p>'
    + '<p>收件人：' + esc(sh.recipient) + '　電話：' + esc(sh.phone) + '<br>地址：' + esc(sh.address) + '</p>'
    + '<p>承運商：' + esc(CARRIERS[sh.carrier] || sh.carrier) + '　追蹤號：' + esc(sh.trackingNo || '（未填）') + '　運費：' + sh.freight + ' 元　狀態：' + esc(STATUS[sh.status]) + '</p>'
    + '<table><tr><th>條碼</th><th>書名</th><th>數量</th></tr>' + rows + '</table>'
    + '<div class="label"><h3>物流標籤</h3><p>' + esc(sh.recipient) + ' ' + esc(sh.phone) + '<br>' + esc(sh.address) + '</p>'
    + barcodeStripes(sh.trackingNo || sh.id)
    + '<p style="color:#b91c1c">條紋為 CSS 模擬，非真 EAN-13／承運商條碼，勿掃描</p></div>'
    + '<button onclick="window.print()">列印</button></body></html>';
}

/* ---------- UI（admin 自注入 tab+panel；文件流不新增 fixed 浮動） ---------- */
function mountAdmin(doc, storage) {
  doc = doc || root.document; storage = storage || root.localStorage;
  if (!doc || doc.getElementById('panel-logistics')) return null;
  const tabs = doc.querySelector('.page-tabs'); if (!tabs) return null;
  const tab = doc.createElement('div');
  tab.className = 'tab'; tab.dataset.tab = 'logistics'; tab.textContent = '物流';
  tabs.appendChild(tab);
  const panel = doc.createElement('div');
  panel.id = 'panel-logistics'; panel.className = 'tab-panel card';
  if (!doc.getElementById('lgFloatAvoidStyle')) {
    const lgStyle = doc.createElement('style'); lgStyle.id = 'lgFloatAvoidStyle';
    /* NEXT18FIX3: padding/縮寬兩輪未過(540px浮動群仍覆蓋表單)。果斷方案:
       物流分頁啟用(body.lg-logistics-active)且寬度<=1100px 時,直接隱藏左右全部浮動群
       (display:none !important),離開分頁移除 body class 即恢復;桌機>1100保留浮動,
       縮欄寬+面板左右 padding 與欄寬對齊避讓。selector 清單=FLOAT-SYNC-FIX3 全表
       (sbSync/autoSync/realtimeBadge+detail/twMsFloatBtn/tw-dash-fab/twMsPanel/impWiz/
       rtStatus/backupPerf/linefab/n15Fab/npShopAi host),style 掛 body 末端後載入,
       html body.lg-logistics-active>#id specificity 壓過 FIX3 !important。 */
    const F = ['#sbSyncPanel', '#autoSyncPanel', '#realtimeBadge', '#realtimeBadge+div',
      '#twMsFloatBtn', '#tw-dash-fab', '#twMsPanel', '#impWiz-panel', '#rtStatusPanel',
      '#backupPerfPanel', '.linefab', '#lineFab', '#n15Fab', 'div:has(>#npShopAi)'];
    const ALL = F.map(x => 'html body.lg-logistics-active>' + x).join(',');
    const L = 'html body.lg-logistics-active>#autoSyncPanel,html body.lg-logistics-active>#impWiz-panel,'
      + 'html body.lg-logistics-active>#rtStatusPanel,html body.lg-logistics-active>#backupPerfPanel';
    const R = 'html body.lg-logistics-active>#sbSyncPanel,html body.lg-logistics-active>#twMsPanel';
    lgStyle.textContent = '#panel-logistics{box-sizing:border-box;padding-left:202px !important;padding-right:292px !important}'
      + '#panel-logistics input,#panel-logistics select,#panel-logistics textarea{max-width:100%;box-sizing:border-box}'
      + '#panel-logistics #lgList>div{box-sizing:border-box;overflow-wrap:anywhere}'
      + L + '{width:190px !important;max-width:190px !important;opacity:.94}'
      + R + '{width:240px !important;max-width:240px !important;opacity:.94}'
      + '@media(max-width:1100px){'
      + ALL + '{display:none !important}'
      + '#panel-logistics{padding-left:16px !important;padding-right:16px !important}'
      + '#panel-logistics label{display:block;margin:6px 0}'
      + '#panel-logistics input,#panel-logistics select,#panel-logistics textarea{width:100%}}';
    (doc.body || doc.head).appendChild(lgStyle);
  }
  const reports = doc.getElementById('panel-reports');
  if (reports && reports.parentNode) reports.parentNode.insertBefore(panel, reports.nextSibling);
  else doc.body.appendChild(panel);
  panel.innerHTML = '<div class="card-header"><h2>圖書物流</h2></div>'
    + '<p>物流單建立→揀貨→打包→出貨扣庫存→運送→送達／異常／退回入庫。承運商未介接 API，追蹤號手填、狀態手動推進、不真送通知。</p>'
    + '<div id="lgStats"></div>'
    + '<form id="lgForm">'
    + '<label>來源 <select id="lgSource">' + Object.keys(SOURCES).map(k => '<option value="' + k + '">' + SOURCES[k] + '</option>').join('') + '</select></label> '
    + '<label>關聯單號 <input id="lgSourceRef"></label> '
    + '<label>收件人* <input id="lgRecipient"></label> '
    + '<label>電話 <input id="lgPhone"></label> '
    + '<label>地址 <input id="lgAddress" size="32"></label> '
    + '<label>承運商 <select id="lgCarrier">' + Object.keys(CARRIERS).map(k => '<option value="' + k + '">' + CARRIERS[k] + '</option>').join('') + '</select></label> '
    + '<label>追蹤號 <input id="lgTracking"></label> '
    + '<label>運費(元) <input id="lgFreight" type="number" min="0" step="1" value="0" style="width:80px"></label> '
    + '<label>預計送達 <input id="lgDue" type="date"></label><br>'
    + '<label>書目（每行 條碼,數量）<br><textarea id="lgItems" rows="3" cols="40" placeholder="9786269316106,2"></textarea></label> '
    + '<input type="hidden" id="lgEditId">'
    + '<button type="button" id="lgSave">建立物流單</button> <span id="lgMsg"></span></form>'
    + '<div style="margin:10px 0"><label>狀態 <select id="lgFStatus"><option value="">全部</option>'
    + Object.keys(STATUS).map(k => '<option value="' + k + '">' + STATUS[k] + '</option>').join('') + '</select></label> '
    + '<label>承運商 <select id="lgFCarrier"><option value="">全部</option>'
    + Object.keys(CARRIERS).map(k => '<option value="' + k + '">' + CARRIERS[k] + '</option>').join('') + '</select></label> '
    + '<label>搜尋 <input id="lgQ" placeholder="追蹤號/收件人/電話/單號"></label> '
    + '<label>起 <input id="lgFrom" type="date"></label> <label>迄 <input id="lgTo" type="date"></label></div>'
    + '<div id="lgList"></div>';
  const $ = id => panel.querySelector('#' + id);
  function msg(t) { $('lgMsg').textContent = t; }
  function render() {
    const r = loadArr(storage, SHIPKEY);
    if (!r.ok) { $('lgList').innerHTML = '<p style="color:#b91c1c">' + esc(r.error) + '</p>'; return; }
    const st = stats(r.value);
    $('lgStats').innerHTML = '<p>今日待出貨 <b>' + st.todayPending.length + '</b> 單｜逾期未送達 <b style="color:#b91c1c">' + st.overdue.length
      + '</b> 單｜運費合計 <b>' + st.freightTotal + '</b> 元（'
      + Object.keys(st.freightByCarrier).map(k => esc(CARRIERS[k] || k) + ' ' + st.freightByCarrier[k]).join('、') + '）｜'
      + Object.keys(STATUS).map(k => STATUS[k] + ' ' + (st.byStatus[k] || 0)).join('・') + '</p>';
    const list = filterShipments(r.value, { status: $('lgFStatus').value, carrier: $('lgFCarrier').value, q: $('lgQ').value, from: $('lgFrom').value, to: $('lgTo').value });
    $('lgList').innerHTML = list.length ? list.slice().reverse().map(sh => {
      const nexts = (TRANSITIONS[sh.status] || []).map(to =>
        '<button type="button" data-lg-to="' + to + '" data-lg-id="' + esc(sh.id) + '">' + STATUS[to] + '</button>').join(' ');
      const picks = sh.items.map(it => '<label><input type="checkbox" data-lg-pick="' + esc(it.barcode) + '" data-lg-id="' + esc(sh.id) + '"'
        + (it.picked ? ' checked' : '') + (sh.status !== 'pending' ? ' disabled' : '') + '> ' + esc(it.barcode) + ' ' + esc(it.title) + ' x' + it.qty + '</label>').join(' ');
      return '<div style="border:1px solid #ddd;border-radius:8px;padding:10px;margin:8px 0">'
        + '<b>' + esc(sh.id) + '</b> [' + esc(STATUS[sh.status]) + ']' + (isOverdue(sh) ? ' <span style="color:#b91c1c">逾期</span>' : '')
        + ' ' + esc(SOURCES[sh.source] || '') + ' ' + esc(sh.sourceRef) + '｜' + esc(sh.recipient) + ' ' + esc(sh.phone) + '｜' + esc(sh.address)
        + '<br>' + esc(CARRIERS[sh.carrier] || sh.carrier) + ' 追蹤號 ' + esc(sh.trackingNo || '—') + ' 運費 ' + sh.freight + ' 元'
        + (sh.dueDate ? ' 預計送達 ' + esc(sh.dueDate) : '')
        + '<br>揀貨：' + picks
        + '<br>' + nexts + ' <button type="button" data-lg-print="' + esc(sh.id) + '">列印出貨單/標籤</button>'
        + (['pending', 'packed', 'exception'].includes(sh.status) ? ' <button type="button" data-lg-edit="' + esc(sh.id) + '">編輯</button>' : '')
        + (sh.status === 'pending' ? ' <button type="button" data-lg-del="' + esc(sh.id) + '">刪除</button>' : '')
        + '<br><small>' + (sh.history || []).map(h => esc(STATUS[h.status] || h.status) + ' ' + esc(String(h.at).slice(0, 16).replace('T', ' ')) + (h.note ? '（' + esc(h.note) + '）' : '')).join(' → ') + '</small></div>';
    }).join('') : '<p>無符合物流單。</p>';
    panel.querySelectorAll('[data-lg-to]').forEach(b => b.addEventListener('click', () => {
      b.disabled = true;
      const res = transition(storage, b.dataset.lgId, b.dataset.lgTo);
      msg(res.ok ? '已更新：' + STATUS[res.shipment.status] : res.error); render();
    }));
    panel.querySelectorAll('[data-lg-pick]').forEach(c => c.addEventListener('change', () => {
      const res = setPicked(storage, c.dataset.lgId, c.dataset.lgPick, c.checked);
      msg(res.ok ? (res.allPicked ? '揀貨齊，可打包' : '已記錄揀貨') : res.error); render();
    }));
    panel.querySelectorAll('[data-lg-del]').forEach(b => b.addEventListener('click', () => {
      const res = deleteShipment(storage, b.dataset.lgDel); msg(res.ok ? '已刪除' : res.error); render();
    }));
    panel.querySelectorAll('[data-lg-edit]').forEach(b => b.addEventListener('click', () => {
      const sh = loadArr(storage, SHIPKEY).value.find(s => s.id === b.dataset.lgEdit); if (!sh) return;
      $('lgEditId').value = sh.id; $('lgSource').value = sh.source; $('lgSourceRef').value = sh.sourceRef;
      $('lgRecipient').value = sh.recipient; $('lgPhone').value = sh.phone; $('lgAddress').value = sh.address;
      $('lgCarrier').value = sh.carrier; $('lgTracking').value = sh.trackingNo; $('lgFreight').value = sh.freight;
      $('lgDue').value = sh.dueDate || ''; $('lgItems').value = sh.items.map(i => i.barcode + ',' + i.qty).join('\n');
      $('lgSave').textContent = '儲存編輯 ' + sh.id;
    }));
    panel.querySelectorAll('[data-lg-print]').forEach(b => b.addEventListener('click', () => {
      const sh = loadArr(storage, SHIPKEY).value.find(s => s.id === b.dataset.lgPrint); if (!sh) return;
      const w = root.open('', '_blank'); if (!w) { msg('瀏覽器擋彈窗，無法列印'); return; }
      w.document.write(printHtml(sh)); w.document.close();
    }));
  }
  $('lgSave').addEventListener('click', () => {
    const items = $('lgItems').value.split('\n').map(s => s.trim()).filter(Boolean).map(line => {
      const p = line.split(/[,，\s]+/); return { barcode: p[0], qty: Number(p[1]) };
    });
    const input = { source: $('lgSource').value, sourceRef: $('lgSourceRef').value, recipient: $('lgRecipient').value,
      phone: $('lgPhone').value, address: $('lgAddress').value, carrier: $('lgCarrier').value,
      trackingNo: $('lgTracking').value, freight: $('lgFreight').value, dueDate: $('lgDue').value, items };
    const editId = $('lgEditId').value;
    const res = editId ? updateShipment(storage, editId, input) : createShipment(storage, input);
    msg(res.ok ? (editId ? '已儲存 ' : '已建立 ') + res.shipment.id : res.error);
    if (res.ok) { $('lgEditId').value = ''; $('lgSave').textContent = '建立物流單'; }
    render();
  });
  ['lgFStatus', 'lgFCarrier', 'lgQ', 'lgFrom', 'lgTo'].forEach(id => $(id).addEventListener('input', render));
  tab.addEventListener('click', () => {
    doc.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    doc.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active'); panel.classList.add('active');
    if (doc.body && doc.body.classList) doc.body.classList.add('lg-logistics-active');
    render();
  });
  tabs.addEventListener('click', e => {
    if (e.target !== tab && doc.body && doc.body.classList) doc.body.classList.remove('lg-logistics-active');
  });
  render();
  return { render, panel, tab };
}
function mountMobile(el, storage) {
  storage = storage || root.localStorage;
  if (!el) return null;
  el.innerHTML = '<h2>物流查詢</h2><p>輸入追蹤號／收件人／電話／物流單號（只讀查詢，不改狀態）。</p>'
    + '<input id="lgmQ" placeholder="追蹤號/收件人/電話" style="width:100%;box-sizing:border-box"> <button type="button" id="lgmBtn">查詢</button><div id="lgmResult"></div>';
  const run = () => {
    const r = loadArr(storage, SHIPKEY);
    const out = el.querySelector('#lgmResult');
    if (!r.ok) { out.innerHTML = '<p>' + esc(r.error) + '</p>'; return; }
    const list = filterShipments(r.value, { q: el.querySelector('#lgmQ').value });
    out.innerHTML = list.length ? list.slice().reverse().map(sh =>
      '<div style="border:1px solid #ddd;border-radius:8px;padding:10px;margin:8px 0"><b>' + esc(sh.id) + '</b> ['
      + esc(STATUS[sh.status]) + ']' + (isOverdue(sh) ? ' <span style="color:#b91c1c">逾期</span>' : '')
      + '<br>' + esc(CARRIERS[sh.carrier] || sh.carrier) + ' 追蹤號 ' + esc(sh.trackingNo || '—') + '｜' + esc(sh.recipient)
      + '<br>' + sh.items.map(i => esc(i.title || i.barcode) + ' x' + i.qty).join('、')
      + '<br><small>' + (sh.history || []).map(h => esc(STATUS[h.status] || h.status) + ' ' + esc(String(h.at).slice(0, 10))).join(' → ') + '</small></div>').join('')
      : '<p>查無物流單（本機資料；換裝置/清快取查不到）。</p>';
  };
  el.querySelector('#lgmBtn').addEventListener('click', run);
  el.querySelector('#lgmQ').addEventListener('input', run);
  run();
  return { run };
}

const api = { createShipment, updateShipment, deleteShipment, setPicked, transition, filterShipments, stats, isOverdue,
  printHtml, mountAdmin, mountMobile, CARRIERS, SOURCES, STATUS, TRANSITIONS, SHIPKEY, CATKEY, LEDGERKEY, taipeiDate };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.NextLogistics = api;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, _m: m }; };
  const s = mem();
  s.setItem(CATKEY, JSON.stringify({
    '9786269316106': { title: '土地登記', stock: 10, price: 650 },
    '9786269316113': { title: '民法概要', stock: 2, price: 500 }
  }));
  const now = Date.parse('2026-12-22T10:00:00+08:00');
  let r = createShipment(s, { source: 'order', sourceRef: 'O1', recipient: '王小明', phone: '0912', address: '台北市', carrier: 'tcat', trackingNo: 'TC123', freight: 80, dueDate: '2026-12-24', items: [{ barcode: '9786269316106', qty: 3 }] }, now);
  assert.ok(r.ok, '建立'); const id = r.shipment.id;
  assert.ok(!createShipment(s, { recipient: '', carrier: 'tcat', address: 'x', items: [{ barcode: '9786269316106', qty: 1 }] }, now).ok, '收件人必填');
  assert.ok(!createShipment(s, { recipient: 'a', carrier: 'bad', address: 'x', items: [{ barcode: '9786269316106', qty: 1 }] }, now).ok, '承運白名單');
  assert.ok(!createShipment(s, { recipient: 'a', carrier: 'tcat', address: 'x', freight: 1.5, items: [{ barcode: '9786269316106', qty: 1 }] }, now).ok, '運費整數');
  assert.ok(!createShipment(s, { recipient: 'a', carrier: 'tcat', address: 'x', items: [{ barcode: '999', qty: 1 }] }, now).ok, '未知條碼擋');
  assert.ok(!transition(s, id, 'packed', now).ok, '揀貨未齊擋打包');
  assert.ok(!transition(s, id, 'delivered', now).ok, '非法跳躍擋');
  assert.ok(setPicked(s, id, '9786269316106', true).allPicked, '揀貨');
  assert.ok(transition(s, id, 'packed', now).ok, '打包');
  assert.ok(!deleteShipment(s, id).ok, '已打包不可刪');
  r = transition(s, id, 'shipped', now); assert.ok(r.ok, '出貨');
  assert.strictEqual(JSON.parse(s.getItem(CATKEY))['9786269316106'].stock, 7, '扣庫存10-3=7');
  assert.strictEqual(JSON.parse(s.getItem(LEDGERKEY)).filter(x => x.type === 'shipment-out').length, 1, 'ledger流水');
  assert.ok(!transition(s, id, 'shipped', now).ok, '重複出貨擋(遷移/冪等)');
  assert.strictEqual(JSON.parse(s.getItem(CATKEY))['9786269316106'].stock, 7, '不重複扣');
  assert.ok(!updateShipment(s, id, { recipient: '改名' }, now).ok, '出貨後不可編輯');
  assert.ok(transition(s, id, 'transit', now).ok && transition(s, id, 'delivered', now).ok, '運送送達');
  assert.ok(transition(s, id, 'returned', now).ok, '送達後退回');
  assert.strictEqual(JSON.parse(s.getItem(CATKEY))['9786269316106'].stock, 10, '退回入庫7+3=10');
  assert.ok(!transition(s, id, 'returned', now).ok, '退回終態不重複入庫');
  /* 庫存不足整單擋 */
  r = createShipment(s, { recipient: '李四', address: '高雄', carrier: 'post', freight: 60, items: [{ barcode: '9786269316113', qty: 5 }] }, now);
  const id2 = r.shipment.id; setPicked(s, id2, '9786269316113', true); transition(s, id2, 'packed', now);
  const bad = transition(s, id2, 'shipped', now);
  assert.ok(!bad.ok && /庫存不足/.test(bad.error), '庫存不足擋');
  assert.strictEqual(JSON.parse(s.getItem(CATKEY))['9786269316113'].stock, 2, '不足不部分扣');
  assert.strictEqual(JSON.parse(s.getItem(SHIPKEY)).find(x => x.id === id2).status, 'packed', '狀態停packed');
  /* 異常定序：未扣庫存異常可回pending；已扣不可 */
  r = createShipment(s, { recipient: '張三', address: '台中', carrier: 'cvs', items: [{ barcode: '9786269316106', qty: 1 }] }, now);
  const id3 = r.shipment.id;
  assert.ok(transition(s, id3, 'exception', now).ok && transition(s, id3, 'pending', now).ok, '未扣異常回待出貨');
  assert.ok(deleteShipment(s, id3).ok, 'pending可刪');
  /* 篩選/統計/逾期 */
  const list = JSON.parse(s.getItem(SHIPKEY));
  assert.strictEqual(filterShipments(list, { q: 'TC123' }).length, 1, '追蹤號搜尋');
  assert.strictEqual(filterShipments(list, { status: 'packed' }).length, 1, '狀態篩選');
  assert.strictEqual(filterShipments(list, { carrier: 'post' }).length, 1, '承運篩選');
  const st = stats(list, now);
  assert.strictEqual(st.freightTotal, 140, '運費80+60');
  assert.strictEqual(st.todayPending.length, 1, '今日待出貨');
  const overdueShip = { id: 'SHX', status: 'transit', dueDate: '2026-12-20', stockEvents: ['deduct:SHX'], shippedAt: '2026-12-18T00:00:00Z' };
  assert.ok(isOverdue(overdueShip, now), '逾期判定');
  assert.ok(!isOverdue(Object.assign({}, overdueShip, { status: 'delivered' }), now), '已送達不逾期');
  /* 樂觀鎖 + 損壞資料擋 */
  const cur = JSON.parse(s.getItem(SHIPKEY)).find(x => x.id === id2);
  assert.ok(!transition(s, id2, 'exception', now, { expectedRev: 999 }).ok, 'rev衝突擋');
  assert.ok(transition(s, id2, 'exception', now, { expectedRev: cur.rev }).ok, 'rev正確可遷移');
  const broken = mem(); broken.setItem(SHIPKEY, '{壞');
  assert.ok(!createShipment(broken, { recipient: 'a', carrier: 'pickup', items: [{ barcode: '9786269316106', qty: 1 }] }, now).ok, '損壞資料不覆寫');
  assert.ok(/非真 EAN/.test(printHtml(JSON.parse(s.getItem(SHIPKEY))[0])), '列印標籤註明非真EAN');
  console.log('next-logistics selftest PASS');
}
})(typeof window !== 'undefined' ? window : globalThis);
