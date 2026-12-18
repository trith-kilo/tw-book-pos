'use strict';
/* next-audit-log.js — NEXT8 P0#3 前端稽核紀錄（append-only + hash 鏈）
   作者: PM 組裝。AMD Qwen4 兩次回空 content、NVIDIA Qwen4 兩次逾時回空，誠實註明代打。
   記錄誰何時改什麼; 無 update/delete API; 每筆含 seq/prevHash/hash，竄改可被 verify 偵測。
   誠實限制: localStorage 可被開發者工具直接改，hash 鏈只是 tamper-evident（可偵測）
   非 tamper-proof（不可竄改）; 真稽核需後端 append-only 表 + RLS（見 docs/RLS-AUDIT.sql，未實跑）。
   個資/secret 最小化: detail 中 password/token/secret/key 欄位一律遮罩，字串截斷。 */
var AUDIT_KEY='twBookPosAuditLogV1';
function auditFnv(str){var h=0x811c9dc5;for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);
  h=Math.imul(h,0x01000193)>>>0;}return('0000000'+h.toString(16)).slice(-8);}
function auditLoad(s){try{var v=JSON.parse(s.getItem(AUDIT_KEY)||'[]');
  return Array.isArray(v)?v:[];}catch(e){return[];}}
function sanitizeDetail(detail){
  if(detail==null)return null;
  if(typeof detail!=='object')return String(detail).slice(0,200);
  var out={};Object.keys(detail).slice(0,20).forEach(function(k){
    if(/password|token|secret|api_?key|authorization/i.test(k))out[k]='[遮罩]';
    else if(typeof detail[k]==='object')out[k]='[物件省略]';
    else out[k]=String(detail[k]).slice(0,200);});
  return out;
}
function entryHash(e){return auditFnv([e.seq,e.at,e.actor,e.action,e.target,
  JSON.stringify(e.detail),e.prevHash].join('|'));}
/* append: idempotencyKey 相同不重複記（冪等） */
function append(storage,input,now){
  input=input||{};now=now==null?Date.now():now;
  var actor=String(input.actor||'').trim(),action=String(input.action||'').trim();
  if(!actor||!action)return{ok:false,error:'actor 與 action 必填（誰做了什麼）'};
  var log=auditLoad(storage);
  if(input.idempotencyKey&&log.some(function(e){return e.idempotencyKey===input.idempotencyKey;}))
    return{ok:true,duplicate:true};
  var prev=log.length?log[log.length-1]:null;
  var entry={seq:log.length+1,at:new Date(now).toISOString(),actor:actor.slice(0,80),
    action:action.slice(0,80),target:String(input.target||'').slice(0,120),
    detail:sanitizeDetail(input.detail),
    idempotencyKey:input.idempotencyKey?String(input.idempotencyKey).slice(0,120):null,
    prevHash:prev?prev.hash:'GENESIS'};
  entry.hash=entryHash(entry);
  log.push(entry);
  storage.setItem(AUDIT_KEY,JSON.stringify(log));
  return{ok:true,duplicate:false,entry:entry};
}
function list(storage,opts){
  opts=opts||{};var log=auditLoad(storage);
  if(opts.action)log=log.filter(function(e){return e.action===opts.action;});
  if(opts.actor)log=log.filter(function(e){return e.actor===opts.actor;});
  return opts.limit?log.slice(-opts.limit):log;
}
/* 驗證 hash 鏈完整性: seq 連續、prevHash 連結、hash 重算相符 */
function verify(storage){
  var log=auditLoad(storage);
  for(var i=0;i<log.length;i++){var e=log[i];
    if(e.seq!==i+1)return{ok:false,index:i,error:'seq 不連續（可能被刪筆）'};
    var expectedPrev=i===0?'GENESIS':log[i-1].hash;
    if(e.prevHash!==expectedPrev)return{ok:false,index:i,error:'prevHash 連結斷裂'};
    if(entryHash(e)!==e.hash)return{ok:false,index:i,error:'hash 不符（內容可能被竄改）'};}
  return{ok:true,count:log.length};
}
function exportJson(storage){
  return JSON.stringify({exportedAt:new Date().toISOString(),
    verify:verify(storage),entries:auditLoad(storage)},null,2);
}
var NextAuditLog={append:append,list:list,verify:verify,exportJson:exportJson,
  sanitizeDetail:sanitizeDetail,KEY:AUDIT_KEY};
if(typeof window!=='undefined')window.NextAuditLog=NextAuditLog;
if(typeof module!=='undefined'&&module.exports){module.exports=NextAuditLog;
  if(require.main===module){var assert=require('assert');
    var mem={};var st={getItem:function(k){return mem[k]||null;},
      setItem:function(k,v){mem[k]=String(v);}};
    assert.strictEqual(append(st,{action:'clearDemo'}).ok,false,'缺actor拒記');
    var a=append(st,{actor:'店員A',action:'clearDemo',target:'示範品3件',
      detail:{count:3,adminPassword:'should-not-appear',note:'x'.repeat(300)},
      idempotencyKey:'clear:1'},1700000000000);
    assert.strictEqual(a.ok,true);assert.strictEqual(a.entry.seq,1);
    assert.strictEqual(a.entry.prevHash,'GENESIS');
    assert.ok(!JSON.stringify(mem).includes('should-not-appear'),'secret 須遮罩');
    assert.strictEqual(append(st,{actor:'店員A',action:'clearDemo',
      idempotencyKey:'clear:1'}).duplicate,true,'冪等不重複記');
    append(st,{actor:'店員B',action:'applyStockCsv',target:'24本'},1700000060000);
    assert.strictEqual(list(st).length,2);
    assert.strictEqual(list(st,{actor:'店員B'}).length,1);
    assert.deepStrictEqual(verify(st),{ok:true,count:2});
    // 竄改偵測: 直接改 localStorage 內容
    var log=auditLoad(st);log[0].actor='竄改者';
    st.setItem(AUDIT_KEY,JSON.stringify(log));
    var v=verify(st);assert.strictEqual(v.ok,false);assert.strictEqual(v.index,0);
    // 刪筆偵測
    var log2=auditLoad(st).slice(1);
    st.setItem(AUDIT_KEY,JSON.stringify(log2));
    assert.strictEqual(verify(st).ok,false);
    assert.ok(exportJson(st).indexOf('entries')>=0);
    console.log('next-audit-log self-test PASS');
  }
}
