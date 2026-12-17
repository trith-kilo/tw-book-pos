"""條碼解析模組（barcode_tw）。

本模組提供 EAN-13 檢查碼計算與驗證、ISBN-10 轉 ISBN-13，
以及將常見條碼（書籍、雜誌、商品）解析為結構化字典的功能。
僅使用 Python 標準函式庫。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

__all__ = [
    "TAIWAN_ISBN_PREFIXES",
    "ean13_check_digit",
    "is_valid_ean13",
    "isbn10_to_isbn13",
    "parse_barcode",
]

#: 代表台灣的 ISBN 群組前綴（978 書籍）
TAIWAN_ISBN_PREFIXES: tuple[str, ...] = ("957", "986", "626")


def _normalize(code: str) -> str:
    """移除字串中的空白與連字號，並去除前後多餘字元。

    參數:
        code: 原始條碼字串，可能含有空格、全形空格或連字號。

    回傳:
        清理後的條碼字串。
    """
    return code.replace(" ", "").replace("\u3000", "").replace("-", "").strip()


def ean13_check_digit(first12: str) -> int:
    """計算 EAN-13 條碼前 12 碼的檢查碼。

    演算法為由左至右套用 1、3 交錯權重加總，
    檢查碼為 (10 - 總和模 10) 模 10。

    參數:
        first12: 條碼的前 12 碼，必須為 12 位數字。

    回傳:
        檢查碼（0 至 9 的整數）。

    例外:
        ValueError: 當輸入不是恰好 12 位數字時。
    """
    digits = _normalize(first12)
    if len(digits) != 12 or not digits.isdigit():
        raise ValueError("前 12 碼必須為 12 位數字")
    total = sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(digits))
    return (10 - total % 10) % 10


def is_valid_ean13(code: str) -> bool:
    """判斷字串是否為合法的 EAN-13 條碼。

    參數:
        code: 條碼字串，可含空格或連字號。

    回傳:
        合法回傳 True，否則回傳 False。
    """
    digits = _normalize(code)
    if len(digits) != 13 or not digits.isdigit():
        return False
    return ean13_check_digit(digits[:12]) == int(digits[12])


def isbn10_to_isbn13(isbn10: str) -> str:
    """將 ISBN-10 轉換為 ISBN-13。

    會先移除連字號與空白，並允許末碼為大寫或小寫 X（代表 10）。
    轉換規則為在前方加上 "978"，再重新計算 EAN-13 檢查碼。

    參數:
        isbn10: ISBN-10 字串（9 位數字加 1 位數字或 X）。

    回傳:
        轉換後的 13 位 ISBN-13 字串。

    例外:
        ValueError: 當格式不符或 ISBN-10 檢查碼錯誤時。
    """
    digits = _normalize(isbn10).upper()
    if len(digits) != 10 or not digits[:9].isdigit() or digits[9] not in "0123456789X":
        raise ValueError("ISBN-10 格式不正確")
    values = [int(d) for d in digits[:9]] + [10 if digits[9] == "X" else int(digits[9])]
    if sum((10 - i) * v for i, v in enumerate(values)) % 11 != 0:
        raise ValueError("ISBN-10 檢查碼錯誤")
    body = "978" + digits[:9]
    return body + str(ean13_check_digit(body))


def _is_taiwan_book(code: str) -> bool:
    """判斷 13 碼書籍條碼是否屬於台灣的群組前綴。"""
    return code[3:6] in TAIWAN_ISBN_PREFIXES


def parse_barcode(code: str, addon: str | None = None) -> Dict[str, Any]:
    """解析條碼字串並回傳結構化結果。

    支援的類型包含 ISBN-10 書籍、EAN-13 書籍（978/979 開頭）、
    雜誌（977 開頭）以及一般商品條碼（471 開頭為台灣）。

    參數:
        code: 條碼字串，可含空格或連字號。
        addon: 雜誌或其他條碼的外加碼（例如期號），可為 None。

    回傳:
        字典，包含以下鍵值：
        - type: 類型字串（book、magazine、product、invalid）
        - code: 清理後的條碼字串
        - valid: 是否合法（布林值）
        - detail: 附加資訊字典
    """
    digits = _normalize(code)
    result: Dict[str, Any] = {"type": "invalid", "code": digits, "valid": False, "detail": {}}

    # ISBN-10：9 位數字加 1 位數字或 X
    if len(digits) == 10 and digits[:9].isdigit() and digits[9] in "0123456789Xx":
        try:
            converted = isbn10_to_isbn13(digits)
        except ValueError:
            result["detail"] = {"reason": "isbn10 check digit"}
            return result
        result["type"] = "book"
        result["valid"] = True
        result["detail"] = {"isbn": converted, "taiwan": _is_taiwan_book(converted)}
        return result

    # 13 位數字條碼
    if len(digits) == 13 and digits.isdigit():
        if ean13_check_digit(digits[:12]) != int(digits[12]):
            result["detail"] = {"reason": "check digit"}
            return result
        result["valid"] = True
        prefix = digits[:3]
        if prefix in ("978", "979"):
            result["type"] = "book"
            result["detail"] = {
                "isbn": digits,
                "taiwan": _is_taiwan_book(digits) if prefix == "978" else False,
            }
        elif prefix == "977":
            result["type"] = "magazine"
            result["detail"] = {
                "issn_first7": digits[3:10],
                "variant": digits[10:12],
                "issue": addon,
            }
        elif prefix == "471":
            result["type"] = "product"
            result["detail"] = {"taiwan": True}
        else:
            result["type"] = "product"
            result["detail"] = {"taiwan": False}
        return result

    result["detail"] = {"reason": "unsupported format"}
    return result


if __name__ == "__main__":
    print(parse_barcode("9789572899007"))
    print(parse_barcode("9770317847001", "12"))
    print(parse_barcode("4711234567899"))
