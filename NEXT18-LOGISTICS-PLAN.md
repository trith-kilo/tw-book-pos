# NEXT18 圖書物流（Logistics）Plan（PM framing 草稿）

日期：2026-12-22。線上版 7f6a206，測試營運非正式上線。Jesus 授權全團出動、軍師先審。

## 目標
既有 tw-book-pos 新增完整物流模組：物流單 CRUD、揀貨打包、出貨扣庫存/退回入庫（防重複）、
查詢報表、列印出貨單/標籤、localStorage 持久化、手機版查狀態。

## 設計（沿用 NEXT16/17 模式）
- 新檔 `next-logistics.js`：IIFE 純邏輯 + UI mount，`module.exports` 供 node selftest（require.main 跑 assert）。
- admin.html 只加一行 `<script src="next-logistics.js">` + mount script；模組自注入「物流」tab（.page-tabs）與 panel，
  自綁 tab click（既有 tab handler 在 init 時綁定，新 tab 需自綁並切換 .tab-panel active）。
- mobile.html 加 script + 查詢區塊（依追蹤號/收件人查狀態，只讀）。
- 資料 key：`twBookPosShipmentsV1`（陣列）。Supabase 同步沿用既有整包機制，不改 RLS/後端；
  若既有 sync 只同步 catalog/sales，物流單先本機持久化，報告註明（不宣稱雲端同步）。
- 庫存：讀寫 `twBookPosCatalogV1`（barcode→{title,stock,...}），出貨扣、退回加。

## 資料模型 shipment
{id, source: order|preorder|transfer|return, sourceRef, recipient, phone, address,
 carrier: tcat|hct|post|cvs|pickup|other, trackingNo, freight, status,
 items:[{barcode,title,qty,picked}], history:[{status,at,note}],
 stockDeducted:bool, stockReturned:bool, createdAt, updatedAt, shippedAt, deliveredAt, dueDate}

## 狀態流
pending 待出貨 → packed 已打包 → shipped 已出貨 → transit 運送中 → delivered 已送達
分支：exception 異常（可回 transit/shipped）、returned 退回（入庫）。
規則：packed 需全部 items picked；shipped 需 packed 且扣庫存成功（庫存不足整單擋下、不部分扣）；
防重複：stockDeducted/stockReturned 旗標 + 狀態檢查，連點/重送不重扣。
刪除：僅 pending 可刪（已扣庫存不可刪，須走退回）。

## 報表
篩選 status/carrier/日期區間、搜尋 trackingNo/recipient/phone；今日待出貨（pending+packed）；
逾期未送達（shipped/transit 且 dueDate<今日 或出貨>3天未送達）；運費統計（依承運商/狀態加總）。

## 列印
window.open 列印版面：出貨單（收件人/地址/電話/承運商/追蹤號/書目/運費）+ 標籤；
條碼以 CSS 條紋模擬（同既有標籤方式），註明非真 EAN-13。

## 自測
node next-logistics.js selftest：狀態流合法/非法、揀貨未齊擋打包、庫存不足擋出貨、
防重複扣、退回入庫防重複、刪除限制、篩選/統計/逾期。
既有 python tests 不退步、node --check、grep 無 secret。

## 風險
- 多分頁競態無 CAS（既有 P1，本模組同級，不宣稱解決）。
- 真庫存未匯入，扣的是本機 catalog 數字（測試營運）。
- 承運商 API 未介接，追蹤號手填、狀態手動推進，不真送通知。

## 軍師孔明先審（2026-12-22 尖峰 qwen4-35b-a3b，18.0s，64/100）
P0：扣庫存非原子/旗標非唯一防線（改 shipmentId+action 冪等鍵+append-only 流水）、
狀態機須遷移表+守衛、returned/exception 定序與 freight 退否、localStorage 版本治理/跨分頁。
P1：逾期定義、freight 整數、軟刪除、標籤「非EAN勿掃描」。
（首次呼叫 reasoning 吃光 3000 tokens 回空，放大 8000 後成功。）

## PM 依軍師修 plan（採納可落地項）
- 明列 TRANSITIONS 遷移表，非法遷移拒絕並回 error；delivered/returned 終態禁改（returned 不可再入庫）。
- 冪等鍵：shipment.stockEvents=['deduct:<id>','return:<id>']，扣/入庫前查鍵；同步 append 既有
  twBookPosLedgerV1 流水（type shipment-out/shipment-return，ref=shipment id），旗標僅快取。
- 寫入順序：先驗證全部庫存足夠→一次寫 catalog+ledger+shipments（同 tick，失敗回滾記憶體副本）。
- freight 整數元（>=0），carrier 白名單；逾期=shipped/transit/exception 且 dueDate<台北今日
  或 shippedAt 距今>3 天且無 dueDate。
- 多分頁 CAS/原子交易：localStorage 本質限制，列已知 P1 不宣稱解決（同既有系統）。
