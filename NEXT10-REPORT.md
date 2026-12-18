# NEXT10 報告：報表洞察、ISBN 自動帶書目、客訂追蹤

- 日期：2026-12-18 19:06 CST Jesus 定案三功能，軍師計劃派團編程，PM 驗查。
- 流程：PM 想問題 → 軍師百鍊 `deepseek-v4.1-flash-1214`（週五 19:06 離峰 5 折，計劃 11.4s）→ 三團工程 → 軍師複審（6.0s）→ PM 總驗查。
- **未推 GitHub**（本輪未指示推）；三模組**未接 admin UI**，屬邏輯模組里程碑，非上線就緒。
- 計劃檔：[NEXT10-PLAN.md](NEXT10-PLAN.md)

## 軍師計劃要點

洞察本機規則引擎不送個資、附證據+動作；ISBN 先本機後 OpenLibrary/Google Books、逾時 3 秒、查無留空、永不覆蓋售價庫存；客訂狀態機僅合法轉移、逾期衍生、通知走 outbox 只帶訂單號+遮罩。驗收門檻：洞察 100% 附證據/0 個資出站/1 萬筆 <1 秒；本機 100% 直查/0 覆蓋；非法轉移 0 通過/重複通知 0。

## 交付（各團只新增一檔，未改既有檔）

### 1. 報表洞察 — QQK，`next-insights.js`（402 行）
- `NextInsights.analyze(sales, catalog, opts)` 純函數，不讀 localStorage、不連網、不讀個資欄位。
- 7 規則：營收趨勢（近7 vs 前7天）、熱銷 Top3 佔比、滯銷（有庫存 30 天零銷量）、低庫存熱銷附補貨量、客單價變化、付款佔比、毛利異常（<10%）。每條 `{type,severity,title,evidence,action}`。
- 無資料/觀察 <14 天誠實標 `sufficient:false`，不編造趨勢。

### 2. ISBN 自動帶書目 — 🐧QQ團總工，`next-isbn-lookup.js`
- `normalizeIsbn`（檢查碼、ISBN-10→13、977 雜誌標示）、`lookupLocal`、`parseOpenLibrary`/`parseGoogleBooks`、async `lookup`（本機優先零連網 → OpenLibrary → Google Books，每源 AbortController 3 秒逾時）。
- 回傳永不含 `stock`/`salePrice`，`listPrice` 標 `priceIsReference:true`；查無回全空欄位「查無，請人工填寫」。

### 3. 客訂追蹤 — 🦁OP獅團，`next-preorder-track.js`（428 行）
- 狀態機 ordered→supplier_ordered→arrived→notified→picked，任一未取貨可 cancelled；overdue 為衍生標記（到貨 7 天未取／訂購 14 天未到）。
- `create/transition/isOverdue/listOverdue/notifyEvent/summary`；電話只存遮罩 `***678`；通知事件去重、只帶訂單號+書名+遮罩；舊 `twBookPosPreordersV1` 欄位保留附加。

## PM 驗查（獨立實跑，非只看各團自報）

| 項目 | 結果 |
|---|---|
| 三檔 `node --check` + self-test | PASS（洞察 7 規則趨勢 +111.11%；ISBN 假 fetch 零外網；客訂全流程/邊界） |
| ISBN 本機 24 本直查 | **24/24 命中、fetch=0**，回傳無 stock/salePrice |
| ISBN 未知書 | `source:'none'`、書名留空 |
| 洞察 sim-50 | 總額 **NT$119,710 對帳一致**，單日 `sufficient:false`，產出 hot_sellers/payment_mix，100% 附 evidence+action |
| 洞察效能 | 1 萬筆 **61ms**（門檻 <1 秒） |
| 客訂 | 非法跳轉 throw、完整電話不入物件、通知去重回 null、到貨 8 天逾期 true |
| python 回歸 | test_pos **16 OK** |
| grep secret | 乾淨 |

## 軍師複審

**80/100，有條件通過、可進下一輪 UI 整合，非上線就緒。** 進 UI 前補 admin UI 契約（欄位/空態/錯誤態）、權限審計、洞察置信度明示；上線前必補版控 CI、真實資料 E2E 對帳、查詢限流熔斷、狀態機持久化併發冪等、個資合規、監控降級、逾期規則業務簽核。

## 誠實限制

- 三模組未接 admin/index/shop UI、未做真瀏覽器點擊；Kilo UI（洞察卡/掃碼補填/客訂看板）本輪未派，待 UI 整合輪。
- ISBN 未真連網實測；台灣國考書在 OpenLibrary/Google Books 涵蓋率有限，查無留空是常態，本機 24 本+已建檔為主力；兩源皆逾時最壞約 6 秒。
- 洞察門檻為經驗值非統計檢定；毛利依 catalog cost，登錄錯誤會誤報。
- 客訂為本機狀態機，多裝置併發靠既有同步層；舊資料完整 phone 欄位未清除（僅通知遮罩），徹底清除需資料遷移；整合時 UI 需補 supplier_ordered/notified 兩顆按鈕。
- 未推 GitHub。

## 評分

軍師 8.5（計劃+複審邊界清楚）／QQK 8／🐧QQ團 8.5（零 fetch 與不覆蓋邊界落實）／🦁OP獅團 8.5（QA 自抓遮罩冪等 bug）／PM 7.5（本輪只驗模組未整合 UI）。

## 下一步（待 Jesus 定案）

1. UI 整合輪：admin 洞察卡、新增書籍 ISBN 自動帶入、客訂看板（Kilo UI + PM 膠水，真瀏覽器點擊驗收）。
2. 推 GitHub NEXT10（驗收後推）。
3. 真掃一本非本機書驗證 ISBN API 回應形狀。
