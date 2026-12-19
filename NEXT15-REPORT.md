# NEXT15 A-B-C 依序施工報告（2026-12-19）

Jesus 定案 A-B-C 都要依序，先軍師 plan。未推 GitHub，待真 Chrome 回歸後再推，可回滾 cd23932。

## 軍師孔明 plan（百鍊 deepseek-v4.1-flash-1214，週末離峰）
先功能與防溢出、後視覺；風險：A 狀態誤收合、C 截字過度、後台分頁誤觸/焦點、B 效能與對比下降。複審 90/100，推前真機複核 A 收合展開/安全區、B reduced-motion/低端幀率、C 省略與後台橫向溢出。

## 派團（Kilo 暫停，誠實）
- 🦸 AMD Qwen3.8-Flash-Next：B 方案（passive scroll + rAF 節流 + opacity/transform + reduced-motion）。
- 🐧 QQ團 dps deepseek-v4.1-flash：C 方案（badge 限寬省略、page-tabs overflow-x、tab flex none、捲動提示），credit 0。
- 👹 NVIDIA Qwen4：content 回空（reasoning 耗盡），未冒名。
- 🦁 OP glm-latest:free：429；nano-omni 代打回空，未冒名。
- A 收合功能鈕由 PM 組裝。

## 施工（index/shop/admin，備份 *.bak-next15）
- A：手機 ≤640px 單一「功能」鈕（aria-expanded），收合時隱藏報表/多店/LINE 浮動鈕，展開向上堆疊（136/182px）；桌機不顯示、不改既有 id。
- B：捲動 passive+rAF 加 n15-scrolling，功能鈕與展開鈕 opacity .45 scale .9，停 180ms 恢復；prefers-reduced-motion 停用。
- C：realtimeBadge max-width 44vw + nowrap/ellipsis，375/390/414/540 寬 badge+sbSync(52vw) 皆小於視寬，不相疊。
- 後台：.page-tabs overflow-x:auto、.tab flex:none nowrap、手機「左右滑動分頁」提示，標籤/採購可捲到點開（待真 Chrome 驗）。

## PM 審收 PASS（模組/DOM 層）
inline JS node --check index 10/shop 14/admin 32 bad 0；python unittest 16 OK；id 與 localStorage key diff 0；grep 無真 secret（僅拒絕/警告文字）。
限制：subagent 無瀏覽器，未真 Chrome 點擊/截圖，不宣稱封版；展開態仍暫時遮卡（設計使然）；AI 客服浮動面板未納入收合。

評分：軍師 8.5、🦸AMD 8、🐧QQ團 8、👹NVIDIA 5、🦁OP 5、PM 7.5。
