import sqlite3
import json
from datetime import datetime, timezone

from catalog import Catalog


class Cart:
    """購物車類別。"""

    def __init__(self) -> None:
        self.items: dict[str, int] = {}

    def add(self, barcode: str, qty: int = 1) -> None:
        """將商品加入購物車。"""
        if qty <= 0:
            return
        self.items[barcode] = self.items.get(barcode, 0) + qty

    def clear(self) -> None:
        """清空購物車。"""
        self.items.clear()


class POS(Catalog):
    """結帳與銷售記錄系統，繼承 Catalog。

    使用 stdlib 僅 (sqlite3, json, datetime)。
    """

    def __init__(self, db_path: str = 'bookstore.db') -> None:
        super().__init__(db_path)
        self._ensure_sales_table()

    # ── sales table ──────────────────────────────────────────────

    def _ensure_sales_table(self) -> None:
        """若 sales 表不存在則建立它。"""
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sales (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                time TEXT NOT NULL,
                total REAL NOT NULL,
                payment TEXT NOT NULL,
                items_json TEXT NOT NULL
            )
            """
        )
        self.conn.commit()

    # ── checkout ─────────────────────────────────────────────────

    def checkout(self, cart: Cart, discount_rate: float = 0.0, payment: str = 'cash') -> dict:
        """結帳：驗證庫存、計算價格、扣庫存、錄入銷售。

        檢查所有商品是否存在且庫存足夠；不通則 raise ValueError
        且**不**扣除任何庫存。

        傳回:
            dict with keys: items, total_before_discount,
            discount_amount, total, payment, time (ISO).
        """
        # 收集所有條碼並檢查
        barcodes = list(cart.items.keys())
        product_infos: dict[str, dict] = {}
        insufficient: list[str] = []

        for bc in barcodes:
            prod = self.get_product(bc)
            if prod is None:
                insufficient.append(bc)
            elif prod['stock'] < cart.items[bc]:
                insufficient.append(bc)
            else:
                product_infos[bc] = prod

        if insufficient:
            raise ValueError(f'商品不存在或庫存不足: {insufficient}')

        # 所有檢查通過，開始扣庫存
        items_list: list[dict] = []
        total_before = 0.0

        for bc, qty in cart.items.items():
            prod = product_infos[bc]
            unit_price = prod['price']
            subtotal = unit_price * qty
            total_before += subtotal

            # 扣庫存
            self.adjust_stock(bc, -qty)

            items_list.append({
                'barcode': bc,
                'title': prod['title'],
                'qty': qty,
                'unit_price': unit_price,
                'subtotal': subtotal,
            })

        discount_amount = total_before * discount_rate
        total = total_before - discount_amount

        # 鎖定時間 (ISO 格式)
        now_iso = datetime.now(timezone.utc).isoformat()

        # 銷售記錄
        items_json = json.dumps(items_list, ensure_ascii=False)
        self.conn.execute(
            "INSERT INTO sales (time, total, payment, items_json) VALUES (?, ?, ?, ?)",
            (now_iso, total, payment, items_json),
        )
        self.conn.commit()

        return {
            'items': items_list,
            'total_before_discount': total_before,
            'discount_amount': discount_amount,
            'total': total,
            'payment': payment,
            'time': now_iso,
        }

    # ── receipt ──────────────────────────────────────────────────

    @staticmethod
    def receipt_text(sale: dict) -> str:
        """依 sale 字典產生繁體中文收據字串。"""
        lines: list[str] = []
        lines.append('--- 台灣圖書雜誌 ---')
        # time
        t = sale.get('time', '')
        if t:
            # 只顯示日期時間，去除時區資訊的細節
            lines.append(t)
        lines.append('')

        # items
        for itm in sale.get('items', []):
            name = itm.get('title', '')
            qty = itm.get('qty', 0)
            subtotal = itm.get('subtotal', 0)
            lines.append(f'{name} x{qty} \t{subtotal}元')

        # discount & total & payment
        discount = sale.get('discount_amount', 0)
        total = sale.get('total', 0)
        payment = sale.get('payment', '')

        lines.append(f'折扣 \t{discount}元')
        lines.append(f'總計 \t{total}元')
        lines.append(f'付款方式 \t{payment}')
        lines.append('---')
        return '\n'.join(lines)

    # ── daily_summary ────────────────────────────────────────────

    @staticmethod
    def daily_summary(catalog: 'Catalog', date_str: str | None = None) -> dict:
        """從 sales 表彙總當日營業額。

        傳回: {date, count, total}
        """
        import sqlite3 as _sqlite

        conn = catalog.conn
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA journal_mode=WAL')

        q = 'time'
        params: list = []
        if date_str is not None:
            # date_str 為 "YYYY-MM-DD"，time 為 ISO 字串，故前 10 字元相等
            q += ' LIKE ?'
            params.append(date_str + '%')

        rows = conn.execute(
            f'SELECT time, total, payment FROM sales WHERE {q}',
            params,
        ).fetchall()
        # conn.close()  # 不關閉，保持與 catalog 的連線一致

        count = len(rows)
        grand_total = sum(r['total'] for r in rows) if rows else 0.0

        # 決定顯示的 date
        if date_str is not None:
            d = date_str
        elif rows:
            d = rows[0]['time'][:10]
        else:
            d = ''

        return {'date': d, 'count': count, 'total': grand_total}


if __name__ == '__main__':
    # Demo
    pos = POS(':memory:')
    pos.add_product('9789572899007', 'python程式設計', 350, 5)
    pos.add_magazine_issue('9770317847001', '12', '程式雜誌', 180, 10)

    cart = Cart()
    cart.add('9789572899007', 1)
    cart.add('9770317847001+12', 1)

    result = pos.checkout(cart, discount_rate=0.1, payment='cash')
    print('=== 結帳結果 ===')
    print(result)

    print()
    print('=== 收據 ===')
    print(pos.receipt_text(result))

    print()
    print('=== daily_summary ===')
    print(pos.daily_summary(pos))

    pos.close()