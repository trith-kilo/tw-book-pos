# NEXT21 V2 UI 回歸報告（2026-12-22，測試營運，線上 ac45580，未推版）

軍師 Gate：關鍵流程全過、P0/P1=0、證據留存 → **靜態+假 DOM 層達成（51/51 PASS，
P0 FAIL=0、P1 FAIL=0）**；真 Chrome 真點擊/真視窗量測**未做（待 PM）**，本報告不宣稱版面像素過關。

## 重跑指令

```bash
cd ~/workspace/kilo-team/project/tw-book-pos
node next21-ui-regression.js          # 人讀輸出，P0/P1 任一 FAIL → exit 1
node next21-ui-regression.js --json   # 機器可讀證據（含 chromeRealClick: NOT_DONE_PENDING_PM）
node next20-regression.js             # 既有回歸不退步：30/30 PASS
```

## 檢查範圍與結果（51 項）

| 段 | 內容 | 結果 |
|---|---|---|
| A-syntax（P0） | 四頁存在；inline script 語法編譯（index 12/admin 37/mobile 12/shop 16 段，vm.Script 只編譯不執行）；script src 存在/不重複；外部 script 語法（累計 31 檔） | 16/16 PASS |
| B-elements（P0/P1） | 關鍵元素 id（index 13/admin 10/mobile 10/shop 11，含結帳/銷退綁原單 sretSaleId/物流/購物車）；viewport；admin 17 分頁 data-tab↔panel-* 對應（12 靜態+5 動態模板 members/preorders/warehouses/labels/system）；物流分頁動態掛載契約（next-logistics.js 建 tab+panel-logistics，admin/mobile 皆載入）；index 5 動態分頁模板 | 11/11 PASS |
| C-fakeDOM（P1） | 靜態重複 id（26/158/21/23 個皆無重複）；getElementById 字面引用全有著落（34/86/10/28 個引用，註冊表=靜態+動態建立含 el('div','id') helper 與外部模組）；admin 17 分頁切換契約模擬恰一 active | 9/9 PASS |
| D-css（P1） | @media 求值器自測；540px：max-width:640 適用、min-width:1024 不誤套（index 8/admin 4/mobile 3/shop 8 條適用）；1534px：min-width:1024 適用、max-width:640 不誤套；四頁浮動避讓 FLOAT-SYNC-FIX2/3/4+__floatLayout3+__floatClamp+.float-placed 兜底皆在；物流分頁 <=1100px（含 540）隱藏浮動群（sbSync/autoSync/realtimeBadge/twMsFloatBtn/tw-dash-fab/n15Fab/linefab… display:none !important）、1534px padding-left:202px/right:292px 避讓、body.lg-logistics-active 進出 class 成對 | 10/10 PASS |
| E-modules（P0） | next 模組引用存在（index 4/admin 29/mobile 4/shop 3）；Next19Core 前後台引用+載入 next19-core.js；next-contract/next-autosync 四頁載入 | 5/5 PASS |

## 施工中查證（非放寬檢查）

首跑 46/51，5 項 FAIL 逐項查證為檢查器口徑缺、非頁面缺陷，修正口徑並留證據條件：

1. admin panel-members/preorders/warehouses/labels/system 為動態模板（admin.html 模板字串），
   非靜態 markup → 分頁對應改以「靜態+動態模板」判定，仍須一一對應。
2. rtStatusPanel/backupPerfPanel 由 `el('div','id',…)` helper 建立 → 動態 id 偵測補此型式。
3. npShopAi 只在 shop.html 建立；index/admin/mobile 浮動引擎以
   `var a=document.getElementById('npShopAi');return a?a.parentElement:null` null-guard 引用
   → 豁免須 guard 原文存在，guard 不在即 FAIL（防把真缺失洗成可選）。

## 誠實標（未完成）

- **真 Chrome 未做**：真點擊分頁/結帳/銷退、540 與 1534 真視窗下浮動群是否遮擋表單、
  物流分頁隱藏是否生效，皆待 PM 以真瀏覽器驗（REGRESSION-CHECKLIST.md 流程）。
  歷史教訓：jsdom/靜態 PASS 曾漏浮動裁切，本報告僅為推版前證據層。
- 假 DOM 只驗引用完整性與切換契約，不執行頁面 script、不驗渲染結果。
- 維持測試營運，不宣稱正式上線。

## 待推檔（V2 部分）

- `next21-ui-regression.js`（新）
- `NEXT21-V2-UI-REPORT.md`（本檔）
- `MODULE-REGISTRY.md`（登錄 next21 兩模組 R0；備份 `MODULE-REGISTRY.md.bak-next21`）
