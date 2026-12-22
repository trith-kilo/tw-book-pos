'use strict';
/* next-cas.js 多分頁 CAS / 樂觀鎖 NEXT19 R3
   目的：降低多分頁（同瀏覽器多 tab）互相覆寫造成的 lost update：
   本機資料包一層 {rev, value}，寫入前比對 rev，不符就擋下回 conflict，
   由呼叫端用 conflictChoice() 的選項讓使用者決定（重新載入／覆寫／取消）。

   ⚠️ 限制（不宣稱 localStorage 有真原子性）：
   1) localStorage 沒有 compare-and-swap 原子操作。casWrite 的「讀取→比對 rev→寫入」
      是三個分開的同步呼叫；兩個分頁在極小時間窗內交錯執行時，理論上仍可能
      雙方都讀到同一 rev、都通過比對、後寫者覆蓋先寫者。本模組是「樂觀偵測」，
      能擋下絕大多數「讀舊資料、隔一段時間才寫回」的覆寫，但不是原子保證。
   2) 只保護單一 key；跨多個 key（如同時改 catalog+ledger）沒有交易性，
      中途失敗不會自動回滾，呼叫端需自行處理。
   3) storage 事件只在「其他」分頁觸發（寫入的那個分頁自己收不到），
      且為非同步通知，不能當鎖用，只能用來即時刷新畫面／提示。
   4) 真正的原子條件更新要靠伺服器端：sbUpdate() 用 PostgREST 的
      PATCH ?id=eq.&version=eq.expected，由資料庫單一 UPDATE 陳述式保證
      「version 符合才更新」，這才是真 CAS（前提：該表有 version 欄位且
      RLS/權限允許該帳號 UPDATE；0 列回傳也可能是列不存在或 RLS 擋下，
      與 version 衝突無法區分，呼叫端文案需涵蓋此情況）。
   5) 格式遷移：casWrite 首次寫入舊格式資料會改包成 {rev, value}；
      尚未升級、直接 JSON.parse 讀該 key 的舊程式會讀到包裝物件而非原值，
      接入前須確認該 key 的所有讀寫端都已改走 casRead/casWrite。
      另：舊值本身若恰好是 {rev:<非負整數>, value:<任意>} 形狀會被誤判為新格式。 */
(function (root) {

function isNonNegInt(n) { return Number.isInteger(n) && n >= 0; }

/* 解析 storage 原始字串 -> {ok:true, rev, value} 或 {ok:false, error}
   - 無資料（null/undefined）：rev 0、value null
   - 新格式 {rev:<非負整數>, value:<任意>}：原樣拆出
   - 舊格式（其餘任何合法 JSON，含陣列/物件/字串/數字）：rev 視為 0、value 為原值
   - JSON 損壞：ok:false，呼叫端不得覆寫 */
function parseRaw(raw) {
  if (raw == null) return { ok: true, rev: 0, value: null };
  let v;
  try { v = JSON.parse(raw); }
  catch (e) { return { ok: false, error: '資料損壞（JSON 解析失敗），已擋下不覆寫' }; }
  if (v && typeof v === 'object' && !Array.isArray(v)
      && isNonNegInt(v.rev) && Object.prototype.hasOwnProperty.call(v, 'value')) {
    return { ok: true, rev: v.rev, value: v.value };
  }
  return { ok: true, rev: 0, value: v };
}

function checkStorage(storage) {
  return !!(storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function');
}

/* casRead(storage, key) -> {ok:true, rev, value}
   資料損壞時 {ok:false, rev:0, value:null, error}（不拋錯、不覆寫）。 */
function casRead(storage, key) {
  if (!checkStorage(storage)) return { ok: false, rev: 0, value: null, error: 'storage 不可用（需 getItem/setItem）' };
  let raw;
  try { raw = storage.getItem(key); }
  catch (e) { return { ok: false, rev: 0, value: null, error: '讀取失敗：' + e.message }; }
  const p = parseRaw(raw);
  if (!p.ok) return { ok: false, rev: 0, value: null, error: key + ' ' + p.error };
  return { ok: true, rev: p.rev, value: p.value };
}

/* casWrite(storage, key, expectedRev, mutator)
   mutator(currentValue) 回傳新 value；回傳 undefined 視為「已就地修改 currentValue」沿用之。
   mutator 也可直接傳非函式的新 value（便利寫法）。
   - rev 符合：寫入 {rev: expectedRev+1, value: 新值}，回 {ok:true, rev, value}
   - rev 不符：不覆寫，回 {ok:false, conflict:true, currentRev, currentValue, error}
   - 資料損壞／mutator 拋錯／setItem 拋錯（如容量滿）：不寫入（setItem 拋錯時
     原值是否保留由瀏覽器決定，一般為保留），回 {ok:false, error}
   注意檔頭限制 1)：讀-比-寫非原子，屬樂觀偵測而非真 CAS。 */
function casWrite(storage, key, expectedRev, mutator) {
  if (!checkStorage(storage)) return { ok: false, error: 'storage 不可用（需 getItem/setItem）' };
  if (!isNonNegInt(expectedRev)) return { ok: false, error: 'expectedRev 須為非負整數' };
  const cur = casRead(storage, key);
  if (!cur.ok) return { ok: false, error: cur.error };
  if (cur.rev !== expectedRev) {
    return { ok: false, conflict: true, currentRev: cur.rev, currentValue: cur.value,
      error: '資料已被其他分頁修改（目前 rev ' + cur.rev + '，你手上是 rev ' + expectedRev + '），未覆寫' };
  }
  let next;
  try {
    next = (typeof mutator === 'function') ? mutator(cur.value) : mutator;
    if (next === undefined) next = cur.value;
  } catch (e) { return { ok: false, error: 'mutator 執行失敗，未寫入：' + e.message }; }
  const newRev = expectedRev + 1;
  let serialized;
  try { serialized = JSON.stringify({ rev: newRev, value: next }); }
  catch (e) { return { ok: false, error: '新值無法序列化，未寫入：' + e.message }; }
  try { storage.setItem(key, serialized); }
  catch (e) { return { ok: false, error: '寫入失敗：' + e.message }; }
  return { ok: true, rev: newRev, value: next };
}

/* watchExternal(key, cb[, target])：監聽其他分頁對該 key 的寫入（storage 事件）。
   cb({key, rev, value, oldRev, oldValue, cleared})；key 被清除（clear()，事件 key 為 null）
   時 cleared:true、value:null。cb 拋錯會被吞掉，不影響其他監聽者。
   回傳取消監聽函式 unwatch()。
   非瀏覽器環境（node，無 addEventListener）安全跳過：回傳 no-op unwatch，不拋錯。
   target 可注入（測試用假 window）；預設為 root（瀏覽器即 window）。 */
function watchExternal(key, cb, target) {
  const noop = function () {};
  const t = target || root;
  if (!t || typeof t.addEventListener !== 'function' || typeof cb !== 'function') return noop;
  const handler = function (e) {
    if (!e || (e.key !== key && e.key !== null)) return;
    const cleared = e.key === null;
    const nw = cleared ? { rev: 0, value: null } : parseRaw(e.newValue);
    const old = parseRaw(e.oldValue);
    try {
      cb({ key: key, cleared: cleared,
        rev: nw.ok ? nw.rev : 0, value: nw.ok ? nw.value : null,
        oldRev: old.ok ? old.rev : 0, oldValue: old.ok ? old.value : null });
    } catch (_) { /* 呼叫端錯誤不外拋 */ }
  };
  t.addEventListener('storage', handler);
  return function unwatch() {
    if (typeof t.removeEventListener === 'function') t.removeEventListener('storage', handler);
  };
}

/* sbUpdate({fetchFn, url, table, id, payload, expectedVersion, headers})
   Supabase/PostgREST 條件更新（真 CAS，靠資料庫單一 UPDATE 保證原子性）：
     PATCH {url}/rest/v1/{table}?id=eq.{id}&version=eq.{expectedVersion}
     body = {...payload, version: expectedVersion+1}（version 一律以 expected+1 為準，
            payload 內的 version 會被覆蓋，避免寫出跳號/倒退的版本）
     Prefer: return=representation（強制，靠回傳列數判斷是否命中）
   url 可傳專案根（https://xxx.supabase.co）或已含 /rest/v1 的位址。
   headers 由呼叫端帶 apikey / Authorization 等；Content-Type 與 Prefer 由本函式強制設定。
   fetchFn 可注入（測試 mock）；未傳則用 root.fetch。
   回傳 Promise：
   - 命中 1 列：{ok:true, row, rows, version: expectedVersion+1, status}
   - 命中 0 列：{ok:false, conflict:true, status, error}
       （version 已被他人推進，或列不存在／RLS 擋下，三者無法區分）
   - HTTP 錯誤／網路錯誤／參數錯誤：{ok:false, error[, status]} */
async function sbUpdate(opts) {
  opts = opts || {};
  const fetchFn = opts.fetchFn || root.fetch;
  if (typeof fetchFn !== 'function') return { ok: false, error: 'fetch 不可用（請傳入 fetchFn）' };
  if (!opts.url || !opts.table) return { ok: false, error: 'url 與 table 必填' };
  if (opts.id == null || opts.id === '') return { ok: false, error: 'id 必填' };
  if (!isNonNegInt(opts.expectedVersion)) return { ok: false, error: 'expectedVersion 須為非負整數' };
  if (!opts.payload || typeof opts.payload !== 'object' || Array.isArray(opts.payload))
    return { ok: false, error: 'payload 須為物件' };

  const base = String(opts.url).replace(/\/+$/, '');
  const restBase = /\/rest\/v1$/.test(base) ? base : base + '/rest/v1';
  const endpoint = restBase + '/' + encodeURIComponent(opts.table)
    + '?id=eq.' + encodeURIComponent(String(opts.id))
    + '&version=eq.' + opts.expectedVersion;
  const headers = Object.assign({}, opts.headers || {},
    { 'Content-Type': 'application/json', 'Prefer': 'return=representation' });
  const body = JSON.stringify(Object.assign({}, opts.payload, { version: opts.expectedVersion + 1 }));

  let res;
  try {
    res = await fetchFn(endpoint, { method: 'PATCH', headers: headers, body: body });
  } catch (e) {
    return { ok: false, error: '網路錯誤：' + (e && e.message ? e.message : String(e)) };
  }
  const status = res && typeof res.status === 'number' ? res.status : 0;
  const httpOk = res && (typeof res.ok === 'boolean' ? res.ok : (status >= 200 && status < 300));

  let data = null, parseErr = null;
  try {
    if (res && typeof res.json === 'function') data = await res.json();
    else if (res && typeof res.text === 'function') { const t = await res.text(); data = t ? JSON.parse(t) : null; }
  } catch (e) { parseErr = e; }

  if (!httpOk) {
    const detail = (data && (data.message || data.error || data.hint)) || (parseErr ? '' : '');
    return { ok: false, status: status,
      error: 'Supabase 更新失敗（HTTP ' + status + '）' + (detail ? '：' + detail : '') };
  }
  if (parseErr || data == null)
    return { ok: false, status: status, error: 'Supabase 回應無法解析，無法確認是否更新成功，請重新讀取確認' };
  const rows = Array.isArray(data) ? data : [data];
  if (rows.length === 0) {
    return { ok: false, conflict: true, status: status,
      error: '資料已被其他人修改（version 已不是 ' + opts.expectedVersion + '），或該列不存在／無權限，未覆寫' };
  }
  return { ok: true, row: rows[0], rows: rows, version: opts.expectedVersion + 1, status: status };
}

/* conflictChoice([ctx])：衝突處置選項定義（純文案/定義，不綁 UI 框架）。
   ctx 可帶 {expectedRev, currentRev} 讓訊息顯示版本號。
   options[].id：'reload'（建議，捨棄手上修改、載入最新）／
                 'overwrite'（危險：須先 casRead 取得 currentRev 再以該 rev 重寫，
                              不是繞過檢查硬寫；對方修改會被蓋掉）／
                 'cancel'（不寫入，保留畫面現況稍後再決定）。
   呼叫端負責把選項呈現給使用者並依 id 執行對應動作。 */
function conflictChoice(ctx) {
  ctx = ctx || {};
  const ver = (ctx.expectedRev != null && ctx.currentRev != null)
    ? '（你手上是 rev ' + ctx.expectedRev + '，最新是 rev ' + ctx.currentRev + '）' : '';
  return {
    title: '資料已被其他分頁修改',
    message: '這份資料在你編輯期間已被其他分頁（或裝置）更新' + ver
      + '。直接存檔會蓋掉對方的修改，請選擇處理方式：',
    options: [
      { id: 'reload', label: '重新載入最新資料', recommended: true, danger: false,
        description: '捨棄目前未存的修改，載入最新版本後重新編輯。最安全，不會蓋掉別人的修改。' },
      { id: 'overwrite', label: '仍要覆寫', recommended: false, danger: true,
        description: '以目前畫面的內容蓋掉最新版本，對方的修改將遺失。執行前須先重新讀取最新 rev 再寫入。' },
      { id: 'cancel', label: '取消，先不存檔', recommended: false, danger: false,
        description: '不寫入任何資料，保留目前畫面，稍後再決定。' }
    ]
  };
}

const api = { casRead, casWrite, watchExternal, sbUpdate, conflictChoice };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.NextCas = api;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, _m: m }; };

  (async () => {
    /* 1) 基本讀寫 + 雙寫同 rev 一方失敗（多分頁情境） */
    const s = mem();
    assert.deepStrictEqual(casRead(s, 'k'), { ok: true, rev: 0, value: null }, '空 key rev0/null');
    let r = casWrite(s, 'k', 0, () => ({ stock: 10 }));
    assert.ok(r.ok && r.rev === 1, '首次寫入 rev1');
    assert.deepStrictEqual(casRead(s, 'k'), { ok: true, rev: 1, value: { stock: 10 } }, '讀回 {rev,value}');
    /* 兩個分頁都讀到 rev1，各自改 */
    const tabA = casRead(s, 'k'), tabB = casRead(s, 'k');
    r = casWrite(s, 'k', tabA.rev, v => ({ stock: v.stock - 3 }));
    assert.ok(r.ok && r.rev === 2 && r.value.stock === 7, '分頁A先寫成功 rev2');
    r = casWrite(s, 'k', tabB.rev, v => ({ stock: v.stock - 5 }));
    assert.ok(!r.ok && r.conflict === true && r.currentRev === 2, '分頁B同 rev 寫入衝突');
    assert.strictEqual(casRead(s, 'k').value.stock, 7, '衝突未覆寫，仍是A的值');
    /* B 重新載入後以新 rev 重寫可成功 */
    r = casWrite(s, 'k', casRead(s, 'k').rev, v => ({ stock: v.stock - 5 }));
    assert.ok(r.ok && r.rev === 3 && r.value.stock === 2, '重讀後重寫成功');
    /* mutator 就地修改回 undefined / 直接傳值 / 拋錯不寫 */
    r = casWrite(s, 'k', 3, v => { v.stock = 99; });
    assert.ok(r.ok && casRead(s, 'k').value.stock === 99, 'mutator 就地修改');
    r = casWrite(s, 'k', 4, { stock: 1 });
    assert.ok(r.ok && r.rev === 5, 'mutator 直接傳值');
    r = casWrite(s, 'k', 5, () => { throw new Error('boom'); });
    assert.ok(!r.ok && casRead(s, 'k').rev === 5, 'mutator 拋錯不寫入');
    assert.ok(!casWrite(s, 'k', -1, () => 1).ok, 'expectedRev 負數擋');
    assert.ok(!casWrite(s, 'k', 1.5, () => 1).ok, 'expectedRev 非整數擋');

    /* 2) 舊格式相容：無 rev 視 rev0，首次寫入才包裝 */
    const s2 = mem();
    s2.setItem('arr', JSON.stringify([{ barcode: '978', qty: 2 }]));
    assert.deepStrictEqual(casRead(s2, 'arr'), { ok: true, rev: 0, value: [{ barcode: '978', qty: 2 }] }, '舊陣列 rev0');
    r = casWrite(s2, 'arr', 0, v => v.concat({ barcode: '979', qty: 1 }));
    assert.ok(r.ok && r.rev === 1, '舊格式以 rev0 寫入成功');
    assert.deepStrictEqual(JSON.parse(s2.getItem('arr')),
      { rev: 1, value: [{ barcode: '978', qty: 2 }, { barcode: '979', qty: 1 }] }, '寫入後包裝 {rev,value}');
    s2.setItem('obj', JSON.stringify({ title: '土地登記', stock: 10 }));
    assert.strictEqual(casRead(s2, 'obj').rev, 0, '舊物件（無 rev/value）rev0');
    assert.ok(!casWrite(s2, 'obj', 3, () => ({})).ok, '舊格式 rev 不符也擋');
    s2.setItem('prim', JSON.stringify('hello'));
    assert.deepStrictEqual(casRead(s2, 'prim'), { ok: true, rev: 0, value: 'hello' }, '舊字串值 rev0');
    /* 損壞資料不覆寫 */
    s2.setItem('bad', '{壞');
    assert.ok(!casRead(s2, 'bad').ok, '損壞讀取回 error');
    assert.ok(!casWrite(s2, 'bad', 0, () => 1).ok && s2.getItem('bad') === '{壞', '損壞不覆寫');

    /* 3) watchExternal：node 安全跳過 + 注入假 window 驗證過濾/取消 */
    const un0 = watchExternal('k', () => { throw new Error('node 不應觸發'); });
    assert.strictEqual(typeof un0, 'function', 'node 回傳 unwatch 函式');
    un0(); /* 不拋錯即通過 */
    const listeners = {};
    const fakeWin = {
      addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
      removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter(f => f !== fn); }
    };
    const seen = [];
    const un = watchExternal('k', e => seen.push(e), fakeWin);
    const fire = e => (listeners.storage || []).slice().forEach(fn => fn(e));
    fire({ key: 'other', newValue: '{"rev":9,"value":1}', oldValue: null });
    assert.strictEqual(seen.length, 0, '其他 key 不觸發');
    fire({ key: 'k', newValue: '{"rev":4,"value":{"stock":5}}', oldValue: '{"rev":3,"value":{"stock":9}}' });
    assert.strictEqual(seen.length, 1, '目標 key 觸發');
    assert.ok(seen[0].rev === 4 && seen[0].value.stock === 5 && seen[0].oldRev === 3, '事件解析 rev/value');
    fire({ key: null, newValue: null, oldValue: null });
    assert.ok(seen.length === 2 && seen[1].cleared === true, 'clear() 事件');
    un();
    fire({ key: 'k', newValue: '{"rev":5,"value":null}', oldValue: null });
    assert.strictEqual(seen.length, 2, '取消監聽後不觸發');

    /* 4) sbUpdate mock：請求形狀 + 0列衝突 / 1列成功 / 500錯誤 */
    const calls = [];
    const mock = rowsOrStatus => async (url, init) => {
      calls.push({ url, init });
      if (typeof rowsOrStatus === 'number')
        return { ok: false, status: rowsOrStatus, json: async () => ({ message: 'mock error' }) };
      return { ok: true, status: 200, json: async () => rowsOrStatus };
    };
    const base = { url: 'https://example.supabase.co', table: 'books', id: 'B 1',
      payload: { stock: 7, version: 999 }, expectedVersion: 3,
      headers: { apikey: 'test-key', Authorization: 'Bearer test' } };
    r = await sbUpdate(Object.assign({}, base, { fetchFn: mock([{ id: 'B 1', stock: 7, version: 4 }]) }));
    assert.ok(r.ok && r.version === 4 && r.row.stock === 7, 'sbUpdate 1列成功');
    const c = calls[calls.length - 1];
    assert.strictEqual(c.url, 'https://example.supabase.co/rest/v1/books?id=eq.B%201&version=eq.3', 'PATCH 條件 URL');
    assert.strictEqual(c.init.method, 'PATCH', 'method PATCH');
    assert.strictEqual(c.init.headers.Prefer, 'return=representation', 'Prefer return=representation');
    assert.strictEqual(c.init.headers.apikey, 'test-key', '呼叫端 headers 保留');
    assert.deepStrictEqual(JSON.parse(c.init.body), { stock: 7, version: 4 }, 'body version=expected+1（覆蓋 payload 的 999）');
    r = await sbUpdate(Object.assign({}, base, { fetchFn: mock([]) }));
    assert.ok(!r.ok && r.conflict === true, 'sbUpdate 0列=衝突');
    r = await sbUpdate(Object.assign({}, base, { fetchFn: mock(500) }));
    assert.ok(!r.ok && !r.conflict && r.status === 500 && /500/.test(r.error), 'sbUpdate HTTP 500 回 error');
    r = await sbUpdate(Object.assign({}, base, { fetchFn: async () => { throw new Error('offline'); } }));
    assert.ok(!r.ok && /offline/.test(r.error), 'sbUpdate 網路錯誤回 error');
    r = await sbUpdate({ fetchFn: mock([]), url: 'https://x.supabase.co/rest/v1/', table: 't', id: 1, payload: {}, expectedVersion: 0 });
    assert.ok(calls[calls.length - 1].url === 'https://x.supabase.co/rest/v1/t?id=eq.1&version=eq.0', 'url 已含 /rest/v1 不重複');
    assert.ok(!(await sbUpdate({ fetchFn: mock([]), url: 'https://x', table: 't', id: 1, payload: {}, expectedVersion: -1 })).ok,
      'expectedVersion 負數擋');

    /* 5) conflictChoice 選項定義 */
    const cc = conflictChoice({ expectedRev: 1, currentRev: 2 });
    assert.deepStrictEqual(cc.options.map(o => o.id), ['reload', 'overwrite', 'cancel'], '選項 reload/overwrite/cancel');
    assert.ok(cc.options.every(o => o.label && o.description), '每選項有中文 label/description');
    assert.ok(cc.options[0].recommended && cc.options[1].danger, 'reload 建議、overwrite 標危險');
    assert.ok(/rev 1/.test(cc.message) && /rev 2/.test(cc.message), '訊息帶版本號');
    assert.ok(conflictChoice().options.length === 3, '無 ctx 也可呼叫');

    console.log('next-cas selftest PASS');
  })().catch(e => { console.error('next-cas selftest FAIL:', e && e.message); process.exit(1); });
}
})(typeof window !== 'undefined' ? window : globalThis);
