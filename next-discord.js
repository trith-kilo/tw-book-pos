'use strict';
/* next-discord.js 知識達 Discord webhook 通知前端骨架（任務1）
   軍師 qwen3.8-flash 意見落地：
   - Discord webhook URL 本身即 secret（拿到就能冒名發訊/刪 webhook），
     絕不進前端、不收、不存 localStorage、不寫 log；前端只呼叫後端代理
     Supabase Edge Function discord-notify，webhook URL 只放 Edge env secret。
   - 通知最小化：只送訂單編號/金額/品項數與書名數量、低庫存書名與剩量；
     姓名/電話/email/地址/備註一律不帶入 payload。
   - 登入守門：未登入店用帳號（無 Supabase session access_token）不送。
   - 限流：前端節流（同事件最短間隔）+ 後端白名單/限流為準（見 Edge）。
   作者：三多利 PM 組裝（本次未派 free 模型輔助，誠實註明）。
   誠實限制：未部署 Edge、未設 DISCORD_WEBHOOK_URL secret 前不會真送。 */
const DC_CONFIG_KEY = 'twBookPosDiscordConfigV1';
const DC_SESSION_KEY = 'twBookPosSupabaseSessionV1';
const DC_EVENTS = ['newOrder', 'lowStock', 'preorderArrived'];
const DC_MIN_INTERVAL_MS = 3000; // 前端節流:同事件 3 秒內只送一次

function dcDefault() {
  return { functionUrl: '', enabled: { newOrder: true, lowStock: true, preorderArrived: true } };
}
/* 白名單欄位:只留 functionUrl + enabled。webhookUrl/token/secret 等
   任何外來欄位一律丟棄，確保 secret 不會被存進 localStorage。 */
function dcSanitize(c) {
  const o = dcDefault();
  if (!c || typeof c !== 'object') return o;
  o.functionUrl = String(c.functionUrl || '').trim().replace(/\/+$/, '');
  for (const e of DC_EVENTS) {
    if (c.enabled && typeof c.enabled[e] !== 'undefined') o.enabled[e] = !!c.enabled[e];
  }
  return o;
}
function dcValidate(c) {
  const n = dcSanitize(c), errors = [];
  if (!n.functionUrl) {
    errors.push('需先部署 discord-notify Edge Function（webhook URL 只設 Edge secret，勿填前端）');
  } else if (/discord(app)?\.com\/api\/webhooks/i.test(n.functionUrl)) {
    errors.push('禁止填 Discord webhook URL（那是 secret）；請填 Edge Function URL');
  } else {
    try {
      const u = new URL(n.functionUrl);
      if (u.protocol !== 'https:') errors.push('必須 https');
      if (!u.hostname.endsWith('.supabase.co')) errors.push('主機必須 *.supabase.co（後端代理）');
      if (!u.pathname.includes('/functions/v1/')) errors.push('路徑須含 /functions/v1/');
      if (u.username || u.password) errors.push('URL 不可含帳密');
    } catch (e) { errors.push('URL 格式無效'); }
  }
  return { ok: errors.length === 0, errors, config: n };
}
/* Discord markdown 跳脫 + 拔除 mass mention，防書名/編號夾帶 @everyone 洗頻 */
function dcEscape(s) {
  return String(s == null ? '' : s)
    .replace(/@(everyone|here)/gi, '@\u200b$1')
    .replace(/<@[!&]?\d+>/g, '')
    .replace(/([_*~`|\\>])/g, '\\$1')
    .slice(0, 200);
}
/* 訂單通知最小化:編號/金額/品項(書名x數量,上限10項);不含任何個資欄位 */
function dcFormatOrder(o) {
  o = o || {};
  const items = Array.isArray(o.items) ? o.items : [];
  const lines = items.slice(0, 10).map(i =>
    '• ' + dcEscape(i && (i.title || i.barcode) || '') + ' x' + dcEscape(i && i.qty || 1));
  if (items.length > 10) lines.push('• …共 ' + items.length + ' 項');
  return '🧾 **新訂單** ' + dcEscape(o.id || '') +
    '\n金額 NT$' + dcEscape(o.total || 0) + '｜品項 ' + items.length + ' 項' +
    (lines.length ? '\n' + lines.join('\n') : '');
}
function dcFormatLowStock(list) {
  list = Array.isArray(list) ? list : [];
  const lines = list.slice(0, 10).map(b =>
    '• ' + dcEscape(b && (b.title || b.isbn || b.id) || '') + ' 剩 ' + dcEscape(b && b.stock));
  if (list.length > 10) lines.push('• …共 ' + list.length + ' 本');
  return '⚠️ **低庫存** ' + list.length + ' 本' + (lines.length ? '\n' + lines.join('\n') : '');
}
function dcFormatPreorder(o) {
  o = o || {};
  return '📦 **客訂到貨** ' + dcEscape(o.id || '') +
    (o.title ? '\n• ' + dcEscape(o.title) + ' x' + dcEscape(o.qty || 1) : '');
}
function dcFormat(event, payload) {
  if (event === 'lowStock') return dcFormatLowStock(payload);
  if (event === 'preorderArrived') return dcFormatPreorder(payload);
  return dcFormatOrder(payload);
}

const dcLastSentAt = {}; // event -> ms（前端節流，後端限流為準）
async function dcNotify(event, payload, opts) {
  opts = opts || {};
  if (!DC_EVENTS.includes(event)) return { ok: false, errors: ['未知事件: ' + event] };
  const cfg = dcSanitize(opts.config || dcDefault());
  if (cfg.enabled[event] === false) return { ok: false, skipped: 'disabled' };
  const v = dcValidate(cfg);
  if (!v.ok) return { ok: false, errors: v.errors };
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  if (!opts.force && dcLastSentAt[event] && now - dcLastSentAt[event] < DC_MIN_INTERVAL_MS) {
    return { ok: false, skipped: 'throttled' };
  }
  const fetchFn = opts.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchFn) return { ok: false, errors: ['no fetch'] };
  let token = opts.accessToken || '';
  if (!token && typeof localStorage !== 'undefined') {
    try {
      const s = JSON.parse(localStorage.getItem(DC_SESSION_KEY) || 'null');
      token = (s && (s.access_token || s.accessToken)) || '';
    } catch (e) { /* session 壞掉視同未登入 */ }
  }
  if (!token) return { ok: false, errors: ['請先登入店用帳號'] }; // 登入守門
  const content = dcFormat(event, payload).slice(0, 1800); // Discord 上限 2000，留餘裕
  dcLastSentAt[event] = now;
  try {
    const r = await fetchFn(cfg.functionUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ event, content, event_id: (payload && payload.id) || undefined }),
    });
    return { ok: !!r.ok, status: r.status };
  } catch (e) {
    return { ok: false, errors: ['連線後端代理失敗'] }; // 不回傳含 URL/secret 的錯誤細節
  }
}

/* 後台設定面板:只填 Edge Function URL（webhook URL 是 secret，只放 Edge env）。
   設定經 dcSanitize 白名單才存 localStorage，外來 secret 欄位一律丟棄。 */
function dcLoadConfig(storage) {
  try { return dcSanitize(JSON.parse((storage || localStorage).getItem(DC_CONFIG_KEY) || 'null')); }
  catch (e) { return dcDefault(); }
}
function dcMount(el, opts) {
  if (!el || typeof document === 'undefined') return null;
  opts = opts || {};
  const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  const cfg = storage ? dcLoadConfig(storage) : dcDefault();
  const labels = { newOrder: '新訂單', lowStock: '低庫存', preorderArrived: '客訂到貨' };
  el.innerHTML =
    '<section style="background:#fff;border-radius:12px;padding:16px;margin:16px 0">' +
    '<h3>Discord 通知</h3>' +
    '<p>只填 Supabase Edge Function URL；Discord webhook URL 是 secret，只放 Edge secret，不要填在這裡。未部署 Edge 前不會真送。</p>' +
    '<label>Edge Function URL <input data-dc="url" type="url" style="width:100%" placeholder="https://xxx.supabase.co/functions/v1/discord-notify"></label>' +
    DC_EVENTS.map(e => '<label style="margin-right:12px"><input data-dc-ev="' + e + '" type="checkbox"> ' + labels[e] + '</label>').join('') +
    '<div><button data-dc="save" type="button">儲存設定</button> ' +
    '<button data-dc="test" type="button">送測試通知</button></div>' +
    '<p data-dc="msg" role="status"></p></section>';
  const urlInput = el.querySelector('[data-dc="url"]');
  const msg = el.querySelector('[data-dc="msg"]');
  urlInput.value = cfg.functionUrl;
  DC_EVENTS.forEach(e => { el.querySelector('[data-dc-ev="' + e + '"]').checked = cfg.enabled[e] !== false; });
  function readForm() {
    const enabled = {};
    DC_EVENTS.forEach(e => { enabled[e] = el.querySelector('[data-dc-ev="' + e + '"]').checked; });
    return dcSanitize({ functionUrl: urlInput.value, enabled });
  }
  el.querySelector('[data-dc="save"]').addEventListener('click', () => {
    const c = readForm(), v = dcValidate(c);
    if (storage) storage.setItem(DC_CONFIG_KEY, JSON.stringify(c));
    msg.textContent = v.ok ? '已儲存。' : '已儲存，但還不能送：' + v.errors.join('；');
  });
  el.querySelector('[data-dc="test"]').addEventListener('click', async () => {
    const c = readForm(), v = dcValidate(c);
    if (!v.ok) { msg.textContent = '還不能送：' + v.errors.join('；'); return; }
    msg.textContent = '送出中…';
    const r = await dcNotify('lowStock', [], { config: c, force: true });
    msg.textContent = r.ok ? '測試通知已送出。' : '未送出：' + ((r.errors || []).join('；') || r.skipped || ('HTTP ' + r.status));
  });
  return el;
}

const NextDiscord = {
  CONFIG_KEY: DC_CONFIG_KEY, EVENTS: DC_EVENTS.slice(),
  defaultConfig: dcDefault, sanitizeConfig: dcSanitize, validateConfig: dcValidate,
  escape: dcEscape, formatOrder: dcFormatOrder, formatLowStock: dcFormatLowStock,
  formatPreorder: dcFormatPreorder, format: dcFormat, notify: dcNotify,
  loadConfig: dcLoadConfig, mount: dcMount,
};
if (typeof module !== 'undefined' && module.exports) module.exports = NextDiscord;
if (typeof window !== 'undefined') window.NextDiscord = NextDiscord;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const good = 'https://x.supabase.co/functions/v1/discord-notify';
  // 驗證:空設定不過、Edge URL 過、webhook URL 被擋、非 supabase 被擋
  assert.strictEqual(dcValidate({}).ok, false);
  assert.strictEqual(dcValidate({ functionUrl: good }).ok, true);
  assert.strictEqual(dcValidate({ functionUrl: 'https://discord.com/api/webhooks/123/abc' }).ok, false);
  assert.strictEqual(dcValidate({ functionUrl: 'https://evil.example.com/functions/v1/x' }).ok, false);
  assert.strictEqual(dcValidate({ functionUrl: 'http://x.supabase.co/functions/v1/discord-notify' }).ok, false);
  // sanitize:secret 欄位一律丟棄，不進設定/localStorage
  const s = dcSanitize({ functionUrl: good, webhookUrl: 'https://discord.com/api/webhooks/1/SECRET', token: 'SECRET' });
  assert.ok(!JSON.stringify(s).includes('SECRET'));
  assert.deepStrictEqual(Object.keys(s).sort(), ['enabled', 'functionUrl']);
  // 格式化最小化:不含姓名/電話/email/地址/備註，mass mention 被拔
  const order = { id: 'SHOP1', total: 650, name: '王小明', phone: '0912345678',
    email: 'a@b.c', address: '台北市某路1號', note: '勿外洩',
    items: [{ title: '土地法 @everyone', qty: 2 }] };
  const txt = dcFormatOrder(order);
  for (const leak of ['王小明', '0912345678', 'a@b.c', '台北市', '勿外洩', '@everyone']) {
    assert.ok(!txt.includes(leak), 'leak: ' + leak);
  }
  assert.ok(txt.includes('SHOP1') && txt.includes('650') && txt.includes('土地法'));
  assert.ok(dcFormatLowStock([{ title: '民法', stock: 1 }]).includes('民法'));
  assert.ok(dcFormatPreorder({ id: 'P1', title: '行政法', qty: 1 }).includes('行政法'));
  (async () => {
    let called = 0, lastBody = null, lastAuth = '';
    const fetchFn = async (url, init) => {
      called++; lastBody = JSON.parse(init.body); lastAuth = init.headers.Authorization;
      assert.strictEqual(url, good); // 只打後端代理，永不打 discord.com
      return { ok: true, status: 200 };
    };
    const r = await dcNotify('newOrder', order,
      { config: { functionUrl: good }, accessToken: 'jwt-test', fetchFn, now: 100000 });
    assert.strictEqual(r.ok, true); assert.strictEqual(called, 1);
    assert.strictEqual(lastAuth, 'Bearer jwt-test');
    assert.ok(!JSON.stringify(lastBody).includes('0912345678')); // payload 無個資
    assert.ok(!JSON.stringify(lastBody).includes('webhooks')); // payload 無 webhook URL
    // 節流:3 秒內同事件不重送
    const rT = await dcNotify('newOrder', order,
      { config: { functionUrl: good }, accessToken: 'jwt-test', fetchFn, now: 101000 });
    assert.strictEqual(rT.skipped, 'throttled'); assert.strictEqual(called, 1);
    // 未登入守門
    const rNoLogin = await dcNotify('lowStock', [],
      { config: { functionUrl: good }, fetchFn, now: 200000 });
    assert.strictEqual(rNoLogin.ok, false); assert.strictEqual(called, 1);
    // 停用事件
    const rOff = await dcNotify('newOrder', order,
      { config: { functionUrl: good, enabled: { newOrder: false } }, accessToken: 't', fetchFn, now: 300000 });
    assert.strictEqual(rOff.skipped, 'disabled');
    // 未知事件
    assert.strictEqual((await dcNotify('spam', {}, { config: { functionUrl: good } })).ok, false);
    console.log('next-discord self-test PASS');
  })().catch(e => { console.error(e); process.exit(1); });
}
