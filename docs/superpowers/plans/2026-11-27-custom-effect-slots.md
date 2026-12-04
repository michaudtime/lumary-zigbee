# Custom Effect Slots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Push an effect designed in the ring designer onto a light, keep it in one of ten named slots, list and delete what is there, and select it from Home Assistant as `custom_1 … custom_10`.

**Architecture:** The firmware stops running the six hand-written effect functions and renders everything through `recipe_render()` -- built-ins from `kDefaultRecipes[]` in flash, custom slots from a new NVS namespace that is never reseeded. Five new commands on cluster `0xFC00` write, name, read and clear slots; the device answers reads with two new device-to-coordinator report commands. The Z2M converter maps them to MQTT keys, and a small local helper (`scripts/lumary-designer.py`) serves the designer and proxies push / list / delete over MQTT, so no credentials ever reach the page.

**Tech Stack:** ESP32-H2 Arduino + esp-zigbee-sdk (PlatformIO), Unity host tests, Z2M external converter (ESM JS, node tests with stubs), Python 3 stdlib `http.server` + `paho-mqtt`, plain ES-module HTML.

**Spec:** `docs/superpowers/specs/2026-08-18-custom-effects-brainstorm.md` -- §3.1, §3.2, §4 and §8 are the requirements; §7 step 5 plus the unfinished half of step 4 is this plan.

## Global Constraints

- Ten slots, wire indices **6–15** in the 16-entry scene space; user-facing as **1–10** / `custom_1 … custom_10`.
- Slot names: **12 characters** max, stored on the device. Printable ASCII (`0x20–0x7E`) only.
- Home Assistant shows `custom_1 … custom_10`, never the names (§8).
- Ring only. The downlight endpoint is not touched.
- Recipe wire format is `EffectRecipe`, **27 bytes**, `RECIPE_VERSION 1`, validated with `recipe_is_valid()`. Reject, never clamp.
- User slots live in their **own NVS namespace** and are **never erased by a format-version bump** (§3.2 reseed hazard).
- Writing the slot that is running must change the ring immediately (§4 cache invalidation). Clearing it falls back to a built-in (§3.2).
- No live preview; the light is touched only by push / list / open / delete (§3.1).
- No MQTT credentials in the page, the repo, or a URL. The helper reads them from its environment.
- Tier 2 keyframes and chunked upload are out of scope.

## Review Focus

1. **A stale reply answering a new question.** Z2M caches device state and republishes it, so a `slot_report` from an earlier read can look like the answer to this one. Expected: every read carries a sequence byte the device echoes, and the helper only accepts a matching one. Tests: Task 3 (echo), Task 5 (`seq` passes through), Task 6 (`match_report` rejects the wrong `seq`).
2. **Selecting an empty `custom_N` in Home Assistant.** Expected: the ring keeps running what it was, and HA reads back the real effect instead of showing `custom_N`. Tests: Task 5 (a custom selection triggers a read, no optimistic state); Task 8 bench.
3. **Overwriting or deleting the slot that is running.** Expected: an overwrite shows on the ring within a frame; a delete falls back to `warm_gradient`, persisted. Covered by Task 4's epoch and fallback; Task 8 bench check.
4. **Power lost between `saveRecipe` and `setSlotName`.** Expected: the slot reads back as occupied with an empty name, and the designer shows it as "(unnamed)", never as "empty". Tests: Task 3 (`encode_slot_name_report` with `""` sets occupied = 1), Task 7 render.
5. **Light offline or broker unreachable.** Expected: a plain error in the slots panel, and the slots stay "— not read —" rather than turning "empty". Tests: Task 6 (timeout → 504 with a message), Task 7 render.

---

### Task 0: Bring the branch up to date

**Files:** `tools/designer/presets.mjs` (Night Service, already edited); merge only.

- [ ] **Step 1:** On local branch `custom-light-effects`, commit the Night Service preset: `git add tools/designer/presets.mjs && git commit -m "feat(designer): Night Service preset, palette lifted from the stock Tuya scene"`.
- [ ] **Step 2:** `git merge main`. A dry run (`git merge-tree`) on 2026-11-27 reported no conflicts; the branch only adds files and touches `src/config.h`.
- [ ] **Step 3:** Run `node tools/designer/test/render.test.mjs` (expect `30 passed, 0 failed`) and `node z2m/test/converter.test.mjs` (expect all pass).
- [ ] **Step 4:** On New_best, pull the branch and run `scripts\run-native-tests.bat`. Expect `ALL SUITES PASSED`, including `test_recipe`.

---

### Task 1: Spike the wire round trip (throwaway)

Settles the three unknowns everything else rests on. **None of this code is kept.**

1. Which `esp_zb_zcl_custom_cluster_cmd_req_t.data.type` sends a pre-built buffer verbatim. The candidates are `ESP_ZB_ZCL_ATTR_TYPE_OCTET_STRING`, `_ARRAY` and `_SET` (see `esp_zigbee_zcl_command.h:1124`).
2. Whether herdsman parses `OCTET_STR` / `CHAR_STR` parameters in both directions the way §4 assumes.
3. Whether a 40-byte payload arrives intact. That is spec §7 step 1, and it covers the 31-byte frames used here.

**Files:** a scratch branch `spike/wire-roundtrip` off Task 0's head. `src/zigbee_light.cpp`, `src/config.h` and `z2m/lumary-brain-revA.js` change there only.

- [ ] **Step 1:** Firmware: handle command `0x7F` with payload `[seq u8][octstr]`. Reply to the coordinator (short addr `0x0000`, ep 1, direction `TO_CLI`) with response command `0x7F`, carrying the same bytes back. Log the raw received bytes with `log_i`.
- [ ] **Step 2:** Converter: in the cluster definition, add command `spikeEcho {seq: UINT8, data: OCTET_STR}` and response `spikeEchoReport` (same parameters). Add a tz key `spike_echo` that calls it on endpoint 2, and an fz on `commandSpikeEchoReport` that returns `{spike_echo: msg.data}`.
- [ ] **Step 3:** Flash the bench rev B board over USB on New_best (skill recipe). Deploy the spike converter to `/config/zigbee2mqtt/external_converters/`, then restart Z2M **(Chad confirms the restart)**.
- [ ] **Step 4:** Publish through HA `mqtt.publish`: topic `zigbee2mqtt/<bench device>/set`, payload `{"spike_echo": {"seq": 7, "data": [0..39]}}`. Read the serial log and `/config/zigbee2mqtt/log/<run>/log.log`.
- [ ] **Step 5:** Expected: serial shows `07 28 00 01 … 27`, and Z2M publishes `spike_echo: {seq: 7, data: [0..39]}`. If not, try the other `data.type` candidates.
- [ ] **Step 6:** Record the answers in a new "§4.1 Spike results (2026-11-xx)" section of the spec: the working `data.type`, the exact inbound byte layout, and the confirmed payload size. Commit that doc change only. Restore the production converter in Z2M, and delete the spike branch.

**Gate:** if a 40-byte frame does not arrive intact, stop and bring it back to Chad before Task 3. The frame sizes in Task 3 would have to change.

---

### Task 2: Run the built-ins on the recipe renderer

The spec's step 4 was marked built, but `src/main.cpp` still calls `kEffects[p.type].fn`. This task finishes it, and it is a precondition for custom slots rendering at all.

**Files:**
- Modify: `src/main.cpp` (render loop and `BENCH_DEMO_MODE` branch)
- Modify: `src/effects.cpp`, `src/effects.h` (delete the six `fx_*` effect functions, `kEffects[]`, `Effect`, `EffectFn`, `speed_to_period_ms`; keep `fx_ring_solid` and `fx_identify`)
- Modify: `src/scene_store.cpp`, `src/scene_store.h` (delete `scene_store_load` / `scene_store_save` and the seeding loop; `scene_store_init` only sets `active_scene` = 0 and `fmt_ver` on a fresh store; `NVS_FMT_VER_CURRENT` stays 2)
- Modify: `src/effect_params.h` (delete `kDefaultParams`; keep `EffectType` / `EFFECT_COUNT`, which the converter's indices mirror)
- Modify: `src/light_state.h` (`ring_state_resolve` loses its MODE_SCENE branch and `scene` parameter, becoming `EffectParams ring_solid_params(const RingState*)` for `fx_ring_solid`)
- Modify: `test/test_light_state/test_main.cpp` (drop the tests of the deleted branch; keep a MODE_COLOR one against `ring_solid_params`)
- Modify: `src/effect_recipe.h` (add `static_assert(RECIPE_BUILTIN_COUNT == EFFECT_COUNT, …)`)

**Interfaces:**
- Produces: `EffectParams ring_solid_params(const RingState* s)`. The render loop renders MODE_SCENE as `recipe_render(recipe, now - effect_start, s->ring.level, s->ring.on, leds, RING_NUM_LEDS)`, where `recipe` is `kDefaultRecipes[scene]` for `scene < EFFECT_COUNT`. Task 4 extends that lookup.

- [ ] **Step 1:** Update the `test_light_state` MODE_COLOR test to call `ring_solid_params(&r)` and assert hue/sat/brightness come from `r`. Run the suites; expect a compile FAIL.
- [ ] **Step 2:** Make the changes listed above. `BENCH_DEMO_MODE` cycles `kDefaultRecipes[demo_idx]` at level 255.
- [ ] **Step 3:** Host suites pass (`scripts\run-native-tests.bat`). `pio run -e esp32h2` builds with no warnings about unused functions.
- [ ] **Step 4:** Bench: flash the rev B board and select each of the six effects from Z2M. Compare against the 2026-11-25 bench ("All six effects" passed). Expected: the same character as before. Small colour shifts are expected (see the `kDefaultRecipes` comment). At ring brightness 16, Warm Gradient must still show a gradient, not collapse to black.
- [ ] **Step 5:** Commit: `feat(fw): built-in effects render through recipe_render; kEffects retired`.

---

### Task 3: Slot command codec (host-clean)

All parsing of off-air bytes, and all building of reply payloads, goes in one header with no ESP-IDF includes, so it is host-tested.

**Files:**
- Create: `src/slot_command.h`
- Create: `test/test_slot_command/test_main.cpp`

**Interfaces (produces):**
```c
#define SLOT_FIRST     6
#define SLOT_COUNT     10
#define SLOT_NAME_MAX  12
#define SLOT_REPORT_MAX (4 + sizeof(EffectRecipe))   // 31
#define SLOT_NAME_REPORT_MAX (4 + SLOT_NAME_MAX)     // 16

bool slot_index_valid(uint8_t slot);                                   // 6..15
bool slot_parse_save(const uint8_t* p, uint16_t n, uint8_t* slot, EffectRecipe* out);
bool slot_parse_name(const uint8_t* p, uint16_t n, uint8_t* slot, char out[SLOT_NAME_MAX + 1]);
bool slot_parse_query(const uint8_t* p, uint16_t n, uint8_t* seq, uint8_t* slot);
bool slot_parse_clear(const uint8_t* p, uint16_t n, uint8_t* slot);
uint16_t slot_encode_report(uint8_t seq, uint8_t slot, const EffectRecipe* r, uint8_t* out);      // r == nullptr: empty
uint16_t slot_encode_name_report(uint8_t seq, uint8_t slot, const char* name, uint8_t* out);      // name == nullptr: empty
```
Inbound layouts follow ZCL parameter order. `OCTET_STR` and `CHAR_STR` are a length byte plus the data. **If Task 1 recorded a different layout, use that.**
- save: `[slot][27][27 bytes]`, n == 29
- name: `[slot][len ≤ 12][len chars]`, n == 2 + len
- query: `[seq][slot]`, n == 2
- clear: `[slot]`, n == 1

Reports are `[seq][slot][occupied][len][data]`. When empty, occupied = 0 and len = 0.

- [ ] **Step 1: Write the failing tests** (`test_slot_command/test_main.cpp`):
  - `test_slot_index_bounds`: 5 → false, 6 → true, 15 → true, 16 → false, 0xFF → false
  - `test_parse_save_round_trips_a_builtin`: builds `[9][27][kDefaultRecipes[4]]` → true, slot 9, `memcmp` equal
  - `test_parse_save_rejects`: n = 28; n = 30; len byte 26; slot 5; slot 16; `version` = 2 (fails `recipe_is_valid`) → each false
  - `test_parse_name_accepts_12_and_empty`: `"Night Servic"` (12) → true, NUL-terminated; `""` → true
  - `test_parse_name_rejects`: len 13; len byte disagrees with n; a `0x07` byte; a `0x80` byte → false
  - `test_parse_query_and_clear_sizes`: wrong n → false; good → fields set
  - `test_encode_report_occupied`: (seq 42, slot 6, `&kDefaultRecipes[0]`) → size 31, `out[0..3] == {42, 6, 1, 27}`, the recipe bytes follow
  - `test_encode_report_empty`: r = nullptr → size 4, `{seq, slot, 0, 0}`
  - `test_encode_name_report_unnamed_is_occupied`: name `""` → `{seq, slot, 1, 0}` (Review Focus 4); name nullptr → `{seq, slot, 0, 0}`
- [ ] **Step 2:** Run the suites; expect FAIL (header missing).
- [ ] **Step 3:** Implement `src/slot_command.h`, inline only. Include `effect_recipe.h` and `<string.h>`.
- [ ] **Step 4:** Run the suites; expect PASS.
- [ ] **Step 5:** Commit: `feat(fw): slot command codec, host-tested`.

---

### Task 4: Slot store, commands, selection and live reload

**Files:**
- Create: `src/slot_store.h`, `src/slot_store.cpp`
- Modify: `src/config.h` (command IDs, NVS namespace)
- Modify: `src/zigbee_light.cpp` (`on_custom_command` dispatch, reports, `apply_effect` bound, clear-running fallback)
- Modify: `src/zigbee_light.h` (`zigbee_light_slot_epoch`; update the `zigbee_light_set_effect` comment: indices 6–15 when occupied)
- Modify: `src/main.cpp` (recipe lookup and reload on epoch)

**Interfaces:**
- Consumes: Task 3's codec; Task 2's render loop.
- Produces in `config.h`:
  - Commands: `LUMARY_CMD_SAVE_RECIPE 0x01`, `LUMARY_CMD_SET_SLOT_NAME 0x02`, `LUMARY_CMD_GET_SLOT 0x03`, `LUMARY_CMD_GET_SLOT_NAME 0x04`, `LUMARY_CMD_CLEAR_SLOT 0x05`
  - Responses (device → coordinator): `LUMARY_RSP_SLOT_REPORT 0x01`, `LUMARY_RSP_SLOT_NAME_REPORT 0x02`
  - NVS: `SLOT_NVS_NAMESPACE "lm_slots"`
- Produces in `slot_store.h` (the keys are `r<slot>` for a 27-byte blob and `n<slot>` for a string; "occupied" means `r<slot>` exists and validates):
  ```c
  void slot_store_init();                                    // nvs_open only; NEVER erases
  bool slot_store_load(uint8_t slot, EffectRecipe* out);     // false if absent, wrong size, or !recipe_is_valid
  bool slot_store_save(uint8_t slot, const EffectRecipe& r); // blob + commit
  bool slot_store_get_name(uint8_t slot, char out[SLOT_NAME_MAX + 1]);  // "" if no name key
  bool slot_store_set_name(uint8_t slot, const char* name);  // false if slot not occupied
  void slot_store_clear(uint8_t slot);                       // erases both keys + commit
  ```
- Produces in `zigbee_light.h`: `uint32_t zigbee_light_slot_epoch();`, which goes up by one on every successful save, name change or clear.

- [ ] **Step 1:** `slot_store.cpp`: a thin NVS wrapper. Every index goes through `slot_index_valid`, and `slot_store_load` re-validates what it reads. Call `slot_store_init()` from `setup()` right after `scene_store_init()`.
- [ ] **Step 2:** `on_custom_command`: dispatch on `command.id`. Parse with the codec; on a parse failure, `log_w` and drop the command. Then:
  - save → `slot_store_save`
  - set name → `slot_store_set_name`
  - get → `slot_encode_report` + send
  - get name → `slot_encode_name_report` + send
  - clear → `slot_store_clear`; if `ring.mode == MODE_SCENE && ring.scene == slot`, `apply_effect(EFFECT_WARM_GRADIENT)`

  Bump the epoch after every successful write. Send reports with `esp_zb_zcl_custom_cluster_cmd_req` to the coordinator, using the Task 1 `data.type` and direction `ESP_ZB_ZCL_CMD_DIRECTION_TO_CLI`. This runs on the Zigbee task, so no extra lock is needed.
- [ ] **Step 3:** In `apply_effect`, reject `index >= EFFECT_COUNT` unless `slot_store_load(index, &tmp)` succeeds. Then `ring_set_scene(&s_state.ring, index, NVS_MAX_SCENES)`. Log `Ignored empty custom slot %u` on reject.
- [ ] **Step 4:** In `main.cpp`, reload the recipe when `ring.scene != shown_scene || zigbee_light_slot_epoch() != shown_epoch`:
  - for `scene < EFFECT_COUNT`, use `kDefaultRecipes[scene]`
  - otherwise `slot_store_load(scene, &recipe)`, falling back to `kDefaultRecipes[0]` on failure

  Restart `effect_start` only on a scene change, not on an epoch bump. An overwrite should not jump the animation back to frame 0.
- [ ] **Step 5:** Build with `pio run -e esp32h2` (on New_best) and run the host suites. Expect both clean. End-to-end behaviour is verified in Task 8.
- [ ] **Step 6:** Commit: `feat(fw): ten custom slots -- store, commands, selection, live reload`.

---

### Task 5: Converter -- custom effects and slot keys

**Files:**
- Modify: `z2m/lumary-brain-revA.js`
- Modify: `z2m/test/converter.test.mjs`
- Modify: `z2m/test/stubs/zigbee-herdsman.mjs` (add `OCTET_STR: 65, CHAR_STR: 66` to `Zcl.DataType`)

**Interfaces:**
- Consumes: Task 4's command and response IDs, and Task 3's layouts.
- Produces: the MQTT API Task 6 uses, published on `zigbee2mqtt/<device>/set` with responses arriving in the device state. All `slot` values here are user-facing 1–10; the converter adds 5 on the way out and subtracts 5 on the way back.

  | Set key | Value | Command |
  |---|---|---|
  | `slot_save` | `{slot, recipe: int[27]}` | `saveRecipe {slot, recipe}` |
  | `slot_name` | `{slot, name}` | `setSlotName {slot, name}` |
  | `slot_get` | `{slot, seq}` | `getSlot {seq, slot}` |
  | `slot_get_name` | `{slot, seq}` | `getSlotName {seq, slot}` |
  | `slot_clear` | `{slot}` | `clearSlot {slot}` |

  The two fz converters return:
  - `{slot_report: {seq, slot, occupied: bool, recipe: int[] }}` (`recipe` is `[]` when empty)
  - `{slot_name_report: {seq, slot, occupied: bool, name}}`

  Every command goes to endpoint 2, from `meta.device.getEndpoint(2)`. None of the keys get an expose; they are a helper API, not HA entities.

- [ ] **Step 1: Write the failing tests:**
  - `effect enum lists custom_1..custom_10 after the built-ins`: the values end `['custom_1', …, 'custom_10']`; `EFFECTS.custom_1 === 6`, `custom_10 === 15`
  - `selecting a custom effect sends setEffect then reads back, with no optimistic state`: a fake entity records `command('lumary','setEffect',{effect: 8})` then `read('lumary',['effect'])`, and the result has no `state.effect` (Review Focus 2)
  - `selecting a built-in is unchanged`: `chase` → `setEffect {effect: 4}`, `state.effect === 'chase'`
  - `slot_save maps slot 1 to wire 6 and passes 27 bytes`
  - `slot_save rejects`: slot 0; slot 11; a 26-byte recipe; a byte value of 256; a non-integer. Each throws.
  - `slot_name rejects 13 chars and non-printable`, and accepts `''`
  - `slot_get passes seq through and maps the slot`
  - `fz slot_report maps wire slot 6 to 1, keeps seq, occupied as bool`
  - `fz slot_name_report empty name with occupied true stays occupied` (Review Focus 4)
- [ ] **Step 2:** `node z2m/test/converter.test.mjs`; expect the new tests to FAIL.
- [ ] **Step 3:** Implement. Parameter types: `slot`/`seq` `UINT8`, `recipe` `OCTET_STR`, `name` `CHAR_STR`, matching Task 1's findings. Update the `effect` expose description to mention custom slots.
- [ ] **Step 4:** Run the tests; expect all to PASS (35 old ones plus the new ones).
- [ ] **Step 5:** Commit: `feat(z2m): custom_1..custom_10 and the slot API`.

---

### Task 6: The local helper

**Files:**
- Create: `scripts/lumary-designer.py` (replaces `scripts/serve-designer.py`, which is deleted; the page already names `lumary-designer.py`)
- Create: `scripts/test/test_lumary_designer.py` (stdlib `unittest`)

**Interfaces:**
- Consumes: Task 5's MQTT API, and the retained `zigbee2mqtt/bridge/devices`.
- Configuration comes from the environment only:
  - `LUMARY_MQTT_HOST` (required)
  - `LUMARY_MQTT_PORT` (default 1883)
  - `LUMARY_MQTT_USER`, `LUMARY_MQTT_PASS`
  - `LUMARY_Z2M_BASE` (default `zigbee2mqtt`)

  Flags: `--host` (default `127.0.0.1`), `--port` (default `8730`). Dependency: `paho-mqtt` 2.x, using `mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)`.
- HTTP API, same origin as the page. The device is a query parameter because Z2M friendly names may contain `/`:
  - `GET /api/devices` → `[{"name": str}]`, the devices whose `definition.model == "LumaryBrainRevA"`
  - `GET /api/slots?device=X` → 10 × `{"slot", "occupied", "name"}`, built from ten `slot_get_name` calls in order
  - `GET /api/slot?device=X&slot=N` → `{"slot", "occupied", "recipe": int[27]}`
  - `PUT /api/slot?device=X&slot=N` with body `{"name", "recipe"}` → `slot_save`, `slot_name`, then a `slot_get_name` read-back, returning that report
  - `DELETE /api/slot?device=X&slot=N` → `slot_clear`, then a read-back
  - Errors are JSON `{"error": str}`: 400 for bad input, 404 for an unknown device, 504 for `the light did not answer within 5 s`, and 502 when the broker is unreachable
- Pure functions (tested):
  - `validate_push(body) -> (name, recipe)` raises `ValueError`
  - `match_report(payload: dict, key: str, seq: int, slot: int) -> dict | None`
  - `next_seq() -> int`, cycling 1..255

- [ ] **Step 1: Write the failing tests:**
  - `test_match_report_requires_seq_and_slot`: a payload carrying `slot_name_report` with seq 4 → `None` for seq 5; a match for seq 4 / slot 3; `None` when the key is absent (Review Focus 1)
  - `test_validate_push`: rejects a 13-char name, a non-ASCII name, 26 bytes, a byte value of 300; accepts `''` and 27 bytes
  - `test_seq_wraps_and_skips_zero`
  - `test_timeout_is_504`: with a fake transport that never answers, `GET /api/slots` returns 504 and `{"error": "...did not answer..."}` (Review Focus 5). Make the timeout injectable so the test runs in milliseconds.
- [ ] **Step 2:** `python3 -m unittest discover scripts/test`; expect FAIL.
- [ ] **Step 3:** Implement. Use one MQTT client, subscribed to `<base>/bridge/devices` and `<base>/+`. A request lock serializes calls to the light. Wait on a `threading.Condition` for `match_report`. Static files come from `tools/designer` exactly as `serve-designer.py` did. Never echo the configuration in a response or a log line.
- [ ] **Step 4:** Run the tests; expect PASS.
- [ ] **Step 5:** `git rm scripts/serve-designer.py`. Update `tools/designer/README.md` (serve command, env vars, `pip install paho-mqtt`, the "Not built yet" section) and the top-level README's designer paragraph.
- [ ] **Step 6:** Commit: `feat(designer): local helper -- serves the page, proxies push/list/open/delete`.

---

### Task 7: Designer -- device picker, slot browser, push, open, delete

**Files:** Modify `tools/designer/index.html`.

**Interfaces:** consumes Task 6's HTTP API.

- [ ] **Step 1:** On load, call `GET /api/devices`.
  - If the fetch fails or returns 404, keep the current "Not connected" note and ten `— not read —` slots. This is unchanged behaviour.
  - Otherwise show a `<select>` of devices. Choosing one calls `GET /api/slots`, and the slots render as empty, "(unnamed)" (occupied with name `''`), or the name.
- [ ] **Step 2:** Each occupied slot gets **Open**, which calls `GET /api/slot`, `decode()`s the result into `recipe`, and sets the name field. Each also gets **Delete**, which asks `confirm()` and then sends `DELETE`. A **Push to slot** control takes a slot number, asks `confirm()` when the target is occupied, sends `PUT` with `{name, recipe: Array.from(encode(recipe))}`, then re-renders that slot from the response.
- [ ] **Step 3:** Any error response shows its `error` text in `#slotnote`. A slot whose read failed goes back to `unknown`, never `empty` (Review Focus 5).
- [ ] **Step 4:** Verify by hand against the bench light (Task 8), plus `node tools/designer/test/render.test.mjs` still passing. Run `python3 scripts/build-designer-single.py`, confirm it still builds, and check the standalone copy shows "Not connected".
- [ ] **Step 5:** Commit: `feat(designer): slot browser, push, open and delete`.

---

### Task 8: Bench verification and release

**Files:**
- Modify: `src/version.h` → **2.2.0**, plus the OTA file version per `references/ota-deploy.md` in the lumary-zigbee-build skill
- Create: `docs/superpowers/plans/2026-11-xx-custom-slots-bench.md` (results)

- [ ] **Step 1:** Flash the bench rev B board over USB. Deploy the converter to Z2M **(Chad confirms the restart)**. Start the helper on the server with `--host 0.0.0.0`, then open it from Chad's PC.
- [ ] **Step 2:** Check, and record pass/fail for each:
  - [ ] the six built-ins look as they did after Task 2
  - [ ] the slot list on a fresh board reads ten × empty
  - [ ] push **Night Service** to slot 1 → it lists as "Night Servic" (12-char cap), and `custom_1` in HA runs it
  - [ ] select `custom_2` (empty) in HA → the ring is unchanged, and HA shows the real effect after the read-back
  - [ ] overwrite slot 1 while it runs → the ring changes without reselecting
  - [ ] delete slot 1 while it runs → the ring falls back to Warm Gradient, and HA follows after a refresh
  - [ ] power-cycle with `custom_1` active → it comes back on `custom_1` with its slots intact
  - [ ] Open slot 1 in the designer → the editor shows the pushed recipe byte for byte (compare the exported JSON)
  - [ ] unplug the light, then list → a 504 message, and the slots stay `— not read —`
  - [ ] OTA 2.1.2 → 2.2.0 on the bench board keeps any existing custom slots (push one, OTA, list again)
- [ ] **Step 3:** Commit the version bump and results: `release: 2.2.0 -- custom effect slots`. Push the branch and open a PR to `main` **(Chad's call)**. OTA to the installed lights is a separate decision.

---

## Calls made in this plan (not in the spec -- check these)

- **Built-ins come from flash, not NVS.** The per-scene NVS params existed for Tier 0 editing, which the spec dropped. They are retired; `active_scene` stays.
- **A sequence byte on reads.** Z2M republishes cached state, so without an echoed `seq` a stale report can answer a new request.
- **Custom selection reads back instead of assuming.** This avoids HA showing `custom_N` for an empty slot.
- **The device picker in the designer.** There are eight-plus Lumary lights, so the helper lists them from Z2M rather than taking one device as a flag.
- **The helper runs on the Karen server and binds `127.0.0.1` by default.** `--host 0.0.0.0` exposes it to the LAN with no auth, so anyone on the network could rewrite a light's slots.
- **`identifySlot(n)` is skipped.** The spec marks it optional (§4); Open + push covers the need.
- **Wall-switch stepping still cycles built-ins only.** The HA automation does `(n ± 1) mod EFFECT_COUNT`; including occupied custom slots is a follow-up.
