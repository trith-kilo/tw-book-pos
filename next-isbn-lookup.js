'use strict';
/* next-isbn-lookup.js 知識達 ISBN 自動帶書目
   軍師邊界：先查本機（24 本預設＋已建檔 catalog），再查公開 API（OpenLibrary → Google Books），
   每個請求逾時 3 秒停（timeoutMs 可調），查無留空人工填，永不覆蓋既有售價/庫存，
   缺欄 100% 留空不編造。
   回傳永遠不含 stock / salePrice 欄位；listPrice 僅供參考，標 priceIsReference:true，
   是否採用為售價由人工/既有流程決定，本模組不寫入任何資料。
   977 雜誌條碼不查書目 API（期數人工填）。471 商品條碼非 ISBN，回無效。
   誠實限制：台灣書在 OpenLibrary / Google Books 涵蓋率有限，查無是常態、非錯誤；
   OpenLibrary edition 端點的 authors 通常只有 key 沒有姓名，本模組不另發請求猜名，作者留空。 */

function isbnClean(input) {
  if (input == null) return '';
  return String(input).replace(/[-\s]/g, '').toUpperCase();
}
/* EAN-13 檢查碼：奇數位（1-indexed）權重 1、偶數位權重 3，總和 %10 應為 0 */
function ean13Valid(s) {
  if (!/^\d{13}$/.test(s)) return false;
  var sum = 0;
  for (var i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
  return sum % 10 === 0;
}
function ean13CheckDigit(s12) {
  var sum = 0;
  for (var i = 0; i < 12; i++) sum += Number(s12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}
/* ISBN-10 檢查：權重 10..1（含 X=10）總和 %11 應為 0 */
function isbn10Valid(s) {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  var sum = 0;
  for (var i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i]));
  return sum % 11 === 0;
}
/* normalizeIsbn(input)
   - 有效書籍 ISBN-13（978/979）→ 回 ISBN-13 字串
   - ISBN-10 → 轉 978 開頭 ISBN-13 字串
   - 977 雜誌 → 回 { type:'magazine', isbn }（標示不查書目 API）
   - 檢查碼錯誤 / 非 ISBN（如 471 商品條碼）/ 格式不對 → null */
function normalizeIsbn(input) {
  var s = isbnClean(input);
  if (/^\d{13}$/.test(s)) {
    if (!ean13Valid(s)) return null;
    if (s.slice(0, 3) === '977') return { type: 'magazine', isbn: s };
    if (s.slice(0, 3) === '978' || s.slice(0, 3) === '979') return s;
    return null;
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    if (!isbn10Valid(s)) return null;
    var base = '978' + s.slice(0, 9);
    return base + ean13CheckDigit(base);
  }
  return null;
}
function emptyBook(isbn) {
  return { isbn: isbn || '', title: '', author: '', publisher: '', pubDate: '', listPrice: null };
}
function strOrEmpty(v) { return (typeof v === 'string' && v.trim()) ? v.trim() : ''; }
function priceOrNull(v) {
  var n = Number(v);
  return (v != null && v !== '' && isFinite(n) && n >= 0) ? n : null;
}
/* lookupLocal(isbn, localBooks)
   localBooks 元素 {isbn/barcode,title,author,publisher,publication_date/list_price,...}
   命中回 {source:'local', isbn, book:{isbn,title,author,publisher,pubDate,listPrice}, priceIsReference:true}
   未命中 / ISBN 無效 / 雜誌 → null。只帶 list_price 定價供參考，discount_price/stock 一律不帶出。 */
function lookupLocal(isbn, localBooks) {
  var norm = normalizeIsbn(isbn);
  if (typeof norm !== 'string' || !Array.isArray(localBooks)) return null;
  for (var i = 0; i < localBooks.length; i++) {
    var b = localBooks[i];
    if (!b) continue;
    var cand = normalizeIsbn(b.isbn != null ? b.isbn : b.barcode);
    if (cand !== norm) continue;
    return {
      source: 'local',
      isbn: norm,
      priceIsReference: true,
      book: {
        isbn: norm,
        title: strOrEmpty(b.title),
        author: strOrEmpty(b.author),
        publisher: strOrEmpty(b.publisher),
        pubDate: strOrEmpty(b.publication_date || b.pubDate || b.publish_date || b.publishedDate),
        listPrice: priceOrNull(b.list_price != null ? b.list_price : b.listPrice)
      }
    };
  }
  return null;
}
/* parseOpenLibrary(json, isbn)：OpenLibrary /isbn/{isbn}.json 形狀
   {title, authors:[{key}|{name}], publishers:[...], publish_date}
   無書名（查無/形狀不對）回 null；缺欄給 '' / null，不編造。
   authors 只有 key 時作者留空（不另發請求、不猜名）。 */
function parseOpenLibrary(json, isbn) {
  if (!json || typeof json !== 'object') return null;
  var title = strOrEmpty(json.title);
  if (!title) return null;
  var author = '';
  if (Array.isArray(json.authors)) {
    author = json.authors.map(function (a) {
      return a && typeof a === 'object' ? strOrEmpty(a.name) : '';
    }).filter(Boolean).join(', ');
  }
  var publisher = '';
  if (Array.isArray(json.publishers) && json.publishers.length) {
    publisher = strOrEmpty(typeof json.publishers[0] === 'string'
      ? json.publishers[0] : (json.publishers[0] && json.publishers[0].name));
  }
  return {
    isbn: typeof isbn === 'string' ? isbn : '',
    title: title,
    author: author,
    publisher: publisher,
    pubDate: strOrEmpty(json.publish_date),
    listPrice: null // OpenLibrary edition 無定價，不編造
  };
}
/* parseGoogleBooks(json, isbn)：Google Books volumes 形狀
   {items:[{volumeInfo:{title,authors:[],publisher,publishedDate}, saleInfo:{listPrice:{amount}}}]}
   無 items / 無書名回 null；缺欄給 '' / null，不編造。listPrice 僅供參考。 */
function parseGoogleBooks(json, isbn) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.items) || !json.items.length) return null;
  var item = json.items[0] || {};
  var v = item.volumeInfo || {};
  var title = strOrEmpty(v.title);
  if (!title) return null;
  var listPrice = null;
  if (item.saleInfo && item.saleInfo.listPrice) listPrice = priceOrNull(item.saleInfo.listPrice.amount);
  return {
    isbn: typeof isbn === 'string' ? isbn : '',
    title: title,
    author: Array.isArray(v.authors) ? v.authors.map(strOrEmpty).filter(Boolean).join(', ') : '',
    publisher: strOrEmpty(v.publisher),
    pubDate: strOrEmpty(v.publishedDate),
    listPrice: listPrice
  };
}
/* 單一請求逾時：AbortController 中斷 + Promise.race 保底（fetchImpl 不理 signal 也停得下來） */
function fetchJsonWithTimeout(fetchImpl, url, timeoutMs) {
  var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = null;
  var timeout = new Promise(function (_, reject) {
    timer = setTimeout(function () {
      if (controller) { try { controller.abort(); } catch (e) { /* ignore */ } }
      reject(new Error('timeout'));
    }, timeoutMs);
  });
  var req = Promise.resolve()
    .then(function () { return fetchImpl(url, controller ? { signal: controller.signal } : undefined); })
    .then(function (res) {
      if (!res || res.ok === false || (typeof res.status === 'number' && res.status >= 400)) {
        throw new Error('http ' + (res && res.status));
      }
      return res.json();
    });
  req.catch(function () { /* race 落敗時避免 unhandled rejection */ });
  return Promise.race([req, timeout]).then(function (json) {
    clearTimeout(timer);
    return json;
  }, function (err) {
    clearTimeout(timer);
    throw err;
  });
}
/* lookup(isbn, {localBooks, fetchImpl, timeoutMs=3000})
   順序：本機命中直接回（不連網）→ OpenLibrary → Google Books → 全失敗回 none 留空。
   timeoutMs 為每個請求各自的逾時（預設 3000ms，兩源最壞約 6 秒）。
   回傳形狀：{source:'local'|'openlibrary'|'google-books'|'none', isbn, type?, book, priceIsReference:true, note?}
   永遠不含 stock / salePrice。 */
async function lookup(isbn, opts) {
  opts = opts || {};
  var timeoutMs = (typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0) ? opts.timeoutMs : 3000;
  var norm = normalizeIsbn(isbn);
  if (norm && typeof norm === 'object' && norm.type === 'magazine') {
    return { source: 'none', type: 'magazine', isbn: norm.isbn, priceIsReference: true,
      book: emptyBook(norm.isbn), note: '雜誌條碼（977），不查書目，請人工填寫期數' };
  }
  if (typeof norm !== 'string') {
    return { source: 'none', isbn: null, priceIsReference: true,
      book: emptyBook(''), note: '查無，請人工填寫' };
  }
  var local = lookupLocal(norm, opts.localBooks);
  if (local) return local;
  var fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (fetchImpl) {
    var sources = [
      { source: 'openlibrary', url: 'https://openlibrary.org/isbn/' + norm + '.json', parse: parseOpenLibrary },
      { source: 'google-books', url: 'https://www.googleapis.com/books/v1/volumes?q=isbn:' + norm, parse: parseGoogleBooks }
    ];
    for (var i = 0; i < sources.length; i++) {
      try {
        var json = await fetchJsonWithTimeout(fetchImpl, sources[i].url, timeoutMs);
        var book = sources[i].parse(json, norm);
        if (book && book.title) {
          return { source: sources[i].source, isbn: norm, priceIsReference: true, book: book };
        }
      } catch (e) { /* 逾時/404/網路錯誤 → 試下一源，全失敗留空 */ }
    }
  }
  return { source: 'none', isbn: norm, priceIsReference: true,
    book: emptyBook(norm), note: '查無，請人工填寫' };
}

var NextIsbnLookup = {
  normalizeIsbn: normalizeIsbn,
  lookupLocal: lookupLocal,
  parseOpenLibrary: parseOpenLibrary,
  parseGoogleBooks: parseGoogleBooks,
  lookup: lookup
};
if (typeof module !== 'undefined' && module.exports) module.exports = NextIsbnLookup;
if (typeof window !== 'undefined') window.NextIsbnLookup = NextIsbnLookup;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  (async function selfTest() {
    // normalize：有效 / 連字號空格 / 壞檢查碼 / ISBN-10 轉 13（含 X）/ 雜誌 / 垃圾
    assert.strictEqual(normalizeIsbn('9786269316106'), '9786269316106');
    assert.strictEqual(normalizeIsbn('978-626-931610-6'), '9786269316106');
    assert.strictEqual(normalizeIsbn(' 9786269316106 '), '9786269316106');
    assert.strictEqual(normalizeIsbn('9786269316107'), null); // 壞檢查碼
    assert.strictEqual(normalizeIsbn('0-306-40615-2'), '9780306406157'); // ISBN-10 → 13
    assert.strictEqual(normalizeIsbn('080442957X'), '9780804429573'); // ISBN-10 含 X
    assert.strictEqual(normalizeIsbn('0306406153'), null); // ISBN-10 壞檢查碼
    assert.deepStrictEqual(normalizeIsbn('9771234567003'), { type: 'magazine', isbn: '9771234567003' });
    assert.strictEqual(normalizeIsbn(''), null);
    assert.strictEqual(normalizeIsbn(null), null);
    assert.strictEqual(normalizeIsbn('hello'), null);

    // lookupLocal：命中（帶 stock/discount_price 也不外洩）/ 未命中 / 本機存 ISBN-10
    var localBooks = [
      { isbn: '9786269316106', title: '土地登記實務學霸筆記書', author: '時旭',
        publisher: '知識達文化', publication_date: '2026-10-08', list_price: 650,
        discount_price: 618, stock: 10 },
      { isbn: '0306406152', title: '舊書', author: '', publisher: '', list_price: null }
    ];
    var hit = lookupLocal('978-626-931610-6', localBooks);
    assert.strictEqual(hit.source, 'local');
    assert.strictEqual(hit.book.title, '土地登記實務學霸筆記書');
    assert.strictEqual(hit.book.author, '時旭');
    assert.strictEqual(hit.book.publisher, '知識達文化');
    assert.strictEqual(hit.book.pubDate, '2026-10-08');
    assert.strictEqual(hit.book.listPrice, 650);
    assert.strictEqual(hit.priceIsReference, true);
    assert.ok(!('stock' in hit.book) && !('salePrice' in hit.book) && !('discount_price' in hit.book));
    assert.strictEqual(lookupLocal('9780306406157', localBooks).book.title, '舊書'); // 10/13 互通
    assert.strictEqual(lookupLocal('9786269316113', localBooks), null); // 未命中
    assert.strictEqual(lookupLocal('9771234567003', localBooks), null); // 雜誌不查
    assert.strictEqual(lookupLocal('9786269316106', null), null);

    // parseOpenLibrary：authors 只有 key → 作者留空不編造；缺欄留空；無書名回 null
    var ol = parseOpenLibrary({ title: 'Some Book', authors: [{ key: '/authors/OL123A' }],
      publishers: ['Acme Press'], publish_date: '2020' }, '9780306406157');
    assert.strictEqual(ol.title, 'Some Book');
    assert.strictEqual(ol.author, '');
    assert.strictEqual(ol.publisher, 'Acme Press');
    assert.strictEqual(ol.pubDate, '2020');
    assert.strictEqual(ol.listPrice, null);
    assert.strictEqual(parseOpenLibrary({ title: 'T', authors: [{ name: 'Ann' }, { name: 'Bob' }] }, 'x').author, 'Ann, Bob');
    assert.deepStrictEqual(parseOpenLibrary({ title: 'Only Title' }, '9780306406157'),
      { isbn: '9780306406157', title: 'Only Title', author: '', publisher: '', pubDate: '', listPrice: null });
    assert.strictEqual(parseOpenLibrary({}, '9780306406157'), null);
    assert.strictEqual(parseOpenLibrary(null, '9780306406157'), null);

    // parseGoogleBooks：完整 / 缺欄留空 / 無 items 回 null
    var gb = parseGoogleBooks({ items: [{ volumeInfo: { title: 'G Book', authors: ['Ann', 'Bob'],
      publisher: 'G Press', publishedDate: '2021-05-01' },
      saleInfo: { listPrice: { amount: 650, currencyCode: 'TWD' } } }] }, '9786269316106');
    assert.strictEqual(gb.title, 'G Book');
    assert.strictEqual(gb.author, 'Ann, Bob');
    assert.strictEqual(gb.publisher, 'G Press');
    assert.strictEqual(gb.pubDate, '2021-05-01');
    assert.strictEqual(gb.listPrice, 650);
    assert.deepStrictEqual(parseGoogleBooks({ items: [{ volumeInfo: { title: 'Only' } }] }, '9786269316106'),
      { isbn: '9786269316106', title: 'Only', author: '', publisher: '', pubDate: '', listPrice: null });
    assert.strictEqual(parseGoogleBooks({ totalItems: 0 }, '9786269316106'), null);
    assert.strictEqual(parseGoogleBooks(null, '9786269316106'), null);

    // lookup 本機命中：零 fetch
    var fetchCount = 0;
    var countingFetch = function () { fetchCount++; return Promise.reject(new Error('should not fetch')); };
    var rLocal = await lookup('9786269316106', { localBooks: localBooks, fetchImpl: countingFetch });
    assert.strictEqual(rLocal.source, 'local');
    assert.strictEqual(fetchCount, 0);

    // lookup 雜誌 / 無效 ISBN：零 fetch
    var rMag = await lookup('9771234567003', { localBooks: localBooks, fetchImpl: countingFetch });
    assert.strictEqual(rMag.source, 'none');
    assert.strictEqual(rMag.type, 'magazine');
    var rBad = await lookup('9786269316107', { localBooks: localBooks, fetchImpl: countingFetch });
    assert.strictEqual(rBad.source, 'none');
    assert.strictEqual(rBad.note, '查無，請人工填寫');
    assert.strictEqual(fetchCount, 0);

    // lookup API 命中：OpenLibrary 404 → Google Books 命中，順序與 URL 正確
    var urls = [];
    var fakeFetch = function (url) {
      urls.push(url);
      if (url.indexOf('openlibrary.org') !== -1) {
        return Promise.resolve({ ok: false, status: 404, json: function () { return Promise.resolve({}); } });
      }
      return Promise.resolve({ ok: true, status: 200, json: function () {
        return Promise.resolve({ items: [{ volumeInfo: { title: 'G Book', authors: ['Ann'] },
          saleInfo: { listPrice: { amount: 500 } } }] });
      } });
    };
    var rApi = await lookup('9786269316113', { localBooks: localBooks, fetchImpl: fakeFetch });
    assert.strictEqual(rApi.source, 'google-books');
    assert.strictEqual(rApi.book.title, 'G Book');
    assert.strictEqual(rApi.book.listPrice, 500);
    assert.strictEqual(rApi.priceIsReference, true);
    assert.ok(!('stock' in rApi.book) && !('salePrice' in rApi.book));
    assert.deepStrictEqual(urls, [
      'https://openlibrary.org/isbn/9786269316113.json',
      'https://www.googleapis.com/books/v1/volumes?q=isbn:9786269316113'
    ]);

    // lookup OpenLibrary 直接命中：只打一源
    var olFetch = function () {
      return Promise.resolve({ ok: true, status: 200, json: function () {
        return Promise.resolve({ title: 'OL Book', publishers: ['P'], publish_date: '2019' });
      } });
    };
    var rOl = await lookup('9786269316113', { localBooks: [], fetchImpl: olFetch });
    assert.strictEqual(rOl.source, 'openlibrary');
    assert.strictEqual(rOl.book.author, ''); // 缺欄留空

    // lookup 逾時（fetch 永不回應、不理 signal）→ none 全空
    var hangFetch = function () { return new Promise(function () { /* never resolves */ }); };
    var rTimeout = await lookup('9786269316113', { localBooks: [], fetchImpl: hangFetch, timeoutMs: 30 });
    assert.strictEqual(rTimeout.source, 'none');
    assert.strictEqual(rTimeout.note, '查無，請人工填寫');
    assert.deepStrictEqual(rTimeout.book,
      { isbn: '9786269316113', title: '', author: '', publisher: '', pubDate: '', listPrice: null });

    // lookup 兩源皆 404 → none 全空
    var notFoundFetch = function () {
      return Promise.resolve({ ok: false, status: 404, json: function () { return Promise.resolve({}); } });
    };
    var rNone = await lookup('9786269316113', { localBooks: [], fetchImpl: notFoundFetch });
    assert.strictEqual(rNone.source, 'none');
    assert.strictEqual(rNone.book.title, '');
    assert.strictEqual(rNone.book.listPrice, null);

    console.log('next-isbn-lookup self-test PASS (normalize/local/parsers/lookup fake-fetch, no real network)');
  })().catch(function (err) { console.error(err); process.exit(1); });
}
