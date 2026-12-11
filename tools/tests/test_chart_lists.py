# -*- coding: utf-8 -*-
"""
Purpose: pin that charts_from_vault.py turns a vault list with numbered steps
         into real <ul>/<ol> markup, not "- " and "1. " paragraphs
Author: Noor Sims
Date: 2026-12-10
Input: small synthetic chart regions
Output: pytest results
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import charts_from_vault as cv  # noqa: E402


def test_numbered_steps_nest_under_a_bullet():
    html = cv.bullets([
        "- **Gastrulation** first",
        "  - notochord",
        "- **Neurulation**:",
        "  1. neural plate",
        "  2. folds fuse",
        "- End product",
    ])
    assert html == ("<ul><li><strong>Gastrulation</strong> first<ul><li>notochord</li></ul></li>"
                    "<li><strong>Neurulation</strong>:<ol><li>neural plate</li><li>folds fuse</li></ol></li>"
                    "<li>End product</li></ul>")


def test_bullets_nest_under_a_numbered_step():
    html = cv.bullets(["1. Describe", "   - onset", "2. Localize"])
    assert html == "<ol><li>Describe<ul><li>onset</li></ul></li><li>Localize</li></ol>"


def test_bullet_after_steps_at_the_same_indent_is_not_numbered():
    html = cv.bullets(["- GBM", "  1. resect", "  2. radiate", "  - survival"])
    assert html == ("<ul><li>GBM<ol><li>resect</li><li>radiate</li></ol>"
                    "<ul><li>survival</li></ul></li></ul>")


def test_numbered_list_keeps_its_start():
    assert cv.bullets(["3. third", "4. fourth"]) == '<ol start="3"><li>third</li><li>fourth</li></ol>'


def test_mixed_list_before_a_table_is_a_list_not_a_lead(tmp_path):
    note = tmp_path / "n.md"
    note.write_text(
        "---\ntype: LectureNote\n---\n# Overview chart: X\n\n"
        "**framing**\n\n"
        "- a\n  1. step\n\n"
        "| h | i |\n| --- | --- |\n| 1 | 2 |\n\n---\nbody\n", encoding="utf-8")
    out = cv.chart_of(str(note))
    kinds = [b["t"] for b in out["blocks"]]
    assert kinds == ["list", "table"]
    assert "lead" not in out["blocks"][1]
    assert out["blocks"][0]["html"] == "<ul><li>a<ol><li>step</li></ol></li></ul>"
