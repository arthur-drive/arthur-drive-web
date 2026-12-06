"""把網頁的 css／js 引用加上版本參數（?v=<版本>），新版上線後瀏覽器不會拿快取裡的舊檔。

    python3 tools/stamp_version.py 1.1.0

改的地方：index.html 引用的 css/、js/ 檔案；js/ 與 tests/run.js 裡每一個相對路徑的 import。
所有模組都要帶同一個版本：同一個檔案用兩種網址載入，瀏覽器會當成兩個模組（各有一份狀態）。
可以重複跑：已經有 ?v= 的換成新的版本。只用標準函式庫，檔案的換行字元原樣保留。
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
VERSION = re.compile(r"^\d+\.\d+\.\d+$")
HTML_REF = re.compile(r'((?:href|src)=")((?:css|js)/[^"?#]+\.(?:css|js))(\?v=[^"#]*)?(")')
JS_IMPORT = re.compile(r'(\b(?:from|import)\s*")(\.{1,2}/[^"?#]+\.js)(\?v=[^"#]*)?(")')


def stamp_text(text: str, pattern: re.Pattern[str], version: str) -> str:
    return pattern.sub(lambda m: f"{m.group(1)}{m.group(2)}?v={version}{m.group(4)}", text)


def stamp_file(path: pathlib.Path, pattern: re.Pattern[str], version: str) -> bool:
    with open(path, encoding="utf-8", newline="") as handle:
        before = handle.read()
    after = stamp_text(before, pattern, version)
    if after == before:
        return False
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(after)
    return True


def targets() -> list[tuple[pathlib.Path, re.Pattern[str]]]:
    items = [(ROOT / "index.html", HTML_REF)]
    items += [(path, JS_IMPORT) for path in sorted((ROOT / "js").glob("*.js"))]
    items.append((ROOT / "tests" / "run.js", JS_IMPORT))
    return items


def main(argv: list[str]) -> int:
    if len(argv) != 2 or not VERSION.match(argv[1]):
        print("用法：python3 tools/stamp_version.py <x.y.z>", file=sys.stderr)
        return 2
    version = argv[1]
    changed = [path for path, pattern in targets() if stamp_file(path, pattern, version)]
    for path in changed:
        print(f"已改：{path.relative_to(ROOT).as_posix()}")
    print(f"版本參數是 ?v={version}（改了 {len(changed)} 個檔案）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
