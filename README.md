# ⚔️ 知識達文化圖書銷售系統 — RPG 冒險之旅

> 🌈 **背景：愛麗絲夢遊仙境** — 掉進兔子洞的書店世界，條碼是門牌、書架是森林、客訂是茶會邀請函；每一關 NEXT 都是一扇越變越小的門，隊伍要找到剛剛好的鑰匙。
>
> 🦁 **三多利・猶大獅王**領軍，**🪶 軍師孔明**運籌帷幄；隊中還有一隻**膽小獅**——怕 429、怕回空、怕上線，卻每一次都勇往挑戰自我，學會真正的勇氣不是不害怕，而是害怕仍向前。

> 一支由免費模型組成的冒險隊伍，為知識達文化打造台灣圖書雜誌銷售打單系統。
> 參考 Colophon（Python POS）流程自寫台灣版，未複製其程式碼。

**主線任務**：櫃檯打單、後台倉管、網路書店、手機版、雲端同步，讓 24 本國考/地政學霸筆記書、狂作題本、圖說關聯記憶系列順利賣出每一本。

**鐵律（隊伍誓言）**：只用 free 模型（軍師百鍊包月為 Jesus 授權例外）；D 級淘汰下次不用；測速最快不等於主力；驗收除 bug 後才推 GitHub；做不到老實說。

---

## 🧙 冒險隊伍（今晚排編 2026-12-18）

| 角色 | 成員 | 職業 / 技能 | 弱點 |
|---|---|---|---|
| 🦁 **三多利・猶大獅王（PM）** | 三多利 | 獅王隊長：拆任務、派工、整合膠水、驗收評分、推 GitHub；猶大獅子徽章、馬太福音 10:1 | 整合 bug 自扣分，不讓 Jesus 當 QA |
| 🦁‍🩹 **膽小獅** | 隊伍的勇氣化身 | 怕限流、怕回空、怕正式上線，仍勇往挑戰自我；每過一關 NEXT 就多一分勇氣 | 需要軍師孔明與獅王陪跑 |
| 🪶 **軍師孔明** | 百鍊 `deepseek-v4.1-flash-1214` | 臥龍策士：羽扇綸巾、先審計劃、抓風險、定安全邊界、借東風（離峰 5 折，尖峰改 `qwen4-35b-a3b`） | 首答常 256 tokens 回空，要加大 max_tokens |
| 👹 **惡魔團 NVIDIA** | `qwen/qwen4-35b-a3b` | 惡魔代表・狂戰士：核心邏輯、條碼/金額/驗證，91.7 tok/s 最快有 code | thinking 吃 token 時要關/加大 |
| 🦸 **超人團 AMD** | `Qwen3.8-Flash-Next` | 超人代表・法師：書目/資料/報表，52.3 tok/s 有 code 最快 | prompt 保留兩天，不送敏感資料 |
| 🦍 **Kilo 金剛** | `nemotron-3.5-lightning:free` | 金剛代表・工匠：櫃檯/後台/書店 UI | QA 誤報率偏高，PM 補驗 |
| 🦁 **OP獅團** | `glm-latest:free`（429 時 nano-omni 代打） | 獅團代表・審判者：驗收除 bug、長推理審查 | 上游常 429 限流 |
| 🐧 **QQ團** | `deepseek-v4.1-flash`（dpsV4.1 F） | 企鵝代表・總工程師：架構把關、跨模組整合、難題攻堅 | free 額度至 2026-12-31 |

**已退役夥伴**：Ember 與舊 Kilo 五人（Ultra/Super VL/Beam/Flint）2026-12-15 精簡退場；inkling-2-mini、MiniCPM-V-4.7-1B 因 D 級淘汰，測速再快不拉回。

**冒險流程**：獅王 PM 先想問題 → 軍師孔明出意見 → 各團工程 → 軍師審＋dps 驗 → PM 總驗收評分 → 推 GitHub 給連結。

---

## 🗺️ 關卡地圖（NEXT 冒險）

### 🌱 新手村（2026-12-17）
- **條碼試煉**：978 台灣書（957/986/626）、977 雜誌＋2 位期數、471 商品，EAN-13 檢查碼、ISBN-10→13。
- **櫃檯與後台**：`index.html` 打單收據、`admin.html` 商品/銷售/CSV，共用 localStorage。
- **24 本神器**：知識達文化 24 本 ISBN 全查證、封面全補齊內嵌，售價用定價，庫存預設 10（非實際）。
- **倉管地城**：供應商、進貨單、退貨、盤點、台帳、客戶應收、報表。

### 🌙 夜間副本（2026-12-18 凌晨 1→2→3→5→7）
雲端同步檔、LINE 通知 payload、網路書店 `shop.html`、進貨自動化、財務會計 CSV。OP獅團 QA 修 14 bug。

### ☁️ 雲端要塞（NEXT-PHASE / NEXT2–NEXT6）
Supabase `knowder-pos` 真同步（RLS 店用帳號專用、公開註冊關閉）、GitHub Pages 上線、Realtime publication、PWA、MBA 風格書店前台、Discord 伺服器「知識達文化」#通知 webhook、會員訂單查詢、銷售預測、掃碼盤點。

### 🛡️ P0 守門戰（NEXT7–NEXT9）
通知中心 outbox、庫存預警、點數總帳；真庫存/單一真相/RLS/電子發票/E2E/通知真送六大 P0 骨架與演練。軍師評：骨架 85、可上線 48–65，**測試營運，正式上線再處理**。

### 🔮 智慧三寶（NEXT10）
報表洞察（7 規則附證據+動作）、ISBN 自動帶書目（本機 24/24、查無留空、永不覆蓋售價庫存）、客訂追蹤（狀態機、逾期、電話遮罩）。

### ⚔️ 目前關卡：NEXT11 UI 整合（進行中）
把三寶接上後台真的點得到的畫面：洞察卡、ISBN 自動帶入按鈕、客訂看板。軍師孔明條件：空態/錯誤態、權限審計、置信度明示、舊 phone 清除。驗收後推 GitHub 前先回報 Jesus。

### 🏰 最終 Boss（正式上線）
真庫存匯入清示範、Supabase 單一真相遷移、RLS 實跑、Realtime 雙裝置實測、通知真送（Discord/LINE）、電子發票真介接、真瀏覽器 E2E。未完成前不宣稱上線。

---

## 🎮 玩法（用法）

- **櫃檯**：https://trith-kilo.github.io/tw-book-pos/
- **後台**：https://trith-kilo.github.io/tw-book-pos/admin.html
- **網路書店**：https://trith-kilo.github.io/tw-book-pos/shop.html
- **手機版**：https://trith-kilo.github.io/tw-book-pos/mobile.html

> 同步/登入請用 GitHub Pages 網址，聊天附件會擋外部連線（Failed to fetch）。

```bash
python3 barcode_tw.py   # 條碼解析 demo
python3 catalog.py      # 商品/雜誌建檔 demo
python3 pos.py          # 銷售打單 demo
python3 -m unittest test_pos -v   # 16 tests
```

```python
from pos import Cart, POS
pos = POS("bookstore.db")
pos.add_product("9789572899007", "書名", 350, stock=5)
pos.add_magazine_issue("9770317847001", "12", "雜誌名", 180, stock=10)
cart = Cart(); cart.add("9789572899007")
sale = pos.checkout(cart, discount_rate=0.1, payment="cash")
print(POS.receipt_text(sale))
```

結帳先檢查全部庫存，不足不扣任何一項；雜誌以 `977... + 12` 分期建檔銷售。

## 📦 背包（資料與誠實限制）

- localStorage keys：`twBookPosCatalogV1`、`twBookPosSalesV1`、`twBookPosPreordersV1` 等 twBookPos 前綴，舊資料相容不覆蓋售價/庫存。
- Supabase publishable key 為前端公開 key；secret/service_role 絕不入前端/聊天/repo。
- 電子發票、LINE 真送、標籤真 EAN-13、付款串接尚未真介接，皆為骨架/模擬，交付時明說。
- 權限為本機介面控管，可被開發者工具繞過；真權限靠 Supabase RLS。
- ISBN 外部 API 台灣國考書涵蓋有限，查無留空人工填寫為常態。

## 🏆 成就牆

- 50 筆模擬訂單對帳 NT$119,710 差額 0
- 24 本 ISBN/封面 24/24
- python 16 tests PASS
- GitHub：https://github.com/trith-kilo/tw-book-pos

*冒險繼續：下一關 NEXT11，隊伍出發中。* 🐺
