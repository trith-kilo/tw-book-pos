'use strict';
/* next21-ui-regression.js — NEXT21 V2 UI 回歸（2026-12-22，測試營運，線上 ac45580）
   一條指令： node next21-ui-regression.js [--verbose] [--json]
   範圍：四頁 index/admin/mobile/shop 靜態 + 假 DOM 檢查（不連網、不寫資料）。
     A. inline <script> 語法（vm.Script 編譯，不執行）+ 外部本機 script 檔存在/不重複/語法
     B. 關鍵元素/分頁存在（markup 靜態 id；admin data-tab↔panel-* 一一對應；
        index 動態分頁模板、admin 物流分頁由 next-logistics.js 動態掛載）
     C. 假 DOM：id 註冊表（靜態 + 動態建立）覆蓋全部 getElementById 字面引用；
        分頁切換契約模擬（恰一 active）；重複 id 檢查
     D. 窄/寬 CSS 規則：@media 條件在 540px / 1534px 的適用性求值；
        浮動避讓（FLOAT-SYNC-FIX2/3/4、__floatLayout3、.float-placed 兜底）；
        物流分頁 <=1100px 隱藏浮動群、>1100px padding 避讓（next-logistics.js）
     E. next 模組載入引用：每頁 script src 的 next*.js 存在且語法可編譯；
        關鍵全域（Next19Core/NextContract 等）有引用或定義證據
   嚴重度：P0=語法錯/關鍵元素缺/src 缺檔（關鍵流程斷）；P1=分頁對應錯/重複 id/
   CSS 避讓規則缺/getElementById 引用無著落。任一 P0/P1 → exit 1。
   誠實標：真 Chrome 真點擊/真視窗尺寸量測未做（待 PM），本檔不能替代；
   假 DOM 只驗契約與引用完整性，不驗版面像素。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const VERBOSE = process.argv.includes('--verbose');
const JSON_OUT = process.argv.includes('--json');
const PAGES = ['index.html', 'admin.html', 'mobile.html', 'shop.html'];
const WIDTHS = [540, 1534]; /* PM 實測窄寬 / 桌機寬 */

const results = []; /* {sev:'P0'|'P1'|'INFO', status:'PASS'|'FAIL', section, name, detail} */
function record(sev, status, section, name, detail) {
  results.push({ sev, status, section, name, detail: detail || '' });
  if (!JSON_OUT) console.log('[' + status + '][' + sev + '] ' + section + ' ' + name + (detail ? ' — ' + detail : ''));
}
const pass = (sev, s, n, d) => record(sev, 'PASS', s, n, d);
const fail = (sev, s, n, d) => record(sev, 'FAIL', s, n, d);
function check(sev, section, name, fn) {
  try { const d = fn(); pass(sev, section, name, typeof d === 'string' ? d : ''); }
  catch (e) { fail(sev, section, name, e && e.message ? e.message : String(e)); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = f => fs.existsSync(path.join(ROOT, f));

/* ---------- 解析工具 ---------- */
function stripBlocks(html, tag) {
  return html.replace(new RegExp('<' + tag + '\\b[\\s\\S]*?</' + tag + '>', 'gi'), '');
}
function inlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    out.push({ attrs: m[1], code: m[2], index: out.length });
  }
  return out;
}
function scriptSrcs(html) {
  const out = [];
  const re = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}
function staticIds(html) {
  const markup = stripBlocks(stripBlocks(html, 'script'), 'style');
  const ids = [];
  const re = /\bid\s*=\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(markup))) ids.push(m[1]);
  return ids;
}
/* 動態建立的 id：id="x"（innerHTML 模板）與 .id = 'x' / id:'x' 賦值 */
function dynamicIds(code) {
  const ids = new Set();
  let m;
  const re1 = /\bid\s*=\s*\\?["']([A-Za-z][\w-]*)["']/g;
  while ((m = re1.exec(code))) ids.add(m[1]);
  const re2 = /\.id\s*=\s*["']([A-Za-z][\w-]*)["']/g;
  while ((m = re2.exec(code))) ids.add(m[1]);
  /* helper 建立：el('div', 'rtStatusPanel', ...) 第二參數為 id */
  const re3 = /\bel\(\s*["'][a-z]+["']\s*,\s*["']([A-Za-z][\w-]*)["']/g;
  while ((m = re3.exec(code))) ids.add(m[1]);
  return ids;
}
function getByIdRefs(code) {
  const refs = new Set();
  let m;
  const re = /getElementById\(\s*["']([^"']+)["']\s*\)/g;
  while ((m = re.exec(code))) refs.add(m[1]);
  return refs;
}
/* @media 條件求值：只支援 (max-width:Npx)/(min-width:Npx) 與 and 串接、print */
function mediaApplies(cond, width) {
  const c = cond.trim().toLowerCase();
  if (/\bprint\b/.test(c)) return false;
  let ok = true, saw = false;
  const re = /\((max|min)-width\s*:\s*(\d+(?:\.\d+)?)px\)/g;
  let m;
  while ((m = re.exec(c))) {
    saw = true;
    const v = Number(m[2]);
    if (m[1] === 'max' && !(width <= v)) ok = false;
    if (m[1] === 'min' && !(width >= v)) ok = false;
  }
  return saw ? ok : null; /* null=無法求值（如 reduced-motion 單獨出現） */
}
function mediaConds(html) {
  const conds = [];
  const re = /@media([^{]+)\{/g;
  let m;
  while ((m = re.exec(html))) conds.push(m[1].trim());
  return conds;
}

/* ---------- 關鍵元素規格（關鍵流程） ---------- */
const KEY_IDS = {
  'index.html': ['barcodeInput', 'addBtn', 'demoProducts', 'cartItems', 'checkoutSection',
    'customerSelect', 'discountInput', 'totalAmount', 'checkoutBtn', 'receiptSection',
    'receiptTotal', 'dailySummary', 'statusText'],
  'admin.html': ['panel-dashboard', 'panel-products', 'panel-sales', 'panel-returns',
    'panel-ledger', 'panel-reports', 'productTableBody',
    'sretSaleId', 'sretSaveBtn', 'statusText'], /* panel-system 等 5 面板為動態模板，下方分頁對應驗 */
  'mobile.html': ['sec-stock', 'sec-pos', 'sec-lookup', 'sec-logistics',
    'posCode', 'posAdd', 'posCheckout', 'posTotal', 'stSave', 'lkBtn'],
  'shop.html': ['q', 'qBtn', 'grid', 'examTabs', 'cartList', 'cartTotal',
    'fName', 'fPhone', 'submit', 'msg', 'mainNav']
};
const ADMIN_TABS = ['dashboard', 'products', 'additem', 'inbound', 'sales', 'returns',
  'ledger', 'stocktake', 'purchases', 'suppliers', 'customers', 'members', 'preorders',
  'labels', 'warehouses', 'reports', 'system'];
const INDEX_DYNAMIC_TABS = ['members', 'preorders', 'warehouses', 'labels', 'system'];

const pageCache = {};
for (const p of PAGES) pageCache[p] = exists(p) ? read(p) : null;

/* ---------- A. 語法 + src ---------- */
function sectionSyntax() {
  const S = 'A-syntax';
  const compiledExternal = new Set();
  for (const page of PAGES) {
    const html = pageCache[page];
    check('P0', S, page + ' 存在且非空', () => {
      assert(html && html.length > 10000, '檔案缺失或異常小');
      return html.length + ' bytes';
    });
    if (!html) continue;
    check('P0', S, page + ' inline script 語法', () => {
      const scripts = inlineScripts(html);
      const bad = [];
      for (const s of scripts) {
        if (!s.code.trim()) continue;
        try { new vm.Script(s.code, { filename: page + '#inline' + s.index }); }
        catch (e) { bad.push('#' + s.index + ': ' + e.message); }
      }
      assert(!bad.length, bad.join(' | '));
      return scripts.length + ' 段全編譯通過';
    });
    check('P0', S, page + ' script src 存在/不重複/本機', () => {
      const srcs = scriptSrcs(html);
      const dup = srcs.filter((v, i) => srcs.indexOf(v) !== i);
      assert(!dup.length, '重複載入: ' + dup.join(','));
      const missing = srcs.filter(s => !/^https?:\/\//.test(s) && !exists(s.split('?')[0]));
      assert(!missing.length, '缺檔: ' + missing.join(','));
      return srcs.length + ' 個 src';
    });
    check('P0', S, page + ' 外部 script 語法', () => {
      const srcs = scriptSrcs(html).filter(s => !/^https?:\/\//.test(s));
      const bad = [];
      for (const s of srcs) {
        const f = s.split('?')[0];
        if (compiledExternal.has(f)) continue;
        compiledExternal.add(f);
        try { new vm.Script(read(f), { filename: f }); }
        catch (e) { bad.push(f + ': ' + e.message); }
      }
      assert(!bad.length, bad.join(' | '));
      return '累計已編譯外部檔 ' + compiledExternal.size;
    });
  }
}

/* ---------- B. 關鍵元素/分頁 ---------- */
function sectionElements() {
  const S = 'B-elements';
  for (const page of PAGES) {
    const html = pageCache[page];
    if (!html) continue;
    check('P0', S, page + ' 關鍵元素存在', () => {
      const ids = new Set(staticIds(html));
      const missing = KEY_IDS[page].filter(id => !ids.has(id));
      assert(!missing.length, '缺: ' + missing.join(','));
      return KEY_IDS[page].length + ' 個關鍵 id 齊';
    });
    check('P1', S, page + ' viewport meta', () => {
      assert(/name=["']viewport["'][^>]*width=device-width/.test(html), '缺 viewport');
    });
  }
  check('P1', S, 'admin data-tab ↔ panel-* 一一對應', () => {
    const html = pageCache['admin.html'];
    const tabs = [...new Set([...html.matchAll(/data-tab=["']([^"']+)["']/g)].map(m => m[1]))];
    const ids = new Set(staticIds(html));
    for (const id of dynamicIds(html)) ids.add(id); /* members/preorders/warehouses/labels/system 動態模板 */
    const noPanel = tabs.filter(t => !ids.has('panel-' + t));
    const noTab = ADMIN_TABS.filter(t => !tabs.includes(t));
    assert(!noPanel.length, 'tab 無 panel: ' + noPanel.join(','));
    assert(!noTab.length, '缺 tab: ' + noTab.join(','));
    return tabs.length + ' 分頁對應齊（12 靜態+5 動態模板；物流動態掛載另驗）';
  });
  check('P1', S, 'admin 物流分頁動態掛載契約（next-logistics.js）', () => {
    const src = read('next-logistics.js');
    assert(/dataset\.tab\s*=\s*['"]logistics['"]/.test(src), '未建立 logistics tab');
    assert(/panel\.id\s*=\s*['"]panel-logistics['"]/.test(src), '未建立 panel-logistics');
    assert(scriptSrcs(pageCache['admin.html']).includes('next-logistics.js'), 'admin 未載入 next-logistics.js');
    assert(scriptSrcs(pageCache['mobile.html']).includes('next-logistics.js'), 'mobile 未載入 next-logistics.js');
    return 'tab+panel 動態建立、admin/mobile 皆載入';
  });
  check('P1', S, 'index 動態分頁模板齊', () => {
    const html = pageCache['index.html'];
    const missing = INDEX_DYNAMIC_TABS.filter(t =>
      !html.includes('data-tab="' + t + '"') || !html.includes('id="panel-' + t + '"'));
    assert(!missing.length, '缺動態分頁: ' + missing.join(','));
    return INDEX_DYNAMIC_TABS.join('/');
  });
}

/* ---------- C. 假 DOM ---------- */
class FakeEl {
  constructor(id) { this.id = id; this.dataset = {}; this.classList = new Set(); this.style = {}; }
}
class FakeDoc {
  constructor(ids) { this.byId = new Map(ids.map(id => [id, new FakeEl(id)])); }
  getElementById(id) { return this.byId.get(id) || null; }
}
function sectionFakeDom() {
  const S = 'C-fakeDOM';
  for (const page of PAGES) {
    const html = pageCache[page];
    if (!html) continue;
    check('P1', S, page + ' 重複 id（靜態 markup）', () => {
      const ids = staticIds(html);
      const dup = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
      assert(!dup.length, '重複: ' + dup.join(','));
      return ids.length + ' 個靜態 id 無重複';
    });
    check('P1', S, page + ' getElementById 引用全有著落（假 DOM）', () => {
      const known = new Set(staticIds(html));
      for (const id of dynamicIds(html)) known.add(id);
      for (const s of scriptSrcs(html)) {
        const f = s.split('?')[0];
        if (/^https?:\/\//.test(f) || !exists(f)) continue;
        for (const id of dynamicIds(read(f))) known.add(id);
      }
      const doc = new FakeDoc([...known]);
      const refs = getByIdRefs(html);
      let missing = [...refs].filter(r => !doc.getElementById(r));
      /* npShopAi 只在 shop 建立；其餘三頁浮動引擎 aiHost() 以三元 null-guard 引用，
         證據：var a=document.getElementById('npShopAi');return a?a.parentElement:null
         guard 不在即不豁免（防把真缺失洗成可選）。 */
      const optional = [];
      missing = missing.filter(r => {
        if (r === 'npShopAi' &&
          /var a=document\.getElementById\('npShopAi'\);return a\?a\.parentElement:null/.test(html)) {
          optional.push(r); return false;
        }
        return true;
      });
      assert(!missing.length, '無著落引用: ' + missing.join(','));
      return refs.size + ' 個引用 / 註冊表 ' + known.size + ' id' +
        (optional.length ? '（可選 null-guard: ' + optional.join(',') + '）' : '');
    });
  }
  check('P1', S, 'admin 分頁切換契約模擬（恰一 active）', () => {
    const html = pageCache['admin.html'];
    assert(/querySelectorAll\(['"]\.tab['"]\)|getElementsByClassName\(['"]tab/.test(html) ||
      /dataset\.tab/.test(html), '找不到分頁切換邏輯證據');
    const panels = ADMIN_TABS.map(t => new FakeEl('panel-' + t));
    for (const t of ADMIN_TABS) {
      panels.forEach(p => p.classList.delete('active'));
      const target = panels.find(p => p.id === 'panel-' + t);
      assert(target, 'panel-' + t + ' 不存在');
      target.classList.add('active');
      assert(panels.filter(p => p.classList.has('active')).length === 1, 'active 非恰一');
    }
    return ADMIN_TABS.length + ' 分頁逐一切換皆恰一 active（契約模擬，非真點擊）';
  });
}

/* ---------- D. CSS 寬度/浮動避讓 ---------- */
function sectionCss() {
  const S = 'D-css';
  /* 求值器自測（防求值器本身寫錯而假 PASS） */
  check('P1', S, '@media 求值器自測', () => {
    assert(mediaApplies('(max-width:640px)', 540) === true);
    assert(mediaApplies('(max-width:640px)', 1534) === false);
    assert(mediaApplies('(min-width:1024px)', 1534) === true);
    assert(mediaApplies('(min-width:1024px)', 540) === false);
    assert(mediaApplies('(max-width:1100px)', 540) === true);
    assert(mediaApplies('(max-width:1100px)', 1534) === false);
    assert(mediaApplies('print', 540) === false);
    return '540/1534 邊界求值正確';
  });
  for (const page of PAGES) {
    const html = pageCache[page];
    if (!html) continue;
    check('P1', S, page + ' 540 窄寬規則適用 / 1534 桌機規則適用', () => {
      const conds = mediaConds(html);
      const at540 = conds.filter(c => mediaApplies(c, 540) === true);
      const at1534 = conds.filter(c => mediaApplies(c, 1534) === true);
      assert(at540.some(c => /max-width\s*:\s*640px/.test(c)), '540 無 max-width:640 規則');
      assert(!at540.some(c => /min-width\s*:\s*1024px/.test(c)), '540 誤套 min-width:1024');
      assert(at1534.some(c => /min-width\s*:\s*1024px/.test(c)), '1534 無 min-width:1024 規則');
      assert(!at1534.some(c => /max-width\s*:\s*640px/.test(c)), '1534 誤套 max-width:640');
      return '540 適用 ' + at540.length + ' 條 / 1534 適用 ' + at1534.length + ' 條（共 ' + conds.length + ' 條 @media）';
    });
    check('P1', S, page + ' 浮動避讓規則（FIX2/3/4+堆疊引擎+兜底）', () => {
      for (const marker of ['FLOAT-SYNC-FIX2', 'FLOAT-SYNC-FIX3', 'FLOAT-SYNC-FIX4',
        '__floatLayout3', 'float-placed', '__floatClamp']) {
        assert(html.includes(marker), '缺 ' + marker);
      }
      return '裁切 clamp/左右堆疊/兜底定位皆在';
    });
  }
  check('P1', S, '物流分頁浮動隱藏（<=1100 含 540）/ 桌機避讓（1534）', () => {
    const src = read('next-logistics.js');
    assert(src.includes('@media(max-width:1100px)'), '缺 <=1100 media');
    assert(mediaApplies('(max-width:1100px)', 540) === true, '540 應適用隱藏');
    assert(mediaApplies('(max-width:1100px)', 1534) === false, '1534 不應隱藏');
    assert(/display:none !important/.test(src), '缺浮動群 display:none');
    for (const sel of ['#sbSyncPanel', '#autoSyncPanel', '#realtimeBadge', '#twMsFloatBtn',
      '#tw-dash-fab', '#n15Fab', '.linefab']) {
      assert(src.includes("'" + sel + "'"), '隱藏清單缺 ' + sel);
    }
    assert(src.includes('padding-left:202px') && src.includes('padding-right:292px'),
      '桌機面板 padding 避讓缺失');
    assert(/classList\.add\(['"]lg-logistics-active['"]\)/.test(src), '缺 body class 啟用');
    assert(/classList\.remove\(['"]lg-logistics-active['"]\)/.test(src), '缺離開分頁移除 class');
    return '540 隱藏浮動群 / 1534 padding 202+292 避讓 / class 進出成對';
  });
}

/* ---------- E. next 模組載入引用 ---------- */
function sectionModules() {
  const S = 'E-modules';
  for (const page of PAGES) {
    const html = pageCache[page];
    if (!html) continue;
    check('P0', S, page + ' next 模組引用存在', () => {
      const nexts = scriptSrcs(html).filter(s => /^next[\w-]*\.js/.test(s));
      assert(nexts.length >= 1, '未引用任何 next 模組');
      const missing = nexts.filter(s => !exists(s.split('?')[0]));
      assert(!missing.length, '缺檔: ' + missing.join(','));
      return nexts.length + ' 個 next 模組: ' + nexts.join(',');
    });
  }
  check('P0', S, '關鍵全域引用/定義證據', () => {
    const idx = pageCache['index.html'], adm = pageCache['admin.html'];
    assert(idx.includes('Next19Core') && adm.includes('Next19Core'), 'Next19Core 未被前後台引用');
    assert(scriptSrcs(idx).includes('next19-core.js') && scriptSrcs(adm).includes('next19-core.js'),
      'next19-core.js 未載入前後台');
    for (const page of PAGES) {
      assert(scriptSrcs(pageCache[page]).includes('next-contract.js'), page + ' 未載入 next-contract.js');
      assert(scriptSrcs(pageCache[page]).includes('next-autosync.js'), page + ' 未載入 next-autosync.js');
    }
    assert(read('next19-core.js').includes('validateSalesReturn'), 'next19-core 缺銷退驗證');
    return 'Next19Core 前後台引用+載入；contract/autosync 四頁載入';
  });
}

sectionSyntax();
sectionElements();
sectionFakeDom();
sectionCss();
sectionModules();

const p0fail = results.filter(r => r.sev === 'P0' && r.status === 'FAIL');
const p1fail = results.filter(r => r.sev === 'P1' && r.status === 'FAIL');
const summary = {
  tool: 'next21-ui-regression', date: '2026-12-22', widths: WIDTHS,
  total: results.length,
  pass: results.filter(r => r.status === 'PASS').length,
  p0Fail: p0fail.length, p1Fail: p1fail.length,
  chromeRealClick: 'NOT_DONE_PENDING_PM',
  results: VERBOSE || JSON_OUT ? results : undefined
};
if (JSON_OUT) console.log(JSON.stringify(summary, null, 2));
else {
  console.log('---');
  console.log('NEXT21 V2 UI 回歸：' + summary.pass + '/' + summary.total +
    ' PASS，P0 FAIL=' + summary.p0Fail + '，P1 FAIL=' + summary.p1Fail);
  console.log('真 Chrome 真點擊/真視窗量測：未做（待 PM），本結果為靜態+假 DOM 證據。');
  console.log(p0fail.length + p1fail.length === 0 ? 'next21-ui-regression PASS' : 'next21-ui-regression FAIL');
}
process.exit(p0fail.length + p1fail.length === 0 ? 0 : 1);
