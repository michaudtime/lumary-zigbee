# Lumary Brain Rev C Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce fab-ready Rev C KiCad, Gerber, BOM, and CPL artifacts implementing all six Lean Rev C fixes with zero DFM/DRC errors.

**Architecture:** Surgical updates to the hand-routed `hardware/kicad/lumary-brain.kicad_pcb` in KiCad 10 (on `New_best`) paired with synchronized BOM/CPL/script/doc updates and automated verification via `check_board.py` + `aklofas/kicad-happy` analyzers.

**Tech Stack:** KiCad 10 (`pcbnew` / `kicad-cli` on `New_best`), Python 3 (`check_board.py`, `analyze_pcb.py`, `analyze_gerbers.py`), JLCPCB 2-layer Standard PCBA.

**Spec:** `docs/superpowers/specs/2026-11-30-rev-c-design.md`

## Global Constraints

- Never run `hardware/kicad/build_board.py` against `lumary-brain.kicad_pcb` (overwrites hand-routed tracks).
- Board outline stays `62.3 x 30.3 mm`, 2 copper layers (`F.Cu`, `B.Cu`).
- Zero new LCSC part numbers: `R3`/`R4` reuse `C60489` (10 kΩ 0402 Basic, already used by `R6`); `R9` stays `C25741` (100 kΩ 0402 Basic).
- `cpl.csv` designators must match `bom-jlc.csv` 1:1 (no fiducials or mechanical holes in `cpl.csv`).
- `J2` rotation in `cpl.csv` must be `90.000000` (do not override based on JLCPCB's 3D preview).
- `U1` antenna keepout (`x < 14.2 mm` board-local) stays free of copper, vias, and fiducials.

## Review Focus

- **Orphan fiducials in `cpl.csv`:** Exporting position CSV from KiCad includes fiducials unless filtered out, causing JLCPCB PCBA upload rejection -> pinned by Task 1 & Task 4 parity check.
- **J2 rotation regression on CPL regeneration:** Re-generating `cpl.csv` from `pos-raw.csv` could re-apply the bad `270` rotation or drop existing SOT-23/J1 offsets -> pinned by Task 1 & Task 4 rotation diff check.
- **Untented or colliding `U1` thermal vias:** Adding vias under `U1` pad 49 without tenting can wick paste during reflow, or violate drill-to-drill DRC -> pinned by Task 3 KiCad DRC & Task 5 `analyze_pcb.py` (`TV-001` cleared).
- **Silkscreen overlapping pads/mask:** `1`, `BOOT`, `RST` labels placed over solder mask openings get clipped at fab -> pinned by Task 3 KiCad DRC silkscreen check.
- **Stale `R3`/`R4` values across docs/BOM/PCB:** Updating `bom-jlc.csv` without updating `bom.csv`, `build_board.py`, `schematic-nets.md`, and `.kicad_pcb` causes drift -> pinned by Task 1 & Task 2 `check_board.py`.

---

### Task 1: Add Rev C checks to `hardware/kicad/check_board.py`

**Files:**
- Modify: `hardware/kicad/check_board.py`

**Interfaces:**
- Produces: updated `check_board.py` asserting Rev C invariants (runs with plain CPython, no KiCad needed).

- [ ] **Step 1: Add Rev C assertions to `check_board.py`**

Add checks for:
1. `R3` and `R4` value == `10k` in both `lumary-brain.kicad_pcb` and `build_board.py`; `bom-jlc.csv` maps `R3,R4,R6` to `C60489` and `R9` to `C25741`.
2. `cpl.csv` has `J2` rotation == `90.0` (within 0.1°) and exact 1:1 designator set match against `bom-jlc.csv` (no orphan fiducials).
3. `lumary-brain.kicad_pcb` contains `Lumary Brain rev C` on `B.SilkS` and ≥ 3 `Fiducial` footprints on `F.Cu`.
4. `lumary-brain.kicad_pcb` has 0 vias inside `Q1` pad 2 bounding box and ≥ 4 vias inside `U1` pad 49 region.

- [ ] **Step 2: Run `check_board.py` against Rev B to verify the new checks fail**

Run: `python3 hardware/kicad/check_board.py`
Expected: FAIL on the new Rev C checks; all existing Rev B checks still PASS.

- [ ] **Step 3: Commit**

```bash
git add hardware/kicad/check_board.py
git commit -m "test(hw): add Rev C invariants to check_board.py"
```

---

### Task 2: Sync BOM, netlist, and `build_board.py` for `R3`/`R4` 10 kΩ

**Files:**
- Modify: `hardware/kicad/bom-jlc.csv`
- Modify: `hardware/bom.csv`
- Modify: `hardware/schematic-nets.md`
- Modify: `hardware/kicad/build_board.py`

**Interfaces:**
- Consumes: Task 1's BOM/script checks.
- Produces: synchronized BOM, netlist, and `build_board.py` with `R3`/`R4` = `10k` (`C60489`).

- [ ] **Step 1: Update `R3`/`R4` across all four files**

- `hardware/kicad/bom-jlc.csv`: move `R3,R4` from the `100k` (`C25741`) row into the `10k` (`C60489`) row (`"R3,R4,R6"`); leave `R9` on `100k` (`C25741`).
- `hardware/bom.csv`: change `R3` and `R4` Comment/Value to `10k (Q1/Q2 gate pulldown)` and LCSC to `C60489`.
- `hardware/schematic-nets.md`: update Task 2.4 table for `R3`/`R4` from `100 k` to `10 k`.
- `hardware/kicad/build_board.py`: update `COMPONENTS["R3"]` and `COMPONENTS["R4"]` values from `"100k"` to `"10k"`.

- [ ] **Step 2: Verify script and docs checks pass**

Run: `python3 hardware/kicad/check_board.py --only script` and `python3 hardware/kicad/check_board.py --only docs`
Expected: PASS (0 failures).

- [ ] **Step 3: Commit**

```bash
git add hardware/kicad/bom-jlc.csv hardware/bom.csv hardware/schematic-nets.md hardware/kicad/build_board.py
git commit -m "hw: drop R3/R4 gate pulldowns from 100k to 10k for Rev C"
```

---

### Task 3: Edit `lumary-brain.kicad_pcb` in KiCad 10 (on `New_best`)

**Files:**
- Modify: `hardware/kicad/lumary-brain.kicad_pcb`

**Interfaces:**
- Consumes: Spec §3 items 2–6.
- Produces: DRC-clean Rev C `.kicad_pcb` with zones refilled.

- [ ] **Step 1: Pull `main` on `New_best` and open `hardware/kicad/lumary-brain.kicad_pcb` in KiCad 10**

- [ ] **Step 2: Apply the five PCB edits**

1. Change `R3` and `R4` footprint values from `100k` to `10k`.
2. Move the `GND` via at `(155.7106, 95.0777)` ~0.5 mm off `Q1` pad 2 and connect with a 0.2 mm `F.Cu` stub (or direct pour connection).
3. Place 4–5 tented `0.6/0.3 mm` `GND` vias symmetrically inside `U1` pad 49 (central 3×3 ground pad).
4. Place 3× `Fiducial:Fiducial_1mm_Mask2mm` (`FID1`, `FID2`, `FID3`, marked *Exclude from BOM* and *Exclude from position files*) on `F.Cu` in an asymmetric triangle, ≥ 3 mm from board edge and outside `U1` antenna keepout (`x > 14.2 mm` board-local).
5. Update silkscreen:
   - `B.SilkS`: `Lumary Brain rev B` → `Lumary Brain rev C`.
   - `F.SilkS`: add `1` (or triangle/arrow) adjacent to `J2` pin 1 (`+36V`, bottom-most pad, board-local `x=54.50, y=19.65`).
   - `F.SilkS`: add `BOOT` next to `SW1` and `RST` next to `SW2` (text ≥ 0.8 mm height, ≥ 0.15 mm thickness, clear of pads).

- [ ] **Step 3: Refill zones (`B`) and run KiCad DRC**

Expected: 0 DRC errors, 0 unrouted nets, 0 silkscreen-over-pad warnings on new labels.

- [ ] **Step 4: Commit**

```bash
git add hardware/kicad/lumary-brain.kicad_pcb
git commit -m "hw(pcb): apply Rev C layout, fiducials, vias, and silkscreen"
```

---

### Task 4: Export Rev C Gerbers, drill, and `cpl.csv`

**Files:**
- Modify: `hardware/kicad/gerbers/*`
- Modify: `hardware/kicad/lumary-brain-gerbers.zip`
- Modify: `hardware/kicad/pos-raw.csv`
- Modify: `hardware/kicad/cpl.csv`

**Interfaces:**
- Consumes: Task 3's DRC-clean `.kicad_pcb`.
- Produces: complete JLCPCB fabrication & PCBA upload package.

- [ ] **Step 1: Export Gerbers + Excellon drill from KiCad 10 into `hardware/kicad/gerbers/` and re-zip `lumary-brain-gerbers.zip`**

Include all 9 layers (`F/B.Cu`, `F/B.Mask`, `F/B.Paste`, `F/B.SilkS`, `Edge.Cuts`) + `lumary-brain.drl` + `lumary-brain-job.gbrjob` with X2 attributes enabled.

- [ ] **Step 2: Export `pos-raw.csv` (mm) and update `cpl.csv`**

- Confirm `FID1`/`FID2`/`FID3` are **not** in `cpl.csv`.
- Set `J2` Rotation to `90.000000` (was `270.000000`).
- Diff `cpl.csv` against Rev B (`git diff hardware/kicad/cpl.csv`): ONLY the `J2` rotation line should change (no accidental rotation drift on `U1`–`U4`, `Q1`–`Q3`, `J1`, `J3`, or passives).

- [ ] **Step 3: Commit**

```bash
git add hardware/kicad/gerbers hardware/kicad/lumary-brain-gerbers.zip hardware/kicad/pos-raw.csv hardware/kicad/cpl.csv
git commit -m "hw(fab): export Rev C Gerbers and fix J2 CPL rotation to 90 deg"
```

---

### Task 5: Run full automated pre-fab verification gate

**Files:**
- Read-only verification across `hardware/kicad/`

- [ ] **Step 1: Run `check_board.py`**

Run: `python3 hardware/kicad/check_board.py`
Expected: `0 failure(s)`.

- [ ] **Step 2: Run `aklofas/kicad-happy` PCB + Gerber analyzers**

```bash
python3 ~/.hermes/skills/kicad/scripts/analyze_pcb.py --full hardware/kicad/lumary-brain.kicad_pcb -o /tmp/rev-c-pcb.json
python3 ~/.hermes/skills/kicad/scripts/analyze_gerbers.py hardware/kicad/gerbers -o /tmp/rev-c-gerbers.json
```
Expected:
- `FD-001` (fiducials), `VP-001` (`Q1:2` via-in-pad), and `TV-001` (`U1` pad 49 thermal vias) are ALL **gone**.
- `dfm_summary.violation_count == 0`, `dfm_tier == "standard"`.
- `gerbers.completeness.complete == true`, `gerbers.alignment.aligned == true`, `0` Gerber findings.

---

### Task 6: First-article bring-up check (when Rev C arrives)

**Files:**
- Modify: `docs/rev-c-fixes.md`

- [x] **Step 1: Visual & bench verification on first Rev C unit** -- 2026-12-15: flash fixed, J2 still flipped (see `docs/rev-c-fixes.md`)

1. Before powering on, plug a stock unmodified Lumary harness into `J2` and confirm the black `+36V` wire lands on pad 1 (bottom pad, marked `1` on silkscreen) and pad 7 (top) is empty.
2. Cold-boot from the L-SD8E1 driver (no USB) and verify whether the ~1 s downlight power-up flash is eliminated.
3. Run standard bench checks (Z2M join, downlight CCT/dimming, ring color/effects, OTA).

- [x] **Step 2: Close out `docs/rev-c-fixes.md` and commit**

```bash
git add docs/rev-c-fixes.md
git commit -m "docs: close out Rev C fixes after first-article bench verification"
```
