# NEXT13 Plan：ff 標籤全面中文化（2026-12-18 20:31 Jesus 定案）

## 起因
Chrome 回歸三項 2 PASS 1 FAIL：標籤/採購分頁 `ffLabelProduct:`、`ffLabelCopies:` 未中文化。
PM 全站盤點可見 `<label>ffXxx:` 殘留：admin.html 19 處、index.html 25 處（index 含客訂 6 處未修）、shop.html/mobile.html 0 處。

## 軍師孔明 plan（百鍊 deepseek-v4.1-flash-1214，週五晚離峰 5 折，max_tokens 2048）
- 🦸 AMD 超人 Qwen3.8-Flash-Next：先修標籤/採購，再清 admin.html 19 處，只改文字節點。
- 👹 NVIDIA 惡魔 Qwen4：清 index.html 25 處，依會員/促銷/點數/客訂/倉庫/調撥/標籤/發票分批；不碰 id/name/localStorage。
- 🦁 OP獅團 nano-omni 代打（glm 429）：rendered DOM 掃描 + diff gate，抓殘留與屬性誤改。
- 🐧 QQ團 dps：審譯名自然度（軍師首答後段截斷，PM 補此分工，誠實註明）。
- 🦍 Kilo：暫停，未派工。

## 紅線
只改 `<label>` 可見文字；id、name、value、localStorage key、JS 邏輯一律不動。譯名依欄位語意（pointsPerDollar 預設 100 = 每滿 X 元累 1 點；pointValue = 每點折抵元）。

## 驗收門檻（PM）
1. 四頁可見 `<label>ffXxx:` 殘留 = 0。
2. 改動前後 id 集合 diff = 0；localStorage key 集合 diff = 0。
3. admin/index inline scripts node --check 全 PASS；python 16 tests OK；grep 無真 secret。
4. 誠實限制：subagent 無瀏覽器，真 Chrome 回歸（標籤/採購分頁中文）待 parent 執行後才算封版；未推 GitHub 前先回報。
