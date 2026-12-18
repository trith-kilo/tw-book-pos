# NEXT14 前台跑版修正報告（2026-12-18 20:37 CST）

Jesus：前台版形實開 Chrome 修正跑版。軍師孔明 plan → 派團施工（Kilo 暫停）→ 軍師複審＋🐧QQ團 dps 審 → PM 審收。**未推 GitHub**，真 Chrome 由 parent 實測。

## 軍師孔明 plan（百鍊 deepseek-v4.1-flash-1214 離峰）
優先序：1 浮動層級表+座標 2 placeholder/min-width:0 3 卡片佔位（碰 render 最後）。
門檻：375/390/414 fixed 不相交不出界、placeholder 完整、卡片有/無封面高度差≤2px、邏輯/key/id diff 零、node/python/grep 全綠。不可刪 realtime badge、不硬編卡高、不以 DOM 模擬代真 Chrome。

## 分工（誠實）
- 👹 NVIDIA Qwen4（max_tokens 3000、關 thinking，29.5s 截斷）：浮動垂直堆疊方向；施工員修正多店 selector、z-index 保留 9990 帶、實查 #twMsFloatBtn/#twMsPanel id 與收合高度。
- 🦸 AMD Qwen3.8-Flash-Next（成功，兩次補齊）：placeholder 縮短+index 卡片；施工員修正 cover class、手機 searchbar 單列、480 卡片維持 2 欄。
- 🦁 OP nano-omni 代打（glm 429；nano-omni 回空 reasoning 耗盡）：施工員自行給 cover-wrap 佔位方案，未冒名。
- 🐧 QQ團 dps（credit 0，256 tokens 截斷）：整合審查，XSS 評級經核對下修。
- PM 組裝：覆寫 CSS 貼 head 尾（inline style 需 !important）、coverHtml 全域 helper、三處 render 替換、viewport-fit=cover。

## 修正內容
1. **浮動重疊**（index+shop）：層級表 9990 autoSync／9991 realtime／9992 sbSync／9993 AI widget(:has)／9994 linefab／9995 報表fab／9996 多店鈕／9997 多店面板／9998 展開同步 overlay；safe-area、body padding-bottom 桌 64／手機 168（print 歸零）；badge 手機左下第二列、桌機 ≥1024 回 right:288；手機底列 autoSync≤46vw＋sbSync 52vw（375：172+195 gap 8px）；展開態限高 62dvh 捲動。
2. **placeholder 截斷**：shop「老師／書名／品號…」「書名／作者／ISBN」、index「掃描或輸入條碼」，全文保留 title+aria-label；searchbar/barcode input min-width:0、select max-width、button nowrap、手機 input 16px 防 iOS 放大。
3. **卡片對齊無封面佔位**：shop coverHtml 三處 render（主 grid／推薦 150px／MBA overlay）無封面同高佔位（210／150／手機 150，書名+無封面）、onerror 換佔位防塌、h3 clamp 2 行+min-height、price margin-top:auto；index product-card flex column、name clamp 2 行、price 貼底、手機 2 欄 cover 96x128。

## PM 審收 PASS（模組/DOM 層）
- inline JS node --check：index 9 段、shop 13 段，bad 0。
- python test_pos 16 OK；id 與 localStorage key diff 零；grep 無真 secret。
- coverHtml 單元測試 PASS（跳脫 `<>"`、無封面佔位、sm 版、coverErr 防迴圈）。
- 375/390/414 底列算術 gap 8px；placeholder 最長主搜尋 9 字。
- 軍師複審 88/100 有條件可推；QQ團 dps 審：無高嚴重度，可推。

## 誠實限制（推前必驗，真 Chrome parent 跑）
- subagent 無瀏覽器，未真點擊/截圖，不宣稱封版。
- 展開態是 overlay 暫時遮擋（非不相交），須實測關閉鈕不被蓋、badge/LINE 鈕不壓面板操作區。
- :has 需 Chrome 105+／Safari 15.4+，舊機優雅降級退回原位可能重疊。
- 收合高度為估算（sbSync~35／autoSync~31／badge~23px），字級變更會吃間隙。
- 推薦區 ux 卡片 inline-block 高度不齊為既有問題，本輪未修；cover 未做 scheme 白名單（非 XSS）。
- badge 手機位置由右下改左下第二列，功能不變。

## 評分
軍師 8.5、👹NVIDIA 8、🦸AMD 8.5、🦁OP 7.5（模型回空、方案為施工員）、🐧QQ團 8、PM 7.5（組裝曾有字串接合錯誤，驗收前已修並 node check 通過）。

備份：index.html.bak-next14、shop.html.bak-next14。
