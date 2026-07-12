"""Self-hosted realtime transcription server for the Outline Electron client.

Protocol (WebSocket, any path):
  client -> server
    text  {"type": "start", "sampleRate": 16000, "language": "ko"}
    binary <Int16 LE mono PCM frames at the declared sample rate>
    text  {"type": "stop"}
  server -> client
    text  {"type": "ready", "model": "...", "device": "..."}
    text  {"type": "segment", "id": "...", "text": "...",
           "startMs": 0, "endMs": 0, "confidence": 0.0}
    text  {"type": "done"}
    text  {"type": "error", "message": "..."}

Segmentation is a simple energy-based VAD: a segment is closed after
SILENCE_MS of quiet (or MAX_SEGMENT_MS), then transcribed as a whole so the
client can treat every segment as final (the panel transcript is append-only).
"""

import asyncio
import http
import json
import logging
import os
import uuid

import numpy as np
import websockets

# "whisper" (faster-whisper) or "qwen3-asr" (Qwen3-ASR via qwen-asr package).
ENGINE = os.environ.get("STT_ENGINE", "whisper")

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

# Model inference is not reentrant; serialize all segments through one lock.
inference_lock = asyncio.Lock()


class WhisperEngine:
    name = f"faster-whisper/{MODEL_NAME}"

    def load(self) -> None:
        from faster_whisper import WhisperModel

        self._model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE)

    def transcribe(self, audio: np.ndarray, language: str | None) -> tuple[str, float | None]:
        segments, _info = self._model.transcribe(
            audio,
            language=language or None,
            beam_size=5,
            vad_filter=True,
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

    def transcribe(self, audio: np.ndarray, language: str | None) -> tuple[str, float | None]:
        language_name = self.LANGUAGE_NAMES.get((language or "").lower())
        results = self._model.transcribe(audio=(audio, 16000), language=language_name)
        text = results[0].text.strip() if results else ""
        return text, None


engine = QwenAsrEngine() if ENGINE == "qwen3-asr" else WhisperEngine()


async def transcribe(audio: np.ndarray, language: str | None) -> tuple[str, float | None]:
    async with inference_lock:
        return await asyncio.to_thread(engine.transcribe, audio, language)


class SegmentAssembler:
    """Accumulates PCM and yields (audio, start_ms, end_ms) speech segments."""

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

    def push(self, pcm: np.ndarray):
        """Feed PCM; yields closed segments."""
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
            yield self._close_segment()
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
                    yield self._close_segment()
                self.segment_frames = []
                self.in_speech = False
        elif is_speech:
            self.in_speech = True
            self.silence_ms = 0
            self.speech_ms = frame_ms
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

    def _close_segment(self) -> tuple[np.ndarray, int, int]:
        audio = np.concatenate(self.segment_frames)
        start_ms = self.segment_start_ms
        end_ms = start_ms + len(audio) * 1000 // self.sample_rate
        return audio, start_ms, end_ms


def resample_to_16k(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    if sample_rate == 16000:
        return audio
    duration = len(audio) / sample_rate
    target_length = int(duration * 16000)
    positions = np.linspace(0, len(audio) - 1, target_length)
    return np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)


async def handle_connection(websocket):
    sample_rate = 16000
    language: str | None = "ko"
    assembler: SegmentAssembler | None = None
    log.info("client connected: %s", websocket.remote_address)

    async def emit_segment(audio: np.ndarray, start_ms: int, end_ms: int):
        try:
            text, confidence = await transcribe(
                resample_to_16k(audio.astype(np.float32) / 32768.0, sample_rate),
                language,
            )
        except Exception:
            log.exception("transcription failed")
            await websocket.send(
                json.dumps({"type": "error", "message": "transcription failed"})
            )
            return
        if not text:
            return
        payload = {
            "type": "segment",
            "id": str(uuid.uuid4()),
            "text": text,
            "startMs": start_ms,
            "endMs": end_ms,
        }
        if confidence is not None:
            payload["confidence"] = round(confidence, 3)
        await websocket.send(json.dumps(payload, ensure_ascii=False))

    try:
        async for message in websocket:
            if isinstance(message, bytes):
                if assembler is None:
                    continue
                pcm = np.frombuffer(message, dtype="<i2")
                for audio, start_ms, end_ms in assembler.push(pcm):
                    await emit_segment(audio, start_ms, end_ms)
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
                assembler = SegmentAssembler(sample_rate)
                await websocket.send(
                    json.dumps({"type": "ready", "model": engine.name, "device": DEVICE})
                )
            elif control.get("type") == "stop":
                if assembler is not None:
                    for audio, start_ms, end_ms in assembler.flush():
                        await emit_segment(audio, start_ms, end_ms)
                    assembler = None
                await websocket.send(json.dumps({"type": "done"}))
    except websockets.ConnectionClosed:
        pass
    finally:
        log.info("client disconnected: %s", websocket.remote_address)


async def health_check(connection, request):
    if request.path == "/healthz":
        return connection.respond(http.HTTPStatus.OK, "ok\n")
    return None


async def main():
    log.info("loading engine %s", engine.name)
    engine.load()
    log.info("engine loaded")

    # Warm up CUDA kernels so the first real segment is not slow.
    engine.transcribe(np.zeros(16000, dtype=np.float32), "ko")
    log.info("engine warmed up")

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
