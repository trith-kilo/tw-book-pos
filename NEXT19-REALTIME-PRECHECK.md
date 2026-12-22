# NEXT19 V1 假雙裝置預驗（Realtime 預檢，2026-12-22）

目的：Jesus 手機真雙裝置實測前，先盤點現況並以 node 假雙端模擬驗證本機邏輯，把真機時間留給只有真機才能驗的項目。
**誠實狀態：本文件與預驗腳本 PASS ≠ 雙裝置實測 PASS。真 Supabase 連線、RLS、publication、真延遲、手機瀏覽器行為皆未驗（見第 5 節）。**

## 1. 現況盤點（2026-12-22 讀檔＋實跑自測）
| 檔案 | 角色 | 自測實跑結果 |
|---|---|---|
| `next-realtime.js`（1,357 行） | Phoenix Channels 訂閱 `tw_book_pos_sync` 的 postgres_changes，套用到 localStorage；防迴圈五重（own-upload echo、same-value、autosync meta hash 同步、stale、dirty 不覆蓋）；DELETE 只計數不刪；join ref 區分心跳回覆；斷線指數退避重連（上限 60 秒）；token 過期主動 refresh | `node next-realtime.js` ALL PASS (85) |
| `next-realtime-status.js`（751 行） | 狀態面板＋testConnection（session→設定→WS→phx_join 逐段判讀，逾時 1–30 秒 clamp，secret key 拒絕，key 遮罩不洩 token） | ALL PASS (10) |
| `next-realtime-check.js`（225 行） | 開通清單面板＋冪等 publication 開通/回滾 SQL＋`shouldApplyRemote` 防舊覆蓋；**其開關未接線到 next-realtime.js 套用路徑**（既有已知事項，實測勿拿面板開關當停用手段） | self-test PASS |
| `supabase-sync.js`（523 行） | REST push/pull snapshot（整包 key-value、version 恆 1）、登入/refresh、401 重試一次；collectLocal 只收 `twBookPos*` 且排除 session/config/queue | ALL PASS (4) |
| `docs/REALTIME-DUAL-DEVICE-LOG.md` | 12 項雙裝置實測紀錄表（空白未測）：門檻同步 ≤3 秒、重連 ≤30 秒、衝突/重複/倒退 = 0 | 未填（待真機） |

已知架構限制（判讀勿誤判、勿掩蓋）：整包 blob 後上傳者可能蓋掉先者（併發不同書也會互蓋）；`version` 恆 1 無排序意義，LWW 靠裝置時鐘 `updated_at`（校時重要）；離線漏事件無 replay，須 pull/重新整理追平；列 DELETE 不傳播（刪書靠 blob UPDATE）；autosync 上傳 debounce 3 秒＋realtime 套用 debounce 0.8 秒，端到端正常帶約 4–8 秒，**≤3 秒門檻依現行設定預期可能 FAIL**，真機前須先裁示門檻或 debounce（紀錄表第 0 節已註明，測後放寬不算 PASS）。

## 2. 假雙端模擬（已寫、已跑）
檔案：`next-realtime-precheck.js`（新增，只讀 require `next-realtime.js`，不改既有程式、不連網）。
設計：兩個獨立 mem storage＋兩個 `createRealtime` 實例＋各自 mock WebSocket 與手動 timer；假雲端 bus 模擬 autosync 上傳後 Realtime 廣播給所有訂閱者（含上傳者 echo）；publish 前先建 autosync baseline（meta hash 與本機值一致），否則遠端會被判 dirty——此為真機前置條件的縮影。

實跑：`node next-realtime-precheck.js` → **ALL PASS (18)**，涵蓋：
1. 雙假裝置各自 phx_join→subscribed，storage/socket 完全獨立。
2. A 改庫存 10→9，B 套用（appliedCount=1）；A 自身 echo 被 own-upload 跳過。
3. B 新增銷售，A 反向套用（雙向通）。
4. 舊 updated_at 重播被 stale 跳過，不倒退。
5. B 本機 dirty 未上傳時遠端不覆蓋（skippedDirty）。
6. DELETE 只計數不刪本機；session key 非 syncable 不被覆寫。
7. 連改 20→21→22 debounce 合併，B 收斂 22、onRemoteApplied 只呼叫一次。
8. B 斷線→reconnecting→新 socket 重連→subscribed；斷線期間漏掉的更新**不會自動 replay**（停在舊值，限制確認），手動 pull 後追平。
9. 收尾 A/B 值一致。

可自動化程度：本機邏輯（套用/跳過判讀、debounce、重連排程、echo 防護）已可全自動回歸，建議納入每階推版前 node 自測清單。不可自動化：真 WS 連線與 RLS 權限、publication 是否開通、真實延遲分段（編輯→上傳→接收）、手機瀏覽器背景/鎖屏行為、雙裝置時鐘偏差、GitHub Pages 實際載入版本。

## 3. 雙 profile 預驗步驟（真機前，桌機可先做）
同瀏覽器兩分頁共用 localStorage，禁止當雙裝置；用兩個瀏覽器 profile（或一般＋無痕）模擬：
1. Profile A、B 各開網站版同一頁（建議 admin.html），各以店用帳號登入，確認 Realtime 面板顯示「已訂閱」（密碼不寫入任何紀錄）。
2. 兩邊先手動同步/重新整理建 baseline，記錄起始 applied/skipped 各計數。
3. 依 `docs/REALTIME-DUAL-DEVICE-LOG.md` 12 項逐項操作（測試標記 RT-TEST-*，不動真庫存/不產生真銷售單），每項記三段時間（編輯完成→上傳完成→接收更新）與計數增量。
4. 重連專項：B 關網路 30 秒，期間 A 改一筆，B 恢復後量重連秒數與是否自動追平；未追平走手動 pull 並記錄（預期行為，見預驗第 8 項）。
5. 登出 B 後 A 再改一筆，B 不應收到（RLS 證據）；重新登入追平。
6. 清理測試資料回 baseline，填紀錄表總判定；結果回填 runbook 第 7 節與 `docs/REALTIME-SETUP.md`。

## 4. 真機（Jesus 手機）待驗清單
- [ ] 手機開 mobile.html/admin.html 登入店用帳號，面板「已訂閱」；桌機改、手機不重整收到（量秒數）。
- [ ] 手機改、桌機收到（反向）。
- [ ] 手機鎖屏/切背景 1 分鐘後回前景，是否自動重連並追平（漏事件 pull 路徑）。
- [ ] 手機切行動網路/Wi-Fi 互換，斷線重連秒數。
- [ ] 手機窄版版面下狀態面板不裁切、可讀。
- [ ] 兩裝置校時確認（自動時間開啟），記錄時鐘偏差。

## 5. 未驗項（明列，不宣稱通過）
- 真 Supabase Realtime 連線與 publication 開通狀態（SQL 已實跑紀錄在案，但本預驗未連線複核）。
- RLS 對 anon/未登入的實際阻擋（需真機登出專項）。
- 端到端延遲是否達 ≤3 秒門檻（架構預估 4–8 秒，可能 FAIL，待門檻裁示）。
- Jesus 手機真雙裝置全項（第 4 節）、雙 profile 12 項（第 3 節）皆未執行。
- 併發整包 blob 互蓋的實際發生率（已知限制，量測不列 PASS 門檻）。
