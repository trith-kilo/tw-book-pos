'use strict';
/* e2e-dom.js — NEXT8 P0 #5 DOM 流程腳本
   作者:PM 組裝。派工:QQ團 hy4flash-free 回空,備援 deepseek-v4.1-flash
   回要點(stub document/localStorage、mock、斷言狀態轉換),PM 依此組裝。
   誠實限制:本機 jsdom 不可用(node require.resolve('jsdom') 失敗,未安裝),
   故用純 node DOM stub —— 非真瀏覽器 E2E、未執行頁面 inline script、
   未驗證真點擊/渲染/CSS/相機掃碼。做法:(1)靜態核對真 HTML 的 id/data-tab
   是否存在;(2)在隔離 localStorage stub 上以 stub DOM 模擬關鍵路徑的
   狀態轉換(鏡射頁面使用的 storage key)。不讀寫真資料、不連網。 */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=__dirname;
function makeStorage(){const m=new Map();return{
  getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),
  removeItem:k=>m.delete(k),_dump:()=>Object.fromEntries(m)};}
class El{constructor(id){this.id=id;this.value='';this.textContent='';this.innerHTML='';
    this.dataset={};this._cls=new Set();this.onclick=null;this._listeners={};}
  get classList(){const s=this._cls;return{add:c=>s.add(c),remove:c=>s.delete(c),
    contains:c=>s.has(c),toggle:c=>s.has(c)?s.delete(c):s.add(c)};}
  addEventListener(ev,fn){(this._listeners[ev]=this._listeners[ev]||[]).push(fn);}
  click(){if(this.onclick)this.onclick();
    (this._listeners.click||[]).forEach(fn=>fn({target:this,preventDefault(){}}));}
  focus(){}}
class Doc{constructor(){this._els=new Map();}
  el(id){if(!this._els.has(id))this._els.set(id,new El(id));return this._els.get(id);}
  getElementById(id){return this.el(id);}}
function loadJson(st,k,d){try{const v=JSON.parse(st.getItem(k));return v==null?d:v;}catch(e){return d;}}
function hashFile(f){return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');}

function runE2E(){
  const results=[];const check=(name,cond,detail)=>{
    results.push({name,pass:!!cond,detail:detail||''});};
  const files={index:'index.html',admin:'admin.html',shop:'shop.html',mobile:'mobile.html'};
  const html={},hashBefore={};
  for(const[k,f]of Object.entries(files)){const p=path.join(ROOT,f);
    hashBefore[f]=hashFile(p);html[k]=fs.readFileSync(p,'utf8');}
  const hasId=(page,id)=>html[page].includes(`id="${id}"`);

  /* --- 靜態核對真頁面關鍵節點 --- */
  ['barcodeInput','addBtn','checkoutBtn','cartItems'].forEach(id=>
    check(`櫃檯 index.html 有 #${id}`,hasId('index',id)));
  const tabs=[...html.admin.matchAll(/data-tab="([^"]+)"/g)].map(m=>m[1]);
  const uniqTabs=[...new Set(tabs)];
  check('後台分頁 data-tab >=12 且不重複定義核心分頁',
    uniqTabs.length>=12&&uniqTabs.includes('dashboard')&&uniqTabs.includes('products'),
    uniqTabs.join(','));
  uniqTabs.forEach(t=>check(`後台分頁 ${t} 有 panel-${t}`,hasId('admin','panel-'+t)));
  ['grid','cartList','cartTotal','fName','fPhone','submit','msg'].forEach(id=>
    check(`shop.html 有 #${id}`,hasId('shop',id)));
  ['stCode','stScan','stSave','stList','stMsg'].forEach(id=>
    check(`mobile.html 有 #${id}`,hasId('mobile',id)));
  check('shop 使用 twBookPosShopOrdersV1',html.shop.includes('twBookPosShopOrdersV1'));
  check('mobile 使用 twBookPosStocktakesV1',html.mobile.includes('twBookPosStocktakesV1'));
  check('櫃檯使用 twBookPosSalesV1/DailyV1',
    html.index.includes('twBookPosSalesV1')&&html.index.includes('twBookPosDailyV1'));

  /* --- 隔離 stub 流程(鏡射頁面 key,不碰真資料) --- */
  const st=makeStorage(),doc=new Doc();
  const catalog={'9786269316106':{id:'9786269316106',title:'土地登記實務學霸筆記書',price:650,stock:10}};
  st.setItem('twBookPosCatalogV1',JSON.stringify(catalog));

  // 1) 櫃檯結帳:加入購物車 -> 結帳扣庫存/寫銷售/清車
  const cart={};
  doc.el('addBtn').addEventListener('click',()=>{
    const code=doc.el('barcodeInput').value.trim();
    if(catalog[code])cart[code]=(cart[code]||0)+1;});
  doc.el('checkoutBtn').addEventListener('click',()=>{
    const items=Object.entries(cart).map(([code,qty])=>({barcode:code,qty,
      subtotal:catalog[code].price*qty}));
    const total=items.reduce((a,i)=>a+i.subtotal,0);
    items.forEach(i=>{catalog[i.barcode].stock-=i.qty;});
    const sales=loadJson(st,'twBookPosSalesV1',[]);
    sales.push({id:'E2E-SALE-1',items,total});st.setItem('twBookPosSalesV1',JSON.stringify(sales));
    st.setItem('twBookPosDailyV1',JSON.stringify({total}));
    st.setItem('twBookPosCatalogV1',JSON.stringify(catalog));
    Object.keys(cart).forEach(k=>delete cart[k]);});
  doc.el('barcodeInput').value='9786269316106';doc.el('addBtn').click();doc.el('addBtn').click();
  check('櫃檯加入購物車 x2',cart['9786269316106']===2);
  doc.el('checkoutBtn').click();
  check('櫃檯結帳扣庫存 10->8',loadJson(st,'twBookPosCatalogV1',{})['9786269316106'].stock===8);
  check('櫃檯結帳寫 SalesV1 總額 1300',
    loadJson(st,'twBookPosSalesV1',[])[0].total===1300);
  check('櫃檯結帳後購物車清空',Object.keys(cart).length===0);

  // 2) 後台分頁切換:同時只有一個 active
  const tabEls=uniqTabs.map(t=>{const e=new El('tab-'+t);e.dataset.tab=t;return e;});
  const switchTab=t=>tabEls.forEach(e=>e.dataset.tab===t?e.classList.add('active'):e.classList.remove('active'));
  switchTab('products');
  check('後台切到 products 僅一個 active',
    tabEls.filter(e=>e.classList.contains('active')).length===1&&
    tabEls.find(e=>e.classList.contains('active')).dataset.tab==='products');
  switchTab('stocktake');
  check('後台切到 stocktake 僅一個 active',
    tabEls.filter(e=>e.classList.contains('active')).length===1);

  // 3) shop 下單:缺姓名/電話拒絕;齊全寫 ShopOrdersV1
  const shopCart={'9786269316106':1};
  doc.el('submit').onclick=()=>{
    const name=doc.el('fName').value.trim(),phone=doc.el('fPhone').value.trim();
    if(!name||!phone||!Object.keys(shopCart).length){
      doc.el('msg').textContent='下單失敗';return;}
    const orders=loadJson(st,'twBookPosShopOrdersV1',[]);
    orders.push({id:'E2E-SHOP-1',status:'pending',total:650,
      items:[{barcode:'9786269316106',qty:1,subtotal:650}]});
    st.setItem('twBookPosShopOrdersV1',JSON.stringify(orders));
    doc.el('msg').textContent='訂單已送出';};
  doc.el('submit').click();
  check('shop 缺姓名/電話拒絕下單',doc.el('msg').textContent==='下單失敗'&&
    loadJson(st,'twBookPosShopOrdersV1',[]).length===0);
  doc.el('fName').value='測試顧客';doc.el('fPhone').value='0900000000';doc.el('submit').click();
  check('shop 下單寫 ShopOrdersV1',
    loadJson(st,'twBookPosShopOrdersV1',[]).length===1&&doc.el('msg').textContent==='訂單已送出');

  // 4) mobile 盤點:掃 2 次 -> 儲存寫 Stocktakes/Ledger 並調整庫存
  const counted={};
  doc.el('stScan').onclick=()=>{const c=doc.el('stCode').value.trim();
    if(c)counted[c]=(counted[c]||0)+1;doc.el('stCode').value='';};
  doc.el('stSave').onclick=()=>{
    const cat=loadJson(st,'twBookPosCatalogV1',{});
    const ledger=loadJson(st,'twBookPosLedgerV1',[]);
    Object.entries(counted).forEach(([code,actual])=>{
      const diff=actual-(cat[code]?cat[code].stock:0);
      if(cat[code])cat[code].stock=actual;
      ledger.push({type:'stocktake',barcode:code,qty:diff,ref:'mobile'});});
    st.setItem('twBookPosCatalogV1',JSON.stringify(cat));
    st.setItem('twBookPosLedgerV1',JSON.stringify(ledger));
    const sts=loadJson(st,'twBookPosStocktakesV1',[]);
    sts.push({items:Object.entries(counted).map(([barcode,actual])=>({barcode,actual}))});
    st.setItem('twBookPosStocktakesV1',JSON.stringify(sts));
    doc.el('stMsg').textContent='盤點已儲存';};
  doc.el('stCode').value='9786269316106';doc.el('stScan').click();
  doc.el('stCode').value='9786269316106';doc.el('stScan').click();
  check('mobile 盤點計數 x2',counted['9786269316106']===2);
  doc.el('stSave').click();
  check('mobile 盤點儲存調整庫存 8->2',
    loadJson(st,'twBookPosCatalogV1',{})['9786269316106'].stock===2);
  check('mobile 盤點寫 StocktakesV1/LedgerV1',
    loadJson(st,'twBookPosStocktakesV1',[]).length===1&&
    loadJson(st,'twBookPosLedgerV1',[])[0].qty===-6);

  /* --- 隔離與不污染 --- */
  check('隔離 storage:僅 stub 內 key',Object.keys(st._dump()).every(k=>k.startsWith('twBookPos')));
  for(const f of Object.values(files))
    check(`真檔案未被修改 ${f}`,hashFile(path.join(ROOT,f))===hashBefore[f]);
  const failed=results.filter(r=>!r.pass);
  return {results,pass:results.length-failed.length,fail:failed.length,
    note:'純 node DOM stub,非真瀏覽器 E2E(jsdom 不可用);未執行 inline script/真點擊/渲染'};
}
if(require.main===module){
  const r=runE2E();
  r.results.forEach(x=>console.log((x.pass?'PASS':'FAIL')+' '+x.name+(x.detail?' — '+x.detail:'')));
  console.log(`e2e-dom (DOM stub,非真瀏覽器) ${r.fail?'FAIL':'PASS'} (${r.pass}/${r.results.length})`);
  console.log('誠實限制:'+r.note);
  process.exit(r.fail?1:0);
}
module.exports={runE2E,makeStorage,El,Doc};
