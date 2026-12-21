(function (global) {
  'use strict';

  /* 檔案：next-multistore.js
     用途：知識達文化圖書銷售系統 — 多店/多帳號權限（分店、店員 PIN、角色守門、分店庫存、調撥單）
     作者：🐧QQ團 deepseek-v4.1-flash（WorkBuddy 國際站 free 模型；主力 hy4flash-free 於 2026-12-18 派工輸出被 token 上限截斷，依指示改備援 deepseek-v4.1-flash 完成，credit 0）
     QA 整合修正（PM 驗收）：登出同步舊角色鍵、面板調撥查角色、台帳欄位相容、銷售只扣 stock 時以目前分店對帳 stockByStore。
     誠實限制：
       1) 本機 localStorage 權限守門僅為前端體驗與防誤操作，可被開發者工具／竄改 JS 繞過，並非伺服器端安全機制。
       2) PIN 只存 SHA-256 hash（輸入加鹽字串 'twBookPos:'），不存明文；仍不足以抵抗弱密碼暴力破解。
       3) 所有敏感操作仍須在後端二次驗證。 */

  var K = {
    STORES: 'twBookPosStoresV1',
    CURRENT_STORE: 'twBookPosCurrentStoreV1',
    STAFF: 'twBookPosStaffV1',
    TRANSFERS: 'twBookPosTransfersV1',
    CATALOG: 'twBookPosCatalogV1',
    LEDGER: 'twBookPosLedgerV1',
    CURRENT_STAFF: 'twBookPosCurrentStaffV1',
    LEGACY_ROLE: 'twBookPosRoleV1'
  };

  function makeMemoryStorage() {
    var m = Object.create(null);
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function (k, v) { m[k] = String(v); },
      removeItem: function (k) { delete m[k]; }
    };
  }

  var localStore, sessionStore;
  function initDefaultStorage() {
    localStore = (global.localStorage && typeof global.localStorage.getItem === 'function') ? global.localStorage : makeMemoryStorage();
    sessionStore = (global.sessionStorage && typeof global.sessionStorage.getItem === 'function') ? global.sessionStorage : makeMemoryStorage();
  }
  initDefaultStorage();

  function setStorage(local, session) {
    localStore = (local && typeof local.getItem === 'function') ? local : makeMemoryStorage();
    sessionStore = (session && typeof session.getItem === 'function') ? session : makeMemoryStorage();
  }

  function loadJSON(store, key, fallback) {
    try {
      var raw = store.getItem(key);
      if (raw === null || raw === undefined || raw === '') return clone(fallback);
      var v = JSON.parse(raw);
      return v == null ? clone(fallback) : v;
    } catch (e) {
      return clone(fallback);
    }
  }
  function saveJSON(store, key, value) {
    try { store.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }
  }
  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return Array.isArray(v) ? [] : {}; }
  }
  function nowIso() { return new Date().toISOString(); }
  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* ---------- 分店 ---------- */
  function ensureStores() {
    var stores = loadJSON(localStore, K.STORES, []);
    if (!Array.isArray(stores) || stores.length === 0) {
      stores = [{ id: 'main', name: '總店', createdAt: nowIso() }];
      saveJSON(localStore, K.STORES, stores);
    }
    return stores;
  }
  function listStores() { return ensureStores(); }

  function addStore(name) {
    name = String(name == null ? '' : name).trim();
    if (!name) return { ok: false, error: '店名不可為空' };
    var stores = ensureStores();
    for (var i = 0; i < stores.length; i++) {
      if (String(stores[i].name) === name) return { ok: false, error: '已有同名分店：' + name };
    }
    var store = { id: uid('ST'), name: name, createdAt: nowIso() };
    stores.push(store);
    saveJSON(localStore, K.STORES, stores);
    return { ok: true, store: clone(store) };
  }

  function storeExists(id) {
    var stores = ensureStores();
    for (var i = 0; i < stores.length; i++) if (stores[i].id === id) return true;
    return false;
  }

  function getCurrentStoreId() {
    var stores = ensureStores();
    var id = localStore.getItem(K.CURRENT_STORE);
    if (id && storeExists(id)) return id;
    var first = stores[0].id;
    if (id !== first) localStore.setItem(K.CURRENT_STORE, first);
    return first;
  }

  function setCurrentStore(id) {
    if (!storeExists(id)) return { ok: false, error: '分店不存在：' + id };
    localStore.setItem(K.CURRENT_STORE, id);
    return { ok: true };
  }

  /* ---------- PIN 雜湊 ---------- */
  function hashPin(pin) {
    var input = 'twBookPos:' + String(pin == null ? '' : pin);
    // node 環境優先使用 node:crypto（同步包成 Promise）
    if (typeof require === 'function') {
      try {
        var nodeCrypto = require('crypto');
        if (nodeCrypto && typeof nodeCrypto.createHash === 'function') {
          var hex = nodeCrypto.createHash('sha256').update(input, 'utf8').digest('hex');
          return Promise.resolve(hex);
        }
      } catch (e) { /* 非 node 環境，落到 webcrypto */ }
    }
    if (global.crypto && global.crypto.subtle && typeof global.TextEncoder === 'function') {
      var data = new TextEncoder().encode(input);
      return global.crypto.subtle.digest('SHA-256', data).then(function (buf) {
        var bytes = new Uint8Array(buf), out = '';
        for (var i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
        return out;
      });
    }
    return Promise.reject(new Error('無可用 SHA-256 實作'));
  }

  /* ---------- 店員 ---------- */
  var ROLES = { admin: true, clerk: true, viewer: true };

  function loadStaffRaw() {
    var arr = loadJSON(localStore, K.STAFF, []);
    return Array.isArray(arr) ? arr : [];
  }
  function saveStaffRaw(arr) { saveJSON(localStore, K.STAFF, arr); }
  function stripPinHash(s) {
    return { id: s.id, name: s.name, role: s.role, storeId: s.storeId || null, createdAt: s.createdAt || null };
  }
  function listStaff() {
    return loadStaffRaw().map(stripPinHash);
  }

  function addStaff(opts) {
    opts = opts || {};
    var name = String(opts.name == null ? '' : opts.name).trim();
    var role = String(opts.role || 'clerk');
    var pin = String(opts.pin == null ? '' : opts.pin);
    var storeId = opts.storeId || null;

    if (!name) return Promise.resolve({ ok: false, error: '姓名不可為空' });
    if (!ROLES[role]) return Promise.resolve({ ok: false, error: '角色僅限 admin/clerk/viewer' });
    if (!/^\d{4,}$|^.{4,}$/.test(pin) || pin.length < 4) return Promise.resolve({ ok: false, error: 'PIN 至少 4 碼' });

    var arr = loadStaffRaw();
    for (var i = 0; i < arr.length; i++) if (arr[i].name === name) return Promise.resolve({ ok: false, error: '已有同名店員：' + name });

    // 第一位店員強制 admin，避免鎖死
    if (arr.length === 0) role = 'admin';

    if (storeId && !storeExists(storeId)) return Promise.resolve({ ok: false, error: '分店不存在：' + storeId });

    return hashPin(pin).then(function (pinHash) {
      var staff = { id: uid('SF'), name: name, role: role, storeId: storeId, pinHash: pinHash, createdAt: nowIso() };
      arr.push(staff);
      saveStaffRaw(arr);
      return { ok: true, staff: stripPinHash(staff) };
    });
  }

  function loginStaff(id, pin) {
    var arr = loadStaffRaw();
    var found = null;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) { found = arr[i]; break; }
    if (!found) return Promise.resolve({ ok: false, error: '找不到該店員' });
    return hashPin(pin).then(function (h) {
      if (h !== found.pinHash) return { ok: false, error: 'PIN 錯誤' };
      sessionStore.setItem(K.CURRENT_STAFF, found.id);
      // 同步舊版角色鍵
      var legacy = found.role === 'admin' ? 'admin' : 'staff';
      try { sessionStore.setItem(K.LEGACY_ROLE, legacy); } catch (e) {}
      return { ok: true, staff: stripPinHash(found) };
    });
  }

  function logoutStaff() {
    sessionStore.removeItem(K.CURRENT_STAFF);
    // QA: 有店員帳號時舊守門（twBookPosRoleV1 缺值預設 admin）不可放行，登出同步為 staff
    try {
      if (loadStaffRaw().length > 0) sessionStore.setItem(K.LEGACY_ROLE, 'staff');
      else sessionStore.removeItem(K.LEGACY_ROLE);
    } catch (e) {}
    return { ok: true };
  }

  function getCurrentStaff() {
    var id = sessionStore.getItem(K.CURRENT_STAFF);
    if (!id) return null;
    var arr = loadStaffRaw();
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return stripPinHash(arr[i]);
    return null;
  }

  function getCurrentRole() {
    var arr = loadStaffRaw();
    if (arr.length === 0) return 'admin'; // 相容舊版：無帳號視為管理員
    var cur = getCurrentStaff();
    if (!cur) return 'viewer';
    return cur.role;
  }

  /* ---------- 權限 ---------- */
  function can(role, action) {
    if (!action) return true;
    if (role === 'admin') return true;
    if (role === 'clerk') {
      return ['view', 'sell', 'editProduct', 'transfer', 'mutate'].indexOf(action) >= 0;
    }
    if (role === 'viewer') {
      return action === 'view';
    }
    return false;
  }

  function classifyAction(elLike) {
    if (!elLike) return null;
    var ds = (elLike.dataset && typeof elLike.dataset === 'object') ? elLike.dataset : {};
    function attr(n) {
      if (typeof elLike.getAttribute === 'function') {
        try { var v = elLike.getAttribute(n); return v == null ? null : v; } catch (e) { return null; }
      }
      return null;
    }
    var rawTokens = [
      ds.perm, ds.action, attr('data-perm'), attr('data-action')
    ].filter(function (v) { return v != null && String(v).trim() !== ''; }).map(function (v) { return String(v).trim(); });

    for (var i = 0; i < rawTokens.length; i++) {
      var t = rawTokens[i];
      var mapped = mapPermToken(t);
      if (mapped) return mapped;
    }

    var text = String(elLike.textContent == null ? '' : elLike.textContent);
    var extra = '';
    if (typeof elLike.getAttribute === 'function') {
      ['onclick', 'title'].forEach(function (n) { try { var v = elLike.getAttribute(n); if (v) extra += ' ' + v; } catch (e) {} });
    }
    var hay = text + ' ' + extra;

    if (hay.indexOf('刪除') >= 0 || /deleteProduct/i.test(hay) || /\bdelete\b/i.test(hay)) return 'delete';
    if (hay.indexOf('匯入還原') >= 0 || hay.indexOf('還原') >= 0) return 'restore';
    if (hay.indexOf('匯出') >= 0) return 'export';
    if (hay.indexOf('匯入') >= 0) return 'import';
    if (hay.indexOf('成本') >= 0) return 'editCost';
    if (/新增|儲存|編輯|執行|確認|結帳|收款|調撥|盤點|退貨|進貨|刪除|移除|取消訂單/.test(hay)) return 'mutate';
    return null;
  }

  function mapPermToken(t) {
    var s = t.toLowerCase();
    if (s === 'delete' || s === 'deleteproduct') return 'delete';
    if (s === 'cost' || s === 'editcost') return 'editCost';
    if (s === 'import') return 'import';
    if (s === 'restore') return 'restore';
    if (s === 'export') return 'export';
    if (s === 'sell') return 'sell';
    if (s === 'transfer') return 'transfer';
    if (s === 'editproduct') return 'editProduct';
    if (s === 'mutate') return 'mutate';
    if (s === 'view') return 'view';
    return null;
  }

  function guardDecision(role, action) {
    if (action === null || action === undefined) return { allow: true };
    if (can(role, action)) return { allow: true };
    return { allow: false, reason: '目前角色（' + role + '）不可執行此操作' };
  }

  /* ---------- 分店庫存 ---------- */
  function loadCatalog() {
    var c = loadJSON(localStore, K.CATALOG, {});
    return (c && typeof c === 'object') ? c : {};
  }
  function saveCatalog(c) { saveJSON(localStore, K.CATALOG, c); }

  function getStoreStock(product, storeId) {
    if (!product || typeof product !== 'object') return 0;
    reconcileStock(product);
    return Number(product.stockByStore[storeId] || 0);
  }

  function ensureStockByStore(product) {
    if (!product || typeof product !== 'object') return product;
    if (!product.stockByStore || typeof product.stockByStore !== 'object') {
      var firstId = getCurrentStoreId();
      var stores = ensureStores();
      var base = (stores[0] && stores[0].id) || firstId || 'main';
      var amount = Number(product.stock || 0);
      var map = {};
      map[base] = isFinite(amount) ? amount : 0;
      product.stockByStore = map;
    }
    return product;
  }

  function syncStock(product) {
    if (!product || typeof product !== 'object') return 0;
    ensureStockByStore(product);
    var total = 0;
    for (var k in product.stockByStore) {
      if (Object.prototype.hasOwnProperty.call(product.stockByStore, k)) {
        var n = Number(product.stockByStore[k] || 0);
        if (!isFinite(n)) n = 0;
        product.stockByStore[k] = n;
        total += n;
      }
    }
    product.stock = total;
    return total;
  }

  // QA: 既有銷售流程只扣 product.stock、不動 stockByStore；對帳把差額歸目前分店，
  // 避免 syncStock 把已售出庫存復活。legacy stock 為總量真相。
  function reconcileStock(product) {
    if (!product || typeof product !== 'object') return product;
    var hadMap = !!(product.stockByStore && typeof product.stockByStore === 'object');
    ensureStockByStore(product);
    if (hadMap) {
      var sum = 0;
      for (var k in product.stockByStore) {
        if (Object.prototype.hasOwnProperty.call(product.stockByStore, k)) sum += Number(product.stockByStore[k] || 0);
      }
      var diff = Number(product.stock || 0) - sum;
      if (diff !== 0) {
        var cur = getCurrentStoreId();
        product.stockByStore[cur] = Number(product.stockByStore[cur] || 0) + diff;
      }
    }
    syncStock(product);
    return product;
  }

  function migrateCatalog() {
    var catalog = loadCatalog();
    var count = 0;
    for (var barcode in catalog) {
      if (!Object.prototype.hasOwnProperty.call(catalog, barcode)) continue;
      var p = catalog[barcode];
      if (!p || typeof p !== 'object') continue;
      reconcileStock(p);
      count++;
    }
    saveCatalog(catalog);
    return { ok: true, count: count };
  }

  /* ---------- 調撥 ---------- */
  var STATUS_TEXT = { pending: '待出庫', shipped: '運送中', received: '已入庫', cancelled: '已取消' };

  function loadTransfers() {
    var arr = loadJSON(localStore, K.TRANSFERS, []);
    if (!Array.isArray(arr)) return [];
    // 舊紀錄無 status 視為 received
    for (var i = 0; i < arr.length; i++) {
      if (!arr[i].status) arr[i].status = 'received';
      if (arr[i].qty != null) arr[i].qty = Number(arr[i].qty) || 0;
    }
    return arr;
  }
  function saveTransfers(arr) { saveJSON(localStore, K.TRANSFERS, arr); }

  function loadLedger() {
    var arr = loadJSON(localStore, K.LEDGER, []);
    return Array.isArray(arr) ? arr : [];
  }
  function appendLedger(entry) {
    var arr = loadLedger();
    arr.push(entry);
    saveJSON(localStore, K.LEDGER, arr);
  }
  function listLedger() { return loadLedger(); }

  function findTransferIndex(arr, id) {
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return i;
    return -1;
  }

  function createTransfer(opts) {
    try {
      opts = opts || {};
      var barcode = String(opts.barcode == null ? '' : opts.barcode).trim();
      var fromId = String(opts.fromStoreId || '');
      var toId = String(opts.toStoreId || '');
      var qty = Number(opts.qty);
      var catalog = loadCatalog();
      var product = catalog[barcode];
      if (!barcode || !product) return { ok: false, error: '找不到商品：' + barcode };
      if (!storeExists(fromId)) return { ok: false, error: '來源分店不存在' };
      if (!storeExists(toId)) return { ok: false, error: '目的分店不存在' };
      if (fromId === toId) return { ok: false, error: '來源與目的分店不可相同' };
      if (!isFinite(qty) || qty <= 0 || Math.floor(qty) !== qty) return { ok: false, error: '數量須為正整數' };
      reconcileStock(product);
      var have = Number(product.stockByStore[fromId] || 0);
      if (have < qty) return { ok: false, error: '來源分店庫存不足（現有 ' + have + '，需要 ' + qty + '）' };

      saveCatalog(catalog);
      var arr = loadTransfers();
      var rec = {
        id: uid('TR'),
        date: nowIso().slice(0, 10),
        createdAt: nowIso(),
        barcode: barcode,
        title: product.title || barcode,
        fromId: fromId,
        toId: toId,
        qty: qty,
        status: 'pending',
        shippedAt: null,
        receivedAt: null,
        note: opts.note ? String(opts.note) : '',
        by: opts.by ? String(opts.by) : ''
      };
      arr.push(rec);
      saveTransfers(arr);
      return { ok: true, transfer: clone(rec) };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  function shipTransfer(id) {
    try {
      var arr = loadTransfers();
      var idx = findTransferIndex(arr, id);
      if (idx < 0) return { ok: false, error: '找不到調撥單' };
      var t = arr[idx];
      if (t.status !== 'pending') return { ok: false, error: '僅待出庫的調撥單可出庫（目前：' + t.status + '）' };
      var catalog = loadCatalog();
      var product = catalog[t.barcode];
      if (!product) return { ok: false, error: '商品不存在' };
      reconcileStock(product);
      var have = Number(product.stockByStore[t.fromId] || 0);
      if (have < t.qty) return { ok: false, error: '來源分店庫存不足（現有 ' + have + '，需要 ' + t.qty + '）' };
      product.stockByStore[t.fromId] = have - t.qty;
      if (product.stockByStore[t.toId] == null) product.stockByStore[t.toId] = 0;
      syncStock(product);
      saveCatalog(catalog);

      t.status = 'shipped';
      t.shippedAt = nowIso();
      saveTransfers(arr);
      appendLedger({
        id: uid('LG'), time: nowIso(), date: nowIso().slice(0, 10), type: 'transfer-out',
        barcode: t.barcode, title: t.title || t.barcode, qty: -t.qty, amount: 0, ref: t.id,
        note: '跨店調撥出庫 ' + t.qty + ' 件',
        fromId: t.fromId, toId: t.toId, storeId: t.fromId, by: t.by || ''
      });
      return { ok: true, transfer: clone(t) };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  function receiveTransfer(id) {
    try {
      var arr = loadTransfers();
      var idx = findTransferIndex(arr, id);
      if (idx < 0) return { ok: false, error: '找不到調撥單' };
      var t = arr[idx];
      if (t.status !== 'shipped') return { ok: false, error: '僅運送中的調撥單可入庫（目前：' + t.status + '）' };
      var catalog = loadCatalog();
      var product = catalog[t.barcode];
      if (!product) return { ok: false, error: '商品不存在' };
      reconcileStock(product);
      product.stockByStore[t.toId] = Number(product.stockByStore[t.toId] || 0) + t.qty;
      syncStock(product);
      saveCatalog(catalog);

      t.status = 'received';
      t.receivedAt = nowIso();
      saveTransfers(arr);
      appendLedger({
        id: uid('LG'), time: nowIso(), date: nowIso().slice(0, 10), type: 'transfer-in',
        barcode: t.barcode, title: t.title || t.barcode, qty: t.qty, amount: 0, ref: t.id,
        note: '跨店調撥入庫 ' + t.qty + ' 件',
        fromId: t.fromId, toId: t.toId, storeId: t.toId, by: t.by || ''
      });
      return { ok: true, transfer: clone(t) };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  function cancelTransfer(id) {
    try {
      var arr = loadTransfers();
      var idx = findTransferIndex(arr, id);
      if (idx < 0) return { ok: false, error: '找不到調撥單' };
      var t = arr[idx];
      if (t.status === 'pending') {
        t.status = 'cancelled';
        t.cancelledAt = nowIso();
        saveTransfers(arr);
        return { ok: true, transfer: clone(t) };
      }
      if (t.status === 'shipped') {
        var catalog = loadCatalog();
        var product = catalog[t.barcode];
        if (!product) return { ok: false, error: '商品不存在' };
        reconcileStock(product);
        product.stockByStore[t.fromId] = Number(product.stockByStore[t.fromId] || 0) + t.qty;
        if (product.stockByStore[t.toId] == null) product.stockByStore[t.toId] = 0;
        syncStock(product);
        saveCatalog(catalog);
        t.status = 'cancelled';
        t.cancelledAt = nowIso();
        saveTransfers(arr);
        appendLedger({
          id: uid('LG'), time: nowIso(), date: nowIso().slice(0, 10), type: 'transfer-cancel',
          barcode: t.barcode, title: t.title || t.barcode, qty: t.qty, amount: 0, ref: t.id,
          note: '跨店調撥取消退回 ' + t.qty + ' 件',
          fromId: t.fromId, toId: t.toId, storeId: t.fromId, by: t.by || ''
        });
        return { ok: true, transfer: clone(t) };
      }
      return { ok: false, error: '此狀態不可取消：' + t.status };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  function listTransfers() { return loadTransfers(); }

  /* ---------- 瀏覽器 UI ---------- */
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var uiInited = false;
  function hasDocument() { return typeof global.document !== 'undefined' && global.document && typeof global.document.createElement === 'function'; }

  function showMessage(msg) {
    try {
      if (typeof global.showStatus === 'function') { global.showStatus(msg); return; }
    } catch (e) {}
    if (global.alert) { try { global.alert(msg); return; } catch (e2) {} }
    if (global.console && global.console.warn) global.console.warn(msg);
  }

  function applyCostGuard() {
    if (!hasDocument()) return;
    var role = getCurrentRole();
    var lock = (role === 'clerk' || role === 'viewer');
    var inputs = global.document.querySelectorAll('input');
    for (var i = 0; i < inputs.length; i++) {
      var el = inputs[i];
      if (el.getAttribute && el.getAttribute('data-ms-panel')) continue;
      var hay = ((el.id || '') + ' ' + (el.name || '') + ' ' + (el.placeholder || '')).toLowerCase();
      if (hay.indexOf('cost') >= 0 || hay.indexOf('成本') >= 0) {
        if (lock) {
          el.disabled = true;
          el.title = '目前角色不可修改成本';
        } else {
          el.disabled = false;
          if (el.title === '目前角色不可修改成本') el.title = '';
        }
      }
    }
  }

  function panelHtml() {
    var stores = listStores();
    var curStoreId = getCurrentStoreId();
    var curStaff = getCurrentStaff();
    var role = getCurrentRole();
    var staff = listStaff();
    var catalog = loadCatalog();
    var transfers = listTransfers().slice(-20).reverse();
    var storesMap = {};
    stores.forEach(function (s) { storesMap[s.id] = s.name; });

    var isAdmin = role === 'admin';
    var canTransfer = can(role, 'transfer');

    var storeOpts = stores.map(function (s) {
      return '<option value="' + escapeHtml(s.id) + '"' + (s.id === curStoreId ? ' selected' : '') + '>' + escapeHtml(s.name) + '</option>';
    }).join('');

    var staffLoginOpts = '<option value="">— 選擇店員 —</option>' + staff.map(function (s) {
      return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.name) + '（' + escapeHtml(s.role) + '）</option>';
    }).join('');

    var prodOpts = '<option value="">— 選擇商品 —</option>' + Object.keys(catalog).map(function (bc) {
      var p = catalog[bc];
      var have = getStoreStock(p, curStoreId);
      return '<option value="' + escapeHtml(bc) + '">' + escapeHtml((p.title || bc) + '（' + bc + '）本店庫存 ' + have) + '</option>';
    }).join('');

    var transferRows = transfers.map(function (t) {
      var fromName = storesMap[t.fromId] || t.fromId;
      var toName = storesMap[t.toId] || t.toId;
      var st = STATUS_TEXT[t.status] || t.status;
      var actions = '';
      if (t.status === 'pending') {
        actions = '<button data-ms-panel="1" data-ms-act="ship" data-id="' + escapeHtml(t.id) + '"' + (canTransfer ? '' : ' disabled') + '>出庫</button> ' +
                  '<button data-ms-panel="1" data-ms-act="cancel" data-id="' + escapeHtml(t.id) + '"' + (canTransfer ? '' : ' disabled') + '>取消</button>';
      } else if (t.status === 'shipped') {
        actions = '<button data-ms-panel="1" data-ms-act="receive" data-id="' + escapeHtml(t.id) + '"' + (canTransfer ? '' : ' disabled') + '>入庫確認</button> ' +
                  '<button data-ms-panel="1" data-ms-act="cancel" data-id="' + escapeHtml(t.id) + '"' + (canTransfer ? '' : ' disabled') + '>取消</button>';
      }
      return '<tr>' +
        '<td>' + escapeHtml(t.title || t.barcode) + '</td>' +
        '<td>' + escapeHtml(fromName) + ' → ' + escapeHtml(toName) + '</td>' +
        '<td>' + escapeHtml(String(t.qty)) + '</td>' +
        '<td>' + escapeHtml(st) + '</td>' +
        '<td>' + actions + '</td>' +
      '</tr>';
    }).join('');

    var identity = curStaff
      ? ('已登入：' + escapeHtml(curStaff.name) + '（' + escapeHtml(curStaff.role) + '）')
      : (staff.length === 0 ? '尚無店員帳號（相容模式：管理員）' : '未登入（唯讀）');

    return '' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
        '<strong>多店／權限</strong>' +
        '<button data-ms-panel="1" data-ms-act="close">關閉</button>' +
      '</div>' +
      '<div style="margin-bottom:8px;">身分：' + identity + '　角色：' + escapeHtml(role) + '</div>' +

      '<fieldset style="margin:0 0 8px;padding:6px;"><legend>目前分店</legend>' +
        '<select data-ms-panel="1" data-ms-field="currentStore" style="width:100%;">' + storeOpts + '</select>' +
        '<div style="margin-top:4px;display:flex;gap:4px;">' +
          '<input data-ms-panel="1" data-ms-field="newStoreName" placeholder="新增分店名稱" style="flex:1;"' + (isAdmin ? '' : ' disabled') + '>' +
          '<button data-ms-panel="1" data-ms-act="addStore"' + (isAdmin ? '' : ' disabled') + '>新增分店</button>' +
        '</div>' +
        (isAdmin ? '' : '<div style="font-size:11px;color:#a00;">僅管理員可新增分店</div>') +
      '</fieldset>' +

      '<fieldset style="margin:0 0 8px;padding:6px;"><legend>店員登入</legend>' +
        '<select data-ms-panel="1" data-ms-field="loginStaff" style="width:100%;">' + staffLoginOpts + '</select>' +
        '<div style="margin-top:4px;display:flex;gap:4px;">' +
          '<input data-ms-panel="1" data-ms-field="loginPin" type="password" placeholder="PIN" style="flex:1;">' +
          '<button data-ms-panel="1" data-ms-act="login">登入</button>' +
          '<button data-ms-panel="1" data-ms-act="logout">登出</button>' +
        '</div>' +
      '</fieldset>' +

      '<fieldset style="margin:0 0 8px;padding:6px;"><legend>新增店員</legend>' +
        '<div style="display:flex;flex-wrap:wrap;gap:4px;">' +
          '<input data-ms-panel="1" data-ms-field="staffName" placeholder="姓名" style="flex:1 1 80px;"' + (isAdmin ? '' : ' disabled') + '>' +
          '<select data-ms-panel="1" data-ms-field="staffRole" style="flex:0 0 90px;"' + (isAdmin ? '' : ' disabled') + '>' +
            '<option value="admin">admin</option>' +
            '<option value="clerk" selected>clerk</option>' +
            '<option value="viewer">viewer</option>' +
          '</select>' +
          '<input data-ms-panel="1" data-ms-field="staffPin" type="password" placeholder="PIN(4+)" style="flex:1 1 80px;"' + (isAdmin ? '' : ' disabled') + '>' +
          '<button data-ms-panel="1" data-ms-act="addStaff"' + (isAdmin ? '' : ' disabled') + '>新增</button>' +
        '</div>' +
        (isAdmin ? '' : '<div style="font-size:11px;color:#a00;">僅管理員可新增店員</div>') +
      '</fieldset>' +

      '<fieldset style="margin:0 0 8px;padding:6px;"><legend>建立調撥單</legend>' +
        '<select data-ms-panel="1" data-ms-field="trBarcode" style="width:100%;">' + prodOpts + '</select>' +
        '<div style="margin-top:4px;display:flex;gap:4px;">' +
          '<select data-ms-panel="1" data-ms-field="trFrom" style="flex:1;">' + storeOpts + '</select>' +
          '<span>→</span>' +
          '<select data-ms-panel="1" data-ms-field="trTo" style="flex:1;">' + storeOpts + '</select>' +
        '</div>' +
        '<div style="margin-top:4px;display:flex;gap:4px;">' +
          '<input data-ms-panel="1" data-ms-field="trQty" type="number" min="1" step="1" placeholder="數量" style="flex:1;">' +
          '<button data-ms-panel="1" data-ms-act="createTransfer"' + (canTransfer ? '' : ' disabled') + '>建立</button>' +
        '</div>' +
      '</fieldset>' +

      '<fieldset style="margin:0;padding:6px;"><legend>調撥單（最近 20 筆）</legend>' +
        '<table style="width:100%;border-collapse:collapse;font-size:12px;">' +
          '<thead><tr><th align="left">書名</th><th align="left">流向</th><th align="left">數量</th><th align="left">狀態</th><th align="left">操作</th></tr></thead>' +
          '<tbody>' + (transferRows || '<tr><td colspan="5" style="color:#888;">暫無資料</td></tr>') + '</tbody>' +
        '</table>' +
      '</fieldset>';
  }

  function renderPanel(panel) {
    if (!panel) return;
    panel.innerHTML = panelHtml();
    // 面板內元素重繪後重新套用成本守門（僅外部 input 需鎖，面板自身已依角色 disabled）
    applyCostGuard();
    bindPanelEvents(panel);
  }

  function findPanel() {
    if (!hasDocument()) return null;
    return global.document.getElementById('twMsPanel');
  }

  function ensureFloatingButton() {
    if (!hasDocument()) return;
    if (global.document.getElementById('twMsFloatBtn')) return;
    var btn = global.document.createElement('button');
    btn.id = 'twMsFloatBtn';
    btn.setAttribute('data-ms-panel', '1');
    btn.textContent = '多店/權限';
    btn.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483646;padding:8px 12px;background:#2458a6;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.3);';
    btn.addEventListener('click', function () {
      var panel = findPanel();
      if (!panel) { createPanel(); return; } // 首次建立即顯示，不要立刻被下方 toggle 隱藏（QA 修復）
      if (panel) {
        var open = panel.style.display !== 'none';
        panel.style.display = open ? 'none' : 'block';
        if (!open) renderPanel(panel);
      }
    });
    (global.document.body || global.document.documentElement).appendChild(btn);
  }

  function createPanel() {
    if (!hasDocument()) return null;
    if (findPanel()) return findPanel();
    var panel = global.document.createElement('div');
    panel.id = 'twMsPanel';
    panel.setAttribute('data-ms-panel', '1');
    panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:420px;max-width:calc(100vw - 32px);max-height:70vh;overflow:auto;background:#fff;color:#222;border:1px solid #ccc;border-radius:8px;padding:10px;box-shadow:0 4px 18px rgba(0,0,0,.28);font-size:13px;display:block;';
    (global.document.body || global.document.documentElement).appendChild(panel);
    renderPanel(panel);
    return panel;
  }

  function bindPanelEvents(panel) {
    // 委派：使用 onchange/onclick 綁在面板上（重繪時重綁，先清除舊的）
    panel.onchange = function (ev) {
      var el = ev.target;
      if (!el || !el.getAttribute) return;
      var field = el.getAttribute('data-ms-field');
      if (field === 'currentStore') {
        var r = setCurrentStore(el.value);
        if (r.ok) showMessage('已切換分店');
        renderPanel(panel);
      }
    };
    panel.onclick = function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-ms-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-ms-act');
      var id = btn.getAttribute('data-id');
      function val(f) {
        var el = panel.querySelector('[data-ms-field="' + f + '"]');
        return el ? el.value : '';
      }
      if (act === 'close') {
        panel.style.display = 'none';
      } else if (act === 'addStore') {
        if (!can(getCurrentRole(), 'manageStores')) { showMessage('僅管理員可新增分店'); return; }
        var name = val('newStoreName');
        var res = addStore(name);
        showMessage(res.ok ? '已新增分店：' + res.store.name : res.error);
        renderPanel(panel);
      } else if (act === 'login') {
        var sid = val('loginStaff');
        var pin = val('loginPin');
        if (!sid) { showMessage('請選擇店員'); return; }
        loginStaff(sid, pin).then(function (r) {
          showMessage(r.ok ? '登入成功' : r.error);
          applyCostGuard();
          renderPanel(panel);
        });
      } else if (act === 'logout') {
        logoutStaff();
        showMessage('已登出');
        applyCostGuard();
        renderPanel(panel);
      } else if (act === 'addStaff') {
        if (!can(getCurrentRole(), 'manageStaff')) { showMessage('僅管理員可新增店員'); return; }
        var nm = val('staffName'), rl = val('staffRole'), pn = val('staffPin');
        addStaff({ name: nm, role: rl, pin: pn }).then(function (r) {
          showMessage(r.ok ? '已新增店員：' + r.staff.name + '（' + r.staff.role + '）' : r.error);
          renderPanel(panel);
        });
      } else if (act === 'createTransfer' || act === 'ship' || act === 'receive' || act === 'cancel') {
        if (!can(getCurrentRole(), 'transfer')) { showMessage('目前角色（' + getCurrentRole() + '）不可執行調撥'); return; }
        if (act === 'createTransfer') {
        var cur = getCurrentStaff();
        var r2 = createTransfer({
          barcode: val('trBarcode'),
          fromStoreId: val('trFrom'),
          toStoreId: val('trTo'),
          qty: parseInt(val('trQty'), 10),
          by: cur ? cur.name : ''
        });
        showMessage(r2.ok ? '已建立調撥單' : r2.error);
        renderPanel(panel);
        } else if (act === 'ship') {
        var r3 = shipTransfer(id);
        showMessage(r3.ok ? '已出庫' : r3.error);
        renderPanel(panel);
      } else if (act === 'receive') {
        var r4 = receiveTransfer(id);
        showMessage(r4.ok ? '已入庫' : r4.error);
        renderPanel(panel);
      } else if (act === 'cancel') {
        var r5 = cancelTransfer(id);
        showMessage(r5.ok ? '已取消' : r5.error);
        renderPanel(panel);
        }
      }
    };
  }

  function injectClickGuard() {
    if (!hasDocument() || global.__twMsClickGuardBound) return;
    global.__twMsClickGuardBound = true;
    global.document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || typeof t.closest !== 'function') return;
      var el = t.closest('button,a,input[type=submit],input[type=button]');
      if (!el) return;
      if (el.closest && el.closest('#twMsPanel')) return;
      if (el.getAttribute && el.getAttribute('data-ms-panel')) return;
      var action = classifyAction(el);
      var role = getCurrentRole();
      var dec = guardDecision(role, action);
      if (!dec.allow) {
        try { ev.preventDefault(); } catch (e) {}
        try { ev.stopPropagation(); } catch (e) {}
        try { ev.stopImmediatePropagation(); } catch (e) {}
        showMessage(dec.reason);
      }
    }, true);
  }

  function init() {
    if (!hasDocument()) return { ok: false, error: 'no-document' };
    ensureStores();
    migrateCatalog();
    getCurrentStoreId();
    if (uiInited && findPanel()) { applyCostGuard(); return { ok: true }; }
    injectClickGuard();
    ensureFloatingButton();
    applyCostGuard();
    uiInited = true;
    return { ok: true };
  }

  /* ---------- 匯出 ---------- */
  var api = {
    KEYS: K,
    setStorage: setStorage,
    ensureStores: ensureStores,
    listStores: listStores,
    addStore: addStore,
    getCurrentStoreId: getCurrentStoreId,
    setCurrentStore: setCurrentStore,
    hashPin: hashPin,
    addStaff: addStaff,
    listStaff: listStaff,
    loginStaff: loginStaff,
    logoutStaff: logoutStaff,
    getCurrentStaff: getCurrentStaff,
    getCurrentRole: getCurrentRole,
    can: can,
    classifyAction: classifyAction,
    guardDecision: guardDecision,
    ensureStockByStore: ensureStockByStore,
    reconcileStock: reconcileStock,
    syncStock: syncStock,
    getStoreStock: getStoreStock,
    migrateCatalog: migrateCatalog,
    createTransfer: createTransfer,
    shipTransfer: shipTransfer,
    receiveTransfer: receiveTransfer,
    cancelTransfer: cancelTransfer,
    listTransfers: listTransfers,
    listLedger: listLedger,
    STATUS_TEXT: STATUS_TEXT,
    init: init,
    applyCostGuard: applyCostGuard,
    escapeHtml: escapeHtml
  };

  global.TwBookMultiStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  /* ---------- 瀏覽器自動啟動 ---------- */
  if (hasDocument()) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', function () { try { init(); } catch (e) {} });
    } else {
      try { init(); } catch (e) {}
    }
  }

  /* ---------- node 自測 ---------- */
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    (async function () {
      var assert = require('assert');
      var passed = 0;
      function ok(name) { passed++; }

      // 注入 mock storage
      function mockStorage() {
        var m = Object.create(null);
        return {
          getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
          setItem: function (k, v) { m[k] = String(v); },
          removeItem: function (k) { delete m[k]; },
          _dump: function () { var o = {}; for (var k in m) o[k] = m[k]; return Object.keys(o).map(function (k) { return k + '=' + o[k]; }).join('|'); }
        };
      }
      var loc = mockStorage(), ses = mockStorage();
      setStorage(loc, ses);

      // 1. 分店
      var st = ensureStores();
      assert.strictEqual(st.length, 1);
      assert.strictEqual(st[0].id, 'main');
      assert.strictEqual(st[0].name, '總店');
      ok('ensureStores');
      var a1 = addStore('板橋店');
      assert.strictEqual(a1.ok, true);
      assert.ok(/^ST/.test(a1.store.id));
      var a2 = addStore('板橋店');
      assert.strictEqual(a2.ok, false);
      assert.ok(a2.error.indexOf('同名') >= 0);
      var a3 = addStore('   ');
      assert.strictEqual(a3.ok, false);
      ok('addStore/重名擋下');
      assert.strictEqual(setCurrentStore(a1.store.id).ok, true);
      assert.strictEqual(getCurrentStoreId(), a1.store.id);
      assert.strictEqual(setCurrentStore('NOT_EXIST').ok, false);
      assert.strictEqual(getCurrentStoreId(), a1.store.id);
      ok('setCurrentStore');

      // 2. 店員與 PIN
      var r1 = await addStaff({ name: '阿明', role: 'clerk', pin: '1234' });
      assert.strictEqual(r1.ok, true);
      assert.strictEqual(r1.staff.role, 'admin'); // 第一位強制 admin
      ok('第一位強制 admin');
      assert.ok(loc._dump().indexOf('1234') < 0, 'PIN 明文不得出現於 localStorage');
      assert.ok(loc._dump().indexOf('pinHash') >= 0);
      ok('PIN 明文不外洩');
      var r2 = await addStaff({ name: '小美', role: 'clerk', pin: '5678' });
      assert.strictEqual(r2.ok, true);
      assert.strictEqual(r2.staff.role, 'clerk');
      var dup = await addStaff({ name: '小美', role: 'viewer', pin: '0000' });
      assert.strictEqual(dup.ok, false);
      var badPin = await addStaff({ name: '小王', role: 'clerk', pin: '12' });
      assert.strictEqual(badPin.ok, false);
      var badRole = await addStaff({ name: '小李', role: 'boss', pin: '1234' });
      assert.strictEqual(badRole.ok, false);
      ok('addStaff 驗證');
      var listed = listStaff();
      listed.forEach(function (s) { assert.strictEqual(s.pinHash, undefined); });
      ok('listStaff 剝除 pinHash');

      assert.strictEqual(getCurrentRole(), 'viewer'); // 有帳號未登入
      var lBad = await loginStaff(r2.staff.id, '0000');
      assert.strictEqual(lBad.ok, false);
      var lGood = await loginStaff(r2.staff.id, '5678');
      assert.strictEqual(lGood.ok, true);
      assert.strictEqual(getCurrentRole(), 'clerk');
      assert.strictEqual(ses.getItem(K.LEGACY_ROLE), 'staff');
      assert.ok(ses.getItem(K.CURRENT_STAFF));
      ok('loginStaff');
      logoutStaff();
      assert.strictEqual(getCurrentRole(), 'viewer');
      assert.strictEqual(ses.getItem(K.CURRENT_STAFF), null);
      ok('logoutStaff 後為 viewer');

      // 3. 權限矩陣
      assert.strictEqual(can('clerk', 'delete'), false);
      assert.strictEqual(can('clerk', 'editCost'), false);
      assert.strictEqual(can('clerk', 'import'), false);
      assert.strictEqual(can('clerk', 'restore'), false);
      assert.strictEqual(can('clerk', 'sell'), true);
      assert.strictEqual(can('clerk', 'transfer'), true);
      assert.strictEqual(can('clerk', 'mutate'), true);
      assert.strictEqual(can('viewer', 'view'), true);
      assert.strictEqual(can('viewer', 'mutate'), false);
      assert.strictEqual(can('viewer', 'sell'), false);
      assert.strictEqual(can('admin', 'delete'), true);
      assert.strictEqual(guardDecision('viewer', null).allow, true);
      assert.strictEqual(guardDecision('viewer', 'mutate').allow, false);
      assert.ok(guardDecision('viewer', 'mutate').reason.indexOf('viewer') >= 0);
      ok('can/guardDecision');

      function fake(text, ds) {
        return { dataset: ds || {}, textContent: text, getAttribute: function () { return null; } };
      }
      assert.strictEqual(classifyAction(fake('刪除商品')), 'delete');
      assert.strictEqual(classifyAction(fake('匯入還原')), 'restore');
      assert.strictEqual(classifyAction(fake('匯入資料')), 'import');
      assert.strictEqual(classifyAction(fake('匯出報表')), 'export');
      assert.strictEqual(classifyAction(fake('修改成本')), 'editCost');
      assert.strictEqual(classifyAction(fake('結帳')), 'mutate');
      assert.strictEqual(classifyAction(fake('查詢')), null);
      assert.strictEqual(classifyAction(fake('', { perm: 'cost' })), 'editCost');
      assert.strictEqual(classifyAction(fake('', { action: 'delete' })), 'delete');
      ok('classifyAction');

      // 4. 分店庫存 + migrate
      var cat = {};
      cat['9786269316106'] = { title: '測試書', stock: 10, cost: 300 };
      saveJSON(localStore, K.CATALOG, cat);
      var mg = migrateCatalog();
      assert.strictEqual(mg.ok, true);
      assert.strictEqual(mg.count, 1);
      var c2 = loadCatalog();
      var prod = c2['9786269316106'];
      var sum = 0;
      for (var kk in prod.stockByStore) sum += prod.stockByStore[kk];
      assert.strictEqual(sum, 10);
      assert.strictEqual(prod.stock, 10);
      assert.strictEqual(getStoreStock(prod, 'main'), 10);
      ok('migrateCatalog/stockByStore');

      // 5. 調撥流程
      var branchId = a1.store.id;
      var over = createTransfer({ barcode: '9786269316106', fromStoreId: 'main', toStoreId: branchId, qty: 99 });
      assert.strictEqual(over.ok, false);
      assert.ok(over.error.indexOf('庫存不足') >= 0);
      ok('超量擋下');

      var t1 = createTransfer({ barcode: '9786269316106', fromStoreId: 'main', toStoreId: branchId, qty: 4, by: '阿明' });
      assert.strictEqual(t1.ok, true);
      assert.strictEqual(t1.transfer.status, 'pending');
      // 建立後尚未扣庫存
      var c3 = loadCatalog();
      assert.strictEqual(getStoreStock(c3['9786269316106'], 'main'), 10);
      var sh = shipTransfer(t1.transfer.id);
      assert.strictEqual(sh.ok, true);
      var c4 = loadCatalog();
      var p4 = c4['9786269316106'];
      assert.strictEqual(getStoreStock(p4, 'main'), 6);
      assert.strictEqual(getStoreStock(p4, branchId), 0);
      assert.strictEqual(p4.stock, 6); // 在途 4 不計入現貨，總現貨 6
      ok('ship 後來源 6、目的 0');
      var rc = receiveTransfer(t1.transfer.id);
      assert.strictEqual(rc.ok, true);
      var c5 = loadCatalog();
      var p5 = c5['9786269316106'];
      assert.strictEqual(getStoreStock(p5, branchId), 4);
      assert.strictEqual(getStoreStock(p5, 'main'), 6);
      assert.strictEqual(p5.stock, 10);
      ok('receive 後總和守恆 10');

      // 第二筆：ship 後 cancel 回補
      var t2 = createTransfer({ barcode: '9786269316106', fromStoreId: 'main', toStoreId: branchId, qty: 2 });
      assert.strictEqual(t2.ok, true);
      assert.strictEqual(shipTransfer(t2.transfer.id).ok, true);
      var c6 = loadCatalog();
      assert.strictEqual(getStoreStock(c6['9786269316106'], 'main'), 4);
      var cn = cancelTransfer(t2.transfer.id);
      assert.strictEqual(cn.ok, true);
      var c7 = loadCatalog();
      assert.strictEqual(getStoreStock(c7['9786269316106'], 'main'), 6);
      assert.strictEqual(c7['9786269316106'].stock, 10);
      ok('shipped 取消回補、總和守恆');

      var lg = listLedger();
      var hasOut = lg.some(function (e) { return e.type === 'transfer-out'; });
      var hasIn = lg.some(function (e) { return e.type === 'transfer-in'; });
      var hasCancel = lg.some(function (e) { return e.type === 'transfer-cancel'; });
      assert.ok(hasOut && hasIn && hasCancel);
      ok('ledger 紀錄');
      // 錯誤狀態擋下
      assert.strictEqual(shipTransfer('NOPE').ok, false);
      assert.strictEqual(receiveTransfer(t2.transfer.id).ok, false); // cancelled
      assert.strictEqual(cancelTransfer(t2.transfer.id).ok, false);
      ok('錯誤狀態擋下');

      // QA: 銷售只扣 stock（10->8）後 migrate 對帳歸目前分店，不得復活已售庫存
      setCurrentStore('main');
      var c8 = loadCatalog();
      c8['9786269316106'].stock = 8; // main 6 + branch 4 = 10，模擬本店售出 2
      saveJSON(localStore, K.CATALOG, c8);
      migrateCatalog();
      var c9 = loadCatalog();
      assert.strictEqual(c9['9786269316106'].stock, 8);
      assert.strictEqual(getStoreStock(c9['9786269316106'], 'main'), 4);
      assert.strictEqual(getStoreStock(c9['9786269316106'], branchId), 4);
      ok('銷售對帳不復活庫存');
      // QA: 登出後舊角色鍵同步 staff，舊守門不預設 admin
      var lAdmin = await loginStaff(r1.staff.id, '1234');
      assert.strictEqual(lAdmin.ok, true);
      assert.strictEqual(ses.getItem(K.LEGACY_ROLE), 'admin');
      logoutStaff();
      assert.strictEqual(ses.getItem(K.LEGACY_ROLE), 'staff');
      assert.strictEqual(getCurrentRole(), 'viewer');
      ok('登出同步舊角色鍵');

      console.log('next-multistore self-test PASS (' + passed + ' checks)');
    })().catch(function (err) {
      console.error('next-multistore self-test FAIL:', err && err.stack || err);
      throw err;
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
