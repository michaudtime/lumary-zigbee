#!/usr/bin/env python
"""Static checks over lumary-brain.kicad_pcb and the docs that describe it.

Plain CPython -- no pcbnew, no KiCad needed:

    python hardware/kicad/check_board.py            # every group
    python hardware/kicad/check_board.py --only board

Groups: board (the .kicad_pcb itself), script (build_board.py agrees with it),
docs (BOM + footprint table agree with it). Exit status is 1 if anything failed.
"""
import argparse
import ast
import csv
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
PCB = os.path.join(HERE, "lumary-brain.kicad_pcb")
SCRIPT = os.path.join(HERE, "build_board.py")

EXPECT = {
    "j2_footprint": "Connector_JST:JST_ZH_S7B-ZR-SM4A-TF_1x07-1MP_P1.50mm_Horizontal",
    "j2_pos": (56.15, 15.15, 90.0),
    "j2_pads": {"1": "+36V", "2": "CW_RET", "3": "WW_RET", "4": "+4V7",
                "5": "GND", "6": "RING_DATA", "7": None},
    "c1_pos": (50.8926, 20.45, 90.0),
    "q3_pos": (50.65, 8.8375, 90.0),
    "power_nets": ["+36V", "+4V7", "+4V7_IN", "+3V3", "VBUS", "LDO_IN", "CW_RET", "WW_RET"],
    # Per-net minimum track width. +4V7/+4V7_IN are on the 0.5mm Power net class;
    # every other net in power_nets is on 0.2mm Default -- +36V/CW_RET/WW_RET
    # carry a fixed 380 mA from the constant-current driver and +3V3/VBUS/LDO_IN
    # draw ~0.2 A, all comfortably under the 0.74 A a 0.2mm/1oz trace supports at
    # a 10C rise. Nets not listed here fall back to "default_min_width".
    "min_widths": {"+4V7": 0.5, "+4V7_IN": 0.5},
    "default_min_width": 0.2,
    # net -> (allowed_uuids, why). Segments with UUIDs in the list are allowed to
    # stay thin. These are the three necks that could not be widened without
    # rerouting RING_BUF_OUT out of the corridor it shares with the +4V7
    # diagonal and Q2's ground pad (~0.50mm wide there; a 0.2mm track with
    # 0.2mm clearance either side needs 0.60mm). The reroute was offered and
    # declined for now, so the path's IPC limit stays ~0.74 A -- the widening
    # buys lower resistance (~60 m ohm, ~35 mV at the 0.55 A actual draw), not
    # a higher current limit.
    "width_exceptions": {
        "+4V7": (
            [
                "093f2bea-3ab4-4dff-b0e2-51206501ee48",  # 3.960mm, past C7's GND pad / RING_BUF_OUT
                "42b96ee6-5c65-4627-a6d6-a193a0d3b025",  # 0.760mm, same pinch
            ],
            "neck past C7's GND pad / RING_BUF_OUT -- corridor too narrow for 0.5mm without rerouting RING_BUF_OUT",
        ),
        "+4V7_IN": (
            [
                "d1f966ed-de48-4950-b8fd-b16de4800a93",  # 1.500mm, past J3's shield pad
            ],
            "neck past J3's shield pad -- same corridor-width constraint",
        ),
    },
    "board_size": (62.3, 30.3),
    "j2_bom_keyword": "ZH 1.5mm",
    "copper_layers": 2,
}
TOL = 0.02
TOKEN = re.compile(r'"(?:[^"\\]|\\.)*"|[()]|[^\s()]+')


def parse(text):
    root = cur = []
    stack = []
    for t in TOKEN.findall(text):
        if t == "(":
            n = []
            cur.append(n)
            stack.append(cur)
            cur = n
        elif t == ")":
            cur = stack.pop()
        elif t.startswith('"'):
            cur.append(t[1:-1].replace('\\"', '"'))
        else:
            cur.append(t)
    return root[0]


def kids(node, tag):
    return [c for c in node if isinstance(c, list) and c and c[0] == tag]


def first(node, tag):
    k = kids(node, tag)
    return k[0] if k else None


def fp_prop(fp, name):
    for p in kids(fp, "property"):
        if len(p) > 2 and p[1] == name:
            return p[2]
    return None


def fp_ref(fp):
    return fp_prop(fp, "Reference")


def pad_bbox(fp, pad):
    fa, pa, ps = first(fp, "at"), first(pad, "at"), first(pad, "size")
    assert fa and pa and ps
    fx, fy, frot = float(fa[1]), float(fa[2]), float(fa[3]) if len(fa) > 3 else 0.0
    lx, ly = float(pa[1]), float(pa[2])
    rad = math.radians(frot)
    cx = fx + lx * math.cos(rad) + ly * math.sin(rad)
    cy = fy - lx * math.sin(rad) + ly * math.cos(rad)
    pw, ph = float(ps[1]), float(ps[2])
    if round(frot) % 180 == 90:
        pw, ph = ph, pw
    return (cx - pw / 2, cy - ph / 2, cx + pw / 2, cy + ph / 2)


class Report:
    def __init__(self):
        self.fails = []

    def check(self, ok, msg):
        print(("PASS  " if ok else "FAIL  ") + msg)
        if not ok:
            self.fails.append(msg)

    def note(self, msg):
        print("note  " + msg)


def outline_points(board):
    pts = []
    for sh in kids(board, "gr_line") + kids(board, "gr_arc"):
        lay = first(sh, "layer")
        if not lay or lay[1] != "Edge.Cuts":
            continue
        for tag in ("start", "mid", "end"):
            p = first(sh, tag)
            if p:
                pts.append((float(p[1]), float(p[2])))
    return pts


def check_board(rep):
    board = parse(open(PCB, encoding="utf-8").read())
    fps = {fp_ref(f): f for f in kids(board, "footprint")}

    pts = outline_points(board)
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    ox, oy = min(xs), min(ys)
    w, h = max(xs) - ox, max(ys) - oy
    ew, eh = EXPECT["board_size"]
    rep.check(abs(w - ew) < TOL and abs(h - eh) < TOL,
              "outline %.3f x %.3f mm (expect %s x %s)" % (w, h, ew, eh))

    def local(fp):
        at = first(fp, "at")
        rot = float(at[3]) if len(at) > 3 else 0.0
        return (round(float(at[1]) - ox, 4), round(float(at[2]) - oy, 4), rot % 360)

    def at_check(ref, key):
        fp = fps.get(ref)
        if fp is None:
            rep.check(False, "%s present" % ref)
            return
        got, exp = local(fp), EXPECT[key]
        exp = (exp[0], exp[1], exp[2] % 360)
        rep.check(all(abs(a - b) < TOL for a, b in zip(got, exp)),
                  "%s at board-local %s (expect %s)" % (ref, got, exp))

    j2 = fps.get("J2")
    rep.check(j2 is not None, "J2 present")
    if j2:
        rep.check(j2[1] == EXPECT["j2_footprint"], "J2 footprint %s" % j2[1])
        pads = {}
        for pad in kids(j2, "pad"):
            if pad[1] == "MP":          # mounting tabs carry no net
                continue
            n = first(pad, "net")
            pads[pad[1]] = n[-1] if n else None
        rep.check(pads == EXPECT["j2_pads"], "J2 pad nets %s" % pads)
    at_check("J2", "j2_pos")
    at_check("C1", "c1_pos")
    at_check("Q3", "q3_pos")

    widths = {}
    uuids = {}
    for seg in kids(board, "segment"):
        n = first(seg, "net")
        if not n:
            continue
        net_name = n[-1]  # Handle both (net "NAME") and (net 3 "NAME")
        u = first(seg, "uuid")
        seg_uuid = u[1] if u else None
        w = float(first(seg, "width")[1])
        widths.setdefault(net_name, []).append(w)
        if seg_uuid:
            uuids.setdefault(net_name, []).append((w, seg_uuid))
    for net in EXPECT["power_nets"]:
        ws = widths.get(net, [])
        if not ws:
            rep.check(False, "%s: no routed segments" % net)
            continue
        minw = EXPECT["min_widths"].get(net, EXPECT["default_min_width"])
        thin_segs = [(w, u) for w, u in uuids.get(net, []) if w < minw - 1e-9]
        allowed_uuids, why = EXPECT["width_exceptions"].get(net, ([], ""))
        offending = [u for w, u in thin_segs if u not in allowed_uuids]
        ok = len(offending) == 0
        detail = "" if not offending else "  [offending: %s%s]" % (
            ", ".join(offending), ": " + why if why else "")
        rep.check(ok, "%s: %d segs, min %.2f mm (need >= %s)%s"
                  % (net, len(ws), min(ws), minw, detail))

    cu_layers = [l for l in first(board, "layers")
                 if isinstance(l, list) and len(l) > 2 and l[-1] == "signal"]
    rep.check(len(cu_layers) == EXPECT["copper_layers"],
              "copper layers = %d %s (expect %d)"
              % (len(cu_layers), [l[1] for l in cu_layers], EXPECT["copper_layers"]))

    # Rev C invariants
    for ref in ("R3", "R4"):
        val = fp_prop(fps[ref], "Value") if ref in fps else None
        rep.check(val == "10k", "%s value = %s (expect 10k)" % (ref, val))

    rev_texts = [t[1] for t in kids(board, "gr_text")
                 if (first(t, "layer") or ["", ""])[1] == "B.SilkS"]
    rep.check(any("Lumary Brain rev C" in t for t in rev_texts),
              "B.SilkS contains 'Lumary Brain rev C' (found %s)" % rev_texts)

    fids = [f for f in kids(board, "footprint")
            if "fiducial" in f[1].lower() and (first(f, "layer") or ["", ""])[1] == "F.Cu"]
    rep.check(len(fids) >= 3, "F.Cu fiducials = %d (need >= 3)" % len(fids))

    vias = [(float(a[1]), float(a[2])) for v in kids(board, "via") for a in [first(v, "at")] if a]
    q1_p2 = [pad_bbox(fps["Q1"], p) for p in kids(fps["Q1"], "pad") if p[1] == "2"]
    q1_hits = [v for v in vias if any(b[0] <= v[0] <= b[2] and b[1] <= v[1] <= b[3] for b in q1_p2)]
    rep.check(len(q1_hits) == 0, "Q1 pad 2 vias = %d (expect 0)" % len(q1_hits))

    u1_boxes = [pad_bbox(fps["U1"], p) for p in kids(fps["U1"], "pad") if p[1] == "49"]
    u1_reg = (min(b[0] for b in u1_boxes), min(b[1] for b in u1_boxes),
              max(b[2] for b in u1_boxes), max(b[3] for b in u1_boxes))
    u1_vias = [v for v in vias if u1_reg[0] <= v[0] <= u1_reg[2] and u1_reg[1] <= v[1] <= u1_reg[3]]
    rep.check(len(u1_vias) >= 4, "U1 pad 49 thermal vias = %d (need >= 4)" % len(u1_vias))

    for ref in ("SW1", "SW2"):
        sw = fps.get(ref)
        rep.check(sw is not None and sw[1] == "Button_Switch_SMD:Panasonic_EVQPUL_EVQPUC",
                  "%s footprint = %s (expect Panasonic_EVQPUL_EVQPUC)" % (ref, sw[1] if sw else None))
        npth = [p for p in kids(sw, "pad") if p[2] == "np_thru_hole"] if sw else []
        rep.check(len(npth) == 2, "%s NPTH boss holes = %d (expect 2)" % (ref, len(npth)))


def literal(src, name):
    i = src.index(name + " = {")
    j = src.index("{", i)
    depth, k = 0, j
    while True:
        if src[k] == "{":
            depth += 1
        elif src[k] == "}":
            depth -= 1
            if depth == 0:
                break
        k += 1
    return ast.literal_eval(src[j:k + 1])


def check_script(rep):
    src = open(SCRIPT, encoding="utf-8").read()
    comps, pos = literal(src, "COMPONENTS"), literal(src, "POS")
    got = "%s:%s" % (comps["J2"][0], comps["J2"][1])
    rep.check(got == EXPECT["j2_footprint"], "build_board.py COMPONENTS['J2'] -> %s" % got)
    for ref, key in (("J2", "j2_pos"), ("C1", "c1_pos"), ("Q3", "q3_pos")):
        g, exp = tuple(pos[ref]), EXPECT[key]
        rep.check(all(abs(a - b) < TOL for a, b in zip(g, exp)),
                  "build_board.py POS['%s'] = %s (expect %s)" % (ref, g, exp))
    for ref in ("R3", "R4"):
        rep.check(comps[ref][2] == "10k",
                  "build_board.py COMPONENTS['%s'] value = %s (expect 10k)" % (ref, comps[ref][2]))
    for ref in ("SW1", "SW2"):
        rep.check(comps[ref][1] == "Panasonic_EVQPUL_EVQPUC",
                  "build_board.py COMPONENTS['%s'] fp = %s (expect Panasonic_EVQPUL_EVQPUC)" % (ref, comps[ref][1]))


def check_docs(rep):
    fpdoc = open(os.path.join(HERE, "footprints-and-pins.md"), encoding="utf-8").read()
    rep.check(EXPECT["j2_footprint"] in fpdoc, "footprints-and-pins.md names the J2 footprint")
    rows = [l for l in open(os.path.join(ROOT, "hardware", "bom.csv"), encoding="utf-8")
            if l.startswith("J2,")]
    rep.check(bool(rows) and EXPECT["j2_bom_keyword"] in rows[0],
              "bom.csv J2 row mentions %s" % EXPECT["j2_bom_keyword"])

    # Rev C BOM & CPL invariants
    bom_map = {}
    with open(os.path.join(HERE, "bom-jlc.csv"), encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            for d in [x.strip() for x in row["Designator"].split(",") if x.strip()]:
                bom_map[d] = row["LCSC Part #"].strip()
    for ref, exp_lcsc in (("R3", "C60489"), ("R4", "C60489"), ("R6", "C60489"), ("R9", "C25741")):
        rep.check(bom_map.get(ref) == exp_lcsc,
                  "bom-jlc.csv %s -> %s (expect %s)" % (ref, bom_map.get(ref), exp_lcsc))

    cpl_rows = {}
    with open(os.path.join(HERE, "cpl.csv"), encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            cpl_rows[row["Designator"].strip()] = float(row["Rotation"])
    j2_rot = cpl_rows.get("J2")
    rep.check(j2_rot is not None and abs((j2_rot % 360) - 90.0) < 0.1,
              "cpl.csv J2 rotation = %s (expect 90.0)" % j2_rot)
    bom_only = sorted(set(bom_map) - set(cpl_rows))
    cpl_only = sorted(set(cpl_rows) - set(bom_map))
    rep.check(not bom_only and not cpl_only,
              "bom-jlc.csv <-> cpl.csv 1:1 parity (bom_only=%s, cpl_only=%s)" % (bom_only, cpl_only))
    rep.check("J1" not in bom_map and "J1" not in cpl_rows,
              "J1 excluded from JLC PCBA BOM/CPL (through-hole, hand-soldered)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["board", "script", "docs"], action="append")
    args = ap.parse_args()
    groups = args.only or ["board", "script", "docs"]
    rep = Report()
    for g in groups:
        print("--- %s ---" % g)
        {"board": check_board, "script": check_script, "docs": check_docs}[g](rep)
    print("\n%d failure(s)" % len(rep.fails))
    return 1 if rep.fails else 0


if __name__ == "__main__":
    sys.exit(main())
