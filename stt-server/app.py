"""Self-hosted realtime transcription server for the Outline Electron client.

Protocol (WebSocket, any path):
  client -> server
    text  {"type": "start", "sampleRate": 16000, "language": "ko"}
    binary <Int16 LE mono PCM frames at the declared sample rate>
    text  {"type": "stop"}
  server -> client
    text  {"type": "ready", "model": "...", "device": "..."}
    text  {"type": "partial", "id": "utt-N", "text": "...",
           "startMs": 0, "endMs": 0}
    text  {"type": "segment", "id": "utt-N", "text": "...",
           "startMs": 0, "endMs": 0, "confidence": 0.0}
    text  {"type": "done"}
    text  {"type": "error", "message": "..."}

Segmentation is a simple energy-based VAD. While a speaker keeps talking the
server re-transcribes the growing utterance every PARTIAL_INTERVAL_MS and emits
a "partial" (interim, share the utterance id so the client replaces it in
place). When the utterance closes after SILENCE_MS of quiet (or MAX_SEGMENT_MS)
it emits a "segment" (final) with the same id — that is the point the client
commits a hyphen bullet.

Partials and finals may run on different engines (hybrid mode): a fast engine
for the frequent interim passes and an accurate engine for the committed line.
"""

import asyncio
import collections
import http
import json
import logging
import os

import numpy as np
import websockets

# Final (committed) engine: "whisper" (faster-whisper) or "qwen3-asr".
ENGINE = os.environ.get("STT_ENGINE", "whisper")

# Interim (partial) engine — runs the frequent re-transcription passes while a
# speaker is still talking, so it should be the fast one. Set equal to ENGINE to
# reuse a single model. Ignored when partials are disabled.
PARTIAL_ENGINE = os.environ.get("STT_PARTIAL_ENGINE", "whisper")
PARTIALS_ENABLED = os.environ.get("STT_PARTIALS", "1").lower() not in ("0", "false", "no")
PARTIAL_INTERVAL_MS = int(os.environ.get("STT_PARTIAL_INTERVAL_MS", "900"))

MODEL_NAME = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE", "default")

QWEN_MODEL = os.environ.get("QWEN_MODEL", "Qwen/Qwen3-ASR-1.7B")
# Defaults follow "Inference Parameter Optimization of Qwen3-ASR across
# Multiple Korean Speech Corpora" (Park & Kim, Hanshin Univ., IEIE 2026):
# language=korean, max_new_tokens=512, temperature=0.0, repetition_penalty=1.0.
QWEN_MAX_NEW_TOKENS = int(os.environ.get("QWEN_MAX_NEW_TOKENS", "512"))

PORT = int(os.environ.get("STT_PORT", "8765"))

# Energy VAD tuning (amplitudes relative to int16 full scale).
SPEECH_RMS_THRESHOLD = float(os.environ.get("STT_SPEECH_RMS", "0.010"))
SILENCE_MS = int(os.environ.get("STT_SILENCE_MS", "700"))
MIN_SPEECH_MS = int(os.environ.get("STT_MIN_SPEECH_MS", "300"))
MAX_SEGMENT_MS = int(os.environ.get("STT_MAX_SEGMENT_MS", "20000"))
# Audio kept before speech onset so quiet syllables are not clipped.
PRE_ROLL_MS = int(os.environ.get("STT_PRE_ROLL_MS", "300"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("stt")

# Model inference is not reentrant; serialize every pass through one lock so
# hybrid partial/final engines never run on the GPU at the same time.
inference_lock = asyncio.Lock()


class WhisperEngine:
    name = f"faster-whisper/{MODEL_NAME}"

    def load(self) -> None:
        from faster_whisper import WhisperModel

        self._model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE)

    def transcribe(
        self, audio: np.ndarray, language: str | None, quick: bool = False
    ) -> tuple[str, float | None]:
        # Interim passes favour latency (greedy, no extra VAD); the committed
        # pass favours quality (beam search + VAD trimming).
        segments, _info = self._model.transcribe(
            audio,
            language=language or None,
            beam_size=1 if quick else 5,
            vad_filter=not quick,
            condition_on_previous_text=False,
        )
        texts: list[str] = []
        probs: list[float] = []
        for segment in segments:
            text = segment.text.strip()
            if text:
                texts.append(text)
                probs.append(float(np.exp(segment.avg_logprob)))
        joined = " ".join(texts).strip()
        confidence = float(np.mean(probs)) if probs else 0.0
        return joined, confidence


class QwenAsrEngine:
    name = f"qwen3-asr/{QWEN_MODEL}"

    # Qwen3-ASR takes full language names in its transcription prompt.
    LANGUAGE_NAMES = {
        "ko": "Korean",
        "en": "English",
        "ja": "Japanese",
        "zh": "Chinese",
    }

    def load(self) -> None:
        import torch
        from qwen_asr import Qwen3ASRModel

        self._model = Qwen3ASRModel.from_pretrained(
            QWEN_MODEL,
            dtype=torch.bfloat16,
            device_map="cuda:0" if torch.cuda.is_available() else "cpu",
            max_new_tokens=QWEN_MAX_NEW_TOKENS,
        )

        # qwen-asr only exposes max_new_tokens; pin the remaining optimal
        # inference parameters on the HF generation config (temperature=0.0
        # means greedy decoding, i.e. do_sample=False).
        generation_config = getattr(getattr(self._model, "model", None), "generation_config", None)
        if generation_config is not None:
            generation_config.do_sample = False
            generation_config.temperature = None
            generation_config.top_p = None
            generation_config.top_k = None
            generation_config.repetition_penalty = 1.0
            log.info(
                "qwen3-asr generation: greedy (temperature=0), repetition_penalty=1.0, max_new_tokens=%d",
                QWEN_MAX_NEW_TOKENS,
            )
        else:
            log.warning("could not pin generation config; using model defaults")

    def transcribe(
        self, audio: np.ndarray, language: str | None, quick: bool = False
    ) -> tuple[str, float | None]:
        # Qwen3-ASR exposes no cheap decode path; quick is accepted for a common
        # engine interface but does not change inference.
        language_name = self.LANGUAGE_NAMES.get((language or "").lower())
        results = self._model.transcribe(audio=(audio, 16000), language=language_name)
        text = results[0].text.strip() if results else ""
        return text, None


def make_engine(name: str):
    return QwenAsrEngine() if name == "qwen3-asr" else WhisperEngine()


final_engine = make_engine(ENGINE)
if PARTIALS_ENABLED:
    # Reuse the same instance when both roles want the same engine.
    partial_engine = final_engine if PARTIAL_ENGINE == ENGINE else make_engine(PARTIAL_ENGINE)
else:
    partial_engine = None


async def run_transcribe(
    engine, audio: np.ndarray, language: str | None, quick: bool
) -> tuple[str, float | None]:
    async with inference_lock:
        return await asyncio.to_thread(engine.transcribe, audio, language, quick)


class SegmentAssembler:
    """Accumulates PCM and yields VAD events.

    Each event is ``(kind, audio, start_ms, end_ms, utterance_id)`` where kind
    is ``"partial"`` (interim snapshot of the still-open utterance) or
    ``"final"`` (the closed utterance). Partials of one utterance share its id
    with the final so the client can replace them in place.
    """

    def __init__(self, sample_rate: int):
        self.sample_rate = sample_rate
        self.frame_ms = 30
        self.frame_samples = sample_rate * self.frame_ms // 1000
        self.pending = np.empty(0, dtype=np.int16)
        self.segment_frames: list[np.ndarray] = []
        self.pre_roll_frames: list[np.ndarray] = []
        self.in_speech = False
        self.silence_ms = 0
        self.speech_ms = 0
        self.clock_ms = 0
        self.segment_start_ms = 0
        self.utterance_id = 0
        self.current_uid = 0
        self.ms_since_partial = 0

    def push(self, pcm: np.ndarray):
        """Feed PCM; yields VAD events."""
        self.pending = np.concatenate([self.pending, pcm])
        while len(self.pending) >= self.frame_samples:
            frame = self.pending[: self.frame_samples]
            self.pending = self.pending[self.frame_samples :]
            yield from self._push_frame(frame)

    def flush(self):
        if len(self.pending) > 0:
            frame = self.pending
            self.pending = np.empty(0, dtype=np.int16)
            yield from self._push_frame(frame)
        if self.in_speech and self.speech_ms >= MIN_SPEECH_MS:
            yield self._final_event()
        self.segment_frames = []
        self.in_speech = False

    def _push_frame(self, frame: np.ndarray):
        frame_ms = len(frame) * 1000 // self.sample_rate
        rms = float(np.sqrt(np.mean((frame.astype(np.float32) / 32768.0) ** 2)))
        is_speech = rms >= SPEECH_RMS_THRESHOLD

        if self.in_speech:
            self.segment_frames.append(frame)
            if is_speech:
                self.silence_ms = 0
                self.speech_ms += frame_ms
            else:
                self.silence_ms += frame_ms

            segment_ms = self.clock_ms + frame_ms - self.segment_start_ms
            if self.silence_ms >= SILENCE_MS or segment_ms >= MAX_SEGMENT_MS:
                if self.speech_ms >= MIN_SPEECH_MS:
                    yield self._final_event()
                self.segment_frames = []
                self.in_speech = False
            elif PARTIALS_ENABLED and self.speech_ms >= MIN_SPEECH_MS:
                self.ms_since_partial += frame_ms
                if self.ms_since_partial >= PARTIAL_INTERVAL_MS:
                    self.ms_since_partial = 0
                    yield self._partial_event()
        elif is_speech:
            self.utterance_id += 1
            self.current_uid = self.utterance_id
            self.in_speech = True
            self.silence_ms = 0
            self.speech_ms = frame_ms
            self.ms_since_partial = 0
            pre_roll_ms = sum(len(f) for f in self.pre_roll_frames) * 1000 // self.sample_rate
            self.segment_start_ms = max(0, self.clock_ms - pre_roll_ms)
            self.segment_frames = [*self.pre_roll_frames, frame]
            self.pre_roll_frames = []

        if not self.in_speech:
            self.pre_roll_frames.append(frame)
            while (
                sum(len(f) for f in self.pre_roll_frames) * 1000 // self.sample_rate
                > PRE_ROLL_MS
            ):
                self.pre_roll_frames.pop(0)

        self.clock_ms += frame_ms

    def _bounds(self, audio: np.ndarray) -> tuple[int, int]:
        start_ms = self.segment_start_ms
        end_ms = start_ms + len(audio) * 1000 // self.sample_rate
        return start_ms, end_ms

    def _partial_event(self):
        audio = np.concatenate(self.segment_frames)
        start_ms, end_ms = self._bounds(audio)
        return ("partial", audio, start_ms, end_ms, self.current_uid)

    def _final_event(self):
        audio = np.concatenate(self.segment_frames)
        start_ms, end_ms = self._bounds(audio)
        return ("final", audio, start_ms, end_ms, self.current_uid)


def resample_to_16k(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    if sample_rate == 16000:
        return audio
    duration = len(audio) / sample_rate
    target_length = int(duration * 16000)
    positions = np.linspace(0, len(audio) - 1, target_length)
    return np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)


class Session:
    """Per-connection state: VAD ingestion is decoupled from inference by a
    background worker so audio never stalls while a segment is transcribed.

    Finals are queued in order; partials are coalesced (only the most recent
    snapshot matters) and yield priority to finals so a committed line is never
    overwritten by a stale interim of the same utterance.
    """

    def __init__(self, websocket, sample_rate: int, language: str | None):
        self.websocket = websocket
        self.sample_rate = sample_rate
        self.language = language
        self.assembler = SegmentAssembler(sample_rate)
        self._finals: collections.deque = collections.deque()
        self._partial = None  # (audio, start_ms, end_ms, uid)
        self._wake = asyncio.Event()
        self._busy = False
        self._closed = False
        self._worker = asyncio.create_task(self._run())

    def feed(self, pcm: np.ndarray) -> None:
        for event in self.assembler.push(pcm):
            self._submit(event)

    def _submit(self, event) -> None:
        kind, audio, start_ms, end_ms, uid = event
        if kind == "final":
            # A closing utterance supersedes its own pending interim.
            if self._partial is not None and self._partial[3] == uid:
                self._partial = None
            self._finals.append((audio, start_ms, end_ms, uid))
        else:
            self._partial = (audio, start_ms, end_ms, uid)  # coalesce: latest wins
        self._wake.set()

    async def _run(self) -> None:
        try:
            while not self._closed:
                await self._wake.wait()
                self._wake.clear()
                while self._finals or self._partial is not None:
                    if self._finals:
                        item = self._finals.popleft()
                        kind = "final"
                    else:
                        item = self._partial
                        self._partial = None
                        kind = "partial"
                    self._busy = True
                    try:
                        await self._emit(kind, item)
                    finally:
                        self._busy = False
        except websockets.ConnectionClosed:
            pass
        except Exception:
            log.exception("session worker crashed")

    async def _emit(self, kind: str, item) -> None:
        audio, start_ms, end_ms, uid = item
        engine = final_engine if kind == "final" else partial_engine
        if engine is None:
            return
        pcm = resample_to_16k(audio.astype(np.float32) / 32768.0, self.sample_rate)
        try:
            text, confidence = await run_transcribe(engine, pcm, self.language, kind == "partial")
        except Exception:
            log.exception("transcription failed")
            try:
                await self.websocket.send(
                    json.dumps({"type": "error", "message": "transcription failed"})
                )
            except websockets.ConnectionClosed:
                pass
            return
        if not text:
            return
        payload = {
            "type": "segment" if kind == "final" else "partial",
            "id": f"utt-{uid}",
            "text": text,
            "startMs": start_ms,
            "endMs": end_ms,
        }
        if kind == "final" and confidence is not None:
            payload["confidence"] = round(confidence, 3)
        await self.websocket.send(json.dumps(payload, ensure_ascii=False))

    async def flush_and_drain(self) -> None:
        for event in self.assembler.flush():
            self._submit(event)
        self._wake.set()
        # Wait for the tail finals to be transcribed and sent before "done".
        while self._finals or self._partial is not None or self._busy:
            await asyncio.sleep(0.03)

    async def aclose(self) -> None:
        self._closed = True
        self._wake.set()
        try:
            await self._worker
        except Exception:
            pass


async def handle_connection(websocket):
    sample_rate = 16000
    language: str | None = "ko"
    session: Session | None = None
    log.info("client connected: %s", websocket.remote_address)

    try:
        async for message in websocket:
            if isinstance(message, bytes):
                if session is None:
                    continue
                pcm = np.frombuffer(message, dtype="<i2")
                session.feed(pcm)
                continue

            try:
                control = json.loads(message)
            except json.JSONDecodeError:
                await websocket.send(
                    json.dumps({"type": "error", "message": "invalid JSON"})
                )
                continue

            if control.get("type") == "start":
                sample_rate = int(control.get("sampleRate", 16000))
                language = control.get("language") or None
                if session is not None:
                    await session.aclose()
                session = Session(websocket, sample_rate, language)
                await websocket.send(
                    json.dumps({"type": "ready", "model": final_engine.name, "device": DEVICE})
                )
            elif control.get("type") == "stop":
                if session is not None:
                    await session.flush_and_drain()
                    await session.aclose()
                    session = None
                await websocket.send(json.dumps({"type": "done"}))
    except websockets.ConnectionClosed:
        pass
    finally:
        if session is not None:
            await session.aclose()
        log.info("client disconnected: %s", websocket.remote_address)


async def health_check(connection, request):
    if request.path == "/healthz":
        return connection.respond(http.HTTPStatus.OK, "ok\n")
    return None


async def main():
    log.info("loading final engine %s", final_engine.name)
    final_engine.load()
    if partial_engine is not None and partial_engine is not final_engine:
        log.info("loading partial engine %s", partial_engine.name)
        partial_engine.load()
    log.info("engine(s) loaded")

    # Warm up CUDA kernels so the first real segment is not slow.
    final_engine.transcribe(np.zeros(16000, dtype=np.float32), "ko", False)
    if partial_engine is not None and partial_engine is not final_engine:
        partial_engine.transcribe(np.zeros(16000, dtype=np.float32), "ko", True)
    log.info("engine(s) warmed up")

    async with websockets.serve(
        handle_connection,
        "0.0.0.0",
        PORT,
        max_size=2**22,
        process_request=health_check,
    ):
        log.info("listening on :%d", PORT)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
