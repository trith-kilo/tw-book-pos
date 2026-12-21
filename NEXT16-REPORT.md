# NEXT16 AI進貨發票匯入＋會員行銷排程（2026-12-20）

流程：PM想問題→軍師孔明（百鍊 deepseek-v4.1-flash-1214 週日離峰）plan→四團審查（Kilo暫停）→PM施工→軍師複審78/100→補optIn欄位→PM審收 PASS（模組/DOM層）。未推GitHub、未真送、維持測試營運。備份 admin.html.bak-next16，rollback點 8e9a819。

## 1. AI進貨發票匯入 next-invoice-import.js
- 貼發票文字/CSV，本機規則解析（不呼叫外部AI、不上傳、零outbound）：供應商/發票號/日期/小計稅額總額，品項 條碼,數量,成本。
- ISBN正規化（去連字號、ISBN-10轉13）、EAN-13檢查碼、未知ISBN標行號不自動建品項且擋建單。
- 金額勾稽：小計+5%稅（稅率可設定）=總額，容忍±1元；成本定義未稅整數元，負數/小數擋。
- 供應商+發票號冪等，預覽確認才建 pending 待驗收進貨單，不入庫；確認鈕防連點。
- admin 面板 invoiceImportPanel。

## 2. 會員行銷排程 next-marketing-schedule.js
- 分群 all/點數門檻/久未購；optIn才入、退訂排除；同會員7天1則建立時擋並回報排除數。
- 只存 memberId，不存姓名/電話/Email；狀態 draft 可取消；recheckAudience 發送前二次檢查。
- 無發送器、不真送（Discord webhook未貼、LINE未建）。admin 面板 marketingSchedulePanel。
- 會員表單補「同意行銷通知」勾選＋optInAt，既有會員預設未同意（對象0為正確保守行為，須逐一取得同意）。

## 分工誠實
QQ dpsV4.1F credit0 給重複/頻率測試案例；NVIDIA Qwen4與AMD Qwen3.8回空；OP glm429、代打super-vl回空；PM依軍師plan施工。評分：軍師8.5、QQ8、NVIDIA5、AMD5、OP5、PM7.5。

## 驗收
兩模組自測PASS（勾稽不符/重複發票/小數負數/未知ISBN/檢查碼；optIn退訂/三分群/7天頻率/個資不落地/recheck/取消）；admin inline 31段 node --check bad0；python 16 tests OK；grep無secret；兩檔無fetch/XHR。

## 殘餘
無真Chrome點擊（面板事件/防連點未真DOM驗證）；發票作廢重開同號需人工核對；含稅成本須先換算未稅；真送通路未定案。推GitHub前建議Chrome回歸兩面板，不宣稱正式上線。
