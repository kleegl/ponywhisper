"""Protocol tests; no model, NumPy, CUDA, or downloaded audio is required."""
import json
import threading
import unittest
from http.client import HTTPConnection
from http.server import HTTPServer
from types import SimpleNamespace

from server import handler_for


class FakeAudio:
    def astype(self, _dtype):
        return self

    def __truediv__(self, _value):
        return self


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.calls = []

        def transcribe(audio, **kwargs):
            self.calls.append(kwargs)
            return iter([SimpleNamespace(text=" Привет ")]), None

        numpy = SimpleNamespace(frombuffer=lambda *_args, **_kwargs: FakeAudio(), float32=object())
        self.server = HTTPServer(("127.0.0.1", 0), handler_for(SimpleNamespace(transcribe=transcribe), "small", numpy))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, method, path, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=2)
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def test_health_and_transcription(self):
        self.assertEqual(self.request("GET", "/health"), (200, {"status": "ready", "model": "small"}))
        self.assertEqual(self.request("POST", "/transcribe?language=ru", b"\x00\x01" * 4000,
                                      {"Content-Type": "application/octet-stream"}), (200, {"text": "Привет"}))
        self.assertEqual(self.calls[0]["language"], "ru")
        self.assertTrue(self.calls[0]["vad_filter"])

    def test_rejects_browser_origins_and_rebinding(self):
        self.assertEqual(self.request("GET", "/health", headers={"Origin": "https://example.com"})[0], 403)
        self.assertEqual(self.request("GET", "/health", headers={"Host": "evil.example"})[0], 403)

    def test_rejects_invalid_input_without_inference(self):
        self.assertEqual(self.request("POST", "/transcribe?language=ru", b"xx")[0], 415)
        headers = {"Content-Type": "application/octet-stream"}
        self.assertEqual(self.request("POST", "/transcribe?language=ru", b"x", headers)[0], 413)
        # Reject the declared size before reading a potentially enormous body.
        self.assertEqual(self.request("POST", "/transcribe?language=ru", b"",
                                      {**headers, "Content-Length": "480002"})[0], 413)
        self.assertEqual(self.request("POST", "/transcribe?language=garbage", b"xx", headers)[0], 400)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
