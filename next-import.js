/* next-import.js — 模組3 CSV 匯入骨架 (庫存/供應商/客戶): 解析/驗證/重複偵測, 純邏輯不碰 DOM/localStorage
   作者: hy4flash-free (🐧QQ團, custom.workbuddy free) 產出函數片段; PM 組裝 UMD 外殼與自測 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NextImport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
function normalizeCode(s){return String(s||'').replace(/[\s-]/g,'').toUpperCase()}
function validBarcode(c){const s=normalizeCode(c);if(!/^\d{8,14}$/.test(s))return false;if(/^97[89]\d{10}$/.test(s)){let n=0;for(let i=0;i<12;i++)n+=+s[i]*(i%2?3:1);return (10-n%10)%10===+s[12]}return true}

function parseCSV(text){
  text=String(text??''); if(text.charCodeAt(0)===0xFEFF) text=text.slice(1);
  let i=0,line=1,n=text.length,rows=[],errors=[],headers=null;
  const nl=p=>text[p]==='\n'||(text[p]==='\r'&&text[p+1]==='\n');
  const add=(f,ln)=>{
    if(f.length===1&&f[0]==='') return;
    if(headers===null){ headers=f.slice(); return; }
    if(f.length!==headers.length){
      errors.push({line:ln,message:'欄位數不符'});
      f.length=headers.length;
      for(let k=0;k<headers.length;k++) if(f[k]===undefined) f[k]='';
    }
    rows.push({line:ln,values:f.slice()});
  };
  while(i<n){
    const ln=line,f=[];
    let done=false;
    while(i<n&&!done){
      let v='';
      if(text[i]==='"'){
        i++; let closed=false;
        while(i<n){ const c=text[i];
          if(c==='"'){ if(text[i+1]==='"'){ v+='"'; i+=2; } else { i++; closed=true; break; } }
          else if(nl(i)){ v+=c==='\r'?'\r\n':'\n'; line++; i+=c==='\r'?2:1; }
          else { v+=c; i++; }
        }
        if(!closed) errors.push({line:ln,message:'引號未結束'});
        while(i<n&&text[i]!==','&&!nl(i)) i++;
      } else {
        while(i<n&&text[i]!==','&&!nl(i)) v+=text[i++];
        v=v.trim();
      }
      f.push(v);
      if(i>=n) done=true;
      else if(text[i]===','){ i++; if(i>=n){ f.push(''); done=true; } }
      else { i+=text[i]==='\r'?2:1; line++; done=true; }
    }
    add(f,ln);
  }
  return {headers:headers||[],rows,errors};
}

const SCHEMAS = {
  inventory: [
    { key: "barcode", aliases: ["條碼", "ISBN", "isbn", "barcode"], required: true, kind: "barcode" },
    { key: "title", aliases: ["書名", "名稱", "title"], required: true, kind: "text" },
    { key: "price", aliases: ["售價", "定價", "price", "list_price"], required: true, kind: "money" },
    { key: "stock", aliases: ["庫存", "數量", "stock", "qty"], required: true, kind: "int" },
    { key: "cost", aliases: ["成本", "cost"], required: false, kind: "money" },
    { key: "safetyStock", aliases: ["安全庫存", "safetyStock"], required: false, kind: "int" },
    { key: "author", aliases: ["作者", "author"], required: false, kind: "text" },
    { key: "publisher", aliases: ["出版社", "publisher"], required: false, kind: "text" }
  ],
  supplier: [
    { key: "name", aliases: ["名稱", "供應商", "name"], required: true, kind: "text" },
    { key: "contact", aliases: ["聯絡人", "contact"], required: false, kind: "text" },
    { key: "phone", aliases: ["電話", "phone"], required: false, kind: "phone" },
    { key: "email", aliases: ["email", "信箱"], required: false, kind: "email" },
    { key: "taxId", aliases: ["統一編號", "統編", "taxId"], required: false, kind: "text" },
    { key: "address", aliases: ["地址", "address"], required: false, kind: "text" }
  ],
  customer: [
    { key: "name", aliases: ["名稱", "客戶", "name"], required: true, kind: "text" },
    { key: "contact", aliases: ["聯絡人", "contact"], required: false, kind: "text" },
    { key: "phone", aliases: ["電話", "phone"], required: false, kind: "phone" },
    { key: "email", aliases: ["email", "信箱"], required: false, kind: "email" },
    { key: "level", aliases: ["等級", "level"], required: false, kind: "text" },
    { key: "address", aliases: ["地址", "address"], required: false, kind: "text" }
  ]
};

function validateImport(type,text,existingKeys){
 if(!SCHEMAS[type])return{ok:false,records:[],errors:[{line:1,field:'type',message:'未知匯入類型: '+type}],duplicates:[]}; // PM QA 修復: 未知 type 不得回 ok
 const p=parseCSV(text),errors=(p.errors||[]).slice(),schema=SCHEMAS[type],lo=s=>String(s??'').trim().toLowerCase(),arr=a=>Array.isArray(a)?a:a?[a]:[],map={};
 (p.headers||[]).forEach((h,i)=>schema.forEach(f=>{if(map[f.key]===undefined&&arr(f.aliases||[f.key]).concat(f.key).some(a=>lo(a)===lo(h)))map[f.key]=i}));
 const miss=schema.filter(f=>f.required&&map[f.key]===undefined);
 if(miss.length){miss.forEach(f=>errors.push({line:1,field:f.key,message:'缺少必填欄位: '+f.key}));return{ok:false,records:[],errors,duplicates:[]}}
 const exist=new Set((existingKeys||[]).map(String)),seen=new Set(),records=[],duplicates=[],re=/^[^\s@]+@[^\s@]+\.[^\s@]+$/,keyOf=r=>type==='inventory'?r.barcode:(r.name||'')+'|'+(r.phone||'');
 (p.rows||[]).forEach(row=>{const line=row.line,rec={_line:line};let bad=false,add=(f,m)=>{errors.push({line,field:f.key,message:m});bad=true};
  schema.forEach(f=>{const v=String((row.values||[])[map[f.key]]??'').trim();if(!v){if(f.required)add(f,'必填欄位不能為空: '+f.key);return}
   if(f.kind==='int'){const n=Number(v);if(!Number.isInteger(n)||n<0)add(f,'必須是非負整數: '+f.key);else rec[f.key]=n}
   else if(f.kind==='money'){const n=Number(v);if(!Number.isFinite(n)||n<0)add(f,'必須是非負數字: '+f.key);else rec[f.key]=n}
   else if(f.kind==='email'){if(!re.test(v))add(f,'電子郵件格式不正確: '+f.key);else rec[f.key]=v}
   else if(f.kind==='barcode'){const c=normalizeCode(v);if(!validBarcode(c))add(f,'條碼格式不正確: '+f.key);else rec[f.key]=c}
   else rec[f.key]=v;
  });
  if(bad)return;
  const key=keyOf(rec),reason=seen.has(key)?'檔案內重複':exist.has(key)?'已存在':'';
  if(reason){duplicates.push({line,key,reason});return}
  seen.add(key);records.push(rec);
 });
 return{ok:errors.length===0&&duplicates.length===0,records,errors,duplicates};
}

function templateCSV(type){
  const templates = {
    inventory: {
      headers: ['條碼','書名','售價','庫存','成本','安全庫存','作者','出版社'],
      row: ['9786269316106','土地登記實務學霸筆記書','650','10','420','3','時旭','知識達文化']
    },
    supplier: {
      headers: ['名稱','聯絡人','電話','email','統一編號','地址'],
      row: ['知識達文化','王小明','02-12345678','sales@example.com','12345678','台北市中正區範例路1號']
    },
    customer: {
      headers: ['名稱','聯絡人','電話','email','等級','地址'],
      row: ['陳大文','','0912345678','chen@example.com','一般','新北市板橋區範例路2號']
    }
  };

  const data = templates[type];
  if (!data) return '';

  return [data.headers, data.row].map(row => row.join(',')).join('\r\n');
}

return { parseCSV, normalizeCode, validBarcode, SCHEMAS, validateImport, templateCSV };
});

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const assert = require('assert');
  const { parseCSV, validateImport, templateCSV } = module.exports;
  // 引號逗號 + 引號內換行 + 行號
  const csv1 = '條碼,書名,售價,庫存\n9786269316106,"土地登記,實務\n學霸筆記書",650,10\n9786269316113,民法概要,580,3';
  const r1 = validateImport('inventory', csv1);
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  assert.strictEqual(r1.records[0].title, '土地登記,實務\n學霸筆記書');
  assert.strictEqual(r1.records[0]._line, 2);
  assert.strictEqual(r1.records[1]._line, 4, '引號內換行後行號須累計');
  assert.strictEqual(r1.records[0].price, 650);
  // BOM + CRLF + 英文表頭 + ISBN 連字號正規化
  const r2 = validateImport('inventory', '\uFEFFisbn,title,price,stock\r\n978-626-931610-6,土地登記,650,10\r\n');
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(r2.records[0].barcode, '9786269316106');
  // 錯誤逐行: 負庫存 / ISBN 檢查碼錯 / 必填空
  const r3 = validateImport('inventory', '條碼,書名,售價,庫存\n9786269316106,甲,650,-1\n9786269316107,乙,100,5\n9786269316113,,580,3\n4711234567890,丙,50,2');
  assert.strictEqual(r3.records.length, 1);
  assert.deepStrictEqual(r3.errors.map(e => e.line), [2, 3, 4]);
  // 重複: 檔案內 + 已存在
  const r4 = validateImport('inventory', '條碼,書名,售價,庫存\n9786269316106,甲,650,10\n9786269316106,甲2,650,5\n9786269316113,乙,580,3', ['9786269316113']);
  assert.strictEqual(r4.records.length, 1);
  assert.deepStrictEqual(r4.duplicates.map(d => [d.line, d.reason]), [[3, '檔案內重複'], [4, '已存在']]);
  // 缺必填表頭
  const r5 = validateImport('inventory', '書名,售價\n甲,100');
  assert.strictEqual(r5.ok, false); assert.ok(r5.errors.length >= 2);
  // 供應商: 壞 email 逐行 + 重複 name|phone
  const r6 = validateImport('supplier', '名稱,電話,email\n知識達文化,02-12345678,sales@example.com\n壞信箱商,02-99999999,not-an-email\n知識達文化,02-12345678,other@example.com');
  assert.strictEqual(r6.records.length, 1);
  assert.deepStrictEqual(r6.errors.map(e => e.line), [3]);
  assert.deepStrictEqual(r6.duplicates.map(d => d.line), [4]);
  // 客戶 + 範本可吃
  const r7 = validateImport('customer', templateCSV('customer'));
  assert.strictEqual(r7.ok, true, JSON.stringify(r7));
  assert.strictEqual(r7.records[0].name, '陳大文');
  assert.strictEqual(validateImport('inventory', templateCSV('inventory')).ok, true);
  assert.strictEqual(validateImport('supplier', templateCSV('supplier')).ok, true);
  // 引號未結束
  const r8 = parseCSV('a,b\n"未結束,2');
  assert.ok(r8.errors.some(e => e.message === '引號未結束' && e.line === 2));
  console.log('next-import self-test PASS (quoted-comma/newline-line, BOM/CRLF, per-line errors x3, duplicates in-file+existing, missing-header, supplier email/dup, customer+templates, unterminated-quote)');
}
