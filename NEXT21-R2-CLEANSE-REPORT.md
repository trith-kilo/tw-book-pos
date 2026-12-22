# NEXT21 R2 供客主檔淨化施工報告（2026-12-22，未推版，線上 ac45580）

軍師 Gate 對照：去重/正規化/關聯完整性 ✅、淨化前後報表 ✅、例外佇列 ✅、
備份審計可逆 ✅、無備份不可逆禁止執行真資料 ✅（planApply gate 硬擋）。
本模組 R0 唯讀 dry-run：只產建議/例外佇列/報表/audit 結構，**不寫真資料、不刪任何一筆**。

## 交付

- `next21-master-cleanse.js`（新檔，UMD：`root.Next21MasterCleanse` + node exports + node 自測）
  - 複用 `next-import-partners.js` 既有邏輯不重造：`normName`/`normPhoneDigits`/`partnerKey`
    （去重 key = 名稱正規化 + 電話數字）、`KEYS`、折數語意（supplier payRate (0,100]、
    customer discountRate [0,100]）；node 以 require 載入、瀏覽器讀 `NextImportPartners`，
    缺失時退回同語意最小實作（自測斷言 `reusesImportPartners=true`）。
  - 名稱正規化：NFKC 全半形統一、去零寬字元、全形空白→半形、連續空白壓一格。
  - 電話格式：+886/886→0、去分隔符、分機（`#`/`ext`/`分機`）拆為 `#ext` 後綴；
    台灣手機 `09xxxxxxxx` / 市話 `0[2-8]`+7~8 碼才合格，canonical 為純數字。
  - 統編檢查碼：權重 1,2,1,2,1,2,4,1、乘積十位+個位相加、總和%10==0；
    第 7 碼為 7 時總和+1 %10==0 亦合格；全形數字 NFKC 正規化。
    演算法以已知統編 22099131、04595257 驗證；C團 gpt-oss 輔助審查此項
    （6.6 秒，28 neurons）：結論規則正確、12345675 與 12345676 應同時合格、
    陷阱為乘積拆分/第7碼誤加/索引錯位/非數字未擋——本實作四項皆已處理並有自測。
  - 去重與近似重複：同名稱+電話 = `duplicate-exact` 合併候選（保留首筆建議）；
    同統編異名 `same-taxid`、同電話異名 `same-phone-diff-name`、
    同名異電話 `same-name-diff-phone` 只進例外佇列人工判斷，絕不自動合併/刪除。
  - 關聯完整性：`opts.references=[{label,ids}]`（採購單 supplierId、客訂 customerId 等）；
    被引用的 duplicate/exception 升 `referenced-exception` severity=high
    （合併前須先改指向、禁止直接刪）；引用指向不存在主檔 = `orphan-reference`；
    另查 `missing-id`/`duplicate-id`。
  - 例外佇列：15 種 code 分類（error/warning/high），每筆含 exceptionId/kind/index/
    recordId/field/code/severity/action/message/reversible。
  - 合格判定四級：pass（已乾淨）/ fixable（僅正規化建議）/ duplicate / exception；
    合格率 before=pass/total、after=(pass+fixable)/total，`renderReportMarkdown`
    產淨化前後報表（含例外分類計數）。
  - audit log 結構：runId（inputHash 確定性）/ts/actor/mode=dry-run/storageKey/
    inputHash/前後合格率/byCode/writes=0/deletes=0/reversible + 三段 entries。
  - 可逆/gate：`planApply()` 無 `backupVerified=true` 一律 blocked
    （「無備份不可逆禁止執行真資料」）、無 `approvedBy`（軍師+Jesus 核准）亦擋；
    齊備也**只回套用計畫不執行**，執行屬另案 R2 施工。
- `MODULE-REGISTRY.md`：R0 新增登錄 `next21-master-cleanse.js` 一列
  （備份 `MODULE-REGISTRY.md.bak-next21`；新檔本身無舊版可備）。

## 自測（模擬 50 筆含髒資料）

`node next21-master-cleanse.js` → **PASS**
（50 筆模擬 合格率 44%→64%，例外佇列 22）

| 主檔 | 總筆數 | pass | fixable | duplicate | exception | 合格率(前) | 合格率(套用建議後) |
|---|---:|---:|---:|---:|---:|---:|---:|
| 供應商 | 25 | 10 | 6 | 2 | 7 | 40% | 64% |
| 客戶 | 25 | 12 | 4 | 2 | 7 | 48% | 64% |
| 合計 | 50 | 22 | 10 | 4 | 14 | 44% | 64% |

髒資料覆蓋：全形名稱/多空白/+886/分隔符電話/全形統編與電話/大寫 email（fixable）、
同名+電話重複（電話格式不同仍抓到）、統編檢查碼錯/長度錯、電話太短/含字、
缺名、缺 id、id 重複、同統編異名、同電話異名、同名異電話、email 錯、
被採購單引用的重複筆（升 high）、orphan 引用、折數超界、缺電話/缺統編 warning。
另驗：輸入快照不變（唯讀）、建議 from→to 可稽核、audit runId 確定性、
planApply 三種擋法、空主檔、未知 kind、報表含前後合格率。

## 回歸

`node next20-regression.js` → **PASS=29 FAIL=1**（exit 1）。
唯一 FAIL：E-registry 差集「有檔但未登錄：next21-reconcile.js, next21-ui-regression.js」——
該檔為並行施工的另一路 NEXT21 檔案，非本任務產出，未代為登錄/修改；
本模組已登錄、其餘 29 項（含 secret grep、python 16、四頁語法）全 PASS。
待該路登錄後重跑應回 30/30，推版前 PM 須確認。

## 待推檔（不推版，待 PM 統一推）

- `next21-master-cleanse.js`（新）
- `NEXT21-R2-CLEANSE-REPORT.md`（本檔，新）
- `MODULE-REGISTRY.md`（R0 登錄 +1 列；備份 `MODULE-REGISTRY.md.bak-next21` 不推）

建議 commit：`NEXT21 R2 master cleanse dry-run (normalize/dedupe/exception queue, 50-row sim 44%->64%)`
rollback：線上 ac45580（新檔未接線四頁，移除三檔即完全回滾，零資料影響）。

## 未完成誠實標

- 未接線 admin UI（淨化報表/例外佇列檢視分頁待 PM 另派）；未跑 Chrome 真點擊
  （本模組未進四頁，無 UI 可點）。
- 未對真主檔跑 dry-run（真供客資料未提供）；50 筆為模擬髒資料。
- 套用淨化（改真主檔）未施工：須備份驗證 + 軍師/Jesus 核准後另案 R2，
  本模組 planApply 只出計畫。
- 回歸 29/30，差並行檔案登錄（見上），非本模組問題但推版前須清。
