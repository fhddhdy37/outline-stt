"""ASR engine implementations, shared by the per-engine HTTP backends.

Each backend process loads exactly ONE engine so that faster-whisper
(ctranslate2, CUDA 12) and Qwen3-ASR (torch, CUDA 13) never coexist in the
same process — they ship conflicting cuDNN 9 builds under the same soname and
mixing them corrupts native memory (observed as `*** stack smashing detected
***`). Isolation into separate images/processes is the fix.
"""

import logging
import os

import numpy as np

MODEL_NAME = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE", "default")

QWEN_MODEL = os.environ.get("QWEN_MODEL", "Qwen/Qwen3-ASR-1.7B")
# Defaults follow "Inference Parameter Optimization of Qwen3-ASR across
# Multiple Korean Speech Corpora" (Park & Kim, Hanshin Univ., IEIE 2026):
# language=korean, max_new_tokens=512, temperature=0.0, repetition_penalty=1.0.
QWEN_MAX_NEW_TOKENS = int(os.environ.get("QWEN_MAX_NEW_TOKENS", "512"))

log = logging.getLogger("stt.engine")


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
