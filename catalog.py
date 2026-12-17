import sqlite3
import urllib.request
import json


class Catalog:
    """提供商品目錄資料庫操作。"""

    def __init__(self, db_path: str = 'bookstore.db') -> None:
        """建立資料庫連線與 products 資料表。"""
        self.conn = sqlite3.connect(db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS products (
                barcode TEXT PRIMARY KEY,
                title TEXT,
                author TEXT,
                publisher TEXT,
                price REAL,
                stock INTEGER,
                type TEXT,
                issue TEXT
            )
            """
        )
        self.conn.commit()

    def add_product(
        self,
        barcode: str,
        title: str,
        price: float,
        stock: int = 0,
        author: str = '',
        publisher: str = '',
        type: str = 'book',
        issue: str | None = None,
    ) -> None:
        """新增或更新商品。"""
        self.conn.execute(
            """
            INSERT OR REPLACE INTO products (
                barcode, title, author, publisher, price, stock, type, issue
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (barcode, title, author, publisher, price, stock, type, issue),
        )
        self.conn.commit()

    def get_product(self, barcode: str) -> dict | None:
        """依條碼取得商品，不存在回傳 None。"""
        row = self.conn.execute(
            "SELECT * FROM products WHERE barcode = ?",
            (barcode,),
        ).fetchone()
        if row is None:
            return None
        return dict(row)

    def adjust_stock(self, barcode: str, delta: int) -> int:
        """調整庫存並回傳新庫存；商品不存在或庫存變負數時拋出 ValueError。"""
        row = self.conn.execute(
            "SELECT stock FROM products WHERE barcode = ?",
            (barcode,),
        ).fetchone()
        if row is None:
            raise ValueError(f'商品不存在: {barcode}')

        new_stock = row['stock'] + delta
        if new_stock < 0:
            raise ValueError(f'庫存不可為負數: {barcode}')

        self.conn.execute(
            "UPDATE products SET stock = ? WHERE barcode = ?",
            (new_stock, barcode),
        )
        self.conn.commit()
        return new_stock

    def list_products(self) -> list[dict]:
        """列出所有商品。"""
        rows = self.conn.execute(
            "SELECT * FROM products ORDER BY barcode"
        ).fetchall()
        return [dict(row) for row in rows]

    def add_magazine_issue(
        self,
        barcode: str,
        issue: str,
        title: str,
        price: float,
        stock: int = 0,
    ) -> None:
        """新增雜誌期號，主鍵為 barcode+issue。"""
        self.add_product(
            barcode=f'{barcode}+{issue}',
            title=title,
            price=price,
            stock=stock,
            type='magazine',
            issue=issue,
        )

    def close(self) -> None:
        """關閉資料庫連線。"""
        self.conn.close()


def lookup_openlibrary(isbn: str, timeout: int = 5) -> dict | None:
    """向 Open Library 查詢 ISBN 資料，失敗回傳 None。"""
    try:
        url = f'https://openlibrary.org/isbn/{isbn}.json'
        request = urllib.request.Request(
            url,
            headers={'User-Agent': 'Mozilla/5.0'},
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            data = json.loads(response.read().decode('utf-8'))

        title = data.get('title', '')

        authors = data.get('authors') or []
        author = ''
        if authors:
            first_author = authors[0]
            if isinstance(first_author, dict):
                author = first_author.get('name', '')
            else:
                author = str(first_author)

        publishers = data.get('publishers') or []
        publisher = ''
        if publishers:
            first_publisher = publishers[0]
            if isinstance(first_publisher, dict):
                publisher = first_publisher.get('name', '')
            else:
                publisher = str(first_publisher)

        return {
            'title': title,
            'author': author,
            'publisher': publisher,
        }
    except Exception:
        return None


if __name__ == '__main__':
    catalog = Catalog(':memory:')
    catalog.add_product('9789572899007', 'demo', 350, 5)
    catalog.add_magazine_issue('9770317847001', '12', 'demo', 180, 10)
    print(catalog.list_products())
    catalog.close()
