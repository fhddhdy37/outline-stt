"""Realtime transcription orchestrator for the Outline Electron client.

This process is engine-free: it holds the client WebSocket, runs the energy VAD,
and routes each segment to a per-engine HTTP backend — interim "partial" passes
to the fast whisper backend, committed "segment" finals to the accurate Qwen
backend. Keeping the ML runtimes in separate backend containers isolates their
conflicting CUDA/cuDNN stacks (a shared process crashed with native memory
corruption) and means a backend crash returns an error for one segment instead
of dropping every client's connection.

Protocol (WebSocket, any path):
  client -> server
    text  {"type": "start", "sampleRate": 16000, "language": "ko"}
    binary <Int16 LE mono PCM frames at the declared sample rate>
    text  {"type": "stop"}
  server -> client
    text  {"type": "ready", "model": "...", "device": "..."}
    text  {"type": "partial", "id": "utt-N", "text": "...", "startMs":0, "endMs":0}
    text  {"type": "segment", "id": "utt-N", "text": "...", "startMs":0, "endMs":0,
           "confidence": 0.0}
    text  {"type": "done"}
    text  {"type": "error", "message": "..."}
"""

import asyncio
import collections
import http
import json
import logging
import os
import urllib.error
import urllib.request

import numpy as np
import websockets

# Per-engine HTTP backends.
WHISPER_URL = os.environ.get("STT_WHISPER_URL", "http://stt-whisper:8766/transcribe")
QWEN_URL = os.environ.get("STT_QWEN_URL", "http://stt-qwen:8767/transcribe")
BACKEND_TIMEOUT = float(os.environ.get("STT_BACKEND_TIMEOUT", "30"))

PARTIALS_ENABLED = os.environ.get("STT_PARTIALS", "1").lower() not in ("0", "false", "no")
PARTIAL_INTERVAL_MS = int(os.environ.get("STT_PARTIAL_INTERVAL_MS", "900"))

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


def _post_transcribe(url: str, audio: np.ndarray, language: str | None, quick: bool):
    data = np.ascontiguousarray(audio, dtype="<f4").tobytes()
    request = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/octet-stream",
            "X-Language": language or "",
            "X-Quick": "1" if quick else "0",
        },
    )
    with urllib.request.urlopen(request, timeout=BACKEND_TIMEOUT) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return payload.get("text", ""), payload.get("confidence")


async def run_transcribe(
    kind: str, audio: np.ndarray, language: str | None
) -> tuple[str, float | None]:
    # Different backends run in different processes, so partial (whisper) and
    # final (qwen) requests are free to proceed in parallel — no shared lock.
    url = QWEN_URL if kind == "final" else WHISPER_URL
    return await asyncio.to_thread(_post_transcribe, url, audio, language, kind != "final")


# ---------------------------------------------------------------------------
# Speaker diarization of the system-audio channel ("상대" → 화자 N).
# ---------------------------------------------------------------------------
STT_DIARIZE_URL = os.environ.get("STT_DIARIZE_URL", "").strip()
DIARIZE_ENABLED = bool(STT_DIARIZE_URL)
DIARIZE_SIM_THRESHOLD = float(os.environ.get("STT_DIARIZE_SIM_THRESHOLD", "0.55"))
DIARIZE_MAX_SECONDS = int(os.environ.get("STT_DIARIZE_MAX_SECONDS", "5400"))
DIARIZE_TIMEOUT = float(os.environ.get("STT_DIARIZE_TIMEOUT", "300"))


def _post_diarize_bytes(url: str, audio: np.ndarray, timeout: float):
    data = np.ascontiguousarray(audio, dtype="<f4").tobytes()
    request = urllib.request.Request(
        url, data=data, method="POST", headers={"Content-Type": "application/octet-stream"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


async def run_embed(audio: np.ndarray) -> np.ndarray:
    obj = await asyncio.to_thread(
        _post_diarize_bytes, STT_DIARIZE_URL + "/embed", audio, BACKEND_TIMEOUT
    )
    return np.asarray(obj.get("embedding", []), dtype=np.float32)


async def run_diarize(audio: np.ndarray) -> list:
    obj = await asyncio.to_thread(
        _post_diarize_bytes, STT_DIARIZE_URL + "/diarize", audio, DIARIZE_TIMEOUT
    )
    return obj.get("turns", [])


def _normalize(vector: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm > 1e-9 else vector


class OnlineDiarizer:
    """Incremental speaker clustering for live labels: assign each utterance
    embedding to the nearest running centroid, or open a new speaker if none is
    close enough. Provisional — the offline pass on stop is authoritative."""

    def __init__(self, threshold: float):
        self.threshold = threshold
        self.centroids: list[np.ndarray] = []
        self.counts: list[int] = []

    def assign(self, embedding: np.ndarray) -> int:
        emb = _normalize(np.asarray(embedding, dtype=np.float32))
        if emb.size == 0:
            return 0
        best, best_sim = -1, -1.0
        for i, centroid in enumerate(self.centroids):
            sim = float(np.dot(emb, centroid))
            if sim > best_sim:
                best_sim, best = sim, i
        if best >= 0 and best_sim >= self.threshold:
            self.counts[best] += 1
            updated = self.centroids[best] + (emb - self.centroids[best]) / self.counts[best]
            self.centroids[best] = _normalize(updated)
            return best
        self.centroids.append(emb)
        self.counts.append(1)
        return len(self.centroids) - 1


def map_utterances_to_speakers(utterances: list, turns: list) -> dict:
    """Relabel each system utterance by the diarization turn it overlaps most,
    numbering speakers 화자 1.. in order of first appearance in time."""
    if not turns:
        return {}
    order: dict = {}
    for turn in sorted(turns, key=lambda t: t["start"]):
        if turn["speaker"] not in order:
            order[turn["speaker"]] = f"화자 {len(order) + 1}"
    labels: dict = {}
    for utt in utterances:
        start_s, end_s = utt["startMs"] / 1000.0, utt["endMs"] / 1000.0
        best_turn, best_overlap = None, 0.0
        for turn in turns:
            overlap = min(end_s, turn["end"]) - max(start_s, turn["start"])
            if overlap > best_overlap:
                best_overlap, best_turn = overlap, turn
        if best_turn is not None:
            labels[utt["id"]] = order[best_turn["speaker"]]
    return labels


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


# Fixed speaker label per capture channel. "system" stays a single "상대" until
# acoustic diarization (Phase B) splits it into 화자 N; "mixed" (legacy single
# channel) carries no speaker label at all.
SPEAKER_BY_SOURCE = {"mic": "나", "system": "상대"}


class Session:
    """Per-connection state: VAD ingestion is decoupled from transcription by a
    background worker so audio never stalls while a segment is transcribed.

    Audio may arrive as several interleaved channels (e.g. mic + system). Each
    channel gets its own VAD assembler and a fixed source/speaker label so "나"
    and "상대" are separated for free. Finals are queued in order; partials are
    coalesced per channel (latest snapshot wins) and yield priority to finals so
    a committed line is never overwritten by a stale interim.
    """

    def __init__(self, websocket, sample_rate: int, language: str | None, layout: list[str]):
        self.websocket = websocket
        self.sample_rate = sample_rate
        self.language = language
        self.layout = layout
        self.channels = len(layout)
        self.assemblers = [SegmentAssembler(sample_rate) for _ in layout]
        self._finals: collections.deque = collections.deque()  # (ch, audio, s, e, uid)
        self._partials: dict = {}  # ch -> (audio, s, e, uid); one pending per channel
        self._wake = asyncio.Event()
        self._busy = False
        self._closed = False
        # Diarization state (system channel only).
        self.system_ch = layout.index("system") if "system" in layout else None
        self.diarizer = (
            OnlineDiarizer(DIARIZE_SIM_THRESHOLD)
            if DIARIZE_ENABLED and self.system_ch is not None
            else None
        )
        self.system_pcm16k: list[np.ndarray] = []  # whole system timeline, for offline pass
        self.system_utterances: list[dict] = []  # finals eligible for relabel
        self.diarize_overflow = False
        self._worker = asyncio.create_task(self._run())

    def feed(self, pcm: np.ndarray) -> None:
        if self.channels == 1:
            for event in self.assemblers[0].push(pcm):
                self._submit(0, event)
            return
        # De-interleave: frames arrive as [c0,c1,...,c0,c1,...]; split per channel.
        usable = (len(pcm) // self.channels) * self.channels
        frames = pcm[:usable].reshape(-1, self.channels)
        for ch in range(self.channels):
            channel_pcm = np.ascontiguousarray(frames[:, ch])
            if self.diarizer is not None and ch == self.system_ch:
                self._buffer_system(channel_pcm)
            for event in self.assemblers[ch].push(channel_pcm):
                self._submit(ch, event)

    def _buffer_system(self, channel_pcm: np.ndarray) -> None:
        """Keep the whole system-channel timeline (16 kHz) for the offline pass."""
        if self.diarize_overflow:
            return
        audio16k = resample_to_16k(channel_pcm.astype(np.float32), self.sample_rate)
        self.system_pcm16k.append(audio16k.astype(np.int16))
        total = sum(len(a) for a in self.system_pcm16k)
        if total > DIARIZE_MAX_SECONDS * 16000:
            self.diarize_overflow = True
            log.warning("diarization buffer cap reached; offline relabel disabled this session")

    def _submit(self, ch: int, event) -> None:
        kind, audio, start_ms, end_ms, uid = event
        if kind == "final":
            # A closing utterance supersedes its own pending interim.
            pending = self._partials.get(ch)
            if pending is not None and pending[3] == uid:
                del self._partials[ch]
            self._finals.append((ch, audio, start_ms, end_ms, uid))
        else:
            self._partials[ch] = (audio, start_ms, end_ms, uid)  # coalesce: latest wins
        self._wake.set()

    async def _run(self) -> None:
        try:
            while not self._closed:
                await self._wake.wait()
                self._wake.clear()
                while self._finals or self._partials:
                    if self._finals:
                        ch, audio, start_ms, end_ms, uid = self._finals.popleft()
                        kind = "final"
                    else:
                        ch = next(iter(self._partials))
                        audio, start_ms, end_ms, uid = self._partials.pop(ch)
                        kind = "partial"
                    self._busy = True
                    try:
                        await self._emit(ch, kind, (audio, start_ms, end_ms, uid))
                    finally:
                        self._busy = False
        except websockets.ConnectionClosed:
            pass
        except Exception:
            log.exception("session worker crashed")

    async def _emit(self, ch: int, kind: str, item) -> None:
        audio, start_ms, end_ms, uid = item
        source = self.layout[ch]
        pcm = resample_to_16k(audio.astype(np.float32) / 32768.0, self.sample_rate)
        try:
            text, confidence = await run_transcribe(kind, pcm, self.language)
        except Exception as error:
            # A backend hiccup drops this one segment, not the connection.
            log.warning("transcription failed (%s): %s", kind, error)
            return
        if not text:
            return
        # Namespace utterance ids per source so mic/system never collide.
        uid_str = f"utt-{uid}" if source == "mixed" else f"{source}-utt-{uid}"

        speaker = SPEAKER_BY_SOURCE.get(source)
        if source == "system" and kind == "final" and self.diarizer is not None:
            # Live provisional label from incremental clustering; the offline
            # pass on stop corrects it via a relabel message.
            try:
                embedding = await run_embed(pcm)
                speaker = f"화자 {self.diarizer.assign(embedding) + 1}"
            except Exception as error:
                log.warning("embed failed: %s", error)  # keep generic "상대"
            self.system_utterances.append(
                {"id": uid_str, "startMs": start_ms, "endMs": end_ms}
            )

        payload = {
            "type": "segment" if kind == "final" else "partial",
            "id": uid_str,
            "text": text,
            "startMs": start_ms,
            "endMs": end_ms,
        }
        if source != "mixed":
            payload["source"] = source
            if speaker is not None:
                payload["speaker"] = speaker
        if kind == "final" and confidence is not None:
            payload["confidence"] = round(confidence, 3)
        await self.websocket.send(json.dumps(payload, ensure_ascii=False))

    async def finalize_diarization(self) -> None:
        """After stop: run the full-recording diarization on the system channel
        and send a relabel mapping so committed 화자 N labels get corrected."""
        if self.diarizer is None or self.diarize_overflow:
            return
        if not self.system_utterances or not self.system_pcm16k:
            return
        full = np.concatenate(self.system_pcm16k).astype(np.float32) / 32768.0
        try:
            turns = await run_diarize(full)
        except Exception as error:
            log.warning("offline diarize failed: %s", error)
            return
        labels = map_utterances_to_speakers(self.system_utterances, turns)
        if not labels:
            return
        try:
            await self.websocket.send(
                json.dumps({"type": "relabel", "labels": labels}, ensure_ascii=False)
            )
        except websockets.ConnectionClosed:
            pass

    async def flush_and_drain(self) -> None:
        for ch, assembler in enumerate(self.assemblers):
            for event in assembler.flush():
                self._submit(ch, event)
        self._wake.set()
        # Wait for the tail finals to be transcribed and sent before "done".
        while self._finals or self._partials or self._busy:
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
                channels = int(control.get("channels", 1))
                layout = control.get("layout")
                if not isinstance(layout, list) or len(layout) != channels:
                    # Legacy single-channel clients send mixed audio, no labels.
                    layout = ["mixed"] if channels == 1 else [f"ch{i}" for i in range(channels)]
                if session is not None:
                    await session.aclose()
                session = Session(websocket, sample_rate, language, layout)
                await websocket.send(
                    json.dumps({"type": "ready", "model": "whisper+qwen", "device": "cuda"})
                )
            elif control.get("type") == "stop":
                if session is not None:
                    await session.flush_and_drain()
                    # Transcription is complete; signal done before the (slower)
                    # offline diarization, then relabel when it finishes.
                    await websocket.send(json.dumps({"type": "done"}))
                    await session.finalize_diarization()
                    await session.aclose()
                    session = None
                else:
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
    log.info(
        "orchestrator up: partials=%s whisper=%s qwen=%s",
        PARTIALS_ENABLED,
        WHISPER_URL,
        QWEN_URL,
    )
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
