# NEXT23-REPORT — 19團分工優化前台/後台/物流（2026-12-23）

Jesus 定案一次排19團。軍師plan空回，PM自排。19團全派工（call.py，免費模型，軍師百鍊包月例外），Z團/Dahl首呼429改備援模型成功，19/19有回覆。閘門維持NO-GO，測試營運，未真送/綁卡。

## 各團貢獻
|團|主題|秒|要點|
|---|---|---|---|
|bailian|軍師複審NEXT23計畫:前台櫃檯/後台/物流/手機/商店優化,閘門NO-GO不變,給P0清單|11.4|**P0（阻斷風險）**  1. index：真庫存未匯前，結帳按鈕鎖為「加入待補貨清單」，不得收款。 2. admin：建真庫存匯入排程＋差異報表，每日固定時點跑並留 log。 3. shop：未匯庫存商品一律標「缺貨／不供結帳」，前端不|
|chatanywhere|前台櫃檯結帳流程優化建議3點,標P0/P1,繁中短答|6.7|1. **P0**：櫃檯index結帳頁改為單一流程（掃碼→會員→付款），在真庫存未匯前以「待確認庫存」標記商品並禁用超賣送出，避免前台誤售。 2. **P0**：電子發票未接前，結帳流程強制顯示「暫不開立發票」提示並記錄待補開清單至adm|
|cloudflare|後台admin浮動面板/分頁UX優化3點,標P0/P1|19.8|P0: 在後台admin的列表頁加設浮動快捷工具列，包含批量選取、即時匯出、搜尋與篩選功能，減少切換頁面次數。   P1: 為分頁控制加入「直接跳至頁碼」與「每頁顯示筆數」下拉選項，讓櫃檯、商店與物流人員快速定位資料。   P1: 在浮動面|
|modelscope|圖書物流揀貨打包出貨流程優化3點,防重複扣庫存|15.1|**1｜P0｜冪等扣庫存** 以「揀貨單號+SKU+行號」建唯一索引,重複提交直接回傳原扣減流水,杜絕雙扣。  **2｜P0｜狀態機單向流轉** next-logistics 回呼依 event_id 去重,狀態僅准 待揀→已揀→已打包→已|
|amd|手機版mobile查庫存/窄版375px優化3點|9.0|**NEXT23分工團｜mobile查庫存窄版375px優化建議**  1. **P0** 庫存查詢結果改為單欄卡片式，條碼與數量置頂，避免375px下表格擠壓誤觸。   2. **P0** 查詢輸入框固定吸頂，鍵盤彈起時不遮擋，並提供「最|
|nvidia|商店shop搜尋購物車優化3點|19.1|P0: 在櫃檯index加入即時搜尋功能，讓使用者快速找到商品。   P1: 在shop搜尋結果頁面加入購物車即時加總與減項功能，避免重複點擊。   P1: 在mobile端整合購物車浮動按鈕，讓用戶隨時可查看與修改車內商品。 |
|kilo|視覺版面浮動元素不疊字檢查清單3點|30.5|P0 櫃檯index與手機mobile:固定FAB、篩選面板與彈窗統一層級上限,逐頁截圖核對不遮文字與輸入欄,375/1280兩斷點。   P1 店面shop與物流next-logistics:浮動按鈕與提示退讓表格、按鈕及列印區,實機確認|
|openrouter|後台報表/對帳優化3點|8.3|**P0** 建立「跨系統對帳中介表」於Admin，每日排程同步Index銷售/Shop訂單/Logistics出貨三方流水號，自動比對金額與 |
|workbuddy|物流退回入庫/異常單處理優化3點|6.0|P0｜櫃檯與next-logistics共用退回單號：掃碼即帶原出貨單與品項，自動算可退量、鎖庫存，避免重複入庫。 P1｜admin異常單以「原因碼→責任方→處理時限」自動分派並超時升級，結案回寫庫存與帳務，縮短滯留。 P1｜mobile離|
|requesty|前台掃碼EAN-13/書名過濾優化3點|16.0|P0: 前台掃碼採即時校正EAN-13，避免手動輸入錯誤。   P0: 後台admin加入書名過濾關鍵字自動同步，縮短搜尋時間。   P1: 物流next-logistics在測試閘門前先跑全量回測，確保真庫存與發票資料同步正確。 |
|zai|深度審:同步CAS/備份還原風險3點|2.0|首呼429，備援glm-4.5-flash成功：備份中斷/合規/RTO風險|
|gemini|整體架構/效能優化3點,頁面344-797KB|4.4|[整體架構/效能優化] 1. 立即導入圖片延遲載入與 WebP 格式，解決全站 344-797KB 頁面過重問題。 (P0) 2. 針對櫃檯 index 與後台 admin 啟用 CDN 快取靜態資源，降低首屏載入時間。 (P1) 3. 進|
|groq|快速檢查:console error常見來源與防法3點|2.8|P0: 確認所有 API 呼叫皆使用 HTTPS，並檢查跨域 CORS 設定，避免因安全政策被阻止而產生 console error。   P1: 在前端加入全域錯誤監控 (window.onerror / console.error) 並|
|cohere|搜尋檢索:書名模糊搜尋優化3點|10.7|P0: 在櫃檯index與後台admin新增書名同義詞資料表，動態補齊用戶輸入詞。 P1: 於mobile/app端實作elasticsearch模糊匹配，設定詞頻加權提升熱門書名優先順序。 P0: 同步真庫存與電子發票資料至搜尋索引，確保|
|vercel|PWA/service worker快取更新優化2點|11.0|P0：index/admin/next-logistics的庫存、發票API改Network-Only禁快取，僅shop/mobile靜態資源用版本化Cache-First，避免NO-GO前舊資料誤導。 P1：SW新版本採skipWaiti|
|alibaba|會員/促銷/客訂流程優化3點|15.7|**NEXT23｜會員／促銷／客訂 3點（NO-GO 前提）**  1.【會員 P0】admin 建「手機號唯一歸戶＋重複帳號合併＋稽核log」，index／shop／mobile 共用同一會員ID與點數API，閘門前只寫測試庫。  2.【|
|inferbase|庫存安全量/缺貨警示優化3點|3.8|**庫存安全量/缺貨警示優化（3點建議）**    P0：後台admin設定商品「安全庫存天數」，結合歷史銷量與採購週期，自動計算補貨警示門檻，避免人工誤判。   P1：櫃檯index與商店shop即時顯示缺貨預警燈號（黃燈：低於安全量；紅|
|dahl|物流單狀態流/稽核紀錄優化3點|1.6|首呼429，備援minimax成功：狀態碼字典/異常告警/稽核日誌|
|kado|顧客體驗/非商業對話優化2點|15.7|**NEXT23 顧客體驗／非商業對話優化（2點，閘門NO-GO前提）**  **P0｜在 mock 資料下把「非商業對話」設計成可上線的溝通方式**：在 index/shop/mobile 的商品頁與結帳頁加入固定免責聲明，說明「庫存與發|

## PM整合P0（已落地）
- 四頁尾端附加 NEXT23：overflow-x clip、focus-visible、<=430px tap target 40px、reduced-motion、img lazy/async、短按鈕 aria-label、console error ring（localStorage twN23Errors 上限20，不送出）。
- sw CACHE v10→v11。備份 .bak-next23。
- 物流冪等/狀態機既有 regression 覆蓋（出貨退回冪等、rev衝突），未重寫避免風險；軍師/ModelScope建議列後續真庫存階段。
- 首版附加誤插 JS 內 </body> 致 regression 26/30，PM修復改插最後 </body> 後 30/30。

## 驗證
- regression PASS=30 FAIL=0（物流冪等在內）。secret grep 188檔乾淨。
- 交叉審（禁同模型）：C團 gpt-oss PASS；ChatAnywhere dps 判 FAIL 指閘門NO-GO/a11y實測缺——採納閘門不放行，a11y真Chrome待PM補。
- 真Chrome/窄版/console：子代理無瀏覽器，未驗，不宣稱通過。待PM推版後四頁+375px複驗。

## 版本
- 線上仍 f71fadd；本機 NEXT23 待推（index/admin/shop/mobile/sw.js/NEXT23-REPORT.md），推版需PM Chrome Upload，rollback f71fadd。
- 未閉：真庫存CSV/真雙裝置/電子發票/備份真機，NO-GO不變。
