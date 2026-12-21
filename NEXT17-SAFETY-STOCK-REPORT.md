# NEXT17 安全庫存自動採購＋呆滯庫存分析報告（第5階）

日期：2026-12-21　狀態：待推版＋Chrome 回歸　模組：`next-safety-stock.js`

## 功能
- **補貨清單**：讀 `twBookPosCatalogV1`，庫存 ≤ 安全庫存（欄位 `safetyStock`，預設 3）列入；建議量＝補到安全庫存×倍數（預設 2，面板可調 1~5，無效回落 2）。負/異常庫存 clamp 0 並標記。
- **建草稿**：掃描預覽後人工確認才建 `pending` 待驗收採購單（`twBookPosPurchaseOrdersV1`＋warehouse bundle `purchases` 鏡像），供應商待指定；**不真送、不入庫、不動庫存**。同日（Asia/Taipei）＋同清單雜湊（含成本）冪等，防連點/重複；既有進貨單損壞擋建單。
- **呆滯分析**：讀 `twBookPosSalesV1` 各書最後銷售日，>90 天未售或無銷售紀錄且庫存 >0 列清單，占用金額＝庫存×（cost，缺則 price，再缺標未估），純本機計算。
- 後台尾部面板「安全庫存自動採購＋呆滯庫存分析」（同 NEXT16 模式，`safetyStockPanel`）。

## 蜂巢流程
- 軍師孔明 qwen4-35b-a3b plan（尖峰；首呼 reasoning 吃光 256 token 回空，放大 max_tokens 重呼取得）：唯讀確認、草稿不寫主檔、負庫存 clamp、冪等、台北日曆日、占用回落。
- QQ團 dpsV4.1 F 交叉審（credit 0）：採納雜湊含成本；其餘（DB 唯一索引/交易原子/獨立冪等表）屬 localStorage 架構限制，列殘餘。
- PM 施工；軍師複審 80/100（與 Realtime 修復合併，扣分在單機驗證）。

## 驗證
- `node next-safety-stock.js` selftest PASS：低於/等於安全列入、補到×2、預設安全 3、負庫存標記、倍數回落/×1、空清單擋、損壞擋、同日冪等、隔日可建、bundle 鏡像、呆滯 142 天占用 800、無銷售占用 600、台北日期。
- fake DOM 面板點擊 PASS（掃描→建議補 5→呆滯 1 項→建 pending 草稿→未真送未入庫訊息），fetch=0。本機無 jsdom，以 fake DOM 代替並誠實標。
- 回歸：next-realtime-status ALL PASS (10)、next-invoice-import／next-marketing-schedule selftest PASS、python 16 tests OK、admin inline 35 bad=0、secret 掃描乾淨。

## 殘餘/未驗證
- 真 Chrome 面板點擊（推版後回歸）；真庫存未匯入前清單以現有預設庫存計。
- localStorage 無 CAS/DB 唯一索引：雙裝置同寫可能互蓋或重複草稿（已知 P1）。
- 新上架書無 grace 期，無銷售即列呆滯（catalog 無上架日期欄位）；cost/price 皆缺標未估。
- 供應商分組/真送未做（草稿待人工指定供應商，走既有進貨流程驗收）。
