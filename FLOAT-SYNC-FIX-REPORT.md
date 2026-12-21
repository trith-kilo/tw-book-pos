# FLOAT-SYNC-FIX 報告（2026-12-21）

前台 Chrome 實測（線上 8e9a819）缺陷修復，連同 P1 修復＋NEXT16 一起推版。
推版前備份：index/admin/shop/mobile.html.bak-floatfix、next-realtime.js.bak-floatfix、supabase-sync.js.bak-floatfix、next-autosync.js.bak-floatfix。

## 缺陷與修法

### 1. 浮動面板裁切 FAIL
- 現象：右下雲端同步面板與即時同步膠囊被視窗底部裁切一半、壓商品卡；左下自動同步同樣。
- 根因：NEXT14 CSS 兩面板與 badge `bottom:var(--safe-b)`，桌面 safe-area=0 貼齊視窗底。
- 修法：四頁（index/admin/shop/mobile）尾部加 FLOAT-SYNC-FIX 覆寫 style：
  - 兩面板離底/邊 `calc(8px + safe-area)`、圓角 8px、展開 `max-height:calc(100dvh - 24px)` 可捲。
  - badge 桌面 bottom 8px、right 296px（避開 280px 面板+間距），明細 bottom 40px。
  - body padding-bottom 桌面 88px、手機 176px，卡片捲到底不被壓。
  - 手機 ≤640：面板寬 52vw/46vw 維持、badge 左下 bottom 56px 限寬 44vw、明細 bottom 88px；NEXT15 功能鈕收合（bottom 76px）不動。
- 施工插曲：CSS 初版誤插 JS 註解內的 `</body>` 字串（shop/mobile 語法檢查抓到），已改插最後一個 `</body>` 前，四頁 inline 語法 bad=0。

### 2. 同步狀態誤報
- 現象：初載入「即時同步：Session 已過期」，加入購物車後自行變「已連線」，未按同步。
- 根因：access_token 過期但 refresh_token 仍在（可恢復登入）；realtime 先報過期，autosync 異動觸發 ensureSession refresh 成功後，realtime 輪詢見 valid 才連線 → 無事件跳變。
- 修法（index/admin/shop/mobile 內嵌模組＋next-realtime.js＋supabase-sync.js 同步）：
  - supabase client 暴露 `ensureSession`。
  - realtime 新增 `hasRefresh`＋`tryRefreshSession`（15 秒冷卻防連打）：過期但有 refresh_token 時顯示「重新連線中」並主動 refresh，成功才 start 連線／送新 access_token，失敗才顯示 Session 過期。
  - watchLogin 初載入、start、checkLoginChange、tokenCheck、scheduleReconnect 五處一致處理。
  - 未登入（無 session）維持「未登入待命」，不顯示已連線；已連線只在 WS join 回覆 ok 後顯示。

### 3. 小修
- showStatus 加 4 秒自動消失（同訊息才清），清空購物車後「已加入購物車」不殘留。
- 示範商品無書封未動，等 Jesus 定案清示範。

## 流程
- 軍師孔明 plan（百鍊 qwen4-35b-a3b 尖峰，27.8s，尾段截斷）：採納 bottom 加間距、safe-area、dvh、狀態機中間態；dock 容器大重構未採（風險高，改最小覆寫）。
- 🐧 QQ dps 審狀態邏輯（credit=0，256 token 截斷）：採納 refreshing 中間態＋主動 refresh＋未登入防呆。
- 🦍 Kilo super-vl:free 版面審查：240 秒逾時，只完成 grep/read 探索、無結論（誠實標記，未採納任何建議；CSS 由 PM 依軍師 plan 施工）
- 軍師複審 88/100（首呼回空、短 prompt 重試成功）：可推但須可回滾；殘餘風險真登入 refresh 未實測。PM 核實：refresh 失敗 ensureSession 會清 session 轉過期顯示、15 秒冷卻防連打，不會永久卡重新連線中。
- PM 整合施工＋實測。

## 實測（jsdom 隔離，fetch stub，不碰真資料）
- jsdom 16/16 PASS：未登入 badge「未登入待命」不顯示已連線、兩面板注入、cards=27、條碼加入/清空、P1 結帳重驗擋下無銷售紀錄、過期+refresh 初載入不報過期→主動 refresh→新 token 存入→join ok 後已連線。
- 四頁 inline JS 語法：index 9/admin 31/shop 13/mobile 8，bad=0。
- python test_pos.py 16 tests OK；next-realtime selftest ALL PASS (85)；supabase-sync ALL PASS (4)；NEXT16 兩模組 selftest PASS。
- secret 掃描：命中皆為拒存守門字串與測試 fakeJwt，無真 secret/token/webhook；publishable key 為前端公開。

## 未驗證
- 真 Chrome 點擊/視覺（推版後主代理 Pages 回歸：前台結帳、後台 NEXT16 兩面板、浮動面板不裁切）。
- 真登入 refresh 全流程（jsdom stub 代替）；多分頁 CAS 競態 localStorage 無法根治。
- 推 GitHub=備份交付測試營運，非正式上線；可回滾 8e9a819。
