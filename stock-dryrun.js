#!/usr/bin/env node
/* stock-dryrun.js — 真庫存匯入 dry-run CLI（第3階準備，唯讀不寫入）
   用法: node stock-dryrun.js <csv檔> [--strict]
   驗證: 既有 next12-stock-import 純函數（EAN檢查碼/重複/負數/小數硬錯誤）
         + 條碼須存在 24 本 knowder 清單（未知=硬錯誤）
         + 缺漏書目（清單有、CSV 無）列出
         + 對帳: 總冊數、定價×庫存總金額
   基準目錄: books-knowder.json 24 本、庫存假設 10（僅供 diff 預覽，非真庫存）
   exit: 0 全過 / 1 有警告（--strict 時警告升 2）/ 2 硬錯誤
   絕不寫入任何檔案/DB/雲端；正式匯入流程見 STOCK-IMPORT-RUNBOOK.md */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('./next12-stock-import.js');

function main(argv) {
  const args = argv.slice(2);
  const strict = args.includes('--strict');
  const csvPath = args.find((a) => !a.startsWith('--'));
  if (!csvPath) {
    console.error('用法: node stock-dryrun.js <csv檔> [--strict]');
    return 2;
  }
  const csvText = fs.readFileSync(csvPath, 'utf8');
  const books = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'books-knowder.json'), 'utf8')).books;
  const knowder = new Map(books.map((b) => [b.isbn, b]));
  const catalog = {};
  for (const b of books) catalog[b.isbn] = { barcode: b.isbn, title: b.title,
    price: b.list_price, stock: 10, safetyStock: 3, kind: 'book' };

  // 單次解析: dryRun 內部 validateCsv 一次，validRows 供白名單/對帳重用
  const plan = S.dryRun(catalog, csvText);
  const errors = [...plan.errors];
  const warnings = [...plan.warnings];

  // 白名單: 條碼正規化（去連字號/空白）後須在 24 本清單
  const seenBarcodes = new Set();
  for (const r of plan.validRows) {
    const code = String(r.barcode).replace(/[-\s]/g, '');
    seenBarcodes.add(code);
    if (!knowder.has(code))
      errors.push({ line: r._line, barcode: code, field: 'whitelist',
        message: '條碼不在知識達 24 本清單（未知條碼，禁止匯入）' });
    else if (knowder.get(code).title !== r.title)
      warnings.push({ line: r._line, barcode: code, field: 'title',
        message: `書名與清單不符（清單: ${knowder.get(code).title}）` });
    else if (knowder.get(code).list_price !== r.price)
      warnings.push({ line: r._line, barcode: code, field: 'price',
        message: `定價與清單不符（清單: ${knowder.get(code).list_price}）` });
  }
  // 缺漏: 清單有、CSV 無（含空 CSV 全缺漏）
  const missing = books.filter((b) => !seenBarcodes.has(b.isbn));

  // 對帳: 只計白名單內有效列
  const counted = plan.validRows.filter((r) => knowder.has(String(r.barcode).replace(/[-\s]/g, '')));
  const totalStock = counted.reduce((a, r) => a + r.stock, 0);
  const totalValue = counted.reduce((a, r) => a + r.price * r.stock, 0);

  console.log('=== 真庫存 dry-run（唯讀，未寫入）===');
  console.log(`CSV: ${csvPath}`);
  console.log(`列數 ${plan.validation.rows} / 有效 ${plan.validation.valid} / 硬錯誤 ${errors.length} / 警告 ${warnings.length}`);
  for (const e of errors) console.log(`  [錯誤] 第${e.line}列 ${e.barcode || ''} ${e.field}: ${e.message}`);
  for (const w of warnings) console.log(`  [警告] 第${w.line}列 ${w.barcode || ''} ${w.field}: ${w.message}`);
  console.log(`缺漏書目 ${missing.length} 本` + (missing.length
    ? ': ' + missing.map((b) => `${b.isbn} ${b.title}`).join('；') : '（24 本全覆蓋）'));
  console.log(`對帳: 總冊數 ${totalStock} 本 / 總金額（定價×庫存）NT$${totalValue.toLocaleString('en-US')}`);
  console.log(`diff 摘要（基準庫存假設10）: 更新 ${plan.diff.summary.updated} / 新增 ${plan.diff.summary.added} / 未變 ${plan.diff.summary.unchanged}`);
  console.log(`diffHash: ${plan.diffHash}`);
  console.log(`確認字串（正式匯入時綁定）: ${plan.confirmPhrase}`);
  console.log(`輸入目錄未被修改: ${plan.inputUnchanged ? '是' : '否（異常！）'}`);

  if (errors.length) { console.log('結論: FAIL 硬錯誤，禁止匯入，先修 CSV 重跑'); return 2; }
  if (missing.length) { console.log('結論: FAIL 缺漏書目未全覆蓋，禁止匯入（補齊或確認下架後再議）'); return 2; }
  if (warnings.length) {
    console.log(strict ? '結論: FAIL --strict 警告視同錯誤' : '結論: PASS（有警告，人工確認後可進 runbook 閘門）');
    return strict ? 2 : 1;
  }
  console.log('結論: PASS 可進 runbook 閘門（備份→確認字串→匯入→雲端另閘門）');
  return 0;
}

if (require.main === module) process.exit(main(process.argv));
module.exports = { main };
