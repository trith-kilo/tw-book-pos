# FLOAT-SYNC-FIX2 報告（2026-12-21 第二輪）

第一輪 FLOAT-SYNC-FIX 已推 commit cfe25bc、Pages 新版生效（提示自動消失、同步狀態正常、NEXT16 兩面板 PASS），但 Chrome 1534×901 真機浮動面板仍 FAIL：右下即時同步膠囊與雲端同步只露上半被視窗底裁切並壓商品卡書名，左下自動同步下緣裁切，後台同樣。非舊快取。
備份：index/admin/shop/mobile.html.bak-floatfix2、supabase-sync.js.bak-floatfix2、next-autosync.js.bak-floatfix2、next-realtime.js.bak-floatfix2。

## 根因診斷（grep/讀碼證據）
- 第一輪覆寫本身在檔尾且帶 !important（index.html:7175-7178 等四頁一致），head NEXT14 舊規則同 specificity !important bottom:var(--safe-b)=0 在前（index.html:479-491），依 cascade 後者應勝出；注入 inline bottom:0 非 important（sbSyncPanel index.html:2091、autoSyncPanel :3303、realtimeBadge :5584），打不贏 !important。
- 無 transform/translateY JS 改 bottom（grep style.bottom/translateY 僅卡片 hover），祖先無 filter/will-change/contain（grep 無命中），面板皆 appendChild 至 document.body。
- 結論：純 CSS cascade 理論上第一輪就該生效，真機仍裁切代表有未知的 containing-block/視窗量測因素（軍師排序：specificity 隱藏衝突、祖先 containing block、DPR/viewport）。第二輪不靠猜：三層防線確保完整可見。

## 修法（三層）
1. CSS 高 specificity：`html body>#sbSyncPanel` 等（specificity 0-1-2 > 舊 0-1-0），bottom 改 16px+safe-area !important，top:auto、margin:0、transform:none、position:fixed !important、max-height calc(100dvh-32px)、overflow auto。四頁一致，含後台 rtStatusPanel/backupPerfPanel（原 bottom:0 一併納入）。
2. 注入 inline 改源頭：四頁內嵌模組＋supabase-sync.js/next-autosync.js/next-realtime.js 的 bottom:0 全改 bottom:16px（badge right 288→296、明細 bottom 24→56），grep 確認 position:fixed;bottom:0 殘留 0。
3. JS clamp 兜底（四頁尾 script）：量測 getBoundingClientRect，底邊 > innerHeight-8 就以 setProperty bottom !important 上移超出量，頂邊 <8 限 max-height；DOMContentLoaded/resize/MutationObserver（面板晚注入）/300ms/1200ms 觸發。badge 明細一併 clamp。
- 手機 ≤640：badge bottom 64、明細 104、面板寬維持 52vw/46vw，NEXT15 功能鈕（bottom 76）未動。
- body padding-bottom 桌面 96、手機 184，卡片捲到底不被壓。

## 流程
- 軍師孔明 plan（百鍊 qwen4-35b-a3b 尖峰；首兩呼 reasoning 吃滿回空，enable_thinking:false 第三呼 12.3s 成功，尾段截斷）：採納高 specificity、containing-block 排查、JS clamp 兜底。
- 🦍 Kilo super-vl:free 版面審：150 秒逾時，只完成 grep/read 探索無結論（誠實標記），PM 自修。
- PM 施工＋驗證。

## 實測
- 四頁 inline JS 語法：index 11/admin 34/shop 15/mobile 10，bad=0；三支 js node --check OK。
- python test_pos.py 16 tests OK；next-realtime selftest ALL PASS (85)；supabase-sync ALL PASS (4)。
- clamp 邏輯單元測試：模擬 rect.bottom=915、視窗 901 → bottom 16→38、rect.bottom=893（=901-8）PASS；無超出不動 PASS。
- 本機無 headless Chrome/jsdom，無法量測真 bounding rect；靠主代理推版後 Chrome 回歸（1534×901 前台＋後台、手機窄版）。
- secret 掃描：命中皆拒存守門字串（「不可填入 secret/service_role」），無真 secret/token/webhook；publishable key 前端公開。

## 待推檔案（8 檔，主代理瀏覽器上傳）
index.html、admin.html、shop.html、mobile.html、supabase-sync.js、next-autosync.js、next-realtime.js、FLOAT-SYNC-FIX2-REPORT.md
建議 commit：`FLOAT-SYNC-FIX2 float panel crop round2: high-specificity bottom16 + JS clamp`
可回滾 cfe25bc。

## 未驗證
- 真 Chrome 視覺（推版後主代理回歸：面板底邊完整可見、不壓書名、展開面板可捲、手機功能鈕）。
- 真登入 refresh 全流程、多分頁 CAS 競態（同第一輪）。
