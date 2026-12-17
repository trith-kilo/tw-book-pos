# 夜間自動完成總結（2026-12-18 凌晨）

Jesus 睡前定案順序 1→2→3→5→7，每項完成後驗收除 bug。未推 GitHub，由 PM 統一處理。

## 分工（只用 free）
- 1 雲端同步邏輯：👹 NVIDIA Qwen4-35B
- 2 LINE 通知邏輯：🦸 AMD Qwen4-35B-A3B
- 3 網路書店邏輯：🦍 Kilo nemotron-3.5-lightning:free
- 5 進貨自動化邏輯：🦁 OP獅團 ~z-ai/glm-latest:free（第一次回空，加大 max_tokens 後交付）
- 7 財務串接邏輯：🦸 AMD Qwen4-35B-A3B
- 整合、介面、驗收：三多利 PM

## 1 雲端同步（後台「雲端同步」分頁）
- 同步檔方案：匯出全部 twBookPos 資料為同步檔，另一台匯入；策略：較新才套用／全部覆蓋／只補缺少，衝突與略過有回報。
- 誠實限制：無自有伺服器，不是即時雲端同步；傳檔可用雲端硬碟/GitHub Gist/隨身碟。Gist 自動同步需使用者自己的 token，本頁不保存 token。

## 2 LINE 通知（後台「LINE通知」分頁）
- 查證：LINE Notify 已於 2025-03-31 停服，現行方案為 LINE 官方帳號 + Messaging API，需 channel access token 與收件人 userId。
- 實作：客訂到貨（status=arrived）與低庫存自動產生通知清單，可複製訊息、匯出 Messaging API push payload JSON 交後端發送。
- 誠實限制：token 不放前端（會外洩），本頁不直接發送；正式發送需後端。

## 3 網路書店前台（shop.html）
- 24 本知識達文化書目錄、內嵌封面、搜尋、購物車（庫存上限）、下單表單（姓名/電話必填驗證）。
- 訂單存 localStorage `twBookPosShopOrdersV1`，後台「網路訂單」分頁可看、可標記完成。
- 誠實限制：同瀏覽器本機收單，跨裝置靠同步檔；正式上線需後端收單與金流。

## 5 進貨自動化（後台「進貨自動化」分頁）
- 低於安全庫存自動產生進貨單草稿，建議量 = 安全庫存×2 − 現庫存（最低 5），依供應商分組，成本依供應商折數。
- 可複製寄送內容（email/LINE 貼上）、存為進貨單草稿（status=draft）。
- 誠實限制：不代寄信，需自行寄送後再到進貨單驗收。

## 7 財務串接（後台「財務串接」分頁）
- 銷售匯出會計 CSV：日期、科目、借方、貸方、統編、發票號碼、備註；借 現金/銀行存款/應收帳款，貸 銷貨收入 + 銷項稅額（5% 拆分，借貸平衡）。
- 月結彙總：筆數、總額、未稅、稅額，可匯出月結 CSV。
- 誠實限制：通用 CSV 格式，匯入會計軟體前需核對科目對照。

## 驗收（主力驗收除 bug）
- 核心邏輯模擬全過：同步封裝/驗證/三種合併策略、LINE 訊息與 payload、購物車庫存上限與下單驗證、進貨草稿分組與折數成本、會計借貸平衡 1050=1050、月結稅額 50。
- DOM 模擬：後台 5 個新分頁面板都渲染出內容。
- JS node --check：admin 3 段、index 2 段、shop 1 段全過。
- python3 test_pos.py：7 tests PASS。grep 無 key。封面保留（admin/index 各 26 個 data:image 含示範、shop 24 本）。
- 修掉的 bug：整合腳本最初插進列印範本字串內的 `</body>`，已改插文件最後並重驗全過。

## 待 Jesus 早上處理
1. 實開 admin.html 點五個新分頁、shop.html 下一張測試單。
2. 確認後 PM 推 GitHub（admin.html、shop.html、OVERNIGHT-LOG.md、README.md）。
3. 若要真雲端同步/LINE 直接發送/網路收單，需決定後端方案（伺服器與 token 保管）。
