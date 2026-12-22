# MODULE-REGISTRY — 模組登錄表（NEXT20 B1，2026-12-22）

掃描範圍：專案根目錄 `next*.js` 全列（腳本比對差集須為 0，見文末驗證指令）。
風險分級：**R0 唯讀/純邏輯**、**R1 可逆寫（本機 localStorage，可備份還原）**、**R2 不可逆或對外（雲端覆寫/真送/批次匯入/清資料）**。
**R2 規則：需軍師＋Jesus 核准、預設 dry-run 先出 diff、無契約（A1）不許新增寫入。**
owner 未指派者派工時由 PM 填入並更新本表；審查席位依 TEAM-MATRIX.md 禁同模型自審。

## R2 清單先行（不可逆/對外，動工前必核准）

| 模組 | 類別 | 風險 | owner 團 | 寫入邊界 | 主要 localStorage key |
|---|---|---|---|---|---|
| `next-ai-llm.js` | AI | R2 | PM（未指派，派工時填） | 對外 LLM 呼叫+設定（含 session 讀取） | twBookPosAiLlmConfigV1、twBookPosSupabaseSessionV1 |
| `next-autosync.js` | 同步 | R2 | PM（未指派，派工時填） | 雲端覆寫 tw_book_pos_sync（佇列 merge-duplicates，NEXT19 殘餘 P0） | twBookPosBackendConfigV1、twBookPosBackendQueueV1、twBookPosCatalogV1 |
| `next-backend.js` | 同步 | R2 | PM（未指派，派工時填） | Supabase REST 寫入/佇列 | twBookPosBackendConfigV1、twBookPosBackendQueueV1、twBookPosCatalogV1 |
| `next-discord.js` | 通知 | R2 | PM（未指派，派工時填） | 對外真送（現停，Jesus 2026-12-20 定案） | twBookPosDiscordConfigV1、twBookPosSupabaseSessionV1 |
| `next-einvoice-p0.js` | 發票 | R2 | PM（未指派，派工時填） | 電子發票佇列（對外前置） | twBookPosEInvoiceQueueV1、twBookPosEInvoiceTrackV1 |
| `next-einvoice.js` | 發票 | R2 | PM（未指派，派工時填） | 電子發票對外（未介接財政部） | twBookPosEInvoiceConfigV1、twBookPosSupabaseSessionV1 |
| `next-golive-final.js` | 上線 | R2 | PM（未指派，派工時填） | 上線最終檢查/模式切換 | twBookPosBackupMetaV1、twBookPosCatalogV1、twBookPosOperationModeV1 |
| `next-golive-p0.js` | 上線 | R2 | PM（未指派，派工時填） | 清示範工具 | twBookPosCatalogV1、twBookPosSettingsV1、twBookPosSuppliersV1 |
| `next-golive.js` | 上線 | R2 | PM（未指派，派工時填） | 清示範資料/真庫存匯入檢查/模式切換 | twBookPosCatalogV1、twBookPosOperationModeV1、twBookPosSalesV1 |
| `next-import-partners.js` | 匯入 | R2 | R軍團（NEXT19） | 供應商/客戶匯入寫入（dry-run 先行） | twBookPosCustomersV1、twBookPosSuppliersV1 |
| `next-import-wizard.js` | 匯入 | R2 | PM（未指派，派工時填） | 批次匯入寫 catalog/customers/ledger/suppliers | twBookPosCatalogV1、twBookPosCustomersV1、twBookPosLedgerV1 |
| `next-invoice-import.js` | 匯入 | R2 | PM（未指派，派工時填） | 進貨發票匯入寫 catalog/進貨單/倉庫 | twBookPosCatalogV1、twBookPosInvoiceImportsV1、twBookPosPurchaseOrdersV1 |
| `next-line-deploy.js` | 通知 | R2 | PM（未指派，派工時填） | LINE 部署/對外設定 | twBookPosLineDeployV1 |
| `next-line-golive.js` | 通知 | R2 | PM（未指派，派工時填） | LINE 上線/對外 | twBookPosLineGoliveV1 |
| `next-line-wizard.js` | 通知 | R2 | PM（未指派，派工時填） | LINE 設定精靈（含 session） | twBookPosLineConfigV1、twBookPosLineWizardV1、twBookPosSupabaseSessionV1 |
| `next-line.js` | 通知 | R2 | PM（未指派，派工時填） | LINE 對外真送（帳號未建立） | twBookPosLineConfigV1、twBookPosSupabaseSessionV1 |
| `next-notify-center.js` | 通知 | R2 | PM（未指派，派工時填） | 通知 outbox（真送路徑） | twBookPosNotifyOutboxV1、twBookPosPointsLedgerV1、twBookPosStockAlertStateV1 |
| `next-realtime.js` | 同步 | R2 | PM（未指派，派工時填） | Supabase Realtime/雲端寫入 | twBookPosBackendConfigV1、twBookPosBackendQueueV1、twBookPosCatalogV1 |
| `next-telegram.js` | 通知 | R2 | PM（未指派，派工時填） | Telegram 對外（token 外洩未撤銷確認，禁用） | twBookPosSupabaseSessionV1、twBookPosTelegramConfigV1 |
| `next12-stock-import.js` | 匯入 | R2 | 🐧QQ團 | 真庫存匯入（等 Jesus CSV，未匯） | — |

## R1 模組

| 模組 | 類別 | 風險 | owner 團 | 寫入邊界 | 主要 localStorage key |
|---|---|---|---|---|---|
| `next-audit-log.js` | 稽核 | R1 | PM（未指派，派工時填） | append-only audit log（本機） | twBookPosAuditLogV1 |
| `next-backup-perf.js` | 備份 | R1 | PM自寫（QQK空回） | 備份設定/索引（本機，快照下載） | twBookPosBackendConfigV1、twBookPosBackendQueueV1、twBookPosBackupMetaV1 |
| `next-cas.js` | 同步 | R1 | R軍團（NEXT19） | 本機 rev 樂觀鎖（sbUpdate wrapper 觸雲端時升 R2 路徑） | — |
| `next-dashboard.js` | 報表 | R1 | PM（未指派，派工時填） | 本機偏好/唯讀資料彙總 | twBookPosCatalogV1、twBookPosLedgerV1、twBookPosSalesV1 |
| `next-logistics.js` | 物流 | R1 | 五團蜂巢（NEXT18） | 出貨/揀貨寫 shipments/ledger/catalog 庫存 | twBookPosCatalogV1、twBookPosLedgerV1、twBookPosShipmentsV1 |
| `next-marketing-schedule.js` | 行銷 | R1 | PM（未指派，派工時填） | 排程寫本機（真送另走通知 R2） | twBookPosMarketingSchedulesV1、twBookPosMembersV1 |
| `next-multistore.js` | 門市 | R1 | PM（未指派，派工時填） | 門市/員工切換寫本機狀態 | twBookPosCatalogV1、twBookPosCurrentStaffV1、twBookPosCurrentStoreV1 |
| `next-realtime-check.js` | 同步 | R1 | PM（未指派，派工時填） | 檢查開關寫本機 | twBookPosRealtimeCheckEnabledV1 |
| `next-realtime-status.js` | 同步 | R1 | PM（未指派，派工時填） | 狀態面板（連線測試唯讀） | twBookPosBackendConfigV1、twBookPosSupabaseSessionV1 |
| `next-safety-stock.js` | 庫存 | R1 | 五團蜂巢（NEXT17） | 採購草稿寫 purchaseOrders/warehouse | twBookPosCatalogV1、twBookPosPurchaseOrdersV1、twBookPosSalesV1 |
| `next-scan-stocktake.js` | 庫存 | R1 | PM（未指派，派工時填） | 盤點寫 stocktakes/ledger/catalog | twBookPosCatalogV1、twBookPosLedgerV1、twBookPosStocktakesV1 |
| `next-shop-ux.js` | 書店 | R1 | PM（未指派，派工時填） | 會員狀態寫本機 | twBookPosCatalogV1、twBookPosSalesV1、twBookPosShopMemberV1 |
| `next11-insights-ui.js` | 報表 | R1 | PM（未指派，派工時填） | UI 狀態/角色寫本機 | twBookPosCatalogV1、twBookPosRoleV1、twBookPosSalesV1 |
| `next11-preorder-ui.js` | 客訂 | R1 | PM（未指派，派工時填） | 客訂寫 preorders | twBookPosOtherV1、twBookPosPreordersV1、twBookPosRoleV1 |
| `next-contract.js` | 契約 | R1 | AMD+R軍團（NEXT20 A1施工） | 統一寫入層/schema 驗證/dry-run diff（寫入經此層，R2 模組經此仍屬 R2） | — |

## R0 模組

| 模組 | 類別 | 風險 | owner 團 | 寫入邊界 | 主要 localStorage key |
|---|---|---|---|---|---|
| `next-ai.js` | AI | R0 | PM（未指派，派工時填） | 純邏輯/建議 | — |
| `next-drill-next5.js` | 演練 | R0 | PM（未指派，派工時填） | 影子唯讀 diff，影響列數=0 | — |
| `next-ean13.js` | 條碼 | R0 | R軍團（NEXT19） | 編碼/SVG 純函數 | — |
| `next-forecast.js` | 報表 | R0 | PM（未指派，派工時填） | 唯讀預測 | twBookPosCatalogV1、twBookPosSalesV1 |
| `next-golive-drill.js` | 演練 | R0 | PM（未指派，派工時填） | 匯入演練/檢查（唯讀） | twBookPosCatalogV1、twBookPosCustomersV1、twBookPosSalesV1 |
| `next-import.js` | 匯入 | R0 | PM（未指派，派工時填） | CSV 解析驗證純邏輯，不碰 storage | — |
| `next-insights.js` | 報表 | R0 | PM（未指派，派工時填） | 唯讀洞察 | — |
| `next-isbn-lookup.js` | 書目 | R0 | PM（未指派，派工時填） | 查詢（對外讀取，無寫入） | — |
| `next-member-orders.js` | 書店 | R0 | PM（未指派，派工時填） | 唯讀查詢 | twBookPosShopOrdersV1 |
| `next-migration.js` | 遷移 | R0 | PM（未指派，派工時填） | 遷移計畫純邏輯 | — |
| `next-mobile.js` | 手機 | R0 | PM（未指派，派工時填） | 純邏輯片段 | — |
| `next-notify-readiness.js` | 通知 | R0 | PM（未指派，派工時填） | 就緒檢查，不真送 | twBookPosNotifyOutboxV1、twBookPosSupabaseSessionV1 |
| `next-p0-drill-stock.js` | 演練 | R0 | 🐧QQ團 | 真庫存演練包（dry-run） | — |
| `next-p0-migration-drill.js` | 演練 | R0 | PM（未指派，派工時填） | 遷移/Realtime 順序演練 dry-run | twBookPosCatalogV1、twBookPosSalesV1 |
| `next-perf.js` | 效能 | R0 | PM（未指派，派工時填） | 量測/lazy 圖片 | — |
| `next-preorder-track.js` | 客訂 | R0 | PM（未指派，派工時填） | 唯讀追蹤 | twBookPosPreordersV1 |
| `next-pwa.js` | PWA | R0 | PM（未指派，派工時填） | SW 註冊/安裝提示 | — |
| `next-realtime-precheck.js` | 演練 | R0 | R軍團（NEXT19） | 假雙裝置 node 模擬 | twBookPosCatalogV1、twBookPosSalesV1 |
| `next-sw-rollback-check.js` | PWA | R0 | PM（未指派，派工時填） | SW 回滾本機模擬 | — |
| `next11-isbn-ui.js` | 書目 | R0 | PM（未指派，派工時填） | 唯讀 UI | twBookPosCatalogV1 |
| `next12-acceptance.js` | 驗收 | R0 | PM（未指派，派工時填） | 驗收檢查唯讀 | twBookPosCatalogV1、twBookPosCustomersV1、twBookPosLedgerV1 |
| `next12-migration.js` | 遷移 | R0 | PM（未指派，派工時填） | 遷移計劃 dry-run 純函數 | twBookPosBackendConfigV1、twBookPosBackendQueueV1、twBookPosBackupMetaV1 |
| `next12-rls-check.js` | 安全 | R0 | PM（未指派，派工時填） | RLS 本機模擬預檢 | — |
| `next19-core.js` | 核心 | R0 | R軍團（NEXT19施工） | 銷退/ledger 規格純邏輯（寫入由四頁執行） | twBookPosDeviceTagV1 |
| `next20-regression.js` | 測試 | R0 | C團（NEXT20 A2施工） | 推版前回歸彙整（selftest/不變量/語法/secret/差集/python），不連網不寫資料（假 storage） | — |
| `next21-ui-regression.js` | 測試 | R0 | NEXT21 V2施工 | 四頁靜態+假DOM UI回歸（語法/關鍵元素/分頁/540·1534 CSS/模組引用），不連網不寫資料 | — |
| `next21-reconcile.js` | 測試 | R0 | NEXT21 R1施工 | 種子固定模擬銷貨→銷退→ledger→庫存四向對帳抽樣+差異分類，不連網不寫資料 | — |
| `next21-master-cleanse.js` | 主檔淨化 | R0 | NEXT21 R2施工 | 供客主檔淨化 dry-run（正規化建議/去重候選/例外佇列/前後合格率/audit 結構），唯讀不寫真資料，套用另走 R2 核准+備份 gate | — |

## 非 next-* 但同等管制

- `supabase-sync.js`：R2 雲端同步主路徑（CAS 條件更新，NEXT19 R3）。
- 四頁 inline（index/admin/mobile/shop）：結帳、銷退綁原單、庫存異動屬 R1–R2，銷退/清資料比照 R2 核准。
- `sw.js`：R1（快取版號，推版必 bump，見 docs/SW-ROLLBACK.md）。

## 差集驗證（Gate）
```bash
cd ~/workspace/kilo-team/project/tw-book-pos
comm -3 <(ls next*.js | sort) <(grep -oE '`next[0-9a-z-]*\.js`' MODULE-REGISTRY.md | tr -d '`' | sort -u)
# 輸出須為空（差集 0）
```

分類依據：2026-12-22 腳本掃描 setItem/fetch/Supabase/key 引用＋模組檔頭用途，PM 判定；
模組新增寫入路徑時必須同步更新本表，否則視為未登錄寫入、退回。
