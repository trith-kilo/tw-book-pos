'use strict';
/* next-invoice-import.js AI進貨發票匯入(本機規則解析,不呼叫外部AI/不上傳)
   軍師孔明 plan: 預覽人工確認才建pending進貨單不入庫;金額勾稽±1;供應商+發票號冪等;
   未知ISBN標行號不自動建品項;負數/小數擋;零outbound(fetch不使用)。 */
(function(root){
const KEY='twBookPosInvoiceImportsV1', POKEY='twBookPosPurchaseOrdersV1';
function load(s,k,d){try{const v=JSON.parse(s.getItem(k));return v==null?d:v;}catch(e){return d;}}
function ean13Ok(c){if(!/^\d{13}$/.test(c))return false;let s=0;for(let i=0;i<12;i++)s+=+c[i]*(i%2?3:1);return (10-s%10)%10===+c[12];}
function isbn10to13(c){const core='978'+c.slice(0,9);let s=0;for(let i=0;i<12;i++)s+=+core[i]*(i%2?3:1);return core+((10-s%10)%10);}
function normBarcode(raw){let c=String(raw||'').replace(/[\s-]/g,'').toUpperCase();
  if(/^\d{9}[\dX]$/.test(c))c=isbn10to13(c); return c;}
function num(v){return Number(String(v==null?'':v).replace(/[,，元$]/g,''));}
/* 解析: 表頭 供應商:/發票號碼:/日期:/小計:/稅額:/總額: ; 品項行 CSV或空白分隔 條碼,數量,成本 */
function parse(text,catalog,opts){
  opts=opts||{};const rate=opts.taxRate!=null?opts.taxRate:0.05;
  const cat=catalog||{};const out={supplier:'',invoiceNo:'',date:'',items:[],errors:[],warnings:[],
    provided:{subtotal:null,tax:null,total:null}};
  const lines=String(text||'').split(/\r?\n/);
  lines.forEach((raw,idx)=>{
    const line=raw.trim();if(!line)return;const ln=idx+1;
    let m;
    if(m=line.match(/^(供應商|賣方|廠商)\s*[:：]\s*(.+)$/)){out.supplier=m[2].trim();return;}
    if(m=line.match(/^(發票號碼|發票號|Invoice)\s*[:：]?\s*([A-Za-z]{2}-?\d{8}|\S+)$/i)){out.invoiceNo=m[2].replace('-','').toUpperCase();return;}
    if(m=line.match(/^(日期|發票日期)\s*[:：]\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/)){out.date=m[2].replace(/\//g,'-').split('-').map((x,i)=>i?x.padStart(2,'0'):x).join('-');return;}
    if(m=line.match(/^(小計|未稅|銷售額)\s*[:：]?\s*([\d,]+(?:\.\d+)?)/)){out.provided.subtotal=num(m[2]);return;}
    if(m=line.match(/^(稅額|營業稅)\s*[:：]?\s*([\d,]+(?:\.\d+)?)/)){out.provided.tax=num(m[2]);return;}
    if(m=line.match(/^(總額|總計|含稅總額|應付)\s*[:：]?\s*([\d,]+(?:\.\d+)?)/)){out.provided.total=num(m[2]);return;}
    if(/條碼|ISBN/i.test(line)&&/數量/.test(line))return; /* CSV表頭 */
    const parts=line.split(/[,，\t]|\s+/).map(s=>s.trim()).filter(Boolean);
    const bc=normBarcode(parts[0]);
    if(!/^\d{13}$/.test(bc)){out.warnings.push('第'+ln+'行無法解析,待人工:'+line.slice(0,60));return;}
    const qty=num(parts[1]),cost=num(parts[2]);
    if(!Number.isInteger(qty)||qty<=0){out.errors.push('第'+ln+'行數量須正整數');return;}
    if(!Number.isFinite(cost)||cost<=0||!Number.isInteger(cost)){out.errors.push('第'+ln+'行成本須正整數元');return;}
    if(!ean13Ok(bc))out.errors.push('第'+ln+'行條碼檢查碼錯誤:'+bc);
    const known=!!cat[bc];
    if(!known)out.warnings.push('第'+ln+'行未知ISBN '+bc+'(不自動建品項,建單前須先建檔)');
    out.items.push({barcode:bc,title:known?cat[bc].title:'',qty,cost,known,line:ln});
  });
  if(!out.supplier)out.errors.push('缺供應商');
  if(!out.invoiceNo)out.errors.push('缺發票號碼');else if(!/^[A-Z]{2}\d{8}$/.test(out.invoiceNo))out.errors.push('發票號碼格式須2碼英文+8碼數字');
  if(!out.items.length)out.errors.push('無品項');
  out.subtotal=out.items.reduce((a,i)=>a+i.qty*i.cost,0);
  out.tax=Math.round(out.subtotal*rate);out.total=out.subtotal+out.tax;out.taxRate=rate;
  /* 金額勾稽 ±1 容忍四捨五入 */
  if(out.provided.total!=null&&Math.abs(out.provided.total-out.total)>1)
    out.errors.push('金額勾稽不符:品項小計'+out.subtotal+'+稅'+out.tax+'='+out.total+',發票總額'+out.provided.total);
  if(out.provided.subtotal!=null&&Math.abs(out.provided.subtotal-out.subtotal)>1)
    out.errors.push('小計勾稽不符:計算'+out.subtotal+',發票'+out.provided.subtotal);
  if(out.date){const d=new Date(out.date+'T00:00:00Z');if(isNaN(d)||d.toISOString().slice(0,10)!==out.date)out.errors.push('發票日期無效:'+out.date);}
  if(out.provided.tax!=null&&Math.abs(out.provided.tax-out.tax)>1)out.errors.push('稅額勾稽不符:計算'+out.tax+',發票'+out.provided.tax);
  if(out.provided.total==null&&out.provided.subtotal==null)out.errors.push('缺發票總額/小計,無法勾稽');
  out.ok=out.errors.length===0;
  out.idempotencyKey=out.supplier.replace(/[\s　]/g,'').toLowerCase()+'|'+out.invoiceNo;
  return out;
}
/* 確認建單: 冪等(供應商+發票號),只建pending進貨單,不動庫存;未知品項擋 */
function createDraft(storage,parsed,now){
  now=now||Date.now();
  if(!parsed||!parsed.ok)return{ok:false,error:'解析有誤,不可建單:'+((parsed&&parsed.errors)||[]).join(';')};
  if(parsed.items.some(i=>!i.known))return{ok:false,error:'有未知ISBN,請先建檔再匯入'};
  let imports=load(storage,KEY,[]);if(!Array.isArray(imports))imports=[];
  let pos0=load(storage,POKEY,[]);if(!Array.isArray(pos0))return{ok:false,error:'既有進貨單資料損壞,請先備份修復'};if(imports.some(x=>x.key===parsed.idempotencyKey)||pos0.some(x=>x.invoiceNo===parsed.invoiceNo&&(x.supplierName||'').replace(/[\s　]/g,'').toLowerCase()===parsed.supplier.replace(/[\s　]/g,'').toLowerCase()))return{ok:true,duplicate:true,error:'同供應商+發票號已匯入,擋重複'};
  const pos=pos0;
  const po={id:'POINV'+now+'-'+Math.random().toString(36).slice(2,8),supplierId:'',supplierName:parsed.supplier,date:parsed.date||new Date(now).toISOString().slice(0,10),
    items:parsed.items.map(i=>({barcode:i.barcode,title:i.title,qty:i.qty,cost:i.cost})),
    total:parsed.subtotal,status:'pending',invoiceNo:parsed.invoiceNo,source:'invoice-import',createdAt:new Date(now).toISOString()};
  pos.push(po);storage.setItem(POKEY,JSON.stringify(pos));
  try{const b=JSON.parse(storage.getItem('twBookPosWarehouseBundleV1')||'null');if(b&&typeof b==='object'){b.purchases=pos;storage.setItem('twBookPosWarehouseBundleV1',JSON.stringify(b));}}catch(e){}
  try{if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('twBookPosInvoiceImported'));}catch(e){}
  imports.push({key:parsed.idempotencyKey,poId:po.id,total:parsed.total,at:now});
  storage.setItem(KEY,JSON.stringify(imports.slice(-500)));
  return{ok:true,duplicate:false,po};
}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function mount(el,deps){
  if(!el||typeof document==='undefined')return null;deps=deps||{};
  const storage=deps.storage||root.localStorage;
  el.innerHTML='<h2>AI 進貨發票匯入</h2><p>貼上供應商發票文字或 CSV（供應商/發票號碼/日期/總額，品項每行：條碼,數量,成本）。本機解析、不上傳；預覽確認後只建待驗收進貨單，不直接入庫。</p>'
    +'<textarea id="invText" rows="8" style="width:100%" placeholder="供應商:範例書局&#10;發票號碼:AB12345678&#10;日期:2026-12-20&#10;總額:1050&#10;9786269316106,2,500"></textarea>'
    +'<button id="invParse">解析預覽</button> <button id="invCreate" disabled>確認建待驗收進貨單</button><div id="invResult"></div>';
  let last=null;el.querySelector('#invText').addEventListener('input',()=>{last=null;el.querySelector('#invCreate').disabled=true;});
  el.querySelector('#invParse').addEventListener('click',()=>{
    let cat={};try{cat=JSON.parse(storage.getItem('twBookPosCatalogV1')||'{}');}catch(e){}
    last=parse(el.querySelector('#invText').value,cat);
    el.querySelector('#invResult').innerHTML='<p>'+esc(last.supplier)+' '+esc(last.invoiceNo)+' 小計'+last.subtotal+' 稅'+last.tax+' 總額'+last.total+'</p>'
      +last.items.map(i=>'<p>'+esc(i.barcode)+' '+esc(i.title||'(未知)')+' x'+i.qty+' 成本'+i.cost+'</p>').join('')
      +(last.errors.length?'<p style="color:red">'+esc(last.errors.join('；'))+'</p>':'')
      +(last.warnings.length?'<p style="color:#b45309">'+esc(last.warnings.join('；'))+'</p>':'');
    el.querySelector('#invCreate').disabled=!last.ok;
  });
  el.querySelector('#invCreate').addEventListener('click',e=>{
    e.target.disabled=true; /* 防連點 */
    const r=createDraft(storage,last);
    el.querySelector('#invResult').innerHTML+='<p>'+esc(r.ok?(r.duplicate?r.error:'已建待驗收進貨單 '+r.po.id):r.error)+'</p>';if(!r.ok)e.target.disabled=false;
  });
  return{parse,createDraft};
}
const api={parse,createDraft,mount,normBarcode,ean13Ok,KEY};
if(typeof module!=='undefined'&&module.exports)module.exports=api;root.NextInvoiceImport=api;
if(typeof require!=='undefined'&&typeof module!=='undefined'&&require.main===module){
  const assert=require('assert');
  const cat={'9786269316106':{title:'土地登記實務學霸筆記書',stock:10}};
  const mem=()=>{const m={};return{getItem:k=>m[k]??null,setItem:(k,v)=>m[k]=v,_m:m};};
  let p=parse('供應商:範例書局\n發票號碼:AB-12345678\n日期:2026-12-20\n總額:1050\n9786269316106,2,500',cat);
  assert.ok(p.ok,p.errors.join());assert.strictEqual(p.subtotal,1000);assert.strictEqual(p.tax,50);assert.strictEqual(p.total,1050);
  const s=mem();let r=createDraft(s,p,1000);assert.ok(r.ok&&r.po.status==='pending');
  r=createDraft(s,p,2000);assert.ok(r.duplicate,'重複發票擋');
  assert.strictEqual(JSON.parse(s.getItem(POKEY)).length,1,'連點/重貼只一張');
  p=parse('供應商:X\n發票號碼:CD87654321\n總額:9999\n9786269316106,2,500',cat);
  assert.ok(!p.ok&&p.errors.some(e=>e.includes('勾稽')),'勾稽不符擋');
  p=parse('供應商:X\n發票號碼:CD87654321\n總額:525\n9786269316106,1.5,500',cat);
  assert.ok(!p.ok,'小數數量擋');
  p=parse('供應商:X\n發票號碼:CD87654321\n總額:525\n9786269316106,-1,500',cat);
  assert.ok(!p.ok,'負數量擋');
  p=parse('供應商:X\n發票號碼:EF11111111\n總額:105\n9786261234569,1,100',cat);
  assert.ok(p.ok&&p.warnings.some(w=>w.includes('未知ISBN')),'未知ISBN標示');
  assert.ok(!createDraft(mem(),p).ok,'未知品項不可建單');
  p=parse('供應商:X\n發票號碼:EF11111111\n總額:105\n9786269316107,1,100',cat);
  assert.ok(!p.ok,'檢查碼錯誤擋');
  p=parse('供應商:X\n發票號碼:GH11111111\n稅額:999\n總額:1050\n9786269316106,2,500',cat);assert.ok(!p.ok,'稅額勾稽擋');
  p=parse('供應商:ABC 書局\n發票號碼:GH11111111\n總額:1050\n9786269316106,2,500',cat);
  const p2=parse('供應商:abc書局\n發票號碼:GH11111111\n總額:1050\n9786269316106,2,500',cat);
  assert.strictEqual(p.idempotencyKey,p2.idempotencyKey,'供應商正規化');
  p=parse('供應商:X\n發票號碼:GH11111111\n日期:2026-13-99\n總額:1050\n9786269316106,2,500',cat);assert.ok(!p.ok,'日期擋');
  p=parse('供應商:X\n發票號碼:GH11111111\n9786269316106,2,500',cat);assert.ok(!p.ok,'無總額擋');
  console.log('next-invoice-import selftest PASS');
}
})(typeof window!=='undefined'?window:globalThis);
