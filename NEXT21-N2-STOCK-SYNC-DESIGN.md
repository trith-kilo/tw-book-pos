# NEXT21 N2 庫存同步設計（2026-12-22，只設計）

**不真匯入、不改 schema、不實作、不上線。** 真庫存 CSV 未到（V1 Gate E1），本設計為匯入後同步架構的決策稿。

## 1. 現況（設計起點，據 NEXT19/20 報告）

- 資料面：瀏覽器 localStorage 為主，Supabase `tw_book_pos_sync` 整包 key-value blob 同步，RLS 只准店用帳號。
- NEXT20 已閉：autosync/backend 佇列逐列 CAS（相同 payload 跳過、新列 POST 409、舊列 PATCH version 條件、0 列回衝突清單不覆寫、衝突保留離線佇列）；契約 checkWrite/logLine 接線四頁（advisory fail-open）。
- 已知限制：整包 blob 併發不同書也會互蓋（blob 粒度）、本機無真原子性、Realtime DELETE 不傳播、離線漏事件無 replay、LWW 靠裝置時鐘、端到端約 4–8 秒。
- 庫存異動已有 ledger v2（qty 出負入正、綁 saleId/ref、台北日期歸月）與物流出貨扣庫存防重複、銷退綁原單。

## 2. 權威來源（設計決策）

原則：**單一權威、異動留痕、衝突不靜默覆寫。** 三案比較：

| 案 | 權威 | 優點 | 代價 | 適用 |
|---|---|---|---|---|
| A 維持 blob+CAS（現況） | Supabase blob version | 零改 schema、已閉 P0 | blob 粒度互蓋、衝突整包處理 | 測試營運、單店單櫃檯 |
| B 逐 SKU 列（設計目標） | Supabase 每 SKU 一列（barcode, stock, version, updated_at, updated_by） | 衝突粒度到書、CAS 精準、可逐列對帳 | 需改 schema＋遷移＋RLS 重審，屬 R2 需軍師＋Jesus 核准 | 真庫存匯入後、雙裝置常態化 |
| C 事件帳本（ledger 為權威） | 不可變異動事件流，庫存=事件加總（快照加速） | 全程可稽核、重播還原、對帳天然 | 查詢需投影層、複雜度最高 | 量體放大/多店時 |

**建議路徑（分期，不跳步）**：真庫存匯入當下維持 A（匯入閘門已備，關同步單分頁操作）；雙裝置實測（E2）通過且出現實際 blob 互蓋或常態雙機操作後，再提案 B（另案核准改 schema）；C 的事件紀錄以現有 ledger v2 繼續累積，作為 B 的對帳與稽核依據，不另建平行帳。
權威順序衝突時：Supabase 已確認 version > 本機已同步值 > 本機離線佇列（待確認，不得宣稱已同步）。

## 3. CAS / 衝突處理（設計）

- 每筆可同步單位帶 `version`（單調遞增）＋`updated_at`＋`deviceId`；寫入一律條件更新（`eq version`），0 列＝衝突，回衝突清單不覆寫，force 須明確人工操作並寫 audit（沿 NEXT19/20 已實作語意，B 案粒度改逐 SKU）。
- 庫存扣減不用「讀值減一寫回」盲寫：設計為相對異動事件（delta −1, ref=saleId）＋冪等鍵，伺服端以 version 條件套用；重送同冪等鍵只生效一次（物流防重複扣庫存同模式）。
- 衝突分類與處置：
  - 同 SKU 兩裝置同時扣減：delta 事件可交換、依序套用不衝突（B/C 案優勢）；A 案 blob 衝突進清單人工選邊，選邊後以 ledger 事件補正差額，不直接改數字。
  - 盤點覆寫 vs 銷售扣減：盤點為絕對值設定，須帶基準 version；基準過期拒絕並要求重盤該 SKU，不覆蓋期間銷售。
  - 負庫存：銷售當下允許或擋下須 Jesus 定案（現模擬已有負庫存情境）；設計預設「擋下並提示」為正式營運建議，例外放行寫 audit。
- 時鐘：LWW 僅作顯示排序，不作庫存正確性依據；正確性靠 version＋事件序，裝置校時列入雙裝置實測項。

## 4. 離線佇列（設計）

- 佇列單位＝異動事件（非整包快照）：`{eventId(冪等鍵), type: sale/return/inbound/stocktake/logistics, barcode, delta|absolute, refId, baseVersion, deviceId, createdAt, retryCount}`。
- 佇列存本機、排除於備份快照（現行排除清單已含 backend queue）；恢復連線依序送出，逐筆確認才移除；衝突筆保留佇列並標記，不阻塞後續無關 SKU（B 案）／A 案整包衝突時全佇列暫停待人工。
- 退避：指數退避上限 60 秒（沿 Realtime 重連模式）；dead letter 門檻（重試 N 次或逾 24h）進異常清單人工處理，不自動丟棄。
- 離線期間 UI 誠實標示「未同步 N 筆」，同步狀態不誤報（REGRESSION-CHECKLIST 必驗項）。
- 漏事件追平：重連後先 pull 遠端 version 與本機比對再送佇列（無 replay 的既有限制下之標準路徑）。

## 5. 對帳（設計）

三口徑定期比對，任一不平列異常人工處理、不自動沖銷：
1. 庫存現值（catalog stock 加總冊數與定價×庫存金額）。
2. Ledger 事件重算（期初＋Σdelta；期初＝真庫存匯入對帳數字，diffHash 錨定）。
3. Supabase 遠端值（version 與內容 hash）。

- 日結對帳：當日銷售/銷退/物流事件與庫存增減逐 SKU 核對，差異清單附 refId 追溯。
- 匯入對帳：沿 STOCK-IMPORT-RUNBOOK 八步（dry-run exit 0、總冊數/總金額確認、備份 hash、確認字串、匯入後抽查、雲端同步另開一關）。
- 盤點對帳：實盤 vs 系統值差異以 stocktake 事件入帳（絕對值＋基準 version），不直接改 stock 欄位無痕。
- 備份錨點：每次對帳全平後做快照並記錄 checksum（BACKUP-RESTORE-RUNBOOK），RPO 24h 限制未改善前對帳頻率至少每日。

## 6. 遷移與核准閘門（設計，未啟動）

A→B 遷移若獲核准：凍結寫入窗口→blob 拆逐 SKU 列→筆數/金額/hash 三方核對→雙寫觀察期（A 唯讀備援）→切換權威→回滾路徑（還原 blob 快照＋bump sw 快取＋Chrome 回歸）。每步需軍師審＋Jesus 核准；未核准前不改 schema、不建表。
前置依賴：E1 真庫存 CSV（期初錨點）、E2 真雙裝置實測（衝突實證數據決定 B 的必要性與時機）。

## 7. 待 Jesus 定案

負庫存策略（擋下/放行+audit）、雙機常態化時機（決定 B 案提案時點）、盤點頻率與責任人、對帳異常處理窗口。未定案前維持 A 案測試營運。
