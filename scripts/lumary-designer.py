#!/usr/bin/env python3
"""Serve the Lumary Ring Designer and proxy custom-slot commands over Z2M MQTT."""

import argparse
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import pathlib
import sys
import threading
import time
import urllib.parse

RECIPE_LEN = 27
SLOT_MIN = 1
SLOT_MAX = 10
LUMARY_MODEL = "LumaryBrainRevA"
DEFAULT_STATIC_DIR = pathlib.Path(__file__).resolve().parent.parent / "tools" / "designer"


class DeviceNotFoundError(Exception):
    pass


class BrokerError(Exception):
    pass


class LightTimeoutError(Exception):
    pass


class WriteNotAppliedError(Exception):
    pass


def validate_push(body: dict) -> tuple[str, list[int]]:
    if not isinstance(body, dict):
        raise ValueError("request body must be a JSON object")
    name = body.get("name", "")
    if not isinstance(name, str) or len(name) > 12:
        raise ValueError("slot name must be a string of at most 12 ASCII characters")
    if any(ord(ch) < 0x20 or ord(ch) > 0x7E for ch in name):
        raise ValueError("slot name must contain printable ASCII characters only")
    recipe = body.get("recipe")
    if not isinstance(recipe, list) or len(recipe) != RECIPE_LEN:
        raise ValueError(f"recipe must be a list of {RECIPE_LEN} bytes")
    for b in recipe:
        if type(b) is not int or b < 0 or b > 255:
            raise ValueError("every recipe byte must be an integer 0..255")
    return name, recipe


def match_report(payload: dict, key: str, seq: int, slot: int) -> dict | None:
    if not isinstance(payload, dict):
        return None
    rep = payload.get(key)
    if not isinstance(rep, dict):
        return None
    if rep.get("seq") == seq and rep.get("slot") == slot:
        return rep
    return None


def filter_lumary_devices(bridge_devices: list) -> list[dict]:
    names = []
    for dev in bridge_devices or []:
        if not isinstance(dev, dict):
            continue
        defn = dev.get("definition")
        if isinstance(defn, dict) and defn.get("model") == LUMARY_MODEL:
            fname = dev.get("friendly_name")
            if isinstance(fname, str) and fname:
                names.append(fname)
    return [{"name": n} for n in sorted(set(names))]


class SeqCounter:
    def __init__(self):
        self._lock = threading.Lock()
        self._val = 0

    def next(self) -> int:
        with self._lock:
            self._val = (self._val % 255) + 1
            return self._val


class MqttTransport:
    def __init__(self, host: str, port: int, user: str, password: str, base_topic: str):
        import paho.mqtt.client as mqtt

        self._base = base_topic.rstrip("/")
        self._devices: list[dict] = []
        self._devices_lock = threading.Lock()
        self._connected = False
        self._connected_ev = threading.Event()
        self._on_message = None

        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
        if user:
            client.username_pw_set(user, password)
        client.on_connect = self._handle_connect
        client.on_disconnect = self._handle_disconnect
        client.on_message = self._handle_message
        self._client = client
        try:
            client.connect_async(host, port, keepalive=60)
            client.loop_start()
            self._connected_ev.wait(timeout=3.0)
        except Exception:
            self._connected = False

    def set_message_callback(self, cb):
        self._on_message = cb

    def _handle_connect(self, client, userdata, flags, reason_code, properties=None):
        self._connected = not getattr(reason_code, "is_failure", False)
        if self._connected:
            client.subscribe(f"{self._base}/bridge/devices")
            client.subscribe(f"{self._base}/#")
        self._connected_ev.set()

    def _handle_disconnect(self, client, userdata, disconnect_flags, reason_code, properties=None):
        self._connected = False

    def _handle_message(self, client, userdata, msg):
        topic = msg.topic
        if topic == f"{self._base}/bridge/devices":
            try:
                data = json.loads(msg.payload.decode("utf-8"))
            except Exception:
                return
            filtered = filter_lumary_devices(data)
            with self._devices_lock:
                self._devices = filtered
            return

        prefix = self._base + "/"
        if not topic.startswith(prefix):
            return
        rel = topic[len(prefix):]
        if rel.startswith("bridge/") or rel.endswith(("/set", "/get", "/availability")):
            return
        if self._on_message is None:
            return
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
        except Exception:
            return
        if isinstance(payload, dict):
            self._on_message(rel, payload)

    def get_devices(self) -> list[dict]:
        if not self._connected:
            raise ConnectionError("MQTT broker not connected")
        with self._devices_lock:
            return list(self._devices)

    def publish_set(self, device: str, payload: dict):
        if not self._connected:
            raise ConnectionError("MQTT broker not connected")
        info = self._client.publish(f"{self._base}/{device}/set", json.dumps(payload))
        if info.rc != 0:
            raise ConnectionError("MQTT publish failed")

    def close(self):
        try:
            self._client.loop_stop()
            self._client.disconnect()
        except Exception:
            pass


class LumaryBridge:
    def __init__(self, transport, timeout: float = 5.0):
        self.transport = transport
        self.timeout = timeout
        self._seq = SeqCounter()
        self._req_lock = threading.Lock()
        self._cond = threading.Condition()
        self._waiting = None
        self._result = None
        self.transport.set_message_callback(self._on_message)

    def _on_message(self, device: str, payload: dict):
        with self._cond:
            if self._waiting is None:
                return
            w_dev, key, seq, slot = self._waiting
            if device != w_dev:
                return
            rep = match_report(payload, key, seq, slot)
            if rep is not None:
                self._result = rep
                self._cond.notify_all()

    def list_devices(self) -> list[dict]:
        try:
            return self.transport.get_devices()
        except (ConnectionError, OSError):
            raise BrokerError("MQTT broker unavailable")

    def _require_device(self, device: str):
        if not any(d["name"] == device for d in self.list_devices()):
            raise DeviceNotFoundError(f"unknown Lumary device: {device}")

    def _request_report(self, device: str, payloads: list[dict], key: str, seq: int, slot: int) -> dict:
        with self._req_lock:
            with self._cond:
                self._waiting = (device, key, seq, slot)
                self._result = None
            try:
                for p in payloads:
                    try:
                        self.transport.publish_set(device, p)
                    except (ConnectionError, OSError):
                        raise BrokerError("MQTT broker unavailable")
                deadline = time.monotonic() + self.timeout
                with self._cond:
                    while self._result is None:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            break
                        self._cond.wait(timeout=remaining)
                    result = self._result
            finally:
                with self._cond:
                    self._waiting = None
            if result is None:
                raise LightTimeoutError(f"the light did not answer within {self.timeout:.1f}s")
            return result

    def _read_report(self, device: str, cmd_key: str, report_key: str, slot: int, attempts: int = 2) -> dict:
        for attempt in range(attempts):
            seq = self._seq.next()
            try:
                return self._request_report(
                    device,
                    [{cmd_key: {"slot": slot, "seq": seq}}],
                    report_key,
                    seq,
                    slot,
                )
            except LightTimeoutError:
                if attempt + 1 >= attempts:
                    raise

    def get_slots(self, device: str) -> list[dict]:
        self._require_device(device)
        out = []
        for slot in range(SLOT_MIN, SLOT_MAX + 1):
            if slot > SLOT_MIN:
                time.sleep(0.05)
            rep = self._read_report(device, "slot_get_name", "slot_name_report", slot)
            out.append({
                "slot": slot,
                "occupied": bool(rep.get("occupied")),
                "name": str(rep.get("name", "")),
            })
        return out

    def get_slot(self, device: str, slot: int) -> dict:
        self._require_device(device)
        rep = self._read_report(device, "slot_get", "slot_report", slot)
        return {
            "slot": slot,
            "occupied": bool(rep.get("occupied")),
            "recipe": list(rep.get("recipe") or []),
        }

    def put_slot(self, device: str, slot: int, body: dict) -> dict:
        name, recipe = validate_push(body)
        self._require_device(device)
        seq = self._seq.next()
        rep = self._request_report(
            device,
            [
                {"slot_save": {"slot": slot, "recipe": recipe}},
                {"slot_name": {"slot": slot, "name": name}},
                {"slot_get_name": {"slot": slot, "seq": seq}},
            ],
            "slot_name_report",
            seq,
            slot,
        )
        # The name report says nothing about the recipe: a lost save would leave
        # the old effect in place under the new name.
        if rep.get("name") != name or self.get_slot(device, slot)["recipe"] != recipe:
            raise WriteNotAppliedError(f"the light did not save custom_{slot} correctly; push it again")
        return {
            "slot": slot,
            "occupied": bool(rep.get("occupied")),
            "name": str(rep.get("name", "")),
        }

    def delete_slot(self, device: str, slot: int) -> dict:
        self._require_device(device)
        seq = self._seq.next()
        rep = self._request_report(
            device,
            [
                {"slot_clear": {"slot": slot}},
                {"slot_get_name": {"slot": slot, "seq": seq}},
            ],
            "slot_name_report",
            seq,
            slot,
        )
        if rep.get("occupied"):
            raise WriteNotAppliedError(f"the light did not delete custom_{slot}; try again")
        return {
            "slot": slot,
            "occupied": bool(rep.get("occupied")),
            "name": str(rep.get("name", "")),
        }


def _parse_device(qs: dict) -> str:
    vals = qs.get("device")
    if not vals or not vals[0]:
        raise ValueError("missing device parameter")
    return vals[0]


def _parse_slot(qs: dict) -> int:
    vals = qs.get("slot")
    if not vals or not vals[0]:
        raise ValueError("missing slot parameter")
    try:
        slot = int(vals[0])
    except ValueError:
        raise ValueError("slot must be an integer 1..10")
    if slot < SLOT_MIN or slot > SLOT_MAX:
        raise ValueError("slot must be between 1 and 10")
    return slot


def make_server(host: str, port: int, bridge: LumaryBridge, static_dir: pathlib.Path | str | None = None):
    root = str(pathlib.Path(static_dir) if static_dir is not None else DEFAULT_STATIC_DIR)

    class Handler(SimpleHTTPRequestHandler):
        extensions_map = {
            **SimpleHTTPRequestHandler.extensions_map,
            ".mjs": "application/javascript; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
        }

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=root, **kwargs)

        def log_message(self, fmt, *args):
            pass

        def _send_json(self, status: int, data):
            raw = json.dumps(data).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _dispatch_api(self, fn):
            try:
                self._send_json(HTTPStatus.OK, fn())
            except (ValueError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except DeviceNotFoundError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except (BrokerError, WriteNotAppliedError) as exc:
                self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(exc)})
            except LightTimeoutError as exc:
                self._send_json(HTTPStatus.GATEWAY_TIMEOUT, {"error": str(exc)})

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path == "/api/devices":
                return self._dispatch_api(bridge.list_devices)
            if parsed.path == "/api/slots":
                return self._dispatch_api(lambda: bridge.get_slots(_parse_device(qs)))
            if parsed.path == "/api/slot":
                return self._dispatch_api(lambda: bridge.get_slot(_parse_device(qs), _parse_slot(qs)))
            if parsed.path.startswith("/api/"):
                return self._send_json(HTTPStatus.NOT_FOUND, {"error": "unknown API route"})
            super().do_GET()

        def do_PUT(self):
            parsed = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path != "/api/slot":
                return self._send_json(HTTPStatus.NOT_FOUND, {"error": "unknown API route"})

            def handle():
                length = int(self.headers.get("Content-Length", "0"))
                if length > 65536:
                    raise ValueError("request body too large")
                raw = self.rfile.read(length) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8"))
                return bridge.put_slot(_parse_device(qs), _parse_slot(qs), body)

            self._dispatch_api(handle)

        def do_DELETE(self):
            parsed = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path != "/api/slot":
                return self._send_json(HTTPStatus.NOT_FOUND, {"error": "unknown API route"})
            self._dispatch_api(lambda: bridge.delete_slot(_parse_device(qs), _parse_slot(qs)))

    return ThreadingHTTPServer((host, port), Handler)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Lumary Ring Designer HTTP+MQTT helper")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8730)
    parser.add_argument("--static-dir", default=str(DEFAULT_STATIC_DIR))
    parser.add_argument("--timeout", type=float, default=5.0)
    args = parser.parse_args(argv)

    mqtt_host = os.environ.get("LUMARY_MQTT_HOST", "")
    if not mqtt_host:
        print("LUMARY_MQTT_HOST is required", file=sys.stderr)
        return 2
    mqtt_port = int(os.environ.get("LUMARY_MQTT_PORT", "1883"))
    mqtt_user = os.environ.get("LUMARY_MQTT_USER", "")
    mqtt_pass = os.environ.get("LUMARY_MQTT_PASS", "")
    z2m_base = os.environ.get("LUMARY_Z2M_BASE", "zigbee2mqtt")

    transport = MqttTransport(mqtt_host, mqtt_port, mqtt_user, mqtt_pass, z2m_base)
    bridge = LumaryBridge(transport, timeout=args.timeout)
    server = make_server(args.host, args.port, bridge, static_dir=args.static_dir)
    print(f"Lumary Designer listening on http://{args.host}:{args.port} (Z2M base: {z2m_base})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        transport.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
