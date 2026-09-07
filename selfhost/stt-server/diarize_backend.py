"""Speaker-diarization backend (pyannote.audio, torch). Isolated process.

Two endpoints, both taking raw 16 kHz mono float32 PCM:
  POST /embed    -> {"embedding": [float, ...]}   one speaker vector for a clip
                    (online: label a finalized utterance live)
  POST /diarize  -> {"turns": [{"start": s, "end": s, "speaker": "SPEAKER_00"}]}
                    (offline: precise speaker turns for the whole recording)
  GET  /healthz  -> "ok"

Only the system-audio channel is diarized; the mic channel is always "나".
Inference is serialized with a lock (models are not reentrant).
"""

import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

PORT = int(os.environ.get("STT_BACKEND_PORT", "8768"))
HF_TOKEN = os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACE_HUB_TOKEN")
EMBED_MODEL = os.environ.get("DIARIZE_EMBED_MODEL", "pyannote/wespeaker-voxceleb-resnet34-LM")
PIPELINE_NAME = os.environ.get("DIARIZE_PIPELINE", "pyannote/speaker-diarization-3.1")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("stt.diarize")

_lock = threading.Lock()
_embed = None
_pipeline = None
_torch = None


def load() -> None:
    global _embed, _pipeline, _torch
    import torch
    import torchaudio

    # torchaudio >= 2.9 removed `torchaudio.AudioMetaData`; pyannote 3.x only
    # uses it as a type annotation in its file reader, and we feed waveform
    # tensors (never file paths), so a stub attribute is enough to import.
    if not hasattr(torchaudio, "AudioMetaData"):
        try:
            from torchaudio.backend.common import AudioMetaData as _AudioMetaData
        except Exception:
            _AudioMetaData = type("AudioMetaData", (), {})
        torchaudio.AudioMetaData = _AudioMetaData

    from pyannote.audio import Inference, Model, Pipeline

    _torch = torch
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    # Gated-model auth comes from HF_TOKEN / HUGGINGFACE_HUB_TOKEN in the
    # environment (huggingface_hub reads it), which avoids the from_pretrained
    # token/use_auth_token kwarg rename across pyannote versions.
    model = Model.from_pretrained(EMBED_MODEL)
    _embed = Inference(model, window="whole", device=device)

    _pipeline = Pipeline.from_pretrained(PIPELINE_NAME)
    _pipeline.to(device)


def _waveform(body: bytes):
    audio = np.frombuffer(body, dtype="<f4")
    return _torch.from_numpy(np.ascontiguousarray(audio))[None, :]  # (channel=1, time)


def embed(body: bytes) -> list:
    waveform = _waveform(body)
    vector = _embed({"waveform": waveform, "sample_rate": 16000})
    return np.asarray(vector, dtype=np.float32).reshape(-1).tolist()


def diarize(body: bytes) -> list:
    waveform = _waveform(body)
    annotation = _pipeline({"waveform": waveform, "sample_rate": 16000})
    turns = []
    for segment, _track, label in annotation.itertracks(yield_label=True):
        turns.append(
            {"start": float(segment.start), "end": float(segment.end), "speaker": str(label)}
        )
    return turns


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path.startswith("/healthz"):
            self._send(200, b"ok\n", "text/plain")
        else:
            self._send(404, b"not found\n", "text/plain")

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        try:
            with _lock:
                if self.path.startswith("/embed"):
                    payload = {"embedding": embed(body)}
                elif self.path.startswith("/diarize"):
                    payload = {"turns": diarize(body)}
                else:
                    self._send(404, b'{"error":"not found"}', "application/json")
                    return
        except Exception:
            log.exception("diarization failed (%s)", self.path)
            self._send(500, b'{"error":"diarization failed"}', "application/json")
            return
        self._send(200, json.dumps(payload).encode("utf-8"), "application/json")

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def main():
    log.info("loading diarization models (embed=%s pipeline=%s)", EMBED_MODEL, PIPELINE_NAME)
    load()
    # Warm up on 1s of silence so the first real request is not slow.
    warm = np.zeros(16000, dtype=np.float32).tobytes()
    with _lock:
        embed(warm)
    log.info("diarize backend warmed up, listening on :%d", PORT)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
