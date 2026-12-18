# 知識達文化圖書銷售系統 — 下一階段長腳本（1→4）

日期：2026-12-18。原則：只用 free 模型派工；每項完成後驗收除 bug；不推 GitHub（由 PM 統一處理）；誠實標示未上線/模擬限制；舊 localStorage 資料相容、封面內嵌保留。

分工：QQK（👹 NVIDIA Qwen4 核心邏輯、🦸 AMD Qwen4 資料/報表、🦍 Kilo lightning 介面）、🦁 OP獅團 glm-latest:free 驗收/AI、🐧 QQ團總工程師 hy4flash-free 架構把關（備援 deepseek-v4.1-flash）、三多利 PM 整合驗證。

## 1 真後端上線設計（骨架，未正式開通）

### 免費方案比較（2026-12 查證）
| 方案 | 免費額度 | 適合 | 限制 |
|---|---|---|---|
| Supabase Free | 2 專案、每專案 500MB Postgres、50,000 MAU、1GB 檔案、5GB egress、500k Edge Function | 本系統首選：SQL 報表、Auth、RLS、Realtime | 約一週低活動暫停、無自動備份 |
| Firebase Spark | Firestore 1GiB、每日 50k 讀/20k 寫/20k 刪、Auth 50k MAU、Hosting 10GB | 即時同步、免綁卡 | Spark 無 Cloud Functions/Storage，LINE/發票後端做不了 |
| Cloudflare Workers+D1 Free | Workers 100k req/日、CPU 10ms/req、D1 5M 讀/100k 寫/日、5GB 總量（單庫 500MB） | 邊緣 API、LINE webhook、排程 | 需自己寫 Worker 與 Auth，CPU 10ms 緊 |

結論：資料層 Supabase，LINE/發票等密鑰型後端放 Cloudflare Workers 或 Supabase Edge Functions。正式開通需 Jesus 帳號建專案、建表與 RLS、提供 anon key（前端可用）與後端密鑰（只放後端，絕不進前端/Git）。

### 實作骨架
- 後台「後端/AI/匯入」分頁：Supabase URL + anon key 設定（存本機 twBookPosBackendV1）、格式驗證、拒絕 service_role 字樣、連線測試、上傳/下載同步骨架、離線佇列、狀態顯示（未設定＝未上線）。
- 資料表建議：products、sales、sale_items、customers、suppliers、purchase_orders、ledger、preorders、web_orders；每列 id/updated_at/device_id，衝突以 updated_at 較新為準，刪除用 deleted_at 軟刪。
- 安全：RLS 只允許登入角色；anon key 不是密鑰但必須配 RLS；service_role/LINE token/發票憑證永不進前端。

## 2 AI 客服與推薦（本機規則版，不需 key）
- 推薦：依銷售紀錄暢銷排行、分類親和、庫存>0 過濾；無銷售時用新書/分類預設。
- 客服：FAQ 關鍵字（運費、退換、客訂、發票、營業時間、查庫存）自動回覆，答案可設定；查書名回庫存與定價；不承諾折扣/到貨日，查無轉人工提示。
- 入口：後台分頁測試區 + shop.html 客服小工具（本機）。

## 3 手機版 mobile.html
- 響應式大按鈕、底部導覽：掃碼盤點（條碼輸入+數量、差異清單、儲存調整寫台帳）、行動收銀（掃碼加入、購物車、結帳扣庫存寫銷售/台帳）、查庫存。
- 與前後台共用 localStorage key；相機掃碼需瀏覽器 BarcodeDetector 支援時啟用，不支援時手 key/掃描槍。

## 4 實際資料上線
- 範本 CSV：templates/ 庫存、供應商、客戶三份（UTF-8 BOM，Excel 可開）。
- 後台匯入介面：選類型→貼上或選檔→預覽驗證（逐行錯誤、重複偵測）→確認匯入（庫存更新寫台帳、供應商/客戶新增或更新）。
- 驗證：ISBN/條碼檢查碼、價格庫存非負、必填欄位、Email/電話格式寬鬆檢查。

## 驗收
JS node --check、node 模擬核心邏輯、DOM 點擊（jsdom 或 stub）逐分頁、python3 test_pos.py、grep 無 key。限制誠實寫入 README 與回報。
