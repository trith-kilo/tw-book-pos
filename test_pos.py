"""台灣圖書雜誌 POS 測試（三多利 PM 整合驗證）。"""
import unittest

from barcode_tw import is_valid_ean13, isbn10_to_isbn13, parse_barcode
from catalog import Catalog
from pos import Cart, POS


class TestBarcode(unittest.TestCase):
    def test_taiwan_book(self):
        # 9789572899007 檢查碼已驗證為 7
        self.assertTrue(is_valid_ean13("9789572899007"))
        r = parse_barcode("9789572899007")
        self.assertEqual(r["type"], "book")
        self.assertTrue(r["valid"])
        self.assertTrue(r["detail"]["taiwan"])

    def test_magazine_with_issue_addon(self):
        r = parse_barcode("9770317847001", "12")
        self.assertEqual(r["type"], "magazine")
        self.assertEqual(r["detail"]["issn_first7"], "0317847")
        self.assertEqual(r["detail"]["issue"], "12")

    def test_taiwan_product_471(self):
        r = parse_barcode("4711234567899")
        self.assertEqual(r["type"], "product")
        self.assertTrue(r["detail"]["taiwan"])

    def test_bad_check_digit(self):
        self.assertFalse(is_valid_ean13("9789572899008"))
        r = parse_barcode("9789572899008")
        self.assertEqual(r["type"], "invalid")
        self.assertFalse(r["valid"])

    def test_isbn10_to_13(self):
        self.assertEqual(isbn10_to_isbn13("9572899007"), "9789572899007")


class TestSale(unittest.TestCase):
    def setUp(self):
        self.pos = POS(":memory:")
        self.pos.add_product("9789572899007", "示範書", 350, stock=5)
        self.pos.add_magazine_issue("9770317847001", "12", "示範雜誌", 180, stock=10)

    def test_checkout_deducts_stock_and_receipt(self):
        cart = Cart()
        cart.add("9789572899007", 2)
        cart.add("9770317847001+12", 1)
        sale = self.pos.checkout(cart, discount_rate=0.1, payment="cash")
        self.assertEqual(sale["total_before_discount"], 880.0)
        self.assertEqual(sale["total"], 792.0)
        self.assertEqual(self.pos.get_product("9789572899007")["stock"], 3)
        self.assertEqual(self.pos.get_product("9770317847001+12")["stock"], 9)
        receipt = POS.receipt_text(sale)
        self.assertIn("台灣圖書雜誌", receipt)
        self.assertIn("792", receipt)
        summary = POS.daily_summary(self.pos)
        self.assertEqual(summary["count"], 1)
        self.assertEqual(summary["total"], 792.0)

    def test_insufficient_stock_no_deduction(self):
        cart = Cart()
        cart.add("9789572899007", 99)
        with self.assertRaises(ValueError):
            self.pos.checkout(cart)
        self.assertEqual(self.pos.get_product("9789572899007")["stock"], 5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
