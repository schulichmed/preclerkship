"""Approach to seizures as an osteoporosis-style flow, like PMOS (endo-w3-10_2.py).

The epilepsy definition as an OR row, then the questions in the order the lecture asks them
(still seizing? a seizure? provoked? how likely is another?), the three outcomes, and the
classification under the epilepsy box. Same facts as the column chart it replaces
(neuro-w14-08_2.content.json, retired); only the drawing changes.
Boxes are stacked with measured heights so nothing overlaps.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import pathway_svg as ps  # noqa: E402

W = 1000
ch = ps.Chart({"title": "", "nodes": [], "edges": [], "width": W})


def H(title, lines, w):
    r = ch.layout_text({"title": title, "lines": lines, "id": title}, w)
    block = sum(t[3] for t in r) - r[-1][3] + (ps.TITLE_SIZE if r[-1][1] == "bold" else ps.BODY_SIZE)
    return round(block + 2 * ps.PAD_Y + 4)


def panel_h(p):
    """A panel's drawn height, measured by drawing it on a scratch chart."""
    m = ps.Chart({"title": "", "nodes": [], "edges": [], "width": W})
    m.panel(dict(p, y=0))
    return m.boxes["_panel_%s" % p["title"]][3]


nodes, edges = [], []
geo = {}


def rail(src, dst, label=None, label_dx=0):
    """Straight down from src's bottom to a bus, across, straight down into dst's top centre."""
    sx, sy, sw, sh = geo[src]
    dx, dy, dw, dh = geo[dst]
    x0, y0, x1 = sx + sw / 2, sy + sh, dx + dw / 2
    bus = round(y0 + (dy - y0) / 2)
    e = {"from": src, "to": dst, "path": f"M{x0} {y0}V{bus}H{x1}V{dy}"}
    if label:
        e["label"], e["label_at"] = label, [x1 + label_dx, round(bus + (dy - bus) / 2)]
    return e


def node(nid, x, y, w, kind, title, lines=(), h=None):
    n = {"id": nid, "x": x, "y": y, "w": w, "kind": kind, "title": title, "lines": list(lines)}
    if h:
        n["h"] = h
    nodes.append(n)
    geo[nid] = (x, y, w, h or H(title, list(lines), w))
    return y + (h or H(title, list(lines), w))


def side(prev_bottom, side_floor, qid, qtitle, sid, sx, skind, stitle, slines, label, qlines=()):
    """A question in the spine with its yes/no answer box beside it, centred on the question.

    The question drops 50 px below the spine, or further if its side box would otherwise
    ride up into the box above it on the same side (side_floor: that side's lowest bottom).
    Returns (question bottom, side box bottom)."""
    qh = H(qtitle, list(qlines), 300)
    sh = H(stitle, slines, 300)
    qy = max(prev_bottom + 50, side_floor + 24 + round((sh - qh) / 2))
    sy = qy + round((qh - sh) / 2)
    qb = node(qid, 350, qy, 300, "plain", qtitle, qlines)
    sb = node(sid, sx, sy, 300, skind, stitle, slines)
    my = round(qy + qh / 2)
    if sx > 350:
        edges.append({"from": qid, "to": sid, "path": f"M650 {my}H{sx}", "label": label, "label_at": [672, my - 9]})
    else:
        edges.append({"from": qid, "to": sid, "path": f"M350 {my}H{sx + 300}", "label": label, "label_at": [328, my - 9]})
    return qb, sb


# spine
y = node("start", 270, 10, 460, "plain", "A first seizure: HISTORY is the key",
         ["~seizure = transient signs or symptoms from EXCESSIVE or SYNCHRONOUS neuronal activity",
          "• the event: details, witnesses, ambulance records",
          "• risk factors: febrile seizures, head trauma, meningitis or encephalitis, family history",
          "• exam: often normal · look for tongue biting, musculoskeletal injuries"])
y = node("urgent", 310, y + 36, 380, "plain", "URGENT evaluation if",
         ["fever · trauma · a persistent focal deficit", "enduring confusion or low consciousness"])
edges += [{"from": "_any1", "to": "start"}, {"from": "start", "to": "urgent"}]

right_floor = left_floor = 0
q_se, right_floor = side(y, right_floor, "still", "Still seizing?", "se", 685, "bad", "Status epilepticus",
                         ["the seizure does not stop: **> 5 minutes**",
                          "treat as a **NEUROLOGIC EMERGENCY**"], "yes",
                         qlines=["~a seizure lasting more than 5 minutes"])
edges.append({"from": "urgent", "to": "still"})
q_sz, left_floor = side(q_se, left_floor, "seizure", "Was it a seizure?", "ne", 15, "bad", "Non-epileptic event",
                        ["the history does not fit a seizure",
                         "• **SYNCOPE**: lightheaded, nauseated, palpitations first · out 10–60 s · "
                         "eyes may roll up · confused < 5 min · tongue biting none, incontinence rare",
                         "~also psychogenic · raised ICP (acute hydrocephalus) · brainstem TIA (rare)",
                         "**Do NOT treat**: look for another cause"], "no",
                        qlines=["~seizure: aura · out 1 min to several · eyes turn to one side · "
                                "SIDE-of-tongue biting · incontinence · confused minutes to hours, Todd's paresis"])
edges.append({"from": "still", "to": "seizure", "label": "no", "label_at": [522, round((q_se + geo["seizure"][1]) / 2)]})
q_pr, right_floor = side(q_sz, right_floor, "provoked", "Was it PROVOKED?", "prov", 685, "bad", "Provoked seizure",
                         ["~TRANSIENT trigger · otherwise normal brain",
                          "• immediate post-traumatic · fever", "• glucose or sodium · alcohol",
                          "**Do NOT treat**: treat the trigger"], "yes")
edges.append({"from": "seizure", "to": "provoked", "label": "yes",
              "label_at": [522, round((q_sz + geo["provoked"][1]) / 2)]})

u_y = max(q_pr + 50, right_floor + 30)
u_bottom = node("unprov", 270, u_y, 460, "plain", "UNPROVOKED: how likely is ANOTHER?",
                ["~an enduring abnormality: genetic, old stroke, old trauma, tumour",
                 "1 · extended electrolytes + CT in the emergency department: bleed, tumour?",
                 "2 · MRI, epilepsy protocol (temporal lobes): STRUCTURAL lesion ↑ risk",
                 "3 · EEG: EPILEPTIFORM discharges ↑ risk"])
edges.append({"from": "provoked", "to": "unprov", "label": "no", "label_at": [522, round((q_pr + u_y) / 2)]})

# the outcomes: discuss, or epilepsy -> treatment -> (2 drugs failed) drug-resistant
o_y = u_bottom + 64
outs = [("single", 15, "warn", "Single unprovoked seizure",
         ["risk BELOW 60%: no MRI lesion, no epileptiform EEG discharges", "**DISCUSS** options",
          "~a 2nd unprovoked seizure > 24 h apart = epilepsy"]),
        ("epi", 350, "ok", "Epilepsy",
         ["risk ≥ 60%: an MRI lesion or EPILEPTIFORM discharges on EEG", "~classify it (below) and treat it (right)"])]
oh = max(H(t, ls, 300) for _, _, _, t, ls in outs)
for nid, x, kind, title, lines in outs:
    node(nid, x, o_y, 300, kind, title, lines, h=oh)
tx_bottom = node("tx", 685, o_y, 300, "ok", "Treatment",
                 ["**RECOMMEND** an antiseizure drug",
                  "• SHORT-TERM, to stop a seizure: a benzodiazepine, e.g. LORAZEPAM",
                  "• LONG-TERM, to prevent seizures: LEVETIRACETAM, LAMOTRIGINE, CARBAMAZEPINE",
                  "• 1st drug → 2nd drug (switch or combine)",
                  "• monitor side effects, interactions, levels", "~how to choose: see the panels below"])
dr_bottom = node("dr", 685, tx_bottom + 44, 300, "bad", "Drug-resistant epilepsy",
                 ["~2 tolerated, appropriate drugs FAILED",
                  "• REFER to a comprehensive EPILEPSY CENTRE (a 3rd drug alongside)",
                  "• rule out pseudoresistance",
                  "• presurgical workup → surgery or neurostimulation (vagus nerve, responsive)"])
bus = u_bottom + 32
edges += [{"from": "unprov", "to": "single", "path": f"M440 {u_bottom}V{bus}H165V{o_y}",
           "label": "normal MRI + EEG", "label_at": [235, bus - 10]},
          {"from": "unprov", "to": "epi", "path": f"M560 {u_bottom}V{bus}H500V{o_y}",
           "label": "lesion or epileptiform discharges", "label_at": [690, bus - 10]}]
om = round(o_y + oh / 2)
edges += [{"from": "single", "to": "epi", "path": f"M315 {om}H350"},
          {"from": "epi", "to": "tx", "path": f"M650 {om}H685", "label": "treat", "label_at": [667, om - 9]},
          {"from": "tx", "to": "dr", "label": "2 drugs fail", "label_at": [880, round(tx_bottom + 22)]}]

# classify, under the epilepsy box; its bus runs below the drug-resistant box
c_bottom = node("classify", 330, o_y + oh + 44, 340, "plain", "Classify it", ["~ILAE 2017: by ONSET, then by CAUSE"])
edges.append({"from": "epi", "to": "classify"})
c_bus = max(c_bottom + 32, dr_bottom + 24)   # the classify bus: below the drug-resistant box
k_y = c_bus + 32
kinds = [("focal", 15, 200, "anti", "FOCAL onset",
          ["• aware or impaired awareness", "• motor or non-motor", "• focal → bilateral tonic-clonic"]),
         ("gen", 230, 200, "anti", "GENERALIZED onset",
          ["• motor: tonic-clonic, myoclonic", "• non-motor: ABSENCE", "• EEG: 3-Hz spike-and-wave"]),
         ("unk", 445, 200, "anti", "UNKNOWN onset", ["onset not seen", "~e.g. found already seizing"]),
         ("cause", 660, 325, "ana", "By CAUSE",
          ["• **STRUCTURAL**: stroke, trauma, tumour, mesial temporal sclerosis",
           "• **GENETIC**: inherited, de novo, polygenic",
           "• **INFECTIOUS**: encephalitis, meningitis, neurocysticercosis",
           "• **IMMUNE**: anti-NMDA receptor, LGI-1, Hu, Ri, Yo, GAD65",
           "• **METABOLIC**: inborn errors", "• **UNKNOWN**"])]
kh = max(H(t, ls, w) for _, _, w, _, t, ls in kinds)
for nid, x, w, kind, title, lines in kinds:
    node(nid, x, k_y, w, kind, title, lines, h=kh)
    kx = x + w / 2
    edges.append({"from": "classify", "to": nid, "path": f"M500.0 {c_bottom}V{c_bus}H{kx}V{k_y}"})

panel_y = k_y + kh + 34
drugs = {"x": 15, "w": 480, "title": "Choosing an antiseizure drug", "items": [
    "monotherapy vs polytherapy", "comorbidities: headache, mood", "dose range, titration",
    "adherence, cost", "age",
    "PREGNANCY: teratogenic · avoid valproate (highest malformation risk), phenytoin, several drugs together "
    "· better: levetiracetam, lamotrigine, carbamazepine"]}
comorb = {"x": 505, "w": 480, "title": "Comorbidities", "items": [
    "non-epileptic seizures", "depression, anxiety, ADHD", "migraine", "cognitive impairment",
    "mortality: SUDEP (sudden unexpected death in epilepsy)"]}
ph = max(panel_h(drugs), panel_h(comorb))
meds = {"x": 15, "w": 970, "title": "Antiseizure drugs, by target", "cols": 2, "items": [
    "SODIUM channel: phenytoin, carbamazepine, oxcarbazepine, lamotrigine, lacosamide",
    "SV2A (vesicle release): levetiracetam",
    "T-type CALCIUM channel: ethosuximide",
    "GABA-A receptor: benzodiazepines, barbiturates",
    "several mechanisms: valproate, topiramate"]}
mh = panel_h(meds)
case = {"x": 15, "w": 970, "title": "Case", "cols": 3, "items": [
    "25 y, tonic-clonic seizure, onset unwitnessed", "labs and CT normal",
    "MRI: left temporal AVM + EEG discharge there"]}

spec = {
 "name": "seizures overview",
 "width": W,
 "title": ("First seizure: history decides whether it was a seizure, then whether it was provoked; "
           "for an unprovoked seizure, MRI and EEG estimate the recurrence risk, which decides between "
           "discussing treatment for a single seizure and recommending it for epilepsy; drug-resistant "
           "epilepsy goes to an epilepsy centre; status epilepticus is an emergency; epilepsy is then "
           "classified by onset and by cause, with the definition of epilepsy (any one of three) across the top"),
 "any_of": {"heading": "Epilepsy is diagnosed by ANY ONE of these:", "items": [
     {"title": "2 unprovoked seizures", "lines": ["~more than 24 h apart"]},
     {"title": "1 unprovoked seizure",
      "lines": ["~+ risk ≥ 60% in 10 years: MRI lesion or EPILEPTIFORM EEG discharges"]},
     {"title": "An epilepsy SYNDROME"}]},
 "nodes": nodes,
 "edges": edges,
 "panels": [dict(drugs, y=panel_y, h=ph), dict(comorb, y=panel_y, h=ph),
            dict(meds, y=panel_y + ph + 20),
            dict(case, y=panel_y + ph + 20 + mh + 20)],
}
Path(sys.argv[1]).write_text(json.dumps(spec, indent=1, ensure_ascii=False), encoding="utf-8")
print("wrote", sys.argv[1])
