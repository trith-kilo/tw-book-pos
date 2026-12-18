# NEXT8 P0 缺口計畫（PM 先 plan，2026-12-18）

流程：PM plan → 軍師百鍊 dpsV4.1 F 審視 → 分配各團 → PM 驗收。不推 GitHub（Jesus 未指示前）。

## P0 清單與本輪可交付邊界（誠實）
| # | P0 | 真完成需要 | 本輪交付（不假裝真完成） |
|---|---|---|---|
| 1 | 真庫存清示範 | Jesus 提供真庫存/供應商資料 | 清示範+匯入前檢查工具：示範資料辨識、備份後清除、真庫存 CSV 驗證（ISBN/負數/重複）、差異預覽、未備份拒清 |
| 2 | Supabase 單一真相 | 真資料遷移+雙裝置實測 | 遷移計畫+衝突策略模組：version/updated_at 比對、離線佇列、衝突三選一、遷移前備份檢查、dry-run 報告 |
| 3 | RLS 稽核 | Dashboard 實跑 SQL 驗證 | 稽核 SQL 套件（唯讀查詢：policy 清單、anon/authenticated 權限、public signup 狀態檢查步驟）+ 前端稽核紀錄模組（誰何時改什麼，append-only） |
| 4 | 電子發票骨架 | 加值中心帳號+財政部介接 | 骨架強化：字軌管理、開立/作廢/折讓 payload 驗證、統編檢查、稅額拆分、失敗重試佇列、誠實標示未介接 |
| 5 | E2E | 真瀏覽器點擊 | jsdom DOM E2E 腳本：櫃檯結帳、後台分頁、shop 下單、mobile 盤點全流程自動跑；標示非真瀏覽器 |
| 6 | 通知真送準備 | Edge 部署+secret（Jesus dashboard） | 部署 runbook+前端就緒檢查：Edge URL 格式、登入狀態、outbox 待送數、測試通知 payload 預覽（不真送） |

## 分配（軍師審後可調）
- QQK NVIDIA Qwen4：#2 遷移衝突邏輯核心
- QQK AMD Qwen4：#3 稽核 SQL+紀錄模組
- Kilo lightning：#1 清示範/匯入檢查 UI 面板
- OP獅團 glm（429 代打註明）：#4 電子發票骨架審查+強化
- QQ團 hy4flash（備援 dps）：#5 E2E 腳本、#6 通知就緒檢查
- PM：整合、驗收、報告；軍師複審

## 驗收門檻
- 每模組 node --check + 自測 PASS；python 16 tests OK；grep 無真 secret/webhook/token。
- 50 筆模擬對帳 NT$119,710 不變；真資料零污染（dry-run/模擬）。
- 誠實限制寫入報告：未真庫存、未真遷移、SQL 未實跑、發票未介接、非真瀏覽器、通知未真送。
