#!/usr/bin/env python3
"""Assert that a `bookmarks_parser.py` holds exactly the curated public catalogue.

Prints `ok` and exits 0 when it does; otherwise prints a one-line reason and exits
1. `scripts/sync-showcase.sh` calls it as the §T59 gate's brand-count check, so
the five-brand rule is asserted by a parser instead of a `wc -l`.

    python3 scripts/showcase-catalogue-check.py python_app/bookmarks_parser.py

The curated set is **five brands over six rows**: Yohji Yamamoto and
Yohji Yamamoto POUR HOMME are the house and its men's line, which the private
catalogue also carries as two rows sharing one store search. Reading the count as
"six" would be wrong, and reading it as "five rows" would reject the house.
"""

import ast
import sys

# The curated public catalogue, by `name`.
EXPECTED = {
    "Yohji Yamamoto",
    "Yohji Yamamoto POUR HOMME",
    "Comme des Garçons",
    "Beautiful People",
    "Mihara Yasuhiro",
    "Vivienne Westwood MAN",
}


def main(path: str) -> int:
    try:
        source = open(path, encoding="utf-8").read()
    except OSError as exc:
        print(f"unreadable:{exc}")
        return 1

    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        print(f"syntax-error:{exc.lineno}")
        return 1

    try:
        node = next(
            n for n in tree.body
            if isinstance(n, ast.Assign)
            and any(getattr(t, "id", None) == "MASTER_CATALOG" for t in n.targets)
        )
    except StopIteration:
        print("no-MASTER_CATALOG")
        return 1

    try:
        rows = ast.literal_eval(node.value)
    except ValueError as exc:
        print(f"MASTER_CATALOG-is-not-a-literal:{exc}")
        return 1

    names = [row.get("name", "") for row in rows]
    if set(names) == EXPECTED and len(names) == len(EXPECTED):
        print("ok")
        return 0

    extra = sorted(set(names) - EXPECTED)
    missing = sorted(EXPECTED - set(names))
    print(f"rows={len(names)} extra={extra} missing={missing}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "python_app/bookmarks_parser.py"))