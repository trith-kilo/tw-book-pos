# FLOAT-SYNC-FIX3 報告（2026-12-21 第三輪，佈局表）

第二輪 fb4a0be 後 Chrome 1534×901 仍 FAIL：即時膠囊壓雲端條與書名、雲端條貼底、展開連線設定超出視窗儲存鈕被裁不可捲；後台自動同步壓 Realtime 條、資料匯入壓儲存 URL 鈕、膠囊與多店鈕壓雲端條兩端。
根因：多個 fixed 元件各自定位同角落同 bottom 重疊，前兩輪只調 bottom 未做整體佈局。
備份：四頁＋8 支 js *.bak-floatfix3。

## 浮動元件佈局表（盤點）
| 元件 | 注入源 | 欄 | 順序(下→上) | 寬上限 | z-index |
|---|---|---|---|---|---|
| sbSyncPanel 雲端同步 | supabase-sync.js/四頁內嵌 | 右 | 1 | 280 | 10010 |
| realtimeBadge 即時膠囊 | next-realtime.js/內嵌 | 右(手機左) | 2 | 260 ellipsis | 10011 |
| twMsFloatBtn 多店/權限 | next-multistore.js/內嵌 | 右 | 3 | auto | 10013 |
| tw-dash-fab 報表 | next-dashboard.js/內嵌 | 右 | 4 | auto | 10014 |
| lineFab LINE小幫手(shop) | shop.html | 右 | 5 | auto | 10015 |
| twMsPanel 多店面板 | next-multistore.js/內嵌 | 右 | 6 | min(420,100vw-24) | 10016 |
| realtimeBadge明細 | next-realtime.js | 右(手機左) | 7 | 280 | 10012 |
| AI客服浮窗(shop) | shop.html npShopAi host | 右 | 8 | min(320,100vw-24) | 10009 |
| autoSyncPanel 自動同步 | next-autosync.js/內嵌 | 左 | 1 | min(320,100vw-24) | 10010 |
| impWiz-panel 資料匯入(後台) | next-import-wizard.js/內嵌 | 左 | 2 | min(340,100vw-24) | 10011 |
| rtStatusPanel Realtime狀態 | next-realtime-status.js/內嵌 | 左 | 3 | 300 | 10012 |
| backupPerfPanel 備份效能 | next-backup-perf.js/內嵌 | 左 | 4 | 300 | 10013 |
| n15Fab 功能鈕(手機≤640) | NEXT15 內嵌 | 右 | sbSync之上 | auto | 9999(原) |
| mobile 底部導覽列 | mobile.html nav | 全寬底 | 基準 | 100vw | 原 |

## 修法
- 四頁尾加 FLOAT-SYNC-FIX3 CSS＋JS 堆疊引擎：左右欄依各元件實際高度由下往上排 bottom（gap 8、底邊離視窗底 12px，mobile 導覽列存在時基準=導覽高+12），任兩元件不重疊。
- 展開面板 max-height calc(100dvh-32px)、overflow-y auto、overscroll contain；同欄總高超視窗時引擎壓縮面板 max-height（最小 120）讓整欄放得下，儲存鈕捲動可達。
- 重排觸發：DOMContentLoaded、resize、click 後 50/350ms、MutationObserver(childList)、2 秒 interval、300/1200/3000ms 補排（晚注入面板）。
- 手機 ≤640：badge/明細移左欄、n15Fab 入右欄 sbSync 之上、NEXT15 收合邏輯未動、badge 限寬 44vw；sbSync 52vw、autoSync 46vw。
- 注入源 js 一致：next-realtime-status/next-backup-perf bottom:0→12 left:12；next-multistore 按鈕/面板、next-dashboard 報表鈕、next-import-wizard 改 right/left:12 bottom:12 基準（實際堆疊由引擎排）。
- body padding-bottom 桌面 120、手機 200，卡片捲到底不被壓。

## 流程
- 軍師孔明 plan（百鍊 qwen4-35b-a3b 尖峰；首呼 256 token reasoning 吃滿回空，加大 2048 重試 12.0s 成功）：左右堆疊欄、面板互斥/限高可捲、驗收判準 rect.bottom<=innerHeight-12 且欄間不相交。採納堆疊欄；手機全收斂單一 FAB 未採（NEXT15 已有功能鈕，改版風險大）。
- 🦍 Kilo super-vl:free 版面審：90 秒逾時，只完成讀檔探索無結論（誠實標記），PM 施工。
- 軍師複審 78/100：假 DOM 非真排版、輪詢抖動、iOS dvh、觸控捲軸、窄版熱區未驗，須真 Chrome 截圖驗收。

## 實測
- 四頁 inline JS 語法 index 12/admin 35/shop 16/mobile 11，bad=0；8 支 js node --check OK。
- python test_pos.py 16 tests OK。
- 堆疊引擎假 DOM 量測（視窗 901）：展開雲端面板 620 時右欄 sbSync 底距12/badge 640/多店 674/報表 718，無重疊；面板 850 時壓縮至 755，頂邊 12、底距 12、無重疊 PASS。左欄 autoSync 12/匯入 64/rtStatus 112/backup 420 無重疊。
- 本機無 headless Chrome/jsdom，真 bounding rect 靠主代理推版後 Chrome 回歸 1534×901 前台＋後台展開連線設定捲到儲存鈕、手機窄版。
- secret 掃描：命中皆拒存守門字串，無真 secret/token/webhook；publishable key 前端公開。

## 待推檔案（10 檔，主代理瀏覽器上傳）
index.html、admin.html、shop.html、mobile.html、next-multistore.js、next-dashboard.js、next-import-wizard.js、next-realtime-status.js、next-backup-perf.js、FLOAT-SYNC-FIX3-REPORT.md
建議 commit：`FLOAT-SYNC-FIX3 float layout table: left/right stack engine, no overlap`
可回滾 fb4a0be。

## 未驗證
- 真 Chrome 視覺/點擊（推版後回歸：前台膠囊不壓雲端條/書名、雲端條底距≥12、展開連線設定可捲儲存鈕可達、後台左欄不重疊、手機功能鈕）。
- iOS Safari dvh/觸控捲軸、真登入 refresh、多分頁 CAS（同前）。
- 第 1 階未過 Chrome 回歸前不進第 2 階後台驗收。
