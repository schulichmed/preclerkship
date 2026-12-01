"""
Purpose: Build the neuro exam one-page summaries, one for Year 1 and one for Year 2,
         as landscape letter PDFs.
Author: Noor Simsam
Date: 2026-12-01
Input: the content below (steps and phrases follow neuro-exam/index.html)
Output: neuro-exam/neuro-one-pager-year1.pdf, neuro-exam/neuro-one-pager-year2.pdf

Year 1 is the core screen. Year 2 follows the Year 2 Neurology Handbook and adds what
the neuro page marks "later: PoM 2" (swinging light, ankle clonus, the extra sensory
modalities) and the "Where is the lesion?" box.

Each line below is shown in both years unless it is wrapped in Y1(...) or Y2(...).
Rendering uses headless Chrome; set CHROME to its path if it is not found.

Run: python3 neuro-exam/one_pager.py
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def Y1(x):
    return ("y1", x)


def Y2(x):
    return ("y2", x)


def say(text):
    """What to say to the patient: blue italics."""
    return f'<q>{text}</q>'


def extra(text):
    """PoM 2 advanced or extra: grey."""
    return f'<span class="extra">+{text}</span>'


# (title, tag, colour, lines). A line is html, ("sub", heading), or Y1/Y2 of either.
SECTIONS = [
    ("Mental status, language", "ONCFR", "#3d6fb6", [
        "<b>OBSERVE</b> alert, drowsy, somnolent, stuporous, comatose",
        f"<b>ORIENTATION</b> {say('What is your name?')} · {say('What is the date today?')} · {say('Where are we right now?')}",
        ("sub", "Sitting"),
        f"<ol><li>Naming: point to a pen, a watch, then their parts: {say('What is this called?')}</li>"
        f"<li>Comprehension, 1 step: {say('Close your eyes.')} 3 steps: {say('Close your eyes, stick out your tongue, and point to the ceiling.')}</li>"
        f"<li>Fluency: {say('Tell me what you did this morning.')}</li>"
        f"<li>Repetition: {say('Repeat after me: today is a sunny day.')} Then complex: {say('No ifs, ands or buts.')}</li></ol>",
        "<b>BROCA</b> non-fluent, understands, poor repetition, frustrated (inferior frontal)",
        "<b>WERNICKE</b> fluent “word salad”, poor comprehension and repetition (posterior temporal)",
        '<span class="note">All normal but slurred = dysarthria (articulation), not aphasia (language)</span>',
    ]),
    ("Cranial nerves", "II, III, IV, VI, V, VII, IX, X, XII", "#23798a", [
        "<b>OBSERVE</b> pupils (II, III) · eye position (III, IV, VI) · ptosis · facial droop (VII) · articulation (VII, X, XII)",
        ("sub", "Sitting"),
        f"<ol><li>II acuity, near card, glasses on: {say('Cover one eye and read the smallest line you can.')}</li>"
        f"<li>II fields, 4 quadrants: {say('Cover this eye and look at my nose. Tell me when you see my finger.')}</li>"
        f"<li>II fundi (normal cup-to-disc ratio under 0.5): {say('Look at a spot on the far wall and keep looking there, even if my head gets in the way.')}</li>"
        f"<li>II in, III out, light reflex direct and consensual: {say('Keep looking at the far wall.')} Accommodation: {say('Now look at my finger.')}"
        "<!--Y2-->"
        "</li>"
        f"<li>III, IV, VI, trace an “H”: {say('Keep your head still and follow my finger with your eyes. Tell me if you see double.')}</li>"
        f"<li>V, pin to forehead, cheek, jaw: {say('Close your eyes. Does this feel sharp? Does it feel about the same as this side?')}</li>"
        f"<li>VII: {say('Raise your eyebrows. Close your eyes tight, don’t let me open them. Show me your teeth. Puff out your cheeks.')}</li>"
        f"<li>IX, X, listen to the voice: {say('Open your mouth and say “ahh”.')}</li>"
        f"<li>XII: {say('Open your mouth and let your tongue rest.')} {say('Stick your tongue out. Move it side to side.')}</li></ol>",
        '<span class="note">Forehead spared = UMN (stroke) · whole side = LMN (Bell’s) · not screening: I, VIII, XI · gag only if stuporous or comatose</span>',
    ]),
    ("Motor", "bulk, tone, power", "#7a3fb0", [
        "<b>OBSERVE</b> involuntary movements, symmetry, atrophy (wasting), fasciculations",
        "<b>TONE</b>, relaxed limb. <b>Sitting:</b> wrist (rigidity) · palm up, palm down quickly (spasticity) · elbow (both) · "
        "<b>lying:</b> roll the leg, bend the knee (rigidity) · lift the knee quickly, heel stays on the bed (spasticity)",
        "<b>SPASTICITY</b> velocity-dependent: the faster you move, the more resistance · UMN lesion: stroke, MS, spinal cord injury · clasp-knife",
        "<b>RIGIDITY</b> resistance the same at any speed · extrapyramidal (basal ganglia): Parkinson’s · lead-pipe or cogwheel",
        ("sub", "Arms, sitting"),
        "<ol><li>Drift: arms straight out in front, palms up, eyes closed, 20–30 s</li>"
        f"<li>Shoulder abd C5 axillary: arms out to the sides, elbows bent: {say('Don’t let me push down.')}</li>"
        f"<li>Elbow flex C5–6 musculocutaneous: {say('Pull me toward you.')} · ext C6–7 radial: {say('Push me away.')}</li>"
        f"<li>Wrist ext C6–7 radial, fist, wrist cocked up: {say('Don’t let me push it down.')} · finger ext C7–8 radial: {say('Don’t let me push them down.')}</li>"
        f"<li>Finger abd C8–T1 ulnar, fingers spread: {say('Don’t let me push them together.')}</li></ol>",
        ("sub", "Legs, lying"),
        f'<ol start="6"><li>Hip flex L2–3 femoral: {say("Lift your thigh up, don’t let me push it down.")}</li>'
        f"<li>Knee ext L3–4 femoral: {say('Kick out straight.')} · knee flex L5–S1 sciatic: {say('Pull your heel back.')}</li>"
        f"<li>Ankle dorsiflex L4–5 deep peroneal: {say('Pull your foot up toward your face.')}</li>"
        f"<li>Ankle plantar flex S1–2 tibial: {say('Push your foot down like on a gas pedal.')}</li></ol>",
        '<span class="note">MRC: 0 none · 1 flicker · 2 gravity eliminated · 3 against gravity · 4 some resistance (4−, 4, 4+) · 5 normal · one group at a time, stabilize the joint, compare sides</span>',
    ]),
    ("Reflexes", "part of motor", "#b4501f", [
        "<b>GRADE</b> 0 absent · 1+ only with reinforcement · 2+ normal · 3+ brisk · 4+ clonus",
        f"<b>SAY</b> {say('Let your arm relax in my hand. You’ll feel a light tap.')}",
        ("sub", "Arms"),
        "<ol><li>Biceps C5–6 musculocutaneous: thumb on the tendon, tap the thumb</li>"
        "<li>Triceps C6–7 radial: just above the olecranon</li>"
        "<li>Brachioradialis C5–6 radial: forearm above the wrist</li></ol>",
        ("sub", "Legs"),
        f'<ol start="4"><li>Knee L3–4 femoral: {say("Let your legs dangle.")}</li>'
        "<li>Ankle S1 tibial: foot gently dorsiflexed</li>"
        f"<li>Plantar: {say('You’ll feel me stroke the bottom of your foot.')} Lateral sole → upgoing, mute or downgoing"
        "<!--Y2CLONUS-->"
        "</li></ol>",
        f"<b>REINFORCE</b> arms: {say('Clench your teeth.')} · legs: {say('Hook your fingers together and pull.')}",
        '<span class="note">Report on a stick figure · “throw out Babinski”</span>',
    ]),
    ("Sensory", "pin + vibration", "#a8366f", [
        "<b>PIN</b> small fibre (spinothalamic) · clean single-use pin, don’t break skin, sharps bin",
        f"<ol><li>{say('Close your eyes. Tell me if this feels sharp or dull.')}</li>"
        f"<li>Compare: {say('Does that feel about the same as this?')} (not “is there a difference?”)</li>"
        f"<li>If reduced: {say('If this side is 100% sharp, how sharp is that side?')} · diagram it</li></ol>",
        ("sub", "Vibration, 128 Hz"),
        f'<ol start="4"><li>Still fork first: {say("This is the fork not buzzing. This is buzzing.")}</li>'
        f"<li>Index finger DIP and big toe joint: {say('Tell me when you feel the buzzing, and when it stops.')}</li>"
        "<li>Absent? Go up: wrist, elbow · malleolus, tibia, patella, ASIS, rib, sternum, clavicle; report the most distal point felt</li></ol>",
        "<b>DERMATOMES</b> C5 lat. arm · C6 thumb · C7 middle · C8 little · T1 med. arm · L2 upper thigh · L3 knee · L4 med. leg · L5 top of foot · S1 lat. foot",
        Y2(extra("temperature, light touch, joint position, stereognosis, graphesthesia, extinction")),
    ]),
    ("Coordination", "cerebellum", "#7d6413", [
        ("sub", "Sitting"),
        f"<ol><li>Finger-nose, arm to ≥90% extension: {say('Touch your nose, then my finger, back and forth.')} Watch path and target</li>"
        f"<li>Rapid alternating: {say('Rest one hand palm up in the other. Flip the top hand over and back as fast as you can.')} Watch and listen for rhythm</li></ol>",
        ("sub", "Lying"),
        f'<ol start="3"><li>Heel-shin: {say("Put your right heel on your left kneecap and slide it straight down your shin. Lift it high and start again.")} Both sides</li></ol>',
        "<b>POSITIVE</b> overshoot or miss (dysmetria) · tremor near target (intention) · slow irregular flipping (dysdiadochokinesia) · heel falls off shin",
        '<span class="note">Signs are on the same side as the lesion · also listen to speech, watch for nystagmus</span>',
    ]),
    ("Balance and gait", "standing, last", "#2f6b4f", [
        ("sub", "Standing"),
        f"<ol><li>Romberg, 5–10 s: {say('Stand with your feet together. I’m right here to catch you. Now close your eyes.')}</li>"
        f"<li>{say('Walk to the wall, turn around and come back.')} Posture, arm swing, stride</li>"
        f"<li>{say('Walk on your heels.')} (dorsiflexion) {say('Now on your toes.')} (plantar flexion)</li>"
        f"<li>Tandem: {say('Walk heel to toe in a straight line, like on a tightrope.')}</li>"
        f"<li>{say('Squat down and stand back up.')} (proximal power)</li></ol>",
        "<b>ROMBERG</b> steady eyes open, steps off eyes closed = <b>positive = sensory ataxia</b> (dorsal columns, neuropathy) · unsteady even eyes open = cerebellar",
        '<span class="note">Balance needs 2 of 3: joint position, vestibular, vision · wide staggering = cerebellar · shuffling, festination = Parkinson</span>',
    ]),
]

LESION = ("Where is the lesion?", "UMN vs LMN", "#4d5590", [
    """<table><tr><th></th><th>Bulk</th><th>Tone</th><th>Weakness</th><th>Reflexes</th></tr>
<tr><th>UMN<br><small>brain, cord</small></th><td>unchanged</td><td>↑ spastic</td><td>pyramidal</td><td>↑, upgoing toe</td></tr>
<tr><th>Root, nerve</th><td>wasting</td><td>↓ flaccid</td><td>that root or nerve</td><td>↓ or absent</td></tr>
<tr><th>Muscle</th><td>wasting</td><td>normal or ↓</td><td>proximal</td><td>unchanged</td></tr></table>""",
    "<b>PYRAMIDAL</b> arm <b>extensors</b> (deltoid, triceps, wrist and finger ext) + leg <b>flexors</b> (hip flex, knee flex, dorsiflex, big toe ext)",
    "<b>NEUROPATHY</b> not pyramidal: distal flexors and extensors equally",
    "<b>MYOPATHY</b> proximal: shoulders, hips (e.g. statin)",
    '<span class="note">e.g. stroke, MS (UMN) · ulnar neuropathy, S1 root, peroneal nerve (LMN) · just after a sudden UMN lesion the limb can be floppy, spasticity follows over days</span>',
])

NORMAL = ("Normal findings", "what to say", "#4d5590", [
    f"<b>MENTAL STATUS</b> {say('Alert and oriented, attentive, speech fluent at a normal rate and rhythm, no involuntary movements.')}",
    f"<b>CRANIAL NERVES</b> {say('Cranial nerves II to XII are intact.')}",
    f"<b>MOTOR</b> {say('Bulk and tone are normal; power is 5 out of 5 throughout.')}",
    f"<b>REFLEXES</b> {say('Reflexes are 2+ and symmetrical; plantar responses are downgoing on both sides.')}",
    f"<b>SENSORY</b> {say('Sensation is intact to pinprick and vibration.')}",
    f"<b>COORDINATION</b> {say('Finger-nose and heel-shin are smooth and accurate with no intention tremor; rapid alternating movements are normal.')}",
    f"<b>GAIT</b> {say('Romberg negative; gait normal; heel, toe and tandem walking steady.')}",
    '<span class="note">UMN vs LMN, localizing the lesion and the extra sensory tests come in PoM 2</span>',
])

TERMS = [
    ("Paresis", "weakness"), ("plegia", "paralysis"), ("Paresthesia", "pins and needles"),
    ("Allodynia", "light touch hurts"),
    ("Spasticity", "velocity-dependent: faster = more resistance (UMN)"),
    ("Rigidity", "same at any speed (extrapyramidal, Parkinson’s)"),
    ("Paratonia", "can’t relax"), ("Clonus", "rhythmic beats on held stretch"),
    ("Fasciculation", "random twitch of a motor unit"),
    ("“Dizzy”, “black out”", "ask what they mean"),
]

YEARS = {
    1: dict(
        title="Neuro screening exam · Year 1",
        sub="Core screen. Observe before you test. Arm tone sitting, leg tone and heel-shin lying, balance and gait standing. "
            "<q>Blue italics</q> = what to say.",
        last=NORMAL,
    ),
    2: dict(
        title="Neuro screening exam · Year 2: where is the lesion?",
        sub="Observe before you test. Follows the Year 2 Neurology Handbook (November 2026). Arm tone sitting, leg tone and heel-shin lying, "
            "balance and gait standing. <q>Blue italics</q> = what to say. "
            '<span class="extra">+grey</span> = PoM 2 advanced or extra.',
        last=LESION,
    ),
}

ORDER = ("Mental status → Language → Cranial nerves → Motor (observe, tone, drift, power, reflexes, plantars) → "
         "Sensory (pin, vibration) → Coordination → Balance → Gait · compare left with right, proximal with distal")

CSS = """
@page { size: letter landscape; margin: 0.32in 0.35in; }
* { box-sizing: border-box; }
body { margin: 0; font: 7.1pt/1.24 "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1f2328;
       -webkit-print-color-adjust: exact; print-color-adjust: exact; }
header { display: flex; align-items: baseline; gap: 14px; border-bottom: 1px solid #c9ced6; padding-bottom: 4px; }
h1 { font-size: 13pt; margin: 0; white-space: nowrap; }
.order { font-size: 7.6pt; }
.sub { color: #555; margin: 4px 0 6px; font-size: 7.2pt; }
.grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
section { border: 1px solid #d5d9df; border-top: 3px solid var(--c); border-radius: 3px; padding: 4px 6px 5px; }
h2 { display: flex; justify-content: space-between; align-items: baseline; margin: 0 0 3px;
     font-size: 9.5pt; color: var(--c); }
h2 small { font-size: 7pt; color: #555; font-weight: normal; }
section p { margin: 0 0 2px; }
section b { color: var(--c); font-size: 7pt; letter-spacing: .02em; }
h3 { display: inline-block; margin: 3px 0 2px; padding: 0 4px; font-size: 6.8pt; letter-spacing: .06em;
     text-transform: uppercase; background: #eef0f3; border-radius: 2px; }
ol { margin: 0 0 3px; padding-left: 12px; }
li { margin-bottom: 1px; }
li::marker { color: var(--c); font-weight: bold; }
q { color: #2a5aa8; font-style: italic; quotes: "“" "”"; }
.extra, .note { color: #6b7078; }
table { border-collapse: collapse; width: 100%; margin: 2px 0 4px; font-size: 7pt; }
th, td { border: 1px solid #d5d9df; padding: 1.5px 3px; text-align: left; vertical-align: top; }
th { background: #f3f4f6; }
th small { font-weight: normal; }
footer { margin-top: 6px; border-top: 1px solid #c9ced6; padding-top: 4px; font-size: 7.2pt; }
footer span { margin-right: 12px; } footer b { margin-right: 3px; }
"""


# every font size scales with --s, which the FIT script lowers until the page fits
SCALED_CSS = ":root { --s: 1; } body { width: %.1fpx; } " % ((11 - 0.7) * 96) + re.sub(
    r"(\d+(?:\.\d+)?)pt", r"calc(\1pt * var(--s))", CSS.split("}", 1)[1])
SCALED_CSS = CSS.split("}", 1)[0] + "}" + SCALED_CSS


def pick(line, year):
    if isinstance(line, tuple) and line[0] in ("y1", "y2"):
        return line[1] if line[0] == f"y{year}" else None
    return line


def render_section(sec, year):
    title, tag, colour, lines = sec
    out = [f'<section style="--c:{colour}"><h2>{title}<small>{tag}</small></h2>']
    for line in lines:
        line = pick(line, year)
        if line is None:
            continue
        if isinstance(line, tuple) and line[0] == "sub":
            out.append(f"<h3>{line[1]}</h3>")
            continue
        if year == 2:
            line = line.replace("<!--Y2-->", " " + extra("swinging light")).replace("<!--Y2CLONUS-->", " " + extra("ankle clonus"))
        out.append(line if line.startswith(("<ol", "<table")) else f"<p>{line}</p>")
    out.append("</section>")
    return "".join(out)


def page(year):
    y = YEARS[year]
    secs = "".join(render_section(s, year) for s in SECTIONS + [y["last"]])
    terms = "".join(f"<span><b>{k}</b>{v}</span>" for k, v in TERMS)
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>{y['title']}</title><style>{SCALED_CSS}</style></head>
<body><header><h1>{y['title']}</h1><div class="order"><b>Order:</b> {ORDER}</div></header>
<p class="sub">{y['sub']}</p><div class="grid">{secs}</div><footer><b>Terms</b> {terms}</footer>{FIT}</body></html>"""


# Shrink the page until it fits one sheet: letter landscape less the margins, at 96 px/in.
FIT = """<script>
(function () {
  var H = (8.5 - 0.64) * 96 - 6, b = document.body, r = document.documentElement, k = 1;
  while (b.offsetHeight > H && k > 0.6) { k -= 0.01; r.style.setProperty("--s", k); }
})();
</script>"""


def chrome():
    for c in [os.environ.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
              shutil.which("google-chrome"), shutil.which("chromium"), shutil.which("chrome"),
              "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe"]:
        if c and Path(c).exists():
            return c
    raise SystemExit("Chrome not found; set CHROME to its path")


def main():
    exe = chrome()
    with tempfile.TemporaryDirectory() as tmp:
        for year in YEARS:
            src = Path(tmp) / f"year{year}.html"
            src.write_text(page(year), encoding="utf-8")
            out = HERE / f"neuro-one-pager-year{year}.pdf"
            subprocess.run([exe, "--headless", "--disable-gpu", "--no-pdf-header-footer",
                            f"--print-to-pdf={out}", src.as_uri()],
                           check=True, capture_output=True)
            print("wrote", out.relative_to(HERE.parent))
            if os.environ.get("KEEP_HTML"):
                (HERE / f"neuro-one-pager-year{year}.html").write_text(page(year), encoding="utf-8")


if __name__ == "__main__":
    main()
