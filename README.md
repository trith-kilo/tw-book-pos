# 台灣圖書雜誌銷售打單系統

參考 Colophon（Python POS、SQLite）流程，團隊自寫台灣版，未複製其程式碼。

## 條碼規則

- 書：978 開頭，台灣註冊群組 957 / 986 / 626；979 亦為書
- 雜誌：977 開頭（ISSN 前 7 碼 + 變體碼），期數靠 2 位附加碼，如 `9770317847001` + `12`
- 一般商品：471 為台灣 GS1 前綴
- 全部 EAN-13 檢查碼驗證，掃錯擋下；ISBN-10 自動轉 ISBN-13

## 用法

```bash
python3 barcode_tw.py   # 條碼解析 demo
python3 catalog.py      # 商品/雜誌建檔 demo
python3 pos.py          # 銷售打單 demo：購物車、9 折結帳、收據、每日彙總
python3 -m unittest test_pos -v   # 測試
```

程式使用：

```python
from pos import Cart, POS
pos = POS("bookstore.db")
pos.add_product("9789572899007", "書名", 350, stock=5)
pos.add_magazine_issue("9770317847001", "12", "雜誌名", 180, stock=10)
cart = Cart(); cart.add("9789572899007")
sale = pos.checkout(cart, discount_rate=0.1, payment="cash")
print(POS.receipt_text(sale))
print(POS.daily_summary(pos))
```

結帳先檢查全部庫存，庫存不足不扣任何一項；銷售記錄存 SQLite `sales` 表。

## 分工

- `barcode_tw.py` 條碼解析：NVIDIA Qwen4-35B（inkling-2-mini 回空，依規則改用同組第二快）
- `catalog.py` 書目查詢/資料：AMD Qwen3.8-Flash-Next
- `pos.py` 銷售打單：Kilo nemotron-3.5-lightning:free
- `test_pos.py` 整合測試與驗證：三多利 PM
