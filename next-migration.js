'use strict';
/* next-migration.js — NEXT8 P0#2 Supabase 單一真相遷移計畫模組（純邏輯）
   作者: PM 組裝。NVIDIA Qwen4 兩次逾時回空、AMD Qwen4 兩次回空 content，誠實註明代打。
   軍師要求: version/updated_at 衝突三選一、離線佇列冪等、dry-run 報告、回滾步驟、遷移冪等。
   誠實限制: 本模組不連 Supabase、不寫真資料；真遷移+雙裝置實測未做。
   遷移前必備份（preflight 檢查），plan 預設 dry-run，只產出計畫不執行。 */
function migFnv(str){var h=0x811c9dc5;for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);
  h=Math.imul(h,0x01000193)>>>0;}return('0000000'+h.toString(16)).slice(-8);}
function contentHash(rec){if(!rec)return'';
  var copy={};Object.keys(rec).sort().forEach(function(k){
    if(k!=='version'&&k!=='updated_at'&&k!=='updatedAt')copy[k]=rec[k];});
  return migFnv(JSON.stringify(copy));}
function verOf(r){return r&&isFinite(Number(r.version))?Number(r.version):0;}
function timeOf(r){var t=r?Date.parse(r.updated_at||r.updatedAt||''):NaN;return isFinite(t)?t:0;}
/* 比對單筆: same / local-newer / remote-newer / conflict / only-local / only-remote
   規則: 內容同=>same; version 高者勝; version 同但內容異=>conflict（不可自動猜，需三選一） */
function compareRecord(local,remote){
  if(!local&&!remote)return'same';
  if(local&&!remote)return'only-local';
  if(!local&&remote)return'only-remote';
  if(contentHash(local)===contentHash(remote))return'same';
  if(verOf(local)!==verOf(remote))return verOf(local)>verOf(remote)?'local-newer':'remote-newer';
  return'conflict';
}
/* 衝突三選一: keepLocal(push) / keepRemote(pull) / manual(人工); auto 依 updated_at 新者（明示才用） */
function resolveConflict(local,remote,strategy){
  if(strategy==='keepLocal')return{action:'push',record:local,reason:'人工選保留本機'};
  if(strategy==='keepRemote')return{action:'pull',record:remote,reason:'人工選保留雲端'};
  if(strategy==='auto'){
    if(timeOf(local)===timeOf(remote))
      return{action:'manual',local:local,remote:remote,reason:'version 與 updated_at 皆同但內容異，auto 無法判定'};
    return timeOf(local)>timeOf(remote)
      ?{action:'push',record:local,reason:'auto: 本機 updated_at 較新'}
      :{action:'pull',record:remote,reason:'auto: 雲端 updated_at 較新'};}
  return{action:'manual',local:local,remote:remote,reason:'未選策略，待人工三選一'};
}
/* 遷移計畫（dry-run）: localMap/remoteMap 為 {id:record}; choices={id:'keepLocal'|'keepRemote'|'manual'|'auto'} */
function planMigration(localMap,remoteMap,opts){
  opts=opts||{};var choices=opts.choices||{};
  var ids={};Object.keys(localMap||{}).forEach(function(k){ids[k]=1;});
  Object.keys(remoteMap||{}).forEach(function(k){ids[k]=1;});
  var actions=[],summary={push:0,pull:0,none:0,manual:0};
  Object.keys(ids).sort().forEach(function(id){
    var l=(localMap||{})[id],r=(remoteMap||{})[id];
    var cmp=compareRecord(l,r),act,reason;
    if(cmp==='same'){act='none';reason='內容一致';}
    else if(cmp==='only-local'||cmp==='local-newer'){act='push';reason=cmp;}
    else if(cmp==='only-remote'||cmp==='remote-newer'){act='pull';reason=cmp;}
    else{var res=resolveConflict(l,r,choices[id]||opts.defaultStrategy);
      act=res.action;reason='conflict: '+res.reason;}
    summary[act]++;actions.push({id:id,action:act,reason:reason,
      localVersion:l?verOf(l):null,remoteVersion:r?verOf(r):null,
      idempotencyKey:'mig:'+id+':'+act+':'+(l?verOf(l):0)+':'+(r?verOf(r):0)+':'
        +contentHash(l)+':'+contentHash(r)});
  });
  return{dryRun:true,generatedAt:new Date(opts.now==null?Date.now():opts.now).toISOString(),
    actions:actions,summary:summary,
    conflicts:actions.filter(function(a){return a.action==='manual';}).map(function(a){return a.id;}),
    note:'dry-run 計畫，未寫入任何資料;manual 衝突須三選一後重跑計畫'};
}
/* 離線佇列（冪等）: 同 idempotencyKey 只入列一次; replay 已套用者跳過，重跑不重複寫 */
function createOfflineQueue(saved){
  var items=(saved&&saved.items)||[],applied=(saved&&saved.applied)||{};
  return{
    enqueue:function(op){
      if(!op||!op.idempotencyKey)return{ok:false,error:'缺 idempotencyKey'};
      if(applied[op.idempotencyKey])return{ok:true,duplicate:true,applied:true};
      if(items.some(function(i){return i.idempotencyKey===op.idempotencyKey;}))
        return{ok:true,duplicate:true};
      items.push({idempotencyKey:op.idempotencyKey,table:String(op.table||''),
        id:String(op.id||''),action:String(op.action||'upsert'),payload:op.payload||null,
        enqueuedAt:op.enqueuedAt||Date.now()});
      return{ok:true,duplicate:false};},
    pending:function(){return items.slice();},
    /* applyFn(op) 回 true=成功; 成功才標 applied 並移出佇列，失敗留佇列重試 */
    replay:function(applyFn){
      var done=0,skipped=0,failed=0,remain=[];
      items.forEach(function(op){
        if(applied[op.idempotencyKey]){skipped++;return;}
        var ok=false;try{ok=applyFn(op)===true;}catch(e){ok=false;}
        if(ok){applied[op.idempotencyKey]=Date.now();done++;}
        else{failed++;remain.push(op);}});
      items=remain;
      return{done:done,skipped:skipped,failed:failed,pending:items.length};},
    serialize:function(){return{items:items,applied:applied};}
  };
}
/* 遷移前檢查: 備份新鮮度為硬門檻（未備份/過期拒遷移） */
function preflightCheck(input,now){
  input=input||{};now=now==null?Date.now():now;
  var maxAgeMs=(input.backupMaxAgeHours==null?24:input.backupMaxAgeHours)*3600*1000;
  var bak=input.lastBackupAt?Date.parse(input.lastBackupAt):NaN;
  var checks=[
    {id:'backup',ok:isFinite(bak)&&bak<=now&&(now-bak)<=maxAgeMs,
      detail:isFinite(bak)?'上次備份 '+input.lastBackupAt:'尚未備份'},
    {id:'conflictsResolved',ok:!input.manualConflicts||input.manualConflicts===0,
      detail:'待人工衝突 '+(input.manualConflicts||0)+' 筆'},
    {id:'dryRunReviewed',ok:input.dryRunReviewed===true,
      detail:input.dryRunReviewed?'已檢視 dry-run 報告':'尚未檢視 dry-run 報告'}];
  return{ok:checks.every(function(c){return c.ok;}),checks:checks,
    blockers:checks.filter(function(c){return!c.ok;}).map(function(c){return c.id;})};
}
function migrationReport(plan){
  var lines=['遷移 dry-run 報告 '+plan.generatedAt,
    'push '+plan.summary.push+' / pull '+plan.summary.pull
    +' / none '+plan.summary.none+' / manual '+plan.summary.manual];
  plan.actions.filter(function(a){return a.action!=='none';}).forEach(function(a){
    lines.push('- '+a.id+' '+a.action+' ('+a.reason+') key='+a.idempotencyKey);});
  lines.push(plan.note);return lines.join('\n');
}
function rollbackSteps(){
  return['1. 停止櫃檯/後台寫入（切唯讀或暫停營業時段執行）',
    '2. 用遷移前備份快照還原 localStorage（next-golive-p0 restoreBackup，需確認字串）',
    '3. Supabase 端以遷移前匯出檔還原受影響資料表（staging 先演練，勿直接動 production）',
    '4. 清除離線佇列 applied 標記前先匯出佇列，避免重播已回滾的操作',
    '5. 雙裝置各開一次核對筆數與抽查金額，確認後才恢復營業寫入'];
}
var NextMigration={compareRecord:compareRecord,resolveConflict:resolveConflict,
  planMigration:planMigration,createOfflineQueue:createOfflineQueue,
  preflightCheck:preflightCheck,migrationReport:migrationReport,
  rollbackSteps:rollbackSteps,contentHash:contentHash};
if(typeof window!=='undefined')window.NextMigration=NextMigration;
if(typeof module!=='undefined'&&module.exports){module.exports=NextMigration;
  if(require.main===module){var assert=require('assert');
    var base={id:'A',stock:5,version:2,updated_at:'2026-12-18T00:00:00Z'};
    assert.strictEqual(compareRecord(base,Object.assign({},base)),'same');
    assert.strictEqual(compareRecord(Object.assign({},base,{stock:6,version:3}),base),'local-newer');
    assert.strictEqual(compareRecord(base,Object.assign({},base,{stock:9,version:3})),'remote-newer');
    var conflictRemote=Object.assign({},base,{stock:9});
    assert.strictEqual(compareRecord(base,conflictRemote),'conflict','同version內容異=衝突');
    assert.strictEqual(resolveConflict(base,conflictRemote,'keepLocal').action,'push');
    assert.strictEqual(resolveConflict(base,conflictRemote,'keepRemote').action,'pull');
    assert.strictEqual(resolveConflict(base,conflictRemote).action,'manual');
    assert.strictEqual(resolveConflict(base,conflictRemote,'auto').action,'manual','同時間auto不猜');
    var plan=planMigration({A:base,B:{id:'B',stock:1,version:1}},
      {A:conflictRemote,C:{id:'C',stock:2,version:1}},{now:1700000000000});
    assert.strictEqual(plan.dryRun,true);
    assert.deepStrictEqual(plan.summary,{push:1,pull:1,none:0,manual:1});
    assert.deepStrictEqual(plan.conflicts,['A']);
    var plan2=planMigration({A:base},{A:conflictRemote},{choices:{A:'keepRemote'}});
    assert.strictEqual(plan2.summary.pull,1);assert.strictEqual(plan2.summary.manual,0);
    // 冪等: 同計畫重跑 idempotencyKey 不變
    var plan3=planMigration({A:base},{A:conflictRemote},{choices:{A:'keepRemote'}});
    assert.strictEqual(plan2.actions[0].idempotencyKey,plan3.actions[0].idempotencyKey);
    // 離線佇列冪等 + 重播不重複 + 失敗留佇列
    var q=createOfflineQueue();
    assert.strictEqual(q.enqueue({idempotencyKey:'k1',table:'catalog',id:'A'}).duplicate,false);
    assert.strictEqual(q.enqueue({idempotencyKey:'k1',table:'catalog',id:'A'}).duplicate,true);
    q.enqueue({idempotencyKey:'k2',table:'catalog',id:'B'});
    var applied=[];var r=q.replay(function(op){
      if(op.idempotencyKey==='k2')return false;applied.push(op.idempotencyKey);return true;});
    assert.deepStrictEqual([r.done,r.failed,r.pending],[1,1,1]);
    r=q.replay(function(op){applied.push(op.idempotencyKey);return true;});
    assert.strictEqual(r.done,1);assert.deepStrictEqual(applied,['k1','k2']);
    r=q.replay(function(){throw new Error('不應被呼叫');});
    assert.strictEqual(r.done,0,'已套用不重播');
    assert.strictEqual(q.enqueue({idempotencyKey:'k1'}).applied,true);
    // preflight: 未備份擋下
    assert.strictEqual(preflightCheck({},1700000000000).ok,false);
    assert.strictEqual(preflightCheck({lastBackupAt:new Date(1700000000000).toISOString(),
      manualConflicts:0,dryRunReviewed:true},1700000000000).ok,true);
    assert.ok(migrationReport(plan).indexOf('manual 1')>=0);
    assert.strictEqual(rollbackSteps().length,5);
    console.log('next-migration self-test PASS');
  }
}
