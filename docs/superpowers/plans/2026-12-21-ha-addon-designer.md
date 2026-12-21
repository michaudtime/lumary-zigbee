# Lumary Ring Designer HA App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the Lumary Ring Designer backend + UI on `custom-light-effects` and package/deploy it as a local Home Assistant App (Add-on) with Supervisor Ingress.

**Architecture:** A single stdlib-HTTP + `paho-mqtt` 2.x Python server (`scripts/lumary-designer.py`) serves `tools/designer/` and proxies `GET /api/devices`, `GET /api/slots`, and `GET/PUT/DELETE /api/slot` to Zigbee2MQTT. The frontend uses relative `api/...` URLs so it runs identically standalone (`127.0.0.1:8730`) and behind Home Assistant Ingress (`/api/hassio_ingress/<token>/`). A thin local HA App (`ha-addon/`) fetches Mosquitto credentials via `bashio::services mqtt` and runs the server with no exposed LAN ports.

**Tech Stack:** Python 3, `paho-mqtt` 2.x, vanilla ES-module HTML/JS (`tools/designer/`), Node.js (`node --test`), Home Assistant Supervisor Add-on (`ghcr.io/home-assistant/{arch}-base-python`, `bashio`).

**Spec:** `docs/superpowers/specs/2026-12-21-ha-addon-designer-design.md` (and Tasks 6–7 of `docs/superpowers/plans/2026-11-27-custom-effect-slots.md`)

## Global Constraints

- Work on `custom-light-effects` branch in `/home/hermes/coding/lumary-zigbee`; merge `origin/main` first so the `2.1.3` identify-wrap fix is present.
- Never expose an unauthenticated LAN port in `ha-addon/config.yaml` (Ingress only; no `ports:` key).
- Never log or echo MQTT credentials (`LUMARY_MQTT_USER`, `LUMARY_MQTT_PASS`) in HTTP responses, error strings, or logs.
- All browser `fetch()` calls in `tools/designer/index.html` must use relative paths (`api/...`), never leading `/api/...`, so HA Ingress path prefixes work.
- Deploying the updated Z2M converter (`dc7b657`) and firmware `2.2.0` OTA are out of scope for this plan and require separate user confirmation.

## Review Focus

- **Stale Z2M cached state on reads:** Z2M republishes retained/cached state; `match_report` must require exact `seq` AND `slot` match, and `next_seq()` must cycle `1..255` skipping `0` (pinned in Task 2).
- **Invalid recipe or slot name pushed via HTTP:** `validate_push` must reject names > 12 chars, non-printable/non-ASCII chars, recipes != 27 bytes, or out-of-range/non-int bytes with HTTP 400 (pinned in Task 2).
- **Unreachable light or broker:** A light that does not reply within the timeout must return HTTP 504 with `{"error": "the light did not answer within ..."}` and leave UI slots as `unknown`, never `empty`; an unreachable broker returns HTTP 502 without leaking credentials (pinned in Tasks 2 & 3).
- **Device friendly names containing `/`:** Query parameter `?device=<encoded>` must be URL-decoded and validated against known `LumaryBrainRevA` devices, returning 404 for unknown devices (pinned in Task 2).
- **Offline / standalone designer opening:** Opening `tools/designer/index.html` without the backend (or built via `build-designer-single.py`) must gracefully show "Not connected" and ten `— not read —` slots without throwing (pinned in Task 3).

---

### Task 1: Sync `custom-light-effects` with `origin/main` and commit design docs

**Files:**
- Modify: `custom-light-effects` branch history (merge `origin/main`)
- Commit: `docs/superpowers/specs/2026-12-21-ha-addon-designer-design.md`, `docs/superpowers/plans/2026-12-21-ha-addon-designer.md`

**Interfaces:**
- Produces: `custom-light-effects` up to date with `origin/main` (including `655ccbb` `2.1.3` identify fix).

- [ ] **Step 1: Merge `origin/main` into `custom-light-effects`**

Run: `cd /home/hermes/coding/lumary-zigbee && git fetch origin && git merge origin/main --no-edit`
Expected: Clean merge (resolve `src/version.h` / `test/test_version/test_main.cpp` if conflicted by keeping `2.1.3` until `2.2.0` release).

- [ ] **Step 2: Run existing JS tests to verify clean baseline**

Run: `cd /home/hermes/coding/lumary-zigbee && node tools/designer/test/render.test.mjs && node z2m/test/converter.test.mjs`
Expected: All tests PASS.

- [ ] **Step 3: Commit the spec and plan**

```bash
git add docs/superpowers/specs/2026-12-21-ha-addon-designer-design.md docs/superpowers/plans/2026-12-21-ha-addon-designer.md
git commit -m "docs: HA App designer spec and implementation plan"
```

---

### Task 2: Backend helper (`scripts/lumary-designer.py` + unit tests)

**Files:**
- Create: `scripts/lumary-designer.py`
- Create: `scripts/test/test_lumary_designer.py`
- Delete: `scripts/serve-designer.py`
- Modify: `tools/designer/README.md`

**Interfaces:**
- Consumes: Z2M converter MQTT API from `z2m/lumary-brain-revA.js` (`slot_save`, `slot_name`, `slot_get`, `slot_get_name`, `slot_clear` on `<base>/<device>/set`; `slot_report`, `slot_name_report` on `<base>/<device>`; device list on `<base>/bridge/devices`).
- Produces:
  - CLI: `python3 scripts/lumary-designer.py [--host 127.0.0.1] [--port 8730] [--static-dir tools/designer]`
  - Env vars: `LUMARY_MQTT_HOST` (required unless `--no-mqtt`? No, fail cleanly on API calls with 502 if unreachable; require host at startup), `LUMARY_MQTT_PORT` (default `1883`), `LUMARY_MQTT_USER`, `LUMARY_MQTT_PASS`, `LUMARY_Z2M_BASE` (default `zigbee2mqtt`).
  - Pure functions in `scripts/lumary-designer.py` (importable via `importlib` or `lumary_designer`):
    - `validate_push(body: dict) -> tuple[str, list[int]]` (raises `ValueError`)
    - `match_report(payload: dict, key: str, seq: int, slot: int) -> dict | None`
    - `filter_lumary_devices(bridge_devices: list[dict]) -> list[dict]` (`[{"name": str}]` for `definition.model == "LumaryBrainRevA"`)
    - `SeqCounter.next() -> int` (cycles `1..255`, skipping `0`)
  - HTTP endpoints (same origin as static files):
    - `GET /api/devices` → `200 [{"name": str}]`
    - `GET /api/slots?device=X` → `200 [{"slot": 1..10, "occupied": bool, "name": str}, ...]`
    - `GET /api/slot?device=X&slot=N` → `200 {"slot": N, "occupied": bool, "recipe": list[int]}`
    - `PUT /api/slot?device=X&slot=N` body `{"name": str, "recipe": int[27]}` → `slot_save`, `slot_name`, `slot_get_name` read-back → `200 {"slot": N, "occupied": bool, "name": str}`
    - `DELETE /api/slot?device=X&slot=N` → `slot_clear`, `slot_get_name` read-back → `200 {"slot": N, "occupied": bool, "name": str}`
    - Errors: `{"error": str}` with `400` bad input, `404` unknown device, `502` broker unreachable, `504` light timeout.

- [ ] **Step 1: Write failing unit tests in `scripts/test/test_lumary_designer.py`**

Tests to include (stdlib `unittest`):
- `test_match_report_requires_seq_and_slot`: checks wrong seq → `None`, wrong slot → `None`, missing key → `None`, exact match → report dict.
- `test_validate_push`: rejects 13-char name, non-ASCII/control char name, 26-byte recipe, byte=300, non-int byte, bool byte; accepts `""` + 27 valid bytes.
- `test_seq_wraps_and_skips_zero`: 255 wraps to 1, never 0.
- `test_filter_lumary_devices`: keeps only `definition.model == "LumaryBrainRevA"`, sorted by `friendly_name`, handles names containing `/`.
- `test_http_timeout_is_504_and_no_creds_leaked`: spins up the HTTP handler with a fake silent transport (`timeout=0.05s`) and verifies `GET /api/slots?device=Kitchen%2F1` returns `504` with `"did not answer"`, unknown device returns `404`, and `PUT` with bad recipe returns `400`.
- `test_http_put_and_delete_roundtrip`: fake transport responds to `slot_get_name` after `slot_save`/`slot_name` and `slot_clear`, verifying exact MQTT payloads and `200` JSON responses.

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/hermes/coding/lumary-zigbee && python3 -m unittest discover -s scripts/test -v`
Expected: FAIL (`FileNotFoundError` / module not found).

- [ ] **Step 3: Implement `scripts/lumary-designer.py`**

Single MQTT client (`paho.mqtt.client.Client(mqtt.CallbackAPIVersion.VERSION2)`), subscribed to `<base>/bridge/devices` and `<base>/+`, request `threading.Lock` + `threading.Condition` waiting on `match_report`, `ThreadingHTTPServer` serving `--static-dir` and `/api/*`. Keep `paho.mqtt` import lazy inside `MqttTransport` so unit tests run cleanly even without `paho-mqtt` installed on the test host.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `cd /home/hermes/coding/lumary-zigbee && python3 -m unittest discover -s scripts/test -v`
Expected: All tests PASS.

- [ ] **Step 5: Remove `scripts/serve-designer.py` and update `tools/designer/README.md`**

Delete `scripts/serve-designer.py` (`git rm`) and update `tools/designer/README.md` with the new `lumary-designer.py` usage and HA App note.

- [ ] **Step 6: Commit**

```bash
git add scripts/lumary-designer.py scripts/test/test_lumary_designer.py tools/designer/README.md
git rm scripts/serve-designer.py
git commit -m "feat(designer): HTTP+MQTT helper for Lumary custom slots"
```

---

### Task 3: Designer frontend (`tools/designer/index.html`)

**Files:**
- Modify: `tools/designer/index.html`

**Interfaces:**
- Consumes: Task 2's HTTP API via **relative** paths (`api/devices`, `api/slots?device=...`, `api/slot?device=...&slot=...`).
- Produces: Working device picker, 10-slot browser, Open, Delete, and Push controls in the "On the light" panel, plus graceful offline fallback.

- [ ] **Step 1: Add device picker, Push control, and slot action buttons to `tools/designer/index.html`**

- Add `<select id="device">` + refresh button + Push-to-slot row (`<select id="push-slot">` 1..10 + `<button id="push">Push to slot</button>`) inside `<section class="slots">`, hidden until `GET api/devices` succeeds.
- On load, call `fetch('api/devices')`: on error/non-OK, keep "Not connected" note and ten `— not read —` slots.
- On device select (and initial auto-select of first device), call `fetch('api/slots?device=' + encodeURIComponent(dev))` and render each slot as `empty`, `(unnamed)` (occupied with `name === ''`), or `name` (HTML-escaped via `textContent`!).
- Occupied slots get **Open** (`GET api/slot` → `decode(Uint8Array.from(data.recipe))` → update `recipe`, `#name`, `buildPanel()`) and **Delete** (`confirm()` → `DELETE api/slot` → update slot from response).
- **Push to slot** validates `validate(recipe)`, asks `confirm()` if target slot is occupied, sends `PUT api/slot` with `{name, recipe: Array.from(encode(recipe))}`, and updates that slot from the response.
- Any failed API call shows its `error` text in `#slotnote` and resets unread slots to `unknown` (`— not read —`), never `empty`.

- [ ] **Step 2: Verify existing designer tests and single-file build**

Run: `cd /home/hermes/coding/lumary-zigbee && node tools/designer/test/render.test.mjs && python3 scripts/build-designer-single.py`
Expected: All render tests PASS and single-file HTML builds cleanly.

- [ ] **Step 3: Commit**

```bash
git add tools/designer/index.html
git commit -m "feat(designer): device picker, slot browser, push/open/delete"
```

---

### Task 4: Home Assistant Local App packaging & deployment (`ha-addon/`)

**Files:**
- Create: `ha-addon/config.yaml`
- Create: `ha-addon/build.yaml`
- Create: `ha-addon/Dockerfile`
- Create: `ha-addon/run.sh`
- Create: `scripts/deploy-ha-addon.sh`

**Interfaces:**
- Consumes: `scripts/lumary-designer.py` and `tools/designer/`.
- Produces: Self-contained local HA App deployed to `/addons/lumary_designer/` on `192.168.1.101`, ready for Install/Start in HA Settings → Apps.

- [ ] **Step 1: Create `ha-addon/config.yaml`, `ha-addon/build.yaml`, `ha-addon/Dockerfile`, `ha-addon/run.sh`**

- `config.yaml`: `name: Lumary Ring Designer`, `version: "0.1.0"`, `slug: lumary_designer`, `description: "Design and push custom accent-ring effects to Lumary Zigbee lights"`, `arch: [amd64, aarch64]`, `ingress: true`, `ingress_port: 8730`, `panel_icon: mdi:led-strip-variant`, `panel_title: Lumary Designer`, `init: false`, `services: ["mqtt:need"]`, `options: {z2m_base_topic: "zigbee2mqtt"}`, `schema: {z2m_base_topic: str}`.
- `build.yaml`: maps `amd64` / `aarch64` to `ghcr.io/home-assistant/{arch}-base-python:3.12-alpine3.20`.
- `Dockerfile`: `ARG BUILD_FROM`, `FROM $BUILD_FROM`, `pip install --no-cache-dir paho-mqtt`, copies `lumary-designer.py`, `designer/`, and `run.sh` (`chmod +x /run.sh`), `CMD ["/run.sh"]`.
- `run.sh`: `#!/usr/bin/with-contenv bashio`, checks `bashio::services.available mqtt`, exports `LUMARY_MQTT_HOST/PORT/USER/PASS` via `bashio::services mqtt ...` and `LUMARY_Z2M_BASE` via `bashio::config 'z2m_base_topic'`, then `exec python3 /app/lumary-designer.py --host 0.0.0.0 --port 8730 --static-dir /app/designer`.

- [ ] **Step 2: Create `scripts/deploy-ha-addon.sh` and validate syntax**

- Stages `ha-addon/*`, `scripts/lumary-designer.py`, and `tools/designer/` (excluding `test/` and `golden-vectors.json`? Keep it clean: exclude `test/`), streams a tar archive over SSH (`id_ha_config`) into `/addons/lumary_designer/` on `192.168.1.101` via `sudo`.
- Validate `ha-addon/config.yaml` and `ha-addon/build.yaml` with `python3 -c "import yaml; ..."` and `bash -n ha-addon/run.sh scripts/deploy-ha-addon.sh`.

- [ ] **Step 3: Commit HA App files**

```bash
git add ha-addon/ scripts/deploy-ha-addon.sh
git commit -m "feat(ha-addon): package Lumary Ring Designer as local HA App with Ingress"
```

- [ ] **Step 4: Deploy to `/addons/lumary_designer/` on HA box and verify layout**

Run: `bash scripts/deploy-ha-addon.sh`
Verify remote `/addons/lumary_designer/` contains `config.yaml`, `build.yaml`, `Dockerfile`, `run.sh`, `lumary-designer.py`, and `designer/index.html`.
