# 前台櫃檯功能驗收報告（2026-12-21）

流程：軍師孔明 plan → 🦍 Kilo 主驗前台 → 🐧 QQ dps 交叉驗結帳邏輯 → PM 實測審收。
對象：本機 `index.html`（7051 行）。NEXT16 改動只在 admin.html（index.html mtime 12-19、無 invoice-import/marketing 引用），前台與線上版 8e9a819 應一致；未逐字 fetch 線上檔比對，屬未驗證項。
未推 GitHub、未改正式資料、未真送通知；PM 模擬在 jsdom 隔離環境、fetch 陷阱計數 = 0，不碰真 Supabase。

## 結論：CONDITIONAL PASS（有條件可收，測試營運範圍）

主流程（條碼→購物車→超賣擋→折扣→結帳→庫存/銷售/日報/帳本對帳）實測全通。無「單機正常操作即可觸發」的 P0；有 2 項競態/原子性 P1 建議修（見下）。真 Chrome 視覺點擊本輪未做（jsdom DOM 模擬），手機窄版僅靜態 CSS + 12-19 Chrome 回歸四項 PASS 的既有證據。

## 1. 軍師孔明 plan（百鍊 qwen4-35b-a3b，週一尖峰，13.05s，max_tokens 2048）

- 分工：Kilo 主驗 UI（版面/卡片/浮動鈕/320-375px 窄版/條碼聚焦/購物車/標籤/封面/功能鈕收合）；QQ dps 交叉驗結帳（折扣促銷上限、庫存超賣、點數、客訂、統編、原子性、同步守門）；PM 真機情境（重複送出、斷線、連點、重整）。
- P0 判準：庫存不足仍可結帳、結帳非原子、未登入仍上傳、折扣超上限/雙算、點數誤差≠0、窄版結帳鈕被遮、統編未驗證。
- 證據要求：檔名:行號+函式+輸入→輸出數字；無證據判未驗不判 PASS；假設（真庫存未匯、發票未介接、標籤 CSS、權限本機）標待辦不計缺陷。
- **PM 剔除軍師一處錯誤**：plan 寫「統編 9 碼」，台灣統一編號為 8 碼，程式 `validTaxId`（index.html:1230-1243）用 8 碼+權重 [1,2,1,2,1,2,4,1]（:1216）+%5 新制正確。

## 2. 🦍 Kilo 主驗（nemotron-3.5-super-vl:free，110s，唯讀未改檔）

Kilo 結論：6 PASS / 1 FAIL，判項目 2 為 P0。PM 逐條核實後：**該 P0 為誤報，剔除**。

| 項目 | Kilo | PM 核實 |
|---|---|---|
| 卡片對齊/placeholder 同高 | PASS（:510 flex、:200-201 120×160、≤480px 96×128） | 採納。jsdom 實測 cards=27 |
| 浮動鈕/功能鈕收合/捲動半透明/badge 限寬 | **FAIL（判 P0）**：稱僅 CSS 佔位、body 無浮動鈕 DOM | **誤報剔除**：浮動面板由 JS 注入（sbSyncPanel :2011 起建立）、NEXT15 功能鈕在檔尾 :7028-7051（#n15Fab 建立、≤640px 收合、n15-scrolling opacity .45 scale .9、badge max-width 44vw）。Kilo 只看靜態 body 533-637 且漏檔尾。jsdom 實測 n15Fab=true、sbSyncPanel=true。12-19 真 Chrome 回歸四項 PASS 為既有證據 |
| 條碼輸入/Enter/977 期數 | PASS（placeholder :535、Enter :1151-1156、977 :709-715） | 採納。placeholder 顯示「掃描或輸入條碼」、完整說明在 title/aria-label（NEXT14 設計）。jsdom Enter 加入成功 |
| 購物車增減/刪除/清空/總計 | PASS（cart :819-847） | 採納，PM 模擬驗證 |
| 標籤中文 | PASS | 採納。PM grep `<label>ff` 殘留 = 0 |
| 封面 covers.js/onerror | PASS（:639 載入、onerror :863） | 採納。covers.js 24 張 data:image，jsdom cover imgs=24 |
| 手機窄版兩欄/底部留白 | PASS（:518 兩欄） | 採納（靜態）；真機視覺未驗 |

## 3. 🐧 QQ dps 交叉驗（deepseek-v4.1-flash，8.67s，credit=0 確認 free）

餵節錄 performCheckout :974-1075、validTaxId :1225-1245、checkoutAdjust :1384-1420。QQ 結論：折扣/促銷 PASS（有保留）、統編 PASS（有保留）、超賣 FAIL、原子性 FAIL、點數/客訂/同步守門未驗。PM 核實：

- **折扣/促銷上限 PASS 採納**：discountRate 夾 0-100%（:999）、promoAmount ≤ afterDiscount（:1395）、total ≥0（:1399）。PM 純函式實測：subtotal 1000、rate 1.5、促銷 99999、點數 99999 → total=0 不負數；正常例 650 九折-50點 → total 535、累點 5。
- **統編 PASS 採納**：PM 實測 validTaxId('04595257')=true、('22099131')=true、('12345678')=false、7 碼=false、空=true（選填）。結帳前守門在 :1685（錯誤統編 stopImmediatePropagation 擋下）。
- **超賣 FAIL：部分採納、降 P1**。購物車層有擋：cart.add 夾 qty ≤ stock（:805-814）、increase 達庫存擋（:829-832）；PM 模擬連加 16 次只進 10 本、顯示「庫存不足，無法加入」。但 performCheckout 扣庫存前（:1043）**未再檢查** stock ≥ qty：若加車後庫存被其他分頁/同步下載改小，結帳可扣成負庫存。單機正常流程擋得住，跨分頁/同步競態擋不住 → P1（正式營運前應修：結帳當下重驗並整單阻擋）。
- **原子性 FAIL：部分採納、降 P1**。重複點擊 QQ 誇大：performCheckout 同步執行、結尾清車（:1064-1065），PM 模擬第二次點擊被空車擋下、sales 維持 1 筆，連點不會重複入帳。但中途例外無回滾屬實：先扣記憶體庫存（:1043）→ ledger/receivables 寫入 catch 靜默吞（:1047、:1052）→ saveCatalog 仍落盤（:1058），儲存失敗（配額滿）時帳實不符且無提示 → P1。
- **點數：QQ 未驗，PM 補驗 PASS**：redeemPoints 夾 min(想用, 持有, payable/value)（:1275），折抵不超應付；earnPoints floor(total/100)（:1261-1265）。
- **客訂取貨：QQ 未驗（節錄外），PM 靜態核實存在**：客訂取書選單 :1592、:1634、取貨加入購物車 :1695、結帳後標記 picked :1658-1661。未做 DOM 全流程模擬 → 列未驗證項。
- **同步守門：QQ 未驗，PM 靜態核實**：未登入回「請先登入店用帳號再同步」擋下（:1816）、session 需 access_token（:1783）。PM 模擬 fetch=0（未登入未發任何請求）。真登入同步不在本輪範圍。
- QQ P1 其餘採納：找不到商品 continue 靜默跳過（:985-986，理論上全跳過可 0 元結帳，購物車來源正常時不發生）、Date.now() id 同毫秒碰撞（ledger id 有加 barcode 緩解、saleId 無）、ledger amount 未取整與 total 可能差 1 元（:1046 vs :1001）。

## 4. PM 實測數字

- inline JS：10 段、node 語法檢查 bad=0。
- python3 test_pos.py：16 tests OK。
- jsdom DOM 模擬（隔離、fetch=0）：cards=27、封面 data:image=24、n15Fab/sbSyncPanel 注入成功；條碼 9786269316106 Enter 加入；連加超賣夾在 10 本；九折 total 5,850（650×10×0.9）；結帳 receiptTotal=5,850、sales=1 筆、daily count=1 total=5850、庫存 10→0、ledger qty=-10 amount=5850 對帳一致；第二次結帳點擊被空車擋、sales 維持 1。
- FF_A 純函式：統編 5 例、金額上限 cap 例、正常折扣+點數例（上節）。
- grep secret：index.html 無真 secret/webhook（僅 sb_secret_ 拒填守門字串 :1764-1765 與註解）。

## 5. 缺陷清單

- **P0：無**（Kilo 判的浮動鈕 P0 經核實為誤報）。
- **P1-1 結帳當下未重驗庫存**（:1043）：跨分頁/同步競態可負庫存。修法：扣減前整單檢查 stock≥qty，不足整單阻擋提示。
- **P1-2 結帳寫入非原子+靜默吞例外**（:1047、:1052、:1058）：儲存失敗帳實不符無提示。修法：寫入失敗提示並回滾記憶體庫存/不落盤。
- **P1-3** 找不到商品靜默 continue（:985-986）；saleId 同毫秒碰撞；ledger amount 取整口徑差 1 元。

## 6. 評分

- 軍師孔明 8/10：plan 分工與 P0 判準到位；統編碼數寫錯扣分。
- 🦍 Kilo 6.5/10：6 項 PASS 證據行號準確；漏 JS 注入與檔尾 NEXT15、誤判 P0，靜態閱讀盲點明顯。
- 🐧 QQ dps 8.5/10：8.67s、credit 0，超賣/原子性抓到真問題且行號精準；重複點擊嚴重度誇大、節錄外項目誠實標未驗。
- PM 自評 7.5/10：逐條核實剔除誤報、DOM 對帳實測；扣分：本輪無真 Chrome 視覺/手機真機、客訂取貨未做全流程模擬、未逐字比對線上檔。

## 7. 殘餘限制 / 未驗證項

真 Chrome 點擊與手機真機視覺（本輪 jsdom 代替）、客訂取貨 DOM 全流程、真登入同步/Realtime 雙裝置、線上檔逐字比對、列印收據實體輸出。已知測試營運限制不變：真庫存未匯（預設 10 假設）、電子發票未介接財政部、標籤 CSS 模擬非真 EAN-13、權限本機控管可繞過。是否可收：**測試營運可收；正式營運前先修 P1-1、P1-2 並補真 Chrome 回歸。**
