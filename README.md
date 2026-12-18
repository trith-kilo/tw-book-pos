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

## 新增書籍/雜誌（2026-12-18，作者：三多利）

規格長腳本見 `ADD-BOOK-MAGAZINE-SPEC.md`。後台 `admin.html` 新增「新增書籍/雜誌」分頁：

- 新增書籍：ISBN 自動判斷台灣書（978-957/986/626）、檢查碼驗證、ISBN-10 自動轉 13；
  書名、作者、出版社、分類/書系、定價、售價（未填帶定價）、成本、庫存、安全庫存、倉位；
  封面上傳縮圖（寬 240px JPEG）base64 內嵌，或填圖片 URL（上傳優先）。
- 新增雜誌：977 條碼＋2 位期數附加碼分期建檔（key 如 `9770317847001+12`，與 `+01` 分開），
  刊名、期數、出版年月、定價/售價/成本、庫存、安全庫存、倉位、封面。
- 批次新增：多行貼上，一行一筆，支援只有 ISBN、`ISBN,書名,售價,庫存`、
  `977...+期數,刊名,售價,庫存`；逐行驗證，失敗不中斷整批並列出原因。
- 重複條碼擋下不覆蓋，提示並可一鍵跳到商品管理編輯既有；初始庫存寫入異動台帳。
- 前台 `index.html` 掃新書直接銷售；雜誌輸入條碼+期數辨識該期，只輸入主碼會提示已建檔期數；
  後台在另一分頁建檔後前台自動同步（storage 事件），商品卡顯示作者/出版社/分類/出版年月。
- 資料仍存共用 `twBookPosCatalogV1`，新欄位為附加欄位，舊資料相容；24 張內嵌封面保留。

## 全功能版（2026-12-18，QQK 分工）

規格長腳本見 `FULL-FEATURES-SPEC.md`。分工：FF_A 營運/銷售邏輯（統編驗證、發票流水號、
會員點數、促銷、客訂狀態、權限）👹 NVIDIA Qwen4；FF_B 倉管/報表邏輯（備份還原驗證、
調撥、採購建議、毛利、客戶排行、應收帳齡、標籤）🦸 AMD Qwen4；FF_UI 介面 HTML
🦍 Kilo nemotron-3.5-lightning:free；三多利 PM 整合與驗證。

- 營運：資料備份匯出/匯入還原（全部 twBookPos key）、掃描槍連續掃碼模式、
  電子發票字軌流水號與統一編號檢查碼（本機模擬，未介接財政部）、
  使用者權限（管理員密碼雜湊、店員看不到成本與刪除、不可還原）。
- 銷售：會員管理與點數累點/折抵、促銷（滿額折扣、買二送一自動套用）、
  預訂/客訂書（建單、到貨待通知、取書結帳自動標記）。
- 倉管進階：多倉庫/分店調撥（扣加各倉庫存、總量不變、寫台帳）、
  條碼標籤列印（條紋為模擬圖形）、低庫存採購建議清單。
- 報表：毛利分析、客戶銷售排行、應收帳齡（後台報表分頁）。
- 新增 key：Members/Promos/Preorders/Warehouses/Transfers/Settings/Invoices V1，
  舊資料相容，24 張內嵌封面與新增書籍/雜誌功能保留。

## 夜間新增（2026-12-18）
- 後台新增分頁：雲端同步（同步檔）、LINE通知（Messaging API payload，LINE Notify 已停服）、網路訂單、進貨自動化、財務串接（會計 CSV/月結）。
- 新增 shop.html 網路書店前台（24 本、封面、購物車、下單，訂單存 localStorage）。
- 詳見 OVERNIGHT-LOG.md（含誠實限制與作者分工）。

## 下一階段（2026-12-18，NEXT-PHASE-SPEC.md）
1. 真後端：Supabase 專案 knowder-pos 已建（表 tw_book_pos_sync、RLS 僅登入者）。admin/index/shop/mobile 右下角「☁️ 雲端同步」面板預設填入 Project URL + publishable key（可改），Supabase Auth email/password 登入、session 保存、登出、未登入擋同步、上傳下載帶 apikey + Bearer access_token（supabase-sync.js，QQK+🐧QQ團分工見檔頭；next-backend.js 同步更新）。誠實限制：店用帳號待建，未登入不能同步；publishable key 為前端公開 key，secret/service_role 絕不入前端。
2. AI 客服與推薦：本機規則版（next-ai.js，🦁 OP獅團 glm 429 改 super-vl 代打），後台與 shop.html 客服小工具，不需 key、非真 LLM。
3. 手機版 mobile.html：掃碼盤點/行動收銀/查庫存（next-mobile.js，🐧 QQ團 hy4flash-free），相機掃碼需瀏覽器支援。
4. 實際資料匯入：templates/ 三份 CSV 範本，後台預覽驗證後匯入庫存/供應商/客戶（next-import.js，🐧 QQ團）。
