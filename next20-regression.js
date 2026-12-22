'use strict';
/* next20-regression.js — NEXT20 A2 測試即規格：推版前全套回歸彙整（2026-12-22）
   一條指令跑完全套：  node next20-regression.js [--verbose]
   紅（任一 FAIL）即擋推版，exit code 1；SKIP 不擋但必須在回報中明說原因。
   涵蓋：
     A. 各模組 selftest 子程序（存在者才跑，缺檔 SKIP 並明示）
     B. 冪等 / 衝突 / 損壞不覆寫 不變量（獨立於各模組 selftest 再驗一次，防 selftest 被改弱）
     C. 四頁 inline <script> 語法檢查 + 本機外部 script 檔語法檢查 + script src 存在/重複檢查
     D. secret grep（只抓「帶真值」的樣式；sb_publishable_ 公開金鑰明確排除；
        只回報檔名:行號與樣式名，絕不印出疑似 secret 的值本身）
     E. 登錄表差集（B1 MODULE-REGISTRY.md 存在才跑，口徑同其文末 Gate：
        根目錄 next*.js 與登錄表反引號 next*.js 雙向差集須為 0，任一邊多出＝FAIL；
        covers.js/supabase-sync.js/sw.js 為 B1 明定非 next-* 管制範圍，不入差集）
     F. python 16 tests（test_pos.py，unittest）
   本檔不連網、不寫入任何資料（不變量檢查全用記憶體假 storage）。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const VERBOSE = process.argv.includes('--verbose');
const results = []; /* {status:'PASS'|'FAIL'|'SKIP', section, name, detail} */
function record(status, section, name, detail) {
  results.push({ status, section, name, detail: detail || '' });
  console.log('[' + status + '] ' + section + ' ' + name + (detail ? ' — ' + detail : ''));
}
const pass = (s, n, d) => record('PASS', s, n, d);
const fail = (s, n, d) => record('FAIL', s, n, d);
const skip = (s, n, d) => record('SKIP', s, n, d);
const exists = f => fs.existsSync(path.join(ROOT, f));
const mem = () => {
  const m = {};
  return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); },
           removeItem: k => { delete m[k]; }, _m: m };
};

/* ---------- A. 模組 selftest ---------- */
const SELFTESTS = [
  'next19-core.js', 'next-ean13.js', 'next-cas.js',
  'next-import-partners.js', 'next-logistics.js', 'next-realtime-precheck.js',
  'next-contract.js' /* NEXT20 A1，存在才跑 */
];
function sectionSelftests() {
  for (const f of SELFTESTS) {
    if (!exists(f)) { skip('A-selftest', f, '檔案不存在（存在者才跑）'); continue; }
    const r = spawnSync(process.execPath, [path.join(ROOT, f)],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    const out = ((r.stdout || '') + (r.stderr || '')).trim();
    const lastLine = out.split('\n').filter(Boolean).pop() || '(無輸出)';
    if (r.error) fail('A-selftest', f, '執行錯誤/逾時：' + r.error.message);
    else if (r.status === 0 && /PASS/.test(out)) pass('A-selftest', f, lastLine.slice(0, 90));
    else fail('A-selftest', f, 'exit=' + r.status + ' ' + lastLine.slice(0, 120));
    if (VERBOSE || (r.status !== 0)) console.log(out.split('\n').map(l => '    | ' + l).join('\n'));
  }
}

/* ---------- B. 冪等 / 衝突 / 損壞不覆寫 不變量 ---------- */
function check(section, name, fn) {
  try { const d = fn(); pass(section, name, typeof d === 'string' ? d : ''); }
  catch (e) { fail(section, name, e && e.message ? e.message : String(e)); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

function sectionInvariants() {
  const S = 'B-invariant';
  /* CAS：衝突不覆寫、損壞不覆寫、mutator 拋錯不寫 */
  if (exists('next-cas.js')) {
    const cas = require(path.join(ROOT, 'next-cas.js'));
    check(S, 'cas 衝突不覆寫', () => {
      const s = mem();
      assert(cas.casWrite(s, 'k', 0, () => ({ stock: 10 })).ok, '首寫失敗');
      const a = cas.casRead(s, 'k'), b = cas.casRead(s, 'k');
      assert(cas.casWrite(s, 'k', a.rev, v => ({ stock: v.stock - 3 })).ok, 'A 寫失敗');
      const r = cas.casWrite(s, 'k', b.rev, v => ({ stock: v.stock - 5 }));
      assert(!r.ok && r.conflict === true, 'B 同 rev 未回 conflict');
      assert(cas.casRead(s, 'k').value.stock === 7, '衝突後值被覆寫');
    });
    check(S, 'cas 損壞不覆寫 + mutator 拋錯不寫', () => {
      const s = mem(); s.setItem('bad', '{壞');
      assert(!cas.casWrite(s, 'bad', 0, () => 1).ok && s.getItem('bad') === '{壞', '損壞值被覆寫');
      const s2 = mem(); cas.casWrite(s2, 'k', 0, () => 1);
      const before = s2.getItem('k');
      assert(!cas.casWrite(s2, 'k', 1, () => { throw new Error('boom'); }).ok, '拋錯未擋');
      assert(s2.getItem('k') === before, '拋錯後仍寫入');
    });
  } else skip(S, 'cas 不變量', 'next-cas.js 不存在');

  /* 匯入：冪等重跑、損壞/非陣列不覆寫、dryRunStock 不改 catalog */
  if (exists('next-import-partners.js')) {
    const imp = require(path.join(ROOT, 'next-import-partners.js'));
    const csv = 'name,phone,email,payRate\n甲出版社,02-11111111,a@example.com,70\n乙出版社,0912345678,b@example.com,80\n';
    check(S, 'import 冪等重跑 created=0/updated=0/筆數不變', () => {
      const s = mem();
      const r1 = imp.importPartners(s, 'supplier', csv);
      assert(r1.ok && r1.created === 2, '首匯 created 應 2，實 ' + JSON.stringify(r1));
      const r2 = imp.importPartners(s, 'supplier', csv);
      assert(r2.created === 0 && r2.updated === 0, '重跑 created/updated 應 0/0，實 ' + r2.created + '/' + r2.updated);
      assert(JSON.parse(s.getItem(imp.KEYS.supplier)).length === 2, '重跑後筆數改變');
    });
    check(S, 'import 損壞 JSON / 非陣列不覆寫', () => {
      const s = mem(); s.setItem(imp.KEYS.supplier, '{壞');
      assert(!imp.importPartners(s, 'supplier', csv).ok && s.getItem(imp.KEYS.supplier) === '{壞', '損壞值被覆寫');
      const s2 = mem(); s2.setItem(imp.KEYS.customer, '{"a":1}');
      assert(!imp.applyPartners(s2, 'customer', [{ name: 'x' }]).ok && s2.getItem(imp.KEYS.customer) === '{"a":1}', '非陣列被覆寫');
    });
    check(S, 'dryRunStock 不修改 catalog', () => {
      const catalog = { '9786269316106': { title: '土地登記', stock: 10, price: 650 } };
      const snapshot = JSON.stringify(catalog);
      imp.dryRunStock('barcode,stock\n9786269316106,99\n', catalog);
      assert(JSON.stringify(catalog) === snapshot, 'dry-run 改了 catalog');
    });
  } else skip(S, 'import 不變量', 'next-import-partners.js 不存在');

  /* 物流：重複出貨不重複扣、退回不重複入庫、rev 衝突擋、損壞不覆寫 */
  if (exists('next-logistics.js')) {
    const lg = require(path.join(ROOT, 'next-logistics.js'));
    check(S, 'logistics 出貨/退回冪等（不重複扣/入庫）', () => {
      const s = mem();
      s.setItem(lg.CATKEY, JSON.stringify({ '9786269316106': { title: '土地登記', stock: 10, price: 650 } }));
      const now = Date.parse('2026-12-22T10:00:00+08:00');
      const r = lg.createShipment(s, { source: 'order', recipient: '王小明', address: '台北市',
        carrier: 'tcat', freight: 80, items: [{ barcode: '9786269316106', qty: 3 }] }, now);
      assert(r.ok, '建單失敗：' + r.error);
      const id = r.shipment.id;
      lg.setPicked(s, id, '9786269316106', true);
      assert(lg.transition(s, id, 'packed', now).ok, '打包失敗');
      assert(lg.transition(s, id, 'shipped', now).ok, '出貨失敗');
      assert(!lg.transition(s, id, 'shipped', now).ok, '重複出貨未擋');
      assert(JSON.parse(s.getItem(lg.CATKEY))['9786269316106'].stock === 7, '重複扣庫存');
      assert(lg.transition(s, id, 'transit', now).ok && lg.transition(s, id, 'delivered', now).ok, '運送/送達失敗');
      assert(lg.transition(s, id, 'returned', now).ok, '退回失敗');
      assert(!lg.transition(s, id, 'returned', now).ok, '重複退回未擋');
      assert(JSON.parse(s.getItem(lg.CATKEY))['9786269316106'].stock === 10, '退回入庫數量錯');
    });
    check(S, 'logistics rev 衝突擋 + 損壞不覆寫', () => {
      const s = mem();
      s.setItem(lg.CATKEY, JSON.stringify({ '9786269316106': { title: '土地登記', stock: 10, price: 650 } }));
      const now = Date.parse('2026-12-22T10:00:00+08:00');
      const r = lg.createShipment(s, { recipient: '李四', address: '高雄', carrier: 'post',
        items: [{ barcode: '9786269316106', qty: 1 }] }, now);
      assert(r.ok, '建單失敗：' + r.error);
      assert(!lg.transition(s, r.shipment.id, 'exception', now, { expectedRev: 999 }).ok, 'rev 衝突未擋');
      const broken = mem(); broken.setItem(lg.SHIPKEY, '{壞');
      const rb = lg.createShipment(broken, { recipient: 'a', carrier: 'pickup',
        items: [{ barcode: '9786269316106', qty: 1 }] }, now);
      assert(!rb.ok && broken.getItem(lg.SHIPKEY) === '{壞', '損壞物流資料被覆寫');
    });
  } else skip(S, 'logistics 不變量', 'next-logistics.js 不存在');

  /* next19-core：找不到商品不靜默、銷退綁原單、saleId 不碰撞 */
  if (exists('next19-core.js')) {
    const core = require(path.join(ROOT, 'next19-core.js'));
    check(S, 'next19 找不到商品明確報錯（不靜默跳過）', () => {
      const r = core.validateCart({ '0000000000000': 1 }, {});
      assert(!r.ok && /找不到商品/.test(r.error), '未知條碼未明確報錯');
    });
    check(S, 'next19 銷退無原單拒件 + 累計超退拒', () => {
      const state = { catalog: { A: { price: 650, stock: 5 } },
        sales: [{ id: 'SALE1', total: 1170, items: [{ barcode: 'A', qty: 2, unit_price: 650, subtotal: 1300 }] }],
        salesReturns: [{ saleId: 'SALE1', barcode: 'A', qty: 1, amount: 585 }] };
      assert(!core.validateSalesReturn(state, { barcode: 'A', qty: 1 }).ok, '無原單未拒');
      assert(!core.validateSalesReturn(state, { barcode: 'A', qty: 2, saleId: 'SALE1' }).ok, '累計超退未拒');
    });
    check(S, 'next19 saleId 500 次不碰撞', () => {
      const m = {}; const st = { getItem: k => m[k] || null, setItem: (k, v) => { m[k] = v; } };
      const ids = {};
      for (let i = 0; i < 500; i++) {
        const r = core.newSaleId(Object.keys(ids), Date.now(), st);
        assert(r.ok && !ids[r.id], 'saleId 碰撞或失敗於第 ' + i + ' 次');
        ids[r.id] = 1;
      }
    });
  } else skip(S, 'next19 不變量', 'next19-core.js 不存在');

  /* EAN-13：錯碼不產生假條碼 */
  if (exists('next-ean13.js')) {
    const ean = require(path.join(ROOT, 'next-ean13.js'));
    check(S, 'ean13 錯校驗碼丟錯、labelHtml 不含假 SVG', () => {
      let threw = false;
      try { ean.encodeEan13('9786269316107'); } catch (e) { threw = true; }
      assert(threw, '錯校驗碼未丟錯');
      assert(!/<svg/i.test(ean.labelHtml('9786269316107', 'x')), '錯誤標籤含條碼 SVG');
      assert(ean.isValidEan13('9786269316106'), '正確 ISBN 被判無效');
    });
  } else skip(S, 'ean13 不變量', 'next-ean13.js 不存在');
}

/* ---------- C. 四頁 inline 語法 + 外部 script ---------- */
const PAGES = ['index.html', 'admin.html', 'shop.html', 'mobile.html'];
function pageScriptSrcs(html) {
  const srcs = [];
  const re = /<script\b[^>]*\bsrc\s*=\s*"([^"]+)"[^>]*>/gi;
  let m; while ((m = re.exec(html))) srcs.push(m[1]);
  return srcs;
}
function sectionPages() {
  const S = 'C-pages';
  for (const page of PAGES) {
    if (!exists(page)) { fail(S, page, '頁面檔案不存在'); continue; }
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    /* inline 語法：無 src 的 script 逐塊 compile（不執行） */
    const blocks = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      if (/\bsrc\s*=/.test(m[1])) continue;
      const type = (m[1].match(/\btype\s*=\s*"([^"]+)"/i) || [])[1] || '';
      if (type && !/javascript|ecmascript/i.test(type)) continue; /* JSON-LD 等非 JS 跳過 */
      if (m[2].trim()) blocks.push(m[2]);
    }
    let bad = null;
    blocks.forEach((code, i) => {
      if (bad) return;
      try { new vm.Script(code, { filename: page + '#inline-' + (i + 1) }); }
      catch (e) { bad = 'inline 第 ' + (i + 1) + ' 塊語法錯：' + e.message.split('\n')[0]; }
    });
    if (bad) fail(S, page + ' inline 語法', bad);
    else pass(S, page + ' inline 語法', blocks.length + ' 塊 compile OK');
    /* src 存在 + 同頁不重複載入 */
    const srcs = pageScriptSrcs(html).filter(s => !/^(https?:)?\/\//.test(s));
    const missing = srcs.filter(s => !exists(s.split(/[?#]/)[0]));
    const dup = srcs.filter((s, i) => srcs.indexOf(s) !== i);
    if (missing.length) fail(S, page + ' script src', '缺檔：' + [...new Set(missing)].join(', '));
    else if (dup.length) fail(S, page + ' script src', '同頁重複載入：' + [...new Set(dup)].join(', '));
    else pass(S, page + ' script src', srcs.length + ' 個本機 src 皆存在且不重複');
  }
  /* 根目錄所有 .js 語法（排除備份） */
  const jsFiles = fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && !f.includes('.bak'));
  const badJs = [];
  for (const f of jsFiles) {
    try { new vm.Script(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f }); }
    catch (e) { badJs.push(f + '（' + e.message.split('\n')[0] + '）'); }
  }
  if (badJs.length) fail(S, '根目錄 .js 語法', badJs.join('; '));
  else pass(S, '根目錄 .js 語法', jsFiles.length + ' 檔 compile OK');
}

/* ---------- D. secret grep ---------- */
function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === '__pycache__' || name === 'node_modules' || name.includes('.bak')) continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(js|html|md|json|py|txt|csv|webmanifest)$/.test(name)) out.push(p);
  }
  return out;
}
function sectionSecrets() {
  const S = 'D-secret';
  /* 樣式以字串拼接組裝，避免本檔自己的樣式定義被誤判；且掃描時排除本檔。 */
  const P = [
    ['supabase-secret-key', new RegExp('sb_' + 'secret_[A-Za-z0-9_-]{8,}')],
    ['supabase-pat', new RegExp('sbp_' + '[a-f0-9]{20,}')],
    ['openai-style-key', new RegExp('sk-' + '(proj-)?[A-Za-z0-9_-]{20,}')],
    ['github-token', new RegExp('(ghp_' + '[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})')],
    ['aws-access-key', new RegExp('AKIA' + '[0-9A-Z]{16}')],
    ['private-key', new RegExp('-----BEGIN [A-Z ]*PRIVATE' + ' KEY-----')],
    ['discord-webhook-url', new RegExp('discord(app)?\\.com/api/webhooks/' + '\\d{5,}/[A-Za-z0-9_-]{10,}')],
    ['slack-webhook-url', new RegExp('hooks\\.slack\\.com/services/' + 'T[A-Za-z0-9/]{10,}')],
    ['telegram-bot-token', new RegExp('\\b\\d{8,}:AA' + '[A-Za-z0-9_-]{30,}')],
    ['generic-secret-assignment', new RegExp(
      '(api[_-]?key|secret|token|password)\\s*[:=]\\s*[\'"][A-Za-z0-9_\\-./+]{24,}[\'"]', 'i')]
  ];
  const JWT = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
  const DUMMY = /example|placeholder|dummy|test|xxxx|<[^>]+>|your[-_]|REPLACE/i;
  const selfName = path.basename(__filename);
  const files = walk(ROOT, []).filter(p => path.basename(p) !== selfName);
  const hits = [];
  let publishableCount = 0;
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      publishableCount += (line.match(/sb_publishable_[A-Za-z0-9_-]+/g) || []).length;
      /* 先剔除 publishable 公開金鑰再掃，避免 generic 樣式誤判 */
      const scrubbed = line.replace(/sb_publishable_[A-Za-z0-9_-]+/g, 'PUBLISHABLE');
      for (const [name, re] of P) {
        const m = scrubbed.match(re);
        if (m && !DUMMY.test(m[0])) hits.push(rel + ':' + (i + 1) + ' [' + name + ']');
      }
      let jm;
      while ((jm = JWT.exec(scrubbed))) {
        try {
          const payload = JSON.parse(Buffer.from(jm[0].split('.')[1], 'base64url').toString('utf8'));
          if (payload.role === 'service_role') hits.push(rel + ':' + (i + 1) + ' [jwt-service-role]');
        } catch (e) { /* 解不出 payload 的不判 */ }
      }
    });
  }
  if (hits.length) fail(S, 'secret grep', hits.length + ' 處疑似真值（只列位置不列值）：' + hits.slice(0, 10).join('; '));
  else pass(S, 'secret grep', '掃 ' + files.length + ' 檔無真值樣式（sb_publishable_ 公開金鑰 ' + publishableCount + ' 處已排除）');
}

/* ---------- E. 登錄表差集（B1 檔存在才跑） ---------- */
function sectionRegistry() {
  const S = 'E-registry';
  const candidates = [];
  for (const dir of [ROOT, path.join(ROOT, 'docs')]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.includes('.bak') || name === 'REGRESSION-CHECKLIST.md' ||
          name === path.basename(__filename)) continue;
      if (/(registry|登錄|module[-_]?(list|index|registry)|模組清單)/i.test(name) &&
          /\.(js|json|md)$/.test(name)) candidates.push(path.join(dir, name));
    }
  }
  if (!candidates.length) {
    skip(S, '登錄表差集', '未找到登錄表檔（B1 尚未交付或檔名不符 registry/登錄/module-list 樣式）');
    return;
  }
  for (const file of candidates) {
    const rel = path.relative(ROOT, file);
    const text = fs.readFileSync(file, 'utf8');
    /* 口徑同 B1 文末 Gate：登錄＝反引號包的 next*.js；實際＝根目錄 ls next*.js */
    const registered = new Set((text.match(/`next[0-9a-z-]*\.js`/g) || [])
      .map(s => s.replace(/`/g, '')));
    const actual = new Set(fs.readdirSync(ROOT)
      .filter(f => /^next.*\.js$/.test(f) && !f.includes('.bak')));
    const dangling = [...registered].filter(f => !actual.has(f));
    const unregistered = [...actual].filter(f => !registered.has(f));
    if (dangling.length || unregistered.length) {
      fail(S, rel + ' 差集',
        (dangling.length ? '登錄但缺檔：' + dangling.join(', ') + '；' : '') +
        (unregistered.length ? '有檔但未登錄：' + unregistered.join(', ') : ''));
    } else {
      pass(S, rel + ' 差集', 'next*.js 共 ' + actual.size + ' 檔，雙向差集 0');
    }
  }
}

/* ---------- F. python 16 tests ---------- */
function sectionPython() {
  const S = 'F-python';
  if (!exists('test_pos.py')) { skip(S, 'test_pos.py', '檔案不存在'); return; }
  let r = null, used = null;
  for (const py of ['python3', 'python']) {
    r = spawnSync(py, ['-m', 'unittest', 'test_pos'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    if (!r.error || r.error.code !== 'ENOENT') { used = py; break; }
  }
  if (!used) { fail(S, 'test_pos.py', '找不到 python3/python，無法驗證 16 tests'); return; }
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  const ran = (out.match(/Ran (\d+) tests/) || [])[1];
  if (r.status === 0 && ran === '16') pass(S, 'test_pos.py', used + ' unittest Ran 16 tests OK');
  else if (r.status === 0) fail(S, 'test_pos.py', '全過但數量不是 16（Ran ' + (ran || '?') + '）— 規格變更須同步更新清單');
  else fail(S, 'test_pos.py', 'exit=' + r.status + ' ' + out.split('\n').filter(Boolean).pop());
  if (VERBOSE || r.status !== 0) console.log(out.split('\n').map(l => '    | ' + l).join('\n'));
}

/* ---------- 主流程 ---------- */
console.log('=== NEXT20 回歸全套（node next20-regression.js）' + new Date().toISOString() + ' ===');
sectionSelftests();
sectionInvariants();
sectionPages();
sectionSecrets();
sectionRegistry();
sectionPython();
const n = s => results.filter(r => r.status === s).length;
console.log('=== 結果：PASS=' + n('PASS') + ' FAIL=' + n('FAIL') + ' SKIP=' + n('SKIP') +
  '（共 ' + results.length + ' 項）===');
if (n('FAIL') > 0) {
  console.log('🔴 有 FAIL — 擋推版，先修紅再推。');
  process.exit(1);
}
console.log('🟢 全綠（SKIP 須在回報中明說原因）— 可進 Chrome 真點擊清單（REGRESSION-CHECKLIST.md）。');
