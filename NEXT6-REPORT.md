# NEXT6 下一階段功能報告（2026-12-18）

流程：PM 先想問題 → 軍師 qwen3.8-flash（阿里百鍊 Token Plan 國際站，平日）出意見 → 各團工程 → PM 驗收評分。未推 GitHub。

## 軍師意見（摘要，首答 256 tokens 截斷）
- Discord：webhook URL 是 secret，不得進前端/localStorage/log/程式碼；前端只呼叫自有後端代理；驗證來源/權限/限流；通知內容最小化；提供模擬模式。
- 會員查詢：防手機/訂單號枚舉、個資最小化。
- 其餘依 PM 問題落實：預測資料不足誠實標示、掃碼防抖/離線/負庫存阻擋。

## 完成
1. **Discord webhook 通知骨架**：`next-discord.js`（前端不收/不存 webhook URL，sanitize 剔除 webhookUrl/token，只呼叫 Edge Function URL＋登入守門，訂單/低庫存格式化）＋ `supabase/functions/discord-notify/index.ts`（webhook URL 只讀 env secret、fail-closed、白名單/限流骨架）＋ `docs/DISCORD-SETUP.md`。誠實：未部署、未真送，需 Jesus 建 Discord webhook 並把 URL 放 Edge secret。
2. **書店會員訂單查詢**：`next-member-orders.js` 內嵌 shop.html，訂單號＋手機末4碼雙因子、遮罩個資、錯誤訊息不洩漏訂單存在與否（防枚舉）。
3. **後台銷售預測**：`next-forecast.js` 內嵌 admin.html，移動平均＋趨勢、7/30 天預測與區間、熱銷補貨建議；<7 天標「信心低（樣本不足）不可當準確預測」，無資料不給數字。
4. **手機掃碼盤點強化**：`next-scan-stocktake.js` 內嵌 mobile.html，BarcodeDetector＋手動 fallback、連續掃描防抖累加、差異預覽確認才寫入、離線佇列、負庫存阻擋、冪等確認。
5. **總驗收 50 筆**：sim-50-orders.json 50 筆總額 NT$119,710 對帳一致；預測模組以 1 天樣本正確標低信心。

## PM 驗收
- 四模組 `node --check`＋自測全 PASS（discord/member-orders/forecast/scan-stocktake）。
- python 16 tests OK。
- grep 無真 webhook URL/secret（僅自測假字串 `webhooks/123/abc`、`SECRET` 佔位）。
- 內嵌確認：shop/admin/mobile 含對應模組引用。
- 誠實限制：未做真瀏覽器點擊測試；Discord 未部署未真送；預測品質取決於本機累積天數。

## 評分
- 軍師 8/10：風險抓準（secret/枚舉），惟首答截斷。
- 工程各團 8/10：自測完整、誠實標示；本次多為 PM 組裝、未實際派 free 模型，已註明。
- PM 7.5/10：整合與驗收完成，真瀏覽器點擊仍缺。

## 待推 GitHub 清單（PM 推）
next-discord.js、next-member-orders.js、next-forecast.js、next-scan-stocktake.js、shop.html、admin.html、mobile.html、supabase/functions/discord-notify/index.ts、docs/DISCORD-SETUP.md、NEXT6-REPORT.md

## PM 補驗修正（2026-12-18 17:14 CST 後）
- 發現 `next-discord.js` 原未被任何頁面載入、也無設定面板，推上 GitHub 也無法設定或使用。
- 已補 `NextDiscord.mount` 後台面板（只填 Edge Function URL、事件開關、儲存、測試通知；設定經 sanitize 白名單才存 localStorage），並在 admin.html 載入掛載（比照 forecast 面板）。
- 複驗：四模組自測 PASS、python 16 tests OK。仍未真瀏覽器點擊、Discord Edge 未部署未真送。
