# NEXT21 R1 對帳抽樣報告（2026-12-22，測試營運，線上 ac45580，未推版）

軍師 Gate：抽樣母體完整隨機+風險、四向差異可解釋、報告可重跑 →
**達成（模擬資料層）：UNEXPLAINED=0，差異全數分類可解釋；同種子重跑輸出逐字相同。**
真資料對帳待真庫存匯入後以同分類器重跑，本報告不宣稱真帳已對平。

## 重跑指令

```bash
cd ~/workspace/kilo-team/project/tw-book-pos
node next21-reconcile.js            # seed=20261222 固定，UNEXPLAINED>0 → exit 1
node next21-reconcile.js --json     # 機器可讀（母體/樣本 hash/分類/總量）
node next21-reconcile.js --seed=42  # 換種子亦 PASS（已實測）
```

## 模擬口徑（對齊現行實作）

- 銷貨（index.html 結帳）：庫存不足整單拒；`total = subtotal − round(subtotal×折扣率)
  − promoAmount − pointsAmount`；ledger 逐品項 `amount = subtotal_i×(1−折扣率)`（2 位捨入）、
  qty 負、ref/saleId=saleId、v:2。**ledger 金額不含促銷/點數折抵**；sale 紀錄存
  promoAmount/pointsUsed，**不存 pointsAmount 與 pointValue**。
- 銷退（admin WH.salesReturn + 真模組 Next19Core.validateSalesReturn）：綁原單、累計可退
  以原單為界、退款上限=折後單價×qty（比例含促銷/點數）、無原單拒件、legacy 例外須
  原因+核准人+上限；庫存加回；ledger salesReturn qty 正/amount 負/ref=SRET/saleId 綁原單。
- 進貨（admin inbound）：ledger qty 正、amount=qty×cost（模擬 cost=定價 7 折）。
- 資料：24 本真書目/定價（books-knowder.json），開帳庫存為合成數（5–30/本），非真庫存。

## 母體與抽樣（seed=20261222）

- 母體完整：銷貨嘗試 407（成交 341、庫存不足拒件 66，含 5% 大量單觸發 guard）、
  銷退 93（拒件 3）、進貨 95 次/1960 本、ledger 1031 筆、SKU 24。
- 抽樣：同種子洗牌隨機 60 單 + 風險成交單 6 全取 = 66 單，sampleHash=68d9f55；
  另做全母體四向控制總數（不只抽樣）。

## 四向對平結果

1. **sale.total ↔ Σledger(sale)**：全母體 sales.total=903,074、ledger(sale)=913,129.9，
   差 10,055.9 = PROMO_POINTS_NOT_IN_LEDGER 10,030（83 單）+ ROUNDING 25.9（74 單），殘差 0。
2. **items qty ↔ ledger qty**：逐單逐條碼全等，ledger 筆數=items 筆數。
3. **salesReturns ↔ ledger(salesReturn)**：銷退總額 45,761.9 = ledger 45,761.9；
   qty 逐條碼全等；累計銷退無超原單。
4. **庫存**：開帳 443 + ledger 淨 qty 195 = 結帳 638；逐條碼 before/after 鏈連續；無負庫存。

差異分類（抽樣 66 單）：ROUNDING 12 筆/+3.6、PROMO_POINTS_NOT_IN_LEDGER 13 筆/+1,524、
LEGACY_RETURN 1 筆/650、**UNEXPLAINED 0**。
全母體：ROUNDING 74/+25.9、PROMO_POINTS 83/+10,030、LEGACY 1/650、**UNEXPLAINED 0**。

## 風險樣本（全取，逐項結果）

- 折扣：33% 多品項成交 total=1,159（捨入入 ROUNDING）；100% 全折 total=0、ledger 0；
  促銷+點數單 total=1,020，差額入 PROMO_POINTS 分類。
- 銷退：全退退款 1,020（=原單 total，折後比例含促銷/點數）；累計超退拒件；
  退款 650 超折後上限 585 拒件、改以 585 成交；無原單拒件；legacy 例外放行 650
  （audit 留痕，獨立分類 LEGACY_RETURN，不混入未解釋）。
- 負庫存邊界：買光至 0 → 再買 1 拒件且庫存維持 0 → 銷退回補 1 → 再售成交回 0。

## 分類器有效性（竄改偵測自測）

複本刪 1 筆 sale ledger + 改 1 筆 amount（+500）→ UNEXPLAINED=6（須 >0），
證明分類器不是永遠 PASS。換 seed=42 亦 PASS（UNEXPLAINED=0、竄改偵測 5）。

## 已知口徑缺口（差異可解釋但真資料有風險，建議 PM 排入後續）

1. **pointsAmount/pointValue 未落盤**：真資料對帳只能以 pointsUsed×1 推估；若 pointValue≠1，
   殘差大者會爆 UNEXPLAINED（可偵測），殘差小者可能被 ROUNDING 容忍吸收（漏抓）。
   建議結帳紀錄補存 pointsAmount 與 pointValue，分類器即可精確對平。
2. **ledger 不含促銷/點數**：ledger(sale) 系統性高於 sales.total，報表若直接加總 ledger
   金額當營收會高估（本模擬高估約 1.1%）；月報現以 sales.total 為準（admin monthlyReport），
   口徑一致，但跨報表勾稽須帶 PROMO_POINTS 分類說明。
3. 本次為模擬母體；真庫存/真銷售資料匯入後須以真資料重跑（分類器可直接套用，
   需把 state 來源換成 localStorage 匯出）。

## 獨立審查（禁同模型自審）

OP ultra（nvidia/nemotron-3-ultra-550b-a55b:free，custom.openrouter）輔助審查分類邏輯：
兩次呼叫皆回空內容（3.35s/4.07s，completion_tokens=256 被 reasoning 吃光，helper
max_tokens=256 上限），無 429。未取得審查意見，如實記錄、不以自審冒充；
上述口徑缺口 1–2 為施工方自查，待軍師/PM 複審。

## 待推檔（R1 部分）

- `next21-reconcile.js`（新）
- `NEXT21-R1-RECONCILE-REPORT.md`（本檔）
- `MODULE-REGISTRY.md`（登錄 next21 兩模組 R0；備份 `MODULE-REGISTRY.md.bak-next21`）
