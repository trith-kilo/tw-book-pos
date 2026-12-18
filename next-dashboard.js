'use strict';
/**
 * next-dashboard.js — 知識達文化圖書銷售系統 報表儀表板
 * 作者：🦸 QQK AMD Qwen4（Qwen4-35B-A3B，free）
 * 用途：銷售 KPI、趨勢折線、毛利長條、暢銷橫條、庫存周轉、付款方式
 * 整合：mount(containerOrId, options) 渲染至容器；mountFloatingButton() 右下角按鈕
 * 資料來源：twBookPosSalesV1 / twBookPosCatalogV1 / twBookPosLedgerV1（唯讀，絕不寫入）
 * 誠實限制：成本缺失品項排除毛利計算並標示筆數（PM 修：毛利/毛利率只算有成本品項，
 *   無成本營收不灌毛利）；周轉率以目前庫存為分母非平均庫存；未做真瀏覽器點擊測試
 * PM 修（2026-12-18）：自測改 require.main 才跑、預設今天用台北日期、未來日期不計入
 *   近7/30天與周轉期間、暢銷只列有售出者、折線圖支援負值、書名標籤截斷/跳脫驗證。
 */
;(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.TwBookPosDashboard = factory(); }
}(typeof window !== 'undefined' ? window : this, function () {
  var D = {};
  var DEF_SAFETY = 3;

  function safeNum(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }
  function parseJSON(raw) {
    if (raw == null) return null;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch(e) { return null; }
  }
  function dateToUTC(key) {
    if (!key || typeof key !== 'string') return null;
    var m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) ? dt : null;
  }
  function utcToKey(dt) {
    if (!dt) return null;
    var y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
  }
  function taipeiTodayKey() {
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
      var y='', mo='', dy='';
      parts.forEach(function (p) { if (p.type==='year') y=p.value; else if (p.type==='month') mo=p.value; else if (p.type==='day') dy=p.value; });
      if (y && mo && dy) return y + '-' + mo + '-' + dy;
    } catch (e) {}
    return utcToKey(new Date());
  }
  function validTodayKey(k) { return (k && dateToUTC(k)) ? k : taipeiTodayKey(); }
  function addDaysUTC(dt, n) { return new Date(dt.getTime() + n * 864e5); }
  function addMonthsUTC(dt, n) {
    var y = dt.getUTCFullYear(), m = dt.getUTCMonth() + n;
    var ny = y + Math.floor(m / 12), nm = ((m % 12) + 12) % 12;
    var maxD = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    return new Date(Date.UTC(ny, nm, Math.min(dt.getUTCDate(), maxD)));
  }

  D.dateKeyOf = function (sale) {
    if (!sale || typeof sale !== 'object') return null;
    if (sale.date && /^\d{4}-\d{2}-\d{2}$/.test(sale.date) && dateToUTC(sale.date)) return sale.date;
    if (sale.time) {
      try {
        var d = new Date(sale.time);
        if (!isNaN(d.getTime())) {
          var parts = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
          var y='', mo='', dy='';
          for (var i = 0; i < parts.length; i++) {
            if (parts[i].type === 'year') y = parts[i].value;
            else if (parts[i].type === 'month') mo = parts[i].value;
            else if (parts[i].type === 'day') dy = parts[i].value;
          }
          if (y && mo && dy) return y + '-' + mo + '-' + dy;
        }
      } catch(e) {}
    }
    return null;
  };

  D.parseSales = function (raw) {
    var arr = parseJSON(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(function (s) {
      if (!s || typeof s !== 'object') return null;
      var items = Array.isArray(s.items) ? s.items.map(function (it) {
        if (!it || typeof it !== 'object') return null;
        return { barcode: String(it.barcode || it.isbn || it.id || ''), title: String(it.title || ''),
          qty: safeNum(it.qty), unit_price: safeNum(it.unit_price != null ? it.unit_price : (it.unitPrice != null ? it.unitPrice : it.price)),
          subtotal: safeNum(it.subtotal != null ? it.subtotal : it.amount) };
      }).filter(Boolean) : [];
      return { id: s.id, date: D.dateKeyOf(s), time: s.time || '', total: safeNum(s.total),
        payment: s.payment || '未記錄', promoAmount: safeNum(s.promoAmount), items: items };
    }).filter(Boolean);
  };

  D.parseCatalog = function (raw) {
    var obj = parseJSON(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    var cat = {};
    Object.keys(obj).forEach(function (k) {
      var v = obj[k]; if (!v || typeof v !== 'object') return;
      cat[k] = { id: v.id || k, title: String(v.title || ''), price: safeNum(v.price),
        cost: (v.cost != null && v.cost !== '') ? safeNum(v.cost) : null, stock: safeNum(v.stock),
        safetyStock: (v.safetyStock != null && v.safetyStock !== '') ? safeNum(v.safetyStock) : null, type: v.type || 'book' };
    });
    return cat;
  };

  D.dailySeries = function (sales, days, todayKey) {
    days = days || 30; todayKey = validTodayKey(todayKey);
    var end = dateToUTC(todayKey); if (!end) return [];
    var map = {};
    (sales || []).forEach(function (s) {
      var k = s.date; if (!k) return;
      if (!map[k]) map[k] = { revenue: 0, orders: 0, qty: 0 };
      map[k].revenue += safeNum(s.total); map[k].orders++;
      (s.items || []).forEach(function (it) { map[k].qty += safeNum(it.qty); });
    });
    var result = [];
    for (var i = days - 1; i >= 0; i--) {
      var k = utcToKey(addDaysUTC(end, -i));
      var d = map[k] || { revenue: 0, orders: 0, qty: 0 };
      result.push({ date: k, revenue: d.revenue, orders: d.orders, qty: d.qty });
    }
    return result;
  };

  D.monthlySeries = function (sales, months, todayKey) {
    months = months || 12; todayKey = validTodayKey(todayKey);
    var end = dateToUTC(todayKey); if (!end) return [];
    var curMonth = end.getUTCFullYear() * 12 + end.getUTCMonth();
    var map = {};
    (sales || []).forEach(function (s) {
      if (!s.date) return;
      var mk = s.date.substring(0, 7);
      if (!map[mk]) map[mk] = { revenue: 0, orders: 0, qty: 0 };
      map[mk].revenue += safeNum(s.total); map[mk].orders++;
      (s.items || []).forEach(function (it) { map[mk].qty += safeNum(it.qty); });
    });
    var result = [];
    for (var i = months - 1; i >= 0; i--) {
      var mi = curMonth - i, y = Math.floor(mi / 12), m = ((mi % 12) + 12) % 12;
      var mk = y + '-' + (m + 1 < 10 ? '0' : '') + (m + 1);
      var d = map[mk] || { revenue: 0, orders: 0, qty: 0 };
      result.push({ month: mk, revenue: d.revenue, orders: d.orders, qty: d.qty });
    }
    return result;
  };

  D.grossProfit = function (sales, catalog) {
    catalog = catalog || {};
    var rev = 0, knownRev = 0, cost = 0, noCostItems = 0, noCostRev = 0, totalRec = 0;
    (sales || []).forEach(function (s) {
      totalRec += safeNum(s.total);
      (s.items || []).forEach(function (it) {
        var sub = it.subtotal || (safeNum(it.qty) * safeNum(it.unit_price));
        rev += sub;
        var bk = catalog[it.barcode];
        if (bk && bk.cost != null) { knownRev += sub; cost += safeNum(bk.cost) * safeNum(it.qty); }
        else { noCostItems++; noCostRev += sub; }
      });
    });
    /* PM 修：毛利只算有成本品項，無成本營收不以成本 0 灌毛利 */
    var profit = knownRev - cost;
    return { revenue: rev, knownRevenue: knownRev, cost: cost, profit: profit,
      margin: knownRev ? profit / knownRev : 0,
      noCostItems: noCostItems, noCostRevenue: noCostRev, totalReceived: totalRec };
  };

  D.profitByDay = function (sales, catalog, days, todayKey) {
    var series = D.dailySeries(sales, days, todayKey);
    var byDate = {};
    (sales || []).forEach(function (s) {
      if (!s.date) return;
      if (!byDate[s.date]) byDate[s.date] = [];
      byDate[s.date].push(s);
    });
    return series.map(function (d) {
      var gp = D.grossProfit(byDate[d.date] || [], catalog);
      return { date: d.date, revenue: gp.revenue, profit: gp.profit, margin: gp.margin };
    });
  };

  D.inventoryTurnover = function (sales, catalog, days, todayKey) {
    days = days || 30; todayKey = validTodayKey(todayKey);
    var end = dateToUTC(todayKey); if (!end) end = new Date();
    var start = addDaysUTC(end, -(days - 1));
    var startKey = utcToKey(start);
    var soldMap = {};
    (sales || []).forEach(function (s) {
      if (!s.date || s.date < startKey || s.date > todayKey) return; /* PM 修：未來日期不計 */
      (s.items || []).forEach(function (it) {
        var bk = it.barcode; if (!bk) return;
        if (!soldMap[bk]) soldMap[bk] = { qty: 0, revenue: 0 };
        soldMap[bk].qty += safeNum(it.qty);
        soldMap[bk].revenue += (it.subtotal || safeNum(it.qty) * safeNum(it.unit_price));
      });
    });
    var soldQty = 0, soldRev = 0, stockQty = 0, stockVC = 0, stockVP = 0, noCostCount = 0;
    var topSellers = [], slowMovers = [], lowStock = [];
    var catKeys = Object.keys(catalog || {});
    catKeys.forEach(function (bk) {
      var c = catalog[bk]; var sq = (soldMap[bk] || { qty: 0 }).qty;
      soldQty += sq; soldRev += (soldMap[bk] || { revenue: 0 }).revenue;
      stockQty += c.stock; stockVP += c.price * c.stock;
      if (c.cost != null) { stockVC += c.cost * c.stock; }
      else { stockVC += c.price * c.stock; noCostCount++; }
      topSellers.push({ barcode: bk, title: c.title, qty: sq,
        revenue: (soldMap[bk] || { revenue: 0 }).revenue, stock: c.stock,
        turnover: c.stock ? sq / c.stock : null });
      if (sq === 0 && c.stock > 0) {
        slowMovers.push({ barcode: bk, title: c.title, stock: c.stock,
          stockValueCost: (c.cost != null ? c.cost : c.price) * c.stock, soldQty: 0 });
      }
      var ss = c.safetyStock != null ? c.safetyStock : DEF_SAFETY;
      if (c.stock <= ss) lowStock.push({ barcode: bk, title: c.title, stock: c.stock, safetyStock: ss });
    });
    topSellers = topSellers.filter(function (t) { return t.qty > 0; }); /* PM 修：暢銷只列有售出者 */
    topSellers.sort(function (a, b) { return b.qty - a.qty; });
    slowMovers.sort(function (a, b) { return b.stockValueCost - a.stockValueCost; });
    return { periodDays: days, soldQty: soldQty, soldRevenue: soldRev, stockQty: stockQty,
      stockValueCost: stockVC, stockValuePrice: stockVP,
      turnoverQty: stockQty ? soldQty / stockQty : null,
      annualizedTurnover: stockQty ? (soldQty / stockQty) * 365 / days : null,
      daysOfStock: soldQty ? stockQty / (soldQty / days) : null,
      topSellers: topSellers.slice(0, 10), slowMovers: slowMovers.slice(0, 10),
      lowStock: lowStock, defaultSafetyStock: DEF_SAFETY, noCostCount: noCostCount };
  };

  D.paymentBreakdown = function (sales, fromKey, toKey) {
    var map = {};
    (sales || []).forEach(function (s) {
      if (!s.date) return;
      if (fromKey && s.date < fromKey) return;
      if (toKey && s.date > toKey) return;
      var p = s.payment || '未記錄';
      if (!map[p]) map[p] = { payment: p, orders: 0, revenue: 0 };
      map[p].orders++; map[p].revenue += safeNum(s.total);
    });
    var arr = Object.keys(map).map(function (k) { return map[k]; });
    arr.sort(function (a, b) { return b.revenue - a.revenue; });
    return arr;
  };

  D.summarize = function (sales, catalog, todayKey) {
    todayKey = validTodayKey(todayKey);
    var monthKey = todayKey.substring(0, 7);
    var end = dateToUTC(todayKey) || new Date();
    var k7 = utcToKey(addDaysUTC(end, -6));
    var k30 = utcToKey(addDaysUTC(end, -29));
    var tR = 0, tO = 0, mR = 0, mO = 0, l7R = 0, l30R = 0, l30O = 0;
    (sales || []).forEach(function (s) {
      var d = s.date; if (!d) return;
      var t = safeNum(s.total);
      if (d === todayKey) { tR += t; tO++; }
      if (d.substring(0, 7) === monthKey && d <= todayKey) { mR += t; mO++; }
      if (d >= k7 && d <= todayKey) l7R += t;
      if (d >= k30 && d <= todayKey) { l30R += t; l30O++; }
    });
    var sales30 = (sales || []).filter(function (s) { return s.date && s.date >= k30 && s.date <= todayKey; });
    var gp30 = D.grossProfit(sales30, catalog);
    var inv = D.inventoryTurnover(sales, catalog, 30, todayKey);
    var catKeys = Object.keys(catalog || {});
    var totalStock = 0; catKeys.forEach(function (k) { totalStock += catalog[k].stock; });
    return { todayRevenue: tR, todayOrders: tO, monthRevenue: mR, monthOrders: mO,
      last7Revenue: l7R, last30Revenue: l30R, avgOrderValue: l30O ? l30R / l30O : 0,
      grossMargin30: gp30.margin, noCostItems30: gp30.noCostItems,
      stockValueCost: inv.stockValueCost, lowStockCount: inv.lowStock.length,
      totalTitles: catKeys.length, totalStockQty: totalStock };
  };

  D.formatMoney = function (n) {
    n = Math.round(safeNum(n));
    var neg = n < 0; if (neg) n = -n;
    var s = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-NT$' : 'NT$') + s;
  };
  D.formatPercent = function (r) { return (safeNum(r) * 100).toFixed(1) + '%'; };

  D.niceCeil = function (max) {
    if (max <= 0) return 100;
    var exp = Math.floor(Math.log10(max));
    var base = Math.pow(10, exp);
    var frac = max / base;
    if (frac <= 1) return base;
    if (frac <= 2) return 2 * base;
    if (frac <= 5) return 5 * base;
    return 10 * base;
  };

  function setupCanvas(canvas, opts) {
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    var w = Math.max(200, (opts && opts.width) || 600), h = Math.max(120, (opts && opts.height) || 300);
    var dpr = 1;
    try { dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1; } catch(e) {}
    if (canvas.style) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; }
    canvas.width = w * dpr; canvas.height = h * dpr;
    var ctx = canvas.getContext('2d'); if (!ctx) return null;
    if (dpr !== 1) ctx.scale(dpr, dpr);
    return { ctx: ctx, w: w, h: h };
  }

  D.drawLineChart = function (canvas, series, options) {
    options = options || {};
    var s = setupCanvas(canvas, options); if (!s) return [];
    var ctx = s.ctx, W = s.w, H = s.h;
    var pad = { top: 40, right: 20, bottom: 40, left: 60 };
    var cw = W - pad.left - pad.right, ch = H - pad.top - pad.bottom;
    ctx.clearRect(0, 0, W, H);
    if (options.title) { ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#333'; ctx.fillText(options.title, pad.left, 20); }
    if (!series || !series.length || series.every(function (p) { return !p.value; })) {
      ctx.font = '14px sans-serif'; ctx.fillStyle = '#999'; ctx.textAlign = 'center';
      ctx.fillText('尚無資料', W / 2, H / 2); ctx.textAlign = 'start'; return [];
    }
    var maxV = 0, minV = 0;
    series.forEach(function (p) { if (p.value > maxV) maxV = p.value; if (p.value < minV) minV = p.value; });
    var yMax = D.niceCeil(maxV || 1), yMin = minV < 0 ? -D.niceCeil(-minV) : 0; /* PM 修：支援負值 */
    var yRange = yMax - yMin;
    var zeroY = pad.top + ch - ((0 - yMin) / yRange) * ch;
    ctx.strokeStyle = '#e0e0e0'; ctx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gy = pad.top + ch - (g / 4) * ch;
      ctx.beginPath(); ctx.moveTo(pad.left, gy); ctx.lineTo(pad.left + cw, gy); ctx.stroke();
      ctx.font = '11px sans-serif'; ctx.fillStyle = '#666'; ctx.textAlign = 'right';
      var lv = yMin + (yRange * g / 4);
      var label = options.formatValue ? options.formatValue(lv) : (Math.abs(lv) >= 1000 ? (lv / 1000).toFixed(0) + 'k' : String(Math.round(lv)));
      ctx.fillText(label, pad.left - 5, gy + 4);
    }
    ctx.textAlign = 'start';
    var color = options.color || '#2c5f7c';
    var points = []; var step = series.length > 1 ? cw / (series.length - 1) : 0;
    var maxIdx = 0, maxVal = 0;
    series.forEach(function (p, i) {
      var x = series.length > 1 ? pad.left + i * step : pad.left + cw / 2;
      var y = pad.top + ch - ((p.value - yMin) / yRange) * ch;
      points.push({ x: x, y: y, value: p.value, label: p.label || '' });
      if (p.value > maxVal) { maxVal = p.value; maxIdx = i; }
    });
    ctx.beginPath(); ctx.moveTo(points[0].x, zeroY);
    points.forEach(function (p) { ctx.lineTo(p.x, p.y); });
    ctx.lineTo(points[points.length - 1].x, zeroY); ctx.closePath();
    ctx.fillStyle = color + '33'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
    for (var i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
    points.forEach(function (p) {
      ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    });
    if (maxVal > 0) {
      ctx.font = '11px sans-serif'; ctx.fillStyle = '#c0392b'; ctx.textAlign = 'center';
      var ml = options.formatValue ? options.formatValue(maxVal) : String(Math.round(maxVal));
      ctx.fillText(ml, points[maxIdx].x, points[maxIdx].y - 8); ctx.textAlign = 'start';
    }
    var xStep = Math.max(1, Math.floor(series.length / 8));
    ctx.font = '10px sans-serif'; ctx.fillStyle = '#666'; ctx.textAlign = 'center';
    series.forEach(function (p, i) {
      if (i % xStep === 0 || i === series.length - 1) {
        ctx.fillText(p.label || '', points[i].x, H - pad.bottom + 16);
      }
    });
    ctx.textAlign = 'start';
    return points;
  };

  D.drawBarChart = function (canvas, series, options) {
    options = options || {};
    var s = setupCanvas(canvas, options); if (!s) return [];
    var ctx = s.ctx, W = s.w, H = s.h;
    var pad = { top: 40, right: 20, bottom: 40, left: 60 };
    var cw = W - pad.left - pad.right, ch = H - pad.top - pad.bottom;
    ctx.clearRect(0, 0, W, H);
    if (options.title) { ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#333'; ctx.fillText(options.title, pad.left, 20); }
    if (!series || !series.length || series.every(function (p) { return !p.value; })) {
      ctx.font = '14px sans-serif'; ctx.fillStyle = '#999'; ctx.textAlign = 'center';
      ctx.fillText('尚無資料', W / 2, H / 2); ctx.textAlign = 'start'; return [];
    }
    var maxV = 0, minV = 0;
    series.forEach(function (p) { if (p.value > maxV) maxV = p.value; if (p.value < minV) minV = p.value; });
    var yMax = D.niceCeil(maxV || 1), yMin = minV < 0 ? -D.niceCeil(-minV) : 0;
    var range = yMax - yMin;
    var zeroY = pad.top + ch - ((0 - yMin) / range) * ch;
    ctx.strokeStyle = '#bbb'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.left, zeroY); ctx.lineTo(pad.left + cw, zeroY); ctx.stroke();
    var barW = Math.max(2, (cw / series.length) * 0.7);
    var gap = cw / series.length;
    var rects = [];
    var posColor = options.color || '#2e7d6f', negColor = options.negColor || '#c0392b';
    series.forEach(function (p, i) {
      var x = pad.left + i * gap + (gap - barW) / 2;
      var barH = Math.abs(p.value) / range * ch;
      var y = p.value >= 0 ? zeroY - barH : zeroY;
      ctx.fillStyle = p.value >= 0 ? posColor : negColor;
      ctx.fillRect(x, y, barW, barH);
      rects.push({ x: x, y: y, w: barW, h: barH, value: p.value, label: p.label || '' });
    });
    var xStep = Math.max(1, Math.floor(series.length / 8));
    ctx.font = '10px sans-serif'; ctx.fillStyle = '#666'; ctx.textAlign = 'center';
    series.forEach(function (p, i) {
      if (i % xStep === 0 || i === series.length - 1) ctx.fillText(p.label || '', pad.left + i * gap + gap / 2, H - pad.bottom + 16);
    });
    ctx.textAlign = 'start';
    return rects;
  };

  D.drawHBarChart = function (canvas, series, options) {
    options = options || {};
    var s = setupCanvas(canvas, options); if (!s) return [];
    var ctx = s.ctx, W = s.w, H = s.h;
    var pad = { top: 30, right: 80, bottom: 20, left: 120 };
    var cw = W - pad.left - pad.right, ch = H - pad.top - pad.bottom;
    ctx.clearRect(0, 0, W, H);
    if (options.title) { ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#333'; ctx.fillText(options.title, pad.left, 18); }
    if (!series || !series.length) {
      ctx.font = '14px sans-serif'; ctx.fillStyle = '#999'; ctx.textAlign = 'center';
      ctx.fillText('尚無資料', W / 2, H / 2); ctx.textAlign = 'start'; return [];
    }
    var maxV = 0; series.forEach(function (p) { if (p.value > maxV) maxV = p.value; });
    if (maxV === 0) maxV = 1;
    var barH = Math.min(28, ch / series.length * 0.75);
    var gap = ch / series.length;
    var color = options.color || '#2c5f7c';
    var rects = [];
    series.forEach(function (p, i) {
      var y = pad.top + i * gap + (gap - barH) / 2;
      var bw = (p.value / maxV) * cw;
      ctx.fillStyle = color; ctx.fillRect(pad.left, y, bw, barH);
      ctx.font = '11px sans-serif'; ctx.fillStyle = '#333'; ctx.textAlign = 'right';
      var lbl = String(p.label || ''); if (lbl.length > 11) lbl = lbl.substring(0, 10) + '…'; /* PM 修：長書名截斷 */
      ctx.fillText(lbl, pad.left - 5, y + barH / 2 + 4);
      ctx.textAlign = 'left';
      var vl = options.formatValue ? options.formatValue(p.value) : String(Math.round(p.value));
      ctx.fillText(vl, pad.left + bw + 5, y + barH / 2 + 4);
      rects.push({ x: pad.left, y: y, w: bw, h: barH, value: p.value, label: p.label || '' });
    });
    ctx.textAlign = 'start';
    return rects;
  };

  D.buildDashboardData = function (sales, catalog, todayKey, range) {
    range = range || '7d';
    todayKey = validTodayKey(todayKey);
    var days = range === '12m' ? 365 : range === '30d' ? 30 : 7;
    var summary = D.summarize(sales, catalog, todayKey);
    var trendSeries, profitSeries;
    if (range === '12m') {
      var ms = D.monthlySeries(sales, 12, todayKey);
      trendSeries = ms.map(function (m) { return { label: m.month, value: m.revenue }; });
      profitSeries = ms.map(function (m) {
        var mSales = (sales || []).filter(function (s) { return s.date && s.date.substring(0, 7) === m.month; });
        var gp = D.grossProfit(mSales, catalog);
        return { label: m.month, value: gp.profit };
      });
    } else {
      var ds = D.dailySeries(sales, days, todayKey);
      trendSeries = ds.map(function (d) { return { label: d.date, value: d.revenue }; });
      var pbd = D.profitByDay(sales, catalog, days, todayKey);
      profitSeries = pbd.map(function (d) { return { label: d.date, value: d.profit }; });
    }
    var inv = D.inventoryTurnover(sales, catalog, days, todayKey);
    var topSellers = inv.topSellers.map(function (t) { return { label: t.title || t.barcode, value: t.qty }; });
    var fromKey = range === '12m' ? (function () {
      var e = dateToUTC(todayKey); var m = addMonthsUTC(e, -11);
      return utcToKey(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1)));
    })() : utcToKey(addDaysUTC(dateToUTC(todayKey) || new Date(), -(days - 1)));
    var payments = D.paymentBreakdown(sales, fromKey, todayKey);
    return { summary: summary, trendSeries: trendSeries, profitSeries: profitSeries,
      topSellers: topSellers, inventory: inv, payments: payments, range: range, days: days };
  };

  D.renderDashboard = function (container, data, options) {
    options = options || {};
    data = data || {};
    var sales = data.sales || [], catalog = data.catalog || {}, todayKey = validTodayKey(data.todayKey);
    var range = options.range || '7d';
    var bd = D.buildDashboardData(sales, catalog, todayKey, range);
    var sm = bd.summary;
    var el = typeof container === 'string' ? document.getElementById(container) : container;
    if (!el) return bd;
    var html = '<div style="max-width:1100px;margin:0 auto;font-family:sans-serif;padding:12px">';
    html += '<h2 style="margin:0 0 12px">📊 銷售報表儀表板</h2>';
    html += '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:16px">';
    var cards = [
      ['今日營收', D.formatMoney(sm.todayRevenue)], ['今日訂單', sm.todayOrders + ' 筆'],
      ['本月營收', D.formatMoney(sm.monthRevenue)], ['近30天營收', D.formatMoney(sm.last30Revenue)],
      ['平均客單', D.formatMoney(sm.avgOrderValue)], ['近30天毛利率', D.formatPercent(sm.grossMargin30)],
      ['庫存金額(成本)', D.formatMoney(sm.stockValueCost)], ['低庫存', sm.lowStockCount + ' 項']
    ];
    cards.forEach(function (c) {
      html += '<div style="flex:1 1 120px;background:#f8f9fa;border-radius:6px;padding:10px;text-align:center">'
        + '<div style="font-size:12px;color:#666">' + escapeHtml(c[0]) + '</div>'
        + '<div style="font-size:18px;font-weight:bold;color:#2c3e50">' + escapeHtml(c[1]) + '</div></div>';
    });
    html += '</div>';
    if (sm.noCostItems30 > 0) html += '<div style="font-size:12px;color:#b7791f;margin-bottom:8px">⚠️ 近30天有 ' + sm.noCostItems30 + ' 筆品項無成本資料，毛利率已排除該部分</div>';
    html += '<div style="margin-bottom:12px">';
    ['7d','30d','12m'].forEach(function (r) {
      var lbl = r === '7d' ? '近7天' : r === '30d' ? '近30天' : '近12個月';
      var bg = r === range ? '#2c5f7c' : '#e0e0e0'; var fg = r === range ? '#fff' : '#333';
      html += '<button data-range="' + r + '" style="margin-right:6px;padding:4px 12px;border:none;border-radius:4px;background:' + bg + ';color:' + fg + ';cursor:pointer">' + lbl + '</button>';
    });
    html += '</div>';
    html += '<div style="margin-bottom:16px"><canvas class="dash-trend" style="width:100%;max-width:1040px"></canvas></div>';
    html += '<div style="margin-bottom:16px"><canvas class="dash-profit" style="width:100%;max-width:1040px"></canvas></div>';
    html += '<div style="margin-bottom:16px"><canvas class="dash-top" style="width:100%;max-width:1040px"></canvas></div>';
    var inv = bd.inventory;
    html += '<div style="background:#f8f9fa;border-radius:6px;padding:12px;margin-bottom:16px;font-size:13px">';
    html += '<b>庫存周轉摘要</b><br>';
    html += '期間天數：' + inv.periodDays + ' | 售出數量：' + inv.soldQty + ' | 庫存數量：' + inv.stockQty + '<br>';
    html += '周轉率(期間)：' + (inv.turnoverQty != null ? inv.turnoverQty.toFixed(3) : 'N/A')
      + ' | 年化：' + (inv.annualizedTurnover != null ? inv.annualizedTurnover.toFixed(2) : 'N/A')
      + ' | 可售天數：' + (inv.daysOfStock != null ? inv.daysOfStock.toFixed(1) : 'N/A') + '<br>';
    if (inv.slowMovers.length) {
      html += '<br><b>滯銷前5：</b><br>';
      inv.slowMovers.slice(0, 5).forEach(function (s) {
        html += escapeHtml(s.title || s.barcode) + '（庫存 ' + s.stock + '，金額 ' + D.formatMoney(s.stockValueCost) + '）<br>';
      });
    }
    if (inv.lowStock.length) {
      html += '<br><b>低庫存：</b><br>';
      inv.lowStock.slice(0, 10).forEach(function (s) {
        html += escapeHtml(s.title || s.barcode) + '（庫存 ' + s.stock + '，安全 ' + s.safetyStock + '）<br>';
      });
    }
    html += '</div>';
    if (bd.payments.length) {
      html += '<div style="margin-bottom:16px"><b>付款方式</b><table style="width:100%;border-collapse:collapse;font-size:13px">';
      html += '<tr style="background:#eee"><th style="padding:4px 8px;text-align:left">方式</th><th>筆數</th><th>金額</th></tr>';
      bd.payments.forEach(function (p) {
        html += '<tr><td style="padding:4px 8px">' + escapeHtml(p.payment) + '</td><td>' + p.orders + '</td><td>' + D.formatMoney(p.revenue) + '</td></tr>';
      });
      html += '</table></div>';
    }
    html += '</div>';
    el.innerHTML = html;
    var trendCanvas = el.querySelector('.dash-trend');
    if (trendCanvas) {
      var tw = options.width || Math.min(el.offsetWidth || 1040, 1040);
      D.drawLineChart(trendCanvas, bd.trendSeries, { title: '銷售趨勢', width: tw, height: 280, formatValue: D.formatMoney });
    }
    var profitCanvas = el.querySelector('.dash-profit');
    if (profitCanvas) {
      var pw = options.width || Math.min(el.offsetWidth || 1040, 1040);
      D.drawBarChart(profitCanvas, bd.profitSeries, { title: range === '12m' ? '每月毛利' : '每日毛利', width: pw, height: 260, formatValue: D.formatMoney });
    }
    var topCanvas = el.querySelector('.dash-top');
    if (topCanvas) {
      var topw = options.width || Math.min(el.offsetWidth || 1040, 1040);
      D.drawHBarChart(topCanvas, bd.topSellers, { title: '暢銷 Top10', width: topw, height: 300, formatValue: function (v) { return String(Math.round(v)); } });
    }
    var btns = el.querySelectorAll('button[data-range]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () { var o2 = {}; for (var k2 in options) o2[k2] = options[k2]; o2.range = this.getAttribute('data-range'); D.renderDashboard(el, data, o2); };
    }
    return bd;
  };

  D.mount = function (containerOrId, options) {
    options = options || {};
    var el = typeof containerOrId === 'string'
      ? (typeof document !== 'undefined' ? document.getElementById(containerOrId) : null)
      : containerOrId;
    if (!el) return null;
    var storage = options.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!storage) return null;
    var sales = D.parseSales(storage.getItem('twBookPosSalesV1'));
    var catalog = D.parseCatalog(storage.getItem('twBookPosCatalogV1'));
    return D.renderDashboard(el, { sales: sales, catalog: catalog, todayKey: validTodayKey(options.todayKey) }, options);
  };

  D.mountFloatingButton = function () {
    if (typeof document === 'undefined' || !document.body) return;
    if (document.getElementById('tw-dash-fab')) return;
    var btn = document.createElement('button');
    btn.id = 'tw-dash-fab';
    btn.textContent = '📊 報表';
    btn.style.cssText = 'position:fixed;right:min(288px,calc(100vw - 100px));bottom:44px;z-index:9999;padding:8px 14px;border:none;border-radius:6px;background:#2c5f7c;color:#fff;font-size:14px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2)';
    document.body.appendChild(btn);
    var overlay = null;
    btn.onclick = function () {
      if (overlay) { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); overlay = null; btn.textContent = '📊 報表'; return; }
      overlay = document.createElement('div');
      overlay.id = 'tw-dash-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#fff;overflow:auto';
      var closeBtn = document.createElement('button');
      closeBtn.textContent = '✕ 關閉';
      closeBtn.style.cssText = 'position:absolute;top:8px;right:12px;border:none;background:#eee;padding:4px 10px;border-radius:4px;cursor:pointer;z-index:1';
      closeBtn.onclick = function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); overlay = null; btn.textContent = '📊 報表'; };
      overlay.appendChild(closeBtn);
      var content = document.createElement('div'); content.style.paddingTop = '40px';
      overlay.appendChild(content);
      document.body.appendChild(overlay);
      btn.textContent = '✕ 關閉';
      D.mount(content);
    };
  };

  // ===== Node 自測 =====
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) { /* PM 修：require 時不跑自測 */
    var pass = 0, fail = 0;
    function assert(cond, msg) { if (cond) { pass++; } else { fail++; console.error('FAIL:', msg); } }
    function approx(a, b, msg) { assert(Math.abs(a - b) < 0.01, msg + ' (got ' + a + ' expect ' + b + ')'); }

    // parseSales
    assert(D.parseSales('bad json').length === 0, 'parseSales bad json');
    assert(D.parseSales(null).length === 0, 'parseSales null');
    var s1 = D.parseSales([{id:1, time:'2024-01-15T16:30:00Z', total:500, payment:'現金', items:[{barcode:'A',title:'書A',qty:2,unit_price:250,subtotal:500}]}]);
    assert(s1.length === 1, 'parseSales valid');
    assert(s1[0].date === '2024-01-16', 'parseSales date from time (UTC 16:30 -> Taipei next day)');
    var s2 = D.parseSales([{id:2, date:'2024-03-01', total:100}]);
    assert(s2[0].items.length === 0, 'parseSales missing items default []');
    assert(s2[0].date === '2024-03-01', 'parseSales uses date field');

    // parseCatalog
    assert(Object.keys(D.parseCatalog('bad')).length === 0, 'parseCatalog bad');
    var cat = D.parseCatalog({B1:{id:'B1',title:'書B',price:200,cost:100,stock:10,safetyStock:5,type:'book'}});
    assert(cat.B1.cost === 100, 'parseCatalog cost');
    var cat2 = D.parseCatalog({B2:{id:'B2',title:'書C',price:150,stock:5}});
    assert(cat2.B2.cost === null, 'parseCatalog missing cost is null');

    // dateKeyOf
    assert(D.dateKeyOf({date:'2024-06-15'}) === '2024-06-15', 'dateKeyOf from date');
    assert(D.dateKeyOf({time:'2024-01-15T16:30:00Z'}) === '2024-01-16', 'dateKeyOf UTC 16:30 -> Taipei 01-16');
    assert(D.dateKeyOf({}) === null, 'dateKeyOf empty');
    assert(D.dateKeyOf(null) === null, 'dateKeyOf null');

    // dailySeries
    var testSales = [
      {date:'2024-01-15',total:100,orders:1,items:[{qty:2}]},
      {date:'2024-01-16',total:200,orders:1,items:[{qty:1}]},
      {date:'2024-01-17',total:50,orders:1,items:[{qty:3}]}
    ];
    var ds = D.dailySeries(testSales, 5, '2024-01-17');
    assert(ds.length === 5, 'dailySeries length');
    assert(ds[0].date === '2024-01-13', 'dailySeries start date');
    assert(ds[0].revenue === 0, 'dailySeries zero fill');
    assert(ds[2].revenue === 100, 'dailySeries day 15'); /* PM 修測試索引 */
    assert(ds[4].revenue === 50, 'dailySeries last day');
    // cross month
    var ds2 = D.dailySeries([{date:'2024-03-01',total:80,items:[{qty:1}]}], 3, '2024-03-01');
    assert(ds2[0].date === '2024-02-28', 'dailySeries cross month (2024 leap)');
    assert(ds2[2].revenue === 80, 'dailySeries cross month value');

    // monthlySeries
    var ms = D.monthlySeries([{date:'2023-12-15',total:300,items:[{qty:1}]},{date:'2024-01-10',total:200,items:[{qty:2}]}], 3, '2024-01-31');
    assert(ms.length === 3, 'monthlySeries length');
    assert(ms[0].month === '2023-11', 'monthlySeries cross year start');
    assert(ms[0].revenue === 0, 'monthlySeries zero fill');
    assert(ms[1].revenue === 300, 'monthlySeries dec');
    assert(ms[2].revenue === 200, 'monthlySeries jan');

    // grossProfit
    var gpSales = [{date:'2024-01-01',total:450,items:[
      {barcode:'A',qty:2,unit_price:250,subtotal:500},
      {barcode:'X',qty:1,unit_price:100,subtotal:100}
    ]}];
    var gpCat = {A:{cost:100,price:250,stock:5,title:'書A'}, X:{price:100,stock:2,title:'書X'}};
    var gp = D.grossProfit(gpSales, gpCat);
    approx(gp.revenue, 600, 'grossProfit revenue');
    approx(gp.cost, 200, 'grossProfit cost (only A has cost)');
    approx(gp.profit, 300, 'grossProfit profit (known-cost only)'); /* PM 修語意 */
    approx(gp.margin, 300/500, 'grossProfit margin (known-cost only)');
    approx(gp.knownRevenue, 500, 'grossProfit knownRevenue');
    assert(gp.noCostItems === 1, 'grossProfit noCostItems=1 (X has no cost)');
    approx(gp.noCostRevenue, 100, 'grossProfit noCostRevenue');
    approx(gp.totalReceived, 450, 'grossProfit totalReceived (discount)');

    // profitByDay
    var pbd = D.profitByDay(gpSales, gpCat, 1, '2024-01-01');
    assert(pbd.length === 1, 'profitByDay length');
    approx(pbd[0].profit, 300, 'profitByDay profit');

    // inventoryTurnover
    var invSales = [{date:'2024-01-15',total:500,items:[{barcode:'A',qty:5,unit_price:100,subtotal:500}]}];
    var invCat = {A:{title:'書A',price:100,cost:60,stock:20,safetyStock:3},
                  B:{title:'書B',price:200,cost:120,stock:15,safetyStock:2},
                  C:{title:'書C',price:80,cost:null,stock:8,safetyStock:10}};
    var inv = D.inventoryTurnover(invSales, invCat, 30, '2024-01-15');
    assert(inv.soldQty === 5, 'inv soldQty');
    approx(inv.soldRevenue, 500, 'inv soldRevenue');
    assert(inv.stockQty === 43, 'inv stockQty');
    approx(inv.stockValueCost, 20*60+15*120+8*80, 'inv stockValueCost (C uses price)');
    assert(inv.noCostCount === 1, 'inv noCostCount');
    approx(inv.turnoverQty, 5/43, 'inv turnoverQty');
    approx(inv.annualizedTurnover, (5/43)*365/30, 'inv annualized');
    approx(inv.daysOfStock, 43/(5/30), 'inv daysOfStock');
    assert(inv.topSellers[0].barcode === 'A', 'inv topSellers sorted');
    assert(inv.slowMovers.length === 2, 'inv slowMovers (B,C have 0 sold)');
    assert(inv.lowStock.length >= 1, 'inv lowStock (C stock 8 <= safety 10)');
    // stock 0 => null turnover
    var inv2 = D.inventoryTurnover([], {Z:{title:'Z',price:50,cost:30,stock:0,safetyStock:1}}, 7, '2024-01-07');
    assert(inv2.turnoverQty === null, 'inv stock 0 turnover null');
    assert(inv2.daysOfStock === null, 'inv soldQty 0 daysOfStock null');

    // paymentBreakdown
    var paySales = [
      {date:'2024-01-10',total:100,payment:'現金'},
      {date:'2024-01-11',total:200,payment:'刷卡'},
      {date:'2024-01-12',total:50,payment:'現金'},
      {date:'2024-01-13',total:80}
    ];
    var pb = D.paymentBreakdown(paySales, '2024-01-10', '2024-01-13');
    assert(pb[0].payment === '刷卡', 'paymentBreakdown sorted by revenue desc');
    assert(pb[0].revenue === 200, 'paymentBreakdown top revenue');
    var unrec = pb.find(function (p) { return p.payment === '未記錄'; });
    assert(unrec && unrec.revenue === 80, 'paymentBreakdown 未記錄');

    // summarize
    var sumSales = [
      {date:'2024-01-15',total:100,items:[{barcode:'A',qty:1,unit_price:100,subtotal:100}]},
      {date:'2024-01-14',total:200,items:[{barcode:'A',qty:2,unit_price:100,subtotal:200}]},
      {date:'2024-01-01',total:300,items:[{barcode:'B',qty:1,unit_price:300,subtotal:300}]}
    ];
    var sumCat = {A:{title:'A',price:100,cost:50,stock:10,safetyStock:2},B:{title:'B',price:300,cost:200,stock:5,safetyStock:1}};
    var sm = D.summarize(sumSales, sumCat, '2024-01-15');
    assert(sm.todayRevenue === 100, 'summarize todayRevenue');
    assert(sm.todayOrders === 1, 'summarize todayOrders');
    assert(sm.monthRevenue === 600, 'summarize monthRevenue');
    assert(sm.monthOrders === 3, 'summarize monthOrders');
    assert(sm.last7Revenue === 300, 'summarize last7Revenue');
    assert(sm.last30Revenue === 600, 'summarize last30Revenue');
    approx(sm.avgOrderValue, 200, 'summarize avgOrderValue');
    assert(sm.totalTitles === 2, 'summarize totalTitles');
    assert(sm.totalStockQty === 15, 'summarize totalStockQty');

    // formatMoney
    assert(D.formatMoney(1234567) === 'NT$1,234,567', 'formatMoney positive');
    assert(D.formatMoney(-500) === '-NT$500', 'formatMoney negative');
    assert(D.formatMoney(0) === 'NT$0', 'formatMoney zero');
    assert(D.formatPercent(0.1234) === '12.3%', 'formatPercent');

    // niceCeil
    assert(D.niceCeil(0) === 100, 'niceCeil 0');
    assert(D.niceCeil(3) === 5, 'niceCeil 3');
    assert(D.niceCeil(7) === 10, 'niceCeil 7');
    assert(D.niceCeil(150) === 200, 'niceCeil 150');
    assert(D.niceCeil(4500) === 5000, 'niceCeil 4500');
    assert(D.niceCeil(12000) === 20000, 'niceCeil 12000');

    // Mock canvas for chart tests
    function mockCanvas() {
      var calls = [];
      var ctx = new Proxy({}, {
        get: function (_, prop) {
          if (prop === 'canvas') return { width: 600, height: 300 };
          return function () { calls.push(prop); };
        },
        set: function () { return true; }
      });
      return {
        style: {}, width: 600, height: 300,
        getContext: function () { return ctx; },
        _calls: calls
      };
    }

    // drawLineChart
    var lc = mockCanvas();
    var lpts = D.drawLineChart(lc, [{label:'01',value:100},{label:'02',value:200},{label:'03',value:150}], {width:600,height:300});
    assert(lpts.length === 3, 'drawLineChart points count');
    assert(lc._calls.indexOf('beginPath') >= 0, 'drawLineChart calls beginPath');
    assert(lc._calls.indexOf('lineTo') >= 0, 'drawLineChart calls lineTo');
    var lcEmpty = mockCanvas();
    var lpts2 = D.drawLineChart(lcEmpty, [], {width:400,height:200});
    assert(lpts2.length === 0, 'drawLineChart empty returns []');
    assert(lcEmpty._calls.indexOf('fillText') >= 0, 'drawLineChart empty draws text');

    // drawBarChart
    var bc = mockCanvas();
    var brects = D.drawBarChart(bc, [{label:'A',value:100},{label:'B',value:-50},{label:'C',value:200}], {width:600,height:300});
    assert(brects.length === 3, 'drawBarChart rects count');
    assert(bc._calls.indexOf('fillRect') >= 0, 'drawBarChart calls fillRect');
    // negative bar below zero baseline
    var negBar = brects[1];
    assert(negBar.value === -50, 'drawBarChart negative value');
    var bcEmpty = mockCanvas();
    var brects2 = D.drawBarChart(bcEmpty, [], {width:400,height:200});
    assert(brects2.length === 0, 'drawBarChart empty');

    // drawHBarChart
    var hc = mockCanvas();
    var hrects = D.drawHBarChart(hc, [{label:'書A',value:10},{label:'書B',value:5}], {width:600,height:200});
    assert(hrects.length === 2, 'drawHBarChart rects count');
    assert(hc._calls.indexOf('fillRect') >= 0, 'drawHBarChart calls fillRect');
    var hcEmpty = mockCanvas();
    var hrects2 = D.drawHBarChart(hcEmpty, [], {width:400,height:200});
    assert(hrects2.length === 0, 'drawHBarChart empty');

    // buildDashboardData (pure, no DOM)
    var bdd = D.buildDashboardData(sumSales, sumCat, '2024-01-15', '7d');
    assert(bdd.summary.todayRevenue === 100, 'buildDashboardData summary');
    assert(bdd.trendSeries.length === 7, 'buildDashboardData trend 7d');
    assert(bdd.profitSeries.length === 7, 'buildDashboardData profit 7d');
    assert(bdd.topSellers.length > 0, 'buildDashboardData topSellers');
    assert(bdd.inventory.periodDays === 7, 'buildDashboardData inv period');
    var bdd12 = D.buildDashboardData(sumSales, sumCat, '2024-01-15', '12m');
    assert(bdd12.trendSeries.length === 12, 'buildDashboardData 12m trend');

    // 唯讀保證 + 書名跳脫（PM 修：原測試在 Node 因 localStorage 未定義崩潰且未真驗證）
    var writes = 0;
    var fakeStorage = { getItem: function (k) {
        if (k === 'twBookPosSalesV1') return JSON.stringify([{date:'2024-01-15',total:100,payment:'現金',items:[{barcode:'A',qty:1,unit_price:100,subtotal:100}]}]);
        if (k === 'twBookPosCatalogV1') return JSON.stringify({A:{title:'<script>alert(1)</'+'script>',price:100,cost:50,stock:1,safetyStock:5}});
        return null;
      }, setItem: function () { writes++; }, removeItem: function () { writes++; } };
    var fakeEl = { innerHTML: '', offsetWidth: 800,
      querySelector: function () { return null; }, querySelectorAll: function () { return []; } };
    var mountResult = D.mount(fakeEl, { storage: fakeStorage, todayKey: '2024-01-15' });
    assert(!!mountResult && mountResult.summary.todayRevenue === 100, 'mount with injected storage');
    assert(writes === 0, 'read-only: no storage writes');
    assert(fakeEl.innerHTML.indexOf('<script>alert') === -1 && fakeEl.innerHTML.indexOf('&lt;script&gt;') >= 0, 'title escaped in HTML');

    if (fail === 0) {
      console.log('ALL PASS (' + pass + ')');
    } else {
      console.log('SELF-TEST FAILED: ' + fail + ' failures, ' + pass + ' passed');
      process.exit(1);
    }
  }

  return D;
}));
