"""HTTP ASR backend: loads ONE engine and serves transcription requests.

Run one process per engine (STT_BACKEND=whisper|qwen) in its own image so the
CUDA-12 (ctranslate2) and CUDA-13 (torch) native stacks stay isolated. The
orchestrator posts resampled 16 kHz mono float32 PCM and gets back the text.

  POST /transcribe   body: raw <f4 little-endian PCM at 16 kHz mono
                     headers: X-Language (e.g. "ko"), X-Quick ("1"|"0")
                     -> {"text": "...", "confidence": 0.0|null}
  GET  /healthz      -> "ok"

Inference is serialized with a lock (models are not reentrant); the threading
HTTP server still accepts requests concurrently and queues them on the lock.
"""

import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

from engines import make_engine

BACKEND = os.environ.get("STT_BACKEND", "whisper")
PORT = int(os.environ.get("STT_BACKEND_PORT", "8766"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("stt.backend")

engine = make_engine("qwen3-asr" if BACKEND == "qwen" else "whisper")
_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path.startswith("/healthz"):
            self._send(200, b"ok\n", "text/plain")
        else:
            self._send(404, b"not found\n", "text/plain")

    def do_POST(self):
        if not self.path.startswith("/transcribe"):
            self._send(404, b'{"error":"not found"}', "application/json")
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        language = self.headers.get("X-Language") or None
        quick = self.headers.get("X-Quick") == "1"
        audio = np.frombuffer(body, dtype="<f4")
        try:
            with _lock:
                text, confidence = engine.transcribe(audio, language, quick)
        except Exception:
            log.exception("transcription failed")
            self._send(500, b'{"error":"transcription failed"}', "application/json")
            return
        payload = json.dumps({"text": text, "confidence": confidence}, ensure_ascii=False)
        self._send(200, payload.encode("utf-8"), "application/json")

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # stay quiet; app logs what matters


def main():
    log.info("loading backend engine %s (%s)", BACKEND, engine.name)
    engine.load()
    # Warm up CUDA kernels so the first real request is not slow.
    engine.transcribe(np.zeros(16000, dtype=np.float32), "ko", BACKEND != "qwen")
    log.info("backend %s warmed up, listening on :%d", BACKEND, PORT)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
