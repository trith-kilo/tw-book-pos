# 知識達文化圖書銷售系統

參考 Colophon（Python POS、SQLite）流程，團隊自寫台灣版，未複製其程式碼。

## 條碼規則

- 書：978 開頭，台灣註冊群組 957 / 986 / 626；979 亦為書
- 雜誌：977 開頭（ISSN 前 7 碼 + 變體碼），期數靠 2 位附加碼，如 `9770317847001` + `12`
- 一般商品：471 為台灣 GS1 前綴
- 全部 EAN-13 檢查碼驗證，掃錯擋下；ISBN-10 自動轉 ISBN-13

## 用法

```bash
python3 barcode_tw.py   # 條碼解析 demo
python3 catalog.py      # 商品/雜誌建檔 demo
python3 pos.py          # 銷售打單 demo：購物車、9 折結帳、收據、每日彙總
python3 -m unittest test_pos -v   # 測試
```

程式使用：

```python
from pos import Cart, POS
pos = POS("bookstore.db")
pos.add_product("9789572899007", "書名", 350, stock=5)
pos.add_magazine_issue("9770317847001", "12", "雜誌名", 180, stock=10)
cart = Cart(); cart.add("9789572899007")
sale = pos.checkout(cart, discount_rate=0.1, payment="cash")
print(POS.receipt_text(sale))
print(POS.daily_summary(pos))
```

結帳先檢查全部庫存，庫存不足不扣任何一項；銷售記錄存 SQLite `sales` 表。

## 分工

- `barcode_tw.py` 條碼解析：NVIDIA Qwen4-35B（inkling-2-mini 回空，依規則改用同組第二快）
- `catalog.py` 書目查詢/資料：AMD Qwen3.8-Flash-Next
- `pos.py` 銷售打單：Kilo nemotron-3.5-lightning:free
- `test_pos.py` 整合測試與驗證：三多利 PM

## 櫃檯介面 index.html
現代風格單檔介面，點開直接出畫面、不用 server。條碼輸入辨識 978台灣書/977雜誌+期數/471商品、檢查碼錯誤提示、示範商品點選加入購物車、數量增減、折扣%、付款方式、結帳繁中收據可列印、庫存扣減、今日銷售彙總。響應式手機不跑版。作者：Kilo nemotron-3.5-lightning:free，三多利 PM 驗證。

櫃檯介面修復版：掃到未建檔的合法條碼會跳出快速建檔（名稱、售價、庫存），建檔與庫存存在瀏覽器 localStorage；雜誌可用 `977... + 12` 形式輸入期數；結帳會扣庫存，每日彙總依台北日期重置、一次結帳計一筆。

## 後台介面 admin.html
現代風格單檔後台，點開直接出畫面。儀表板（今日銷售額/筆數、商品數、低庫存警示）、商品管理（搜尋、新增/編輯/刪除、條碼類型 978書/977雜誌/471商品）、進貨入庫、銷售紀錄清單、每日報表彙總、商品/銷售 CSV 匯出。與櫃檯 index.html 共用 localStorage：`twBookPosCatalogV1`（商品）、`twBookPosDailyV1`（每日彙總）、`twBookPosSalesV1`（銷售紀錄，櫃檯結帳時寫入）。同一瀏覽器開啟兩頁即共用資料。作者：Kilo nemotron-3.5-lightning:free，三多利 PM 驗證。

## 知識達文化圖書（預設商品）

櫃檯 `index.html` 與後台 `admin.html` 已預先建檔知識達文化 24 本圖書（來源：博客來出版社專區 pubid=knowder），書目明細見 `books-knowder.json`（書名、ISBN-13、定價、博客來優惠價/折扣、作者、出版日期）。

- 24 本 ISBN 全數查證（博客來/三民/華通等書店頁面），無待補；檢查碼驗證通過。
- 建檔售價用**定價**（博客來優惠價為 95 折、一本 9 折，定價 = 優惠價 ÷ 折扣）。
- 庫存預設每本 10，非實際庫存，請在後台進貨/編輯調整。
- 合併邏輯安全：預設商品先載入，瀏覽器 localStorage `twBookPosCatalogV1` 已建檔資料同條碼時覆蓋預設（售價/庫存以使用者資料為準），不會被預設洗掉；新書會自動出現在既有使用者的清單。注意：刪除預設商品後重新整理會再出現（既有 demo 商品相同行為）。
- 封面圖：24 本全數補齊，來源 ec.ibrain.com.tw 知識達文化書系頁（AdminSeries 行政書系、Real_Estate 地王系列、Civil_TrustLaw、LandRegulations），2026-12-17 逐一驗證 HTTP 200；`books-knowder.json` 每本含 `cover` 與 `cover_source`。櫃檯商品卡顯示封面、後台商品清單顯示縮圖，載入失敗顯示書名佔位不破版。

封面圖已下載縮圖（寬240px JPEG）以 base64 內嵌於 index.html/admin.html，不依賴外部圖片；原始 URL 來源保留於 books-knowder.json。舊本機資料缺封面或外部URL封面會自動補內嵌封面，不覆蓋售價庫存。

## 倉管功能（2026-12-17，作者：三多利）

規格見 `WAREHOUSE-SPEC.md`。後台 `admin.html` 新增分頁：供應商、進貨單
（建單不加庫存、驗收才入庫、成本 = 定價 × 進貨折數）、退貨（退回供應商/
瑕疵品扣庫存、銷貨退回加回庫存）、盤點（實盤差異調整）、異動台帳
（進/銷/退/盤點全紀錄）、客戶（批發折扣、應收帳款與收款）、報表
（進銷存月報、暢銷排行、庫存金額）。商品新增成本/安全庫存/倉位欄位，
低庫存依安全庫存提醒；儀表板加庫存金額與應收總額；銷售紀錄可逐筆列印銷貨單。

前台 `index.html` 結帳可選客戶（自動帶批發折扣），新增賒帳付款；
選客戶以賒帳/信用卡結帳自動產生應收帳款，結帳逐項寫異動台帳。

新增 localStorage key（twBookPos 前綴，舊資料相容不覆蓋）：
`twBookPosSuppliersV1`、`twBookPosPurchaseOrdersV1`、`twBookPosSupplierReturnsV1`、
`twBookPosLedgerV1`、`twBookPosStocktakesV1`、`twBookPosCustomersV1`、
`twBookPosReceivablesV1`、`twBookPosSalesReturnsV1`。
