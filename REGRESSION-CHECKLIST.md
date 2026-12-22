# REGRESSION-CHECKLIST — 推版前回歸清單（NEXT20 A2，2026-12-22）

**鐵律：紅即擋推版。** 任一項 FAIL 就停，先修紅、重跑全套全綠才准推。
不准「先推再修」、不准把 FAIL 改成 SKIP 繞過、不准只跑改動的那一項就宣稱全過。
SKIP 必須在回報中逐項明說原因（例：登錄表檔不存在），無聲 SKIP 視同未驗。

## 0. 推版前先備

- [ ] 改動檔已備份 `.bak-<階段>`（例 `.bak-next20`），且知道可回滾到哪一版。
- [ ] 本次改動涉及的模組已登錄 `MODULE-REGISTRY.md`（新模組先登錄、風險分級、寫入邊界寫清；R2 需軍師＋Jesus 核准）。
- [ ] 若改了四頁或快取清單，`sw.js` 快取版號已 bump（見 `docs/SW-ROLLBACK.md`）。

## 1. 自動全套（一條指令，exit code 非 0 即擋）

```bash
cd ~/workspace/kilo-team/project/tw-book-pos
node next20-regression.js        # 加 --verbose 看子程序完整輸出
```

涵蓋與判準：

| 段 | 內容 | 紅的定義 |
|---|---|---|
| A-selftest | next19-core / next-ean13 / next-cas / next-import-partners / next-logistics / next-realtime-precheck / next-contract 子程序 selftest（存在者才跑） | exit≠0 或輸出無 PASS |
| B-invariant | 冪等（匯入重跑 created=0、物流重複出貨/退回不重複扣/入庫、saleId 不碰撞）、衝突（CAS 同 rev、物流 rev 不符擋下不覆寫）、損壞不覆寫（CAS/匯入/物流損壞 JSON、非陣列、mutator 拋錯、dryRunStock 不改 catalog）、找不到商品不靜默、銷退綁原單、EAN-13 錯碼不產假條碼 | 任一不變量被打破 |
| C-pages | 四頁（index/admin/shop/mobile）inline `<script>` 逐塊語法 compile、script src 存在且同頁不重複、根目錄全部 `.js` 語法 | 語法錯 / 缺檔 / 重複載入 |
| D-secret | 全專案（排除 `.bak*`）secret grep：只抓帶真值的樣式（supabase secret、PAT、sk-、GitHub/AWS token、私鑰、Discord/Slack webhook URL、Telegram bot token、service_role JWT、generic 密鑰指派）；`sb_publishable_` 公開金鑰明確排除 | 任一處疑似真值（只報檔:行，不印值） |
| E-registry | 登錄表差集：根目錄 `next*.js` 與 `MODULE-REGISTRY.md` 反引號登錄雙向差集須為 0（口徑同登錄表文末 Gate） | 登錄但缺檔，或有檔未登錄 |
| F-python | `python3 -m unittest test_pos` | 非全過，或數量不是 16（規格變更須先改本清單與腳本判準，再改測試數） |

- [ ] 輸出 `PASS=n FAIL=0`（SKIP 逐項有原因），exit code 0。
- [ ] python 16 tests 單獨確認過（F 段即是；手跑備援：`python3 -m unittest test_pos -v` 應 `Ran 16 tests ... OK`）。

## 2. Chrome 真點擊（自動全套不能取代，jsdom/靜態 PASS 不等於視覺過關）

用 Jesus 實際打開的路徑與視窗尺寸驗，不要只用預設大視窗。
推版後先確認 Pages 已是新版（版號/內容對得上）再回歸，不要先把 FAIL 歸因快取。

- [ ] **四頁逐頁開**：index（櫃檯）、admin（後台）、shop（網路書店）、mobile（手機版）各開一次，console 無紅字錯誤、書封圖有附上。
- [ ] **後台分頁逐一點**：admin 每個分頁都點開看有內容（曾發生分頁無內容、標籤未中文化），本次改動涉及的分頁再做一次該功能的操作路徑（新增→儲存→重整仍在）。
- [ ] **浮動面板**：功能鈕展開浮動面板，確認不被裁切、不超出視窗、badge 不相疊、捲動半透明行為正常（2026-12-21 裁切事故，四輪修復才過——此項永遠必驗）。
- [ ] **窄寬**：視窗拉到手機窄寬（約 375–430px）重看四頁：不跑版、按鈕可點、浮動面板不裁切、表格可橫捲不撐破版面。
- [ ] **關鍵流程真點一輪**（依本次改動取捨，至少一條完整路徑）：結帳一筆→庫存扣減→ledger 有流水；或銷退綁原單一筆；或物流建單→揀貨→打包→出貨扣庫存。驗完把測試資料清掉或註明是測試資料。
- [ ] 同步狀態顯示與實際一致（不誤報已同步/未同步）；Realtime 未做真雙裝置前不宣稱即時同步完整驗證。

## 3. 推版與推版後

- [ ] 1、2 全綠才推；推版訊息寫清版本、改了什麼、可回滾到哪一版。
- [ ] 推後開線上版（GitHub Pages 網址）重跑第 2 節重點項（浮動/窄寬/改動分頁），確認線上是新版且行為一致。
- [ ] 回報分清：自動全套 PASS 數、Chrome 真點擊做到哪、真送/真資料/真機未驗的部分明說，不用一個 PASS 蓋過去。

## 4. 事故補測規則（測試即規格）

1. **每個事故都要變成一條測試**：線上或實測踩到的 bug，修復前先在 `next20-regression.js`（或該模組 selftest）加一條能重現它的檢查，確認它先紅、修完變綠，才算修好。只改程式不補測＝未完成。
2. **補測位置**：模組邏輯 bug 補該模組 selftest；跨模組/不變量（冪等、衝突、損壞不覆寫、secret、差集）補 `next20-regression.js` B/D/E 段；視覺/版面 bug 自動測不到的，補進本清單第 2 節並註明事故日期。
3. **不准改弱測試過關**：修紅的手段只能是修程式或（經 PM 確認規格真的變了）同步改規格文件＋測試＋本清單；刪斷言、放寬判準、把 FAIL 改 SKIP 都視同未修。
4. **新模組先有 selftest 才准登錄**：新 `next*.js` 必須自帶 `node <檔>` 可跑的 selftest（或在回歸腳本有對應檢查），並登錄 `MODULE-REGISTRY.md`，差集 E 段才會綠。
5. **事故紀錄**：補測時在檢查名稱或註解寫事故日期與一句話原因，讓後人知道這條測試在防什麼（例：浮動裁切 2026-12-21）。
