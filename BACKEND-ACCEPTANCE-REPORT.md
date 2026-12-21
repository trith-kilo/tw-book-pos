# 後台功能驗收報告（2026-12-21，第 2 階）

流程：軍師孔明 plan → 🦍 Kilo 主驗版面分頁 → 🐧 QQ dps 交叉驗倉管邏輯 → PM jsdom 實測審收。禁同模型自審。
對象：`admin.html` 現版（16749 行，線上 commit 37255bf）。本階只驗收未改碼、未推 GitHub、未碰真資料（jsdom 隔離、fetch 陷阱 = 0）。

## 結論：CONDITIONAL PASS（測試營運可收）

後台 23 分頁全可點且中文有內容、倉管進銷存核心演練 44/44、NEXT16 兩面板接上、浮動堆疊 Chrome 已 PASS。無單機正常操作可觸發的 P0；P1 為多分頁競態與銷退不綁原單等已知殘餘，正式營運前應處理。

## 1. 軍師孔明 plan（百鍊 qwen4-35b-a3b 尖峰，首呼 256 token 回空、2048 重試 17.5s 成功）

分工：Kilo 17 分頁版面/切換/空狀態/NEXT16 排版；QQ 採購→入庫→庫存→銷售→退貨→盤點→流水勾稽、多倉調撥、報表同源；PM jsdom DOM/事件/localStorage/匯入解析/console。
P0 判準：白屏/JS 中斷、庫存≠期初＋入－銷＋退、資料遺失覆寫、匯入崩潰、流水漏記。P1：跨頁不同步、重複入帳/扣帳、權限錯置。已知限制（真庫存未匯、電子發票未介接、標籤 CSS、權限本機、NEXT16 不真送不入庫）列待介接不計缺陷。PM 採納；截圖證據以 Chrome 回歸（第 1 階）＋jsdom 數字代替，本輪未逐頁截圖，列未驗證。

## 2. 🦍 Kilo 主驗（nemotron-3.5-super-vl:free，204s，唯讀）

結論 7 項全 PASS，PM 逐項核實採納，補一處漏看：

| 項目 | Kilo | PM 核實 |
|---|---|---|
| 17 分頁存在中文 | PASS（靜態 :398-409、JS 注入 :1955-1959） | 採納並修正總數：jsdom 實測 **23 分頁**（另 oversync 雲端同步/overline LINE通知/shoporders 網路訂單/autopurchase 進貨自動化/accounting 財務串接/nextphase 後端/AI/匯入，Kilo 漏列），23/23 點擊後 active 面板內容非空 |
| 17 tab-panel 中文 | PASS（靜態 :413-741、注入 :2052-2056） | 採納，jsdom panels=23 |
| 分頁切換邏輯 | PASS（:1663-1671、:2111-2120） | 採納，jsdom 逐一點擊全通 |
| NEXT16 接上 | PASS（:16611-16613 script＋mount） | 採納，PM 載入兩 script 後面板文字出現、解析預覽鈕存在；Chrome 兩面板已 PASS（第 1 階） |
| 浮動 z-index 堆疊 | PASS（9997-10016） | 採納，Chrome 左右欄不重疊已 PASS |
| ff 殘留 | 無（僅 data-ff-* 屬性） | 採納，PM grep `<label>ff` = 0 |
| 表單標籤中文 | PASS | 採納 |

## 3. 🐧 QQ dps 交叉驗（deepseek-v4.1-flash，credit=0，兩呼皆 256 token 截斷、第二呼精簡版可用）

PM 核實後分級：

- **P1 多分頁競態（QQ 判 P0，PM 降 P1）**：localStorage bundle 後寫覆蓋前寫、無 CAS 鎖，兩分頁同時入庫/收銀可靜默遺失。屬已知殘餘（進銷存修復報告已載），單機單分頁正常操作不觸發；正式營運多裝置前須解（Supabase 樂觀鎖或單寫者紀律）。
- **P1 銷退不綁原單（採納）**：`salesReturn`（admin.html:1400 起）只驗累計銷退 ≤ 已售－已退，不分原銷售單，跨單退貨可沖錯單/錯月 bestSellers。已知殘餘。
- **QQ 誤判剔除**：稱 monthlyReport 退貨未按日期倒扣當月——實際 `salesReturns.filter(r=>inM(r.date))`（:1432）按退貨日期歸月，口徑合理；bestSellers 同步沖減。
- **P2 bundle＋legacy 鏡像非原子（採納）**：寫入中途關頁兩邊不一致、無自動修復；有匯出備份可還原。
- **P2 盤點 0 語意（部分採納）**：WH-CORE 已區分空白跳過/顯式 0 歸零（:1389），前端輸入框若留空即跳過屬設計，操作者須知。
- PASS 採納：receivePurchase 先全驗證再入庫（:1355 起）、已驗收 status 擋重複入庫、加權平均成本、supplierReturn 庫存不足擋、payReceivable 超收擋。

## 4. PM 實測數字

- jsdom（隔離、fetch=0）：tabs=23、panels=23、逐一點擊內容非空 23/23、標籤全中文（儀表板/商品管理/新增書籍/雜誌/進貨入庫/銷售紀錄/供應商/進貨單/退貨/盤點/異動台帳/客戶/報表/會員/促銷/客訂/倉庫/調撥/標籤/採購/系統/雲端同步/LINE通知/網路訂單/進貨自動化/財務串接/後端/AI/匯入）；ff 殘留 0；浮動 sbSyncPanel/realtimeBadge/autoSyncPanel 注入成功；匯出備份鈕、切換店員/管理員、多店/權限鈕存在。
- NEXT16：載入 next-invoice-import.js＋next-marketing-schedule.js 後兩面板文字出現、解析預覽鈕存在、fetch=0（本機解析不外送）；兩模組 selftest PASS；Chrome 兩面板可開已 PASS（cfe25bc 回歸）。
- 進銷存演練 `node inventory-drill.js`：**PASS=44 FAIL=0 WARN=0**，期末庫存 A=26 B=13 C=12、庫存值 21308，fetch/storage 隔離 = 0。
- python3 unittest：16 tests OK。

## 5. 缺陷清單

- **P0：無**（單機正常操作範圍）。
- **P1-1 多分頁/多裝置競態無 CAS**：後寫覆蓋、靜默遺失。正式營運前解。
- **P1-2 銷退不綁原單**：跨單沖減、報表歸月口徑。建議綁 saleId。
- **P2**：bundle/legacy 鏡像非原子；盤點空白 vs 0 操作語意；NEXT16 面板在頁尾、行銷草稿鈕 jsdom 未直接量到（程式碼與 Chrome 皆確認存在）。

## 6. 評分

- 軍師孔明 8/10：plan 分工與 P0 判準到位；首呼回空需重試。
- 🦍 Kilo 7.5/10：7 項證據行號準、這次沒誤報 JS 注入；漏列額外 6 分頁、耗時 204s。
- 🐧 QQ dps 8/10：競態/銷退抓真問題、credit 0；monthlyReport 一項誤判、輸出兩度截斷。
- PM 自評 7.5/10：23 分頁全點擊實測、逐項核實剔除誤判；扣分：未逐頁 Chrome 截圖、會員/促銷/客訂未做 DOM 全流程、備份匯出未實際下載驗檔。

## 7. 未驗證項

逐頁真 Chrome 視覺截圖（本輪 jsdom＋第 1 階 Chrome 浮動/NEXT16 證據）、會員點數/促銷/客訂 DOM 全流程、備份匯出檔案內容、列印標籤實體輸出、真登入同步/Realtime 雙裝置（第 4 階）、權限繞過實測（已知本機控管限制）。測試營運限制不變：真庫存未匯（預設 10）、電子發票未介接、標籤 CSS 非真 EAN-13、Discord 真送停、NEXT16 不真送不入庫。
