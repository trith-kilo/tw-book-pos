'use strict';
/* next-notify-center.js NEXT7 通知中心+庫存預警+會員點數總帳
   軍師百鍊 dpsV4.1 F 審查落地:
   - 訂單通知 outbox + event_id 冪等(orderId+eventType),重送不重複
   - 庫存預警只在正常->低庫存轉換觸發,冷卻期防告警風暴,聚合
   - 點數 append-only 總帳,冪等鍵,退款沖回,餘額由流水推導,日上限防刷
   - 個資最小化:通知不帶姓名電話地址
   誠實:本機 localStorage 冪等非 DB unique;真送需 Discord Edge 部署+secret */
const NC_OUTBOX_KEY='twBookPosNotifyOutboxV1';
const NC_STOCK_KEY='twBookPosStockAlertStateV1';
const NC_POINTS_KEY='twBookPosPointsLedgerV1';
const NC_COOLDOWN_MS=6*3600*1000;
function ncLoad(s,k,d){try{const v=JSON.parse(s.getItem(k));return v==null?d:v;}catch(e){return d;}}
function ncSave(s,k,v){s.setItem(k,JSON.stringify(v));}
/* 1+2 Discord真送準備+訂單通知整合:入 outbox,同 orderId+type 只一筆 */
function ncEnqueueOrder(storage,order,now){
  now=now||Date.now();order=order||{};
  const id=String(order.id||'');if(!id)return{ok:false,error:'缺訂單編號'};
  const box=ncLoad(storage,NC_OUTBOX_KEY,[]);
  const key=id+':newOrder';
  if(box.some(e=>e.key===key))return{ok:true,duplicate:true,key};
  const items=(Array.isArray(order.items)?order.items:[]).slice(0,10)
    .map(i=>({title:String(i.title||i.barcode||'').slice(0,80),qty:Math.max(1,Number(i.qty)||1)}));
  box.push({key,event:'newOrder',orderId:id,total:Math.max(0,Number(order.total)||0),
    items,status:'pending',attempts:0,createdAt:now});
  ncSave(storage,NC_OUTBOX_KEY,box.slice(-200));
  return{ok:true,duplicate:false,key};
}
/* 送出 pending: sender(event,payload)->Promise;成功標sent,失敗attempts+1留pending重試 */
async function ncFlush(storage,sender,now){
  now=now||Date.now();
  const box=ncLoad(storage,NC_OUTBOX_KEY,[]);let sent=0,failed=0;
  for(const e of box){
    if(e.status==='sent')continue;
    if(e.attempts>=5){e.status='dead';continue;}
    try{await sender(e.event,{id:e.orderId,total:e.total,items:e.items});
      e.status='sent';e.sentAt=now;sent++;}
    catch(err){e.attempts++;e.lastError=String(err&&err.message||err).slice(0,120);failed++;}
  }
  ncSave(storage,NC_OUTBOX_KEY,box);
  return{sent,failed,pending:box.filter(e=>e.status==='pending').length,
    dead:box.filter(e=>e.status==='dead').length};
}
/* 3 庫存預警:轉換觸發+冷卻,回傳本次應通知清單(聚合) */
function ncStockAlerts(storage,catalog,now){
  now=now||Date.now();
  const state=ncLoad(storage,NC_STOCK_KEY,{});
  const alerts=[];
  for(const b of (Array.isArray(catalog)?catalog:[])){
    const id=String(b.barcode||b.isbn||b.id||'');if(!id)continue;
    const stock=Number(b.stock)||0;
    const threshold=Math.max(0,Number(b.safetyStock!=null?b.safetyStock:3));
    const low=stock<=threshold;
    const prev=state[id]||{low:false,lastAlertAt:0};
    if(low&&(!prev.low||now-prev.lastAlertAt>=NC_COOLDOWN_MS)){
      alerts.push({id,title:String(b.title||id).slice(0,80),stock,threshold});
      state[id]={low:true,lastAlertAt:now};
    }else state[id]={low,lastAlertAt:prev.lastAlertAt||0};
  }
  ncSave(storage,NC_STOCK_KEY,state);
  return alerts;
}
/* 4 會員點數總帳 */
function ncPointsBalance(storage,memberId){
  return ncLoad(storage,NC_POINTS_KEY,[])
    .filter(e=>e.memberId===String(memberId))
    .reduce((a,e)=>a+e.delta,0);
}
function ncPointsApply(storage,tx,now){
  now=now||Date.now();tx=tx||{};
  const memberId=String(tx.memberId||'');
  const key=String(tx.idempotencyKey||'');
  const delta=Math.trunc(Number(tx.delta)||0);
  if(!memberId||!key||!delta)return{ok:false,error:'缺會員/冪等鍵/點數'};
  const ledger=ncLoad(storage,NC_POINTS_KEY,[]);
  if(ledger.some(e=>e.key===key))return{ok:true,duplicate:true,balance:ncPointsBalance(storage,memberId)};
  const bal=ncPointsBalance(storage,memberId);
  if(bal+delta<0)return{ok:false,error:'點數不足'};
  if(delta>0){ /* 日上限防刷:同會員單日加點上限1000 */
    const day=new Date(now).toDateString();
    const today=ledger.filter(e=>e.memberId===memberId&&e.delta>0&&new Date(e.at).toDateString()===day)
      .reduce((a,e)=>a+e.delta,0);
    if(today+delta>1000)return{ok:false,error:'超過單日加點上限'};
  }
  ledger.push({key,memberId,delta,reason:String(tx.reason||'').slice(0,60),at:now});
  ncSave(storage,NC_POINTS_KEY,ledger);
  return{ok:true,duplicate:false,balance:bal+delta};
}
function ncPointsRefund(storage,orderId,memberId,points,now){
  return ncPointsApply(storage,{memberId,delta:-Math.abs(Math.trunc(points)||0),
    idempotencyKey:'refund:'+orderId,reason:'退款沖回'},now);
}
function ncMount(el,opts){
  opts=opts||{};const storage=opts.storage;
  if(!el||!storage)return;
  const box=ncLoad(storage,NC_OUTBOX_KEY,[]);
  el.innerHTML='<div class="card"><h3>通知中心 NEXT7</h3>'+
    '<p>訂單通知 outbox：pending '+box.filter(e=>e.status==='pending').length+
    '｜sent '+box.filter(e=>e.status==='sent').length+
    '｜dead '+box.filter(e=>e.status==='dead').length+'</p>'+
    '<p>Discord 真送需部署 Edge + DISCORD_WEBHOOK_URL secret（webhook 已建、URL 不進前端）。</p></div>';
}
const NextNotifyCenter={enqueueOrder:ncEnqueueOrder,flush:ncFlush,stockAlerts:ncStockAlerts,
  pointsBalance:ncPointsBalance,pointsApply:ncPointsApply,pointsRefund:ncPointsRefund,mount:ncMount};
if(typeof window!=='undefined')window.NextNotifyCenter=NextNotifyCenter;
if(typeof module!=='undefined'&&module.exports){
  module.exports=NextNotifyCenter;
  if(require.main===module){
    const assert=require('assert');
    const mem={};const st={getItem:k=>mem[k]||null,setItem:(k,v)=>{mem[k]=v;}};
    // 冪等訂單
    assert.strictEqual(ncEnqueueOrder(st,{id:'O1',total:650,items:[{title:'土地登記',qty:1}],name:'王小明',phone:'0912'}).duplicate,false);
    assert.strictEqual(ncEnqueueOrder(st,{id:'O1',total:650,items:[]}).duplicate,true);
    assert.ok(!JSON.stringify(mem).includes('王小明'),'個資不得入outbox');
    // flush 成功+失敗重試
    (async()=>{
      let calls=0;
      let r=await ncFlush(st,async()=>{calls++;});
      assert.strictEqual(r.sent,1);assert.strictEqual(calls,1);
      r=await ncFlush(st,async()=>{calls++;});
      assert.strictEqual(r.sent,0,'已送不重送');
      ncEnqueueOrder(st,{id:'O2',total:100,items:[]});
      r=await ncFlush(st,async()=>{throw new Error('429');});
      assert.strictEqual(r.failed,1);assert.strictEqual(r.pending,1);
      // 庫存轉換+冷卻
      const cat=[{barcode:'9781',title:'A',stock:2,safetyStock:3},{barcode:'9782',title:'B',stock:10,safetyStock:3}];
      assert.strictEqual(ncStockAlerts(st,cat,1000).length,1);
      assert.strictEqual(ncStockAlerts(st,cat,2000).length,0,'冷卻內不重複');
      cat[0].stock=10;assert.strictEqual(ncStockAlerts(st,cat,3000).length,0);
      cat[0].stock=1;assert.strictEqual(ncStockAlerts(st,cat,4000).length,1,'再轉低再通知');
      // 點數總帳冪等/沖回/上限/不足
      assert.strictEqual(ncPointsApply(st,{memberId:'M1',delta:100,idempotencyKey:'earn:O1'}).balance,100);
      assert.strictEqual(ncPointsApply(st,{memberId:'M1',delta:100,idempotencyKey:'earn:O1'}).duplicate,true);
      assert.strictEqual(ncPointsBalance(st,'M1'),100);
      assert.strictEqual(ncPointsRefund(st,'O1','M1',100).balance,0);
      assert.strictEqual(ncPointsRefund(st,'O1','M1',100).duplicate,true);
      assert.strictEqual(ncPointsApply(st,{memberId:'M1',delta:-50,idempotencyKey:'redeem:X'}).ok,false);
      assert.strictEqual(ncPointsApply(st,{memberId:'M2',delta:2000,idempotencyKey:'earn:BIG'}).ok,false,'日上限');
      console.log('next-notify-center self-test PASS');
    })().catch(e=>{console.error(e);process.exit(1);});
  }
}
