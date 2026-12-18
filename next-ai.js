'use strict';
(function () {
  /**
   * 知識達文化圖書銷售系統 - AI 客服與推薦骨架（本機規則版）
   * 用途：提供商品正規化、銷量統計、推薦、FAQ、庫存查詢與對話路由。
   * 作者：OP獅團 nvidia/nemotron-3.5-super-vl:free（主力 ~z-ai/glm-latest:free 於 2026-12-18 派工回 HTTP 429 upstream rate-limited，依指示改派 super-vl:free；只用 free 模型）
   * 誠實限制：本模組僅為本機關鍵字規則版，非真正 LLM；不承諾任何價格、折扣、最低價或促銷內容；未設定的運費與營業時間一律以門市/系統公告為準。
   */
  var TwBookAI = {};

  function _isArray(v) {
    return Array.isArray(v);
  }

  function _isObject(v) {
    return v !== null && typeof v === 'object' && !_isArray(v);
  }

  function _toStr(v) {
    if (v == null) return '';
    return String(v);
  }

  function _normBarcode(v) {
    if (v == null) return '';
    return _toStr(v).replace(/[\s-]/g, '');
  }

  function _normPrice(v) {
    if (v == null) return 0;
    var n = Number(v);
    return isNaN(n) ? 0 : n;
  }

  function _normStock(v) {
    if (v == null) return 0;
    var n = Number(v);
    if (isNaN(n)) return 0;
    return n < 0 ? 0 : n;
  }

  function _pick(obj) {
    var keys = [];
    for (var i = 1; i < arguments.length; i++) {
      keys.push(arguments[i]);
    }
    for (var k = 0; k < keys.length; k++) {
      if (_isObject(obj) && keys[k] in obj) {
        return obj[keys[k]];
      }
    }
    return undefined;
  }

  TwBookAI.normalizeCatalog = function (catalog) {
    var out = [];
    var list = [];

    if (_isArray(catalog)) {
      list = catalog;
    } else if (_isObject(catalog)) {
      for (var key in catalog) {
        if (Object.prototype.hasOwnProperty.call(catalog, key)) {
          var item = catalog[key];
          if (!_isObject(item)) item = {};
          var copy = {};
          for (var f in item) { if (Object.prototype.hasOwnProperty.call(item, f)) copy[f] = item[f]; }
          if (!copy.barcode && !copy.isbn) copy.barcode = key;
          list.push(copy);
        }
      }
    }

    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!_isObject(raw)) continue;
      var barcode = _normBarcode(_pick(raw, 'barcode', 'isbn'));
      var title = _toStr(_pick(raw, 'title', 'name') || '');
      var category = _toStr(_pick(raw, 'category', 'series') || '');
      var price = _normPrice(_pick(raw, 'price'));
      var stock = _normStock(_pick(raw, 'stock'));

      out.push({
        barcode: barcode,
        title: title,
        category: category,
        price: price,
        stock: stock
      });
    }
    return out;
  };

  TwBookAI.salesCountByBarcode = function (sales) {
    var counts = {};
    if (!_isArray(sales)) return counts;

    for (var i = 0; i < sales.length; i++) {
      var s = sales[i];
      if (!_isObject(s)) continue;

      var items = s.items;
      if (_isArray(items)) {
        for (var j = 0; j < items.length; j++) {
          var it = items[j];
          if (!_isObject(it)) continue;
          var bc = _normBarcode(it.barcode || it.isbn);
          if (!bc) continue;
          var qty = it.qty == null ? 1 : Number(it.qty);
          if (isNaN(qty) || qty < 1) qty = 1;
          counts[bc] = (counts[bc] || 0) + qty;
        }
      } else {
        var bc = _normBarcode(s.barcode || s.isbn);
        if (!bc) continue;
        var qty = s.qty == null ? 1 : Number(s.qty);
        if (isNaN(qty) || qty < 1) qty = 1;
        counts[bc] = (counts[bc] || 0) + qty;
      }
    }
    return counts;
  };

  TwBookAI.recommend = function (opts) {
    opts = opts || {};
    var catalog = (_isArray(opts.catalog) || _isObject(opts.catalog)) ? opts.catalog : [];
    var sales = _isArray(opts.sales) ? opts.sales : [];
    var category = opts.category ? _toStr(opts.category) : '';
    var exclude = _isArray(opts.exclude) ? opts.exclude : [];
    var limit = opts.limit == null ? 5 : Number(opts.limit);
    if (isNaN(limit) || limit < 1) limit = 5;

    var excludeSet = {};
    for (var e = 0; e < exclude.length; e++) {
      excludeSet[_normBarcode(exclude[e])] = true;
    }

    var counts = TwBookAI.salesCountByBarcode(sales);
    var norm = TwBookAI.normalizeCatalog(catalog);

    var candidates = [];
    for (var i = 0; i < norm.length; i++) {
      var p = norm[i];
      if (p.stock <= 0) continue;
      if (excludeSet[p.barcode]) continue;
      if (category && p.category !== category) continue;

      var sold = counts[p.barcode] || 0;
      var reason = '';
      if (sold > 0) {
        reason = '暢銷：已售 ' + sold + ' 本';
      } else {
        reason = category ? '同分類推薦' : '新品/分類推薦';
      }

      candidates.push({
        barcode: p.barcode,
        title: p.title,
        category: p.category,
        stock: p.stock,
        sold: sold,
        reason: reason
      });
    }

    candidates.sort(function (a, b) {
      if (b.sold !== a.sold) return b.sold - a.sold;
      return b.stock - a.stock;
    });

    if (limit >= candidates.length) return candidates;
    return candidates.slice(0, limit);
  };

  var DEFAULT_FAQ = {
    shipping: '運費依結帳頁或門市公告為準，本系統不承諾固定金額。',
    returns: '退換貨依門市與系統公告為準，瑕疵商品請保留發票與包裝，洽門市協助。',
    preorder: '可登記客訂/預訂，書籍到貨後會以系統通知或門市聯絡方式告知。',
    invoice: '可開立發票，統一編號請於結帳時提供，電子載具依結帳頁說明為準。',
    hours: '營業時間請以門市公告或系統頁面為準，本系統不提供固定開關時間。'
  };

  var FAQ_KEYWORDS = [
    { topic: 'shipping', keywords: ['運費', '郵資', '寄送', '宅配'] },
    { topic: 'returns', keywords: ['退貨', '換貨', '退換', '瑕疵'] },
    { topic: 'preorder', keywords: ['客訂', '預訂', '訂書', '缺書'] },
    { topic: 'invoice', keywords: ['發票', '統編', '統一編號', '載具'] },
    { topic: 'hours', keywords: ['營業時間', '幾點開', '幾點關', '公休'] }
  ];

  TwBookAI.answerFaq = function (question, settings) {
    var q = _toStr(question);
    var s = _isObject(settings) ? settings : {};
    var faq = _isObject(s.faq) ? s.faq : {};

    var matchedTopic = null;
    for (var i = 0; i < FAQ_KEYWORDS.length; i++) {
      var entry = FAQ_KEYWORDS[i];
      for (var j = 0; j < entry.keywords.length; j++) {
        if (q.indexOf(entry.keywords[j]) !== -1) {
          matchedTopic = entry.topic;
          break;
        }
      }
      if (matchedTopic) break;
    }

    if (!matchedTopic) return null;

    var reply = '';
    if (faq[matchedTopic]) {
      reply = _toStr(faq[matchedTopic]);
    } else {
      switch (matchedTopic) {
        case 'shipping':
          var fee = s.shippingFee;
          var threshold = s.freeShippingThreshold;
          if (fee != null || threshold != null) {
            reply = '運費資訊：';
            if (fee != null) reply += '運費 ' + _toStr(fee) + '；';
            if (threshold != null) reply += '滿 ' + _toStr(threshold) + ' 免運；';
            reply += '最終以結帳頁或門市公告為準。';
          } else {
            reply = DEFAULT_FAQ.shipping;
          }
          break;
        case 'returns':
          reply = DEFAULT_FAQ.returns;
          break;
        case 'preorder':
          reply = DEFAULT_FAQ.preorder;
          break;
        case 'invoice':
          reply = DEFAULT_FAQ.invoice;
          break;
        case 'hours':
          var hours = s.businessHours;
          var holidays = s.holidays;
          if (hours || holidays) {
            reply = '營業時間：';
            if (hours) reply += _toStr(hours) + '；';
            if (holidays) reply += '公休：' + _toStr(holidays) + '；';
            reply += '最終以門市公告為準。';
          } else {
            reply = DEFAULT_FAQ.hours;
          }
          break;
      }
    }

    return { topic: matchedTopic, reply: reply };
  };

  TwBookAI.lookupStock = function (query, catalog) {
    var q = _toStr(query).trim().replace(/有貨嗎|有貨|庫存多少|庫存|嗎|[？?。\s]/g, '');
    var norm = TwBookAI.normalizeCatalog(catalog);
    var matches = [];
    var qBarcode = _normBarcode(q);
    var qLower = q.toLowerCase();

    for (var i = 0; i < norm.length; i++) {
      var p = norm[i];
      var hit = false;
      if (qBarcode && p.barcode && qBarcode === p.barcode) {
        hit = true;
      } else if (qLower && (p.title.toLowerCase().indexOf(qLower) !== -1 || (p.title.length >= 2 && qLower.indexOf(p.title.toLowerCase()) !== -1))) {
        hit = true;
      }
      if (hit) {
        matches.push({
          barcode: p.barcode,
          title: p.title,
          category: p.category,
          stock: p.stock,
          price: p.price
        });
      }
    }

    var reply = '';
    if (matches.length === 0) {
      reply = '查無此書，可協助您登記客訂，到貨後會通知您。';
    } else {
      var parts = [];
      for (var k = 0; k < matches.length; k++) {
        var m = matches[k];
        var stockText = m.stock > 0 ? '有貨（庫存 ' + m.stock + ' 本）' : '缺貨';
        var priceText = m.price != null ? '，售價 ' + m.price + ' 元（以門市/系統為準）' : '';
        parts.push(m.title + '（' + m.barcode + '）：' + stockText + priceText);
      }
      reply = '查詢結果：' + parts.join('； ') + '。';
    }

    return { found: matches.length > 0, matches: matches, reply: reply };
  };

  function _findCategoryInMessage(message, catalog) {
    var norm = TwBookAI.normalizeCatalog(catalog);
    var cats = [];
    for (var i = 0; i < norm.length; i++) {
      var c = norm[i].category;
      if (c && cats.indexOf(c) === -1) cats.push(c);
    }
    cats.sort(function (a, b) { return b.length - a.length; });
    for (var j = 0; j < cats.length; j++) {
      if (message.indexOf(cats[j]) !== -1) return cats[j];
    }
    return null;
  }

  TwBookAI.reply = function (message, context) {
    var msg = _toStr(message);
    var ctx = _isObject(context) ? context : {};
    var catalog = (_isArray(ctx.catalog) || _isObject(ctx.catalog)) ? ctx.catalog : [];
    var sales = _isArray(ctx.sales) ? ctx.sales : [];
    var settings = _isObject(ctx.settings) ? ctx.settings : {};

    var lower = msg.toLowerCase();
    var priceWords = ['折扣', '便宜', '優惠', '打折', '特價'];
    for (var i = 0; i < priceWords.length; i++) {
      if (lower.indexOf(priceWords[i]) !== -1) {
        return {
          type: 'price',
          text: '本系統不承諾任何折扣、優惠或最低價，售價與促銷以門市/系統當期公告為準。'
        };
      }
    }

    var faq = TwBookAI.answerFaq(msg, settings);
    if (faq) {
      return { type: 'faq', text: faq.reply };
    }

    var recommendWords = ['推薦', '暢銷', '熱門', '有什麼書', '買什麼'];
    var isRecommend = false;
    for (var k = 0; k < recommendWords.length; k++) {
      if (msg.indexOf(recommendWords[k]) !== -1) {
        isRecommend = true;
        break;
      }
    }

    if (isRecommend) {
      var cat = _findCategoryInMessage(msg, catalog);
      var items = TwBookAI.recommend({ catalog: catalog, sales: sales, category: cat, limit: 5 });
      var text = '';
      if (items.length === 0) {
        text = '目前沒有符合條件的可供推薦書籍。';
      } else {
        var names = [];
        for (var m = 0; m < items.length; m++) {
          names.push(items[m].title);
        }
        text = cat ? ('' + cat + '推薦：' + names.join('、') + '。') : ('推薦書籍：' + names.join('、') + '。');
      }
      return { type: 'recommend', text: text, items: items };
    }

    var stock = TwBookAI.lookupStock(msg, catalog);
    if (stock.found) {
      return { type: 'stock', text: stock.reply, items: stock.matches };
    }

    return {
      type: 'fallback',
      text: '您可以詢問運費、退換貨、客訂預訂、發票、營業時間，或直接查書/詢問推薦。'
    };
  };

  if (typeof window !== 'undefined') {
    window.TwBookAI = TwBookAI;
  }

  if (typeof require !== 'undefined' && typeof module !== 'undefined') {
    module.exports = TwBookAI;
  }

  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    var assert = require('assert');

    var catalog = [
      { barcode: '1001', title: '學霸筆記書-數學', category: '學霸筆記書', price: 200, stock: 10 },
      { barcode: '1002', title: '學霸筆記書-英文', category: '學霸筆記書', price: 180, stock: 0 },
      { barcode: '1003', title: '狂作題本-國文', category: '狂作題本', price: 150, stock: 20 },
      { barcode: '1004', title: '狂作題本-數學', category: '狂作題本', price: 160, stock: 5 },
      { barcode: '1005', title: '狂作題本-英文', category: '狂作題本', price: 170, stock: 5 }
    ];

    var sales = [
      { items: [{ barcode: '1001', qty: 3 }, { barcode: '1003', qty: 5 }], date: '2024-01-01' },
      { barcode: '1001', qty: 2 },
      { barcode: '1004', qty: 1 }
    ];

    // normalizeCatalog
    var norm = TwBookAI.normalizeCatalog(catalog);
    assert.strictEqual(norm.length, 5);
    assert.strictEqual(norm[1].stock, 0);

    // salesCountByBarcode
    var counts = TwBookAI.salesCountByBarcode(sales);
    assert.strictEqual(counts['1001'], 5);
    assert.strictEqual(counts['1003'], 5);
    assert.strictEqual(counts['1004'], 1);

    // recommend 排除缺貨與排序
    var rec = TwBookAI.recommend({ catalog: catalog, sales: sales });
    assert.strictEqual(rec.length, 4);
    var barcodes = rec.map(function (x) { return x.barcode; });
    assert.strictEqual(barcodes.indexOf('1002'), -1, '缺貨不應推薦');
    assert.strictEqual(rec[0].barcode, '1003', '同銷量庫存多者優先');
    assert.strictEqual(rec[0].reason, '暢銷：已售 5 本');
    assert.strictEqual(rec[rec.length - 1].reason.indexOf('新品/分類推薦') !== -1 || rec[rec.length - 1].reason.indexOf('同分類推薦') !== -1, true);

    // category 篩選
    var recCat = TwBookAI.recommend({ catalog: catalog, sales: sales, category: '狂作題本' });
    for (var i = 0; i < recCat.length; i++) {
      assert.strictEqual(recCat[i].category, '狂作題本');
    }

    // exclude
    var recEx = TwBookAI.recommend({ catalog: catalog, sales: sales, exclude: ['1001'] });
    assert.strictEqual(recEx.map(function (x) { return x.barcode; }).indexOf('1001'), -1);

    // FAQ 五個主題
    var topics = ['shipping', 'returns', 'preorder', 'invoice', 'hours'];
    var keywords = ['運費', '退貨', '客訂', '發票', '營業時間'];
    for (var t = 0; t < topics.length; t++) {
      var r = TwBookAI.answerFaq(keywords[t], {});
      assert.strictEqual(r.topic, topics[t]);
      assert.strictEqual(typeof r.reply, 'string');
      assert.strictEqual(r.reply.indexOf('折扣'), -1);
    }

    // 自訂 settings 生效
    var custom = TwBookAI.answerFaq('運費', { faq: { shipping: '自訂運費說明' } });
    assert.strictEqual(custom.reply, '自訂運費說明');

    var hoursCustom = TwBookAI.answerFaq('營業時間', { businessHours: '09:00-18:00' });
    assert.strictEqual(hoursCustom.reply.indexOf('09:00-18:00') !== -1, true);

    // lookupStock 書名
    var found = TwBookAI.lookupStock('學霸筆記書', catalog);
    assert.strictEqual(found.found, true);
    assert.strictEqual(found.reply.indexOf('以門市/系統為準') !== -1, true);

    // lookupStock ISBN
    var isbn = TwBookAI.lookupStock('1003', catalog);
    assert.strictEqual(isbn.found, true);
    assert.strictEqual(isbn.matches[0].title, '狂作題本-國文');

    // lookupStock 查無
    var none = TwBookAI.lookupStock('不存在的書', catalog);
    assert.strictEqual(none.found, false);
    assert.strictEqual(none.reply.indexOf('查無此書') !== -1, true);

    // reply 折扣不承諾
    var priceReply = TwBookAI.reply('有沒有折扣？', { catalog: catalog, sales: sales });
    assert.strictEqual(priceReply.type, 'price');
    assert.strictEqual(priceReply.text.indexOf('不承諾') !== -1, true);

    // reply 推薦
    var recReply = TwBookAI.reply('推薦暢銷書', { catalog: catalog, sales: sales });
    assert.strictEqual(recReply.type, 'recommend');
    assert.strictEqual(Array.isArray(recReply.items), true);

    // reply fallback
    var fb = TwBookAI.reply('你好，這是測試', { catalog: catalog, sales: sales });
    assert.strictEqual(fb.type, 'fallback');

    console.log('next-ai self-test PASS');
  }
})();