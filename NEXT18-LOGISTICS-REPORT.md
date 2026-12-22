# NEXT18 圖書物流報告（2026-12-22 全團蜂巢）

Jesus 授權全團出動、軍師先審。線上版 7f6a206（rollback），測試營運非正式上線。

## 功能（PM 三多利整合施工）
- 新檔 `next-logistics.js`：物流單 CRUD（來源訂單/客訂/調撥/退貨、收件人/電話/地址、
  承運商黑貓/新竹/郵局/超商/自取/其他白名單、追蹤號、運費整數、預計送達、書目多行輸入）。
- 狀態流遷移表：pending→packed→shipped→transit→delivered，分支 exception/returned；
  揀貨全勾才打包；出貨整單驗庫存、不足擋下不部分扣；冪等鍵 deduct:/return:<id> + 既有
  twBookPosLedgerV1 流水（shipment-out/shipment-return）；退回入庫防重複；僅 pending 可刪；
  出貨後禁編輯；rev 樂觀鎖；損壞資料擋下不覆寫；寫入失敗回滾；狀態時間軸 history。
- 查詢報表：狀態/承運商/日期/關鍵字篩選、今日待出貨、逾期未送達（唯讀派生）、運費依承運商統計。
- 列印出貨單+標籤（window.open），條紋 CSS 模擬，註明非真 EAN-13 勿掃描。
- admin 自注入「物流」tab+panel（文件流、無新增 fixed 浮動，不遮擋既有浮動元件）；
  mobile 只讀物流查詢。localStorage `twBookPosShipmentsV1`。
- 備份：admin.html.bak-next18、mobile.html.bak-next18。

## 各團參與（實測記錄）
| 團 | 模型 | 秒數 | 任務/結果 |
|---|---|---|---|
| 軍師孔明 | 百鍊 qwen4-35b-a3b（尖峰） | 18.0+11.9 | 先審 plan 64/100→PM 修；複審 78/100 有條件放行（首次 reasoning 吃光回空，放大 tokens 成功） |
| 🦸AMD | DeepSeek-V4-Flash | 24.1 | 資料模型/報表草案 |
| 👹NVIDIA | nano-omni | 3.1回空→50.6 | 核心狀態流審（helper max_tokens 64 回空，16384 重試成功） |
| 🦍Kilo | super-vl:free CLI | 104.7 | UI 自注入/浮動遮擋審查（只讀未改檔） |
| 🦁OP | super-vl:free | 7.1回空→21.6 | 驗收除 bug 5 處（256 tokens 回空，4096 重試成功） |
| 🐧QQ | WorkBuddy dps-v4.1-flash credit=0 | 5.5+2.9 | 架構審；終驗 FAIL（部分誤判：冪等鍵已持久化於 stockEvents、退回量=單內量固定無超退；併發未測屬實） |
| R軍團 | Requesty Nano Omni | 75.6 | 揀貨打包交叉審（cost 0，未審 NVIDIA 產出） |
| C團 | Cloudflare gpt-oss-120b | 9.9 | selftest 案例設計（46 neurons） |
| Z團 | Z.AI glm-4.5-flash | 35.7 | 異常/退回定序深審 |
| G團 | Gemini 3.5-flash-lite | 7.3 | 第二軍師：樂觀鎖/流水（已採納） |
| Cohere | command-a-plus | 8.7 | 搜尋/分類建議 |
| ChatAnywhere | dps-v4.1-flash-1214 | 7.4 | 軍師備援審（用 1/100） |
| Vercel | muse-glimmer-1.5 | 12.3 | UX 意見（cost $0.0029，用 1 次） |
| Groq | gpt-oss-120b | 3.7 | 列印審查 |
| 阿里國際站 | qwen3.8-max（免費額度） | 22.6 | 手機查詢唯讀審 |
| ModelScope | Qwen4-35B-A3B | 17.0 | 逾期/今日待出貨定義（約1魔方） |
| 騰訊/Orca/Pollinations | — | — | 擋住未用（凍結/新帳號限制/付費餘額） |

禁同模型自審遵守：OP/Kilo 未互審、R/NVIDIA 未互審。

## 自測
- `node --check next-logistics.js` PASS；`node next-logistics.js` selftest PASS
  （狀態流/揀貨/庫存不足/防重複扣/退回/刪除/編輯鎖/篩選/運費/逾期/rev/損壞資料/列印註記）。
- `node next-safety-stock.js` PASS（NEXT17 不退步）；python unittest 16 tests OK。
- 靜態 DOM 檢查 PASS（admin/mobile 接線、tab 注入、無 fixed 浮動）；secret grep clean。
- **未做真 Chrome 點擊**（本執行環境無瀏覽器、jsdom 未安裝）：不宣稱視覺/點擊全過，
  推版後須 Chrome 回歸 admin 物流分頁 + mobile 查詢 + 列印預覽。

## 評分
軍師複審 78/100（有條件放行，P0=真點擊/CAS 實測）；QQ 終驗 FAIL（併發未測屬實，其餘部分誤判）；
PM 總審 7.5/10（自扣：無真點擊驗證 -1、Supabase 未同步物流單 -0.5、多分頁 CAS 未解 -1）。

## 未完成/上線阻擋
- 真 Chrome 點擊回歸未做；多分頁競態無 CAS（既有 P1 同級）；物流單未納入 Supabase 同步
  （既有 sync 只走 catalog/sales，未改 RLS/後端，換裝置查不到）；承運商 API 未介接、
  追蹤號手填、不真送通知；真庫存未匯入，扣的是本機 catalog；標籤非真條碼。

## 推版狀態：待推（未推）
本執行環境無瀏覽器、本地非 git repo、gh 未登入，無法用 Upload files 推 GitHub。
待推檔案：`next-logistics.js`（新）、`admin.html`、`mobile.html`、
`NEXT18-LOGISTICS-PLAN.md`、`NEXT18-LOGISTICS-REPORT.md`。
建議 commit message：`NEXT18 logistics: shipment/pick-pack/stock-deduct/report/print + mobile query (hive all-teams, advisor 78)`。
Rollback：7f6a206；本機備份 admin.html.bak-next18 / mobile.html.bak-next18。
