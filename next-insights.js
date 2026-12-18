'use strict';
/* next-insights.js 知識達文化圖書銷售系統 — 報表洞察本機規則引擎
   軍師邊界：只讀彙總、不連網、不送個資（不讀 customer 等欄位）、
   每條洞察附證據數字 + 可行動作、資料不足誠實標示不假裝。
   純函數：analyze(sales, catalog, opts) 不讀 localStorage、不寫入、不改輸入。
   誠實限制：規則門檻為經驗值（趨勢 ±10/20%、毛利率 <10% 等）；
   觀察天數 < 規則窗口時證據會標 observedDays，不宣稱看滿整個窗口；
   滯銷需至少 7 天觀察才判定，避免單日資料誤報。 */

function niNum(v) { var n = Number(v); return isFinite(n) ? n : 0; }
function niRound2(v) { return Math.round(niNum(v) * 100) / 100; }
function niPct(part, whole) { return whole ? niRound2(part / whole * 100) : 0; }

/* 日期正規化為 YYYY-MM-DD（容錯思路比照 next-forecast.js，自行實作） */
function niDateKey(v) {
  if (!v) return '';
  var s = String(v);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}
function niDayMs(key) { return new Date(key + 'T00:00:00Z').getTime(); }
function niAddDays(key, delta) {
  return new Date(niDayMs(key) + delta * 86400000).toISOString().slice(0, 10);
}
function niItemAmount(it) {
  if (!it) return 0;
  if (it.subtotal != null) return niNum(it.subtotal);
  if (it.amount != null) return niNum(it.amount);
  return niNum(it.qty) * niNum(it.unit_price != null ? it.unit_price : it.price);
}
function niRecordTotal(r) {
  if (r && r.total != null) return niNum(r.total);
  if (r && r.amount != null) return niNum(r.amount);
  var items = (r && Array.isArray(r.items)) ? r.items : [];
  return items.reduce(function (sum, it) { return sum + niItemAmount(it); }, 0);
}
function niKeyOf(o) { return String((o && (o.isbn || o.barcode || o.title)) || ''); }

/* catalog 容錯：陣列 / 物件 map（key 為 isbn）/ {items:[...]} */
function niCatalogList(catalog) {
  var list = [];
  if (Array.isArray(catalog)) list = catalog;
  else if (catalog && Array.isArray(catalog.items)) list = catalog.items;
  else if (catalog && typeof catalog === 'object') {
    list = Object.keys(catalog).map(function (k) {
      var v = catalog[k];
      if (v && typeof v === 'object' && !v.isbn && !v.barcode) {
        var copy = {}; Object.keys(v).forEach(function (f) { copy[f] = v[f]; });
        copy.isbn = k; return copy;
      }
      return v;
    });
  }
  return list.filter(function (p) { return p && typeof p === 'object'; }).map(function (p) {
    return {
      key: niKeyOf(p),
      isbn: p.isbn || p.barcode || '',
      title: p.title || niKeyOf(p),
      stock: (p.stock != null ? niNum(p.stock)
        : p.default_stock != null ? niNum(p.default_stock)
        : p.inventory != null ? niNum(p.inventory)
        : p.stock_qty != null ? niNum(p.stock_qty) : null),
      price: niNum(p.sale_price != null ? p.sale_price
        : p.price != null ? p.price : p.unit_price),
      cost: (p.cost != null ? niNum(p.cost)
        : p.unit_cost != null ? niNum(p.unit_cost) : null),
      safety: (p.safety_stock != null ? niNum(p.safety_stock)
        : p.safetyStock != null ? niNum(p.safetyStock)
        : p.min_stock != null ? niNum(p.min_stock) : null)
    };
  }).filter(function (p) { return p.key; });
}

function niInsight(type, severity, title, evidence, action) {
  return { type: type, severity: severity, title: title, evidence: evidence, action: action };
}

/* 主分析。opts: { asOf|now|referenceDate: 'YYYY-MM-DD', safetyStock: 5 }
   錨點日預設為銷售資料最新日期（純函數、可重現），opts 可覆寫。 */
function niAnalyze(sales, catalog, opts) {
  opts = opts || {};
  var records = (Array.isArray(sales) ? sales : []).filter(function (r) { return r && typeof r === 'object'; });
  var catList = niCatalogList(catalog);
  var catMap = {};
  catList.forEach(function (p) { catMap[p.key] = p; });
  var safetyDefault = opts.safetyStock != null ? niNum(opts.safetyStock)
    : opts.safety_stock != null ? niNum(opts.safety_stock) : 5;

  var dated = records.map(function (r) {
    return {
      date: niDateKey(r.date || r.createdAt || r.created_at || r.timestamp || r.time),
      total: niRecordTotal(r),
      payment: String(r.payment || r.payment_method || r.pay_method || r.method || ''),
      items: Array.isArray(r.items) ? r.items : []
    };
  });
  var dates = dated.map(function (r) { return r.date; }).filter(Boolean).sort();
  if (!records.length || !dates.length) {
    return {
      insights: [], sufficient: false,
      note: '樣本不足：無可用銷售資料（' + records.length + ' 筆，含日期 ' + dates.length +
        ' 筆），不產生洞察、不編造數字。累積銷售紀錄後再分析。',
      sample: { orders: records.length, days: 0, from: null, to: null, totalRevenue: 0 }
    };
  }
  var from = dates[0];
  var anchor = niDateKey(opts.asOf || opts.now || opts.referenceDate) || dates[dates.length - 1];
  var observedDays = Math.round((niDayMs(anchor) - niDayMs(from)) / 86400000) + 1;
  if (observedDays < 1) observedDays = 1;
  var totalRevenue = dated.reduce(function (s, r) { return s + r.total; }, 0);
  var sufficient = observedDays >= 14;
  var insights = [];

  function inWindow(date, daysAgoStart, daysAgoEnd) { // 距錨點 [start,end] 天前（含）
    if (!date) return false;
    var diff = Math.round((niDayMs(anchor) - niDayMs(date)) / 86400000);
    return diff >= daysAgoStart && diff <= daysAgoEnd;
  }
  function windowStats(start, end) {
    var rows = dated.filter(function (r) { return inWindow(r.date, start, end); });
    var revenue = rows.reduce(function (s, r) { return s + r.total; }, 0);
    return { orders: rows.length, revenue: niRound2(revenue),
      avgOrderValue: rows.length ? niRound2(revenue / rows.length) : 0 };
  }
  var last7 = windowStats(0, 6), prev7 = windowStats(7, 13);
  var canCompareWeeks = observedDays >= 14 && prev7.orders > 0;

  /* 1 營收趨勢：近7天 vs 前7天（需滿14天觀察，否則不假裝） */
  if (canCompareWeeks && prev7.revenue > 0) {
    var pct = niRound2((last7.revenue - prev7.revenue) / prev7.revenue * 100);
    insights.push(niInsight('revenue_trend',
      pct <= -20 ? 'alert' : pct <= -10 ? 'warn' : 'info',
      '近7天營收 ' + (pct >= 0 ? '成長 ' : '下滑 ') + Math.abs(pct) + '%（vs 前7天）',
      { last7Revenue: last7.revenue, prev7Revenue: prev7.revenue, changePct: pct,
        last7Orders: last7.orders, prev7Orders: prev7.orders, observedDays: observedDays },
      pct <= -10 ? '檢查近7天缺貨/未上架品項與曝光，考慮促銷或補齊熱銷庫存後再觀察一週。'
        : pct >= 10 ? '確認成長來源（熱銷品/大單），提前補貨避免斷貨。'
        : '營收大致持平，維持現行進貨與陳列節奏。'));
  }

  /* 品項彙總（全期間 + 近14/30天銷量） */
  var agg = {}, totalQty = 0, totalItemRevenue = 0;
  dated.forEach(function (r) {
    r.items.forEach(function (it) {
      var key = niKeyOf(it);
      if (!key) return;
      if (!agg[key]) agg[key] = { key: key, isbn: it.isbn || it.barcode || '',
        title: it.title || (catMap[key] && catMap[key].title) || key,
        qty: 0, revenue: 0, qty14: 0, qty30: 0 };
      var q = niNum(it.qty), amt = niItemAmount(it);
      agg[key].qty += q; agg[key].revenue += amt;
      if (inWindow(r.date, 0, 13)) agg[key].qty14 += q;
      if (inWindow(r.date, 0, 29)) agg[key].qty30 += q;
      totalQty += q; totalItemRevenue += amt;
    });
  });
  var ranked = Object.keys(agg).map(function (k) { return agg[k]; })
    .sort(function (a, b) { return b.qty - a.qty || b.revenue - a.revenue; });

  /* 2 熱銷 Top3 與佔比 */
  if (ranked.length && totalQty > 0) {
    var top3 = ranked.slice(0, 3);
    var top3Qty = top3.reduce(function (s, a) { return s + a.qty; }, 0);
    var top3Rev = top3.reduce(function (s, a) { return s + a.revenue; }, 0);
    insights.push(niInsight('hot_sellers',
      niPct(top3[0].qty, totalQty) >= 50 ? 'warn' : 'info',
      '熱銷 Top3 佔銷量 ' + niPct(top3Qty, totalQty) + '%，第一名「' + top3[0].title + '」',
      { totalQty: totalQty, totalItemRevenue: niRound2(totalItemRevenue),
        top3Qty: top3Qty, top3QtySharePct: niPct(top3Qty, totalQty),
        top3RevenueSharePct: niPct(top3Rev, totalItemRevenue),
        top3: top3.map(function (a) { return { isbn: a.isbn, title: a.title, qty: a.qty,
          revenue: niRound2(a.revenue), qtySharePct: niPct(a.qty, totalQty) }; }) },
      niPct(top3[0].qty, totalQty) >= 50
        ? '銷量過度集中單一品項，確保其庫存充足，並推廣同類書分散風險。'
        : '優先保障 Top3 庫存與陳列位置，避免熱銷斷貨。'));
  }

  /* 3 滯銷：有庫存、近30天零銷量（觀察 <7 天不判定，避免誤報） */
  if (catList.length && observedDays >= 7) {
    var slow = catList.filter(function (p) {
      return p.stock != null && p.stock > 0 && !(agg[p.key] && agg[p.key].qty30 > 0);
    }).sort(function (a, b) { return b.stock * b.price - a.stock * a.price; });
    if (slow.length) {
      var slowUnits = slow.reduce(function (s, p) { return s + p.stock; }, 0);
      var slowValue = slow.reduce(function (s, p) { return s + p.stock * p.price; }, 0);
      insights.push(niInsight('slow_moving',
        slow.length >= 10 || slowValue >= 50000 ? 'warn' : 'info',
        slow.length + ' 種有庫存品項近30天零銷量（實際觀察 ' + Math.min(observedDays, 30) + ' 天）',
        { slowCount: slow.length, slowStockUnits: slowUnits,
          slowStockValue: niRound2(slowValue), observedDays: observedDays, windowDays: 30,
          items: slow.slice(0, 10).map(function (p) { return { isbn: p.isbn, title: p.title,
            stock: p.stock, price: p.price, stockValue: niRound2(p.stock * p.price) }; }) },
        '逐項確認是否下架/放錯位置/定價問題；考慮陳列調整、搭配促銷或退貨，暫停再進貨。'));
    }
  }

  /* 4 低庫存熱銷：庫存 <= 安全量（預設5）且近14天有銷量 → 建議補貨量（補到約14天用量） */
  if (catList.length) {
    var low = catList.filter(function (p) {
      var safety = p.safety != null ? p.safety : safetyDefault;
      return p.stock != null && p.stock <= safety && agg[p.key] && agg[p.key].qty14 > 0;
    }).map(function (p) {
      var safety = p.safety != null ? p.safety : safetyDefault;
      var qty14 = agg[p.key].qty14;
      var dailyRate = qty14 / Math.min(observedDays, 14);
      var reorder = Math.max(1, Math.ceil(dailyRate * 14 - p.stock),
        Math.ceil(safety - p.stock) + 1);
      return { isbn: p.isbn, title: p.title, stock: p.stock, safetyStock: safety,
        qty14: qty14, dailyRate: niRound2(dailyRate), reorderQty: reorder,
        daysOfStock: dailyRate > 0 ? niRound2(p.stock / dailyRate) : null };
    }).sort(function (a, b) { return (a.daysOfStock || 0) - (b.daysOfStock || 0); });
    if (low.length) {
      insights.push(niInsight('low_stock_hot',
        low.some(function (x) { return x.stock <= 0 || (x.daysOfStock != null && x.daysOfStock <= 3); })
          ? 'alert' : 'warn',
        low.length + ' 種熱銷品庫存已達/低於安全量，建議儘速補貨',
        { count: low.length, safetyStockDefault: safetyDefault, windowDays: 14,
          observedDays: observedDays, items: low.slice(0, 10) },
        '依各品項 reorderQty 下單補貨（補到約14天用量）；庫存天數 <=3 天者優先處理。'));
    }
  }

  /* 5 客單價變化：近7天 vs 前7天 */
  if (canCompareWeeks && prev7.avgOrderValue > 0) {
    var aovPct = niRound2((last7.avgOrderValue - prev7.avgOrderValue) / prev7.avgOrderValue * 100);
    insights.push(niInsight('avg_order_value',
      aovPct <= -15 ? 'warn' : 'info',
      '客單價近7天 ' + (aovPct >= 0 ? '上升 ' : '下降 ') + Math.abs(aovPct) + '%（vs 前7天）',
      { last7AvgOrderValue: last7.avgOrderValue, prev7AvgOrderValue: prev7.avgOrderValue,
        changePct: aovPct, last7Orders: last7.orders, prev7Orders: prev7.orders },
      aovPct <= -15 ? '檢查是否少了高單價品項銷售或折扣過深，考慮套書/滿額搭配提升客單。'
        : '客單價穩定或上升，維持現行搭配與定價，觀察是否伴隨訂單數變化。'));
  }

  /* 6 付款方式佔比（有 payment 欄才產生） */
  var payAgg = {}, payOrders = 0, payRevenue = 0;
  dated.forEach(function (r) {
    if (!r.payment) return;
    if (!payAgg[r.payment]) payAgg[r.payment] = { method: r.payment, orders: 0, revenue: 0 };
    payAgg[r.payment].orders += 1; payAgg[r.payment].revenue += r.total;
    payOrders += 1; payRevenue += r.total;
  });
  if (payOrders > 0) {
    var methods = Object.keys(payAgg).map(function (k) { return payAgg[k]; })
      .sort(function (a, b) { return b.revenue - a.revenue; })
      .map(function (m) { return { method: m.method, orders: m.orders,
        revenue: niRound2(m.revenue), orderSharePct: niPct(m.orders, payOrders),
        revenueSharePct: niPct(m.revenue, payRevenue) }; });
    insights.push(niInsight('payment_mix',
      methods[0].revenueSharePct >= 80 ? 'warn' : 'info',
      '付款方式以「' + methods[0].method + '」為主，佔營收 ' + methods[0].revenueSharePct + '%',
      { ordersWithPayment: payOrders, revenueWithPayment: niRound2(payRevenue),
        methodCount: methods.length, methods: methods },
      methods[0].revenueSharePct >= 80
        ? '單一付款方式佔比過高，確認備援收款方式可用，避免該管道故障時無法收款。'
        : '付款方式分布正常，定期對帳各管道金額即可。'));
  }

  /* 7 毛利異常：有 cost 且毛利率 <10% 或為負（以實際售出品項計） */
  var marginItems = ranked.filter(function (a) {
    var p = catMap[a.key];
    return p && p.cost != null && a.qty > 0 && a.revenue > 0;
  }).map(function (a) {
    var costTotal = catMap[a.key].cost * a.qty;
    var margin = a.revenue - costTotal;
    return { isbn: a.isbn, title: a.title, qty: a.qty, revenue: niRound2(a.revenue),
      unitCost: catMap[a.key].cost, costTotal: niRound2(costTotal),
      grossProfit: niRound2(margin), marginPct: niPct(margin, a.revenue) };
  }).filter(function (x) { return x.marginPct < 10; })
    .sort(function (a, b) { return a.marginPct - b.marginPct; });
  if (marginItems.length) {
    insights.push(niInsight('margin_anomaly',
      marginItems.some(function (x) { return x.marginPct < 0; }) ? 'alert' : 'warn',
      marginItems.length + ' 種已售品項毛利率低於 10%' +
        (marginItems[0].marginPct < 0 ? '（含負毛利）' : ''),
      { count: marginItems.length, thresholdPct: 10, items: marginItems.slice(0, 10) },
      '核對成本與售價是否登錄錯誤；確認無誤後調價、減少折扣或停止進貨低毛利品項。'));
  }

  return {
    insights: insights,
    sufficient: sufficient,
    note: sufficient
      ? '樣本 ' + observedDays + ' 天（' + from + ' ～ ' + anchor + '），可比較近7天與前7天；規則門檻為經驗值，僅供營運參考。'
      : '樣本不足：僅 ' + observedDays + ' 天（' + from + ' ～ ' + anchor +
        '，<14 天），趨勢/客單價比較不產生，滯銷等窗口證據已標實際觀察天數，請勿過度解讀。',
    sample: { orders: records.length, days: observedDays, from: from, to: anchor,
      totalRevenue: niRound2(totalRevenue) }
  };
}

var NextInsights = { analyze: niAnalyze };
if (typeof module !== 'undefined' && module.exports) module.exports = NextInsights;
if (typeof window !== 'undefined') window.NextInsights = NextInsights;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  function byType(result, type) {
    return result.insights.filter(function (x) { return x.type === type; })[0];
  }
  function checkShape(result) {
    result.insights.forEach(function (x) {
      assert.ok(x.type && x.title && x.action, 'insight fields');
      assert.ok(['info', 'warn', 'alert'].indexOf(x.severity) !== -1, 'severity');
      assert.ok(x.evidence && typeof x.evidence === 'object', 'evidence');
    });
  }

  /* 空資料 / 無效輸入：誠實標示，不編造 */
  [niAnalyze([], []), niAnalyze(null, null), niAnalyze([{ total: 100 }], [])].forEach(function (r) {
    assert.strictEqual(r.sufficient, false);
    assert.strictEqual(r.insights.length, 0);
    assert.ok(r.note.indexOf('樣本不足') !== -1);
  });

  /* sim-50-orders.json 形狀內嵌小樣本（勿讀檔）：單日 → 樣本不足、無趨勢，但熱銷/付款可算 */
  var simLike = [
    { date: '2026-12-18', total: 1600, payment: '刷卡', items: [
      { isbn: '9786269982875', title: '決戰30天─不動產估價概要', qty: 2, unit_price: 500, amount: 1000 },
      { isbn: '9786269726608', title: '行政學(概要)圖說關聯記憶', qty: 1, unit_price: 600, amount: 600 }] },
    { date: '2026-12-18', total: 3560, payment: '現金', items: [
      { isbn: '9786269316106', title: '土地登記實務學霸筆記書', qty: 1, unit_price: 650, amount: 650 },
      { isbn: '9786269870769', title: '土地法與土地相關稅法概要學霸筆記書', qty: 3, unit_price: 650, amount: 1950 }] },
    { date: '2026-12-18', amount: 1300, payment: '現金', items: [
      { isbn: '9786269316106', title: '土地登記實務學霸筆記書', qty: 2, unit_price: 650, amount: 1300 }] }
  ];
  var simR = niAnalyze(simLike, []);
  checkShape(simR);
  assert.strictEqual(simR.sufficient, false);
  assert.ok(simR.note.indexOf('樣本不足') !== -1);
  assert.strictEqual(byType(simR, 'revenue_trend'), undefined);
  assert.strictEqual(byType(simR, 'hot_sellers').evidence.top3[0].qty, 3);
  assert.strictEqual(byType(simR, 'payment_mix').evidence.ordersWithPayment, 3);
  assert.strictEqual(simR.sample.totalRevenue, 6460);

  /* 合成兩週：前7天日營收900、近7天1900 → 趨勢/客單 +111.11%；
     A 熱銷28本庫存3（低庫存）、B 毛利率5%、C 有庫存零銷量（滯銷）、D 庫存0不算滯銷 */
  var sales = [];
  for (var i = 0; i < 14; i++) {
    var last = i >= 7, qtyA = last ? 3 : 1;
    sales.push({
      date: niAddDays('2026-12-01', i),
      total: qtyA * 500 + 400,
      payment: i % 2 ? '刷卡' : '現金',
      items: [
        { isbn: 'A001', title: '熱銷書A', qty: qtyA, unit_price: 500, amount: qtyA * 500 },
        { isbn: 'B001', title: '低毛利書B', qty: 1, unit_price: 400, amount: 400 }
      ]
    });
  }
  var catalog = [
    { isbn: 'A001', title: '熱銷書A', stock: 3, price: 500, cost: 300 },
    { isbn: 'B001', title: '低毛利書B', stock: 20, sale_price: 400, cost: 380 },
    { isbn: 'C001', title: '滯銷書C', stock: 15, price: 600, cost: 300 },
    { isbn: 'D001', title: '售完書D', stock: 0, price: 600, cost: 300 }
  ];
  var r = niAnalyze(sales, catalog);
  checkShape(r);
  assert.strictEqual(r.sufficient, true);
  assert.strictEqual(r.insights.length, 7, 'all 7 rules fire: ' +
    r.insights.map(function (x) { return x.type; }).join(','));
  var trend = byType(r, 'revenue_trend');
  assert.strictEqual(trend.evidence.prev7Revenue, 6300);
  assert.strictEqual(trend.evidence.last7Revenue, 13300);
  assert.strictEqual(trend.evidence.changePct, 111.11);
  var hot = byType(r, 'hot_sellers');
  assert.strictEqual(hot.evidence.top3[0].isbn, 'A001');
  assert.strictEqual(hot.evidence.top3[0].qty, 28);
  assert.strictEqual(hot.evidence.top3[0].qtySharePct, 66.67);
  var slow = byType(r, 'slow_moving');
  assert.strictEqual(slow.evidence.slowCount, 1);
  assert.strictEqual(slow.evidence.items[0].isbn, 'C001');
  assert.strictEqual(slow.evidence.observedDays, 14);
  var low = byType(r, 'low_stock_hot');
  assert.strictEqual(low.evidence.count, 1);
  assert.strictEqual(low.evidence.items[0].isbn, 'A001');
  assert.strictEqual(low.evidence.items[0].reorderQty, 25); // 日均2*14-庫存3
  assert.strictEqual(byType(r, 'avg_order_value').evidence.changePct, 111.11);
  assert.strictEqual(byType(r, 'payment_mix').evidence.methodCount, 2);
  var margin = byType(r, 'margin_anomaly');
  assert.strictEqual(margin.evidence.count, 1);
  assert.strictEqual(margin.evidence.items[0].isbn, 'B001');
  assert.strictEqual(margin.evidence.items[0].marginPct, 5);

  /* catalog 物件 map 形式 + 自訂安全量 */
  var mapCatalog = {};
  catalog.forEach(function (p) { mapCatalog[p.isbn] = { title: p.title, stock: p.stock,
    price: p.price || p.sale_price, cost: p.cost }; });
  var rMap = niAnalyze(sales, mapCatalog, { safetyStock: 2 });
  assert.strictEqual(byType(rMap, 'low_stock_hot'), undefined); // A 庫存3 > 安全量2
  assert.strictEqual(byType(rMap, 'slow_moving').evidence.slowCount, 1);

  /* 純函數：不改輸入 */
  var before = JSON.stringify(sales) + JSON.stringify(catalog);
  niAnalyze(sales, catalog);
  assert.strictEqual(JSON.stringify(sales) + JSON.stringify(catalog), before);

  console.log('next-insights self-test PASS (empty/sim-like insufficient, 14d synthetic: 7 rules, trend +111.11%)');
}
