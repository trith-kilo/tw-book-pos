'use strict';
/* next11-isbn-ui.js 知識達 NEXT11：admin 新增書籍 ISBN「自動帶入」UI
   草稿來源：🐧QQ團 deepseek-v4.1-flash（free，credit=0）產草稿要點
   （mount 回 destroy、重複 mount 先拆舊 UI、buildLocalBooks 物件轉 array、
   lookup 未載入提示）；回覆於 256 tokens 截斷、非完整 code，
   完整實作與 self-test 由 PM（三多利）組裝驗證。
   依賴 NEXT10 next-isbn-lookup.js 全域 NextIsbnLookup.lookup(isbn,{localBooks})
   （本機優先、查無留空、永不回 stock/salePrice、listPrice 僅供參考）。
   軍師條件：空態/錯誤態/逾時都要有提示，且帶入後可手改。
   鐵律：只填空欄位（書名/作者/出版社/定價/封面URL），
   絕不覆蓋售價(abPrice)/庫存(abStock)/成本(abCost)/分類與任何已填欄位；
   即使查詢結果夾帶 salePrice/stock/cost 也一律丟棄（防禦性）。
   封面只接受 http(s) URL，data: 內嵌圖不塞進 URL 欄位、javascript: 一律拒。
   整合（本檔不改 admin.html，由整合者接線，lookup 須先載入）：
     <script src="next-isbn-lookup.js"></script>
     <script src="next11-isbn-ui.js"></script>
     <script>Next11IsbnUI.mount({ storage: localStorage, document: document,
       demoProducts: function () { return demoProducts; } });</script>
   已建檔兜底（修 hint 與自動帶入矛盾）：預設 24 本只在 admin 的
   demoProducts 合併層（defaultProducts＋localStorage 合併結果），未必在
   localStorage twBookPosCatalogV1；hint 查 demoProducts 顯示「已建檔」，
   自動帶入若只查 localStorage 會查無、未帶書名。故查詢時合併兩層：
   localStorage 優先、同 ISBN 以 localStorage 欄位為準（空欄才由兜底補），
   demoProducts 僅唯讀兜底，絕不寫回、絕不帶出/覆蓋售價/庫存/成本。
   mount opts 支援 localBooks（陣列或回傳陣列/物件的函數）與
   demoProducts（物件 map，亦接受函數以取得最新參照，因 admin 會重賦值）；
   兩者皆未提供時，嘗試讀全域 demoProducts（admin 現行 mount 未傳 opts
   也能兜底）；傳 demoProducts:false 可停用兜底。命中本機已建檔時訊息
   明確顯示「已建檔：書名」且只填空欄，不再出現查無的矛盾訊息。
   誠實限制：台灣書公開 API 涵蓋率有限，查無是常態；本機 catalog 若只有
   售價(price)沒有定價(listPrice)，定價留空、不拿售價冒充定價參考；
   預設 24 本封面為 data: 內嵌圖，不塞進封面URL欄（只接受 http(s)）。 */

var CATALOG_KEY = 'twBookPosCatalogV1';
var FIELD_IDS = {
  isbn: 'abIsbn', title: 'abTitle', author: 'abAuthor', publisher: 'abPublisher',
  category: 'abCategory', listPrice: 'abListPrice', price: 'abPrice',
  cost: 'abCost', stock: 'abStock', coverUrl: 'abCoverUrl', hint: 'abIsbnHint'
};
/* 允許自動帶入的欄位（白名單）；price/cost/stock/category 永遠不在內 */
var FILLABLE = ['title', 'author', 'publisher', 'listPrice', 'coverUrl'];
var FIELD_LABELS = { title: '書名', author: '作者', publisher: '出版社', listPrice: '定價', coverUrl: '封面URL' };
var SOURCE_LABELS = { local: '本機書目', openlibrary: 'OpenLibrary', 'google-books': 'Google Books' };

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function isEmptyValue(v) { return v == null || String(v).trim() === ''; }
function strOrEmpty(v) { return (typeof v === 'string' && v.trim()) ? v.trim() : ''; }
function validCoverUrl(v) {
  var s = strOrEmpty(v);
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}
function validListPrice(v) {
  if (v == null || v === '') return null;
  var n = Number(v);
  return (isFinite(n) && n > 0) ? n : null; // 0/負數/NaN 不帶入，避免假定價
}

/* catalogToLocalBooks(raw)：twBookPosCatalogV1 內容轉 localBooks array。
   raw 可為 JSON 字串 / 物件 map（barcode→商品，admin 現行形狀）/ array / null。
   只帶 isbn/title/author/publisher/listPrice/coverUrl；
   售價 price、庫存 stock、成本 cost 一律不帶出，price 不冒充 listPrice。 */
function catalogToLocalBooks(raw) {
  var data = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try { data = JSON.parse(raw); } catch (e) { return []; }
  }
  var entries = [];
  if (Array.isArray(data)) {
    entries = data.map(function (item) { return [null, item]; });
  } else if (data && typeof data === 'object') {
    entries = Object.keys(data).map(function (k) { return [k, data[k]]; });
  } else {
    return [];
  }
  var out = [];
  entries.forEach(function (pair) {
    var key = pair[0], item = pair[1];
    if (!item || typeof item !== 'object') return;
    var isbn = strOrEmpty(item.isbn != null ? String(item.isbn)
      : (item.barcode != null ? String(item.barcode)
        : (item.id != null ? String(item.id) : (key || ''))));
    /* 只收 ISBN 形狀：977 雜誌（含 +期數）/471 商品/空物件不進書目查詢 */
    var cleaned = isbn.replace(/[-\s]/g, '').toUpperCase();
    if (!/^(\d{13}|\d{9}[\dX])$/.test(cleaned)) return;
    out.push({
      isbn: isbn,
      title: strOrEmpty(item.title),
      author: strOrEmpty(item.author),
      publisher: strOrEmpty(item.publisher),
      listPrice: validListPrice(item.listPrice != null ? item.listPrice : item.list_price),
      coverUrl: validCoverUrl(item.coverUrl || item.cover)
    });
  });
  return out;
}

/* normalizeIsbnKey(isbn)：合併去重用鍵。去連字號/空白、轉大寫；
   ISBN-10 轉 978 開頭 ISBN-13，使 localStorage 存 10 碼、demoProducts
   存 13 碼（或反之）仍視為同 ISBN、由優先層勝出。不驗檢查碼
   （hint 的已建檔判斷亦只看 demoProducts 是否有該鍵，口徑一致）。 */
function normalizeIsbnKey(isbn) {
  var s = String(isbn == null ? '' : isbn).replace(/[-\s]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    var base = '978' + s.slice(0, 9);
    var sum = 0;
    for (var i = 0; i < 12; i++) sum += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
    return base + String((10 - (sum % 10)) % 10);
  }
  return s;
}

/* mergeLocalBooks(listA, listB, ...)：依參數順序合併 localBooks，
   前者優先。同 ISBN（normalizeIsbnKey 相同）只留一筆：優先層欄位
   非空者勝出，空欄（書名/作者/出版社/定價/封面）才由後層補，
   避免 localStorage 有殘缺紀錄時仍查無書名、與 hint 矛盾。
   每筆先經 catalogToLocalBooks 清洗：售價/庫存/成本一律不帶出，
   輸入物件唯讀不修改。回新陣列。 */
function mergeLocalBooks() {
  var byKey = {};
  var order = [];
  for (var a = 0; a < arguments.length; a++) {
    var list = arguments[a];
    if (!Array.isArray(list)) continue;
    list.forEach(function (raw) {
      var book = catalogToLocalBooks([raw])[0];
      if (!book) return;
      var key = normalizeIsbnKey(book.isbn);
      if (!key) return;
      if (!byKey[key]) {
        byKey[key] = book;
        order.push(key);
        return;
      }
      var kept = byKey[key];
      ['title', 'author', 'publisher', 'coverUrl'].forEach(function (f) {
        if (!kept[f] && book[f]) kept[f] = book[f];
      });
      if (kept.listPrice == null && book.listPrice != null) kept.listPrice = book.listPrice;
    });
  }
  return order.map(function (k) { return byKey[k]; });
}

function resolveSourceValue(v) {
  try { return typeof v === 'function' ? v() : v; } catch (e) { return null; }
}

/* collectLocalBooks(storage, opts)：組查詢用 localBooks。
   優先序：localStorage twBookPosCatalogV1 ＞ opts.localBooks
   （陣列/函數）＞ opts.demoProducts（物件 map/函數）。
   opts 兩者皆未提供時嘗試全域 demoProducts 兜底（admin 現行
   mount 只傳 storage/document）；任一傳 false 即停用該來源、
   且不再讀全域。來源函數拋錯視為無資料，不中斷查詢。
   全程唯讀：不寫 storage、不改 demoProducts。 */
function collectLocalBooks(storage, opts) {
  opts = opts || {};
  var parts = [catalogToLocalBooks(readCatalogRaw(storage))];
  var hasLocal = Object.prototype.hasOwnProperty.call(opts, 'localBooks');
  var hasDemo = Object.prototype.hasOwnProperty.call(opts, 'demoProducts');
  if (hasLocal && opts.localBooks !== false) {
    parts.push(catalogToLocalBooks(resolveSourceValue(opts.localBooks)));
  }
  if (hasDemo && opts.demoProducts !== false) {
    parts.push(catalogToLocalBooks(resolveSourceValue(opts.demoProducts)));
  }
  if (!hasLocal && !hasDemo) {
    try {
      if (typeof demoProducts !== 'undefined' && demoProducts) { // eslint-disable-line no-undef
        parts.push(catalogToLocalBooks(demoProducts)); // eslint-disable-line no-undef
      }
    } catch (e) { /* 全域不存在/TDZ：無兜底，維持原行為 */ }
  }
  return mergeLocalBooks.apply(null, parts);
}

/* findLocalBook(localBooks, isbn)：合併後清單中找同 ISBN 且有書名者。
   lookup 回查無但本機明明已建檔時，用此合成 local 結果，
   保證 hint「已建檔」與自動帶入訊息不再矛盾。 */
function findLocalBook(localBooks, isbn) {
  var target = normalizeIsbnKey(isbn);
  if (!target) return null;
  for (var i = 0; i < (localBooks || []).length; i++) {
    if (normalizeIsbnKey(localBooks[i].isbn) === target && strOrEmpty(localBooks[i].title)) {
      return localBooks[i];
    }
  }
  return null;
}

/* applyResult(current, result) 純函數：
   current = 表單現值 {title,author,publisher,listPrice,price,cost,stock,category,coverUrl}
   result  = NextIsbnLookup.lookup 回傳 {source, isbn, type?, book, note?}
   回 {values（完整副本，已套用帶入）, filled:[欄位名], status, message}
   status: 'filled' 有帶入 / 'none' 查無或無可帶入 / 'magazine' 977 雜誌。
   只填空欄位；price/cost/stock/category 原封不動，不讀 result 內的同名值。 */
function applyResult(current, result) {
  var values = {};
  var cur = current || {};
  Object.keys(cur).forEach(function (k) { values[k] = cur[k]; });
  FILLABLE.forEach(function (f) { if (!(f in values)) values[f] = ''; });

  if (result && result.type === 'magazine') {
    return { values: values, filled: [], status: 'magazine',
      message: '這是 977 雜誌條碼，不查書目；請切到新增雜誌並人工填寫期數。' };
  }
  var book = result && result.book;
  if (!result || result.source === 'none' || !book || !strOrEmpty(book.title)) {
    var note = result && strOrEmpty(result.note);
    return { values: values, filled: [], status: 'none',
      message: (note ? note + '。' : '查無此 ISBN 的書目。') +
        '欄位留空，請人工填寫（可手改，售價/庫存未被更動）。' };
  }
  var candidates = {
    title: strOrEmpty(book.title),
    author: strOrEmpty(book.author),
    publisher: strOrEmpty(book.publisher),
    listPrice: validListPrice(book.listPrice != null ? book.listPrice : book.list_price),
    coverUrl: validCoverUrl(book.coverUrl || book.cover)
  };
  var filled = [];
  FILLABLE.forEach(function (f) {
    var cand = candidates[f];
    if (cand == null || cand === '') return;      // 查無該欄留空，不編造
    if (!isEmptyValue(values[f])) return;          // 已填不覆蓋（出版社預設值亦然）
    values[f] = (f === 'listPrice') ? String(cand) : cand;
    filled.push(f);
  });
  var sourceLabel = SOURCE_LABELS[result.source] || '書目查詢';
  /* 本機命中＝已建檔（含 demoProducts 兜底的預設 24 本）：訊息與
     hint 同口徑明示「已建檔：書名」，不再出現查無的矛盾訊息。 */
  var existing = result.source === 'local';
  var existingPrefix = existing ? '已建檔：' + strOrEmpty(book.title) + '。' : '';
  if (!filled.length) {
    return { values: values, filled: [], status: 'none', existing: existing,
      message: existingPrefix + '已查到書目（來源：' + sourceLabel +
        '），但欄位皆已填寫或無可帶入資料，未覆蓋任何欄位；請人工確認。' };
  }
  return { values: values, filled: filled, status: 'filled', existing: existing,
    message: existingPrefix + '已自動帶入 ' +
      filled.map(function (f) { return FIELD_LABELS[f]; }).join('、') +
      '（來源：' + sourceLabel + '）。定價僅供參考，售價/庫存/成本未更動；帶入內容可手改，請確認後再建檔。' };
}

/* 錯誤態提示（純函數）：逾時與一般失敗分開講，都導向人工填寫、不卡住表單。 */
function statusMessageForError(err) {
  var msg = err && err.message ? String(err.message) : '';
  if (/timeout|timed out|abort/i.test(msg)) {
    return '查詢逾時，已停止等待；欄位未更動，請人工填寫或稍後再按一次「自動帶入」。';
  }
  return '查詢失敗（' + (msg || '未知錯誤') + '）；欄位未更動，請人工填寫。';
}

function readCatalogRaw(storage) {
  if (!storage) return null;
  try {
    if (typeof storage.getItem === 'function') return storage.getItem(CATALOG_KEY);
    return storage[CATALOG_KEY];
  } catch (e) { return null; }
}

/* 本機命中時補封面：NEXT10 lookupLocal 不回 cover，
   從 localBooks 同 ISBN 條目取 http(s) 封面（不碰價格/庫存）。 */
function supplementCover(book, isbn, localBooks, lookupApi) {
  if (!book || validCoverUrl(book.coverUrl || book.cover)) return book;
  var norm = function (s) {
    if (lookupApi && typeof lookupApi.normalizeIsbn === 'function') {
      var n = lookupApi.normalizeIsbn(s);
      return typeof n === 'string' ? n : '';
    }
    return String(s || '').replace(/[-\s]/g, '').toUpperCase();
  };
  var target = norm(isbn || book.isbn);
  if (!target) return book;
  for (var i = 0; i < (localBooks || []).length; i++) {
    if (norm(localBooks[i].isbn) === target && localBooks[i].coverUrl) {
      var copy = {};
      Object.keys(book).forEach(function (k) { copy[k] = book[k]; });
      copy.coverUrl = localBooks[i].coverUrl;
      return copy;
    }
  }
  return book;
}

/* mount({storage, document, lookup?, timeoutMs?, localBooks?, demoProducts?})
   localBooks：陣列或回傳陣列/物件的函數；demoProducts：物件 map 或函數。
   每次點擊重新解析（函數取最新 demoProducts 參照），與 localStorage
   catalog 合併、localStorage 優先，demoProducts 唯讀兜底。
   在 abIsbn 旁插入「自動帶入」按鈕 + 狀態文字（不占用 abIsbnHint，
   該 hint 仍顯示台灣書/重複條碼提示）。重複 mount 先拆舊 UI 防雙按鈕。
   回 {ok, button?, status?, trigger?, destroy()}；找不到 abIsbn 回 ok:false 不 throw。
   timeoutMs 為整體等待上限（預設 8000，NEXT10 每源 3 秒、兩源最壞約 6 秒）。 */
function mount(opts) {
  opts = opts || {};
  var doc = opts.document || (typeof document !== 'undefined' ? document : null);
  var storage = opts.storage ||
    (typeof localStorage !== 'undefined' ? localStorage : null);
  var timeoutMs = (typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0) ? opts.timeoutMs : 8000;
  function noopHandle(reason) {
    return { ok: false, reason: reason, destroy: function () {} };
  }
  if (!doc || typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') {
    return noopHandle('no-document');
  }
  var isbnEl = doc.getElementById(FIELD_IDS.isbn);
  if (!isbnEl || !isbnEl.parentNode) return noopHandle('abIsbn-not-found');

  ['next11IsbnBtn', 'next11IsbnStatus'].forEach(function (id) {
    var old = doc.getElementById(id);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    else if (old && typeof old.remove === 'function') old.remove();
  });

  var button = doc.createElement('button');
  button.type = 'button';
  button.id = 'next11IsbnBtn';
  button.className = 'btn';
  button.textContent = '自動帶入';
  button.style.marginLeft = '6px';
  var status = doc.createElement('span');
  status.id = 'next11IsbnStatus';
  status.setAttribute && status.setAttribute('aria-live', 'polite');
  status.style.marginLeft = '6px';
  status.style.fontSize = '12px';

  var parent = isbnEl.parentNode;
  parent.insertBefore(button, isbnEl.nextSibling || null);
  parent.insertBefore(status, button.nextSibling || null);

  var busy = false;
  function setStatus(text, kind) {
    status.textContent = text;
    status.style.color = kind === 'ok' ? '#1e7d32' : (kind === 'err' ? '#c0392b' : '#555');
  }
  function fieldValue(id) {
    var el = doc.getElementById(id);
    return el ? el.value : '';
  }
  function writeField(id, value) {
    var el = doc.getElementById(id);
    if (!el) return;
    el.value = value;
    ['input', 'change'].forEach(function (type) {
      try {
        var ev = null;
        if (typeof Event !== 'undefined') ev = new Event(type, { bubbles: true });
        else if (doc.createEvent) { ev = doc.createEvent('Event'); ev.initEvent(type, true, false); }
        if (ev && typeof el.dispatchEvent === 'function') el.dispatchEvent(ev);
      } catch (e) { /* 事件派送失敗不影響已填值 */ }
    });
  }
  function resolveLookup() {
    if (opts.lookup) return opts.lookup;
    if (typeof window !== 'undefined' && window.NextIsbnLookup) return window.NextIsbnLookup;
    if (typeof NextIsbnLookup !== 'undefined') return NextIsbnLookup; // eslint-disable-line no-undef
    return null;
  }

  async function onClick() {
    if (busy) return; // loading 防重複點擊
    var isbn = String(isbnEl.value || '').trim();
    if (!isbn) {
      setStatus('請先輸入 ISBN，再按「自動帶入」；也可直接人工填寫。', 'err');
      if (typeof isbnEl.focus === 'function') isbnEl.focus();
      return;
    }
    var lookupApi = resolveLookup();
    if (!lookupApi || typeof lookupApi.lookup !== 'function') {
      setStatus('查詢服務未載入（next-isbn-lookup.js）；欄位未更動，請人工填寫。', 'err');
      return;
    }
    busy = true;
    button.disabled = true;
    button.textContent = '查詢中…';
    setStatus('查詢中…（本機優先，再查公開書目；逾時會提示人工填寫）', 'info');
    try {
      /* localStorage 優先合併 localBooks/demoProducts 兜底（唯讀），
         預設 24 本只在 demoProducts 合併層也查得到，不與 hint 矛盾。 */
      var localBooks = collectLocalBooks(storage, opts);
      var timer = null;
      var timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () { reject(new Error('timeout')); }, timeoutMs);
      });
      var result;
      try {
        result = await Promise.race([
          Promise.resolve().then(function () {
            return lookupApi.lookup(isbn, { localBooks: localBooks });
          }),
          timeout
        ]);
      } finally {
        clearTimeout(timer);
      }
      /* 防矛盾兜底：lookup 回查無/無書名、但合併清單明明已建檔時，
         以本機紀錄合成 local 結果（只帶清洗後欄位，無售價/庫存/成本）。 */
      if (!result || result.source === 'none' || !result.book || !strOrEmpty(result.book.title)) {
        var localHit = (result && result.type === 'magazine')
          ? null : findLocalBook(localBooks, isbn);
        if (localHit) {
          result = { source: 'local', isbn: localHit.isbn, priceIsReference: true,
            book: { isbn: localHit.isbn, title: localHit.title, author: localHit.author,
              publisher: localHit.publisher, listPrice: localHit.listPrice,
              coverUrl: localHit.coverUrl } };
        }
      }
      if (result && result.book && result.source === 'local') {
        result = Object.assign({}, result, {
          book: supplementCover(result.book, result.isbn, localBooks, lookupApi)
        });
      }
      var current = {
        title: fieldValue(FIELD_IDS.title), author: fieldValue(FIELD_IDS.author),
        publisher: fieldValue(FIELD_IDS.publisher), category: fieldValue(FIELD_IDS.category),
        listPrice: fieldValue(FIELD_IDS.listPrice), price: fieldValue(FIELD_IDS.price),
        cost: fieldValue(FIELD_IDS.cost), stock: fieldValue(FIELD_IDS.stock),
        coverUrl: fieldValue(FIELD_IDS.coverUrl)
      };
      var applied = applyResult(current, result);
      applied.filled.forEach(function (f) { writeField(FIELD_IDS[f], applied.values[f]); });
      setStatus(applied.message,
        (applied.status === 'filled' || applied.existing) ? 'ok' : 'err');
    } catch (err) {
      setStatus(statusMessageForError(err), 'err');
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = '自動帶入';
    }
  }

  button.addEventListener('click', onClick);
  return {
    ok: true,
    button: button,
    status: status,
    trigger: onClick,
    destroy: function () {
      if (typeof button.removeEventListener === 'function') {
        button.removeEventListener('click', onClick);
      }
      [button, status].forEach(function (el) {
        if (el.parentNode) el.parentNode.removeChild(el);
        else if (typeof el.remove === 'function') el.remove();
      });
    }
  };
}

var Next11IsbnUI = {
  mount: mount,
  applyResult: applyResult,
  escapeHtml: escapeHtml,
  catalogToLocalBooks: catalogToLocalBooks,
  buildLocalBooks: catalogToLocalBooks,
  mergeLocalBooks: mergeLocalBooks,
  collectLocalBooks: collectLocalBooks,
  normalizeIsbnKey: normalizeIsbnKey,
  statusMessageForError: statusMessageForError
};
if (typeof module !== 'undefined' && module.exports) module.exports = Next11IsbnUI;
if (typeof window !== 'undefined') window.Next11IsbnUI = Next11IsbnUI;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  var assert = require('assert');
  (async function selfTest() {
    // escapeHtml
    assert.strictEqual(escapeHtml('<a href="x">\'&</a>'),
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;');
    assert.strictEqual(escapeHtml(null), '');

    // catalogToLocalBooks：物件 map（admin 形狀）/ 字串 / array / 壞資料
    var catalog = {
      '9786269316106': { id: '9786269316106', title: '土地登記實務學霸筆記書',
        author: '時旭', publisher: '知識達文化', listPrice: 650, price: 618,
        stock: 10, cost: 300, cover: 'https://example.com/c.jpg' },
      '9786269316113': { id: '9786269316113', title: '民法概要學霸筆記書',
        price: 580, stock: 10, cover: 'data:image/png;base64,AAAA' },
      bad: null, empty: {}
    };
    var locals = catalogToLocalBooks(catalog);
    assert.strictEqual(locals.length, 2);
    assert.strictEqual(locals[0].listPrice, 650);
    assert.strictEqual(locals[0].coverUrl, 'https://example.com/c.jpg');
    assert.ok(!('price' in locals[0]) && !('stock' in locals[0]) && !('cost' in locals[0]));
    assert.strictEqual(locals[1].listPrice, null); // 只有售價不冒充定價
    assert.strictEqual(locals[1].coverUrl, '');    // data: 不進 URL 欄
    assert.strictEqual(catalogToLocalBooks(JSON.stringify(catalog)).length, 2);
    assert.strictEqual(catalogToLocalBooks([{ isbn: '9780306406157', title: 'T', list_price: 100 }])[0].listPrice, 100);
    assert.deepStrictEqual(catalogToLocalBooks('{壞JSON'), []);
    assert.deepStrictEqual(catalogToLocalBooks(null), []);
    assert.deepStrictEqual(catalogToLocalBooks(''), []);

    // merge/collect：demoProducts 兜底（預設書不在 localStorage 也查得到）、
    // localStorage 同 ISBN 優先、空欄才由兜底補、唯讀不帶售價/庫存/成本
    var demoFixture = {
      '9786269982813': { id: '9786269982813', title: '土地稅法規學霸筆記書',
        price: 600, stock: 10, cost: 250, type: 'book',
        cover: 'data:image/png;base64,AAAA' },
      '9786269316106': { id: '9786269316106', title: 'demo版書名', author: 'demo作者',
        publisher: '知識達文化', listPrice: 650, price: 618, stock: 10, cost: 300,
        cover: 'https://example.com/demo.jpg' }
    };
    var demoSnapshot = JSON.stringify(demoFixture);
    var emptyStorage = { getItem: function () { return '{}'; } };
    var onlyDemo = collectLocalBooks(emptyStorage, { demoProducts: demoFixture });
    assert.strictEqual(onlyDemo.length, 2);
    assert.strictEqual(onlyDemo[0].title, '土地稅法規學霸筆記書');
    assert.strictEqual(onlyDemo[0].listPrice, null); // 只有售價不冒充定價
    assert.strictEqual(onlyDemo[0].coverUrl, '');    // data: 封面不進 URL 欄
    assert.ok(!('price' in onlyDemo[0]) && !('stock' in onlyDemo[0]) && !('cost' in onlyDemo[0]));
    assert.strictEqual(JSON.stringify(demoFixture), demoSnapshot); // 唯讀不改 demoProducts

    var storageFirst = collectLocalBooks(
      { getItem: function () {
          return JSON.stringify({ '9786269316106': { id: '9786269316106',
            title: 'localStorage版書名', author: '', listPrice: 700,
            price: 1, stock: 99, cost: 1 } });
        } },
      { demoProducts: demoFixture });
    var mergedHit = storageFirst.filter(function (b) {
      return b.isbn === '9786269316106';
    })[0];
    assert.strictEqual(storageFirst.length, 2); // 同 ISBN 去重，demo-only 仍在
    assert.strictEqual(mergedHit.title, 'localStorage版書名'); // localStorage 優先
    assert.strictEqual(mergedHit.listPrice, 700);
    assert.strictEqual(mergedHit.author, 'demo作者');          // 空欄由兜底補
    assert.strictEqual(mergedHit.coverUrl, 'https://example.com/demo.jpg');
    assert.ok(!('price' in mergedHit) && !('stock' in mergedHit) && !('cost' in mergedHit));

    // ISBN-10（localStorage）與 ISBN-13（demoProducts）視為同 ISBN 去重
    var tenVs13 = mergeLocalBooks(
      [{ isbn: '0-306-40615-2', title: '十碼書名', price: 1, stock: 1 }],
      catalogToLocalBooks({ '9780306406157': { title: '十三碼書名', author: 'A' } }));
    assert.strictEqual(tenVs13.length, 1);
    assert.strictEqual(tenVs13[0].title, '十碼書名');
    assert.strictEqual(tenVs13[0].author, 'A');
    assert.strictEqual(normalizeIsbnKey('0-306-40615-2'), '9780306406157');

    // localBooks 陣列/函數、demoProducts 函數、拋錯來源不中斷、false 停用
    assert.strictEqual(collectLocalBooks(emptyStorage,
      { localBooks: [{ isbn: '9780306406157', title: '陣列書', price: 9, stock: 9 }] })[0].title,
      '陣列書');
    assert.strictEqual(collectLocalBooks(emptyStorage,
      { localBooks: function () { return [{ isbn: '9780306406157', title: '函數書' }]; } })[0].title,
      '函數書');
    assert.strictEqual(collectLocalBooks(emptyStorage,
      { demoProducts: function () { return demoFixture; } }).length, 2);
    assert.deepStrictEqual(collectLocalBooks(emptyStorage,
      { demoProducts: function () { throw new Error('boom'); } }), []);
    assert.deepStrictEqual(collectLocalBooks(emptyStorage, { demoProducts: false }), []);

    // applyResult：只填空欄，絕不動售價/庫存/成本/已填欄位（含結果夾帶惡意值）
    var current = { title: '', author: '原作者', publisher: '知識達文化',
      category: '學霸筆記書', listPrice: '', price: '618', cost: '300',
      stock: '10', coverUrl: '' };
    var hit = { source: 'local', isbn: '9786269316106', priceIsReference: true,
      book: { isbn: '9786269316106', title: '土地登記實務學霸筆記書', author: '時旭',
        publisher: '別家出版社', listPrice: 650, coverUrl: 'https://example.com/c.jpg',
        salePrice: 1, price: 1, stock: 999, cost: 1 } };
    var applied = applyResult(current, hit);
    assert.deepStrictEqual(applied.filled, ['title', 'listPrice', 'coverUrl']);
    assert.strictEqual(applied.values.title, '土地登記實務學霸筆記書');
    assert.strictEqual(applied.values.author, '原作者');       // 已填不覆蓋
    assert.strictEqual(applied.values.publisher, '知識達文化'); // 預設值不覆蓋
    assert.strictEqual(applied.values.listPrice, '650');
    assert.strictEqual(applied.values.price, '618');
    assert.strictEqual(applied.values.stock, '10');
    assert.strictEqual(applied.values.cost, '300');
    assert.strictEqual(applied.values.category, '學霸筆記書');
    assert.strictEqual(current.title, ''); // 不改原物件
    assert.ok(/可手改/.test(applied.message) && /本機書目/.test(applied.message));
    assert.ok(/已建檔：土地登記實務學霸筆記書/.test(applied.message)); // 本機命中明示已建檔
    assert.strictEqual(applied.existing, true);

    // applyResult：查無 / 雜誌 / 無書名 / 全已填 / 壞定價與壞封面
    var none = applyResult(current, { source: 'none', book: { title: '' }, note: '查無，請人工填寫' });
    assert.strictEqual(none.status, 'none');
    assert.deepStrictEqual(none.filled, []);
    assert.ok(/人工填寫/.test(none.message));
    assert.strictEqual(applyResult(current, { source: 'none', type: 'magazine', book: {} }).status, 'magazine');
    assert.strictEqual(applyResult(current, null).status, 'none');
    var full = applyResult(
      { title: 'A', author: 'B', publisher: 'C', listPrice: '100', coverUrl: 'https://x/y.jpg' }, hit);
    assert.deepStrictEqual(full.filled, []);
    assert.ok(/未覆蓋/.test(full.message));
    assert.ok(/已建檔：土地登記實務學霸筆記書/.test(full.message)); // 全已填仍明示已建檔
    var badVals = applyResult({ title: '', listPrice: '', coverUrl: '' },
      { source: 'google-books', book: { title: 'T', listPrice: 0, coverUrl: 'javascript:alert(1)' } });
    assert.deepStrictEqual(badVals.filled, ['title']); // 定價0/JS封面不帶入
    var badPrice2 = applyResult({ title: 'x', listPrice: '' },
      { source: 'openlibrary', book: { title: 'T', listPrice: -5 } });
    assert.deepStrictEqual(badPrice2.filled, []);

    // 錯誤態提示：逾時 vs 一般
    assert.ok(/逾時/.test(statusMessageForError(new Error('timeout'))));
    assert.ok(/查詢失敗/.test(statusMessageForError(new Error('http 500'))));
    assert.ok(/人工填寫/.test(statusMessageForError(null)));

    // ---- mount 假 DOM ----
    function makeEl(id) {
      return { id: id || '', value: '', textContent: '', className: '', type: '',
        disabled: false, style: {}, parentNode: null, nextSibling: null, _listeners: {},
        setAttribute: function () {}, focus: function () { this._focused = true; },
        addEventListener: function (t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
        removeEventListener: function (t, fn) {
          this._listeners[t] = (this._listeners[t] || []).filter(function (f) { return f !== fn; });
        },
        dispatchEvent: function () { return true; },
        click: function () {
          var fns = (this._listeners.click || []).slice();
          return Promise.all(fns.map(function (fn) { return fn(); }));
        } };
    }
    function makeDoc() {
      var byId = {};
      var parent = { children: [],
        insertBefore: function (el, ref) {
          var idx = ref ? this.children.indexOf(ref) : -1;
          if (idx === -1) this.children.push(el); else this.children.splice(idx, 0, el);
          el.parentNode = this;
          this.children.forEach(function (c, i, arr) { c.nextSibling = arr[i + 1] || null; });
          if (el.id) byId[el.id] = el;
        },
        removeChild: function (el) {
          this.children = this.children.filter(function (c) { return c !== el; });
          el.parentNode = null;
          this.children.forEach(function (c, i, arr) { c.nextSibling = arr[i + 1] || null; });
          if (el.id && byId[el.id] === el) delete byId[el.id];
        } };
      ['abIsbn', 'abTitle', 'abAuthor', 'abPublisher', 'abCategory', 'abListPrice',
       'abPrice', 'abCost', 'abStock', 'abCoverUrl', 'abIsbnHint'].forEach(function (id) {
        var el = makeEl(id); byId[id] = el;
        if (id === 'abIsbn' || id === 'abIsbnHint') parent.insertBefore(el, null);
      });
      byId.abPublisher.value = '知識達文化';
      byId.abStock.value = '0';
      return { byId: byId, parent: parent,
        getElementById: function (id) { return byId[id] || null; },
        createElement: function () { return makeEl(''); } };
    }
    var storage = { getItem: function (k) {
      return k === 'twBookPosCatalogV1' ? JSON.stringify(catalog) : null;
    } };

    // mount 成功插入按鈕+狀態；空 ISBN 提示且不呼叫 lookup
    var doc1 = makeDoc();
    var calls = 0;
    var fakeLookup = { lookup: async function (isbn, opts) {
      calls++;
      assert.ok(Array.isArray(opts.localBooks) && opts.localBooks.length === 2);
      return { source: 'local', isbn: isbn, priceIsReference: true,
        book: { isbn: isbn, title: '土地登記實務學霸筆記書', author: '時旭',
          publisher: '別家', listPrice: 650 } }; // 無 cover，靠本機補
    } };
    var h1 = mount({ storage: storage, document: doc1, lookup: fakeLookup });
    assert.strictEqual(h1.ok, true);
    assert.strictEqual(h1.button.textContent, '自動帶入');
    assert.strictEqual(doc1.parent.children[1], h1.button); // abIsbn 旁
    await h1.button.click();
    assert.strictEqual(calls, 0);
    assert.ok(/先輸入 ISBN/.test(h1.status.textContent));

    // 成功帶入：只填空欄、補本機封面、售價/庫存不動、按鈕恢復
    doc1.byId.abIsbn.value = '9786269316106';
    doc1.byId.abPrice.value = '618';
    await h1.button.click();
    assert.strictEqual(calls, 1);
    assert.strictEqual(doc1.byId.abTitle.value, '土地登記實務學霸筆記書');
    assert.strictEqual(doc1.byId.abAuthor.value, '時旭');
    assert.strictEqual(doc1.byId.abPublisher.value, '知識達文化');
    assert.strictEqual(doc1.byId.abListPrice.value, '650');
    assert.strictEqual(doc1.byId.abCoverUrl.value, 'https://example.com/c.jpg');
    assert.strictEqual(doc1.byId.abPrice.value, '618');
    assert.strictEqual(doc1.byId.abStock.value, '0');
    assert.strictEqual(h1.button.disabled, false);
    assert.ok(/已自動帶入/.test(h1.status.textContent));

    // 重複 mount 不產生雙按鈕；destroy 移除
    var h1b = mount({ storage: storage, document: doc1, lookup: fakeLookup });
    assert.strictEqual(doc1.parent.children.filter(function (c) {
      return c.id === 'next11IsbnBtn';
    }).length, 1);
    h1b.destroy();
    assert.strictEqual(doc1.getElementById('next11IsbnBtn'), null);

    // loading 禁用防重複：慢 lookup 連點只查一次
    var doc2 = makeDoc();
    var slowCalls = 0;
    var slowLookup = { lookup: function () {
      slowCalls++;
      return new Promise(function (res) {
        setTimeout(function () {
          res({ source: 'none', book: { title: '' }, note: '查無，請人工填寫' });
        }, 30);
      });
    } };
    var h2 = mount({ storage: storage, document: doc2, lookup: slowLookup });
    doc2.byId.abIsbn.value = '9780306406157';
    var p1 = h2.button.click();
    assert.strictEqual(h2.button.disabled, true);
    assert.ok(/查詢中/.test(h2.status.textContent));
    var p2 = h2.button.click();
    await Promise.all([p1, p2]);
    assert.strictEqual(slowCalls, 1);
    assert.strictEqual(h2.button.disabled, false);
    assert.ok(/人工填寫/.test(h2.status.textContent)); // 查無提示
    assert.strictEqual(doc2.byId.abTitle.value, '');

    // 逾時提示 + 欄位未動 + 按鈕恢復；lookup 拋錯提示
    var doc3 = makeDoc();
    var neverLookup = { lookup: function () { return new Promise(function () {}); } };
    var h3 = mount({ storage: storage, document: doc3, lookup: neverLookup, timeoutMs: 20 });
    doc3.byId.abIsbn.value = '9780306406157';
    doc3.byId.abTitle.value = '原書名';
    await h3.button.click();
    assert.ok(/逾時/.test(h3.status.textContent));
    assert.strictEqual(doc3.byId.abTitle.value, '原書名');
    assert.strictEqual(h3.button.disabled, false);

    var doc4 = makeDoc();
    var errLookup = { lookup: async function () { throw new Error('http 500'); } };
    var h4 = mount({ storage: storage, document: doc4, lookup: errLookup });
    doc4.byId.abIsbn.value = '9780306406157';
    await h4.button.click();
    assert.ok(/查詢失敗/.test(h4.status.textContent));

    // lookup 未載入 / abIsbn 不存在：提示或 ok:false，不 throw
    var doc5 = makeDoc();
    var h5 = mount({ storage: storage, document: doc5, lookup: null });
    // Node 環境無全域 NextIsbnLookup，應走未載入提示
    doc5.byId.abIsbn.value = '9780306406157';
    await h5.button.click();
    assert.ok(/未載入|人工填寫/.test(h5.status.textContent));
    var emptyDoc = { getElementById: function () { return null; },
      createElement: function () { return makeEl(''); } };
    assert.strictEqual(mount({ storage: storage, document: emptyDoc }).ok, false);
    assert.strictEqual(mount({}).ok, false);

    // ---- 已建檔矛盾修復：ISBN 只在 demoProducts 合併層、不在 localStorage ----
    // 假 lookup 仿 NEXT10：只查傳入 localBooks，查無回 none。
    function localOnlyLookup(isbn, opts) {
      var hitBook = (opts.localBooks || []).filter(function (b) {
        return b.isbn === isbn && b.title;
      })[0];
      if (!hitBook) {
        return { source: 'none', isbn: isbn, book: { title: '' }, note: '查無，請人工填寫' };
      }
      return { source: 'local', isbn: isbn, priceIsReference: true,
        book: { isbn: isbn, title: hitBook.title, author: hitBook.author,
          publisher: hitBook.publisher, listPrice: hitBook.listPrice } };
    }
    var doc6 = makeDoc();
    var h6 = mount({ storage: emptyStorage, document: doc6,
      lookup: { lookup: async function (isbn, opts) { return localOnlyLookup(isbn, opts); } },
      demoProducts: demoFixture });
    doc6.byId.abIsbn.value = '9786269982813'; // 預設 24 本之一，只在 demoProducts
    doc6.byId.abPrice.value = '555';
    doc6.byId.abCost.value = '111';
    doc6.byId.abStock.value = '3';
    await h6.button.click();
    assert.strictEqual(doc6.byId.abTitle.value, '土地稅法規學霸筆記書'); // 書名有帶入
    assert.ok(/已建檔：土地稅法規學霸筆記書/.test(h6.status.textContent));
    assert.ok(!/查無/.test(h6.status.textContent)); // 矛盾訊息消失
    assert.strictEqual(doc6.byId.abPrice.value, '555'); // 售價不覆蓋
    assert.strictEqual(doc6.byId.abCost.value, '111');  // 成本不覆蓋
    assert.strictEqual(doc6.byId.abStock.value, '3');   // 庫存不覆蓋
    assert.strictEqual(doc6.byId.abListPrice.value, ''); // 售價 600 不冒充定價
    assert.strictEqual(doc6.byId.abCoverUrl.value, '');  // data: 封面不進 URL 欄
    assert.strictEqual(JSON.stringify(demoFixture), demoSnapshot); // demoProducts 唯讀

    // localBooks 函數：每次點擊重新解析；lookup 回查無也以本機已建檔合成
    var doc7 = makeDoc();
    var fnBooks = [{ isbn: '9780306406157', title: '函數版書名', price: 1, stock: 99 }];
    var fnCalls = 0;
    var h7 = mount({ storage: emptyStorage, document: doc7,
      lookup: { lookup: async function () {
        return { source: 'none', book: { title: '' }, note: '查無，請人工填寫' };
      } },
      localBooks: function () { fnCalls++; return fnBooks; } });
    doc7.byId.abIsbn.value = '9780306406157';
    doc7.byId.abStock.value = '7';
    await h7.button.click();
    assert.strictEqual(doc7.byId.abTitle.value, '函數版書名');
    assert.ok(/已建檔：函數版書名/.test(h7.status.textContent));
    assert.ok(!/查無/.test(h7.status.textContent));
    assert.strictEqual(doc7.byId.abStock.value, '7');
    doc7.byId.abTitle.value = '';
    fnBooks = [{ isbn: '9780306406157', title: '更新後書名' }];
    await h7.button.click();
    assert.strictEqual(fnCalls, 2); // 函數每點重呼叫，取最新資料
    assert.strictEqual(doc7.byId.abTitle.value, '更新後書名');

    // localBooks 陣列 + localStorage 同 ISBN 優先（陣列版書名不得勝出）
    var doc8 = makeDoc();
    var seenLocalBooks = null;
    var h8 = mount({ storage: storage, document: doc8,
      lookup: { lookup: async function (isbn, opts) {
        seenLocalBooks = opts.localBooks;
        return localOnlyLookup(isbn, opts);
      } },
      localBooks: [{ isbn: '9786269316106', title: '陣列版書名', author: '陣列作者' },
        { isbn: '9780306406157', title: '陣列獨有書' }] });
    doc8.byId.abIsbn.value = '9786269316106';
    await h8.button.click();
    assert.strictEqual(doc8.byId.abTitle.value, '土地登記實務學霸筆記書'); // storage 版
    assert.ok(/已建檔：土地登記實務學霸筆記書/.test(h8.status.textContent));
    assert.strictEqual(seenLocalBooks.length, 3); // storage 2 + 陣列獨有 1，同 ISBN 去重

    console.log('next11-isbn-ui self-test PASS');
  })().catch(function (e) { console.error(e); process.exit(1); });
}
