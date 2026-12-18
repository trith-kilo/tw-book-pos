'use strict';
/* next-golive-p0.js — NEXT8 P0#1 真庫存清示範工具（不假裝真完成）
   作者: Kilo nemotron-3.5-lightning:free 產出 isbn13Valid/ean13Valid 核心（實測 PASS，
   PM 補非字串防護）；其餘由 PM 組裝。NVIDIA Qwen4 兩次逾時回空、AMD Qwen4 兩次回空 content。
   軍師要求落地: 不可逆操作二次確認（確認字串）、未備份拒清、備份快照+checksum、
   清除前後筆數核對（不符自動回滾）、ISBN checksum、dry-run 預設。
   誠實限制: 真庫存仍待 Jesus 提供；本模組只清「示範品」，24 本真書目的假設庫存 10
   只辨識不刪除；備份存 localStorage 同機，非異地備份，請另行匯出。 */
var P0_KEYS={catalog:'twBookPosCatalogV1',suppliers:'twBookPosSuppliersV1',
  settings:'twBookPosSettingsV1',backup:'twBookPosGoliveP0BackupV1'};
var P0_DEMO_CODES=['9789572899007','9770317847001+12','4711234567899'];
var P0_CONFIRM_CLEAR='清除示範資料';
var P0_CONFIRM_APPLY='套用真庫存';
var P0_CONFIRM_RESTORE='還原備份';

function p0Load(s,k,d){try{var v=JSON.parse(s.getItem(k)||'null');return v==null?d:v;}catch(e){return d;}}
function p0Save(s,k,v){s.setItem(k,JSON.stringify(v));}
function p0Fnv(str){var h=0x811c9dc5;for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}
  return ('0000000'+h.toString(16)).slice(-8);}
/* Kilo lightning 產出（PM 補 String 防護） */
function isbn13Valid(code){var c=String(code==null?'':code).replace(/[-\s]/g,'');
  if(c.length!==13||!/^\d+$/.test(c))return false;var sum=0;
  for(var i=0;i<13;i++)sum+=parseInt(c[i],10)*(i%2===0?1:3);return sum%10===0;}
function ean13Valid(code){return isbn13Valid(code);}

/* 示範資料辨識: 示範品 / 假設庫存(未驗證且=10的真書目) / 測試供應商 */
function identifyDemo(storage){
  var catalog=p0Load(storage,P0_KEYS.catalog,{});
  var suppliers=p0Load(storage,P0_KEYS.suppliers,[]);
  var demoItems=[],assumed=[];
  Object.keys(catalog).forEach(function(code){var p=catalog[code]||{};
    if(P0_DEMO_CODES.indexOf(code)>=0)demoItems.push({code:code,title:String(p.title||'')});
    else if(p.stockVerified!==true&&Number(p.stock)===10)assumed.push({code:code,title:String(p.title||''),stock:10});});
  var demoSup=(Array.isArray(suppliers)?suppliers:[]).filter(function(s){
    return s&&(/測試|test/i.test(String(s.name||''))||/test\.com$/i.test(String(s.email||'')));})
    .map(function(s){return String(s.name||'');});
  return{demoItems:demoItems,assumedStock:assumed,demoSuppliers:demoSup,
    counts:{catalog:Object.keys(catalog).length,demo:demoItems.length,
      assumedStock:assumed.length,demoSuppliers:demoSup.length}};
}
/* 備份快照（含 checksum，清除/套用前必做） */
function makeBackup(storage,now){
  now=now==null?Date.now():now;
  var data={catalog:p0Load(storage,P0_KEYS.catalog,{}),
    suppliers:p0Load(storage,P0_KEYS.suppliers,[]),
    settings:p0Load(storage,P0_KEYS.settings,{})};
  var snap={createdAt:new Date(now).toISOString(),data:data,
    counts:{catalog:Object.keys(data.catalog).length,
      suppliers:Array.isArray(data.suppliers)?data.suppliers.length:0}};
  snap.checksum=p0Fnv(JSON.stringify(data));
  p0Save(storage,P0_KEYS.backup,snap);
  return{ok:true,checksum:snap.checksum,createdAt:snap.createdAt,counts:snap.counts};
}
function verifyBackup(storage){
  var snap=p0Load(storage,P0_KEYS.backup,null);
  if(!snap||!snap.data)return{ok:false,error:'尚無備份快照，請先備份'};
  if(p0Fnv(JSON.stringify(snap.data))!==snap.checksum)
    return{ok:false,error:'備份 checksum 不符，快照可能已損壞，拒絕不可逆操作'};
  return{ok:true,checksum:snap.checksum,createdAt:snap.createdAt,counts:snap.counts};
}
function restoreBackup(storage,opts){
  opts=opts||{};
  if(opts.confirm!==P0_CONFIRM_RESTORE)
    return{ok:false,error:'還原需輸入確認字串「'+P0_CONFIRM_RESTORE+'」'};
  var v=verifyBackup(storage);if(!v.ok)return v;
  var snap=p0Load(storage,P0_KEYS.backup,null);
  p0Save(storage,P0_KEYS.catalog,snap.data.catalog);
  p0Save(storage,P0_KEYS.suppliers,snap.data.suppliers);
  p0Save(storage,P0_KEYS.settings,snap.data.settings);
  var after=identifyDemo(storage);
  return{ok:after.counts.catalog===snap.counts.catalog,restored:snap.counts,
    afterCounts:after.counts,checksum:snap.checksum};
}
/* 清除示範品: dry-run 預設; 真清需備份有效 + 確認字串 + 前後筆數核對,不符自動回滾 */
function clearDemo(storage,opts){
  opts=opts||{};var dryRun=opts.dryRun!==false;
  var before=identifyDemo(storage);
  if(dryRun)return{ok:true,dryRun:true,wouldRemove:before.demoItems,beforeCounts:before.counts,
    note:'dry-run 未刪除任何資料;真清需先備份並輸入「'+P0_CONFIRM_CLEAR+'」'};
  var v=verifyBackup(storage);
  if(!v.ok)return{ok:false,error:'未備份拒清: '+v.error};
  if(opts.backupChecksum&&opts.backupChecksum!==v.checksum)
    return{ok:false,error:'備份 checksum 與目前快照不符，請重新備份後再清'};
  if(opts.confirm!==P0_CONFIRM_CLEAR)
    return{ok:false,error:'二次確認失敗: 請輸入「'+P0_CONFIRM_CLEAR+'」'};
  var catalog=p0Load(storage,P0_KEYS.catalog,{});
  before.demoItems.forEach(function(d){delete catalog[d.code];});
  p0Save(storage,P0_KEYS.catalog,catalog);
  var settings=p0Load(storage,P0_KEYS.settings,{});
  settings.demoDataRemoved=true;
  settings.demoRemovedAt=new Date(opts.now==null?Date.now():opts.now).toISOString();
  p0Save(storage,P0_KEYS.settings,settings);
  var after=identifyDemo(storage);
  var expected=before.counts.catalog-before.counts.demo;
  if(after.counts.catalog!==expected||after.counts.demo!==0){
    var rb=restoreBackup(storage,{confirm:P0_CONFIRM_RESTORE});
    return{ok:false,error:'清除後筆數核對不符（預期 '+expected+' 實得 '+after.counts.catalog+'），已自動回滾',
      rolledBack:rb.ok,beforeCounts:before.counts,afterCounts:after.counts};
  }
  return{ok:true,dryRun:false,removed:before.demoItems,beforeCounts:before.counts,
    afterCounts:after.counts,backupChecksum:v.checksum};
}
/* CSV 解析（支援引號與逗號） */
function parseCsv(text){
  var rows=[],row=[],cur='',q=false,s=String(text||'').replace(/^\uFEFF/,'');
  for(var i=0;i<s.length;i++){var ch=s[i];
    if(q){if(ch==='"'){if(s[i+1]==='"'){cur+='"';i++;}else q=false;}else cur+=ch;}
    else if(ch==='"')q=true;
    else if(ch===','){row.push(cur);cur='';}
    else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&s[i+1]==='\n')i++;row.push(cur);cur='';
      if(row.some(function(c){return c.trim()!=='';}))rows.push(row);row=[];}
    else cur+=ch;}
  row.push(cur);if(row.some(function(c){return c.trim()!=='';}))rows.push(row);
  return rows;
}
/* 真庫存 CSV 驗證 + 差異預覽。欄位: barcode,title,price,stock[,safetyStock,location] */
function validateStockCsv(text,catalog){
  catalog=catalog||{};
  var rows=parseCsv(text),errors=[],out=[],seen={};
  if(!rows.length)return{ok:false,errors:[{line:0,msg:'CSV 為空'}],rows:[],diff:null};
  var head=rows[0].map(function(h){return h.trim().toLowerCase();});
  var idx={};['barcode','title','price','stock'].forEach(function(k){idx[k]=head.indexOf(k);});
  if(idx.barcode<0&&head.indexOf('isbn')>=0)idx.barcode=head.indexOf('isbn');
  ['barcode','title','price','stock'].forEach(function(k){
    if(idx[k]<0)errors.push({line:1,msg:'缺欄位 '+k});});
  if(errors.length)return{ok:false,errors:errors,rows:[],diff:null};
  for(var r=1;r<rows.length;r++){
    var line=r+1,cells=rows[r];
    var code=String(cells[idx.barcode]||'').trim().replace(/[-\s]/g,'');
    var title=String(cells[idx.title]||'').trim();
    var price=Number(cells[idx.price]),stock=Number(cells[idx.stock]);
    if(!code){errors.push({line:line,msg:'條碼為空'});continue;}
    if(seen[code])errors.push({line:line,code:code,msg:'條碼重複（首次在第 '+seen[code]+' 行）'});
    seen[code]=line;
    if(/^(978|979)/.test(code)){if(!isbn13Valid(code))
      errors.push({line:line,code:code,msg:'ISBN-13 checksum 錯誤'});}
    else if(/^471\d{10}$/.test(code)){if(!ean13Valid(code))
      errors.push({line:line,code:code,msg:'EAN-13 checksum 錯誤'});}
    else if(/^977\d{10}$/.test(code)){if(!ean13Valid(code))
      errors.push({line:line,code:code,msg:'雜誌 ISSN 條碼 checksum 錯誤'});}
    else errors.push({line:line,code:code,msg:'條碼格式不支援（須 978/979 ISBN、977 雜誌或 471 商品）'});
    if(!title)errors.push({line:line,code:code,msg:'書名為空'});
    if(!isFinite(price)||price<0)errors.push({line:line,code:code,msg:'售價須為非負數'});
    if(!isFinite(stock)||stock<0||Math.floor(stock)!==stock)
      errors.push({line:line,code:code,msg:'庫存須為非負整數'});
    out.push({line:line,barcode:code,title:title,price:price,stock:stock});
  }
  var diff={add:[],update:[],unchanged:[],missingInCsv:[]};
  out.forEach(function(row){var cur=catalog[row.barcode];
    if(!cur)diff.add.push(row.barcode);
    else if(Number(cur.stock)!==row.stock||Number(cur.price)!==row.price)
      diff.update.push({code:row.barcode,from:{stock:Number(cur.stock),price:Number(cur.price)},
        to:{stock:row.stock,price:row.price}});
    else diff.unchanged.push(row.barcode);});
  Object.keys(catalog).forEach(function(code){
    if(!seen[code]&&P0_DEMO_CODES.indexOf(code)<0)diff.missingInCsv.push(code);});
  return{ok:errors.length===0,errors:errors,rows:out,diff:diff};
}
/* 套用真庫存: dry-run 預設; 真套用需驗證全過+備份+確認字串; 前後筆數核對 */
function applyStockCsv(storage,text,opts){
  opts=opts||{};var dryRun=opts.dryRun!==false;
  var catalog=p0Load(storage,P0_KEYS.catalog,{});
  var v=validateStockCsv(text,catalog);
  if(!v.ok)return{ok:false,error:'CSV 驗證未通過，未套用',errors:v.errors,diff:v.diff};
  if(dryRun)return{ok:true,dryRun:true,diff:v.diff,rows:v.rows.length,
    note:'dry-run 未寫入;真套用需先備份並輸入「'+P0_CONFIRM_APPLY+'」'};
  var bak=verifyBackup(storage);
  if(!bak.ok)return{ok:false,error:'未備份拒套用: '+bak.error};
  if(opts.confirm!==P0_CONFIRM_APPLY)
    return{ok:false,error:'二次確認失敗: 請輸入「'+P0_CONFIRM_APPLY+'」'};
  var beforeCount=Object.keys(catalog).length;
  var at=new Date(opts.now==null?Date.now():opts.now).toISOString();
  v.rows.forEach(function(row){
    var cur=catalog[row.barcode]||{barcode:row.barcode};
    cur.title=row.title;cur.price=row.price;cur.stock=row.stock;
    cur.stockVerified=true;cur.stockVerifiedAt=at;catalog[row.barcode]=cur;});
  p0Save(storage,P0_KEYS.catalog,catalog);
  var afterCount=Object.keys(p0Load(storage,P0_KEYS.catalog,{})).length;
  var expected=beforeCount+v.diff.add.length;
  if(afterCount!==expected){
    var rb=restoreBackup(storage,{confirm:P0_CONFIRM_RESTORE});
    return{ok:false,error:'套用後筆數核對不符（預期 '+expected+' 實得 '+afterCount+'），已自動回滾',rolledBack:rb.ok};
  }
  return{ok:true,dryRun:false,applied:v.rows.length,diff:v.diff,
    beforeCount:beforeCount,afterCount:afterCount,backupChecksum:bak.checksum};
}
/* --- 面板 --- */
function p0Esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){
  return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function mount(el,opts){
  if(!el||typeof document==='undefined')return;
  var storage=(opts&&opts.storage)||localStorage;
  el.innerHTML='<section style="border:1px solid #c0392b;border-radius:8px;padding:12px;margin:12px 0">'
    +'<h3>NEXT8 P0 真庫存清示範（dry-run 預設）</h3>'
    +'<p style="color:#c0392b">誠實:真庫存待提供，本面板只做辨識/備份/清除示範品/CSV 驗證預覽；'
    +'清除與套用皆需先備份+輸入確認字串，備份在同機 localStorage，請另行匯出異地保存。</p>'
    +'<button type="button" data-p0="identify">辨識示範資料</button> '
    +'<button type="button" data-p0="backup">建立備份快照</button> '
    +'<button type="button" data-p0="clearDry">清除預覽(dry-run)</button><br>'
    +'<input data-p0="confirm" placeholder="確認字串: '+P0_CONFIRM_CLEAR+' 或 '+P0_CONFIRM_APPLY+'" style="width:320px;margin:6px 0"> '
    +'<button type="button" data-p0="clear">真的清除示範品</button> '
    +'<button type="button" data-p0="restore">還原備份</button><br>'
    +'<textarea data-p0="csv" rows="5" style="width:100%" placeholder="貼上真庫存 CSV: barcode,title,price,stock"></textarea>'
    +'<button type="button" data-p0="csvDry">CSV 驗證+差異預覽</button> '
    +'<button type="button" data-p0="csvApply">真的套用真庫存</button>'
    +'<pre data-p0="out" style="white-space:pre-wrap"></pre></section>';
  var out=el.querySelector('[data-p0="out"]');
  function show(r){out.textContent=JSON.stringify(r,null,2);}
  el.addEventListener('click',function(ev){
    var b=ev.target.closest&&ev.target.closest('[data-p0]');if(!b)return;
    var act=b.getAttribute('data-p0');
    var confirm=el.querySelector('[data-p0="confirm"]').value.trim();
    var csv=el.querySelector('[data-p0="csv"]').value;
    try{
      if(act==='identify')show(identifyDemo(storage));
      else if(act==='backup')show(makeBackup(storage));
      else if(act==='clearDry')show(clearDemo(storage,{}));
      else if(act==='clear')show(clearDemo(storage,{dryRun:false,confirm:confirm}));
      else if(act==='restore')show(restoreBackup(storage,{confirm:confirm}));
      else if(act==='csvDry')show(applyStockCsv(storage,csv,{}));
      else if(act==='csvApply')show(applyStockCsv(storage,csv,{dryRun:false,confirm:confirm}));
    }catch(e){show({ok:false,error:String(e&&e.message||e)});}
  });
}
var NextGoliveP0={identifyDemo:identifyDemo,makeBackup:makeBackup,verifyBackup:verifyBackup,
  restoreBackup:restoreBackup,clearDemo:clearDemo,parseCsv:parseCsv,
  validateStockCsv:validateStockCsv,applyStockCsv:applyStockCsv,
  isbn13Valid:isbn13Valid,ean13Valid:ean13Valid,mount:mount,
  CONFIRM_CLEAR:P0_CONFIRM_CLEAR,CONFIRM_APPLY:P0_CONFIRM_APPLY,CONFIRM_RESTORE:P0_CONFIRM_RESTORE};
if(typeof window!=='undefined')window.NextGoliveP0=NextGoliveP0;
if(typeof module!=='undefined'&&module.exports){module.exports=NextGoliveP0;
  if(require.main===module){var assert=require('assert');
    var mem={};var st={getItem:function(k){return mem[k]||null;},
      setItem:function(k,v){mem[k]=String(v);}};
    p0Save(st,P0_KEYS.catalog,{'9789572899007':{title:'python程式設計',stock:5},
      '9786269316106':{title:'土地登記實務學霸筆記書',stock:10,price:650}});
    p0Save(st,P0_KEYS.suppliers,[{name:'測試供應商',email:'supplier@test.com'}]);
    p0Save(st,P0_KEYS.settings,{});
    var id=identifyDemo(st);
    assert.strictEqual(id.counts.demo,1);assert.strictEqual(id.counts.assumedStock,1);
    assert.strictEqual(id.counts.demoSuppliers,1);
    // dry-run 預設不刪;未備份拒清;確認字串錯誤拒清
    assert.strictEqual(clearDemo(st,{}).dryRun,true);
    assert.strictEqual(identifyDemo(st).counts.demo,1);
    assert.strictEqual(clearDemo(st,{dryRun:false,confirm:P0_CONFIRM_CLEAR}).ok,false,'未備份拒清');
    var bak=makeBackup(st,1700000000000);assert.strictEqual(bak.ok,true);
    assert.strictEqual(verifyBackup(st).ok,true);
    assert.strictEqual(clearDemo(st,{dryRun:false,confirm:'清'}).ok,false,'確認字串錯誤拒清');
    var cleared=clearDemo(st,{dryRun:false,confirm:P0_CONFIRM_CLEAR,backupChecksum:bak.checksum});
    assert.strictEqual(cleared.ok,true);assert.strictEqual(cleared.beforeCounts.catalog,2);
    assert.strictEqual(cleared.afterCounts.catalog,1);assert.strictEqual(cleared.afterCounts.demo,0);
    // 回滾還原
    assert.strictEqual(restoreBackup(st,{confirm:'x'}).ok,false);
    assert.strictEqual(restoreBackup(st,{confirm:P0_CONFIRM_RESTORE}).ok,true);
    assert.strictEqual(identifyDemo(st).counts.catalog,2);
    // ISBN checksum / 負數 / 重複
    assert.strictEqual(isbn13Valid('9786269316106'),true);
    assert.strictEqual(isbn13Valid('978-626-931610-7'),false);
    assert.strictEqual(isbn13Valid(null),false);
    var bad=validateStockCsv('barcode,title,price,stock\n9786269316107,壞檢查碼,650,3\n'
      +'9786269316106,土地登記,650,-1\n9786269316106,重複,650,2\n',p0Load(st,P0_KEYS.catalog,{}));
    assert.strictEqual(bad.ok,false);
    assert.ok(bad.errors.some(function(e){return /checksum/.test(e.msg);}));
    assert.ok(bad.errors.some(function(e){return /非負整數/.test(e.msg);}));
    assert.ok(bad.errors.some(function(e){return /重複/.test(e.msg);}));
    // 差異預覽 + dry-run 不寫 + 真套用需確認
    var csv='barcode,title,price,stock\n9786269316106,土地登記實務學霸筆記書,650,7\n';
    var prev=applyStockCsv(st,csv,{});
    assert.strictEqual(prev.dryRun,true);assert.strictEqual(prev.diff.update.length,1);
    assert.strictEqual(p0Load(st,P0_KEYS.catalog,{})['9786269316106'].stock,10,'dry-run 不寫入');
    assert.strictEqual(applyStockCsv(st,csv,{dryRun:false,confirm:'套'}).ok,false);
    var applied=applyStockCsv(st,csv,{dryRun:false,confirm:P0_CONFIRM_APPLY});
    assert.strictEqual(applied.ok,true);
    assert.strictEqual(p0Load(st,P0_KEYS.catalog,{})['9786269316106'].stockVerified,true);
    console.log('next-golive-p0 self-test PASS');
  }
}
