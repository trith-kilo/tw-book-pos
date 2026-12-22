'use strict';
/**
 * next-realtime-precheck.js — NEXT19 V1 假雙裝置預驗（node 模擬，非真機）
 *
 * 目的：在 Jesus 手機真雙裝置實測前，先用兩個獨立 storage + 兩個
 * createRealtime 實例 + 假雲端 bus，驗證 next-realtime.js 的雙向套用、
 * echo 跳過、stale/dirty/DELETE/非 syncable key 防護、debounce 合併、
 * 斷線重連與「漏事件無 replay、需手動 pull 追平」的已知限制。
 *
 * 誠實限制：本檔不連 Supabase、不開真 WebSocket、不驗 RLS/publication/
 * 真延遲/手機瀏覽器行為。PASS 只代表本機邏輯預驗通過，不等於雙裝置實測 PASS。
 * 執行：node next-realtime-precheck.js
 */
const assert = require('assert');
const RT = require('./next-realtime.js');

let passed = 0;
function ok(cond, name) { assert.ok(cond, name); passed++; console.log('PASS ' + name); }

function memStorage() {
  const m = {};
  return {
    get length() { return Object.keys(m).length; },
    key(i) { return Object.keys(m)[i]; },
    getItem(k) { return k in m ? m[k] : null; },
    setItem(k, v) { m[k] = String(v); },
    removeItem(k) { delete m[k]; },
    _m: m
  };
}

/* 手動 timer：setTimeout 排隊，runTimers() 依序觸發（清掉已 clear 者） */
function manualTimers() {
  const queue = [];
  return {
    setTimeoutImpl(fn, ms) { const t = { fn, ms, cleared: false }; queue.push(t); return t; },
    clearTimeoutImpl(t) { if (t) t.cleared = true; },
    setIntervalImpl(fn, ms) { return { fn, ms, interval: true }; },
    clearIntervalImpl() {},
    run() {
      let guard = 0;
      while (queue.length && guard++ < 100) {
        const t = queue.shift();
        if (!t.cleared && t.fn) t.fn();
      }
    },
    pendingMs() { return queue.filter(t => !t.cleared).map(t => t.ms); }
  };
}

let clockMs = Date.parse('2026-12-22T10:00:00Z');
function tick(sec) { clockMs += sec * 1000; return new Date(clockMs).toISOString(); }

/* 一台假裝置：獨立 storage、獨立 mock WebSocket、獨立 timers */
function makeDevice(name) {
  const storage = memStorage();
  storage.setItem(RT.SESSION_KEY, JSON.stringify({
    access_token: 'fake-token-' + name, // 假 token，僅供 sessionState 判 valid
    expires_at: Math.floor(clockMs / 1000) + 3600
  }));
  const timers = manualTimers();
  const sockets = [];
  function MockWS(url) {
    this.url = url; this.readyState = 0;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this._sent = []; sockets.push(this);
  }
  MockWS.prototype.send = function (d) { this._sent.push(d); };
  MockWS.prototype.close = function () { this.readyState = 3; };
  const applied = [];
  const inst = RT.createRealtime({
    storage, WebSocketImpl: MockWS,
    setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl,
    setIntervalImpl: timers.setIntervalImpl, clearIntervalImpl: timers.clearIntervalImpl,
    now: () => clockMs, random: () => 0, debounceMs: 800, deviceId: name,
    onRemoteApplied: keys => applied.push(keys.slice())
  });
  return { name, storage, timers, sockets, inst, applied, online: true };
}

function subscribe(dev) {
  dev.inst.start();
  const ws = dev.sockets[dev.sockets.length - 1];
  ws.readyState = 1; ws.onopen();
  const join = JSON.parse(ws._sent[ws._sent.length - 1]);
  assert.strictEqual(join.event, 'phx_join');
  dev.inst.handleMessage(JSON.stringify({ event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } }));
  assert.strictEqual(dev.inst.getStatus().state, 'subscribed');
}

/* 建立 autosync baseline：本機值與 meta hash 一致，否則遠端會被判 dirty 不套用 */
function setBaseline(dev, key, value) {
  dev.storage.setItem(key, value);
  const meta = JSON.parse(dev.storage.getItem(RT.AUTOSYNC_META_KEY) || '{"hashes":{}}');
  meta.hashes = meta.hashes || {};
  meta.hashes[key] = RT.hashValue(value);
  dev.storage.setItem(RT.AUTOSYNC_META_KEY, JSON.stringify(meta));
}

/* 假雲端：tw_book_pos_sync 表的一列一 key；publish 模擬 autosync 上傳後
 * Supabase Realtime 把 postgres_changes 廣播給所有訂閱者（含上傳者自己 echo） */
const cloud = {};
const devices = [];
function publish(from, key, value, updatedAt) {
  setBaseline(from, key, value);           // 上傳者本機先寫入並更新 baseline
  from.inst.markOwnUpload(key, value);     // autosync 上傳時標記，防 echo
  cloud[key] = { id: key, payload: { value }, updated_at: updatedAt, device_id: from.name, version: 1 };
  const msg = JSON.stringify({
    event: 'postgres_changes',
    payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: cloud[key] } }
  });
  devices.forEach(d => { if (d.online) d.inst.handleMessage(msg); });
  devices.forEach(d => d.timers.run());    // 觸發 debounce flush
}

const A = makeDevice('device-A.html');
const B = makeDevice('device-B.html');
devices.push(A, B);
subscribe(A); subscribe(B);
ok(A.inst.getStatus().state === 'subscribed' && B.inst.getStatus().state === 'subscribed',
  '雙假裝置各自 phx_join 後 subscribed');
ok(A.storage !== B.storage && A.sockets[0] !== B.sockets[0], '兩 storage / 兩 socket 完全獨立（非同頁共用）');

/* 1) A 改書目 -> B 套用；A 收到自己 echo 跳過 */
setBaseline(B, 'twBookPosCatalogV1', '{"stock":10}');
publish(A, 'twBookPosCatalogV1', '{"stock":9}', tick(5));
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":9}', 'A 改庫存 10->9，B 不重整即套用');
ok(B.inst.getStatus().appliedCount === 1, 'B appliedCount=1');
ok(A.inst.getStatus().skippedOwn >= 1 && A.storage.getItem('twBookPosCatalogV1') === '{"stock":9}',
  'A 自身 echo 被 own-upload 跳過、值不被覆蓋');

/* 2) B 反向改銷售 -> A 套用（雙向） */
setBaseline(A, 'twBookPosSalesV1', '[]');
publish(B, 'twBookPosSalesV1', '[{"id":"S1"}]', tick(5));
ok(A.storage.getItem('twBookPosSalesV1') === '[{"id":"S1"}]', 'B 新增銷售，A 反向套用（雙向通）');

/* 3) 舊事件重播不倒退 */
const staleMsg = JSON.stringify({
  event: 'postgres_changes',
  payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync',
    record: { id: 'twBookPosCatalogV1', payload: { value: '{"stock":10}' }, updated_at: '2026-12-22T09:00:00Z', device_id: 'device-A.html', version: 1 } } }
});
B.inst.handleMessage(staleMsg); B.timers.run();
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":9}' && B.inst.getStatus().skippedStale >= 1,
  '舊 updated_at 事件被 stale 跳過，不倒退');

/* 4) B 本機 dirty（未上傳）時遠端不覆蓋 */
B.storage.setItem('twBookPosCatalogV1', '{"stock":7,"localOnly":true}'); // 不更新 meta = dirty
publish(A, 'twBookPosCatalogV1', '{"stock":8}', tick(5));
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":7,"localOnly":true}' && B.inst.getStatus().skippedDirty >= 1,
  'B dirty 未上傳變更不被遠端覆蓋（skippedDirty）');
setBaseline(B, 'twBookPosCatalogV1', '{"stock":8}'); // 模擬人工/autosync 追平後恢復 baseline

/* 5) DELETE 事件不刪本機；非 syncable key（session）不套用 */
B.inst.handleMessage(JSON.stringify({
  event: 'postgres_changes',
  payload: { data: { type: 'DELETE', schema: 'public', table: 'tw_book_pos_sync',
    old_record: { id: 'twBookPosCatalogV1', updated_at: tick(5) } } }
}));
B.inst.handleMessage(JSON.stringify({
  event: 'postgres_changes',
  payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync',
    record: { id: RT.SESSION_KEY, payload: { value: 'hack' }, updated_at: tick(5), device_id: 'x' } } }
}));
B.timers.run();
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":8}' && B.inst.getStatus().skippedDelete >= 1,
  'DELETE 只計數不刪本機（列刪除不傳播，已知限制）');
ok(B.storage.getItem(RT.SESSION_KEY) !== 'hack', 'session key 非 syncable，不被遠端覆寫');

/* 6) 快速連改 debounce 合併：同 key 三筆只套用最新、onRemoteApplied 一次 */
const beforeAppliedCalls = B.applied.length;
['{"stock":20}', '{"stock":21}', '{"stock":22}'].forEach(v => {
  setBaseline(A, 'twBookPosCatalogV1', v); A.inst.markOwnUpload('twBookPosCatalogV1', v);
  cloud.twBookPosCatalogV1 = { id: 'twBookPosCatalogV1', payload: { value: v }, updated_at: tick(1), device_id: A.name, version: 1 };
  const msg = JSON.stringify({ event: 'postgres_changes',
    payload: { data: { type: 'UPDATE', schema: 'public', table: 'tw_book_pos_sync', record: cloud.twBookPosCatalogV1 } } });
  B.inst.handleMessage(msg); // 不跑 timer，模擬 debounce 窗口內連發
});
B.timers.run();
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":22}', '連改 20->21->22，B 收斂最新值 22');
ok(B.applied.length === beforeAppliedCalls + 1, 'debounce 合併：onRemoteApplied 只呼叫一次');

/* 7) B 斷線 -> 重連排程 -> 重新訂閱；斷線期間漏事件無 replay，須手動 pull 追平 */
B.online = false;
B.sockets[B.sockets.length - 1].onclose();
ok(B.inst.getStatus().state === 'reconnecting', 'B socket 關閉後進入 reconnecting');
publish(A, 'twBookPosCatalogV1', '{"stock":30}', tick(5)); // B 離線，收不到
B.timers.run(); // 觸發重連 timer（backoff 1000ms，random=0）
const newWs = B.sockets[B.sockets.length - 1];
ok(B.sockets.length === 2, '重連建立新 socket（不重用舊連線）');
newWs.readyState = 1; newWs.onopen();
const rejoin = JSON.parse(newWs._sent[newWs._sent.length - 1]);
B.inst.handleMessage(JSON.stringify({ event: 'phx_reply', ref: rejoin.ref, payload: { status: 'ok', response: {} } }));
B.online = true;
ok(B.inst.getStatus().state === 'subscribed', 'B 重連後回到 subscribed');
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":22}',
  '已知限制確認：斷線漏掉的 30 不會自動 replay（仍停在 22）');
/* 手動 pull 追平（模擬 supabase-sync pullSnapshot apply=true 寫入雲端值） */
setBaseline(B, 'twBookPosCatalogV1', cloud.twBookPosCatalogV1.payload.value);
ok(B.storage.getItem('twBookPosCatalogV1') === '{"stock":30}', '手動 pull 後追平 30（真機驗證須走此路徑）');

/* 8) 兩邊最終一致性 */
ok(A.storage.getItem('twBookPosCatalogV1') === B.storage.getItem('twBookPosCatalogV1'),
  '收尾：A/B 書目值一致，無順序倒退');

A.inst.destroy(); B.inst.destroy();
console.log('ALL PASS (' + passed + ') — 假雙裝置邏輯預驗；真機/真 Supabase/RLS/延遲未驗');
