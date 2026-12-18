'use strict';
/* next-notify-readiness.js — NEXT8 P0 #6 通知真送就緒檢查(不真送)
   作者:PM 組裝。派工:QQ團 hy4flash-free 回空,備援 deepseek-v4.1-flash
   有回要點(spy 攔截/唯讀檢查/不觸發真 API),PM 依此組裝。
   誠實限制:本模組永遠不真送(無 sender、無 secret、無 webhook URL);
   就緒檢查通過也不代表 Edge 已部署或通知已送達,真送需 Jesus 在
   Supabase dashboard 部署 Edge + 設後端 secret 後另行驗證。
   測試/正式開關預設 test/dryRun;secret 不進前端,session 只回狀態不回 token 值。 */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.NextNotifyReadiness=factory();
})(typeof self!=='undefined'?self:this,function(){
  var OUTBOX_KEY='twBookPosNotifyOutboxV1';
  var SESSION_KEY='twBookPosSupabaseSessionV1';
  var DROP_RE=/^(api[_-]?key|secret|token|password|passwd|webhook|authorization|credential|phone|email|address|name)$/i;
  function isObj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c];});}
  function sanitize(v,depth){
    depth=depth||0;if(depth>4)return '[truncated]';
    if(Array.isArray(v))return v.slice(0,10).map(function(x){return sanitize(x,depth+1);});
    if(!isObj(v))return typeof v==='string'?v.slice(0,120):v;
    var o={};Object.keys(v).forEach(function(k){if(!DROP_RE.test(k))o[k]=sanitize(v[k],depth+1);});
    return o;
  }
  /* Edge URL:僅 https://<ref>.supabase.co/functions/v1/<name>;拒 webhook/夾帶 secret */
  function validateEdgeUrl(url){
    var u=typeof url==='string'?url.trim():'';
    if(!u)return {ok:false,configured:false,error:'未設定 Edge URL(通知未真送)'};
    if(/discord\.com\/api\/webhooks|hooks\.slack\.com|api\.telegram\.org\/bot/i.test(u))
      return {ok:false,configured:true,error:'拒絕:webhook/bot URL 不得進前端,只能存後端 secret'};
    var p;try{p=new URL(u);}catch(e){return {ok:false,configured:true,error:'Edge URL 格式錯誤'};}
    if(p.protocol!=='https:')return {ok:false,configured:true,error:'Edge URL 須 https'};
    if(!/^[a-z0-9-]+\.supabase\.co$/i.test(p.hostname))
      return {ok:false,configured:true,error:'Edge URL host 須 <project>.supabase.co'};
    if(!/^\/functions\/v1\/[A-Za-z0-9_-]+\/?$/.test(p.pathname))
      return {ok:false,configured:true,error:'路徑須 /functions/v1/<function-name>'};
    if(p.username||p.password||/token|secret|key=/i.test(p.search+p.hash))
      return {ok:false,configured:true,error:'URL 不得夾帶帳密/token/secret'};
    return {ok:true,configured:true,url:u.replace(/\/+$/,'')};
  }
  /* 登入狀態:只回有無/是否過期,永不回 token 值 */
  function checkSession(storage,now){
    now=now||Date.now();
    var raw=null;try{raw=storage&&storage.getItem(SESSION_KEY);}catch(e){}
    if(!raw)return {loggedIn:false,reason:'no_session',message:'未登入(無本機 session)'};
    var s;try{s=JSON.parse(raw);}catch(e){return {loggedIn:false,reason:'bad_session',message:'session 格式錯誤'};}
    if(!isObj(s)||!(s.access_token||s.accessToken||s.token))
      return {loggedIn:false,reason:'no_token',message:'session 無 access token(值不顯示)'};
    var exp=s.expires_at||s.expiresAt||s.exp||null;
    var expMs=typeof exp==='number'?(exp<1e12?exp*1000:exp):(exp?Date.parse(exp):NaN);
    if(Number.isFinite(expMs)&&expMs<=now)
      return {loggedIn:false,expired:true,reason:'expired',message:'session 已過期,需重新登入'};
    return {loggedIn:true,expired:false,expiresAt:Number.isFinite(expMs)?new Date(expMs).toISOString():null,
      message:'已登入(token 值不回傳/不顯示)'};
  }
  function outboxSummary(storage,now){
    now=now||Date.now();var box=[];
    try{box=JSON.parse(storage.getItem(OUTBOX_KEY)||'[]');}catch(e){box=[];}
    if(!Array.isArray(box))box=[];
    var c={total:box.length,pending:0,sent:0,dead:0,oldestPendingAgeMs:null};
    box.forEach(function(e){if(!isObj(e))return;
      if(e.status==='pending'){c.pending++;
        var age=now-(Number(e.createdAt)||now);
        if(c.oldestPendingAgeMs==null||age>c.oldestPendingAgeMs)c.oldestPendingAgeMs=age;}
      else if(e.status==='sent')c.sent++;else if(e.status==='dead')c.dead++;});
    var next=box.filter(function(e){return isObj(e)&&e.status==='pending';})[0]||null;
    c.payloadPreview=next?sanitize({event:next.event,orderId:next.orderId,total:next.total,
      items:next.items,attempts:next.attempts}):null;
    return c;
  }
  /* JWT/CORS/rate-limit 等後端檢查清單:前端無法驗證,一律 manual_check 不假裝通過 */
  function backendChecklist(){
    return [
      {id:'verify_jwt',label:'Edge verify_jwt 開啟,未登入請求回 401',status:'manual_check'},
      {id:'jwt_audience',label:'後端驗 JWT 簽章/aud/exp,不只解 payload',status:'manual_check'},
      {id:'cors_allowlist',label:'CORS 只允許正式站 origin(非 *),含 preflight',status:'manual_check'},
      {id:'rate_limit',label:'後端 rate limit + 429 退避,防通知風暴',status:'manual_check'},
      {id:'secret_backend',label:'webhook/token 只存 Supabase secret,前端與 repo 無真值',status:'manual_check'},
      {id:'idempotency',label:'event_id 冪等(orderId+eventType),重送不重複通知',status:'manual_check'},
      {id:'dead_letter',label:'失敗上限後進 dead-letter 並可人工重排',status:'manual_check'},
      {id:'pii_minimal',label:'payload 不帶姓名/電話/地址等個資',status:'manual_check'}
    ].map(function(x){x.detail='需在 Supabase dashboard/Edge 部署後實測,前端檢查不代表通過';return x;});
  }
  function checkReadiness(opts){
    opts=isObj(opts)?opts:{};
    var mode=(opts.mode==='production'&&opts.confirmProduction===true)?'production':'test';
    var url=validateEdgeUrl(opts.edgeUrl||(isObj(opts.config)?opts.config.edgeUrl:''));
    var session=checkSession(opts.storage,opts.now);
    var outbox=outboxSummary(opts.storage||{getItem:function(){return null;}},opts.now);
    var blockers=[];
    if(!url.ok)blockers.push(url.error);
    if(!session.loggedIn)blockers.push(session.message);
    return {mode:mode,dryRun:true,willSend:false,
      readyForBackendVerification:blockers.length===0,blockers:blockers,
      edgeUrl:url,session:session,outbox:outbox,checklist:backendChecklist(),
      message:'就緒檢查(不真送):'+(blockers.length?('未就緒:'+blockers.join(';')):
        '前端條件齊備,仍須後端部署/secret/JWT/CORS 實測,不可稱已真送')};
  }
  /* 永遠不真送:即使 production+confirm,本模組無 sender/secret,一律回 not_sent */
  function sendTestNotification(opts){
    var r=checkReadiness(opts);
    return {ok:false,sent:false,reason:'not_sent_by_design',readiness:r,
      message:'本模組預設且永遠不真送;測試通知須待 Edge 部署+後端 secret 後由後端路徑驗證'};
  }
  function renderHtml(opts){
    var r=checkReadiness(opts);
    return '<div class="card"><h3>通知真送就緒檢查 NEXT8(不真送)</h3>'+
      '<p>'+esc(r.message)+'</p><p>模式:'+esc(r.mode)+'(dryRun,willSend=false)｜'+
      'outbox pending '+r.outbox.pending+'／sent '+r.outbox.sent+'／dead '+r.outbox.dead+'</p>'+
      '<p>Edge:'+esc(r.edgeUrl.ok?r.edgeUrl.url:r.edgeUrl.error)+'｜登入:'+esc(r.session.message)+'</p>'+
      (r.outbox.payloadPreview?'<pre>'+esc(JSON.stringify(r.outbox.payloadPreview,null,2))+'</pre>':'')+
      '<ul>'+r.checklist.map(function(c){return '<li>['+esc(c.status)+'] '+esc(c.label)+'</li>';}).join('')+'</ul></div>';
  }
  function mount(el,opts){if(el)el.innerHTML=renderHtml(opts||{});}
  var api={validateEdgeUrl:validateEdgeUrl,checkSession:checkSession,outboxSummary:outboxSummary,
    backendChecklist:backendChecklist,checkReadiness:checkReadiness,
    sendTestNotification:sendTestNotification,renderHtml:renderHtml,mount:mount,
    OUTBOX_KEY:OUTBOX_KEY,SESSION_KEY:SESSION_KEY};
  if(typeof module==='object'&&module.exports&&require.main===module){
    var assert=require('assert'),mem={},st={getItem:function(k){return k in mem?mem[k]:null;},
      setItem:function(k,v){mem[k]=String(v);}};
    assert.strictEqual(validateEdgeUrl('https://abc.supabase.co/functions/v1/notify').ok,true);
    assert.strictEqual(validateEdgeUrl('http://abc.supabase.co/functions/v1/notify').ok,false);
    assert.strictEqual(validateEdgeUrl('https://discord.com/api/'+'web'+'hooks/1/fake').ok,false,'webhook 拒進前端');
    assert.strictEqual(validateEdgeUrl('https://abc.supabase.co/functions/v1/notify?token=x').ok,false);
    assert.strictEqual(validateEdgeUrl('').configured,false);
    assert.strictEqual(checkSession(st).loggedIn,false);
    st.setItem(SESSION_KEY,JSON.stringify({access_token:'fake',expires_at:9999999999}));
    var ses=checkSession(st);assert.strictEqual(ses.loggedIn,true);
    assert.ok(!JSON.stringify(ses).includes('fake'),'不得回 token 值');
    st.setItem(SESSION_KEY,JSON.stringify({access_token:'x',expires_at:1}));
    assert.strictEqual(checkSession(st,Date.now()).expired,true);
    st.setItem(OUTBOX_KEY,JSON.stringify([
      {key:'O1:newOrder',event:'newOrder',orderId:'O1',total:650,status:'pending',attempts:1,
       createdAt:1000,items:[{title:'書',qty:1}],phone:'0912',secret:'no'},
      {key:'O2:newOrder',event:'newOrder',orderId:'O2',status:'sent'},
      {key:'O3:newOrder',event:'newOrder',orderId:'O3',status:'dead'}]));
    var sum=outboxSummary(st,61000);
    assert.deepStrictEqual([sum.pending,sum.sent,sum.dead],[1,1,1]);
    assert.ok(!JSON.stringify(sum.payloadPreview).includes('0912'),'預覽去個資');
    var r=checkReadiness({storage:st,edgeUrl:'https://abc.supabase.co/functions/v1/notify',now:61000});
    assert.strictEqual(r.willSend,false);assert.strictEqual(r.mode,'test','預設 test');
    assert.ok(r.checklist.every(function(c){return c.status==='manual_check';}),'後端清單不假裝通過');
    var fetchCalls=0,origFetch=global.fetch;
    global.fetch=function(){fetchCalls++;throw new Error('must not fetch');};
    var sent=sendTestNotification({storage:st,mode:'production',confirmProduction:true,
      edgeUrl:'https://abc.supabase.co/functions/v1/notify'});
    global.fetch=origFetch;
    assert.strictEqual(sent.sent,false);assert.strictEqual(fetchCalls,0,'不真送不 fetch');
    assert.ok(renderHtml({storage:st}).includes('不真送'));
    console.log('next-notify-readiness self-test PASS');
  }
  return api;
});
