# 全功能長腳本規格 FULL-FEATURES-SPEC

知識達文化圖書銷售系統。分工（Jesus 指示派 QQK）：FF_A 營運/銷售邏輯 👹 NVIDIA Qwen4；FF_B 倉管/報表邏輯 🦸 AMD Qwen4；FF_UI 介面 🦍 Kilo nemotron-3.5-lightning:free；三多利 PM 整合膠水層、結帳修補與驗證（修 Kilo UI name->id、報表按鈕 id）。
原則：舊 localStorage 資料相容不覆蓋、24 張內嵌封面保留、新增書籍/雜誌與倉管功能不動其核心邏輯，
新功能以附加模組（FF core + UI 注入 + 結帳最小修補）疊加。只用免費，未用任何付費服務。

## 資料 key（新增，皆 twBookPos 前綴）

| key | 內容 |
|---|---|
| twBookPosMembersV1 | 會員 [{id,name,phone,points,createdAt}] |
| twBookPosPromosV1 | 促銷 [{id,name,type:'threshold'\|'b2g1',threshold,off,barcode,active}] |
| twBookPosPreordersV1 | 客訂 [{id,customer,phone,barcode,title,qty,price,status:'ordered'\|'arrived'\|'picked'\|'cancelled',date,arrivedDate,note}] |
| twBookPosWarehousesV1 | 倉庫 [{id,name}]，預設「總倉」；各倉庫存存商品 `stockByWh:{whId:qty}`，商品 `stock` 為總量 |
| twBookPosTransfersV1 | 調撥單 [{id,date,fromId,toId,barcode,title,qty,note}] |
| twBookPosSettingsV1 | {adminPasswordHash, pointsPerDollar, pointValue, invoicePrefix, invoiceNext} |
| twBookPosInvoicesV1 | 發票紀錄 [{id,saleId,date,invoiceNo,taxId,total}] |
| twBookPosRoleV1（sessionStorage） | 目前角色 admin/staff，本機工作階段 |

既有 key 全部保留：Catalog/Daily/Sales/Suppliers/PurchaseOrders/SupplierReturns/
Ledger/Stocktakes/Customers/Receivables/SalesReturns V1。

## 營運

1. 資料備份/還原（後台「系統」分頁）
   - 匯出：收集全部 twBookPos* key（含封面 base64）成 JSON 檔下載，含版本與匯出時間。
   - 匯入：選 JSON 檔，先驗證格式（app 標記與 data 物件），確認後覆蓋寫入並重新整理。
   - 還原前不自動備份，使用者自行先匯出（介面提醒）。
2. 條碼掃描槍連續掃碼（前台）
   - 「掃描槍模式」開關：開啟後條碼輸入框自動聚焦、失焦自動拉回（點其他欄位除外需暫停時關閉）、
     掃碼送出 Enter 自動加入購物車並清空、結帳後自動聚焦回輸入框。
   - 既有 Enter 加入行為保留。
3. 電子發票欄位與統一編號（前台結帳 + 後台紀錄）
   - 結帳可填買受人統一編號（8 碼，含檢查碼驗證，錯誤擋結帳）、載具/備註欄。
   - 發票號碼依設定字軌+流水號自動產生（本機模擬，非財政部電子發票平台介接），寫入銷售紀錄與發票紀錄，收據顯示。
   - 後台「系統」可設字軌與起始號；銷售紀錄銷貨單含發票號碼/統編。
4. 使用者權限（後台）
   - 管理員密碼本機設定（SHA-256 雜湊存 localStorage，非明文）；未設密碼時預設管理員。
   - 店員模式：看不到成本欄與成本輸入、刪除按鈕隱藏且程式擋下、系統分頁的密碼/還原功能鎖定。
   - 切換管理員需輸入密碼；角色存 sessionStorage，關分頁失效。

## 銷售

5. 會員管理與點數
   - 後台「會員/促銷」分頁：會員新增/編輯/刪除（姓名、電話、點數），點數規則設定（每 N 元 1 點、1 點折 M 元，預設 100 元 1 點、1 點 1 元）。
   - 前台結帳選會員：顯示點數、可輸入折抵點數（不超過點數與應付金額）、結帳後扣折抵點、依實付金額累點，收據與銷售紀錄留痕。
6. 促銷活動
   - 滿額折扣：滿 threshold 折 off 元；買二送一：指定條碼（或全部商品）每 3 件折 1 件最低價。
   - 後台設定啟用/停用；前台購物車自動套用並顯示促銷折抵，結帳金額與紀錄一致。
   - 套用順序：小計 → 折扣% → 促銷折抵 → 點數折抵，總計不小於 0。
7. 預訂/客訂書
   - 後台「客訂」分頁：建單（客戶、電話、條碼/書名、數量、售價）、狀態 ordered→arrived（到貨通知標記，顯示待通知清單）→picked/cancelled。
   - 前台結帳區可選已到貨客訂，一鍵加入購物車，結帳完成自動標記已取書。

## 倉管進階

8. 多倉庫/分店調撥（後台「倉庫/調撥」分頁）
   - 倉庫清單新增/刪除（總倉不可刪）；商品各倉庫存 stockByWh，未分配量視為總倉。
   - 調撥單：選商品、來源倉、目的倉、數量；來源不足擋下；成功扣來源加目的、總庫存不變、寫異動台帳（type transfer）。
9. 條碼標籤列印（後台「標籤/採購」分頁）
   - 選商品與張數，產生標籤 print 版面：書名、售價、條碼文字與條紋圖形（CSS 條紋模擬，非真 EAN-13 編碼圖，誠實標示）。
10. 庫存預警採購建議（同分頁）
    - 庫存 ≤ 安全庫存清單，建議訂購量 = max(安全庫存×2 − 庫存, 安全庫存)，可一鍵複製清單文字。

## 報表（後台「報表」分頁新增區塊）

11. 毛利分析：依月份銷售收入 − 成本（商品成本，未填成本以售價計毛利 0 並註記），毛利率。
12. 客戶銷售排行：依客戶（批發客戶/會員/一般）彙總金額與筆數排序。
13. 應收帳齡：未收應收依天數分 0-30/31-60/61-90/90+ 天金額與筆數。

## 誠實限制

- 全部資料在瀏覽器 localStorage，單機單瀏覽器；備份檔需自行保管，換機靠匯出/匯入。
- 電子發票為本機字軌流水號模擬，未介接財政部平台、無載具歸戶與上傳。
- 條碼標籤條紋為 CSS 模擬圖形，掃描槍可能掃不出，條碼文字可手 key；真 EAN-13 圖形未實作。
- 權限為本機介面控管，懂開發者工具者可繞過，不等於伺服器權限。
- 多倉庫存與前台銷售總庫存連動：前台扣總量，各倉分配需調撥/盤點維護，可能出現未分配量（視為總倉）。

## 驗證

JS node --check（兩頁抽出 script）、node 模擬 FF core：備份還原、掃碼加入（handleBarcode 邏輯等價模擬）、
會員累點折抵、促銷套用（滿額/買二送一）、客訂到貨取書、調撥扣加、採購建議、毛利數字、
權限擋店員（成本/刪除）、統編檢查碼、發票流水號；python3 test_pos.py PASS；grep 無 key；
24 張 data:image 封面保留；既有分頁與新增書籍/雜誌功能不回退。
