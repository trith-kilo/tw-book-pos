# NEXT27-REPORT（2026-12-30 夜）

線上基準 a14da33 NEXT26；本輪本地整合，**未推 GitHub、未做真瀏覽器點擊**。

## 功能（四頁 index/admin/shop/mobile 同面板，?n27=0 停用，F7 開關，sw v14→v15，.bak-next27 備份）
1. 盤點會話：SKU+帳面+實盤、差異表/總差異、localStorage `n27-stocktake` 上限500、清除、匯出盤點CSV（BOM/引號跳脫）。唯讀不寫庫存。
2. 盤點CSV匯入預覽：狀態機解析（引號逗號/CRLF）、重複SKU合併、錯誤行列示、200KB上限、零寫入。
3. 日結對帳：應收 vs 現金+刷卡+轉帳、差額、容差1元提示。
4. 備份健檢：localStorage 鍵數/總量/最大3鍵、>4MB警告、n26離線快照年齡。
5. ISBN品質掃描：頁面 ISBN-13 候選/唯一/重複/檢查碼錯誤（978/979加權驗證）。
面板按鈕左側 bottom124、面板 bottom172，避開 n24左下與 n26右側；按鈕 width:auto 防全寬拉伸。

## 蜂巢團隊
- 軍師孔明 plan：離峰 deepseek-v4.1-flash-1214 已派（max_tokens256 被 reasoning 吃光、內容空，PM 依既定主題推進）；複審改 max_tokens2048 成功。
- 派工 22 團，成功 18/22：NVIDIA、OP、QQ、C、R、G、Groq、Cohere、基團、Kado、DL、Infercom、CLoD、EdgeOne、Liquid、PublicAI、TrueOpen、Routeway。
- 失敗 4：AMD（API錯誤）、Z團 429過載、Anti-Refusal 回空（cost $0.000398）、KRAFTON 逾時/錯誤（181.9s）。
- 新團全數入列：TrueOpen/Routeway/Infercom/CLoD/EdgeOne/Liquid/PublicAI 成功，Anti-Refusal/KRAFTON 失敗。
- 交叉審：C團 gpt-oss-120b PASS 無P0；軍師複審 FAIL（證據不足：缺diff/截圖/SW生效/邊界smoke，非功能否決）。
- usage 全數入帳 usage.db。

## 驗證
- 四頁 inline script 語法全過（index18/admin44/shop22/mobile19 塊，含n27）、sw.js 語法 OK。
- 純函數單測：ISBN合法 true/錯誤 false、CSV引號逗號與雙引號解析正確。
- regression next20：**PASS=30 FAIL=0**（secret grep 192檔乾淨、test_pos 16 tests）。
- 未驗證：真Chrome點擊、≤430實機、console、150%、SW升級、F7實體鍵、500/501邊界、CSV>200KB實測。

## 閘門
V1 **NO-GO 維持**（真庫存CSV、真雙裝置、電子發票、備份真機等未閉）。NEXT27 為本地待推版，推版前需真Chrome四頁點擊（尤其左側按鈕與既有浮動元素遮擋）。
