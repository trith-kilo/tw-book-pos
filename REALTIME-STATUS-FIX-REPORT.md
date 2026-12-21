# REALTIME 狀態不一致修復報告（第4階收尾）

日期：2026-12-21　線上基準：5ae03dd　狀態：待推版＋Chrome 回歸

## 實測背景（雙分頁）
- 前台/後台即時同步膠囊穩定「已連線」PASS。
- 後台左欄「Realtime 狀態：連線中」未跟上，狀態顯示不一致。
- 真雙裝置端到端**未驗**：同瀏覽器共用 session/localStorage、未改資料，不能證明雲端 Realtime 資料傳播。需 Jesus 手機（不同網路、各自登入）配合時段：一邊改資料、另一邊即時收到。

## 根因
`next-realtime-status.js` 面板只在掛載、展開、按測試連線後 `refresh()`，無輪詢/事件訂閱；膠囊由 `next-realtime.js` 的 `onStatus` 即時更新。連線在面板掛載後成功時，左欄標題停在掛載當下的「連線中」。

## 修法
- 面板加 2 秒輪詢 `refresh()`（`pollMs` 可調、0 關閉；`setIntervalImpl/clearIntervalImpl` 可注入測試）。
- 分頁隱藏（`document.hidden`）跳過，回前景下一輪補；`destroy()` 清 timer 防重掛多條。
- `subscribed` 標題統一「已連線」（原「已連線（已訂閱），尚未收到事件」與膠囊不一致；publication 提示保留在展開內容）。
- 補 `refreshing`（重新連線中）狀態標籤與判讀。
- admin.html 內嵌副本同步（備份 `admin.html.bak-next17`、`next-realtime-status.js.bak-next17`）。

## 驗證
- `node next-realtime-status.js` ALL PASS (10)，新增輪詢案例：連線中→已連線→（hidden 跳過）→重連中、destroy 清 timer。
- admin inline scripts 35 bad=0；python 16 tests OK；secret 掃描僅守門字串。
- 軍師孔明 qwen4 plan＋複審（與 NEXT17 合併 80/100，扣分在單機驗證）。

## 未驗證
- 真 Chrome 左欄跟上膠囊（推版後回歸）。
- 真雙裝置資料傳播、斷線重連真機時序、多分頁競態 CAS（已知殘餘）。
