'use strict';
/* next-forecast.js 知識達後台銷售預測（任務3）
   軍師意見：資料不足誠實標示，不假裝準確。
   方法：本機銷售紀錄 twBookPosSalesV1 依日彙總 → 移動平均 + 線性趨勢（權重隨樣本天數增加），
   預測未來 7/30 天營收並給區間；熱銷品依日均銷量與現有庫存給補貨建議。
   誠實限制：<7 天標示「信心低／樣本不足」；預測僅供參考，非保證，旺季/促銷/缺貨都會使實際偏離。
   唯讀：只讀 localStorage，不寫入任何資料、不連網、無 secret。 */
var FC_SALES_KEY = 'twBookPosSalesV1';
var FC_CATALOG_KEY = 'twBookPosCatalogV1';

function fcNum(v) { var n = Number(v); return isFinite(n) ? n : 0; }
function fcDateKey(v) {
  if (!v) return '';
  var s = String(v);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}
function fcRecordTotal(r) {
  if (r && (r.total != null)) return fcNum(r.total);
  if (r && (r.amount != null)) return fcNum(r.amount);
  var items = (r && Array.isArray(r.items)) ? r.items : [];
  return items.reduce(function (sum, it) {
    if (it.subtotal != null) return sum + fcNum(it.subtotal);
    if (it.amount != null) return sum + fcNum(it.amount);
    return sum + fcNum(it.qty) * fcNum(it.unit_price != null ? it.unit_price : it.price);
  }, 0);
}
/* 依日彙總，首末日之間缺日補 0（沒賣的日子也是資訊），回傳 [{date,total,count}] */
function fcDailySeries(records) {
  var byDate = {};
  (Array.isArray(records) ? records : []).forEach(function (r) {
    var key = fcDateKey(r && (r.date || r.createdAt || r.created_at || r.timestamp || r.time));
    if (!key) return;
    if (!byDate[key]) byDate[key] = { date: key, total: 0, count: 0 };
    byDate[key].total += fcRecordTotal(r);
    byDate[key].count += 1;
  });
  var dates = Object.keys(byDate).sort();
  if (!dates.length) return [];
  var out = [], cur = new Date(dates[0] + 'T00:00:00Z'), end = new Date(dates[dates.length - 1] + 'T00:00:00Z');
  var guard = 0;
  while (cur <= end && guard++ < 3660) {
    var k = cur.toISOString().slice(0, 10);
    out.push(byDate[k] || { date: k, total: 0, count: 0 });
    cur = new Date(cur.getTime() + 86400000);
  }
  return out;
}
function fcMean(a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : 0; }
function fcStd(a) {
  if (a.length < 2) return 0;
  var m = fcMean(a);
  return Math.sqrt(a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (a.length - 1));
}
/* 線性迴歸 y = intercept + slope*x（x=第幾天） */
function fcTrend(values) {
  var n = values.length;
  if (n < 2) return { slope: 0, intercept: n ? values[0] : 0 };
  var mx = (n - 1) / 2, my = fcMean(values), num = 0, den = 0;
  values.forEach(function (y, x) { num += (x - mx) * (y - my); den += (x - mx) * (x - mx); });
  var slope = den ? num / den : 0;
  return { slope: slope, intercept: my - slope * mx };
}
function fcConfidence(days) {
  if (days <= 0) return { level: 'none', label: '無資料', note: '尚無銷售紀錄，無法預測。' };
  if (days < 7) return { level: 'low', label: '信心低（樣本不足）', note: '只有 ' + days + ' 天資料（<7 天），數字僅供粗略參考，不可當作準確預測。' };
  if (days < 14) return { level: 'low-medium', label: '信心中低', note: days + ' 天資料，趨勢仍不穩定。' };
  if (days < 30) return { level: 'medium', label: '信心中', note: days + ' 天資料，可看方向，金額仍有誤差。' };
  return { level: 'higher', label: '信心較高', note: days + ' 天資料；仍非保證，促銷/旺季/缺貨會使實際偏離。' };
}
/* 主預測：移動平均為基底，趨勢投影權重隨樣本增加（14 天達全重），避免少樣本被斜率帶歪 */
function fcForecast(records) {
  var series = fcDailySeries(records);
  var values = series.map(function (d) { return d.total; });
  var n = values.length;
  var conf = fcConfidence(n);
  var totalRevenue = values.reduce(function (s, x) { return s + x; }, 0);
  if (!n) {
    return { days: 0, series: [], totalRevenue: 0, dailyAvg: 0, ma7: 0, ma30: 0, slopePerDay: 0,
      forecast7: null, forecast30: null, confidence: conf };
  }
  var ma7 = fcMean(values.slice(-7));
  var ma30 = fcMean(values.slice(-30));
  var trend = fcTrend(values);
  var std = fcStd(values.slice(-30));
  var w = Math.min(1, n / 14); // 趨勢權重
  function project(horizon) {
    var sum = 0;
    for (var i = 1; i <= horizon; i++) {
      var trendDay = trend.intercept + trend.slope * (n - 1 + i);
      var base = horizon <= 7 ? ma7 : ma30;
      sum += Math.max(0, (1 - w) * base + w * trendDay);
    }
    var band = 1.28 * std * Math.sqrt(horizon); // 約 80% 區間的粗略寬度
    return { total: Math.round(sum), low: Math.max(0, Math.round(sum - band)), high: Math.round(sum + band) };
  }
  return {
    days: n, series: series, totalRevenue: totalRevenue,
    dailyAvg: Math.round(fcMean(values)), ma7: Math.round(ma7), ma30: Math.round(ma30),
    slopePerDay: Math.round(trend.slope), stdDaily: Math.round(std),
    forecast7: project(7), forecast30: project(30), confidence: conf
  };
}
/* 熱銷與補貨：依品項銷量/日均，對照 catalog 庫存，建議補到約 14 天用量 */
function fcHotSellers(records, catalog, limit) {
  var series = fcDailySeries(records);
  var days = Math.max(1, series.length);
  var stockMap = {};
  (Array.isArray(catalog) ? catalog : []).forEach(function (p) {
    if (!p) return;
    var key = String(p.barcode || p.isbn || p.title || '');
    if (key) stockMap[key] = { stock: fcNum(p.stock != null ? p.stock : p.default_stock), title: p.title || key };
  });
  var agg = {};
  (Array.isArray(records) ? records : []).forEach(function (r) {
    ((r && Array.isArray(r.items)) ? r.items : []).forEach(function (it) {
      var key = String(it.barcode || it.isbn || it.title || '');
      if (!key) return;
      if (!agg[key]) agg[key] = { key: key, title: it.title || key, qty: 0, revenue: 0 };
      agg[key].qty += fcNum(it.qty);
      agg[key].revenue += it.subtotal != null ? fcNum(it.subtotal)
        : it.amount != null ? fcNum(it.amount)
        : fcNum(it.qty) * fcNum(it.unit_price != null ? it.unit_price : it.price);
    });
  });
  return Object.keys(agg).map(function (k) {
    var a = agg[k];
    var dailyRate = a.qty / days;
    var info = stockMap[k];
    var stock = info ? info.stock : null;
    var daysOfStock = (stock != null && dailyRate > 0) ? stock / dailyRate : null;
    var reorder = (stock != null) ? Math.max(0, Math.ceil(dailyRate * 14 - stock)) : null;
    return { key: k, title: a.title, qty: a.qty, revenue: Math.round(a.revenue),
      dailyRate: Math.round(dailyRate * 100) / 100, stock: stock,
      daysOfStock: daysOfStock == null ? null : Math.round(daysOfStock * 10) / 10,
      reorderQty: reorder,
      urgency: daysOfStock == null ? '庫存未知' : daysOfStock <= 3 ? '急：約 ' + Math.round(daysOfStock) + ' 天售完'
        : daysOfStock <= 7 ? '注意：約 ' + Math.round(daysOfStock) + ' 天售完' : '尚可' };
  }).sort(function (a, b) { return b.qty - a.qty || b.revenue - a.revenue; })
    .slice(0, limit || 10);
}
function fcEscape(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fcMoney(n) { return 'NT$' + Math.round(fcNum(n)).toLocaleString('en-US'); }
function fcRenderHtml(result, hot) {
  var c = result.confidence;
  var warn = c.level === 'low' || c.level === 'none' || c.level === 'low-medium';
  var h = '<div style="border:1px solid #ddd;border-radius:8px;padding:16px;margin:16px 0;font-family:sans-serif">';
  h += '<h2 style="margin:0 0 8px">📈 銷售預測（移動平均＋趨勢）</h2>';
  h += '<p style="margin:4px 0;' + (warn ? 'color:#b45309;font-weight:bold' : 'color:#555') + '">'
    + fcEscape(c.label) + '：' + fcEscape(c.note) + '</p>';
  if (!result.days) {
    h += '<p>尚無本機銷售紀錄（' + FC_SALES_KEY + '），累積銷售後再來看預測。</p></div>';
    return h;
  }
  h += '<p style="margin:4px 0">資料天數 ' + result.days + ' 天｜歷史總營收 ' + fcMoney(result.totalRevenue)
    + '｜日均 ' + fcMoney(result.dailyAvg) + '｜近7日均 ' + fcMoney(result.ma7)
    + '｜近30日均 ' + fcMoney(result.ma30) + '｜趨勢 ' + (result.slopePerDay >= 0 ? '+' : '')
    + fcMoney(result.slopePerDay) + '/天</p>';
  h += '<table style="border-collapse:collapse;margin:8px 0"><tr><th style="border:1px solid #ccc;padding:4px 10px">期間</th>'
    + '<th style="border:1px solid #ccc;padding:4px 10px">預測營收</th><th style="border:1px solid #ccc;padding:4px 10px">粗略區間</th></tr>';
  [['未來 7 天', result.forecast7], ['未來 30 天', result.forecast30]].forEach(function (row) {
    h += '<tr><td style="border:1px solid #ccc;padding:4px 10px">' + row[0] + '</td>'
      + '<td style="border:1px solid #ccc;padding:4px 10px">' + fcMoney(row[1].total) + '</td>'
      + '<td style="border:1px solid #ccc;padding:4px 10px">' + fcMoney(row[1].low) + ' ～ ' + fcMoney(row[1].high) + '</td></tr>';
  });
  h += '</table>';
  if (hot && hot.length) {
    h += '<h3 style="margin:12px 0 6px">熱銷與補貨建議（補到約 14 天用量）</h3>'
      + '<table style="border-collapse:collapse"><tr>'
      + ['書名', '已售', '日均', '庫存', '可售天數', '建議補貨', '狀態'].map(function (t) {
          return '<th style="border:1px solid #ccc;padding:4px 8px">' + t + '</th>'; }).join('') + '</tr>';
    hot.forEach(function (a) {
      h += '<tr>' + [fcEscape(a.title), a.qty, a.dailyRate,
        a.stock == null ? '—' : a.stock,
        a.daysOfStock == null ? '—' : a.daysOfStock,
        a.reorderQty == null ? '—' : a.reorderQty,
        fcEscape(a.urgency)].map(function (v) {
          return '<td style="border:1px solid #ccc;padding:4px 8px">' + v + '</td>'; }).join('') + '</tr>';
    });
    h += '</table>';
  }
  h += '<p style="color:#888;font-size:0.85em;margin:8px 0 0">誠實說明：本預測只用本機銷售紀錄的移動平均與線性趨勢，'
    + '資料越少越不可靠；促銷、旺季、缺貨、團購大單都會使實際偏離，請勿單憑此數字進貨。</p></div>';
  return h;
}
function fcLoad(storage, key) {
  try { var v = JSON.parse(storage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}
function fcMount(el, opts) {
  opts = opts || {};
  var storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!el || !storage) return null;
  var records = fcLoad(storage, FC_SALES_KEY);
  var catalog = fcLoad(storage, FC_CATALOG_KEY);
  var result = fcForecast(records);
  el.innerHTML = fcRenderHtml(result, fcHotSellers(records, catalog, 10));
  return result;
}
var NextForecast = { SALES_KEY: FC_SALES_KEY, CATALOG_KEY: FC_CATALOG_KEY,
  dailySeries: fcDailySeries, forecast: fcForecast, hotSellers: fcHotSellers,
  confidence: fcConfidence, renderHtml: fcRenderHtml, mount: fcMount };
if (typeof module !== 'undefined' && module.exports) module.exports = NextForecast;
if (typeof window !== 'undefined') window.NextForecast = NextForecast;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  // 空資料：誠實無預測
  var empty = fcForecast([]);
  assert.strictEqual(empty.days, 0);
  assert.strictEqual(empty.forecast7, null);
  assert.strictEqual(empty.confidence.level, 'none');
  // sim-50-orders.json 驗證：50 筆、總額 119710、只有 1 天 → 信心低/樣本不足
  var fs = require('fs'), path = require('path');
  var sim = JSON.parse(fs.readFileSync(path.join(__dirname, 'sim-50-orders.json'), 'utf8'));
  assert.strictEqual(sim.orders.length, 50);
  var simRecords = sim.orders.map(function (o) {
    return { date: sim.date, total: o.total, items: o.items.map(function (it) {
      return { barcode: it.isbn, title: it.title, qty: it.qty, unit_price: it.unit_price, subtotal: it.amount };
    }) };
  });
  var simResult = fcForecast(simRecords);
  assert.strictEqual(simResult.totalRevenue, 119710);
  assert.strictEqual(simResult.days, 1);
  assert.strictEqual(simResult.confidence.level, 'low');
  assert.ok(simResult.confidence.label.indexOf('樣本不足') !== -1);
  assert.strictEqual(simResult.forecast7.total, 119710 * 7); // 單日：趨勢權重低、以日均推估
  var simHot = fcHotSellers(simRecords, sim.stats.stock_simulation.map(function (s) {
    return { barcode: s.isbn, title: s.title, stock: Math.max(0, s.stock_after) };
  }), 5);
  assert.strictEqual(simHot[0].qty, 12); // 熱銷第一名賣 12 本（stats.top5 一致）
  assert.ok(simHot.every(function (a) { return a.reorderQty >= 0; }));
  // 合成 14 天遞增序列：趨勢為正、信心中低→中、預測為正且區間包住預測
  var recs = [];
  for (var i = 0; i < 14; i++) {
    var d = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    recs.push({ date: d, total: 1000 + i * 100, items: [{ barcode: '9786269316106', title: '土地登記實務學霸筆記書', qty: 2, unit_price: 650, subtotal: 1300 }] });
  }
  var r14 = fcForecast(recs);
  assert.strictEqual(r14.days, 14);
  assert.strictEqual(r14.confidence.level, 'medium');
  assert.ok(r14.slopePerDay > 0);
  assert.ok(r14.forecast7.total > 0 && r14.forecast30.total > r14.forecast7.total);
  assert.ok(r14.forecast7.low <= r14.forecast7.total && r14.forecast7.total <= r14.forecast7.high);
  // 缺日補 0、熱銷補貨
  var gap = fcDailySeries([{ date: '2026-12-01', total: 500 }, { date: '2026-12-03', total: 700 }]);
  assert.strictEqual(gap.length, 3);
  assert.strictEqual(gap[1].total, 0);
  var hot = fcHotSellers(recs, [{ barcode: '9786269316106', title: '土地登記實務學霸筆記書', stock: 4 }], 10);
  assert.strictEqual(hot[0].qty, 28);
  assert.strictEqual(hot[0].reorderQty, 24); // 日均2*14-4
  assert.ok(hot[0].urgency.indexOf('急') !== -1);
  // HTML：含信心標示、XSS 轉義
  var html = fcRenderHtml(simResult, simHot);
  assert.ok(html.indexOf('樣本不足') !== -1 && html.indexOf('119,710') !== -1);
  assert.strictEqual(fcRenderHtml(r14, [{ title: '<script>x</script>', qty: 1, dailyRate: 1, stock: 1, daysOfStock: 1, reorderQty: 1, urgency: '急' }]).indexOf('<script>x'), -1);
  console.log('next-forecast self-test PASS (sim total 119710, 1 day -> low confidence)');
}
