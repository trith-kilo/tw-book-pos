# NEXT4 1~5 報告（2026-12-18）

流程：PM 先過頭想問題 → 軍師出意見 → 各團工程 → PM 驗收評分。未推 GitHub（等 PM/ Jesus 指示）。

## PM 先想的問題
整合誤插列印模板 `</body>`、全域變數衝突、同步覆蓋真資料、示範資料誤刪、瘦身破壞離線/PWA、會員個資、LINE token 外洩、Realtime 舊事件覆蓋。

## 軍師意見（阿里百鍊 qwen3.8-flash，Token Plan 國際站，平日下午）
- 真營運：先備份、示範 `is_demo` 隔離、匯入 diff 確認、模組命名空間；無備份不清庫、前端不放 secret、未確認不匯入。
- Realtime：SQL 版本化、事件帶 version/updated_at、只訂閱必要表、開關可停；不全表同步、未實測不開店。
- LINE：限流、來源白名單、簽名驗證、監控；不公開端點、前端不藏密鑰、未設額度不真送。
- 效能：封面 base64/admin 1.2MB 拖慢首屏；CDN 壓縮、lazy load；不大圖塞 HTML、要行動端測試。（CDN 與離線需求衝突，本輪採保守做法，見下）
- 會員：個資最小化、去識別、同意與權限；不明文存個資、未經同意不追蹤。
註：軍師首答 256 tokens 截斷於第 3 項，補問 3–5 項取得完整意見。

## 完成內容
1. **真營運上線**（🐧QQ團 hy4flash-free + dpsV4.1 F 產核心，PM 組裝）`next-golive-final.js`：7 天內備份檢查、示範清單（只列不刪）、真庫存匯入 diff 預覽（不寫入）、無備份拒絕清庫計畫、切 production 需檢查全過+輸入「正式營運」。PM 已掛 admin。
2. **Realtime 開通準備**（QQK 兩路 Qwen4 回空，PM 組裝，誠實註明）`next-realtime-check.js` + `docs/REALTIME-SETUP.md`：publication/RLS SQL、8 項清單、7 步雙裝置實測、version 防舊覆蓋、開關。**SQL 未執行、未實測，不宣稱開通。**
3. **LINE 真送部署準備**（🦁OP獅團 glm 429、super-vl 代打回空，PM 組裝）`next-line-golive.js` + `docs/LINE-GOLIVE.md`：上線閘門（後端 ready/白名單/簽名/監控/額度/限流全過才放行）、前端不收 token、secret 指令 placeholder。**無 token 未部署，不真送；Edge Function 尚缺額度/限流/簽名後端強制，部署前須補。** PM 已掛 admin。
4. **效能優化**（QQK，PM 組裝）`next-perf.js` + `PERF-REPORT.md`：lazy 圖片+量測面板；四頁組成分析（封面約 430KB 重複內嵌三頁為最大槓桿，gzip 後 admin 約 507KB）；保守不壓空白、不上 CDN（保離線/附件封面），admin 本體 +325B 引用行，誠實未變小。封面抽共用檔列後續。
5. **顧客體驗**（🐧QQ團）`next-shop-ux.js` 內嵌 shop.html：搜尋（書名/作者/分類/ISBN）、同分類+熱銷推薦（本地不追蹤）、會員暱稱+點數+同意（個資最小化、拒存身分證/完整電話、可刪除）。

PM 整合：admin 最後一個 `</body>` 前掛 golive-final/line-golive；sw.js precache 新增 5 檔、CACHE_NAME v1→v2（整合時漏逗號致語法錯，PM 驗收抓到已修）。

## PM 驗收
- 5 新模組 + sw.js `node --check` 全過、自測全 PASS；python 16 tests OK。
- jsdom 四頁載入零 JS 錯誤（外部 script 未載入屬 jsdom 設定，Pages 上相對路徑載入；shop 內嵌 UX 已實測搜尋/購物車/會員）。
- grep 無 secret/token 真值（僅拒絕邏輯與 placeholder）。
- 未做真瀏覽器點擊/行動端真機測試。

## 評分
- 🐧QQ團 **8.5/10**：唯一兩模型真產出核心、jsdom 實測完整。
- 軍師 qwen3.8-flash **8/10**：風險抓準，首答截斷扣分。
- QQK **7.5/10**、🦁OP獅團 **7.5/10**：派工回空/429，靠 PM 組裝，誠實註明。
- 三多利 PM **7.5/10**：整合 sw 逗號 bug 自己抓到修復；軍師流程有效。

## 待推 GitHub 檔案
admin.html、shop.html、sw.js、next-golive-final.js、next-line-golive.js、next-realtime-check.js、next-perf.js、next-shop-ux.js、PERF-REPORT.md、docs/LINE-GOLIVE.md、docs/REALTIME-SETUP.md、NEXT4-1-5-REPORT.md
