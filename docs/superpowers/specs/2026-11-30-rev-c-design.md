# Lumary Brain Rev C — Design Spec (Lean Rev C)

**Date:** 2026-11-30
**Status:** Approved (Option A — Lean Rev C)
**Baseline:** Rev B (`hardware/kicad/lumary-brain.kicad_pcb`, `main` @ `153b639`)
**Review basis:** `aklofas/kicad-happy` (`analyze_pcb.py --full`, `analyze_gerbers.py`), `hardware/kicad/check_board.py`, and Rev B bench findings in `docs/rev-c-fixes.md`.

---

## 1. Intent & Why

Rev B boards are deployed and working across the ceiling fleet, but required hand re-pinning every JST-ZH harness due to a 180° J2 assembly flip and showed a ~1 s white downlight flash on cold mains boot. Automated KiCad PCB/Gerber review also flagged three concrete JLCPCB assembly/reliability improvements (missing fiducials, via-in-pad on `Q1:2`, and zero thermal vias under `U1` pad 49).

Rev C fixes all six items with minimal layout churn, zero new BOM line items, and zero changes to the proven Rev B routing or firmware.

## 2. Approaches Considered

- **Option A — Lean Rev C (Selected):** Fix J2 CPL rotation, add key silkscreen markings, add 3 `F.Cu` fiducials, change `R3`/`R4` from 100 kΩ to 10 kΩ (reusing `R6`'s existing LCSC part `C60489`), move the `Q1:2` via off-pad, and add 4–5 tented thermal vias under `U1` pad 49. Keeps proven routing untouched and adds zero BOM cost.
- **Option B — Full Rev C (Deferred):** Everything in Option A plus bench test pads and rerouting `RING_BUF_OUT` around `C7`/`Q2` to widen the 3 remaining 0.2 mm necks on `+4V7`/`+4V7_IN`. Deferred because the 0.74 A trace ceiling already exceeds the active brightness cap and `J2` contacts are rated 1 A max anyway.

## 3. Scope (Goals)

1. **J2 (`CN1`) assembly rotation (`cpl.csv`):** Change J2 rotation from `270.000000` back to `90.000000` (matches `.kicad_pcb`; do **not** override based on JLCPCB's misleading 3D preview).
2. **Silkscreen markings:**
   - Update `B.SilkS` revision text: `Lumary Brain rev B` → `Lumary Brain rev C`.
   - Add `F.SilkS` pin-1 marker (`1` and/or arrow) at `J2` pin 1 (`+36V`, bottom-most pad, board-local `x=54.50, y=19.65`).
   - Add `F.SilkS` button labels: `BOOT` next to `SW1`, `RST` next to `SW2`.
   - Meet JLCPCB silkscreen minimums (≥ 0.8 mm height, ≥ 0.15 mm line width, clear of solder mask openings).
3. **Fiducials (`FD-001`):** Place 3× `Fiducial:Fiducial_1mm_Mask2mm` on `F.Cu` in an asymmetric triangle (≥ 3 mm from board edge, outside `U1` antenna keepout, clear of pads/silkscreen). Exclude fiducials from `cpl.csv` so JLCPCB PCBA upload has 1:1 BOM↔CPL parity.
4. **Downlight power-up flash (`R3`/`R4`):** Change `R3` and `R4` from `100k` (`C25741`) to `10k` (`C60489`, JLCPCB Basic — same part already used for `R6`). `R9` remains `100k` (`C25741`). *(Optional pre-fab check: scope `Q1`/`Q2` gate on a spare Rev B board.)*
5. **Via-in-pad fix (`VP-001`):** Move the 0.3 mm through-via currently inside `Q1` pad 2 (`GND`, `(155.7106, 95.0777)`) ~0.5 mm off the pad and connect with a short 0.2 mm GND stub (or let the GND pour connect directly).
6. **MCU thermal/ground vias (`TV-001`):** Add 4–5 tented 0.6/0.3 mm GND vias across `U1` pad 49 (central 3×3 exposed ground pad) to `B.Cu`.

## 4. Non-Goals

- No `+4V7`/`+4V7_IN` neck reroute or `RING_BUF_OUT` layout changes.
- No new bench test points.
- No firmware, pinout, connector, or board outline changes.
- No new unique LCSC parts or extended feeder fees.

## 5. Global Constraints

- **Artifact of record:** `hardware/kicad/lumary-brain.kicad_pcb` is hand-routed. **Never** run `build_board.py` over it; keep `build_board.py` in sync by hand.
- **Board geometry:** 62.3 × 30.3 mm, 2 copper layers (`F.Cu`, `B.Cu`), unchanged.
- **JLCPCB 2-layer Standard DFM:** min trace ≥ 0.127 mm (board uses ≥ 0.20 mm), min drill ≥ 0.20 mm (board uses 0.30 mm), min annular ring ≥ 0.125 mm (board uses 0.15 mm), copper ≥ 0.3 mm from edge, silkscreen ≥ 0.8 mm / 0.15 mm.
- **JLCPCB PCBA parity:** Every designator in `cpl.csv` must exist in `bom-jlc.csv` (no orphan fiducials/holes).
- **RF keepout:** Keep `U1`'s antenna keepout zone (`x < 14.2 mm` board-local) 100% free of copper, vias, and fiducials.
