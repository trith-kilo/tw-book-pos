/* next-pwa.js — 模組5 PWA：註冊 Service Worker、安裝提示（beforeinstallprompt）
   作者: 🐧QQ團 deepseek-v4.1-flash 產出 registerServiceWorker/isStandalone/createInstallPrompt（原樣，
   credit 0）；shouldShowInstall/initPWA/自動初始化/自測由 PM 組裝。
   PM 整合：四頁 <head> 加 <link rel="manifest" href="manifest.webmanifest">
   <meta name="theme-color" content="#1e3a8a">，</body> 前加 <script src="next-pwa.js"></script>
   （本檔會自動註冊 sw.js 並把安裝控制器放 window.NextPWAInstall，UI 按鈕呼叫 promptInstall()）。
   限制：Service Worker 需 https 或 localhost（GitHub Pages 可，file:// 不行）；iOS Safari 無
   beforeinstallprompt，須手動「加入主畫面」。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextPWA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
/* --- deepseek-v4.1-flash 產出（原樣） --- */
async function registerServiceWorker(nav,opts={}){if(!nav||!nav.serviceWorker)return{ok:false,error:"不支援Service Worker"};try{const{swUrl,scope}=opts;const reg=await nav.serviceWorker.register(swUrl||"sw.js",{scope:scope||"./"});return{ok:true,scope:reg.scope}}catch(e){return{ok:false,error:String(e&&e.message||e)}}}
function isStandalone(win){try{return!!(win&&((win.matchMedia&&win.matchMedia("(display-mode: standalone)").matches)||(win.navigator&&win.navigator.standalone===true)))}catch(e){return false}}
function createInstallPrompt(win,opts){let evt=null;const onBIP=e=>{e.preventDefault();evt=e;opts&&opts.onAvailable&&opts.onAvailable()};const onAI=()=>{evt=null;opts&&opts.onInstalled&&opts.onInstalled()};win.addEventListener('beforeinstallprompt',onBIP);win.addEventListener('appinstalled',onAI);return{canInstall:()=>!!evt,promptInstall:async()=>{if(!evt)return{ok:false,error:"尚未可安裝"};evt.prompt();const r=await evt.userChoice;evt=null;return{ok:true,outcome:r.outcome}}}}

/* --- PM 組裝 --- */
function shouldShowInstall(win, ctl) {
  return !isStandalone(win) && !!(ctl && ctl.canInstall && ctl.canInstall());
}
function initPWA(win, opts) {
  opts = opts || {};
  var ctl = createInstallPrompt(win, opts);
  var registration = registerServiceWorker(win && win.navigator, opts);
  return { install: ctl, registration: registration,
    shouldShowInstall: function () { return shouldShowInstall(win, ctl); } };
}
return { registerServiceWorker: registerServiceWorker, isStandalone: isStandalone,
  createInstallPrompt: createInstallPrompt, shouldShowInstall: shouldShowInstall, initPWA: initPWA };
});

/* 瀏覽器自動初始化（node 自測不跑） */
if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.NextPWA) {
  window.NextPWAInstall = window.NextPWA.initPWA(window, {
    onAvailable: function () { window.dispatchEvent(new Event('twBookPosInstallAvailable')); },
    onInstalled: function () { window.dispatchEvent(new Event('twBookPosInstalled')); }
  });
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const P = module.exports;
  (async () => {
    // registerServiceWorker: 成功 / 不支援 / 註冊失敗
    const navOk = { serviceWorker: { register: async (url, o) => { assert.strictEqual(url, 'sw.js'); assert.strictEqual(o.scope, './'); return { scope: 'https://x.example/' }; } } };
    assert.deepStrictEqual(await P.registerServiceWorker(navOk), { ok: true, scope: 'https://x.example/' });
    assert.strictEqual((await P.registerServiceWorker({})).ok, false);
    assert.strictEqual((await P.registerServiceWorker(null)).ok, false);
    const navBad = { serviceWorker: { register: async () => { throw new Error('scope 錯誤'); } } };
    assert.deepStrictEqual(await P.registerServiceWorker(navBad), { ok: false, error: 'scope 錯誤' });

    // isStandalone
    assert.strictEqual(P.isStandalone({ matchMedia: () => ({ matches: true }), navigator: {} }), true);
    assert.strictEqual(P.isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } }), true, 'iOS standalone');
    assert.strictEqual(P.isStandalone({ matchMedia: () => ({ matches: false }), navigator: {} }), false);
    assert.strictEqual(P.isStandalone(null), false);

    // 安裝提示全流程
    const listeners = {};
    const win = { navigator: {}, matchMedia: () => ({ matches: false }),
      addEventListener: (t, fn) => { listeners[t] = fn; } };
    let available = 0, installed = 0;
    const ctl = P.createInstallPrompt(win, { onAvailable: () => available++, onInstalled: () => installed++ });
    assert.strictEqual(ctl.canInstall(), false);
    assert.strictEqual(P.shouldShowInstall(win, ctl), false);
    assert.strictEqual((await ctl.promptInstall()).ok, false, '未觸發事件不可安裝');
    let prevented = false, prompted = false;
    listeners.beforeinstallprompt({ preventDefault: () => { prevented = true; },
      prompt: () => { prompted = true; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
    assert.strictEqual(prevented, true); assert.strictEqual(available, 1);
    assert.strictEqual(ctl.canInstall(), true);
    assert.strictEqual(P.shouldShowInstall(win, ctl), true);
    assert.deepStrictEqual(await ctl.promptInstall(), { ok: true, outcome: 'accepted' });
    assert.strictEqual(prompted, true);
    assert.strictEqual(ctl.canInstall(), false, 'prompt 後事件用掉');
    listeners.appinstalled();
    assert.strictEqual(installed, 1);
    // 已 standalone 不顯示安裝鈕
    const winSA = { navigator: {}, matchMedia: () => ({ matches: true }), addEventListener: () => {} };
    assert.strictEqual(P.shouldShowInstall(winSA, { canInstall: () => true }), false);
    console.log('next-pwa self-test PASS (register ok/unsupported/error, isStandalone incl iOS, beforeinstallprompt capture/prompt/accepted/appinstalled, shouldShowInstall)');
  })().catch(e => { console.error(e); process.exit(1); });
}
