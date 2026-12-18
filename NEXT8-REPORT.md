# NEXT8 P0 缺口報告（2026-12-18）

流程：PM 先 plan（NEXT8-PLAN.md）→ 軍師百鍊 dpsV4.1 F 審視 → 分配各團 → 軍師複審 → PM 總驗收。**未推 GitHub。**

## 軍師審視（先審）
可進本輪，但只能標「骨架/工具/計畫」，不可標 P0 完成。補：不可逆二次確認+清除核對、ISBN checksum、遷移備份還原/冪等/回滾、RLS 唯讀 staging+角色測試、發票字軌併發/期限、jsdom 非真 E2E、通知 JWT/CORS/去重、測試/正式開關預設不真送、SQL 未實跑列 blocker。

## 分配與交付
1. **真庫存清示範（工具，未真清）** `next-golive-p0.js`：示範辨識、未備份拒清、二次確認、清除前後筆數核對、CSV 驗證 ISBN checksum/負數/重複、差異預覽、dry-run 預設，admin 面板掛載。作者 Kilo lightning 產 ISBN 核心，PM 組裝。
2. **Supabase 單一真相（計畫+模組，未遷移）** `next-migration.js`：version/updated_at 衝突三選一、離線佇列冪等、dry-run 報告、回滾步驟。NVIDIA/AMD Qwen4 回空逾時，PM 組裝誠實註明。
3. **RLS 稽核（套件，SQL 未實跑）** `docs/RLS-AUDIT.sql` 唯讀查詢 + `next-audit-log.js` append-only 稽核紀錄。
4. **電子發票骨架（未介接，不可稱可開立）** `next-einvoice-p0.js`：字軌配號防重/作廢不重配、作廢折讓期限推估、統編/稅額邊界、重試 dead-letter、預設 test 不真送。OP glm 429、代打回空/401，PM 組裝。
5. **E2E（DOM stub，非真瀏覽器）** `e2e-dom.js` 53/53：櫃檯結帳/後台17分頁/shop下單/mobile盤點，隔離 stub，真檔案未修改。QQ hy4flash 回空、dps 備援要點，PM 組裝。
6. **通知真送準備（未真送）** `next-notify-readiness.js`：Edge URL 格式、登入狀態不回 token、outbox 統計去個資預覽、8 項後端清單 manual_check、永遠不真送，admin 掛載。

## PM 總驗收
- 六檔 `node --check` + 自測全 PASS（e2e 53/53）；python 16 tests OK；grep 無真 secret/webhook。
- 真資料零污染：全程 dry-run/stub/假資料。
- 軍師複審：骨架里程碑 85/100；以可上線標準 65/100，暫不可上線。

## 誠實限制 / 剩餘 blocker
真庫存待 Jesus 資料；未真遷移/雙裝置；RLS SQL 待 Dashboard 實跑；發票待加值中心；非真瀏覽器點擊；通知待 Edge 部署+secret 真送實測。50 筆模擬對帳≠真對帳。

## 評分
軍師 8.5、工程 7.5（多團回空 PM 組裝）、PM 7.5。

## 待推 GitHub 清單
NEXT8-PLAN.md、NEXT8-REPORT.md、next-golive-p0.js、next-migration.js、next-audit-log.js、next-einvoice-p0.js、e2e-dom.js、next-notify-readiness.js、docs/RLS-AUDIT.sql、admin.html
