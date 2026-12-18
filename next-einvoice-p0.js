'use strict';
/* next-einvoice-p0.js — NEXT8 P0 #4 電子發票骨架強化
   作者:PM 組裝。派工:OP獅團 ~z-ai/glm-latest:free 回 HTTP 429,代打
   nvidia/nemotron-3.5-super-vl:free 回空(None),gemma-4-31b-it:free 回 401;
   故本檔由 PM 依軍師要求組裝,未冒充模型產出。
   誠實限制:未申請加值中心帳號、未介接財政部、未部署 Edge 前,
   本模組不可稱「可開立」、不會真的開立/作廢/折讓任何發票;
   只做本機字軌配號防重、期限/統編/稅額邊界檢查與失敗重試佇列。
   測試/正式開關預設 test 且不真送;secret/API key 絕不進前端、不存佇列。 */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.NextEInvoiceP0=factory();
})(typeof self!=='undefined'?self:this,function(){
  var TRACK_KEY='twBookPosEInvoiceTrackV1';
  var QUEUE_KEY='twBookPosEInvoiceQueueV1';
  var MAX_TOTAL=999999999, MAX_ATTEMPTS=5;
  var SECRET_RE=/^(api[_-]?key|secret|token|password|passwd|webhook|authorization|credential|private[_-]?key)$/i;
  function isObj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
  function load(st,k,d){try{var v=JSON.parse(st.getItem(k));return v==null?d:v;}catch(e){return d;}}
  function save(st,k,v){st.setItem(k,JSON.stringify(v));}
  function stripSecrets(v){
    if(Array.isArray(v))return v.map(stripSecrets);
    if(!isObj(v))return v;
    var o={};Object.keys(v).forEach(function(k){if(!SECRET_RE.test(k))o[k]=stripSecrets(v[k]);});
    return o;
  }
  /* 模式:預設 test;production 需明確 confirmProduction 且 integrated,否則降回 test */
  function resolveMode(opts){
    opts=isObj(opts)?opts:{};
    if(opts.mode==='production'&&opts.confirmProduction===true&&opts.integrated===true)
      return {mode:'production',dryRun:false,canSend:true,
        message:'正式模式(仍需後端 Edge 真介接,本模組本身不送出)'};
    return {mode:'test',dryRun:true,canSend:false,
      message:'測試模式預設:不真送、未介接財政部、不可稱可開立'};
  }
  function guardSubmit(opts){
    var m=resolveMode(opts);
    if(!m.canSend)return {ok:false,allowed:false,reason:'not_integrated_or_test_mode',
      mode:m.mode,message:m.message+'。需加值中心帳號+後端 secret+Edge 部署後才可能真送。'};
    return {ok:true,allowed:true,mode:m.mode,message:m.message};
  }
  /* 字軌配號防重:同 orderId 冪等回同號;已配/作廢號永不重用;區間耗盡拒配 */
  function fmt(track,n){return track+String(n).padStart(8,'0');}
  function allocateTrackNumber(storage,opts){
    opts=isObj(opts)?opts:{};
    var track=String(opts.track||'').trim().toUpperCase();
    var start=opts.start,end=opts.end,orderId=String(opts.orderId||'');
    if(!storage||typeof storage.getItem!=='function')return {ok:false,error:'storage_unavailable'};
    if(!/^[A-Z]{2}$/.test(track))return {ok:false,error:'字軌須兩碼英文大寫'};
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>99999999||start>end)
      return {ok:false,error:'配號區間須 0..99999999 整數且 start<=end'};
    if(!orderId)return {ok:false,error:'缺 orderId(冪等鍵),拒配號防重複'};
    var state=load(storage,TRACK_KEY,{});
    var slot=isObj(state[track])?state[track]:{next:start,used:{},byOrder:{}};
    if(slot.byOrder[orderId])return {ok:true,duplicate:true,invoiceNumber:slot.byOrder[orderId]};
    var n=Math.max(slot.next,start);
    while(n<=end&&slot.used[fmt(track,n)])n++;
    if(n>end)return {ok:false,error:'字軌區間已耗盡,拒配號(不可重用舊號)'};
    var num=fmt(track,n);
    slot.used[num]={orderId:orderId,at:opts.now||Date.now(),status:'reserved'};
    slot.byOrder[orderId]=num;slot.next=n+1;state[track]=slot;save(storage,TRACK_KEY,state);
    return {ok:true,duplicate:false,invoiceNumber:num,
      note:'本機預留號碼,未介接前非正式發票號碼、不可稱已開立'};
  }
  function markTrackStatus(storage,invoiceNumber,status){
    if(['reserved','voided','allowance'].indexOf(status)<0)return {ok:false,error:'未知狀態'};
    var track=String(invoiceNumber||'').slice(0,2),state=load(storage,TRACK_KEY,{});
    if(!isObj(state[track])||!state[track].used[invoiceNumber])return {ok:false,error:'查無此配號'};
    state[track].used[invoiceNumber].status=status;save(storage,TRACK_KEY,state);
    return {ok:true,invoiceNumber:invoiceNumber,status:status,note:'作廢號保留佔用,永不重配'};
  }
  /* 期限檢查(骨架推估,非法規認定):作廢以雙月期別次期申報日(次月15日)為預設截止,
     折讓預設開立後 180 天;皆可由 opts 覆寫,正式上線須依加值中心/財政部規定核對。 */
  function parseDate(v){var d=v instanceof Date?v:new Date(v);return isNaN(d.getTime())?null:d;}
  function checkDeadline(kind,issuedAt,now,opts){
    opts=isObj(opts)?opts:{};
    var issued=parseDate(issuedAt),cur=parseDate(now==null?Date.now():now);
    if(!issued||!cur)return {ok:false,error:'日期格式錯誤'};
    if(issued.getTime()>cur.getTime())return {ok:false,error:'開立時間在未來,拒絕'};
    var deadline;
    if(kind==='void'){
      if(Number.isFinite(opts.voidWindowDays))deadline=new Date(issued.getTime()+opts.voidWindowDays*864e5);
      else{var periodEndMonth=Math.floor(issued.getMonth()/2)*2+1;
        deadline=new Date(issued.getFullYear(),periodEndMonth+1,15,23,59,59);}
    }else if(kind==='allowance'){
      var days=Number.isFinite(opts.allowanceWindowDays)?opts.allowanceWindowDays:180;
      deadline=new Date(issued.getTime()+days*864e5);
    }else return {ok:false,error:'kind 須 void 或 allowance'};
    var left=Math.floor((deadline.getTime()-cur.getTime())/864e5);
    return {ok:cur.getTime()<=deadline.getTime(),kind:kind,
      deadline:deadline.toISOString(),daysLeft:left,
      message:(cur.getTime()<=deadline.getTime()?'期限內(骨架檢查)':'已逾骨架期限,拒絕')+
        ';正式期限須依加值中心/財政部規定核對,本檢查非法規認定'};
  }
  /* 統編邊界:8 碼數字+檢查碼(權重 1,2,1,2,1,2,4,1;第7碼=7 特殊規則),全零拒 */
  function validateTaxIdBoundary(id,opts){
    opts=isObj(opts)?opts:{};
    var s=typeof id==='string'?id.trim():'';
    if(!/^[0-9]{8}$/.test(s))return {ok:false,error:'統編須 8 碼數字'};
    if(s==='00000000')return {ok:false,error:'統編不可全零'};
    var w=[1,2,1,2,1,2,4,1],sum=0;
    for(var i=0;i<8;i++){var p=Number(s[i])*w[i];sum+=Math.floor(p/10)+(p%10);}
    var ok=sum%5===0||(s[6]==='7'&&(sum+1)%5===0);
    if(!ok)return {ok:false,error:'統編檢查碼錯誤'};
    if(opts.sellerTaxId&&s===String(opts.sellerTaxId).trim())
      return {ok:false,error:'買方統編不可等於賣方統編'};
    return {ok:true,taxId:s};
  }
  /* 稅額邊界:整數總額、稅率僅 0 或 5%、net+tax=total */
  function splitTaxBoundary(total,taxRate){
    var rate=taxRate==null?0.05:taxRate;
    if(!Number.isInteger(total)||total<0||total>MAX_TOTAL)
      return {ok:false,error:'總額須 0..'+MAX_TOTAL+' 整數(元)'};
    if(rate!==0&&rate!==0.05)return {ok:false,error:'稅率僅允許 0 或 0.05(骨架邊界)'};
    var net=Math.round(total/(1+rate)),tax=total-net;
    if(net<0||tax<0||net+tax!==total)return {ok:false,error:'稅額拆分不一致'};
    return {ok:true,total:total,net:net,tax:tax,taxRate:rate};
  }
  /* 失敗重試佇列 + dead-letter:入列去 secret、冪等;預設 dryRun 不呼叫 sender */
  function enqueue(storage,payload,opts){
    opts=isObj(opts)?opts:{};
    var key=String(opts.idempotencyKey||(isObj(payload)&&payload.orderId)||'');
    if(!key)return {ok:false,error:'缺冪等鍵,拒入列'};
    if(!isObj(payload)||['issue','void','allowance'].indexOf(payload.action)<0)
      return {ok:false,error:'payload.action 須 issue/void/allowance'};
    var q=load(storage,QUEUE_KEY,[]);
    if(q.some(function(e){return e.key===key&&e.status!=='dead';}))
      return {ok:true,duplicate:true,key:key};
    q.push({key:key,payload:stripSecrets(payload),status:'pending',attempts:0,
      maxAttempts:Number.isInteger(opts.maxAttempts)&&opts.maxAttempts>0?opts.maxAttempts:MAX_ATTEMPTS,
      createdAt:opts.now||Date.now(),nextRetryAt:0,lastError:''});
    save(storage,QUEUE_KEY,q.slice(-500));
    return {ok:true,duplicate:false,key:key,note:'僅入本機佇列,未真送、未開立'};
  }
  function backoffMs(attempts){return Math.min(3600e3,1000*Math.pow(2,Math.max(0,attempts-1)));}
  async function processQueue(storage,sender,opts){
    opts=isObj(opts)?opts:{};
    var guard=guardSubmit(opts),now=opts.now||Date.now();
    var q=load(storage,QUEUE_KEY,[]);
    if(!guard.allowed||opts.dryRun!==false){
      return {ok:false,sent:0,skipped:q.filter(function(e){return e.status==='pending';}).length,
        reason:'dry_run_default',message:'預設不真送:'+guard.message};
    }
    if(typeof sender!=='function')return {ok:false,sent:0,error:'缺 sender(後端介接函式)'};
    var sent=0,failed=0,dead=0;
    for(var i=0;i<q.length;i++){var e=q[i];
      if(e.status!=='pending'||e.nextRetryAt>now)continue;
      try{await sender(stripSecrets(e.payload));e.status='sent';e.sentAt=now;sent++;}
      catch(err){e.attempts++;e.lastError=String(err&&err.message||err).slice(0,160);failed++;
        if(e.attempts>=e.maxAttempts){e.status='dead';dead++;}
        else e.nextRetryAt=now+backoffMs(e.attempts);}
    }
    save(storage,QUEUE_KEY,q);
    return {ok:true,sent:sent,failed:failed,dead:dead,
      pending:q.filter(function(e){return e.status==='pending';}).length};
  }
  function listDead(storage){return load(storage,QUEUE_KEY,[]).filter(function(e){return e.status==='dead';});}
  function requeueDead(storage,key,now){
    var q=load(storage,QUEUE_KEY,[]),hit=null;
    q.forEach(function(e){if(e.key===key&&e.status==='dead')hit=e;});
    if(!hit)return {ok:false,error:'查無 dead-letter:'+key};
    hit.status='pending';hit.attempts=0;hit.nextRetryAt=0;hit.requeuedAt=now||Date.now();
    save(storage,QUEUE_KEY,q);return {ok:true,key:key};
  }
  var api={resolveMode:resolveMode,guardSubmit:guardSubmit,
    allocateTrackNumber:allocateTrackNumber,markTrackStatus:markTrackStatus,
    checkVoidDeadline:function(a,b,c){return checkDeadline('void',a,b,c);},
    checkAllowanceDeadline:function(a,b,c){return checkDeadline('allowance',a,b,c);},
    validateTaxIdBoundary:validateTaxIdBoundary,splitTaxBoundary:splitTaxBoundary,
    enqueue:enqueue,processQueue:processQueue,listDead:listDead,requeueDead:requeueDead,
    stripSecrets:stripSecrets,TRACK_KEY:TRACK_KEY,QUEUE_KEY:QUEUE_KEY};
  if(typeof module==='object'&&module.exports&&require.main===module){
    var assert=require('assert'),mem={},st={getItem:function(k){return k in mem?mem[k]:null;},
      setItem:function(k,v){mem[k]=String(v);}};
    assert.strictEqual(resolveMode({}).mode,'test');
    assert.strictEqual(resolveMode({mode:'production'}).canSend,false,'未確認/未介接不得正式');
    assert.strictEqual(guardSubmit({}).allowed,false);
    var a1=allocateTrackNumber(st,{track:'ab',start:1,end:2,orderId:'O1'});
    assert.strictEqual(a1.invoiceNumber,'AB00000001');
    assert.strictEqual(allocateTrackNumber(st,{track:'AB',start:1,end:2,orderId:'O1'}).duplicate,true,'同單不重配');
    assert.strictEqual(allocateTrackNumber(st,{track:'AB',start:1,end:2,orderId:'O2'}).invoiceNumber,'AB00000002');
    assert.strictEqual(allocateTrackNumber(st,{track:'AB',start:1,end:2,orderId:'O3'}).ok,false,'耗盡拒配');
    assert.strictEqual(markTrackStatus(st,'AB00000001','voided').ok,true);
    assert.strictEqual(allocateTrackNumber(st,{track:'AB',start:1,end:3,orderId:'O4'}).invoiceNumber,'AB00000003','作廢號不重用');
    assert.strictEqual(api.checkVoidDeadline('2026-12-01','2026-12-18').ok,true);
    assert.strictEqual(api.checkVoidDeadline('2026-01-10','2026-12-18').ok,false,'逾作廢期限');
    assert.strictEqual(api.checkAllowanceDeadline('2026-12-01','2026-12-18').ok,true);
    assert.strictEqual(api.checkAllowanceDeadline('2025-01-01','2026-12-18').ok,false,'逾折讓期限');
    assert.strictEqual(validateTaxIdBoundary('04595252').ok,true);
    assert.strictEqual(validateTaxIdBoundary('00000000').ok,false);
    assert.strictEqual(validateTaxIdBoundary('1234567').ok,false);
    assert.strictEqual(validateTaxIdBoundary('04595252',{sellerTaxId:'04595252'}).ok,false);
    assert.deepStrictEqual(splitTaxBoundary(105),{ok:true,total:105,net:100,tax:5,taxRate:0.05});
    assert.strictEqual(splitTaxBoundary(0).tax,0);
    assert.strictEqual(splitTaxBoundary(-1).ok,false);
    assert.strictEqual(splitTaxBoundary(10.5).ok,false);
    assert.strictEqual(splitTaxBoundary(105,0.1).ok,false);
    assert.strictEqual(enqueue(st,{action:'issue',orderId:'O1',apiKey:'x',nested:{secret:'y'}},{idempotencyKey:'O1:issue'}).ok,true);
    assert.ok(!JSON.stringify(mem).includes('"apiKey"'),'secret 不入佇列');
    assert.strictEqual(enqueue(st,{action:'issue',orderId:'O1'},{idempotencyKey:'O1:issue'}).duplicate,true);
    (async function(){
      var calls=0,sender=async function(){calls++;throw new Error('boom');};
      var dry=await processQueue(st,sender,{});
      assert.strictEqual(calls,0,'預設不真送,sender 不得被呼叫');
      assert.strictEqual(dry.reason,'dry_run_default');
      var live={mode:'production',confirmProduction:true,integrated:true,dryRun:false};
      for(var i=0;i<MAX_ATTEMPTS;i++){
        var r=await processQueue(st,sender,Object.assign({},live,{now:Date.now()+i*7200e3}));
      }
      assert.strictEqual(listDead(st).length,1,'達上限進 dead-letter');
      assert.strictEqual(requeueDead(st,'O1:issue').ok,true);
      assert.strictEqual(listDead(st).length,0);
      console.log('next-einvoice-p0 self-test PASS');
    })().catch(function(e){console.error(e);process.exit(1);});
  }
  return api;
});
