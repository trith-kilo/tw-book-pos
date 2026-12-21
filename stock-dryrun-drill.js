/* stock-dryrun-drill.js — dry-run CLI 假資料演練（不碰真資料、不上傳）
   案例: 正常24本填滿/負數/未知條碼/重複/缺漏1本/範本空白庫存/安全庫存警告 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const books = JSON.parse(fs.readFileSync(path.join(__dirname, 'books-knowder.json'), 'utf8')).books;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-dryrun-'));
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n); };

function run(name, csv, extra = []) {
  const f = path.join(tmp, name + '.csv');
  fs.writeFileSync(f, csv);
  try {
    const out = execFileSync('node', [path.join(__dirname, 'stock-dryrun.js'), f, ...extra],
      { encoding: 'utf8' });
    return { code: 0, out };
  } catch (e) { return { code: e.status, out: (e.stdout || '') + (e.stderr || '') }; }
}
const header = '條碼,書名,定價,庫存,安全庫存,倉位,成本';
const row = (b, stock, safety = 3) => [b.isbn, b.title, b.list_price, stock, safety, '', ''].join(',');
const full = (stocks) => header + '\n' + books.map((b, i) => row(b, stocks(i))).join('\n') + '\n';

// 1 正常: 庫存假設 i+5，全 >= 安全庫存3
let r = run('normal', full((i) => i + 5));
const expectStock = books.reduce((a, _, i) => a + i + 5, 0);
const expectValue = books.reduce((a, b, i) => a + b.list_price * (i + 5), 0);
ok('正常24本 exit0', r.code === 0);
ok(`對帳總冊數 ${expectStock}`, r.out.includes(`總冊數 ${expectStock} 本`));
ok(`對帳總金額 ${expectValue}`, r.out.includes(`NT$${expectValue.toLocaleString('en-US')}`));
ok('24本全覆蓋', r.out.includes('24 本全覆蓋'));
console.log(r.out.split('\n').slice(-4).join('\n'));

// 2 負數
r = run('negative', full((i) => (i === 0 ? -1 : 5)));
ok('負庫存 exit2 硬錯誤', r.code === 2 && r.out.includes('庫存不可為負數'));

// 3 未知條碼（EAN檢查碼正確但不在24本）
r = run('unknown', full(() => 5) + '9789571234564,外來書,300,5,3,,\n');
ok('未知條碼 exit2 白名單硬錯誤', r.code === 2 && r.out.includes('不在知識達 24 本清單'));

// 4 重複
r = run('duplicate', full(() => 5) + row(books[0], 5) + '\n');
ok('重複條碼 exit2', r.code === 2 && r.out.includes('重複品項'));

// 5 缺漏1本
r = run('missing', header + '\n' + books.slice(1).map((b) => row(b, 5)).join('\n') + '\n');
ok('缺漏1本 exit2 並列出書名', r.code === 2 && r.out.includes('缺漏書目 1 本') && r.out.includes(books[0].title));

// 6 範本原樣（庫存全空白）= 24 硬錯誤
const tpl = fs.readFileSync('/home/hatch/workspace/proactivity/knowder-stock-template.csv', 'utf8');
r = run('template-blank', tpl);
ok('範本空白庫存 exit2（須填滿，0也要填）', r.code === 2 && r.out.includes('庫存缺值'));

// 7 安全庫存>庫存 警告 exit1，--strict exit2
r = run('warning', full((i) => (i === 0 ? 1 : 5)));
ok('安全庫存警告 exit1', r.code === 1 && r.out.includes('將觸發補貨警示'));
r = run('warning-strict', full((i) => (i === 0 ? 1 : 5)), ['--strict']);
ok('--strict 警告 exit2', r.code === 2);

console.log(`PASS=${pass} FAIL=${fail} fetch=0 tmp=${tmp}`);
process.exit(fail ? 1 : 0);
