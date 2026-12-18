# QA 驗收報告 — 知識達文化圖書銷售系統 + 團隊儀表板

- 日期：2026-12-18（Asia/Taipei）
- 團隊：QQK（👹 NVIDIA Qwen4、🦸 AMD Qwen4、🦍 Kilo nemotron-3.5-lightning:free）+ 🦁 OP獅團，三多利 PM 統整
- 原則：只用 free 模型；每條發現經本地模擬/實測核對，誤報不照改；未推 GitHub（本報告與修復皆為本地版，GitHub 仍是舊版）
- 對象：`tw-book-pos/`（index/admin/shop/barcode_tw/catalog/pos/test_pos/books-knowder）+ `team-dashboard-v2/`（index/benchmark/bench.py）

## 總結

四路各驗收一塊，共修復真 bug 40+ 處（含 PM 整合修 admin 10 項），`test_pos.py` 由 7 增至 **16 tests 全 PASS**。最重的問題：結帳非原子、進貨驗收部分入庫、儀表板 ENGINE 掛 D 級回空模型、促銷/金額類錯誤（前輪已修）。未做真瀏覽器點擊/手機視覺測試（DOM stub + jsdom 點擊 + 靜態檢查），版面仍需實機確認。

| Agent | 負責範圍 | 派工實況 | KPI |
|---|---|---|---|
| 👹 NVIDIA Qwen4 | barcode_tw.py、pos.py、test_pos.py | qwen/qwen4-35b-a3b；首派 content 空（reasoning 吃滿 4096/8192），關 thinking 後三段成功 21.0/10.8/22.5s | 8/10 |
| 🦸 AMD Qwen4 | catalog.py、books-knowder.json、admin 倉管/報表/財務（只審） | Qwen4-35B-A3B；256 tokens 四段全空，4096+切小段共 11 次呼叫全覆蓋 | 8/10 |
| 🦍 Kilo lightning:free | index.html 櫃檯、shop.html 網路書店 | 免費清單確認後派工成功 104s，但報告 5 條誤報 4 條、真 bug 全漏 | QA 貢獻低（見下） |
| 🦁 OP獅團 | admin.html 後台、team-dashboard-v2 | 主力 glm-latest:free **429 兩次**，改 super-vl:free 小片段代打，7 段 6 段有 content、每段 38–133s | 審查約 4/10 |

## 👹 NVIDIA Qwen4 — 核心邏輯

已修（barcode_tw.py / pos.py / test_pos.py）：
- 高：結帳非原子（扣庫存後 sales 失敗、庫存已扣無紀錄）→ 同一交易 + rollback + payment 先驗證，附回歸測試。
- 高：折扣率無驗證（1.5→負總額、inf/nan/True 亂象）→ 限 0–1 有限數字。
- 高：同一 Cart 可重複結帳 → 成功後 clear。
- 中：daily_summary 無參數回全部歷史、UTC 日期使台北凌晨算前一天、萬用字元、無 sales 表 crash → 改台北當日 UTC 區間、嚴格日期驗證、無表回 0。
- 中：空車結帳寫 0 元銷售污染彙總 → raise。數量型別（1.5/True/"2"/0/負）→ 正整數驗證。
- 中：浮點金額（53.973、收據 792.0元、時間差 8 小時）→ Decimal 四捨五入、收據整數金額、台北時間。
- 低：條碼全形數字誤判、Unicode isdigit crash、非字串 crash、雜誌 addon 型別 → 正規化與型別驗證（addon 2 或 5 位）。
- 誤報剔除：row_factory 污染嚴重度誇大。979 台灣判斷維持 False（無證據有此群組）。
- 行為變更：Cart.add(qty<=0) 改 raise；daily_summary() 無參數改台北今天；折扣 0 不印折扣行。
- 驗證：16 tests OK、邊界模擬全過、demo/py_compile OK。扣分：首派未關 thinking 白耗約 141s。

## 🦸 AMD Qwen4 — 書目/倉管/報表

已修（catalog.py）：
- 高：add_product 同 barcode 再新增把庫存 10 蓋成 0 → stock=None 保留既有；雜誌同期同理。
- 中：lookup_openlibrary 作者恆空（巢狀 key 未解析）→ 解析並查作者頁；ISBN 格式驗證擋路徑注入。
- 中：負售價/負小數庫存/空條碼全接受 → 輸入驗證。低：adjust_stock NULL/小數/非原子 → 原子 UPDATE + 整數 delta。
- books-knowder.json 無需改：24 本 ISBN 檢查碼全過、無重複、封面 URL 24/24 HEAD 200（未驗圖片內容對應書名）。
- admin 發現（當時只審，後由 PM 整合修，見下）：CSV 錯位、receivePurchase 部分入庫、salesReturn NaN、payReceivable 超收、saleQty 未扣銷退、grossProfit 含稅、會計負數不平、aging 漏算等。
- AMD 約 17 條發現，核對後真 bug 約 11、誤報/設計約 6，必須逐條模擬不能照單全收。

## 🦍 Kilo lightning:free — 前台/網路書店

- Kilo 報告品質差：5 條中 4 條不成立（「index 無 JS 互動」為假、Catalog key 是既定共用設計、shop 無掃碼非缺陷、無 @media 但 grid 自動單欄），1 條部分成立。真 bug 全靠本地補驗抓到。
已修（index.html / shop.html）：
- 收據 receiptTotal 重複 id、雙總計 → 移除重複區塊（今早點擊測試列的小瑕疵已修）。
- 「元元」重複字；折扣手打 150% 結帳未夾限 → 夾 0–100%。
- shop 空訂單可成立（0 元）→ 擋下；加車超庫存靜默封頂 → 提示並擋；封面 src 未跳脫 → esc；表單驗證與 UI 必填不一致 → 對齊。
- 驗證：node --check 全過、DOM stub 全流程 PASS（掃碼入車 650、折扣夾限、庫存 10→9、shop 下單寫入、空單被擋）、24 封面保留。限制：無真瀏覽器/手機實測。

## 🦁 OP獅團 — 後台/儀表板（glm 429，改 super-vl）

已修（admin.html / team-dashboard-v2）：
- 儀表板 ENGINE 掛 D 級回空模型（AMD MiniCPM5-2B、NVIDIA inkling-2-mini 已淘汰、OP lightning 空）→ bench.py fastest_of 只算 content_has_code，重產 index/benchmark。新 ENGINE：AMD Qwen4 70.7、NVIDIA super-vl-120b 82.2、Kilo lightning 21.293s、OP nano-omni 69.9 tok/s。
- 進貨自動化草稿欄位 unitCost vs cost 不一致、無 date → 映射修正；供應商欄位 payRate 誤讀 discount → 修正成本。
- 財務科目：賒帳/行動支付全變現金 → 應收帳款/應收帳款-行動支付。
- 店員權限繞過：可經同步匯入覆蓋全部、匯出含密碼雜湊 → 同步/備份匯出入限管理員。
- 同步較新策略無 meta 時古老檔覆蓋 → 只補缺少；LINE 安全庫存 null 永不警示 → 預設 3；空備份可清空全部 → 擋；網路訂單 total 未跳脫、財務月份時區、null/日期/taxRate 防護、admin 內 shop 空訂單與 form 覆寫 id/total/status。
- 驗證：node --check、模擬、bench py_compile、index 內嵌與 benchmark 一致、失敗模型未洩漏。未做真瀏覽器點擊。

## PM 整合修（AMD 發現的 admin 10 項）

exportSalesCSV 千分位錯位、receivePurchase 原子化、salesReturn NaN/小數/上限、payReceivable 超收、receivableBalance 負值、monthlyReport saleQty 扣銷退、exportProductsCSV CSV 跳脫、receivableAging 無 balance/無效日期、grossProfit 拆稅扣銷退（成本仍用目前進價估算、無歷史成本，已註明畫面）、onAccountingRows 負數沖銷分錄借貸平衡。node 模擬 28/28 PASS，OP 修復未被覆蓋。

## 未修項目 / 已知限制

- 真瀏覽器點擊與手機視覺版面、列印：未實測，需 Jesus 實機點一輪（尤其收據區、shop 下單、後台新分頁）。
- 資料仍 localStorage 單機；雲端同步為同步檔非即時；LINE 正式發送需後端 token；電子發票本機字軌模擬未介接財政部；標籤條紋 CSS 模擬非真 EAN-13；權限本機控管可被開發者工具繞過、hashPw FNV 後備弱。
- 儀表板表格仍列回空模型為「成功」（code 欄 —），僅 ENGINE 排除；history.jsonl 舊 fastest 未改寫，下次 bench 會印 RANKING CHANGED。
- grossProfit 成本無歷史快照；salesReturn 上限以目前售價計（售價 0 只能退 0）；stocktake 未知條碼靜默跳過、盤差台帳 amount 0；安全庫存 0 建議量 0；進貨自動化重複點擊重複草稿；店員仍可改發票字軌/點數規則；onShopValidateForm 死碼未刪；979 判斷維持現行。
- 本地修復未推 GitHub，GitHub 版與本地不一致，推之前請 PM 再跑全專案測試。

## KPI

- 👹 NVIDIA Qwen4：8/10 — 命中原子性/折扣/重複結帳/日彙總主項；首派 thinking 吃滿浪費時間。
- 🦸 AMD Qwen4：8/10 — 庫存歸零、CSV、超收等先指出；256 tokens 全空需切段，約 1/3 誤報需核對。
- 🦍 Kilo lightning：QA 3/10 — 派工成功守 free，但誤報 4/5、真 bug 全漏；寫 UI 仍可用，驗收不可靠它單獨把關。
- 🦁 OP獅團：審查 4/10 — glm 429 全程不可用，super-vl 慢速小片段抓邊界防護，整合型 bug 全漏；主力限流時備援成本高。
- PM（三多利）：整合修 admin 10 項 + 統整報告；扣分：昨夜交付未先點擊測試就報驗證全過，今早才補 jsdom 點擊。
- 系統整體：核心邏輯與金額/庫存類高風險 bug 已清，剩主要風險是未實機驗證的版面與單機架構限制。
