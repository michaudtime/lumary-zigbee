# Lumary Ring Designer — Home Assistant App (Add-on) Design

## Intent & Why
Host the Lumary Ring Designer (`tools/designer/`) and its MQTT proxy (`scripts/lumary-designer.py`) as a local Home Assistant App (Add-on) with Ingress so Chad can open it from the Home Assistant sidebar (desktop or Companion App), edit ring effects, and push/read/delete slots on any Lumary light directly — without running a separate server, managing MQTT passwords by hand, or exposing an unauthenticated port on the LAN.

## Goals
- **Sidebar integration:** Appears in the HA sidebar (`Lumary Designer`, `mdi:led-strip-variant`) via Supervisor Ingress, inheriting HA login and remote Companion App access.
- **Zero-config MQTT:** Uses HA Supervisor's `mqtt:need` service discovery (`bashio::services mqtt`) to obtain Mosquitto host/port/user/pass at container start, with optional Z2M base-topic config (default `zigbee2mqtt`).
- **Single codebase:** `scripts/lumary-designer.py` and `tools/designer/index.html` work identically inside the HA App (under `/api/hassio_ingress/<token>/`) and standalone (`python3 scripts/lumary-designer.py` on `127.0.0.1:8730`).
- **Complete the remaining custom-effects work:** Merge `main` (including the `2.1.3` identify-wrap fix) into `custom-light-effects`, build `scripts/lumary-designer.py` (Task 6) + `tools/designer/index.html` slot UI (Task 7), and package + deploy the local HA App to `/addons/lumary_designer/`.

## Non-Goals
- Publishing a public GitHub add-on repository (local `/addons/lumary_designer/` on HA OS is enough).
- Multi-light batch push or Lovelace card embedding (single light picker from Z2M; can be added later if wanted).
- Automatically deploying the new Z2M converter or pushing firmware `2.2.0` to ceiling lights without Chad's explicit go-ahead.

## Anti-Goals
- Never expose an unauthenticated LAN port (no `ports:` mapping in `config.yaml`; Ingress only).
- Never log or echo MQTT credentials in HTTP responses or add-on logs.
- Never require restarting Home Assistant Core to update the designer.

## Approaches Considered
- **Approach A — Local HA App (Add-on) with Ingress (`ha-addon/` → `/addons/lumary_designer/`):** *(Picked)* Native HA sidebar + Companion App support, automatic Ingress auth, auto-injected Mosquitto credentials, isolated from HA Core, reuses `lumary-designer.py` directly. Tradeoff: one-time Install/Start click in the HA UI.
- **Approach B — Custom Integration + `panel_custom` (`/config/custom_components/`):** No Docker build, reuses HA Core's MQTT client. Rejected because backend edits require restarting HA Core and serving static HTML with HA auth needs extra JS token glue.

## Design
1. **Branch sync:** Merge `origin/main` into `custom-light-effects` so the `2.1.3` identify-wrap fix is included before building `2.2.0`.
2. **Backend (`scripts/lumary-designer.py` + `scripts/test/test_lumary_designer.py`):**
   - Implements Task 6's HTTP API (`GET api/devices`, `GET api/slots?device=X`, `GET/PUT/DELETE api/slot?device=X&slot=N`) over `paho-mqtt` 2.x using `LUMARY_MQTT_*` and `LUMARY_Z2M_BASE` env vars.
   - Serves `tools/designer/` static files on the same origin; defaults to `127.0.0.1:8730` standalone (the add-on passes `--host 0.0.0.0 --port 8730` inside its private Ingress-only container).
3. **Frontend (`tools/designer/index.html`):**
   - Implements Task 7's device picker, 10-slot browser, Open, Delete, and Push controls.
   - Uses **relative** fetch paths (`api/devices`, `api/slots`, `api/slot`) so Ingress path prefixes work transparently without any server-side URL rewriting.
   - Keeps graceful "Not connected" fallback when opened standalone.
4. **HA App (`ha-addon/`):**
   - `config.yaml`: `slug: lumary_designer`, `ingress: true`, `ingress_port: 8730`, `panel_icon: mdi:led-strip-variant`, `panel_title: Lumary Designer`, `services: ["mqtt:need"]`, `options: { z2m_base_topic: "zigbee2mqtt" }`, `arch: [amd64, aarch64]`, no external `ports:`.
   - `Dockerfile`: based on HA's `ghcr.io/home-assistant/{arch}-base-python` (has `bashio` + Python 3), installs `paho-mqtt`, copies `scripts/lumary-designer.py` and `tools/designer/`.
   - `run.sh`: reads `z2m_base_topic` via `bashio::config` and MQTT creds via `bashio::services mqtt`, exports `LUMARY_MQTT_*`, and `exec`s `lumary-designer.py --host 0.0.0.0 --port 8730`.
   - Deploy helper: copies `ha-addon/` + `scripts/lumary-designer.py` + `tools/designer/` into `/addons/lumary_designer/` on the HA box over SSH.

## Left to the Builder
- Exact base image tag compatible with HA OS 2026.x (`BUILD_FROM` in `build.yaml` / `Dockerfile`).
- Packaging/sync step so `/addons/lumary_designer/` is self-contained for `docker build` without duplicating source files in git.
