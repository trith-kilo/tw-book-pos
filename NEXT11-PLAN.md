# NEXT11 UI 整合計劃

- 日期：2026-12-18 19:38 CST Jesus「出發，完成下一階段」
- 流程：PM 想問題 → 軍師百鍊 `deepseek-v4.1-flash-1214` 離峰 5 折計劃（首答 256 tokens 回空、加大 2048 成功，8.37s）→ 各團工程 → 軍師複審 → PM 總驗收 → 推 GitHub 前回報 Jesus（本輪不自行推）。

## 軍師計劃要點
洞察卡指標＋置信度/樣本/更新時間；ISBN debounce/快取/可手改；客訂看板狀態欄、失敗回滾；空態/載入/錯誤/無權限分開；RBAC 前端隱藏＋後端強制（本機版誠實標示僅前端）；舊 phone 停用清除留稽核；驗收低置信警示、查無/逾時重試、拖曳失敗回滾、403 空態、phone 遷移為 0、行動版可用；風險外部限流、併發版本鎖、遷移備份、置信度文案、權限自動測試。

## PM 落地裁示（本機 admin 實況）
- 不重構巨大 inline admin；新增三個獨立 UI 檔 + admin 尾端 script 掛載（同 NEXT6/7/8 模式），避免 print template 誤插（只在最後 `</body>` 前）。
- QQK：`next11-insights-ui.js` 洞察卡，staff 過濾毛利洞察，置信度明示經驗門檻。
- 🐧QQ團：`next11-isbn-ui.js` abIsbn 自動帶入，只填空欄、永不覆蓋售價/庫存/成本。
- 🦁OP獅團：`next11-preorder-ui.js` 客訂看板，舊 phone 遷移清除、admin 才取消、逾期/去重。
- Kilo UI 樣式併入各檔 inline style（手機卡片、flex wrap），PM 膠水整合與 DOM 點擊驗收。

## 驗收門檻
三卡 admin DOM 點得到；ISBN 本機命中帶入且不覆蓋；洞察 sim-50 對帳 119,710、空態誠實；客訂非法跳轉擋下、phone 遷移後無完整號碼；python 16 OK；grep 無 secret；真資料零污染；未真瀏覽器點擊明說。
