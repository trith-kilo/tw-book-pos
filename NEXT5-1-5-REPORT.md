# NEXT5 1~5 報告（2026-12-18）

流程：PM 先過頭想問題 → 軍師 qwen3.8-flash 出意見 → 各團工程 → 軍師審 + dpsV4.1 F 驗 + PM 總成結。未推 GitHub。

## PM 先想的問題
抽封面破離線/附件預覽、舊 localStorage 封面覆蓋、SW 快取舊版、Realtime 清單與實際不一致、LINE 簽名時序/重放與 token 外洩、演練污染真資料、總驗收只驗功能漏安全回歸。

## 軍師意見（阿里百鍊 qwen3.8-flash，Token Plan 國際站）
1. 封面共用：covers.js 版本化 + SW 精確 precache，清舊封面快取，保留附件降級。
2. Realtime：冪等 migration 先在 dev 跑 publication diff，未核准不啟用。
3. LINE：HMAC timingSafeEqual + nonce/時間窗 + 白名單限流，無 token 一律 401 不送。
4. 演練：影子/唯讀 diff + 環境隔離，驗證影響列數 = 0。
5. 總驗收：綁定 SW 新舊版、附件預覽、LINE 限流、資料隔離回歸（末行 256 tokens 截斷）。

## 完成內容
1. **封面瘦身**（QQK 兩路 Qwen4 回空，PM 組裝，誠實註明）：新增 `covers.js`（24 張 ISBN→dataURI）；index 725,455→297,179、admin 1,168,918→740,642、shop 612,190→183,912，含 covers.js 總省 **853,776 bytes（約 34%）**；三頁同步載入 covers.js、找不到降級空字串；`sw.js` precache 加 covers.js、CACHE v2→v3。備份 `.bak-next5`。誠實限制：聊天單檔附件預覽無 covers.js 時封面降級空白，Pages/PWA 離線正常；舊 localStorage 內嵌封面沿用舊值。
2. **Realtime 真開通準備**（🦁 glm 429、super-vl 代打回空，PM 自寫）：`docs/REALTIME-SETUP.md` 冪等 do-block SQL（重跑不報 already member）、dev diff→核准→正式流程、7 項雙裝置實測清單；`next-realtime-check.js` 同步冪等 SQL。**SQL 未執行、未實測，不宣稱開通。**
3. **LINE Edge 後端強制**（🦁 同上，PM 自寫）：`supabase/functions/line-notify/index.ts` fail-closed——origin 白名單必設不得 `*`、JWT+email/user 白名單、webhook HMAC timing-safe、送訊簽名 timestamp/nonce/±300 秒窗/防重放、限流 5/分 60/時、月額度閘門、**無 token 401 不送**。決策點：瀏覽器不能持有 signing secret，需 BFF 代簽或明示降級 JWT-only，待 Jesus/PM 定案；記憶體限流/額度非計費級硬保證（cold start 重置），硬保證需 DB 原子計數。
4. **真資料演練**（🐧 dpsV4.1 F 先審清單，free credit 0）：`next-drill-next5.js` + `DRILL-NEXT5.md`，21 斷言全過、重跑冪等；50 筆對帳 **NT$119,710 差額 0**、售 219 本、庫存影子 240→21（負庫存 6 種為預設 10 本假設警訊）；匯入 diff 預覽 applied=false、寫入 0、**影響列數 0**；無備份清除拒絕；fetch 0、未上傳、真資料未污染。
5. **總驗收**：軍師總審與 dpsV4.1 F 驗（見下），PM 實測複跑。

## PM 驗收（實測複跑）
- `node --check covers.js / sw.js` OK；`node sw.js` self-test PASS（cache v3、precache 檔皆存在）。
- `node next-drill-next5.js` PASS（50 筆 119,710、影響列數 0、fetch 0）。
- `node next-realtime-check.js` PASS；python `unittest test_pos` 16 tests OK。
- LINE handler 以 bun + mock 兩輪 PASS（子任務實測：壞簽 401、重放 401、超額/限流 429、無 token 401，零真送）；本機無 deno/tsc。
- grep 無 secret 真值（僅 `service_role`/`sb_secret_` 警告文字與 placeholder）。
- 未做真瀏覽器點擊/真機測試（jsdom 本機未安裝，誠實註明）；封面對應 24/24 逐筆相等（子任務驗證）。

## 軍師審 + dps 驗（誠實記錄）
- dpsV4.1 F 總驗給「FAIL 3、PASS 1」：把「SQL 未執行」「無 token 401」「影響列數 0」判為未完成。PM 澄清：三者皆為本輪定案的 fail-closed / dry-run 設計（未核准不啟用、無 token 不送、演練不寫真資料），非 bug；但 dps 提醒成立——**禁止宣稱 Realtime 已開通、LINE 已真送、真資料已落地**。殘餘風險：Realtime 重複事件、Edge 白名單誤設、影響列數 0 誤判掩蓋同步失效。
- 軍師總審必做三項：實跑 Realtime 冪等 SQL 驗證、定案 LINE 簽名模式（BFF 代簽或 JWT-only）、驗 SW v3 precache 與回滾。列為上線前必做。

## 評分
- 🐧QQ團 **8.5/10**：dps 先審、演練 21 斷言與隔離證明完整。
- 軍師 qwen3.8-flash **8/10**：風險抓準；首答末行截斷、總審與 dps 同把設計判未完成，扣分。
- QQK **7.5/10**、🦁OP獅團 **7.5/10**：派工回空/429，靠 PM 組裝，誠實註明；LINE 後端設計本身完整。
- 三多利 PM **7.5/10**：整合與複跑驗收完整；未做真瀏覽器點擊、附件封面降級為已知取捨。

## 待推 GitHub 檔案
index.html、admin.html、shop.html、covers.js、sw.js、next-realtime-check.js、next-drill-next5.js、DRILL-NEXT5.md、docs/REALTIME-SETUP.md、docs/LINE-GOLIVE.md、supabase/functions/line-notify/index.ts、supabase/functions/line-notify/README.md、NEXT5-1-5-REPORT.md（.bak-next5 不推）
