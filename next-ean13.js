'use strict';
/* next-ean13.js 真 EAN-13 條碼 NEXT19 N3（純前端、無外部依賴）
   ISBN-13 即 EAN-13，可直接傳入。非 13 碼或校驗碼錯誤一律報錯，不產生假條碼：
   encodeEan13 / renderSvg 丟 Error；labelHtml 回錯誤標籤（不含條碼 SVG），
   讓整批列印時單筆錯誤看得見、也不會印出掃不到的假條碼。
   用法：<script src="next-ean13.js"></script> 後 window.NextEan13；
         node next-ean13.js 跑 selftest（讀同目錄 books-knowder.json 24 本 ISBN）。 */
(function (root) {
/* 左側 L（奇同位）/ G（偶同位）、右側 R 編碼表，每碼 7 modules */
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
/* 首碼決定左側 6 碼的 L/G 同位型樣（首碼本身不印條、只印數字） */
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* 去除 ISBN 常見連字號/空白後回純數字字串；含其他字元回 null */
function normalizeEan13(code) {
  if (code == null) return null;
  const s = String(code).replace(/[-\s]/g, '');
  return /^\d+$/.test(s) ? s : null;
}

/* 校驗碼：傳前 12 碼（傳 13 碼則忽略末碼重算），回數字 0-9；格式錯丟 Error */
function ean13CheckDigit(code) {
  const s = normalizeEan13(code);
  if (!s || (s.length !== 12 && s.length !== 13)) throw new Error('EAN-13 校驗碼需 12 碼數字，收到：' + code);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3); /* 奇位 x1、偶位 x3 */
  return (10 - (sum % 10)) % 10;
}

function isValidEan13(code) {
  const s = normalizeEan13(code);
  return !!s && s.length === 13 && ean13CheckDigit(s) === Number(s[12]);
}

/* 12 碼補校驗碼成 13 碼；已是合法 13 碼原樣回；其餘丟 Error */
function completeEan13(code) {
  const s = normalizeEan13(code);
  if (s && s.length === 12) return s + ean13CheckDigit(s);
  if (isValidEan13(s)) return s;
  throw new Error('無法補成 EAN-13（需 12 碼或合法 13 碼）：' + code);
}

function assertValid(code) {
  const s = normalizeEan13(code);
  if (!s || s.length !== 13) throw new Error('EAN-13 需 13 碼數字，收到：' + code);
  const want = ean13CheckDigit(s);
  if (want !== Number(s[12])) throw new Error('EAN-13 校驗碼錯誤：' + s + ' 末碼應為 ' + want);
  return s;
}

/* 編碼成 95 modules 位元字串（'1'=黑條）：101 + 左6x7 + 01010 + 右6x7 + 101 */
function encodeEan13(code) {
  const s = assertValid(code);
  const parity = PARITY[Number(s[0])];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? L : G)[Number(s[i])];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[Number(s[i])];
  bits += '101';
  return bits; /* 3 + 42 + 5 + 42 + 3 = 95 */
}

function isGuard(i) { return i < 3 || (i >= 45 && i < 50) || i >= 92; } /* 起/中/訖 guard 位置 */

/* 回 SVG 字串：白底黑條、左右 quiet zone（11/7 modules）、guard bars 較長、數字文字。
   opts: { width=260, height=100, showText=true }；width/height 為 SVG 顯示尺寸（px 或 mm 數值皆可，viewBox 同步） */
function renderSvg(code, opts) {
  const s = assertValid(code);
  opts = opts || {};
  const width = Number(opts.width) > 0 ? Number(opts.width) : 260;
  const height = Number(opts.height) > 0 ? Number(opts.height) : 100;
  const showText = opts.showText !== false;
  const bits = encodeEan13(s);
  const quietL = 11, quietR = 7, total = quietL + 95 + quietR; /* 113 modules */
  const mw = width / total;
  const textH = showText ? Math.max(10, height * 0.18) : 0;
  const barH = height - textH;              /* 一般條高 */
  const guardH = barH + textH * 0.55;       /* guard bars 往下延伸進文字區 */
  const r2 = n => Math.round(n * 100) / 100;
  let rects = '<rect x="0" y="0" width="' + r2(width) + '" height="' + r2(height) + '" fill="#fff"/>';
  let i = 0;
  while (i < 95) {
    if (bits[i] !== '1') { i++; continue; }
    let j = i; /* 合併連續黑條，但不跨 guard/非 guard 邊界（高度不同） */
    while (j + 1 < 95 && bits[j + 1] === '1' && isGuard(j + 1) === isGuard(i)) j++;
    rects += '<rect x="' + r2((quietL + i) * mw) + '" y="0" width="' + r2((j - i + 1) * mw)
      + '" height="' + r2(isGuard(i) ? guardH : barH) + '" fill="#000"/>';
    i = j + 1;
  }
  let text = '';
  if (showText) {
    const fs = Math.max(8, Math.min(textH * 0.95, mw * 7.2));
    const y = height - textH * 0.12;
    const t = (x, str, anchor) => '<text x="' + r2(x) + '" y="' + r2(y) + '" font-family="monospace" font-size="'
      + r2(fs) + '" text-anchor="' + anchor + '" fill="#000">' + str + '</text>';
    text = t((quietL - 1.5) * mw, s[0], 'end')                              /* 首碼印在起 guard 左邊 */
      + t((quietL + 3 + 21) * mw, s.slice(1, 7), 'middle')                  /* 左 6 碼 */
      + t((quietL + 50 + 21) * mw, s.slice(7, 13), 'middle');               /* 右 6 碼（含校驗碼） */
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + r2(width) + '" height="' + r2(height)
    + '" viewBox="0 0 ' + r2(width) + ' ' + r2(height) + '" role="img" aria-label="EAN-13 ' + s + '">'
    + '<title>EAN-13 ' + s + '</title>' + rects + text + '</svg>';
}

function fmtPrice(price) {
  if (price == null || price === '') return '';
  const n = Number(price);
  if (!isFinite(n)) return esc(price);
  return 'NT$ ' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* 熱感標籤版面：labelHtml({title, price, barcode}, '58'|'80')，寬度以 mm 計（58/80 熱感紙）。
   barcode 非法時回紅框錯誤標籤（data-ean13-error），不含條碼 SVG。 */
function labelHtml(item, size) {
  item = item || {};
  const mm = String(size) === '80' ? 80 : 58;
  const pad = mm === 80 ? 4 : 3;
  const titleFs = mm === 80 ? 13 : 11, priceFs = mm === 80 ? 16 : 14;
  const box = 'width:' + mm + 'mm;box-sizing:border-box;padding:' + pad + 'mm;background:#fff;color:#000;'
    + 'font-family:sans-serif;text-align:center;page-break-inside:avoid;';
  if (!isValidEan13(item.barcode)) {
    return '<div class="ean13-label ean13-label-error" data-ean13-error="1" style="' + box
      + 'border:1px solid #b91c1c;color:#b91c1c;font-size:' + titleFs + 'px">'
      + '<div>' + esc(item.title || '') + '</div>'
      + '<div>條碼錯誤，未產生條碼：' + esc(item.barcode == null ? '(空)' : item.barcode) + '</div></div>';
  }
  const code = normalizeEan13(item.barcode);
  const svgW = (mm - pad * 2) * 3.78; /* mm→px 近似，SVG 內部等比縮放 */
  const price = fmtPrice(item.price);
  return '<div class="ean13-label" style="' + box + '">'
    + (item.title ? '<div style="font-size:' + titleFs + 'px;line-height:1.3;word-break:break-all">' + esc(item.title) + '</div>' : '')
    + (price ? '<div style="font-size:' + priceFs + 'px;font-weight:bold;margin:1mm 0">' + price + '</div>' : '')
    + '<div>' + renderSvg(code, { width: Math.round(svgW), height: mm === 80 ? 86 : 72, showText: true }) + '</div>'
    + '</div>';
}

const api = { ean13CheckDigit, isValidEan13, encodeEan13, renderSvg, labelHtml, normalizeEan13, completeEan13 };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.NextEan13 = api;

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const fs = require('fs'), path = require('path');
  /* 經典範例 5901234123457 + 校驗碼 */
  assert.strictEqual(ean13CheckDigit('590123412345'), 7, '範例校驗碼');
  assert.ok(isValidEan13('5901234123457'), '範例合法');
  assert.strictEqual(completeEan13('590123412345'), '5901234123457', '12碼補校驗');
  assert.ok(isValidEan13('978-626-931610-6'), 'ISBN 連字號可接受');
  /* 非法一律擋、不產假條碼 */
  assert.ok(!isValidEan13('5901234123458'), '校驗錯不合法');
  assert.ok(!isValidEan13('12345') && !isValidEan13('') && !isValidEan13(null) && !isValidEan13('97862693161a6'), '格式錯不合法');
  assert.throws(() => encodeEan13('5901234123458'), /校驗碼錯誤/, 'encode 校驗錯丟錯');
  assert.throws(() => encodeEan13('123'), /13 碼/, 'encode 非13碼丟錯');
  assert.throws(() => renderSvg('5901234123458'), /校驗碼錯誤/, 'renderSvg 校驗錯丟錯');
  assert.throws(() => ean13CheckDigit('123'), /12 碼/, 'checkDigit 格式錯丟錯');
  /* 編碼結構 + 反解回原碼（驗 L/G/R 表與同位型樣沒寫錯） */
  const decode = bits => {
    assert.strictEqual(bits.length, 95, '95 modules');
    assert.strictEqual(bits.slice(0, 3), '101', '起 guard');
    assert.strictEqual(bits.slice(45, 50), '01010', '中 guard');
    assert.strictEqual(bits.slice(92), '101', '訖 guard');
    let parity = '', digits = '';
    for (let k = 0; k < 6; k++) {
      const seg = bits.slice(3 + k * 7, 10 + k * 7);
      if (L.includes(seg)) { parity += 'L'; digits += L.indexOf(seg); }
      else { parity += 'G'; digits += G.indexOf(seg); }
    }
    const first = PARITY.indexOf(parity);
    assert.ok(first >= 0, '同位型樣可反推首碼');
    for (let k = 0; k < 6; k++) digits += R.indexOf(bits.slice(50 + k * 7, 57 + k * 7));
    return String(first) + digits;
  };
  assert.strictEqual(decode(encodeEan13('5901234123457')), '5901234123457', '編碼反解一致');
  /* SVG：白底、黑條 rect、guard 較長、文字數字、showText=false 無文字 */
  const svg = renderSvg('5901234123457', { width: 260, height: 100 });
  assert.ok(svg.startsWith('<svg') && svg.includes('<rect') && svg.includes('fill="#fff"') && svg.includes('fill="#000"'), 'SVG 白底黑條 rect');
  assert.ok((svg.match(/<rect/g) || []).length > 20, 'SVG 多根條 rect');
  assert.ok(svg.includes('>5</text>') && svg.includes('901234') && svg.includes('123457'), 'SVG 數字文字');
  const heights = [...svg.matchAll(/<rect[^>]*height="([\d.]+)" fill="#000"/g)].map(m => Number(m[1]));
  assert.ok(Math.max(...heights) > Math.min(...heights), 'guard bars 較長');
  assert.ok(!renderSvg('5901234123457', { showText: false }).includes('<text'), 'showText=false');
  /* 標籤 58/80 + 錯誤標籤不含 SVG + HTML 跳脫 */
  const lab58 = labelHtml({ title: '土地登記實務學霸筆記書', price: 650, barcode: '9786269316106' }, '58');
  const lab80 = labelHtml({ title: '<b>書</b>', price: 1234, barcode: '9786269316106' }, '80');
  assert.ok(lab58.includes('width:58mm') && lab58.includes('<svg') && lab58.includes('NT$ 650'), '58mm 標籤');
  assert.ok(lab80.includes('width:80mm') && lab80.includes('NT$ 1,234') && lab80.includes('&lt;b&gt;'), '80mm 標籤+跳脫');
  const badLab = labelHtml({ title: '壞碼書', price: 100, barcode: '9786269316107' }, '58');
  assert.ok(badLab.includes('data-ean13-error') && !badLab.includes('<svg'), '錯誤標籤不產假條碼');
  /* books-knowder.json 24 本 ISBN 全驗 */
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'books-knowder.json'), 'utf8'));
  const books = data.books || data;
  assert.strictEqual(books.length, 24, '24 本書');
  for (const b of books) {
    assert.ok(isValidEan13(b.isbn), 'ISBN 校驗過：' + b.isbn + ' ' + b.title);
    assert.strictEqual(ean13CheckDigit(b.isbn), Number(String(b.isbn)[12]), '校驗碼吻合：' + b.isbn);
    assert.strictEqual(decode(encodeEan13(b.isbn)), String(b.isbn), '編碼反解：' + b.isbn);
    assert.ok(renderSvg(b.isbn).includes('<rect'), 'SVG 含 rect：' + b.isbn);
    assert.ok(labelHtml({ title: b.title, price: b.list_price, barcode: b.isbn }, '58').includes('<svg'), '標籤含條碼：' + b.isbn);
  }
  console.log('next-ean13 selftest PASS（24 本 ISBN 校驗/編碼95/SVG/標籤 全過）');
}
})(typeof window !== 'undefined' ? window : globalThis);
