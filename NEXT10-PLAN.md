# NEXT10 PLAN：報表洞察、ISBN 自動帶書目、客訂追蹤

定案：2026-12-18 19:06 CST Jesus 指示「報表洞察、ISBN 自動帶書目、客訂追蹤，軍師計劃派團編程後你驗查」。
流程：PM 想問題 → 軍師（百鍊 deepseek-v4.1-flash-1214，週五 19:06 離峰 5 折）計劃 → 各團工程 → PM 驗查。**不推 GitHub**（Jesus 本輪未指示推）。

## 軍師計劃（原文重點，11.4s 回覆）

1. **報表洞察**：風險＝規則誤判、PII 外洩；邊界＝本機規則引擎，只讀銷售/庫存彙總，不送個資上雲，洞察須附證據與可行動作；QQK 核心。
2. **ISBN 帶書目**：風險＝API 不穩/髒資料覆蓋；邊界＝先查本機 24 本+已建檔，再查 OpenLibrary/GoogleBooks，逾時 3 秒停；查無留空人工填，永不覆蓋售價/庫存；QQK 核心＋QQ團總工（API adapter）。
3. **客訂追蹤**：風險＝狀態亂跳、重複通知、個資過度；邊界＝7 狀態機僅允許合法轉移，逾期自動標記；通知走既有 outbox，僅帶訂單號+遮罩聯絡，雲端不落原始個資；QQK 核心，Kilo UI 狀態板。
- 分工：QQK 核心（規則引擎、ISBN 解析、狀態機/outbox）；QQ團總工（schema/RLS、同步衝突、API 逾時安全審查）；OP獅團 QA（測試矩陣、網路/PII 稽核、回歸）；Kilo UI（洞察卡、掃碼/人工補填、客訂看板遮罩）。
- 驗收門檻：洞察 100% 附證據/動作、0 個資出站、1 萬筆 <1 秒；本機 24+已建檔 100% 直查、0 覆蓋既有價庫存、API 逾時 3 秒、缺欄 100% 留空；非法狀態轉移 0 通過、重複通知 0、outbox 原始個資 0、30 組狀態/逾期測試全過。

## PM 派工（本輪實際執行）

| 模組 | 檔案 | 派給 | 說明 |
|---|---|---|---|
| 報表洞察 | `next-insights.js` | QQK | 純函數 analyze(sales,catalog)，≥6 規則，每條附 evidence+action，資料不足誠實標示 |
| ISBN 帶書目 | `next-isbn-lookup.js` | 🐧QQ團總工 | normalize/檢查碼/ISBN10→13、本機優先、OpenLibrary→Google Books、3 秒逾時、查無留空、不回覆蓋欄位 |
| 客訂追蹤 | `next-preorder-track.js` | 🦁OP獅團 | 狀態機 ordered→supplier_ordered→arrived→notified→picked（+cancelled、overdue 衍生）、通知事件去重、電話只存遮罩 |

- 三團只新增各自檔案、不改既有檔，避免整合衝突；admin 面板掛載由 PM 驗查後決定（本輪先驗模組，掛載屬下一輪或 PM 膠水）。
- Kilo UI 本輪未派：先有可驗證的邏輯模組，UI 看板待模組驗收後再派，避免 UI 先行、邏輯未定（PM 裁示，報告註明）。

## PM 驗查清單

1. 三檔 `node --check` + self-test PASS。
2. PM 獨立模擬：sim-50 形狀資料餵洞察；24 本 ISBN 本機直查零 fetch；客訂非法跳轉/逾期/去重。
3. grep 無 secret、無完整電話、洞察/通知無個資欄位。
4. python test_pos 16 OK 不回歸。
5. 誠實限制寫入 NEXT10-REPORT.md；未推 GitHub 明說。
