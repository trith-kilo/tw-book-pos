# NEXT7 書籍系統下一階段報告（2026-12-18）

流程：PM 先想問題 → 軍師百鍊 dpsV4.1 F（deepseek-v4.1-flash，custom.bailian）審查 → 工程 → 軍師複審 → PM 總驗收。未推 GitHub。

## 軍師審查（先審）
- Discord：webhook URL 即憑證，只放 secret、遮罩、test/prod 分離、限流 429 Retry-After、失敗佇列。
- 訂單通知：outbox + event 冪等鍵（order_id+event_type）、重試退避、訊息只放訂單號/品項、個資遮罩。
- 庫存預警：轉換觸發、alert 冷卻、聚合、防告警風暴。
- 點數：append-only 總帳、冪等鍵、退款沖回、伺服器計算、日上限防刷。
- 驗收必含重送/限流/secret/PII/點數重放。

## 軍師列目前缺少什麼（優先順序）
總判斷：可展示、不可正式營運。
- **P0 上線阻塞**：真庫存初始化+示範資料清除；localStorage→Supabase 單一真相源（遷移/衝突/備份）；RLS/角色/稽核/金鑰管理；電子發票真介接+金流對帳；真瀏覽器 E2E 驗收；通知真送實測。
- **P1 營運穩定**：進銷存完整規則（退貨/盤差/預留/成本）；預測回測；PWA 離線佇列；監控告警+備份演練；SOP/客服/個資同意；正式環境 CI/CD 分環境。
- **P2 優化**：體驗與行銷功能（軍師首答截斷，未展開）。

## 完成
1. **Discord 真送準備**：webhook 已建（知識達文化 #通知），URL 未入系統；`docs/DISCORD-SETUP.md` 部署步驟齊（Edge secret→deploy→前端填 Edge URL）。誠實：未部署 Edge、未設 secret、未真送。
2. **訂單通知整合**：`next-notify-center.js` outbox，`orderId:newOrder` 冪等、flush 重試 5 次→dead、通知無個資；admin 通知中心面板掛載。
3. **庫存預警**：正常→低庫存轉換觸發、6 小時冷卻、聚合清單。
4. **會員點數**：append-only 總帳、冪等鍵、退款沖回、餘額流水推導、單日加點上限 1000、點數不足擋。
5. **總驗收 50 筆**：sim 50 筆入 outbox 50 筆（重送不增）、總額 NT$119,710、客戶姓名未外洩。

## PM 驗收
- `node --check` + 自測 PASS（冪等/重試/冷卻/點數沖回/上限）。
- python 16 tests OK；grep 無真 webhook URL/secret。
- 軍師複審 88/100（上線信心 78）：剩餘風險 DB unique 約束、backoff/DLQ 告警、點數原子扣打。
- 誠實限制：本機 localStorage 冪等非 DB 約束；Discord 未真送；未真瀏覽器點擊。

## 評分
- 軍師 dpsV4.1 F（百鍊）8.5/10：審查完整、缺口優先序清楚；首答 reasoning 吃 token 需加大 max_tokens。
- 工程 8/10、PM 7.5/10（真送與真點擊仍缺）。

## 待推 GitHub 清單
next-notify-center.js、admin.html、NEXT7-REPORT.md
