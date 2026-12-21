# FLOAT-SYNC-FIX4 浮動重疊第四輪定向修復報告

日期：2026-12-21　階段：Jesus 1~5 依序第 1 階（浮動修完推版回歸，未過不進第 2 階）
前版：commit 763ff6b（FIX3 左右欄堆疊引擎），Chrome 回歸後台 PASS、前台膠囊與雲端條同底層重疊 FAIL。

## 根因（grep 證據）

- 四頁即時同步膠囊 id 都是 `realtimeBadge`、注入碼相同（index:5583、admin:11131、shop:3426、mobile:3953，皆 `document.body.appendChild`，inline `bottom:16px;right:296px`）。
- FIX3 引擎區塊 index 與 admin md5 相同（6593 bytes）；shop/mobile 僅尾換行差異。選擇器沒有漏抓前台膠囊，引擎 RIGHT 欄第二位就是 `realtimeBadge`，後台同碼已 PASS。
- 前台 FAIL 症狀（膠囊與雲端條同在最底層、底邊距約 15px）與 FIX2 版面吻合（badge bottom16、雲端 bottom16），研判推版後約 1 分鐘即回歸、Pages 尚未更新完，前台測到舊版；後台稍後測已是新版。另 sw.js `CACHE_NAME='tw-book-pos-v3'` 多輪未升版，靜態 js cache-first 有舊快取風險（頁面 network-first）。
- 結論：不是 id/class 不同，也不是 MutationObserver 漏涵蓋（膠囊 append 到 body，childList 觀察得到，另有 2 秒 interval）。但為防引擎未跑/舊快取再次造成重疊，本輪加 CSS 兜底與快取升版，只補漏、不改後台已 PASS 的堆疊邏輯。

## 修法（四頁一致，備份 *.bak-floatfix4）

1. **CSS 兜底定位**（頁尾 FIX4 style，軍師建議 `:not(.float-placed)` 避免與引擎 !important 互毆）：
   - 雲端同步 `bottom:12px;right:12px`、膠囊 `bottom:64px;right:12px`、膠囊明細 `bottom:104px;right:12px`、自動同步 `bottom:12px;left:12px`。
   - 手機 ≤640：膠囊/明細移左欄 `left:12px;bottom:64/104px`，NEXT15 收合未動。
   - 引擎放置後加 `.float-placed`，兜底自動讓出控制權。
2. **引擎健壯性**：每元件放置 try/catch 隔離、`visible()` try/catch、加 `load` 事件重排、MutationObserver 改 `subtree:true`（只觀察 childList，不觀察 style，不會自觸發迴圈）。
3. **sw.js 快取升版**：`CACHE_NAME` v3→v4（原已有 skipWaiting + clients.claim），強制更新 precache。

流程：軍師孔明 qwen4-35b-a3b（尖峰）plan 有條件 PASS（採納 :not 兜底、補驗 shop/mobile）→ PM 施工 → 軍師複審 88/100。

## 實測

- 四頁 inline 語法：index 12、admin 35、shop 16、mobile 11，bad=0；`node --check sw.js` OK。
- python test_pos.py 16 tests OK。
- 假 DOM 量測（視窗高 901，抽出 index 引擎實跑）：右欄 bottom 雲端 12（h35）→ 膠囊 55（h30）→ 多店 93（h36）→ 報表 137（h36），gap 8 無重疊 PASS，`.float-placed` 皆有加。
- 兜底量測：膠囊 bottom64 vs 收合雲端頂邊 47（12+35），gap 17 PASS。
- secret 掃描：僅拒存守門字串（service_role/sb_secret_ 警告文字），無真 secret。

## 待推清單（6 檔，主代理瀏覽器上傳）

index.html、admin.html、shop.html、mobile.html、sw.js、FLOAT-SYNC-FIX4-REPORT.md

建議 commit：`FLOAT-SYNC-FIX4 float fallback: badge above cloud without engine + SW cache v4`，可回滾 763ff6b。

## 未驗證 / 回歸建議

- 真 Chrome 視覺未驗（推版後回歸）：建議等 Pages 更新（約 1–2 分鐘）後再測前台，避免重蹈舊版誤判；確認膠囊在雲端條上方 gap≥8、不壓書名、展開連線設定儲存鈕可達、後台維持 PASS、手機窄版。
- 二次載入確認 SW v4 快取生效。
