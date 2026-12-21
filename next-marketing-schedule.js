'use strict';
/* next-marketing-schedule.js 會員行銷排程(只存草稿,不真送)
   軍師孔明 plan: optIn當下檢查/退訂排除/7天1則建立時擋/排程只存memberId不存電話email明文/
   狀態draft->cancelled,無發送器零outbound。真送待Discord/LINE通路定案另開。 */
(function(root){
const KEY='twBookPosMarketingSchedulesV1';
const DAY=86400000,FREQ_MS=7*DAY;
function load(s,k,d){try{const v=JSON.parse(s.getItem(k));return v==null?d:v;}catch(e){return d;}}
/* 分群: all/points(門檻)/inactive(久未購天數,依lastPurchaseAt或createdAt) ; 只回memberId */
function segment(members,rule,now){
  now=now||Date.now();rule=rule||{};
  return (Array.isArray(members)?members:[]).filter(m=>{
    if(!m||!m.id)return false;
    if(m.optIn!==true)return false;          /* 同意才入,預設不入 */
    if(m.optOut||m.unsubscribed)return false;
    if(rule.type==='points')return (Number(m.points)||0)>=(Number(rule.minPoints)||0);
    if(rule.type==='inactive'){
      const last=Date.parse(m.lastPurchaseAt||m.createdAt||'');
      if(!Number.isFinite(last))return false;
      return now-last>=(Number(rule.days)||90)*DAY;
    }
    return true;
  }).map(m=>String(m.id)).filter((v,i,a)=>a.indexOf(v)===i);
}
/* 建立排程草稿: 頻率上限以既有未取消排程對象為準,7天內已排者排除並回報 */
function createSchedule(storage,input,members,now){
  now=now||Date.now();input=input||{};
  const title=String(input.title||'').trim(),body=String(input.body||'').trim();
  const sendAt=Date.parse(input.sendAt||'');
  if(!title||!body)return{ok:false,error:'標題與文案必填'};
  if(!Number.isFinite(sendAt))return{ok:false,error:'排程日期無效'};if(sendAt<now-DAY)return{ok:false,error:'排程日期不可為過去'};
  if(body.length>500)return{ok:false,error:'文案上限500字'};
  const ids=segment(members,input.rule,now);
  let existing=load(storage,KEY,[]);if(!Array.isArray(existing))existing=[];
  const recent=new Set();
  existing.filter(s=>s.status!=='cancelled').forEach(s=>{
    if(Math.abs((s.sendAt||0)-sendAt)<FREQ_MS)(s.memberIds||[]).forEach(id=>recent.add(id));
  });
  const memberIds=ids.filter(id=>!recent.has(id));if(!memberIds.length)return{ok:false,error:'對象0人(未同意/退訂/7天頻率),不建草稿',excludedFreq:ids.length};
  const excludedFreq=ids.length-memberIds.length;
  const rec={id:'MKT'+now+'-'+Math.random().toString(36).slice(2,8),title,body,sendAt,rule:{type:(input.rule&&input.rule.type)||'all',
    minPoints:Number(input.rule&&input.rule.minPoints)||0,days:Number(input.rule&&input.rule.days)||0},
    memberIds,audience:memberIds.length,excludedFreq,status:'draft',createdAt:now};
  /* 個資最小化: 只存memberId,絕不存name/phone/email */
  existing.push(rec);storage.setItem(KEY,JSON.stringify(existing.slice(-200)));
  return{ok:true,schedule:rec};
}
function cancelSchedule(storage,id){
  const all=load(storage,KEY,[]);const s=all.find(x=>x.id===id);
  if(!s)return{ok:false,error:'找不到排程'};
  s.status='cancelled';storage.setItem(KEY,JSON.stringify(all));
  return{ok:true,schedule:s};
}
/* 發送前二次檢查(未來真送通路用): 退訂/optIn變更者剔除;本模組不送 */
function recheckAudience(schedule,members){
  const byId={};(members||[]).forEach(m=>{if(m&&m.id)byId[String(m.id)]=m;});
  const keep=(schedule.memberIds||[]).filter(id=>{const m=byId[id];
    return m&&m.optIn===true&&!m.optOut&&!m.unsubscribed;});
  return{keep,removed:(schedule.memberIds||[]).length-keep.length};
}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function mount(el,deps){
  if(!el||typeof document==='undefined')return null;deps=deps||{};
  const storage=deps.storage||root.localStorage;
  const render=()=>{
    const all=load(storage,KEY,[]);
    el.querySelector('#mktList').innerHTML=all.slice().reverse().map(s=>
      '<p>'+esc(s.title)+'｜'+new Date(s.sendAt).toISOString().slice(0,10)+'｜對象'+s.audience+'人｜'+esc(s.status)
      +(s.status==='draft'?' <button data-mkt-cancel="'+esc(s.id)+'">取消</button>':'')+'</p>').join('')||'<p>尚無排程草稿</p>';
    el.querySelectorAll('[data-mkt-cancel]').forEach(b=>b.addEventListener('click',()=>{cancelSchedule(storage,b.dataset.mktCancel);render();}));
  };
  el.innerHTML='<h2>會員行銷排程</h2><p>只建草稿、不真送（Discord/LINE 通路未定案）。僅 optIn 會員、退訂排除、同會員 7 天最多 1 則；排程不存電話/Email。</p>'
    +'<label>標題 <input id="mktTitle"></label> <label>日期 <input id="mktDate" type="date"></label> '
    +'<label>分群 <select id="mktRule"><option value="all">全員(optIn)</option><option value="points">點數門檻</option><option value="inactive">久未購90天</option></select></label> '
    +'<label>點數門檻 <input id="mktPoints" type="number" value="100" style="width:80px"></label><br>'
    +'<textarea id="mktBody" rows="3" style="width:100%" placeholder="文案(500字內)"></textarea>'
    +'<button id="mktCreate">建立排程草稿</button><div id="mktMsg"></div><div id="mktList"></div>';
  el.querySelector('#mktCreate').addEventListener('click',()=>{
    let members=[];try{members=JSON.parse(storage.getItem('twBookPosMembersV1')||'[]');}catch(e){}
    const r=createSchedule(storage,{title:el.querySelector('#mktTitle').value,body:el.querySelector('#mktBody').value,
      sendAt:el.querySelector('#mktDate').value,rule:{type:el.querySelector('#mktRule').value,
      minPoints:el.querySelector('#mktPoints').value,days:90}},members);
    el.querySelector('#mktMsg').textContent=r.ok?('草稿已建,對象'+r.schedule.audience+'人,頻率排除'+r.schedule.excludedFreq+'人(不真送)'):r.error;
    render();
  });
  render();return{createSchedule,cancelSchedule};
}
const api={segment,createSchedule,cancelSchedule,recheckAudience,mount,KEY};
if(typeof module!=='undefined'&&module.exports)module.exports=api;root.NextMarketingSchedule=api;
if(typeof require!=='undefined'&&typeof module!=='undefined'&&require.main===module){
  const assert=require('assert');
  const mem=()=>{const m={};return{getItem:k=>m[k]??null,setItem:(k,v)=>m[k]=v,_m:m};};
  const now=Date.parse('2026-12-20T12:00:00+08:00');
  const members=[
    {id:'A',name:'甲',phone:'0911111111',email:'a@x.tw',points:200,optIn:true,lastPurchaseAt:'2026-12-01'},
    {id:'B',name:'乙',phone:'0922222222',points:50,optIn:true,lastPurchaseAt:'2026-01-01'},
    {id:'C',name:'丙',phone:'0933333333',points:999,optIn:false},
    {id:'D',name:'丁',phone:'0944444444',points:999,optIn:true,optOut:true}];
  assert.deepStrictEqual(segment(members,{type:'all'},now),['A','B'],'optIn/退訂');
  assert.deepStrictEqual(segment(members,{type:'points',minPoints:100},now),['A']);
  assert.deepStrictEqual(segment(members,{type:'inactive',days:90},now),['B']);
  const s=mem();
  let r=createSchedule(s,{title:'歲末',body:'新書到',sendAt:'2026-12-25',rule:{type:'all'}},members,now);
  assert.ok(r.ok&&r.schedule.audience===2&&r.schedule.status==='draft');
  const dump=s.getItem(KEY);
  assert.ok(!dump.includes('0911111111')&&!dump.includes('a@x.tw')&&!dump.includes('甲'),'個資不落地');
  r=createSchedule(s,{title:'再一則',body:'x',sendAt:'2026-12-28',rule:{type:'all'}},members,now);
  assert.ok(!r.ok&&r.excludedFreq===2,'7天頻率擋且0人不建');
  assert.ok(!createSchedule(s,{title:'過去',body:'x',sendAt:'2020-01-01',rule:{type:'all'}},members,now).ok,'過去日期擋');
  r=createSchedule(s,{title:'下月',body:'x',sendAt:'2027-01-05',rule:{type:'all'}},members,now);
  assert.ok(r.ok&&r.schedule.audience===2,'逾7天可排');
  const first=JSON.parse(s.getItem(KEY))[0];
  const changed=members.map(m=>m.id==='A'?{...m,optOut:true}:m);
  assert.deepStrictEqual(recheckAudience(first,changed),{keep:['B'],removed:1},'發送前二次檢查');
  assert.ok(cancelSchedule(s,first.id).ok);
  assert.ok(!createSchedule(s,{title:'',body:'x',sendAt:'2027-02-01'},members,now).ok);
  console.log('next-marketing-schedule selftest PASS');
}
})(typeof window!=='undefined'?window:globalThis);
