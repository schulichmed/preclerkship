"""Collect the Course Modules questions into one JSON per block, for upload.html.

The gated set is never committed to this repo. This reads every question with
"family": "module" from a bank in the PoM 2 question shape (by default the
nsimsam/pom2 checkout beside this repo), drops any qid this repo already
publishes, and writes <block>.json into a folder OUTSIDE the repo, which is
what tools/firebase/upload.html then picks.

    python tools/firebase/module_from_pom2.py
    python tools/firebase/module_from_pom2.py --src ../pom2/data/questions --out ../medfriend-private/module

New module questions from the vault go into that output folder the same way,
in the same shape, before uploading.
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
BLOCKS = ["endo", "repro", "msk", "neuro", "psych"]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--src", default=os.path.join(REPO, "..", "pom2", "data", "questions"))
    ap.add_argument("--out", default=os.path.join(REPO, "..", "medfriend-private", "module"))
    a = ap.parse_args()

    out = os.path.abspath(a.out)
    if os.path.commonpath([out, REPO]) == REPO:
        sys.exit("--out is inside this public repo; pick a folder outside it")
    os.makedirs(out, exist_ok=True)

    for slug in BLOCKS:
        src = os.path.join(a.src, slug + ".json")
        if not os.path.exists(src):
            print("%-6s no %s" % (slug, src))
            continue
        with open(src, encoding="utf-8") as f:
            rows = [q for q in json.load(f) if q.get("family") == "module"]
        public = set()
        mine = os.path.join(REPO, "pom2", "data", "questions", slug + ".json")
        if os.path.exists(mine):
            with open(mine, encoding="utf-8") as f:
                public = {q["qid"] for q in json.load(f)}
        kept = [q for q in rows if q["qid"] not in public]
        with open(os.path.join(out, slug + ".json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(kept, f, ensure_ascii=False)
        print("%-6s %3d module questions (%d already public, dropped) -> %s"
              % (slug, len(kept), len(rows) - len(kept), os.path.join(out, slug + ".json")))


if __name__ == "__main__":
    main()
