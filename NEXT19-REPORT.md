# NEXT19 執行報告（2026-12-22，待 PM 推版，線上 c48e6ce）

Jesus 定案：OP 不派工，驗收 C團 gpt-oss-120b＋QQ 代打，施工 R軍團 Nano Omni 補。
軍師孔明先審（qwen4 尖峰）→ 施工/交叉審（C團 42.9s、R軍團 16.1s cost0、QQ credit=0 終驗）→ 軍師複審。
自測：next19-core / next-ean13 / next-cas / next-import-partners / next-realtime-precheck(18) / next-logistics 全 PASS，
python 16 tests OK，四頁 inline script 語法 0 壞，secret grep clean。未做 Chrome 真點擊（PM 推版後回歸）。

## R1 前台 P1-3 ✅
- 找不到商品：validateCart 明確報錯列條碼、保留購物車，不靜默跳過（index 結帳）。
- saleId：時間+裝置標籤+隨機+序號，查既有 sales 碰撞有界重生 50 次，失敗中止結帳。
- ledger 口徑 v2：amount 含稅折後、qty 出負入正、ref/saleId 綁單、台北日期歸月；v1 相容不回填。定義在 next19-core.js LEDGER_SPEC。

## R2 銷退綁原單 ✅
- 必填原銷售單號；驗原單品項、累計可退（原售−已退）、退款上限＝原折後單價×qty（折扣比例分攤）。
- 歷史無原單：legacy 例外須原因＋核准人＋金額上限（≤1000萬），寫 audit；前端旗標非安全邊界（軍師註明）。
- 模組未載入 fail-closed 拒銷退。admin 銷退表單加原單號/例外欄位，ledger v2 綁 saleId。

## R3 多分頁 CAS ⚠️ 主路徑完成，殘餘 P0
- supabase-sync.js 與四頁內嵌副本：push 先讀遠端 version，逐列 PATCH `eq version` 條件更新，
  0 列＝衝突回清單不覆寫（force 須明確傳入），新列 POST version=1。
- next-cas.js：本機 rev 樂觀鎖＋storage 事件＋sbUpdate wrapper＋衝突文案（selftest PASS，未全面接入各分頁寫入）。
- 殘餘（軍師複審 P0-1/2）：next-backend/next-autosync 佇列 push 仍 merge-duplicates 覆寫，
  僅 version 改時間戳單調防倒退；autosync 開啟時仍可蓋 CAS。建議：autosync 佇列改 CAS 路徑或先唯讀觀察。
- 本機 localStorage 無真原子性，不宣稱解決；雙 profile 真實測待 Chrome 回歸。

## N1 供應商/客戶匯入 ✅
next-import-partners.js＋admin 供應商分頁 UI：範本下載、CSV dry-run 逐列錯誤、名稱+電話去重、
冪等重跑（更新不新增）、錯誤列跳過部分成功報告、損壞 JSON 擋下不覆寫。

## N2 真庫存前置 ✅（不匯入）
stockSchema＋dryRunStock 五類 gate（EAN 校驗/重複/負小數/未知條碼/缺列）＋diffHash，admin UI 只檢查。
實際匯入等 Jesus CSV，未匯假資料。

## N3 真 EAN-13 ✅
next-ean13.js：校驗碼、95 modules 編碼、SVG（guard bars/quiet zone）、58/80 標籤；
admin 標籤列印改真條碼，非法碼錯誤標籤不印假碼。24 本 ISBN 全過。實印掃碼待印表機實測。

## 並行
- V1 Realtime 假雙裝置預驗 18 項 PASS（next-realtime-precheck.js）；真機/真 Supabase/RLS/延遲未驗，待 Jesus 手機。
- V2 QQ 到期備案更新：~/workspace/proactivity/qq-free-expiry-backup-2026-12-21.md（OP 不派工版）。
- V3 電子發票評估：NEXT19-EINVOICE-EVAL.md，只評估未申請未綁卡。
- Discord 真送未做（Jesus 先停）。

## 待推檔
index.html, admin.html, mobile.html, shop.html, supabase-sync.js, next-backend.js, next-autosync.js,
next19-core.js, next-ean13.js, next-cas.js, next-import-partners.js, next-realtime-precheck.js,
sw.js（CACHE v7＋precache 新模組）, NEXT19-REPORT.md, NEXT19-EINVOICE-EVAL.md, NEXT19-REALTIME-PRECHECK.md
建議 commit：NEXT19 R1-R3+N1+N2pre+N3+V1pre (OP off, C+QQ verify, R build)，rollback c48e6ce。
備份：*.bak-next19（index/admin/mobile/shop/sw/supabase-sync/next-backend/next-autosync）。

## 未完成/誠實標
Chrome 真點擊回歸未做；R3 autosync 佇列 CAS 未閉（P0-1）；銷退併發非原子（單人操作）；
折後分攤尾差未明訂；V1 真雙裝置待手機；N2 匯入等 CSV；EAN 實印掃碼未驗；電子發票未申請。
軍師複審結論：「可合併不是可放量」，測試營運定位不變。
