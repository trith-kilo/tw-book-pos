# NEXT25 PM 總報告 — 照序全做（2026-12-24 17:37 Jesus 定案）
線上 a11ca49 NEXT24 FIX2，測試營運，V1 閘門 NO-GO，未推 GitHub（主代理處理）、未真送未綁卡未收款。

## 軍師 plan（尖峰 qwen4-35b-a3b，34.3s）
P0：前台離線庫存快照唯讀、搜尋鍵盤導航；後台 CSV 匯入器預覽差異不寫半筆、庫存異動日誌 append-only。
P1：購物車草稿、大字全頁、低庫存警示徽章、報表 CSV 匯出。模擬模式常駐標記。
未驗四項本機驗法：430 裝置矩陣、console 0 error、150% 縮放、SW 版號 skipWaiting+clientsClaim。
閘門建議三級 G0/G1/G2，G2 正式營運仍 NO-GO（PM 採納精神，閘門口徑不變）。

## 顧問（替代，真 C/GPT 待 Jesus Chrome）
G團 Gemini 主模型 503、備援 gemini-3.8-flash 120s timeout，無意見，未假裝問過。

## 全團派工（20 active，call.py，usage 已 record）
軍師 plan 成功。18 團主題派工 16 成功（chatanywhere/cloudflare/modelscope/amd/nvidia/kilo/workbuddy/requesty/groq/cohere/vercel/alibaba/inferbase/dahl/kado/dlnew），
openrouter 主模型失敗、備援 lightning 空回；zai 主模型 429、備援 glm-4.5 成功。合計成功回覆軍師+17 團；G團/OP獅失敗。
要點採納：Kilo 指 430 落在 375 規則外須補斷點；ChatAnywhere IME guard；C團事務/預覽一致；Kado 模擬標記常駐文字明示。

## PM 落地（四頁 .bak-next25，sw v12→v13）
NEXT25 工具（F4 或 NEXT25 鈕，?n25=0 停用）：
- 模擬模式常駐標記「未收款・未開立發票・不真送」
- `/` 聚焦搜尋（IME 組字不攔、輸入欄內不攔）
- 表單草稿 localStorage 保存/還原/清除（不存 password，400ms debounce）
- CSV 檔案預覽不寫入（表頭/列數/欄數不一致列號，>5MB 攔擋）
- 庫存異動日誌 append-only 本機（seq/ts/SKU/qty，匯出 JSON，不改庫存）
- 驗證助手：視窗寬/窄版判定/字體/連線/錯誤環/SW/水平溢出（補窄版/console/150%/SW 本機可驗部分）
- ≤430px CSS：body 底部避讓、table 橫捲、按鈕 40px；150% overflow-wrap

## 交叉審（禁同模型）
C團 gpt-oss PASS（風險：localStorage 容量、CSV 記憶體→已採納 5MB 上限）。
QQ dps FAIL（閘門 NO-GO、逐項證據缺）採納閘門不放行。
軍師複審：功能 PASS 有條件，閘門 NO-GO。

## 驗證
regression next20 PASS=30 FAIL=0（含 secret grep 190 檔乾淨、test_pos 16 tests）。
next21-ui 48/51，3 P1 FAIL 為既有 getElementById 無著落（demoProducts/barcodeInput，bak 檔同在，非 NEXT25 引入）。
NEXT25 JS 四頁 syntax OK，sw.js syntax OK。
未驗：真 Chrome 四頁點擊、≤430 實機、console 真機、150% 版面、SW 升級實機（無瀏覽器，不宣稱通過；驗證助手供真機自檢）。

## 待 Jesus 三項
真庫存 CSV、真雙裝置、電子發票定案。推版主代理，rollback a11ca49/.bak-next25。
