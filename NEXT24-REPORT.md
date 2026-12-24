# NEXT24-REPORT — 視覺：浮動元素疊字/溢出檢查清單（2026-12-24）

## 派工單位
Kilo（視覺版面浮動元素不疊字檢查清單），3 點，P0/P1

## 檢查範圍
四頁：index（櫃檯）、shop（店面）、admin（後台）、mobile（手機版）
浮動元件全清單：sbSyncPanel、realtimeBadge(+detail)、lineFab/.linefab、twMsFloatBtn、tw-dash-fab、twMsPanel、AI客服 host(#npShopAi)、autoSyncPanel、底部 nav（mobile）

## 斷點
375px（窄版手機，iPhone SE 級）、1280px（桌面寬版）

---

## P0（阻斷，不得上線前修正）

**1. index + mobile @375px：固定 FAB／篩選面板／彈窗不得遮住輸入欄與文字**
- 櫃檯 index：barcodeInput 掃描欄、加入購物車按鈕、quickAdd 建檔表單不被右下浮動元件（sbSyncPanel、twMsFloatBtn、npShopAi、linefab）覆蓋
- 手機 mobile：查庫存輸入框、查詢鈕、加入購物車鈕不被底部 nav 與右下浮動面板疊住
- body padding-bottom 依實際浮動欄高動態避讓，捲到底時欄位不被蓋死
- 所有浮動 z-index 統一上限 9998，全屏 overlay（tw-dash-overlay z-index 10050）開啟時全部隱藏

## P1（次要，建議修正）

**2. shop @1280px：浮動按鈕與 AI 客服退讓商品卡片、結帳表格、列印區**
- .linefab（LINE 找書）與 #npShopAi（AI 客服）右邊距調至 24px，避免與寬版 container（max-width 1180px）邊界碰撞
- 商品卡片、購物車表單、下單欄位不被右下浮動元件遮住
- announcement bar 寬版下 close button 與內文不擠壓

**3. admin @375px / 1280px：浮動面板不疊住分頁表格文字與操作按鈕**
- 左欄 autoSyncPanel、sbSyncPanel 等浮動面板不遮住商品表格、銷售紀錄、進貨單等操作區
- 375px 窄版：面板收合為單一工具鈕，展開時不壓縮表格內容
- 1280px 寬版：浮動元件右邊距 24px，不與 centred container 重疊

---

## 驗證方式
- 各頁於 375px 與 1280px 視窗截圖，逐欄核對文字與輸入欄無重疊
- 開啟全部浮動面板（sbSyncPanel 展開、realtimeBadge 展開、twMsPanel 展開），確認無橫向溢出（overflow-x）
- console 無浮動相關錯誤（:has、dvh 相容降級已就緒）
- 實機/真 Chrome 逐頁點擊，浮動左右欄不相疊

---

## 已落地 CSS（四頁皆已加註）
- index.html：`@media (max-width: 375px)`、`@media (min-width: 1280px)` 接在 NEXT14 區塊後
- shop.html：同上
- mobile.html：補足 NEXT14 基礎 + 兩斷點（原無 NEXT14 CSS）
- admin.html：補足 NEXT14 基礎 + 兩斷點（原無 NEXT14 CSS）

---

## 關聯
- NEXT23 Kilo 分工（NEXT23-REPORT.md §各團貢獻）：同一檢查清單，375px 窄版當時未驗，本輪補齊
- NEXT22-CHROME-REPORT.md：浮動相疊/裁切已修正（FIX5/FIX6），本輪為斷點擴充與驗證補完

---
# NEXT24 PM 總報告 — 前台/後台新增功能・全團出動（2026-12-24）
Jesus 定案主線全團出動＋前台/後台新增功能軍師顧問提供。線上005725f測試營運，V1閘門NO-GO，未推GitHub、未真送未綁卡。
## 軍師plan
首輪:閘門不開本機硬化(窄版/console/aria/空錯態)。補充(qwen4-35b-a3b尖峰):前台P0 F2聚焦搜尋/大字100-125-150、P1離線橫幅;後台P0本機健檢/診斷匯出遮罩、P1錯誤環檢視。feature flag可關。
## 顧問(替代,真C/GPT待Jesus Chrome)
G團Gemini:P0核心/P1效率、虛擬金流不真送、flag灰度。ChatAnywhere GPT兩次500無意見。
## 全團
20active全派call.py,usage已record。成功回覆軍師+15團(gemini/cloudflare/amd/nvidia/workbuddy/requesty/groq/cohere/vercel/alibaba/inferbase/kado/dlnew/zai備援/kilo);chatanywhere/modelscope/dahl/openrouter備援一次仍失敗。
## PM落地(四頁.bak-next24,sw v12)
NEXT24工具面板:大字三段記憶、F2/Ctrl+K聚焦搜尋、離線橫幅aria-live、本機健檢(鍵數/錯誤環/SW)、診斷JSON白名單匯出二次確認不含secret、清錯誤環、停用flag+?n24=0獨立停用/?n24=1恢復、safe-area/input16/print隱藏/rel=noopener。
## 交叉審
C團/QQ dps/軍師複審皆FAIL(閘門NO-GO;功能項PASS)。採納修:白名單+確認、URL停用、Ctrl+K。未解:150%視覺矩陣、SW升級、窄版/console真機。
## 驗證
regression PASS=30 FAIL=0,secret grep190檔乾淨,NEXT24 JS四頁syntax OK。未驗真Chrome/≤430/console/150%版面(無瀏覽器)。
## 待Jesus三項
真庫存CSV、真雙裝置、電子發票定案。推版主代理,rollback 005725f/.bak-next24。

## NEXT24 FIX1 真Chrome驗證後修正（2026-12-24）
Pages已更新ec8593c，前台大字125%、後台健檢真Chrome PASS。發現工具按鈕被左下同步橫條遮擋，改右下bottom76px、面板right12px bottom124px並box-sizing/overflow-wrap。
FIX1複驗:按鈕右下仍被多店/權限與即時同步遮擋，FIX2上移bottom188px/面板236px。
