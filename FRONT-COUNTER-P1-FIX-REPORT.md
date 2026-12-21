# 前台櫃檯 P1-1＋P1-2 修復報告（2026-12-21）

流程（蜂巢）：軍師孔明 plan → 🐧 QQ dps 審查 → 👹 NVIDIA nano-omni 交叉審 → PM 施工 → 軍師複審＋QQ 驗 → PM 實測審收。
對象：本機 `index.html`（備份 `index.html.bak-p1fix`）。未推 GitHub（線上仍 8e9a819）、未改正式資料、未真送；jsdom 隔離模擬 fetch=0。

## 結論：PASS（模組/DOM 層；真 Chrome 回歸待推版後）

P1-1、P1-2 皆已修並實測通過。軍師複審 78/100、QQ 驗 PASS。

## 1. 軍師孔明 plan（百鍊 qwen4-35b-a3b 週一尖峰；首呼 reasoning 吃滿 2048 token 回空，enable_thinking:false 重試 9.5s 成功）

- 採納：9 key 全量備份/回滾粒度、不足提示含書名+剩餘、失敗提示文案、驗收判準 A–D、save 改 throw 須隔離呼叫端（否決條件二）。
- **未採納（附實測證據）**：
  - 「有效庫存取 min(記憶體, local)」：實測擋單後記憶體同步為 3、他頁補貨 local=5，min 仍擋下合法結帳（誤擋）。改以 localStorage 最新值為準、無紀錄才用記憶體，理由已寫入程式碼註解。
  - 「rollback 須 clearTimeout(autosyncTimer)」：計時器在 autosync 模組內部未暴露；且結帳與 rollback 皆同步執行、debounce 3 秒，push 觸發時讀的是回滾後狀態，上傳回滾結果正是所需行為，不需中斷。
- 複審 78/100，殘餘風險 R1–R6 PM 核實：R1「FF rollback 未實測」不成立（FF=全功能整合層非 Firefox；ffAfterCheckout 寫入的 Members/Settings/Invoices 在注入失敗測試中確實被 rollback，invoices 回 null 有斷言）；R2 同上理由不成立；R3 多分頁 read-modify-write 非原子屬實（localStorage 無 CAS，列殘餘）；R4 jsdom≠真瀏覽器屬實（列未驗證）；R5 min 否決理由已入程式碼註解；R6 收據後移為同步寫入、無可感知延遲。

## 2. 施工派團

- 🐧 **QQ dps**（deepseek-v4.1-flash，3.90s，credit=0，256 token 截斷）：抓到 localStorage 讀取損壞/NaN 靜默放行（採納：stock 須 finite≥0 才採信、損壞 catalog 視為空、ledger/recv/sales 損壞改 throw 觸發 rollback）；「local 無此項視為下架擋單」未採（catalog key 首次不存在時全靠預設書目，擋單會讓首賣全滅；刪預設書本來就會在重整後復活，維持既有語意，列殘餘）；「同步競態」不成立（performCheckout 全同步、JS 單執行緒）。
- 👹 **NVIDIA nano-omni**（41.6s，max_tokens 4096）：多為誤讀 plan（稱未做 min 雙源、未還原記憶體庫存、無提示，皆為 plan 已含事項）；採納一點：rollback 本身也可能失敗 → 已加 rollbackFailed 旗標，失敗時提示「部分還原失敗，請到後台核對庫存與銷售紀錄」。
- PM 施工（diff 164 行增刪）：
  - P1-1：結帳開始重讀 `twBookPosCatalogV1` 合併最新目錄，逐項重驗有效庫存，不足整單擋下、提示《書名》剩餘 N 本、購物車保留、不扣任何庫存；購物車商品已不存在亦擋下（順修 P1-3 靜默 continue 的結帳面）。
  - P1-2：寫入前備份 9 key（Ledger/Receivables/Members/Settings/Invoices/Preorders/Catalog/Daily/Sales）舊值＋記憶體庫存＋`__lastSale`；`saveCatalog/updateDailySummary/appendSaleToHistory` 加 throwOnError 參數（quick-add 等舊呼叫端不變）；FF 整合層 save 改 throw（僅 ffAfterCheckout 使用）、客訂標記 save 移出吞例外 catch；ledger/recv 寫入移除靜默 catch；任一失敗 rollback 全部 key（舊值 null 用 removeItem）＋還原記憶體庫存＋明確提示＋購物車保留；收據 DOM 移到全部寫入成功後才顯示，成功提示「結帳完成」。
  - 倉管 bundle key `twBookPosWarehouseBundleV1` 不在前台結帳寫入範圍，未觸碰；session/token 不寫入同步資料（9 key 皆業務資料）。

## 3. PM 實測數字

- inline JS 11 段 node 語法檢查 bad=0；python3 test_pos.py 16 tests OK。
- jsdom DOM 模擬 23/23 PASS（fetch 陷阱計數全程 0）：
  - (a) 正常：2 本九折 total 1,170、sales=1、daily count=1 total=1,170、庫存 10→8、ledger qty=-2 after=8 對帳一致、收據顯示、狀態「結帳完成」。
  - (b) 庫存改小：加車 5 本後 localStorage 庫存改 3 → 整單擋下、提示含書名與剩餘 3、無銷售紀錄、庫存維持 3 未扣、收據不顯示；補貨回 5 後同一購物車結帳成功 total 3,250（證明購物車保留）。
  - (c) 寫入失敗注入（Storage.prototype.setItem throw）：注入點 Daily（中段）、Sales（最後）、Ledger（第一個）三種皆完整 rollback——sales 回到舊紀錄、ledger/catalog/daily/invoices 回 null、失敗提示出現、收據不顯示；重試結帳成功、庫存 10→8（證明記憶體庫存已還原、購物車保留）。
  - (d) 連點：第二次點擊被空車擋下，sales 維持 1、庫存維持 8。
- grep secret：無真 secret/webhook（僅既有 sb_secret_ 拒填守門與註解字串）。
- QQ 驗收 PASS（2.31s，credit=0）；軍師複審 78/100。

## 4. 評分

- 軍師孔明 8/10：plan 與否決條件到位；min 與 clearTimeout 兩點經實測/架構核實未採，複審有誤讀（FF）。
- 🐧 QQ dps 8.5/10：NaN/損壞資料抓得準；下架擋單建議未採、競態判斷有誤、回覆截斷。
- 👹 NVIDIA nano-omni 5.5/10：多數誤讀 plan；rollback 失敗提示一點有價值。
- PM 自評 7.5/10：施工與三注入點實測完整；扣分：無真 Chrome 點擊、會員點數/客訂取貨的 rollback 未專門注入驗證（key 已涵蓋、ff 寫入有被 rollback 斷言）、多分頁同時結帳的 CAS 問題未解。

## 5. 殘餘限制 / 未驗證項

真 Chrome 點擊與手機真機（推 GitHub 後 Pages 回歸）、多分頁同時結帳 read-modify-write 競態（localStorage 無 CAS，需後端交易才根治）、catalog 刪書語意維持既有（重整復活）、Members/Settings 等 FF 資料損壞時 load() 仍以預設值覆寫（未納入本次）、P1-3 其餘（saleId 同毫秒碰撞、ledger amount 取整口徑）未修。線上版仍 8e9a819，本修復未推；回滾方式：還原 index.html.bak-p1fix。
