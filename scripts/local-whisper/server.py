"""Loopback-only Whisper inference. Audio stays in RAM; no cloud fallback."""

import argparse
import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlparse

MAX_AUDIO_BYTES = 16_000 * 2 * 15


def handler_for(model, model_name, np):
    inference_lock = Lock()

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def log_message(self, _format, *_args):
            # Do not log request parameters, audio, or transcripts.
            pass

        def reply(self, status, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def trusted(self):
            host = self.headers.get("Host", "").split(":", 1)[0].lower()
            # Node main sends no Origin; reject browser requests and DNS rebinding.
            if self.headers.get("Origin") is not None or host not in ("127.0.0.1", "localhost"):
                self.reply(403, {"error": "whisper.forbidden"})
                return False
            return True

        def do_GET(self):
            if not self.trusted():
                return
            if urlparse(self.path).path != "/health":
                self.reply(404, {"error": "whisper.notFound"})
                return
            self.reply(200, {"status": "ready", "model": model_name})

        def do_POST(self):
            if not self.trusted():
                return
            url = urlparse(self.path)
            if url.path != "/transcribe":
                self.reply(404, {"error": "whisper.notFound"})
                return
            if self.headers.get("Content-Type") != "application/octet-stream" or self.headers.get("Transfer-Encoding"):
                self.reply(415, {"error": "whisper.invalidAudio"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length < 2 or length > MAX_AUDIO_BYTES or length % 2:
                self.reply(413, {"error": "whisper.invalidAudio"})
                return
            language = parse_qs(url.query).get("language", [""])[0]
            if not re.fullmatch(r"[a-z]{2,3}", language):
                self.reply(400, {"error": "whisper.invalidLanguage"})
                return
            try:
                pcm = self.rfile.read(length)
                if len(pcm) != length:
                    self.reply(400, {"error": "whisper.invalidAudio"})
                    return
                audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
                # Health remains responsive while the two sources share one model.
                # Hold the lock while consuming the lazy segment generator too.
                with inference_lock:
                    segments, _ = model.transcribe(
                        audio, language=language, beam_size=1, condition_on_previous_text=False,
                        vad_filter=True, vad_parameters={"min_silence_duration_ms": 400},
                        no_speech_threshold=0.6,
                    )
                    text = " ".join(segment.text.strip() for segment in segments).strip()
                self.reply(200, {"text": text})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                self.reply(503, {"error": "whisper.inferenceFailed"})

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default="small", choices=("tiny", "base", "small", "medium", "large-v3", "turbo"))
    parser.add_argument("--device", default="cpu", choices=("cpu", "cuda"))
    parser.add_argument("--compute-type", default=None, choices=("int8", "int8_float16", "float16", "float32"))
    parser.add_argument("--port", type=int, default=8178)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--download-root", default=str(Path(__file__).resolve().parents[2] / ".local-models" / "whisper"))
    parser.add_argument("--offline", action="store_true", help="Use cached model files only.")
    args = parser.parse_args()
    import numpy as np
    from faster_whisper import WhisperModel

    compute_type = args.compute_type or ("int8_float16" if args.device == "cuda" else "int8")
    model = WhisperModel(args.model, device=args.device, compute_type=compute_type,
                         cpu_threads=args.threads, num_workers=1, download_root=args.download_root,
                         local_files_only=args.offline)
    # Construct only after loading; the handler serializes model inference.
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(model, args.model, np))
    print(f"Whisper ready: {args.model}, {args.device}/{compute_type}, http://127.0.0.1:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
