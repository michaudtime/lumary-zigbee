import http.client
import importlib.util
import json
import pathlib
import threading
import unittest
import urllib.parse

SCRIPT_PATH = pathlib.Path(__file__).resolve().parent.parent / "lumary-designer.py"


def load_mod():
    spec = importlib.util.spec_from_file_location("lumary_designer", SCRIPT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FakeTransport:
    def __init__(self, devices=None, responder=None, connected=True):
        self.devices = devices or []
        self.responder = responder
        self.connected = connected
        self.published = []
        self._on_message = None

    def set_message_callback(self, cb):
        self._on_message = cb

    def get_devices(self):
        if not self.connected:
            raise ConnectionError("broker offline")
        return list(self.devices)

    def publish_set(self, device: str, payload: dict):
        if not self.connected:
            raise ConnectionError("broker offline")
        self.published.append((device, payload))
        if self.responder and self._on_message:
            reply = self.responder(device, payload)
            if reply is not None:
                threading.Thread(
                    target=self._on_message,
                    args=(device, reply),
                    daemon=True,
                ).start()


class TestPureHelpers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_mod()

    def test_match_report_requires_seq_and_slot(self):
        payload = {"slot_name_report": {"seq": 4, "slot": 3, "occupied": True, "name": "Night"}}
        self.assertIsNone(self.m.match_report(payload, "slot_name_report", seq=5, slot=3))
        self.assertIsNone(self.m.match_report(payload, "slot_name_report", seq=4, slot=2))
        self.assertIsNone(self.m.match_report({"other": 1}, "slot_name_report", seq=4, slot=3))
        self.assertEqual(
            self.m.match_report(payload, "slot_name_report", seq=4, slot=3),
            {"seq": 4, "slot": 3, "occupied": True, "name": "Night"},
        )

    def test_validate_push(self):
        good = [0] * 27
        self.assertEqual(self.m.validate_push({"name": "", "recipe": good}), ("", good))
        self.assertEqual(self.m.validate_push({"name": "Night Servic", "recipe": good}), ("Night Servic", good))
        for bad in [
            {"name": "1234567890123", "recipe": good},
            {"name": "caf\u00e9", "recipe": good},
            {"name": "bad\nname", "recipe": good},
            {"name": "ok", "recipe": [0] * 26},
            {"name": "ok", "recipe": [300] + [0] * 26},
            {"name": "ok", "recipe": [-1] + [0] * 26},
            {"name": "ok", "recipe": ["1"] + [0] * 26},
            {"name": "ok", "recipe": [True] + [0] * 26},
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    self.m.validate_push(bad)

    def test_seq_wraps_and_skips_zero(self):
        c = self.m.SeqCounter()
        seen = [c.next() for _ in range(256)]
        self.assertEqual(seen[0], 1)
        self.assertEqual(seen[254], 255)
        self.assertEqual(seen[255], 1)
        self.assertNotIn(0, seen)

    def test_filter_lumary_devices(self):
        raw = [
            {"friendly_name": "Kitchen/2", "definition": {"model": "LumaryBrainRevA"}},
            {"friendly_name": "Switch", "definition": {"model": "VZM31-SN"}},
            {"friendly_name": "Kitchen/1", "definition": {"model": "LumaryBrainRevA"}},
            {"friendly_name": "Coordinator", "definition": None},
        ]
        self.assertEqual(
            self.m.filter_lumary_devices(raw),
            [{"name": "Kitchen/1"}, {"name": "Kitchen/2"}],
        )


class TestHttpApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_mod()

    def _start_server(self, transport, timeout=0.05):
        bridge = self.m.LumaryBridge(transport, timeout=timeout)
        server = self.m.make_server("127.0.0.1", 0, bridge)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return server.server_address[1]

    def _req(self, port, method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        headers = {"Content-Type": "application/json"} if body is not None else {}
        conn.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        resp = conn.getresponse()
        raw = resp.read().decode()
        conn.close()
        return resp.status, json.loads(raw)

    def test_http_timeout_is_504_and_errors(self):
        transport = FakeTransport(devices=[{"name": "Kitchen/1"}])
        port = self._start_server(transport, timeout=0.05)

        st, data = self._req(port, "GET", "/api/devices")
        self.assertEqual(st, 200)
        self.assertEqual(data, [{"name": "Kitchen/1"}])

        q = urllib.parse.quote("Kitchen/1", safe="")
        st, data = self._req(port, "GET", f"/api/slots?device={q}")
        self.assertEqual(st, 504)
        self.assertIn("did not answer", data["error"])

        st, data = self._req(port, "GET", "/api/slots?device=Unknown")
        self.assertEqual(st, 404)

        st, data = self._req(port, "PUT", f"/api/slot?device={q}&slot=1", {"name": "ok", "recipe": [0] * 10})
        self.assertEqual(st, 400)

        transport.connected = False
        st, data = self._req(port, "GET", "/api/devices")
        self.assertEqual(st, 502)

    def test_http_put_get_delete_roundtrip(self):
        stored = {}

        def responder(device, payload):
            if "slot_save" in payload:
                s = payload["slot_save"]["slot"]
                stored[s] = {"occupied": True, "recipe": payload["slot_save"]["recipe"], "name": stored.get(s, {}).get("name", "")}
                return None
            if "slot_name" in payload:
                s = payload["slot_name"]["slot"]
                stored[s]["name"] = payload["slot_name"]["name"]
                return None
            if "slot_clear" in payload:
                stored.pop(payload["slot_clear"]["slot"], None)
                return None
            if "slot_get_name" in payload:
                req = payload["slot_get_name"]
                entry = stored.get(req["slot"])
                return {
                    "slot_name_report": {
                        "seq": req["seq"],
                        "slot": req["slot"],
                        "occupied": entry is not None,
                        "name": entry["name"] if entry else "",
                    }
                }
            if "slot_get" in payload:
                req = payload["slot_get"]
                entry = stored.get(req["slot"])
                return {
                    "slot_report": {
                        "seq": req["seq"],
                        "slot": req["slot"],
                        "occupied": entry is not None,
                        "recipe": entry["recipe"] if entry else [],
                    }
                }
            return None

        transport = FakeTransport(devices=[{"name": "Loft"}], responder=responder)
        port = self._start_server(transport, timeout=0.5)
        recipe = list(range(27))

        st, data = self._req(port, "PUT", "/api/slot?device=Loft&slot=2", {"name": "Night", "recipe": recipe})
        self.assertEqual(st, 200)
        self.assertEqual(data, {"slot": 2, "occupied": True, "name": "Night"})

        st, data = self._req(port, "GET", "/api/slot?device=Loft&slot=2")
        self.assertEqual(st, 200)
        self.assertEqual(data, {"slot": 2, "occupied": True, "recipe": recipe})

        st, data = self._req(port, "DELETE", "/api/slot?device=Loft&slot=2")
        self.assertEqual(st, 200)
        self.assertEqual(data, {"slot": 2, "occupied": False, "name": ""})

    def _lossy_light(self, lost_key):
        """A light holding an old effect in slot 2 that never receives `lost_key`."""
        slot = {"occupied": True, "name": "Old", "recipe": [1] * 27}

        def responder(device, payload):
            if lost_key in payload:
                return None
            if "slot_save" in payload:
                slot["recipe"] = payload["slot_save"]["recipe"]
            if "slot_name" in payload:
                slot["name"] = payload["slot_name"]["name"]
            for cmd, report in (("slot_get_name", "slot_name_report"), ("slot_get", "slot_report")):
                if cmd in payload:
                    return {report: {**payload[cmd], **slot}}
            return None

        return self._start_server(FakeTransport(devices=[{"name": "Loft"}], responder=responder), timeout=0.5)

    def test_push_is_an_error_when_the_light_missed_a_write(self):
        for lost in ("slot_save", "slot_name"):
            with self.subTest(lost=lost):
                port = self._lossy_light(lost)
                st, data = self._req(port, "PUT", "/api/slot?device=Loft&slot=2", {"name": "New", "recipe": [9] * 27})
                self.assertEqual(st, 502)
                self.assertIn("did not save", data["error"])

    def test_delete_is_an_error_when_the_slot_is_still_occupied(self):
        port = self._lossy_light("slot_clear")
        st, data = self._req(port, "DELETE", "/api/slot?device=Loft&slot=2")
        self.assertEqual(st, 502)
        self.assertIn("did not delete", data["error"])

    def test_get_slots_retries_single_dropped_packet(self):
        dropped = {"slot9": False}

        def responder(device, payload):
            req = payload.get("slot_get_name")
            if not req:
                return None
            if req["slot"] == 9 and not dropped["slot9"]:
                dropped["slot9"] = True
                return None
            return {
                "slot_name_report": {
                    "seq": req["seq"],
                    "slot": req["slot"],
                    "occupied": req["slot"] == 1,
                    "name": "Night" if req["slot"] == 1 else "",
                }
            }

        transport = FakeTransport(devices=[{"name": "Loft"}], responder=responder)
        port = self._start_server(transport, timeout=0.05)
        st, data = self._req(port, "GET", "/api/slots?device=Loft")
        self.assertEqual(st, 200)
        self.assertEqual(len(data), 10)
        self.assertTrue(dropped["slot9"])
        self.assertEqual(data[0], {"slot": 1, "occupied": True, "name": "Night"})


if __name__ == "__main__":
    unittest.main()
