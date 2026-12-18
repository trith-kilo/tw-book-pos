'use strict';
/* next-scan-stocktake.js — 任務4 手機掃碼盤點強化（知識達 POS）
   軍師意見落實：
   1) 離線佇列：盤點草稿每掃一筆即存本機（離線/關頁不遺失）；確認時若離線，
      調整單進佇列，恢復連線（online 事件或手動）才套用，套用以單號冪等不重複。
   2) 重複掃描防抖：相機連續偵測同一條碼在 debounceMs（預設 800ms）內只計一次；
      間隔超過防抖窗的同條碼視為下一本，正常累加。手動輸入（source:'manual'）
      是使用者刻意操作，不受防抖限制。
   3) 負庫存阻擋：實盤數不得為負；套用採差異（delta）方式——新庫存 =
      目前庫存 + (實盤 - 盤點當下系統數)，若結果為負整單阻擋、不寫入，
      留在佇列待重新盤點，避免離線期間已售出又被盤點調整扣成負數。
   4) 差異預覽確認才寫入：preview() 只算不寫；confirm() 才寫 catalog/ledger/stocktakes。
   相機：BarcodeDetector 連續偵測（非舊版單次拍照）；不支援/被拒時明確提示改手動輸入或掃描槍。
   本機佇列/草稿 key 故意不以 twBookPos 開頭，避免被 autosync 同步到其他裝置互相覆蓋；
   只有確認套用後的 catalog/ledger/stocktakes（twBookPos*）才走既有同步。
   誠實限制：BarcodeDetector 僅 Chromium 系（Android Chrome 等）支援，iOS Safari 無此 API，
   只能手動輸入/掃描槍；離線佇列是本機佇列，換裝置不會跟著走。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextScanStocktake = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var KEYS = {
    catalog: 'twBookPosCatalogV1',
    ledger: 'twBookPosLedgerV1',
    stocktakes: 'twBookPosStocktakesV1',
    draft: 'knowderScanStocktakeDraftV1',
    queue: 'knowderScanStocktakeQueueV1'
  };
  var DEFAULT_DEBOUNCE_MS = 800;

  function normalizeCode(s) { return String(s == null ? '' : s).replace(/[\s-]/g, '').toUpperCase(); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function memoryStorage() {
    var m = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function (k, v) { m[k] = String(v); },
      removeItem: function (k) { delete m[k]; }
    };
  }
  function loadJSON(storage, key, fallback) {
    try { var v = storage.getItem(key); return v == null ? fallback : JSON.parse(v); }
    catch (e) { return fallback; }
  }
  function saveJSON(storage, key, value) { storage.setItem(key, JSON.stringify(value)); }
  function catalogIndex(catalog) {
    var idx = {};
    if (Array.isArray(catalog)) {
      catalog.forEach(function (it) { if (it) idx[normalizeCode(it.barcode || it.id || it.isbn)] = it; });
    } else if (catalog && typeof catalog === 'object') {
      Object.keys(catalog).forEach(function (k) {
        var it = catalog[k] || {};
        idx[normalizeCode(it.barcode || it.id || k)] = it;
        idx[normalizeCode(k)] = it;
      });
    }
    return idx;
  }

  /* ---------- 盤點工作階段（草稿自動存本機） ---------- */
  function createSession(opts) {
    opts = opts || {};
    var storage = opts.storage || memoryStorage();
    var debounceMs = typeof opts.debounceMs === 'number' ? opts.debounceMs : DEFAULT_DEBOUNCE_MS;
    var now = opts.now || function () { return Date.now(); };
    var getCatalog = opts.getCatalog || function () { return loadJSON(storage, KEYS.catalog, {}); };
    var lines = {};    // code -> {code, actual}
    var unknowns = {}; // code -> count
    var lastScan = {}; // code -> timestamp（防抖）
    var startedAt = null;

    function persist() {
      saveJSON(storage, KEYS.draft, { lines: lines, unknowns: unknowns, startedAt: startedAt, savedAt: new Date(now()).toISOString() });
    }
    function restore() {
      var d = loadJSON(storage, KEYS.draft, null);
      if (d && d.lines && Object.keys(d.lines).length) {
        lines = d.lines; unknowns = d.unknowns || {}; startedAt = d.startedAt || null;
        return true;
      }
      return false;
    }
    if (opts.restore !== false) restore();

    function lineView(code) {
      var it = catalogIndex(getCatalog())[code];
      var actual = lines[code] ? lines[code].actual : 0;
      var system = it ? (Number(it.stock) || 0) : null;
      return {
        code: code, barcode: it ? (it.barcode || it.id || code) : code,
        title: it ? (it.title || '') : '', known: !!it,
        system: system, actual: actual,
        diff: system == null ? null : actual - system
      };
    }

    var api = {
      /* scan(code, {qty, source}) source: 'camera'|'scan'(預設,受防抖) | 'manual'(不受防抖) */
      scan: function (code, scanOpts) {
        scanOpts = scanOpts || {};
        var qty = scanOpts.qty == null ? 1 : scanOpts.qty;
        var source = scanOpts.source || 'scan';
        var k = normalizeCode(code);
        if (!k) return { ok: false, error: '條碼為空' };
        if (!Number.isInteger(qty) || qty <= 0) return { ok: false, error: '數量須為正整數' };
        var t = now();
        if (source !== 'manual' && lastScan[k] != null && (t - lastScan[k]) < debounceMs) {
          return { ok: true, debounced: true, code: k, actual: lines[k] ? lines[k].actual : (unknowns[k] || 0),
                   message: '防抖：' + debounceMs + 'ms 內同條碼只計一次' };
        }
        lastScan[k] = t;
        if (!startedAt) startedAt = new Date(t).toISOString();
        var it = catalogIndex(getCatalog())[k];
        if (!it) {
          unknowns[k] = (unknowns[k] || 0) + qty;
          persist();
          return { ok: false, known: false, error: '未知條碼', code: k, count: unknowns[k] };
        }
        if (!lines[k]) lines[k] = { code: k, actual: 0 };
        lines[k].actual += qty;
        persist();
        var v = lineView(k);
        return { ok: true, debounced: false, code: k, barcode: v.barcode, title: v.title,
                 system: v.system, actual: v.actual, diff: v.diff };
      },
      setActual: function (code, n) {
        var k = normalizeCode(code);
        if (!Number.isInteger(n) || n < 0) return { ok: false, error: '實盤數須為非負整數（負庫存阻擋）' };
        if (!catalogIndex(getCatalog())[k]) return { ok: false, error: '未知條碼', code: k };
        lines[k] = { code: k, actual: n };
        persist();
        var v = lineView(k);
        return { ok: true, code: k, system: v.system, actual: v.actual, diff: v.diff };
      },
      adjust: function (code, delta) {
        var k = normalizeCode(code);
        var cur = lines[k] ? lines[k].actual : 0;
        return api.setActual(k, cur + delta);
      },
      removeLine: function (code) {
        var k = normalizeCode(code);
        var had = !!lines[k] || !!unknowns[k];
        delete lines[k]; delete unknowns[k]; delete lastScan[k];
        persist();
        return { ok: true, removed: had };
      },
      clear: function () {
        lines = {}; unknowns = {}; lastScan = {}; startedAt = null;
        storage.removeItem(KEYS.draft);
        return { ok: true };
      },
      /* 差異預覽：只算不寫。blocked 列出會被負庫存阻擋的品項（以目前庫存試算）。 */
      preview: function () {
        var catalog = getCatalog();
        var items = Object.keys(lines).sort().map(function (k) {
          var v = lineView(k);
          v.projected = v.system == null ? null : v.system + v.diff; // = actual（無漂移時）
          v.blocked = v.actual < 0 || (v.projected != null && v.projected < 0);
          return v;
        });
        var shortage = 0, overage = 0;
        items.forEach(function (i) { if (i.diff < 0) shortage -= i.diff; else if (i.diff > 0) overage += i.diff; });
        return {
          items: items,
          counted: items.length,
          shortage: shortage, overage: overage,
          unknowns: Object.keys(unknowns).sort().map(function (c) { return { code: c, count: unknowns[c] }; }),
          blocked: items.filter(function (i) { return i.blocked; }),
          catalogSize: Object.keys(catalogIndex(catalog)).length,
          startedAt: startedAt
        };
      },
      /* 確認：產生調整單。線上直接套用；離線進佇列。未確認前不寫任何正式資料。 */
      confirm: function (confirmOpts) {
        confirmOpts = confirmOpts || {};
        var p = api.preview();
        if (!p.counted) return { ok: false, error: '尚無盤點品項' };
        if (p.blocked.length) return { ok: false, error: '負庫存阻擋：' + p.blocked.map(function (b) { return b.title || b.code; }).join('、'), blocked: p.blocked };
        var t = now();
        var record = {
          id: 'MST' + t,
          date: new Date(t).toISOString().slice(0, 10),
          createdAt: new Date(t).toISOString(),
          source: 'mobile-scan',
          note: confirmOpts.note || '手機掃碼盤點',
          items: p.items.map(function (i) {
            return { barcode: i.barcode, code: i.code, title: i.title, system: i.system, actual: i.actual, diff: i.diff };
          }),
          unknowns: p.unknowns,
          shortage: p.shortage, overage: p.overage
        };
        var online = confirmOpts.online !== false;
        if (!online) {
          enqueue(storage, record);
          api.clear();
          return { ok: true, queued: true, record: record, queueLength: loadQueue(storage).length };
        }
        var applied = applyRecord(storage, record);
        if (!applied.ok) {
          enqueue(storage, record); // 套用失敗（如負庫存）保留佇列待處理，不遺失
          return { ok: false, queued: true, error: applied.error, blocked: applied.blocked || [], record: record };
        }
        api.clear();
        return { ok: true, queued: false, applied: true, record: record, conflicts: applied.conflicts };
      },
      draftInfo: function () {
        return { lines: Object.keys(lines).length, unknowns: Object.keys(unknowns).length, startedAt: startedAt };
      }
    };
    return api;
  }

  /* ---------- 離線佇列 ---------- */
  function loadQueue(storage) {
    var q = loadJSON(storage, KEYS.queue, []);
    return Array.isArray(q) ? q : [];
  }
  function enqueue(storage, record) {
    var q = loadQueue(storage);
    if (!q.some(function (r) { return r.id === record.id; })) q.push(record);
    saveJSON(storage, KEYS.queue, q);
    return q.length;
  }
  /* 套用一張調整單：delta 方式、負庫存整單阻擋、單號冪等。 */
  function applyRecord(storage, record) {
    var stocktakes = loadJSON(storage, KEYS.stocktakes, []);
    if (!Array.isArray(stocktakes)) stocktakes = [];
    if (stocktakes.some(function (r) { return r && r.id === record.id; })) {
      return { ok: true, alreadyApplied: true, conflicts: [] };
    }
    var catalog = loadJSON(storage, KEYS.catalog, {});
    var idx = catalogIndex(catalog);
    var blocked = [], conflicts = [], plan = [];
    (record.items || []).forEach(function (i) {
      var it = idx[normalizeCode(i.code || i.barcode)];
      if (!it) { blocked.push({ code: i.code || i.barcode, title: i.title || '', reason: '品項已不存在' }); return; }
      var current = Number(it.stock) || 0;
      var diff = (Number(i.actual) || 0) - (Number(i.system) || 0);
      var next = current + diff;
      if (current !== i.system) conflicts.push({ barcode: i.barcode, title: i.title, baseSystem: i.system, current: current, actual: i.actual, projected: next });
      if (next < 0 || i.actual < 0) blocked.push({ code: i.code || i.barcode, title: i.title || '', current: current, diff: diff, projected: next, reason: '套用後庫存為負' });
      else plan.push({ item: it, barcode: i.barcode, title: i.title || it.title || '', diff: diff, next: next });
    });
    if (blocked.length) return { ok: false, error: '負庫存阻擋，整單未寫入', blocked: blocked, conflicts: conflicts };
    var ledger = loadJSON(storage, KEYS.ledger, []);
    if (!Array.isArray(ledger)) ledger = [];
    var ts = new Date().toISOString();
    plan.forEach(function (p) {
      p.item.stock = p.next;
      if (p.diff !== 0) ledger.push({
        id: 'MSTL' + record.id + '-' + p.barcode, time: ts, date: ts.slice(0, 10),
        type: 'stocktake', barcode: p.barcode, title: p.title, qty: p.diff,
        amount: 0, ref: record.id, note: record.note || '手機掃碼盤點'
      });
    });
    stocktakes.push(record);
    saveJSON(storage, KEYS.catalog, catalog);
    saveJSON(storage, KEYS.ledger, ledger);
    saveJSON(storage, KEYS.stocktakes, stocktakes);
    return { ok: true, applied: plan.length, conflicts: conflicts };
  }
  /* 連線恢復時沖佇列：成功/已套用移除；被阻擋保留並記錄 attempts/lastError。 */
  function flushQueue(storage, flushOpts) {
    flushOpts = flushOpts || {};
    if (flushOpts.online === false) return { ok: false, error: '離線中', remaining: loadQueue(storage).length };
    var q = loadQueue(storage), remain = [], applied = [], failed = [];
    q.forEach(function (record) {
      var r = applyRecord(storage, record);
      if (r.ok) applied.push(record.id);
      else {
        record.attempts = (record.attempts || 0) + 1;
        record.lastError = r.error;
        remain.push(record);
        failed.push({ id: record.id, error: r.error, blocked: r.blocked || [] });
      }
    });
    saveJSON(storage, KEYS.queue, remain);
    return { ok: failed.length === 0, applied: applied, failed: failed, remaining: remain.length };
  }

  /* ---------- BarcodeDetector 相機連續掃描 ---------- */
  function cameraSupport(env) {
    env = env || (typeof window !== 'undefined' ? window : {});
    var nav = env.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    var hasDetector = typeof env.BarcodeDetector === 'function' ||
      (typeof BarcodeDetector !== 'undefined' && typeof BarcodeDetector === 'function');
    var hasCamera = !!(nav && nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function');
    return {
      supported: hasDetector && hasCamera, hasDetector: hasDetector, hasCamera: hasCamera,
      fallback: hasDetector && hasCamera ? '' :
        (!hasDetector ? '此瀏覽器不支援 BarcodeDetector（iOS Safari 無此功能），請改手動輸入條碼或用掃描槍。'
                      : '此裝置無法使用相機，請改手動輸入條碼或用掃描槍。')
    };
  }
  /* 連續偵測迴圈；防抖交給 session.scan（同條碼短時間重複偵測只計一次）。
     env 可注入 detectorFactory/getUserMedia/setInterval 供自測。 */
  function createCameraScanner(opts) {
    opts = opts || {};
    var env = opts.env || (typeof window !== 'undefined' ? window : {});
    var support = cameraSupport(env);
    var stream = null, timer = null, detector = null, running = false;
    var intervalMs = opts.intervalMs || 250;
    var setInt = opts.setInterval || (typeof setInterval !== 'undefined' ? setInterval : null);
    var clearInt = opts.clearInterval || (typeof clearInterval !== 'undefined' ? clearInterval : null);
    function stop() {
      running = false;
      if (timer != null && clearInt) clearInt(timer);
      timer = null;
      if (stream && stream.getTracks) stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      stream = null;
      if (opts.video) { try { opts.video.srcObject = null; } catch (e) {} }
    }
    async function start() {
      if (!support.supported && !opts.detectorFactory) {
        return { ok: false, supported: false, error: support.fallback };
      }
      try {
        var DetectorCtor = env.BarcodeDetector ||
          (typeof BarcodeDetector !== 'undefined' ? BarcodeDetector : null);
        detector = opts.detectorFactory ? opts.detectorFactory()
          : new DetectorCtor({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
        var gum = opts.getUserMedia || function (c) { return env.navigator.mediaDevices.getUserMedia(c); };
        stream = await gum({ video: { facingMode: 'environment' }, audio: false });
        if (opts.video) {
          opts.video.srcObject = stream;
          if (opts.video.play) await opts.video.play();
        }
        running = true;
        var tick = async function () {
          if (!running) return;
          try {
            var codes = await detector.detect(opts.video);
            if (codes && codes.length && codes[0].rawValue && opts.onCode) {
              opts.onCode(String(codes[0].rawValue), codes[0].format || '');
            }
          } catch (e) { /* 單幀偵測失敗忽略，下一幀再試 */ }
        };
        timer = setInt(tick, intervalMs);
        return { ok: true, supported: true };
      } catch (e) {
        stop();
        return { ok: false, supported: true, error: '相機開啟失敗：' + (e && e.message ? e.message : e) + '。請改手動輸入條碼。' };
      }
    }
    return { start: start, stop: stop, support: support, isRunning: function () { return running; } };
  }

  /* ---------- 手機 UI（內嵌 mobile.html 時自動掛載） ---------- */
  function mountUI(doc, win) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    win = win || (typeof window !== 'undefined' ? window : null);
    if (!doc || !win || !win.localStorage) return null;
    if (doc.getElementById('ns-stocktake')) return null;
    var storage = win.localStorage;
    var session = createSession({ storage: storage });
    var isOnline = function () { return !win.navigator || win.navigator.onLine !== false; };

    var sec = doc.createElement('section');
    sec.id = 'ns-stocktake';
    sec.className = 'card';
    sec.innerHTML =
      '<h2>📷 掃碼盤點強化</h2>' +
      '<p id="nsStatus"></p>' +
      '<video id="nsVideo" playsinline muted style="width:100%;border-radius:12px;display:none"></video>' +
      '<button id="nsCamStart">相機連續掃碼</button>' +
      '<button id="nsCamStop" style="display:none;background:#6b7280">停止相機</button>' +
      '<input id="nsCode" placeholder="手動輸入條碼（或掃描槍）" inputmode="numeric">' +
      '<button id="nsManual">手動加入 +1</button>' +
      '<ul id="nsList"></ul>' +
      '<button id="nsPreviewBtn" style="background:#0f766e">盤點差異預覽</button>' +
      '<div id="nsPreview"></div>' +
      '<button id="nsConfirm" style="display:none;background:#b45309">確認寫入盤點調整</button>' +
      '<button id="nsClear" style="background:#6b7280">清除草稿重盤</button>' +
      '<p id="nsQueue"></p>' +
      '<button id="nsFlush" style="background:#334155">沖離線佇列</button>' +
      '<p id="nsMsg"></p>';
    var anchor = doc.getElementById('sec-stock');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor.nextSibling);
    else doc.body.appendChild(sec);

    var $ = function (id) { return doc.getElementById(id); };
    var msg = function (t) { $('nsMsg').textContent = t; };

    function renderQueue() {
      var q = loadQueue(storage);
      $('nsQueue').textContent = '離線佇列：' + q.length + ' 張待套用' +
        (q.length ? '（' + q.map(function (r) { return r.id + (r.lastError ? '：' + r.lastError : ''); }).join('；') + '）' : '');
      $('nsStatus').textContent = isOnline() ? '🟢 連線中' : '🔴 離線中（掃描存草稿、確認進佇列）';
    }
    function renderList() {
      var p = session.preview();
      var html = p.items.map(function (i) {
        return '<li>' + esc(i.title || i.code) + ' 實盤 ' + i.actual + ' / 系統 ' + i.system +
          '（差異 ' + (i.diff > 0 ? '+' : '') + i.diff + '）' +
          ' <button data-ns-dec="' + esc(i.code) + '" style="width:auto;padding:6px 14px">−1</button>' +
          ' <button data-ns-inc="' + esc(i.code) + '" style="width:auto;padding:6px 14px">+1</button></li>';
      }).join('');
      html += p.unknowns.map(function (u) {
        return '<li>⚠️ 未知條碼 ' + esc(u.code) + ' × ' + u.count + '（不寫入，請先建檔）</li>';
      }).join('');
      $('nsList').innerHTML = html || '<li>尚無盤點品項</li>';
      Array.prototype.forEach.call($('nsList').querySelectorAll('[data-ns-inc]'), function (b) {
        b.onclick = function () { session.scan(b.getAttribute('data-ns-inc'), { source: 'manual' }); renderList(); };
      });
      Array.prototype.forEach.call($('nsList').querySelectorAll('[data-ns-dec]'), function (b) {
        b.onclick = function () {
          var r = session.adjust(b.getAttribute('data-ns-dec'), -1);
          if (!r.ok) msg(r.error);
          renderList();
        };
      });
      renderQueue();
    }
    function doScan(code, source) {
      var r = session.scan(code, { source: source });
      if (r.debounced) msg('防抖略過重複掃描：' + r.code);
      else if (!r.ok && r.known === false) msg('未知條碼已計數：' + r.code + ' × ' + r.count);
      else if (!r.ok) msg(r.error);
      else msg('已加入：' + (r.title || r.code) + ' 實盤 ' + r.actual);
      renderList();
      return r;
    }

    var scanner = createCameraScanner({
      video: $('nsVideo'),
      onCode: function (code) { doScan(code, 'camera'); }
    });
    $('nsCamStart').onclick = async function () {
      var r = await scanner.start();
      if (!r.ok) { msg(r.error); return; }
      $('nsVideo').style.display = 'block';
      $('nsCamStart').style.display = 'none';
      $('nsCamStop').style.display = 'block';
      msg('相機掃碼中：對準條碼，同條碼短時間重複偵測會自動防抖');
    };
    $('nsCamStop').onclick = function () {
      scanner.stop();
      $('nsVideo').style.display = 'none';
      $('nsCamStart').style.display = 'block';
      $('nsCamStop').style.display = 'none';
      msg('相機已停止');
    };
    $('nsManual').onclick = function () {
      var code = $('nsCode').value.trim();
      if (!code) { msg('請先輸入條碼'); return; }
      doScan(code, 'manual');
      $('nsCode').value = '';
      $('nsCode').focus();
    };
    $('nsCode').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('nsManual').click();
    });
    $('nsPreviewBtn').onclick = function () {
      var p = session.preview();
      if (!p.counted && !p.unknowns.length) { msg('尚無盤點品項'); return; }
      var rows = p.items.map(function (i) {
        return '<li>' + esc(i.title || i.code) + '：系統 ' + i.system + ' → 實盤 ' + i.actual +
          '（' + (i.diff > 0 ? '盤盈 +' : i.diff < 0 ? '盤虧 ' : '無差異 ') + i.diff + '）</li>';
      }).join('');
      $('nsPreview').innerHTML = '<h3>差異預覽（尚未寫入）</h3><ul>' + rows + '</ul>' +
        '<p>共 ' + p.counted + ' 項，盤虧 ' + p.shortage + ' 本、盤盈 ' + p.overage + ' 本' +
        (p.unknowns.length ? '，未知條碼 ' + p.unknowns.length + ' 種不寫入' : '') + '。</p>';
      $('nsConfirm').style.display = p.counted ? 'block' : 'none';
      msg('預覽完成，確認無誤再按「確認寫入」');
    };
    $('nsConfirm').onclick = function () {
      var r = session.confirm({ online: isOnline() });
      if (!r.ok) { msg('未寫入：' + r.error); renderList(); return; }
      $('nsPreview').innerHTML = '';
      $('nsConfirm').style.display = 'none';
      msg(r.queued ? '離線中，調整單 ' + r.record.id + ' 已進佇列，連線恢復自動套用'
                   : '盤點已寫入：' + r.record.id +
                     (r.conflicts && r.conflicts.length ? '（注意 ' + r.conflicts.length + ' 項盤點期間庫存有變動，已用差異方式套用）' : ''));
      renderList();
    };
    $('nsClear').onclick = function () {
      session.clear();
      $('nsPreview').innerHTML = '';
      $('nsConfirm').style.display = 'none';
      msg('草稿已清除');
      renderList();
    };
    $('nsFlush').onclick = function () {
      var r = flushQueue(storage, { online: isOnline() });
      msg(r.applied && r.applied.length ? '已套用 ' + r.applied.length + ' 張' :
          (r.error || ('佇列剩 ' + r.remaining + ' 張' + (r.failed && r.failed.length ? '：' + r.failed[0].error : ''))));
      renderList();
    };
    if (win.addEventListener) {
      win.addEventListener('online', function () { flushQueue(storage, { online: true }); renderList(); });
      win.addEventListener('offline', renderQueue);
    }
    var draft = session.draftInfo();
    if (draft.lines || draft.unknowns) msg('已還原未完成盤點草稿：' + draft.lines + ' 項');
    if (isOnline()) flushQueue(storage, { online: true });
    renderList();
    return { session: session, scanner: scanner };
  }

  return {
    KEYS: KEYS,
    DEFAULT_DEBOUNCE_MS: DEFAULT_DEBOUNCE_MS,
    normalizeCode: normalizeCode,
    memoryStorage: memoryStorage,
    createSession: createSession,
    loadQueue: loadQueue,
    enqueue: enqueue,
    applyRecord: applyRecord,
    flushQueue: flushQueue,
    cameraSupport: cameraSupport,
    createCameraScanner: createCameraScanner,
    mountUI: mountUI
  };
});

if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.NextScanStocktake) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { window.NextScanStocktake.mountUI(); });
  } else {
    window.NextScanStocktake.mountUI();
  }
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const M = module.exports;
  const seed = () => {
    const s = M.memoryStorage();
    s.setItem(M.KEYS.catalog, JSON.stringify({
      '9786269316106': { barcode: '9786269316106', title: '土地登記實務學霸筆記書', price: 650, stock: 10 },
      '9786269316113': { barcode: '9786269316113', title: '民法概要學霸筆記書', price: 580, stock: 3 }
    }));
    return s;
  };
  (async () => {
    // 防抖：800ms 內同條碼只計一次；超過防抖窗累加；手動不受防抖
    let t = 1000000;
    const s1 = seed();
    const sess = M.createSession({ storage: s1, now: () => t });
    assert.strictEqual(sess.scan('978-626-931610-6').actual, 1);
    t += 100;
    const dup = sess.scan('9786269316106');
    assert.strictEqual(dup.debounced, true); assert.strictEqual(dup.actual, 1, '防抖不得重複計數');
    t += 1000;
    assert.strictEqual(sess.scan('9786269316106').actual, 2, '間隔超過防抖窗應累加');
    t += 10;
    assert.strictEqual(sess.scan('9786269316106', { source: 'manual' }).actual, 3, '手動加入不受防抖');
    // 未知條碼計數、不進預覽品項；實盤負數阻擋
    assert.strictEqual(sess.scan('0000000000000').known, false);
    assert.strictEqual(sess.setActual('9786269316106', -1).ok, false, '負實盤阻擋');
    assert.strictEqual(sess.adjust('9786269316113', -1).ok, false, '未盤品項扣到負數阻擋');
    // 預覽不寫入
    const before = s1.getItem(M.KEYS.catalog);
    const p = sess.preview();
    assert.strictEqual(p.counted, 1);
    assert.deepStrictEqual([p.items[0].system, p.items[0].actual, p.items[0].diff], [10, 3, -7]);
    assert.strictEqual(p.shortage, 7);
    assert.deepStrictEqual(p.unknowns, [{ code: '0000000000000', count: 1 }]);
    assert.strictEqual(s1.getItem(M.KEYS.catalog), before, '預覽不得寫 catalog');
    assert.strictEqual(s1.getItem(M.KEYS.ledger), null, '預覽不得寫 ledger');
    // 草稿還原（模擬關頁重開）
    const sess2 = M.createSession({ storage: s1, now: () => t });
    assert.strictEqual(sess2.preview().items[0].actual, 3, '草稿應還原');
    // 確認才寫入（線上）
    const done = sess2.confirm({ online: true });
    assert.strictEqual(done.ok, true); assert.strictEqual(done.queued, false);
    assert.strictEqual(JSON.parse(s1.getItem(M.KEYS.catalog))['9786269316106'].stock, 3);
    const ledger = JSON.parse(s1.getItem(M.KEYS.ledger));
    assert.strictEqual(ledger.length, 1); assert.strictEqual(ledger[0].type, 'stocktake'); assert.strictEqual(ledger[0].qty, -7);
    assert.strictEqual(JSON.parse(s1.getItem(M.KEYS.stocktakes)).length, 1);
    assert.strictEqual(sess2.preview().counted, 0, '確認後草稿清除');
    // 冪等：同單重套不重複扣
    assert.strictEqual(M.applyRecord(s1, done.record).alreadyApplied, true);
    assert.strictEqual(JSON.parse(s1.getItem(M.KEYS.catalog))['9786269316106'].stock, 3);

    // 離線佇列：確認進佇列不寫入，flush 才套用
    const s2 = seed();
    const off = M.createSession({ storage: s2, now: () => 2000000 });
    off.scan('9786269316113', { source: 'manual' });
    off.scan('9786269316113', { source: 'manual' });
    const q = off.confirm({ online: false });
    assert.strictEqual(q.ok, true); assert.strictEqual(q.queued, true);
    assert.strictEqual(JSON.parse(s2.getItem(M.KEYS.catalog))['9786269316113'].stock, 3, '離線確認不得直接寫入');
    assert.strictEqual(M.flushQueue(s2, { online: false }).remaining, 1, '離線 flush 不得套用');
    const flushed = M.flushQueue(s2, { online: true });
    assert.deepStrictEqual(flushed.applied, [q.record.id]);
    assert.strictEqual(JSON.parse(s2.getItem(M.KEYS.catalog))['9786269316113'].stock, 2);
    assert.strictEqual(M.loadQueue(s2).length, 0);

    // 負庫存阻擋：離線期間已售出，delta 套用會變負 → 整單阻擋、留在佇列
    const s3 = seed();
    const sess3 = M.createSession({ storage: s3, now: () => 3000000 });
    sess3.setActual('9786269316106', 2); // 系統10 實盤2 diff-8
    const q3 = sess3.confirm({ online: false });
    const cat3 = JSON.parse(s3.getItem(M.KEYS.catalog));
    cat3['9786269316106'].stock = 5; // 離線期間賣掉 5 本
    s3.setItem(M.KEYS.catalog, JSON.stringify(cat3));
    const f3 = M.flushQueue(s3, { online: true });
    assert.strictEqual(f3.ok, false);
    assert.strictEqual(f3.remaining, 1, '被阻擋的單留在佇列');
    assert.strictEqual(JSON.parse(s3.getItem(M.KEYS.catalog))['9786269316106'].stock, 5, '阻擋時不得寫入負庫存');
    assert.strictEqual(s3.getItem(M.KEYS.ledger), null, '阻擋時不得寫 ledger');
    assert.ok(M.loadQueue(s3)[0].lastError.includes('負庫存'));
    // 庫存漂移但不為負：delta 套用保留期間銷售
    const s4 = seed();
    const sess4 = M.createSession({ storage: s4, now: () => 4000000 });
    sess4.setActual('9786269316106', 8); // diff-2
    sess4.confirm({ online: false });
    const cat4 = JSON.parse(s4.getItem(M.KEYS.catalog));
    cat4['9786269316106'].stock = 9; // 期間賣 1 本
    s4.setItem(M.KEYS.catalog, JSON.stringify(cat4));
    const f4 = M.flushQueue(s4, { online: true });
    assert.strictEqual(f4.ok, true);
    assert.strictEqual(JSON.parse(s4.getItem(M.KEYS.catalog))['9786269316106'].stock, 7, '9 + (8-10) = 7');

    // 相機：不支援時 fallback 提示手動；假 detector 連續偵測 + 防抖整合
    const noCam = M.cameraSupport({ navigator: {} });
    assert.strictEqual(noCam.supported, false);
    assert.ok(noCam.fallback.includes('手動輸入'));
    const s5 = seed();
    let t5 = 5000000;
    const sess5 = M.createSession({ storage: s5, now: () => t5 });
    let tickFn = null, stopped = false;
    const scanner = M.createCameraScanner({
      env: { navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped = true; } }] }) } } },
      detectorFactory: () => ({ detect: async () => [{ rawValue: '9786269316106', format: 'ean_13' }] }),
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped = true; } }] }),
      setInterval: (fn) => { tickFn = fn; return 1; },
      clearInterval: () => {},
      onCode: (code) => sess5.scan(code, { source: 'camera' })
    });
    assert.strictEqual((await scanner.start()).ok, true);
    await tickFn(); t5 += 100; await tickFn(); t5 += 100; await tickFn();
    assert.strictEqual(sess5.preview().items[0].actual, 1, '相機連續偵測同條碼防抖只計一次');
    t5 += 1000; await tickFn();
    assert.strictEqual(sess5.preview().items[0].actual, 2, '移開再掃（超過防抖窗）累加');
    scanner.stop();
    assert.strictEqual(stopped, true, 'stop 應關閉相機軌道');
    const denied = M.createCameraScanner({
      env: { navigator: { mediaDevices: { getUserMedia: async () => { throw new Error('denied'); } } } },
      detectorFactory: () => ({ detect: async () => [] }),
      getUserMedia: async () => { throw new Error('denied'); },
      onCode: () => {}
    });
    const deniedR = await denied.start();
    assert.strictEqual(deniedR.ok, false);
    assert.ok(deniedR.error.includes('手動輸入'), '相機被拒提示手動 fallback');

    console.log('next-scan-stocktake self-test PASS (debounce/accumulate/manual-bypass, unknown, negative-block, preview-no-write, draft-restore, confirm-write+idempotent, offline-queue/flush, delta-apply drift, camera fallback/continuous+debounce/stop)');
  })().catch((e) => { console.error(e); process.exit(1); });
}
