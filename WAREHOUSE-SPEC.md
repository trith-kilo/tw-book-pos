# 知識達文化圖書銷售系統 — 倉管規格（WAREHOUSE-SPEC）

作者：三多利（PM 自行實作，未派 Kilo；只用免費原則不涉及付費模型）
日期：2026-12-17

## 目標
在既有櫃檯 `index.html` 與後台 `admin.html` 上補齊倉管：進貨、供應商、退貨、
庫存異動台帳、盤點、安全庫存、倉位、客戶/應收、銷貨退回、銷貨單列印、報表。
封面內嵌圖（base64）保留；舊 localStorage 資料相容、不覆蓋使用者售價/庫存。

## 資料結構（localStorage，twBookPos 前綴）
既有：
- `twBookPosCatalogV1` 商品 {條碼:{id,title,price,stock,type,cover,
  location?,safetyStock?,cost?}}（新增欄位皆 optional，舊資料自動補預設）
- `twBookPosDailyV1` 每日彙總 {date,count,total}
- `twBookPosSalesV1` 銷售紀錄 [{id?,date,time,items:[{barcode,title,qty,price,subtotal}],
  total,payment,customerId?,customerName?}]

新增：
- `twBookPosSuppliersV1` [{id,name,contact,phone,email,payRate,note}]
  payRate = 進貨折數（70 表示定價 7 折進貨）
- `twBookPosPurchaseOrdersV1` [{id,date,supplierId,supplierName,
  status:'pending'|'received',items:[{barcode,title,qty,cost}],total,receivedAt?}]
  建立時不加庫存；「驗收」才加庫存並寫台帳，驗收後不可重複驗收。
- `twBookPosSupplierReturnsV1` [{id,date,supplierId,supplierName,barcode,title,
  qty,kind:'return'|'defective',note}] 建立即扣庫存（庫存不足擋下）並寫台帳。
- `twBookPosLedgerV1` 庫存異動台帳 [{id,time,date,type,barcode,title,qty,
  before,after,amount,ref,note}]
  type: inbound 進貨 / sale 銷售 / supplierReturn 退供應商 /
  salesReturn 銷貨退回 / stocktake 盤點 / adjust 手動調整；qty 為增減量（帶正負）。
- `twBookPosStocktakesV1` [{id,date,items:[{barcode,title,system,actual,diff}],note}]
  盤點儲存即依差異調整庫存並逐項寫台帳。
- `twBookPosCustomersV1` [{id,name,contact,level,discountRate,note}]
  discountRate = 批發折扣 %（10 表示 9 折）；level 為等級文字。
- `twBookPosReceivablesV1` [{id,date,customerId,customerName,amount,paid,
  balance,ref,note}] 櫃檯選客戶+信用卡/賒帳結帳自動產生；後台可登記收款。
- `twBookPosSalesReturnsV1` [{id,date,barcode,title,qty,amount,customerName,reason}]
  建立即加回庫存並寫台帳。

## 模組（admin.html 後台分頁）
1. 儀表板：今日銷售、商品數、低庫存（stock ≤ safetyStock，預設 3）、庫存金額、應收總額。
2. 商品管理：封面、條碼、名稱、類型、售價、成本、庫存、安全庫存、倉位、操作；
   表單含成本/安全庫存/倉位。
3. 供應商：新增/編輯/刪除、聯絡人、電話、Email、進貨折數。
4. 進貨單：選供應商+商品+數量，成本自動 = 定價 × 折數/100（可改），
   明細暫存清單、建單（pending）、驗收加庫存、單據清單與狀態。
   既有「進貨入庫」快速入庫保留，亦寫台帳。
5. 退貨：退回供應商/瑕疵品，扣庫存、寫台帳、退貨清單。
6. 盤點：逐商品輸入實盤（預填系統庫存），儲存後差異調整+台帳+盤點紀錄。
7. 異動台帳：依時間列出全部異動，可搜尋條碼/類型。
8. 客戶：客戶管理、批發折扣、應收帳款清單與收款登記。
9. 銷售紀錄：既有每日彙總 + 逐筆銷貨單列印（print 版面：店名、客戶、明細、總計）。
10. 銷貨退回：選商品+數量+金額，加回庫存、寫台帳、退回清單（置於客戶/銷售區）。
11. 報表：選月份，進銷存月報（進貨量/額、銷售量/額、退貨量、期末庫存金額）、
    暢銷排行（依銷售明細數量，扣銷貨退回）、庫存金額（Σ 庫存×成本，成本缺值用售價並註明）。

## 前台 index.html 最小修改
- 結帳區新增客戶下拉（讀 twBookPosCustomersV1），選客戶自動帶批發折扣。
- 結帳扣庫存時逐項寫台帳（type=sale）；銷售紀錄帶 id 與客戶。
- 付款方式新增「賒帳」；選客戶且付款為賒帳/信用卡時產生應收帳款。

## 驗證
JS node --check；模擬：進貨建單不加庫存→驗收加庫存、退供應商扣庫存、
盤點差異調整、銷貨退回加庫存、台帳紀錄齊全、月報/排行/庫存金額數字正確；
python3 test_pos.py PASS；grep 無 key。
