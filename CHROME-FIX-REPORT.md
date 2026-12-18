# Chrome 缺陷修復報告（2026-12-18 19:54 Jesus 定案）

流程：PM 想問題 → 軍師孔明（百鍊 deepseek-v4.1-flash-1214 離峰，首答 2048 回空、4096 成功）審 plan → 派團施工（**Kilo 暫停不用**）→ 軍師複審 → PM 審收。未推 GitHub。

## 軍師 plan
P0 ISBN 矛盾、表格無列 → P1 同步+清空、標籤中文化。紅線：售價/庫存 diff=0、電話遮罩。

## 分工與交付
- 🐧 QQ團 dps：`next11-isbn-ui.js` — localStorage＞localBooks＞demoProducts 合併兜底（欄位級優先、ISBN-10/13 去重）、已建檔訊息明示書名、查無矛盾兜底、唯讀不帶售價/庫存/成本。
- 🦸 AMD 團：`admin.html` — 客訂標籤中文化、ffPreBody 改合法 table/thead/tbody、建立後清空 6 欄+ffRender+dispatch `twBookPosPreordersChanged`（狀態推進亦 dispatch）、phoneMasked 遮罩。
- 🦁 OP獅團（nano-omni 代打名義）：`next11-preorder-ui.js` — 監聽同頁事件+跨分頁 storage 即時 refresh、destroy 移除、假 DOM 不 throw。
- PM 膠水：admin mount 顯式傳 `demoProducts:function(){return demoProducts;}`。
- 🦍 Kilo：暫停，未派工。

## PM 審收
- node --check 兩檔 OK；兩檔 self-test PASS（含事件同步、demoProducts 兜底、售價庫存不覆蓋斷言）。
- admin inline scripts 31/31 node --check PASS；python 16 tests OK；grep 無真 secret；ffPre 英文標籤零殘留。
- 誠實限制：未真瀏覽器點擊（subagent 無瀏覽器）；預設 24 本無作者/出版社/定價，ISBN 兜底只帶書名；其他 ff tbody（會員/促銷/調撥）同病未修（本輪範圍外）。

## 軍師複審
82/100，修復覆蓋到位；未真點擊前暫緩推 GitHub，待 Chrome 回歸實測三項（客訂建立即時同步+表格有列、標籤中文、ISBN 已建檔帶書名無查無）通過再推。

評分：軍師 8.5、🐧QQ團 8.5、🦸AMD 8、🦁OP 8、PM 7.5。
