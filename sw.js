/* sw.js — 模組5 PWA Service Worker：離線快取四頁＋next-*.js
   作者: 🐧QQ團 deepseek-v4.1-flash 產出 strategyFor（原樣，credit 0）；快取策略實作與自測由 PM 組裝。
   策略: 頁面（navigate/.html）network-first（線上拿最新、離線回快取、再不行回 index.html）；
         靜態（.js/.css/manifest/icon）cache-first（命中直接用，背景不更新——改版須升 CACHE_NAME 版本）；
         其他（API/跨域/非 GET）network-only，不攔截，Supabase/LINE 等請求不受影響。
   ⚠️ 每次推新版四頁或 next-*.js 後，PM 須把 CACHE_NAME 版本 +1，否則 cache-first 的舊 JS 不會更新。 */
'use strict';
var CACHE_NAME = 'tw-book-pos-v10';
var PRECACHE_URLS = [
  './', 'index.html', 'admin.html', 'shop.html', 'mobile.html',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'covers.js',
  'next-ai.js', 'next-autosync.js', 'next-backend.js', 'next-einvoice.js',
  'next-golive.js', 'next-import.js', 'next-import-wizard.js', 'next-line.js',
  'next-mobile.js', 'next-multistore.js', 'next-pwa.js', 'next-realtime.js',
  'next-dashboard.js', 'next-line-wizard.js', 'supabase-sync.js',
  './next-realtime-check.js',
  './next-perf.js',
  './next-golive-final.js',
  './next-line-golive.js',
  './next-shop-ux.js', 'next-logistics.js', 'next19-core.js', 'next-ean13.js', 'next-cas.js', 'next-import-partners.js', 'next-contract.js',
];

/* --- deepseek-v4.1-flash 產出（原樣） --- */
function strategyFor(u,m){u=String(u).split("?")[0];if(m==="navigate"||u.endsWith("/")||u.endsWith(".html"))return"network-first";return /\.(js|css|webmanifest|png|svg|jpg|ico)$/.test(u)?"cache-first":"network-only"}

if (typeof module === 'object' && module.exports) {
  module.exports = { CACHE_NAME: CACHE_NAME, PRECACHE_URLS: PRECACHE_URLS, strategyFor: strategyFor };
} else if (typeof self !== 'undefined' && self.addEventListener) {
  self.addEventListener('install', function (event) {
    event.waitUntil(
      caches.open(CACHE_NAME).then(function (cache) {
        /* 逐一 add、容忍單檔 404，避免 addAll 全有全無導致整包安裝失敗 */
        return Promise.all(PRECACHE_URLS.map(function (url) {
          return cache.add(url).catch(function () { /* 缺檔略過，runtime 再補 */ });
        }));
      }).then(function () { return self.skipWaiting(); })
    );
  });

  self.addEventListener('activate', function (event) {
    event.waitUntil(
      caches.keys().then(function (names) {
        return Promise.all(names.filter(function (n) { return n !== CACHE_NAME; })
          .map(function (n) { return caches.delete(n); }));
      }).then(function () { return self.clients.claim(); })
    );
  });

  self.addEventListener('fetch', function (event) {
    var req = event.request;
    if (req.method !== 'GET') return;
    var url;
    try { url = new URL(req.url); } catch (_) { return; }
    if (url.origin !== self.location.origin) return; /* 跨域（Supabase/LINE/CDN）不攔 */
    var strategy = strategyFor(url.pathname, req.mode);
    if (strategy === 'network-only') return;

    if (strategy === 'network-first') {
      event.respondWith(
        fetch(req).then(function (res) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); });
          return res;
        }).catch(function () {
          return caches.match(req, { ignoreSearch: true }).then(function (hit) {
            return hit || caches.match('index.html');
          });
        })
      );
      return;
    }
    /* cache-first */
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); });
          }
          return res;
        });
      })
    );
  });
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const sw = module.exports;
  assert.strictEqual(sw.strategyFor('/tw-book-pos/index.html', 'navigate'), 'network-first');
  assert.strictEqual(sw.strategyFor('/tw-book-pos/', ''), 'network-first');
  assert.strictEqual(sw.strategyFor('/admin.html?v=2', ''), 'network-first');
  assert.strictEqual(sw.strategyFor('/next-golive.js', ''), 'cache-first');
  assert.strictEqual(sw.strategyFor('/manifest.webmanifest', ''), 'cache-first');
  assert.strictEqual(sw.strategyFor('/icon-512.png', ''), 'cache-first');
  assert.strictEqual(sw.strategyFor('/rest/v1/tw_book_pos_sync', ''), 'network-only');
  assert.strictEqual(sw.strategyFor('/api/orders', ''), 'network-only');
  for (const page of ['index.html', 'admin.html', 'shop.html', 'mobile.html']) {
    assert.ok(sw.PRECACHE_URLS.includes(page), 'precache 缺 ' + page);
  }
  for (const js of ['next-golive.js', 'next-pwa.js', 'covers.js']) {
    assert.ok(sw.PRECACHE_URLS.includes(js), 'precache 缺 ' + js);
  }
  /* precache 清單每個檔案須真的存在（./ 除外），防打錯字名導致離線缺檔 */
  for (const u of sw.PRECACHE_URLS) {
    if (u === './') continue;
    assert.ok(fs.existsSync(path.join(__dirname, u)), 'precache 檔案不存在: ' + u);
  }
  console.log('sw self-test PASS (strategy network-first pages/cache-first static/network-only api, precache 4 pages + next-*.js all exist, cache=' + sw.CACHE_NAME + ')');
}
