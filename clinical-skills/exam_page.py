"""
Purpose: The shared engine for every clinical skills exam page (msk-exam is the first). It reads
         an exam's vault note "Summary Notes - <System> Clinical Skills" and renders the page:
         the clinical skills bar, the root-to-regions fan, a colour band per region opening on
         its spine card and TOSCE line, the tests grouped side by side under the problem you
         suspect (picture, steps, positive, video), the pearls, search, credits.
Author: Noor Simsam
Date: 2026-10-28
Input: an Exam (one per <system>-exam/build.py): the note path, its regions, tests, videos and
       page text; the exam folder's img/credits.json and videos json files
Output: <system>-exam/index.html

Every exam page looks like this one: an exam's build.py holds only what is particular to that
exam, and anything about how a page looks or reads its note changes here, for all of them.
The page sits in the same portal shell as the topic pages topic.py builds (clinical-skills/build.py's
head, block bar, masthead and footer, styled by the portal's base.css and portal.css), so moving
between an exam and any other clinical skills page is seamless; its tab title and the eyebrow
come from the exam's row in SKILLS.
"""

import html
import math
import importlib.util
import json
import logging
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

LOG = logging.getLogger("exam_page")

# the clinical skills hub's build: its exam_nav() bar opens every exam page
_spec = importlib.util.spec_from_file_location("clinical_skills", Path(__file__).resolve().parent / "build.py")
clinical_skills = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(clinical_skills)


@dataclass
class Exam:
    """What is particular to one exam page; everything else is shared.

    Attributes
    ----------
    key : str
        The exam's key in SKILLS in clinical-skills/build.py (lights it in the bar).
    folder : Path
        The exam's folder (<system>-exam/), holding img/, img/credits.json and the videos json.
    note : Path
        The vault note, the single source of the steps and findings.
    regions : dict
        Section number in the note -> (key, title, week, colour), in teaching order. Each region
        section holds its spine bullets, then one test table, then its pearls.
    general : list
        (section number, card title) for the note's opening sections, shown as the first band.
    tests : dict
        Test name as the note's table shows it -> (problem heading, picture in img/ or None).
    opening : dict
        Region key -> the TOSCE sentence said before that region's exam.
    h1, lead, find, root, root_note, video_credit : str
        Page text: the heading, the lead paragraph (HTML),
        the search placeholder, the spine shown at the root of the fan and its note (HTML), and who
        the videos are by (HTML).
    general_title, general_week, general_color : str
        The first band's header.
    spine_heading, spine_title : str
        Heading and card title of the spine card each region opens on.
    pearls_heading : str
        Heading of the card that closes each region.
    count_noun : str
        What a region's band header counts ("special tests", "manoeuvres").
    region_text : dict
        Region key -> {count_noun, spine_title, landmark_caption}, any of which overrides the
        exam-wide wording for that one region (neuro's "levels" and "The approach").
    video : dict
        Test name -> slug in the main channel's videos.json.
    video_page : str
        The main channel's page for a slug, with {slug} in it.
    region_video : dict
        Region key or general card title -> slugs of its videos.
    other_video : dict
        Test name -> {id, start, title, channel}: a YouTube video from another channel.
    clips : dict
        Test name, region key or general card title -> list of {mp4, title, page, secs}: video
        files played straight from their host (a course library such as Western's Health
        Education Media Library), each in a <video> made only when tapped.
    extra_cards : dict
        Region key -> test cards the note gives as prose, not table rows (MSK's Ottawa rules).
    walk : dict
        Region key or general card title -> list of {id, title, channel}: YouTube walkthroughs
        shown on that spine card, played only when tapped.
    """

    key: str
    folder: Path
    note: Path
    regions: dict
    general: list
    tests: dict
    opening: dict
    h1: str
    lead: str
    find: str
    root: str
    root_note: str
    video_credit: str
    general_title: str = "General exam"
    general_week: str = ""
    general_color: str = "#4a4f63"
    spine_heading: str = "General exam"
    spine_title: str = "Look · Feel · Move"
    pearls_heading: str = "Pearls"
    count_noun: str = "special tests"
    # what a card's two hidden parts are called: a history page asks and listens instead
    steps_label: str = "Steps"
    pos_label: str = "Positive"
    region_text: dict = field(default_factory=dict)
    video: dict = field(default_factory=dict)
    video_page: str = ""
    region_video: dict = field(default_factory=dict)
    other_video: dict = field(default_factory=dict)
    clips: dict = field(default_factory=dict)
    extra_cards: dict = field(default_factory=dict)
    walk: dict = field(default_factory=dict)
    # term -> (regex, definition): every mention in the page's prose is underlined and shows its
    # definition in a pop-up on hover, focus or tap (headings, buttons and links are left alone)
    glossary: dict = field(default_factory=dict)
    # the label on the accordion of a region's library clips (range-of-motion clips on the MSK pages)
    moves_label: str = "Movements"
    # region key -> {test name: (problem, picture)}, overriding tests for that region only
    region_tests: dict = field(default_factory=dict)
    # region_video from the course's own suggested list (MSK Medicine for MSK) plays before
    # Hamzah Algodi's walk-throughs; a teaching channel picked for the page (Geeky Medics) plays after
    official_region_video: bool = False
    # general card title -> how to lay it out instead of plain prose:
    # gait = {"title", "watch": [(label, slug)], "videos": {gait name: [(label, slug)]}} renders the
    # gait section as watch chips, definitions, assessment and one "seen with" card per abnormal gait;
    # roots = {"title", "upper"/"lower": {"myotome", "dermatome", "reflex": slug}, "mrc": slug} splits
    # the root table into upper and lower limb panels, each video beside what it demonstrates
    gait: dict = field(default_factory=dict)
    roots: dict = field(default_factory=dict)
    # region key -> [(movement, degrees)], drawn as dials under the region's look, feel, move;
    # degrees is the end of a 0-N range, or a (low, high) pair for a range that starts past 0
    rom: dict = field(default_factory=dict)
    rom_source: str = ""
    # region key -> [{"file", "caption", "credit"}]: extra pictures in a collapsed accordion beside
    # the region's look, feel, move (for figures the note embeds that are not test pictures)
    region_pictures: dict = field(default_factory=dict)
    videos: dict = field(default_factory=dict, init=False)


def opening(exam: Exam, key: str) -> str:
    """The sentence that opens a region's exam in a TOSCE."""
    if key not in exam.opening:
        return ""
    return f'<p class="say"><b>Say first:</b> "{exam.opening[key]}"</p>'


def other_video(exam: Exam, name: str) -> str:
    """Render a click-to-play video from another channel (YouTube loads only when tapped)."""
    v = exam.other_video[name]
    start = f"&start={v['start']}" if v.get("start") else ""
    page = f"https://www.youtube.com/watch?v={v['id']}{start.replace('&start=', '&t=')}"
    return (f'<button class="vid" data-yt="{v["id"]}" data-start="{v.get("start", 0)}" data-page="{page}">'
            f'<span>▶ {html.escape(v["title"])} ({html.escape(v["channel"])})</span></button>')


def clips(exam: Exam, key: str) -> str:
    """Render the tap-to-play buttons for the video files filed under a test, region or card."""
    out = []
    for v in exam.clips.get(key, []):
        secs = f" ({v['secs'] // 60}:{v['secs'] % 60:02d})" if v.get("secs") else ""
        out.append(f'<button class="vid" data-mp4="{html.escape(v["mp4"])}" data-page="{html.escape(v["page"])}">'
                   f'<span>▶ {html.escape(v["title"])}{secs}</span></button>')
    return "".join(out)


def walks(exam: Exam, key: str) -> str:
    """Render the tap-to-play YouTube walkthroughs filed under a region or card."""
    return "".join(
        f'<button class="vid" data-yt="{v["id"]}" data-start="0" data-page="https://www.youtube.com/watch?v={v["id"]}">'
        f'<span>▶ {html.escape(v["title"])} ({html.escape(v["channel"])})</span></button>'
        for v in exam.walk.get(key, []))


def video(exam: Exam, slug: str, thumb: bool = False, label: str = "") -> str:
    """Render a click-to-play video from the exam's main channel (YouTube loads only when tapped).

    Parameters
    ----------
    exam : Exam
        The exam, for its videos.json and the channel's page address.
    slug : str
        The video's slug in videos.json.
    thumb : bool
        Show the video's thumbnail as the button, for the spine cards.
    label : str
        A short name for the button instead of the video's title (the gait and root chips).

    Returns
    -------
    str
        HTML for the button, or a plain link when the page has no video.
    """
    v = exam.videos[slug]
    page = exam.video_page.format(slug=slug)
    title = html.escape(label or v["title"])
    if not v["id"]:
        return f'<a class="vid link" href="{page}" target="_blank" rel="noopener">{title} (page)</a>'
    img = (f'<img src="https://i.ytimg.com/vi/{v["id"]}/hqdefault.jpg" alt="" loading="lazy">'
           if thumb else "")
    return (f'<button class="vid{" big" if thumb else ""}" data-yt="{v["id"]}" data-page="{page}">{img}'
            f'<span>▶ {title}</span></button>')


def inline(md: str) -> str:
    """Convert the note's inline markdown (wikilinks, bold) to HTML text.

    Parameters
    ----------
    md : str
        One table cell.

    Returns
    -------
    str
        Escaped HTML: <b> for bold, ==highlights== dropped, and a tag for
        "(advanced: <session>)" and "(extra: ...)".
    """
    md = re.sub(r"\[\[[^\]|\\]*\\?\|([^\]]*)\]\]", r"\1", md)
    md = re.sub(r"\[\[([^\]]*)\]\]", r"\1", md)
    out = html.escape(md, quote=False)
    out = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", out)
    out = re.sub(r"==(.+?)==", r"\1", out)  # the note's objective highlights stay in the vault, off the page
    out = re.sub(r"\(advanced:\s*([^()]+)\)", r'<span class="tag">later: \1</span>', out)
    return re.sub(r"\(extra:\s*([^()]+)\)", r'<span class="tag" title="\1">extra</span>', out)


def plain(md: str) -> str:
    """Return a cell as plain text, for matching test names."""
    return re.sub(r"<[^>]+>", "", html.unescape(inline(md))).strip()


def read_sections(path: Path) -> dict[int, list[str]]:
    """Split the note into its numbered sections.

    Parameters
    ----------
    path : Path
        The summary note.

    Returns
    -------
    dict
        Section number -> the lines under its heading (heading excluded).
    """
    sections: dict[int, list[str]] = {}
    current = None
    for line in path.read_text(encoding="utf-8").splitlines():
        head = re.match(r"## (\d+)\. ", line)
        if head:
            current = int(head.group(1))
            sections[current] = []
        elif line.startswith("**High-yield") or line.startswith("**Image credits"):
            current = None
        elif current is not None:
            sections[current].append(line)
    return sections


def md_block(lines: list[str]) -> str:
    """Render the note's prose (paragraphs, nested bullets, tables) as HTML.

    Image embeds are dropped: the page shows only openly licensed pictures.

    Parameters
    ----------
    lines : list of str
        Markdown lines from one part of a section.

    Returns
    -------
    str
        HTML.
    """
    out, depth, table = [], 0, []

    def close_lists(to: int) -> None:
        nonlocal depth
        while depth > to:
            out.append("</li></ul>")
            depth -= 1

    def flush_table() -> None:
        if not table:
            return
        rows = [[inline(c.strip()).replace("&lt;br&gt;", "<br>") for c in re.split(r"(?<!\\)\|", r)[1:-1]]
                for r in table if not r.startswith("| ---")]
        head = "".join(f"<th>{c}</th>" for c in rows[0])
        body = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows[1:])
        out.append(f'<div class="tw"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>')
        table.clear()

    for line in lines:
        if line.startswith("|"):
            close_lists(0)
            table.append(line)
            continue
        flush_table()
        if not line.strip() or line.strip().startswith("![[") or line.strip() == "---":
            continue
        bullet = re.match(r"( *)- (.*)", line)
        if bullet:
            level = len(bullet.group(1)) // 2 + 1
            if level > depth:
                while depth < level:
                    out.append("<ul><li>")
                    depth += 1
            else:
                close_lists(level)
                out.append("</li><li>")
            out.append(inline(bullet.group(2)))
        else:
            close_lists(0)
            out.append(f"<p>{inline(line)}</p>")
    close_lists(0)
    flush_table()
    return "".join(out)


def table_lines(lines: list[str]) -> list[str]:
    """The markdown table rows in a block, header and separator included."""
    return [l for l in lines if l.startswith("|")]


def cells(line: str) -> list[str]:
    """One markdown table row's cells, stripped."""
    return [c.strip() for c in re.split(r"(?<!\\)\|", line)[1:-1]]


def labelled(lines: list[str]) -> dict[str, list[str]]:
    """Group a section's prose under its bold-only label lines ("**Definitions**"); the lines
    before the first label go under "". Table rows are left out."""
    groups, current = {"": []}, ""
    for line in lines:
        label = re.fullmatch(r"\*\*([^*]+)\*\*", line.strip())
        if label:
            current = label.group(1)
            groups[current] = []
        elif not line.startswith("|"):
            groups[current].append(line)
    return groups


def chips(buttons: str) -> str:
    """A row of small video buttons; a tapped one opens full width under the row."""
    return f'<div class="chips">{buttons}</div>' if buttons else ""


def gait_body(exam: Exam, lines: list[str]) -> str:
    """Render the gait section: watch, definitions beside assessment, then one card per gait.

    The note's section holds an opening line, a **Definitions** list ("- **Term**: meaning"),
    an **Assessment** list, and a table of Gait | Seen with | What you see, whose last cell
    separates its points with " · ".
    """
    groups = labelled(lines)
    defs = "".join(f"<dt>{inline(m.group(1))}</dt><dd>{inline(m.group(2))}</dd>"
                   for m in (re.match(r"- \*\*(.+?)\*\*:\s*(.*)", l) for l in groups.get("Definitions", [])) if m)
    cards = []
    for row in table_lines(lines)[2:]:
        name, seen, see = cells(row)[:3]
        name = plain(name)
        points = "".join(f"<li>{inline(p.strip())}</li>" for p in see.split(" · "))
        vids = "".join(video(exam, v, label=t) for t, v in exam.gait.get("videos", {}).get(name, []))
        cards.append(f'<div class="gcard"><span class="eyebrow">Seen with</span><h5>{html.escape(name)} gait</h5>'
                     f'<p class="seen">{inline(seen)}</p><ul>{points}</ul>{chips(vids)}</div>')
    # the course videos, then any library clip filed under the card (a patient walking)
    watch = "".join(video(exam, v, label=t) for t, v in exam.gait.get("watch", [])) + clips(exam, exam.gait["title"])
    return (md_block(groups[""])
            + (f'<h5 class="sub">Watch</h5>{chips(watch)}' if watch else "")
            + f'<div class="pair"><div><h5 class="sub">Definitions</h5><dl class="defs">{defs}</dl></div>'
              f'<div><h5 class="sub">Assessment</h5>{md_block(groups.get("Assessment", []))}</div></div>'
            + f'<h5 class="sub">Common abnormal gaits</h5><div class="gcards">{"".join(cards)}</div>')


def roots_body(exam: Exam, lines: list[str]) -> str:
    """Render the neuro screen as an upper limb panel (C and T roots) and a lower limb panel
    (L and S roots), each with its myotome, dermatome and reflex videos over the table.

    A note bullet naming the lumbar spine goes under the lower limb panel, one naming the cervical
    spine under the upper; the MRC scale line carries the muscle testing video.
    """
    rows = table_lines(lines)
    head, body = rows[:2], rows[2:]
    upper = [r for r in body if plain(cells(r)[0])[:1] in "CT"]
    lower = [r for r in body if r not in upper]
    prose = [l for l in lines if not l.startswith("|")]
    bullets = [l for l in prose if l.startswith("- ")]
    notes = {"upper": [l for l in bullets if "cervical" in l.lower()],
             "lower": [l for l in bullets if "lumbar" in l.lower() and "cervical" not in l.lower()]}
    rest = [l for l in prose if l not in notes["upper"] + notes["lower"]]

    def span(group: list[str]) -> str:
        return f'{plain(cells(group[0])[0]).split("-")[0]} to {plain(cells(group[-1])[0]).split("-")[-1]}'

    panels = []
    for key, title, group in (("upper", "Upper limb", upper), ("lower", "Lower limb", lower)):
        if not group:
            continue
        vids = exam.roots.get(key, {})
        buttons = "".join(video(exam, vids[k], label=t) for k, t in
                          (("myotome", "Myotomes"), ("dermatome", "Dermatomes"), ("reflex", "Reflexes")) if k in vids)
        panels.append(f'<div class="rpanel"><h5 class="sub">{title} <span>{span(group)}</span></h5>{chips(buttons)}'
                      f'{md_block(head + group)}{md_block(notes[key])}</div>')
    out = []
    for line in rest:
        part = md_block([line])
        if "MRC" in line and exam.roots.get("mrc"):
            part = f'<div class="mrc">{part}{chips(video(exam, exam.roots["mrc"], label="Muscle testing, MRC scale"))}</div>'
        out.append(part)
    return f'<div class="rpanels">{"".join(panels)}</div>{region_pictures(exam, "roots")}{"".join(out)}'


def general_body(exam: Exam, title: str, lines: list[str]) -> str:
    """A general card's body: the gait or root layout when the exam asks for it, else prose."""
    if exam.gait and title == exam.gait["title"]:
        return gait_body(exam, lines)
    if exam.roots and title == exam.roots["title"]:
        return roots_body(exam, lines)
    return md_block(lines)


def dial(label: str, deg) -> str:
    """One range-of-motion dial: a half circle from 0 to 180 degrees, the normal range shaded.

    Parameters
    ----------
    label : str
        The movement, e.g. "Flexion".
    deg : int or tuple
        The end of a 0-N range, or (low, high) for a range that starts past 0.

    Returns
    -------
    str
        A figure with an inline SVG and the range written under it.
    """
    lo, hi = deg if isinstance(deg, tuple) else (0, deg)
    cx, cy, r = 60, 56, 46
    pt = lambda a, rad=r: (cx - rad * math.cos(math.radians(a)), cy - rad * math.sin(math.radians(a)))
    a0, a1 = min(lo, 180), min(hi, 180)
    x0, y0 = pt(a0)
    x1, y1 = pt(a1)
    ticks = "".join(f'<line x1="{pt(a, r + 4)[0]:.1f}" y1="{pt(a, r + 4)[1]:.1f}" x2="{pt(a, r + 9)[0]:.1f}" '
                    f'y2="{pt(a, r + 9)[1]:.1f}"/>' for a in (0, 30, 60, 90, 120, 150, 180))
    wedge = f'M{cx},{cy} L{x0:.1f},{y0:.1f} A{r},{r} 0 0 1 {x1:.1f},{y1:.1f} Z'
    text = f"{lo}–{hi}°" if lo else f"0–{hi}°"
    return (f'<figure class="dial"><svg viewBox="0 0 120 66" aria-hidden="true">'
            f'<path class="track" d="M{cx - r},{cy} A{r},{r} 0 0 1 {cx + r},{cy}"/>'
            f'<g class="ticks">{ticks}</g><path class="arc" d="{wedge}"/>'
            f'<line class="base" x1="{cx - r - 6}" y1="{cy}" x2="{cx}" y2="{cy}"/>'
            f'<line class="arm" x1="{cx}" y1="{cy}" x2="{x1:.1f}" y2="{y1:.1f}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="3.2"/></svg>'
            f'<figcaption><b>{text}</b><span>{html.escape(label)}</span></figcaption></figure>')


def rom_block(exam: Exam, key: str) -> str:
    """The region's normal ranges of motion as a row of dials, or nothing."""
    moves = exam.rom.get(key)
    if not moves:
        return ""
    source = f'<span>{html.escape(exam.rom_source)}</span>' if exam.rom_source else ""
    if isinstance(moves, str):  # a region with no numbers: what to check instead
        inner = f'<p>{moves}</p>'
    else:
        inner = f'<div class="dials">{"".join(dial(l, d) for l, d in moves)}</div>'
    return (f'<details class="acc moves rom"><summary>Normal range of motion</summary>'
            f'<div>{f"""<p class="romsrc">{source}</p>""" if source else ""}{inner}</div></details>')


def split_region(lines: list[str]) -> tuple[list[str], list[str]]:
    """Split a region section into the spine lines (look, feel, move for MSK) before its test table
    and the pearls after it."""
    first = next(i for i, l in enumerate(lines) if l.startswith("|"))
    last = max(i for i, l in enumerate(lines) if l.startswith("|"))
    return lines[:first], lines[last + 1:]

def read_note(exam: Exam) -> list[dict]:
    """Read every test row of the note's region tables, with its section number.

    Parameters
    ----------
    exam : Exam
        The exam, for its note and regions.

    Returns
    -------
    list of dict
        One dict per row: section, name, for, steps, pos.
    """
    rows, section = [], None
    for line in exam.note.read_text(encoding="utf-8").splitlines():
        head = re.match(r"## (\d+)\. ", line)
        if head:
            section = int(head.group(1))
            continue
        if section not in exam.regions or not line.startswith("| ") or line.startswith("| ---"):
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line)[1:-1]]
        if len(cells) < 4 or cells[2] in ("Steps", exam.steps_label) or cells[1] == "Looks for":
            continue
        steps = [re.sub(r"^\d+\.\s*", "", s) for s in cells[2].split("<br>")]
        # a leading "N. " on the name numbers the card (the order to do the region's tests in)
        num = re.match(r"(\d+)\.\s+", cells[0])
        cells[0] = cells[0][num.end():] if num else cells[0]
        # an advanced or extra tag on the name moves to the looks-for line, so the name stays the key
        tags = re.findall(r"\((?:advanced|extra):[^()]+\)", cells[0])
        name = re.sub(r"\s*\((?:advanced|extra):[^()]+\)", "", cells[0])
        rows.append({"section": section, "num": num.group(1) if num else "", "name": plain(name), "for": inline(" ".join([cells[1], *tags])),
                     "steps": [inline(s) for s in steps], "pos": inline(cells[3])})
    return rows


def build_regions(exam: Exam, rows: list[dict], sections: dict[int, list[str]]) -> list[dict]:
    """Group the note's rows into regions and, inside each, problem headings.

    Parameters
    ----------
    exam : Exam
        The exam, for its regions, general sections and test map.
    rows : list of dict
        Output of read_note.
    sections : dict
        Output of read_sections, for each region's spine and pearls.

    Returns
    -------
    list of dict
        The general band, then the regions in note order, each with its
        problems in first-seen order.
    """
    missing = [r["name"] for r in rows if r["name"] not in exam.tests]
    if missing:
        sys.exit(f"tests not mapped in tests: {missing}")
    regions = []
    if exam.general:
        regions.append({"key": "general", "title": exam.general_title, "week": exam.general_week,
                        "color": exam.general_color, "exam": None, "pearls": None,
                        "wide": [(title, general_body(exam, title, sections[num])) for num, title in exam.general],
                        "problems": []})
    for num, (key, title, week, color) in exam.regions.items():
        before, after = split_or_all(sections[num])
        regions.append({"key": key, "title": title, "week": week, "color": color,
                        "exam": md_block(before), "pearls": md_block(after), "wide": []})
        regions[-1]["problems"] = problems_for(exam, rows, num, key)
    return regions


def split_or_all(lines: list[str]) -> tuple[list[str], list[str]]:
    """split_region, for a region whose section has no test table yet: all of it is the spine."""
    return split_region(lines) if any(l.startswith("|") for l in lines) else (lines, [])


def problems_for(exam: Exam, rows: list[dict], num: int, key: str) -> list[dict]:
    """Group one region's tests under their problem headings."""
    problems: dict[str, list] = {}
    for r in (r for r in rows if r["section"] == num):
        problem, img = exam.region_tests.get(key, {}).get(r["name"]) or exam.tests[r["name"]]
        problems.setdefault(problem, []).append({**r, "img": img})
    for extra in exam.extra_cards.get(key, []):
        problems.setdefault(extra["problem"], []).append(extra)
        # "after": the problem heading this card's heading follows (so it sits in the exam order)
        if extra.get("after") in problems:
            order = list(problems)
            order.remove(extra["problem"])
            order.insert(order.index(extra["after"]) + 1, extra["problem"])
            problems = {k: problems[k] for k in order}
    return [{"name": k, "tests": v} for k, v in problems.items()]


def frame_style(exam: Exam, name: str) -> str:
    """Return a style attribute with the animation page's frame aspect ratio, or "" if it sets none.

    Parameters
    ----------
    exam : Exam
        The exam whose img/ folder holds the page.
    name : str
        The animation page's file name in img/.
    """
    text = (exam.folder / "img" / name).read_text(encoding="utf-8")
    m = re.search(r'<meta name="frame-aspect" content="(\d+)/(\d+)">', text)
    return f' style="aspect-ratio:{m.group(1)}/{m.group(2)}"' if m else ""


def card(exam: Exam, t: dict) -> str:
    """Render one test card."""
    # a picture ending in .html is an animation page (with its own play/pause), shown in an iframe
    # shaped by the page's <meta name="frame-aspect" content="w/h">
    media = (f'<iframe class="anim" src="img/{t["img"]}" title="{html.escape(t["name"])} animation" loading="lazy"'
             f'{frame_style(exam, t["img"])}></iframe>'
             if t.get("img", "").endswith(".html") else
             f'<img src="img/{t["img"]}" alt="{html.escape(t["name"])}" loading="lazy">')
    img = (f'<details class="acc moves pic"><summary>Picture</summary><div>{media}</div></details>'
           if t.get("img") else "")
    steps = "".join(f"<li>{s}</li>" for s in t["steps"])
    words = " ".join([t["name"], re.sub(r"<[^>]+>", "", t["for"])]).lower()
    return (f'<article class="test" tabindex="0" data-words="{html.escape(words)}">'
            f'<h4>{f"""<span class="num">{t["num"]}.</span> """ if t.get("num") else ""}{html.escape(t["name"])}</h4><p class="for">{t["for"]}</p>{img}'
            f'<div class="hide h1"><span class="lbl">{html.escape(exam.steps_label)}</span><ol>{steps}</ol></div>'
            f'<div class="hide h2 pos"><span class="lbl">{html.escape(exam.pos_label)}</span><p>{t["pos"]}</p></div>'
            f'{f"""<div class="hide h2 vids">{video(exam, exam.video[t["name"]])}</div>""" if t["name"] in exam.video else ""}'
            f'{f"""<div class="hide h2 vids">{other_video(exam, t["name"])}</div>""" if t["name"] in exam.other_video else ""}'
            f'{f"""<div class="hide h2 vids">{clips(exam, t["name"])}</div>""" if t["name"] in exam.clips else ""}'
            f'</article>')


def wide_card(exam: Exam, title: str, body: str, slugs: list[str] | None = None, side: str = "",
              clip_key: str = "") -> str:
    """Render a full-width card of prose (a spine routine, gait, pearls), with its
    videos and a picture (side) beside the text when given; clip_key names its video files."""
    words = (title + " " + re.sub(r"<[^>]+>", " ", body)).lower()
    # official videos first (the course's suggested list), then Hamzah's, then the library's
    # range-of-motion clips folded into their own "Movements" accordion
    moves = exam.clips.get(clip_key, []) if clip_key else []
    walk = walks(exam, clip_key) if clip_key else ""
    region = "".join(video(exam, v, thumb=i == 0 and not (side or walk)) for i, v in enumerate(slugs or []))
    side += region + walk if exam.official_region_video else walk + region
    if moves:
        side += (f'<details class="acc moves"><summary>{html.escape(exam.moves_label)} ({len(moves)})</summary>'
                 f'<div>{clips(exam, clip_key)}</div></details>')
    side += rom_block(exam, clip_key) if clip_key else ""
    return (f'<article class="test wide" tabindex="0" data-words="{html.escape(words)}">'
            f'<h4>{html.escape(title)}</h4><div class="hide h1{" split" if side else ""}"><div class="xprose">{body}</div>'
            f'{f"""<div class="aside">{side}</div>""" if side else ""}</div>'
            f'</article>')


def landmarks(exam: Exam, key: str) -> str:
    """Render the region's labelled landmark diagram (img/<key>-landmarks.jpg), when there is one."""
    name = f"{key}-landmarks.jpg"
    if not (exam.folder / "img" / name).exists():
        return ""
    caption = exam.region_text.get(key, {}).get("landmark_caption")
    alt = f"{html.escape(next(r[1] for r in exam.regions.values() if r[0] == key))} diagram" if caption else f"Landmarks to feel: {key}"
    return (f'<figure class="lm"><a href="img/{name}" target="_blank" rel="noopener">'
            f'<img src="img/{name}" alt="{alt}" loading="lazy"></a>'
            f'<figcaption>{html.escape(caption) if caption else "Landmarks to feel · tap to enlarge"}</figcaption></figure>'
            + landmark_live(exam, key))


def landmark_live(exam: Exam, key: str) -> str:
    """The button under a landmark chart that also exists as an interactive page (region_text's
    landmark_interactive: its path from the page), filled and labelled like the notes' one."""
    href = exam.region_text.get(key, {}).get("landmark_interactive")
    if not href:
        return ""
    return (f'<a class="lm-live" href="{html.escape(href)}" target="_blank" rel="noopener" '
            f'title="In a new tab: focus a column or box, walk the chart\'s questions, or test yourself">'
            f'▶ Interactive: focus, walk, test yourself</a>')


def region_pictures(exam: Exam, key: str) -> str:
    """Render a region's extra pictures (exam.region_pictures) as one collapsed accordion."""
    pics = exam.region_pictures.get(key, [])
    if not pics:
        return ""
    figs = "".join(f'<figure class="lm"><a href="img/{html.escape(p["file"])}" target="_blank" rel="noopener">'
                   f'<img src="img/{html.escape(p["file"])}" alt="{html.escape(p["caption"])}" loading="lazy"></a>'
                   f'<figcaption>{html.escape(p["caption"])}<br><i>{html.escape(p["credit"])}</i></figcaption></figure>'
                   for p in pics)
    label = exam.region_text.get(key, {}).get("pictures_label", "Pictures")
    return f'<details class="acc moves pic"><summary>{html.escape(label)} ({len(pics)})</summary><div>{figs}</div></details>'


GLOSS_SKIP = {"h1", "h2", "h3", "h4", "a", "button", "summary", "script", "style", "textarea", "figcaption"}


def gloss(page: str, glossary: dict) -> str:
    """Wrap each glossary term in the page's text in an underlined span carrying its definition.

    Parameters
    ----------
    page : str
        Rendered HTML (the bands).
    glossary : dict
        Term -> (regex, definition).

    Returns
    -------
    str
        The HTML with every mention outside headings, links and buttons wrapped.
    """
    if not glossary:
        return page
    names = list(glossary)
    # one alternation, longest terms first, so a term never matches inside another's wrapper
    order = sorted(range(len(names)), key=lambda i: -len(glossary[names[i]][0]))
    combined = re.compile("|".join(rf"(?P<g{i}>(?<![\w-])(?:{glossary[names[i]][0]})(?![\w-]))" for i in order), re.I)

    def wrap(m: re.Match) -> str:
        name = names[int(m.lastgroup[1:])]
        return (f'<span class="term" tabindex="0" data-term="{html.escape(name)}" '
                f'data-def="{html.escape(glossary[name][1])}">{m.group(0)}</span>')
    out, skip = [], []
    for part in re.split(r"(<[^>]+>)", page):
        if part.startswith("<"):
            m = re.match(r"<(/?)([a-zA-Z0-9]+)", part)
            if m and m.group(2).lower() in GLOSS_SKIP:
                if m.group(1):
                    if skip and skip[-1] == m.group(2).lower():
                        skip.pop()
                elif not part.endswith("/>"):
                    skip.append(m.group(2).lower())
            out.append(part)
            continue
        if skip or not part.strip():
            out.append(part)
            continue
        part = combined.sub(wrap, part)
        out.append(part)
    return "".join(out)


def render(exam: Exam, regions: list[dict], credits: list[dict]) -> str:
    """Render the whole page."""
    def numbered(r: dict) -> int:
        """How many numbered tests a region has (tests done together share one number)."""
        return len({t["num"] for p in r["problems"] for t in p["tests"] if t.get("num")})

    chips = "".join(f'<a class="rchip" href="#{r["key"]}" style="--c:{r["color"]}">'
                    f'<b>{r["title"]}</b><span>{r["week"]}</span>'
                    f'{f"""<span class="rn">{numbered(r)} {exam.count_noun}</span>""" if numbered(r) else ""}</a>'
                    for r in regions)
    bands = []
    for r in regions:
        # the gait and root cards carry their videos inside, beside what each shows, not in a side column
        inside = {exam.gait.get("title"), exam.roots.get("title")} - {None}
        wides = [("", t, b, exam.region_video.get(t), "", "" if t in inside else t) for t, b in r["wide"]]
        if r["exam"]:
            wides.insert(0, (exam.spine_heading, exam.region_text.get(r["key"], {}).get("spine_title", exam.spine_title), opening(exam, r["key"]) + r["exam"],
                             exam.region_video.get(r["key"]), landmarks(exam, r["key"]) + region_pictures(exam, r["key"]), r["key"]))
        top = "".join(f'<div class="prob">{f"<h3>{html.escape(h)}</h3>" if h else ""}'
                      f'<div class="tests">{wide_card(exam, t, b, v, side, k)}</div></div>' for h, t, b, v, side, k in wides)
        probs = "".join(f'<div class="prob" style="--n:{min(len(p["tests"]), 4)}"><h3>{html.escape(p["name"])}</h3>'
                        f'<div class="tests">{"".join(card(exam, t) for t in p["tests"])}</div></div>'
                        for p in r["problems"])
        # the hand-off from look, feel, move to the tests, for regions with numbered tests
        cue = (f'<p class="stcue">Now the <b>{numbered(r)} {html.escape(exam.count_noun)}</b></p>'
               if numbered(r) else "")
        probs = f'{cue}<div class="probs">{probs}</div>'
        foot = (f'<div class="prob"><h3>{html.escape(exam.pearls_heading)}</h3><div class="tests">'
                f'{wide_card(exam, "Remember", r["pearls"])}</div></div>' if r["pearls"] else "")
        # a region whose tests are numbered counts the numbers (tests done together share one;
        # extras have none); otherwise every test card counts
        n = numbered(r) or sum(len(p["tests"]) for p in r["problems"])
        noun = exam.region_text.get(r["key"], {}).get("count_noun", exam.count_noun)
        count = f" · {n} {noun}" if n else ""
        bands.append(f'<section class="band" id="{r["key"]}" style="--c:{r["color"]}">'
                     f'<header class="bandhead"><h2>{r["title"]}</h2><span>{r["week"]}{count}</span></header>'
                     f'{top}{probs}{foot}</section>')
    landmark_names = {f"Landmarks: {key}": (f"{title} diagram" if "landmark_caption" in exam.region_text.get(key, {})
                                            else f"{title} landmarks diagram")
                      for key, title, _w, _c in exam.regions.values()}
    # only a web address is linked: drawn pictures and textbook figures from student notes have none
    source = lambda c: (f', <a href="{html.escape(c["source_page_url"])}">source</a>'
                        if c["source_page_url"].startswith("http") else "")
    items = "".join(
        f'<li>{html.escape(landmark_names.get(c["test"], c["test"]))}: {html.escape(c["author"])}, {html.escape(c["licence"])}'
        f'{source(c)}</li>' for c in credits)
    cred = (f'<details class="acc"><summary>Image credits ({len(credits)})</summary><p>Images used for non-commercial teaching under their own licences '
            f'(Creative Commons or public domain; textbook figures from student notes remain their publishers&#39; copyright). Some were cropped to hide faces or handwriting.</p><ul>{items}</ul></details>') if credits else ""
    cs = clinical_skills
    sec, _key, name, taught, _page, _what = next(s for s in cs.SKILLS if s[1] == exam.key)
    sec_name = next(s[1] for s in cs.SECTIONS if s[0] == sec)
    eyebrow = f"Schulich Clinical Skills &middot; {html.escape(sec_name)} &middot; " + " &rarr; ".join(cs.COURSES[c] for c in taught)
    fill = {"HEAD": cs.head(f"{name} - Clinical skills"), "NAV": cs.exam_nav(exam.key), "FOOT": cs.FOOT,
            "EYEBROW": eyebrow,
            "H1": exam.h1, "LEAD": exam.lead, "FIND": exam.find, "ROOT": exam.root, "ROOT_NOTE": exam.root_note,
            "VIDEO_CREDIT": exam.video_credit, "COLS": str(len(regions)), "EDGE": f"{50 / len(regions):.1f}",
            "CHIPS": chips, "BANDS": gloss("".join(bands), exam.glossary), "CREDITS": cred}
    return re.sub(r"\{\{([A-Z0-9_]+)\}\}", lambda m: fill[m.group(1)], PAGE)


PAGE = """{{HEAD}}<style>
/* the exam's own pieces, in the portal's tokens (base.css): --card-bg, --text, --border, --accent */
.xm{--card:var(--card-bg);--ink:var(--text);--line:var(--border);--ok:#2f6b4f;--ok-bg:#e9f4ee;--rail:#6b6380;font-size:15px;line-height:1.5}
:root[data-theme="dark"] .xm{--ok:#7fd1a6;--ok-bg:#16291f;--rail:#a89fbb}
html{scroll-behavior:smooth}
.q-masthead .lead a{color:var(--accent);text-decoration:underline;text-underline-offset:2px}
.xm h2,.xm h3{font-family:var(--serif);font-weight:600;margin:0;letter-spacing:-.01em}
.bar{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(6px);padding:10px 0;margin:4px 0 6px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;border-bottom:1px solid var(--line)}
.bar input{flex:1;min-width:180px;font:.88rem var(--sans);padding:8px 12px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
.hint{font-size:.8rem;color:var(--muted);width:100%;margin:0}
/* the tree: root fans out to every region */
.tree{margin-top:22px}
.root{background:#201436;color:#fff;border-radius:12px;padding:12px 16px;text-align:center;max-width:760px;margin:0 auto}
.root b{font-family:var(--serif);font-size:18px;font-weight:600}
.root p{margin:4px 0 0;color:#d8cfe8;font-size:14px}
.stem{width:2px;height:18px;background:var(--rail);margin:0 auto}
.fan{display:grid;grid-template-columns:repeat({{COLS}},1fr);gap:8px;position:relative;padding-top:18px}
.fan::before{content:"";position:absolute;top:0;left:{{EDGE}}%;right:{{EDGE}}%;height:2px;background:var(--rail)}
.rchip{position:relative;display:block;text-align:center;text-decoration:none;color:#fff;background:var(--c);border-radius:10px;padding:8px 6px}
.rchip::before{content:"";position:absolute;top:-18px;left:50%;width:2px;height:12px;background:var(--rail)}
.rchip::after{content:"";position:absolute;top:-7px;left:calc(50% - 5px);border:5px solid transparent;border-top:6px solid var(--rail)}
.rchip b{display:block;font-size:14px}.rchip span{font-size:12px;opacity:.9}.rchip .rn{display:block;font-size:11px}
@media (max-width:980px){.fan{grid-template-columns:repeat(5,1fr);padding-top:12px}.fan::before,.rchip::before,.rchip::after{display:none}.stem{display:none}}
@media (max-width:420px){.fan{grid-template-columns:repeat(2,1fr)}}
/* region bands */
.band{margin-top:28px;border-radius:14px;padding:10px;background:color-mix(in srgb,var(--c) 9%,transparent);scroll-margin-top:calc(var(--barh,58px) + 64px)}
.bandhead{background:var(--c);color:#fff;border-radius:10px;padding:9px 14px;display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap}
.bandhead h2{font-size:22px}.bandhead span{font-size:13px;opacity:.9}
.prob{margin-top:12px}
.stcue{margin:16px 4px 0;font-size:15px;color:color-mix(in srgb,var(--c) 80%,var(--ink))}
.prob h3{font-size:16px;color:color-mix(in srgb,var(--c) 80%,var(--ink));margin:0 4px 6px}
.probs{display:flex;flex-wrap:wrap;gap:0 14px}
.probs>.prob{flex:var(--n) 1 calc(var(--n) * 250px + (var(--n) - 1) * 10px);min-width:0;max-width:calc(var(--n) * 380px + (var(--n) - 1) * 10px)}
.say{margin:0 0 8px;padding:8px 10px;border-left:3px solid var(--c);background:color-mix(in srgb,var(--c) 8%,var(--card));border-radius:6px}
.tests{display:grid;align-items:stretch;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}
.test{display:flex;flex-direction:column;background:var(--card);border:1.5px solid color-mix(in srgb,var(--c) 45%,var(--line));border-radius:10px;padding:10px 12px;position:relative;outline-offset:2px}
.test h4{margin:0;font-size:15px}.test h4 .num{color:var(--c)}
.test .for{margin:2px 0 6px;color:var(--muted);font-size:13px}
.test img{display:block;width:100%;height:170px;object-fit:contain;background:#fff;border-radius:8px;border:1px solid var(--line)}.test iframe.anim{display:block;width:100%;aspect-ratio:320/410;border:1px solid var(--line);border-radius:8px;background:#fff}
.test .pic{margin:0 0 4px}
.test .vids{margin-top:auto;padding-top:8px}
.probs>.prob{display:flex;flex-direction:column}.probs>.prob>.tests{flex:1}
.test ol{margin:2px 0 0;padding-left:20px;font-size:13.5px}.test ol li{margin:2px 0}
.lbl{display:block;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-top:6px}
.pos{background:var(--ok-bg);border-radius:8px;padding:2px 8px 6px;margin-top:8px}
.pos .lbl{color:var(--ok)}.pos p{margin:2px 0 0;font-size:13.5px}
.pill{display:none}
.vid{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:6px 8px;font:500 13px var(--sans);cursor:pointer;margin-top:6px;text-decoration:none}
.vid:hover{border-color:var(--c)}
.vid.big{flex-direction:column;align-items:stretch;padding:0;overflow:hidden}
.vid.big img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block}
.vid.big span{padding:6px 8px}
.vid.on{border-color:var(--c)}.vid.big.on img{display:none}
.player{position:relative;aspect-ratio:16/9;margin-top:6px;border-radius:8px;overflow:hidden;background:#000}
.player iframe,.player video{position:absolute;inset:0;width:100%;height:100%;border:0;background:#000}
.split{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px}
@media (max-width:760px){.split{grid-template-columns:1fr}}
.aside .lm{margin:0}.aside .lm img{width:100%;border:1px solid var(--line);border-radius:8px;background:#fff}#lesion .aside .lm img{height:auto;max-height:620px;object-fit:contain}
.lm-live{display:inline-block;margin-top:8px;padding:5px 12px;border-radius:999px;background:var(--c,#4d5590);color:#fff;font-weight:600;font-size:12.5px;text-decoration:none;box-shadow:0 1px 3px rgba(0,0,0,.18)}.lm-live:hover{filter:brightness(1.1)}
.aside figcaption{font-size:12px;color:var(--muted);margin-top:2px}
.test.wide{grid-column:1/-1}
.xprose{font-size:13.5px}.xprose ul{margin:4px 0;padding-left:20px}.xprose li{margin:2px 0}.xprose p{margin:6px 0}
.tw{overflow-x:auto;margin:6px 0}.xprose table{border-collapse:collapse;width:100%;font-size:13px}
.xprose th,.xprose td{border:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}
.xprose th{background:color-mix(in srgb,var(--c) 14%,var(--card))}
.test.gone{display:none}.prob.gone,.band.gone{display:none}
.tag{display:inline-block;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 7px;margin-left:2px;vertical-align:1px}
.credits{margin-top:40px;font-size:12.5px;color:var(--muted)}.credits .credits ul{padding-left:18px}.acc{border:1px solid var(--line);border-radius:10px;margin-top:10px;background:var(--card)}
.acc>summary{cursor:pointer;padding:10px 14px;font-weight:600;font-size:14px;color:var(--ink);list-style:none;display:flex;justify-content:space-between;align-items:center}
.acc>summary::-webkit-details-marker{display:none}
.acc>summary::after{content:"+";font-size:18px;color:var(--muted)}
.acc[open]>summary::after{content:"-"}
.acc>p,.acc>ul{margin:0 14px 12px}
.acc.moves{border-radius:8px}.acc.moves>summary{padding:6px 8px;font-size:13px}.acc.moves>div{padding:0 8px 8px}.acc>ul{padding-left:18px}
/* the region chips stick under the search bar; once stuck they shrink to names only, the band in view ringed */
.fan{position:sticky;top:var(--barh,58px);z-index:4}
.fan.stuck{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;padding:6px 4px;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(6px);border-bottom:1px solid var(--line)}
.fan.stuck::before,.fan.stuck .rchip::before,.fan.stuck .rchip::after,.fan.stuck .rchip span{display:none}
.fan.stuck .rchip{flex:1 0 auto;padding:5px 12px;white-space:nowrap}
.fan.stuck .rchip b{font-size:13px}
.fan.stuck .rchip.on{box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--c)}
@media (max-width:600px){.fan.stuck{gap:5px;padding:5px 2px}.fan.stuck .rchip{flex:0 1 auto;padding:3px 9px;border-radius:999px}.fan.stuck .rchip b{font-size:12px}}
/* gait, root and range-of-motion layouts */
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}
.chips .vid{width:auto;margin:0;border-radius:999px;border-color:transparent;background:color-mix(in srgb,var(--c) 15%,var(--card));padding:4px 11px;font-size:12.5px;font-weight:600}
.chips .player{flex-basis:100%;margin:0}
.xprose h5.sub{font-size:14.5px;margin:14px 0 4px}.xprose h5.sub span{font-weight:500;color:var(--muted);font-size:12.5px;margin-left:6px}
.xprose>h5.sub:first-child,.rpanel>h5.sub{margin-top:4px}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:0 24px}
.defs{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:4px 0}.defs dt{font-weight:600}.defs dd{margin:0;color:var(--muted)}
.gcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr));gap:10px;margin-top:4px}
.gcard{border:1px solid var(--line);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:3px;background:var(--card)}
.gcard .eyebrow{font:600 11px ui-monospace,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:color-mix(in srgb,var(--c) 75%,var(--ink))}
.gcard h5{margin:0;font-size:14.5px}.gcard .seen{margin:0 0 2px;color:var(--muted);font-size:13px}
.xprose .gcard ul{margin:2px 0;padding-left:18px}.gcard .chips{margin:auto 0 0;padding-top:6px}
.rpanels{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(440px,100%),1fr));gap:4px 18px}
.rpanel{min-width:0}.rpanel .tw{margin-top:0}
.mrc{margin-top:8px}.mrc p{margin:0}.mrc .chips{margin-top:6px}
.romsrc{margin:0 0 6px;font-size:12px;color:var(--muted)}.romsrc span{margin:0}
.dials{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px}
.dial{margin:0;border:1px solid var(--line);border-radius:10px;background:var(--card);padding:8px 6px 6px;text-align:center}
.dial svg{display:block;width:100%;max-width:120px;margin:0 auto}
.dial .track{fill:none;stroke:var(--line);stroke-width:1.5}
.dial .ticks line{stroke:var(--muted);stroke-width:1.2;opacity:.6}
.dial .arc{fill:color-mix(in srgb,var(--c) 22%,transparent);stroke:none}
.dial .base{stroke:var(--ink);stroke-width:2.5;stroke-linecap:round}
.dial .arm{stroke:var(--c);stroke-width:2.5;stroke-linecap:round}
.dial circle{fill:var(--ink)}
.dial figcaption b{display:block;font:700 15px ui-monospace,Consolas,monospace}
.dial figcaption span{display:block;font-size:12px;color:var(--muted);line-height:1.25}
:focus-visible{outline:3px solid var(--accent)}
.term{text-decoration:underline dotted color-mix(in srgb,var(--accent) 70%,var(--ink));text-decoration-thickness:1.5px;text-underline-offset:3px;cursor:help;border-radius:3px}
.term:hover,.term:focus{background:color-mix(in srgb,var(--accent) 12%,transparent);outline:none}
.termtip{position:fixed;z-index:50;max-width:min(320px,calc(100vw - 24px));background:var(--card-bg);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:8px 11px;font:13.5px/1.45 var(--sans);box-shadow:0 6px 20px rgb(0 0 0 / .18);pointer-events:none}
.termtip b{display:block;margin-bottom:2px}
.termtip[hidden]{display:none}
</style>
{{NAV}}

<header class="q-masthead" id="content" tabindex="-1">
<div>
<p class="eyebrow">{{EYEBROW}}</p>
<h1>{{H1}}</h1>
<p class="lead">{{LEAD}}</p>
</div>
</header>

<main class="xm">
<div class="bar">
<input type="search" id="q" placeholder="{{FIND}}">
<p class="hint" id="hint">Pick a region below to jump to it.</p>
</div>
<div class="tree">
<div class="root"><b>{{ROOT}}</b>
<p>{{ROOT_NOTE}}</p></div>
<div class="stem"></div>
</div>
<div class="fanmark" aria-hidden="true"></div>
<nav class="fan" aria-label="Regions">{{CHIPS}}</nav>
{{BANDS}}
<section class="credits"><details class="acc"><summary>Video credits</summary><p>{{VIDEO_CREDIT}}</p></details>{{CREDITS}}</section>
</main>
<script>
(function(){
  // glossary pop-ups: one box, placed under (or above) the term and kept on screen
  var tip=document.createElement('div'); tip.className='termtip'; tip.hidden=true; tip.setAttribute('role','tooltip'); tip.id='termtip';
  document.body.appendChild(tip); var cur=null;
  function show(t){cur=t; tip.innerHTML='<b></b><span></span>'; tip.firstChild.textContent=t.dataset.term; tip.lastChild.textContent=t.dataset.def;
    tip.hidden=false; t.setAttribute('aria-describedby','termtip'); var r=t.getBoundingClientRect(), w=tip.offsetWidth, h=tip.offsetHeight;
    var x=Math.max(12,Math.min(r.left+r.width/2-w/2,innerWidth-w-12)), y=r.bottom+8; if(y+h>innerHeight-8)y=r.top-h-8;
    tip.style.left=x+'px'; tip.style.top=y+'px';}
  function hide(){if(cur)cur.removeAttribute('aria-describedby'); cur=null; tip.hidden=true;}
  document.addEventListener('mouseover',function(e){var t=e.target.closest&&e.target.closest('.term'); if(t)show(t); else if(cur&&document.activeElement!==cur)hide();});
  document.addEventListener('focusin',function(e){var t=e.target.closest&&e.target.closest('.term'); if(t)show(t);});
  document.addEventListener('focusout',function(e){if(e.target===cur)hide();});
  document.addEventListener('keydown',function(e){if(e.key==='Escape')hide();});
  addEventListener('scroll',hide,{passive:true});
  document.addEventListener('click',function(e){
    var b=e.target.closest('.vid[data-yt],.vid[data-mp4]'); if(!b)return; e.stopPropagation();
    // a second tap on the button closes the player it opened
    var span=b.querySelector('span');
    if(b._player){b._player.remove(); b._player=null; b.classList.remove('on'); b.setAttribute('aria-expanded','false');
      if(span)span.textContent=span.textContent.replace(/^✕ Close: /,'▶ '); return;}
    var d=document.createElement('div'); d.className='player';
    if(b.dataset.mp4){var v=document.createElement('video');v.src=b.dataset.mp4;v.controls=true;v.autoplay=true;v.playsInline=true;v.preload='metadata';
      d.appendChild(v);}
    else d.innerHTML='<iframe src="https://www.youtube-nocookie.com/embed/'+b.dataset.yt+'?autoplay=1&rel=0'+(+b.dataset.start?'&start='+b.dataset.start:'')+'" title="'+b.textContent.replace(/"/g,'')+'" allow="autoplay; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>';
    b.after(d); b._player=d; b.classList.add('on'); b.setAttribute('aria-expanded','true');
    if(span)span.textContent=span.textContent.replace(/^▶ /,'✕ Close: ');
  },true);
  // the region chips: stuck under the search bar they shrink to names, keeping the page from jumping,
  // and the chip of the band in view is ringed
  var bar=document.querySelector('.bar'), fan=document.querySelector('.fan'), fanmark=document.querySelector('.fanmark');
  var tabs=[].slice.call(document.querySelectorAll('.fan .rchip')), full=0;
  function mark(){
    var barh=bar.offsetHeight; document.documentElement.style.setProperty('--barh',barh+'px');
    var stuck=fanmark.getBoundingClientRect().top<barh;
    if(stuck!==fan.classList.contains('stuck')){
      if(stuck){full=fan.offsetHeight; fan.classList.add('stuck'); fan.style.marginBottom=(full-fan.offsetHeight)+'px';}
      else{fan.classList.remove('stuck'); fan.style.marginBottom='';}
    }
    var line=fan.getBoundingClientRect().bottom+40, cur=null;
    tabs.forEach(function(a){var b=document.getElementById(a.getAttribute('href').slice(1)); if(stuck&&b&&b.getBoundingClientRect().top<=line)cur=a;});
    tabs.forEach(function(a){
      var on=a===cur;
      a.classList.toggle('on',on);});
  }
  if(fan){
    window.addEventListener('scroll',mark,{passive:true});
    window.addEventListener('resize',function(){fan.classList.remove('stuck');fan.style.marginBottom='';mark();});
    mark();
  }
  document.getElementById('q').addEventListener('input',function(e){
    var q=e.target.value.trim().toLowerCase();
    document.querySelectorAll('.prob').forEach(function(p){
      var h=p.querySelector('h3'), ph=h?h.textContent.toLowerCase():'', any=false;
      p.querySelectorAll('.test').forEach(function(t){
        var words=t.dataset.words||t.textContent.toLowerCase();
        var hit=!q||ph.indexOf(q)>-1||words.indexOf(q)>-1; t.classList.toggle('gone',!hit); any=any||hit;});
      p.classList.toggle('gone',!any);
    });
    document.querySelectorAll('.band').forEach(function(b){b.classList.toggle('gone',!b.querySelector('.prob:not(.gone)'))});
  });
})();
</script>
{{FOOT}}"""


# Published pages describe where material came from in general terms ("student notes"), never by naming
# course documents, decks, facilitators or year-above packages. The vault notes keep the detail; this
# pass rewrites the rendered text. Order matters: the specific phrases go first.
PUBLIC_WORDING = [
    (r"\s*\((?:from the )?upper-year notes\)", ""),
    (r"\(upper-year mnemonic ", "(mnemonic "),
    (r"\s*\(the Geriatrics page in the course material is empty\)", ""),
    (r"\s*\(the Paeds page in the course material is empty, and the upper-year notes have no paediatric exam\)", ""),
    (r"\s*\(the slide table\)", ""),
    (r"(?i)(not) in (?:her |the )?course material or the (?:upper-year |student )notes", r"\1 covered by the sources used here"),
    (r"The Year 2 POCUS page in the course material is (?:<[^>]+>)*empty(?:<[^>]+>)* ?, and the (?:upper-year|student) notes do not cover these views",
     "No source covers these views in detail"),
    (r"The Year 2 POCUS page in the course material is\s+empty\s*, and the (?:upper-year|student) notes do not cover these views", "No source covers these views in detail"),
    (r"the objectives name them, but the faculty page is empty, so only", "the objectives name them, but no source covers them, so only"),
    (r"Openings for vital signs, respiratory and musculoskeletal come from course material;.*?textbook approach",
     "Openings come from the course objectives, student notes and the standard textbook approach"),
    (r"because no faculty slides were found for this session", "because the session has no further notes"),
    (r"\(the session has no slides in the course notebook\)", "(the session has no further notes)"),
    (r"the deck itself covers only", "the course covers only"),
    (r"\(the syllabus says", "(the course objectives say"),
    (r"the course syllabi", "the course objectives"),
    (r"Built from the course Clinical Skills material", "Built from the course Clinical Skills objectives"),
    (r"[Tt]he faculty assessment form for the primary physical exam skills", "The assessment form for the primary physical exam skills"),
    (r"The course material guide stops", "The course guide stops"),
    (r"not in the course material", "not in the course objectives"),
    (r"an upper-year student was told by a facilitator this earns a mark", "students report this earns a mark"),
    (r"an upper-year student flagged this as a marked step", "students flag this as a marked step"),
    (r"an upper-year package described stations", "student accounts describe stations"),
    (r"as the upper-year package put it", "as student accounts put it"),
    (r"The only safety items in the upper-year notes are", "The only safety items covered are"),
    (r"[Tt]he upper-year notes give", "Student notes give"),
    (r"upper-year (?:student )?(?:notes|templates)", "student notes"),
    (r"upper-year", "student"),
    (r"faculty facilitator", "faculty examiner"),
    (r"your facilitator's due date", "the due date"),
    (r"facilitators", "group leaders"),
    (r"facilitator", "group leader"),
    (r"[Ff]aculty OB/Gyne [Hh]istory (?:Gathering )?[Rr]eference", "course OB/Gyne history reference"),
    (r"[Ff]aculty [Ii]nterviewing [Tt]emplate", "course interviewing template"),
    (r"The faculty reference details", "The course reference details"),
    (r"No faculty notes back this( block)? yet", r"No course notes cover this\1 yet"),
]


def public_text(page: str) -> str:
    """Rewrite course-material wording across a rendered page, search words included.

    The phrases are plain words that appear in no tag or script, so the whole page is rewritten;
    case is ignored because the search words are lower-cased copies of the text.
    """
    for pattern, repl in PUBLIC_WORDING:
        page = re.sub(pattern, repl, page, flags=re.S | re.I)
    return page


def build(exam: Exam) -> None:
    """Write <exam folder>/index.html from the exam's note.

    Parameters
    ----------
    exam : Exam
        The exam to build.
    """
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    videos = exam.folder / "videos.json"
    exam.videos = json.loads(videos.read_text(encoding="utf-8")) if videos.exists() else {}
    sections = read_sections(exam.note)
    regions = build_regions(exam, read_note(exam), sections)
    credits_path = exam.folder / "img/credits.json"
    credits = json.loads(credits_path.read_text(encoding="utf-8")) if credits_path.exists() else []
    used = {t["img"] for r in regions for p in r["problems"] for t in p["tests"] if t.get("img")}
    used |= {f"{r['key']}-landmarks.jpg" for r in regions
             if (exam.folder / "img" / f"{r['key']}-landmarks.jpg").exists()}
    for name in used:
        if not (exam.folder / "img" / name).exists():
            sys.exit(f"missing picture img/{name}")
    uncredited = used - {c["slug"] for c in credits}
    if uncredited:
        sys.exit(f"pictures with no entry in img/credits.json: {sorted(uncredited)}")
    credits = [c for c in credits if c["slug"] in used]
    (exam.folder / "index.html").write_text(public_text(render(exam, regions, credits)), encoding="utf-8")
    n = sum(len(p["tests"]) for r in regions for p in r["problems"])
    LOG.info("wrote %d tests in %d regions, %d pictures", n, len(regions), len(used))
