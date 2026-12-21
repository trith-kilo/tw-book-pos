# 真庫存匯入 Runbook（第3階準備，2026-12-21）

狀態：準備完成，真庫存數字待 Jesus 提供。未匯入、未上傳雲端、維持測試營運。
流程：軍師孔明 qwen4 尖峰 plan → QQ dps 審 dry-run 邏輯（credit 0）→ PM 施工驗證。

## Jesus 只需做一件事（二選一）
1. 填範本 `~/workspace/proactivity/knowder-stock-template.csv` 的「庫存」欄（24 本全填，沒有庫存填 0，不可空白）；安全庫存預設 3 可改，倉位/成本可留空。條碼/書名/定價已預填勿改。
2. 或傳現成 Excel/CSV（有條碼+庫存即可），PM 轉成範本格式再 dry-run。

## 工具
- `node stock-dryrun.js <csv> [--strict]`：唯讀 dry-run。驗 EAN 檢查碼/重複/負數/小數（硬錯誤）、條碼須在 24 本清單（未知硬錯誤）、缺漏書目列出、總冊數與定價×庫存總金額對帳、輸出 diffHash＋確認字串。exit 0 全過 / 1 警告 / 2 硬錯誤或缺漏。
- 基準 diff 以庫存假設 10 計算，僅供預覽。
- 演練：`node stock-dryrun-drill.js` PASS=11（正常對帳 396 本/NT$211,360、負數、未知、重複、缺漏、空白、警告、strict）。

## 正式匯入閘門（依序，任一不過即停）
1. **關同步**：單一分頁操作，關自動同步/Realtime，避免 apply 誤推 Supabase 且 rollback 回不了雲端（四團共識最大風險）。
2. **備份**：匯出當前目錄備份，記錄 sha256 backupHash；備份非當前快照（stale）硬拒。
3. **dry-run**：同一 CSV 跑 `stock-dryrun.js`，exit 必須 0（或警告經 Jesus 人工確認）；記錄總冊數/總金額/diffHash 與 Jesus 核對。
4. **確認字串**：輸入 `APPLY-IMPORT:<diffHash前16碼>`，綁定本次 dry-run 看過的 diff；CSV 改過須重跑 dry-run 取得新字串。
5. **匯入**：後台真庫存匯入 UI 套用（applyImport 硬閘門：無備份/確認不符/錯誤列/超賣皆 throw）。示範商品另走移除流程，不混入。
6. **驗收對帳**：匯入後總冊數/總金額與 dry-run 一致，前台抽查 3 本庫存顯示。
7. **雲端同步另開一關**：本機驗收 PASS 後，經 Jesus 確認才手動上傳同步；上傳前再備份雲端現況。
8. **Rollback**：15 分鐘內發現異常，用備份快照還原（hash 驗證），雲端已同步則另行還原雲端並記錄。

## Go / No-Go
- Go：dry-run exit 0、24 本全覆蓋、對帳數字 Jesus 確認、備份 hash 已記錄、同步已關。
- No-Go：任一硬錯誤、缺漏未解釋、未知條碼、對帳不平、備份 stale、同步未關。

## 已知殘餘
- 多分頁競態無 CAS（後台驗收 P1-1）：匯入時嚴禁多分頁同時操作。
- 成本/倉位留空合法；成本之後補填走一般編輯。
