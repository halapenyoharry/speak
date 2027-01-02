#!/usr/bin/env python3
"""
engines/tts_server.py — Unified Multi-Engine Cloudflare-Ready TTS API Server for `speak`.

Runs persistently on `lumen` (`0.0.0.0:2480`), unifying:
  1. `kokoro`   — Resident RTX 3090 CUDA ONNX (`kokoro-v1.0.onnx`, 54 native voices + N-voice blends)
  2. `phonon`   — Gradium Phonon 31M (`llama-server` on 127.0.0.1:8088, 43 native English voices)
  3. `s2-pro`   — Fish Audio S2 Pro 4B 44.1 kHz (`llama-server` on-demand on 127.0.0.1:8089,
                  inline prosody tags + zero-shot reference WAV voice cloning)
  4. `drama-3`  — Fish Audio Drama 3 35B-A3B MoE 44.1 kHz (`llama-server` on-demand on 127.0.0.1:8090,
                  16 multi-character voices `<|speaker:0|>`..`<|speaker:15|>`)

Shareable HTTP REST API (LAN, Tailscale, or Cloudflare Tunnel / Worker):
  - Optional Bearer token auth when `SPEAK_API_KEY` environment variable is set.
  - GET  /health               -> JSON status of host, GPU, and all TTS engines
  - GET  /v1/engines           -> Rich metadata, capabilities, and readiness for each engine
  - GET  /v1/models            -> OpenAI-compatible model list
  - GET  /v1/voices            -> Live native voices reported by each model (`?engine=<id>`)
  - POST /v1/speak/synthesize  -> Single-round-trip `[4B BE timing_len][timing_json][wav_bytes]`
  - POST /v1/audio/speech      -> Standard OpenAI-compatible TTS endpoint (`audio/wav`)
"""

import argparse
import base64
import io
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from kokoro import (  # noqa: E402
    clean_markdown_for_speech,
    parse_realization,
    patch_kokoro_phoneme_split,
    split_into_clauses,
    synthesize_with_timings,
)


def eprint(*a: Any, **k: Any) -> None:
    print(*a, file=sys.stderr, flush=True, **k)


KOKORO_VOICE_DESCRIPTIONS: Dict[str, Tuple[str, str, str]] = {
    "af_alloy": ("en-us", "American Female", "Modern, energetic American female narration."),
    "af_aoede": ("en-us", "American Female", "Breezy, relaxed American female narration."),
    "af_bella": ("en-us", "American Female", "Warm, expressive American female narration."),
    "af_heart": ("en-us", "American Female", "Warm, gentle American female narration."),
    "af_jessica": ("en-us", "American Female", "Engaging, dynamic American female narration."),
    "af_kore": ("en-us", "American Female", "Firm, confident American female narration."),
    "af_nicole": ("en-us", "American Female", "Crisp, clear American female narration."),
    "af_nova": ("en-us", "American Female", "Bright, vibrant American female narration."),
    "af_river": ("en-us", "American Female", "Smooth, relaxed American female narration."),
    "af_sarah": ("en-us", "American Female", "Soft, calm American female narration."),
    "af_sky": ("en-us", "American Female", "Breezy, light American female narration."),
    "am_adam": ("en-us", "American Male", "Crisp, bright American male narration."),
    "am_echo": ("en-us", "American Male", "Resonant, clear American male narration."),
    "am_eric": ("en-us", "American Male", "Conversational, friendly American male narration."),
    "am_fenrir": ("en-us", "American Male", "High-energy, emphatic American male narration."),
    "am_liam": ("en-us", "American Male", "Youthful, approachable American male narration."),
    "am_michael": ("en-us", "American Male", "Measured, informative American male narration."),
    "am_onyx": ("en-us", "American Male", "Deep, authoritative American male narration."),
    "am_puck": ("en-us", "American Male", "Upbeat, playful American male narration."),
    "am_santa": ("en-us", "American Male", "Cheerful character male narration."),
    "bf_alice": ("en-gb", "British Female", "Articulate, poised British female narration."),
    "bf_emma": ("en-gb", "British Female", "Crisp, refined British female narration."),
    "bf_isabella": ("en-gb", "British Female", "Melodic, expressive British female narration."),
    "bf_lily": ("en-gb", "British Female", "Delicate, light British female narration."),
    "bm_daniel": ("en-gb", "British Male", "Dignified, polished British male narration."),
    "bm_fable": ("en-gb", "British Male", "Expressive storyteller British male narration."),
    "bm_george": ("en-gb", "British Male", "Classic, measured British male narration."),
    "bm_lewis": ("en-gb", "British Male", "Grounded, warm British male narration."),
}

PREFIX_LOCALE_STYLE: Dict[str, Tuple[str, str]] = {
    "af_": ("en-us", "American Female"),
    "am_": ("en-us", "American Male"),
    "bf_": ("en-gb", "British Female"),
    "bm_": ("en-gb", "British Male"),
    "ef_": ("es", "Spanish Female"),
    "em_": ("es", "Spanish Male"),
    "ff_": ("fr-fr", "French Female"),
    "hf_": ("hi", "Hindi Female"),
    "hm_": ("hi", "Hindi Male"),
    "if_": ("it", "Italian Female"),
    "im_": ("it", "Italian Male"),
    "jf_": ("ja", "Japanese Female"),
    "jm_": ("ja", "Japanese Male"),
    "pf_": ("pt-br", "Portuguese Female"),
    "pm_": ("pt-br", "Portuguese Male"),
    "zf_": ("cmn", "Mandarin Female"),
    "zm_": ("cmn", "Mandarin Male"),
}

_ONES = (
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
)
_TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")


def _int_to_words(n: int) -> str:
    if n < 0:
        return "minus " + _int_to_words(-n)
    if n < 20:
        return _ONES[n]
    if n < 100:
        rem = n % 10
        return _TENS[n // 10] + (f" {_ONES[rem]}" if rem else "")
    if n < 1000:
        rem = n % 100
        return f"{_ONES[n // 100]} hundred" + (f" {_int_to_words(rem)}" if rem else "")
    if 1900 <= n <= 2099:
        hi, lo = divmod(n, 100)
        if lo == 0:
            return f"{_int_to_words(hi)} hundred" if hi < 20 else "two thousand"
        if hi == 20 and lo < 10:
            return f"two thousand {_ONES[lo]}"
        return f"{_int_to_words(hi)} {_int_to_words(lo)}"
    if n < 1_000_000:
        th, rem = divmod(n, 1000)
        return f"{_int_to_words(th)} thousand" + (f" {_int_to_words(rem)}" if rem else "")
    return " ".join(_ONES[int(ch)] for ch in str(n))


def normalize_text_for_phonon(text: str) -> str:
    """Phonon 31M weights expect numbers written as words."""
    def repl_num(m: re.Match[str]) -> str:
        raw = m.group(0)
        if "." in raw:
            left, right = raw.split(".", 1)
            l_words = _int_to_words(int(left)) if left.isdigit() else left
            r_words = " ".join(_ONES[int(d)] for d in right if d.isdigit())
            return f"{l_words} point {r_words}".strip()
        try:
            val = int(raw)
            if val <= 999_999:
                return _int_to_words(val)
        except ValueError:
            pass
        return raw

    out = text.replace("%", " percent").replace("&", " and ")
    out = re.sub(r"\b\d+(?:\.\d+)?\b", repl_num, out)
    return out


def preload_nvidia_wheel_libs() -> None:
    try:
        import onnxruntime as ort
        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls(cuda=True, cudnn=True, directory="")
    except Exception as exc:
        eprint(f"[tts_server] note: ort.preload_dlls warning: {exc}")


def float32_to_wav_bytes(samples: np.ndarray, sample_rate: int = 24000) -> bytes:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def query_free_vram_mib() -> Optional[int]:
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            vals = [int(ln.strip()) for ln in res.stdout.strip().splitlines() if ln.strip().isdigit()]
            if vals:
                return max(vals)
    except Exception:
        pass
    return None


def apply_atempo_wav(wav_bytes: bytes, speed: float) -> Optional[bytes]:
    """Pitch-preserving speed adjustment via ffmpeg atempo when available."""
    if abs(speed - 1.0) <= 0.02:
        return wav_bytes
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    clamped = max(0.5, min(2.0, float(speed)))
    try:
        res = subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "wav",
                "-i",
                "pipe:0",
                "-filter:a",
                f"atempo={clamped:.3f}",
                "-f",
                "wav",
                "pipe:1",
            ],
            input=wav_bytes,
            capture_output=True,
            timeout=30.0,
            check=False,
        )
        if res.returncode == 0 and len(res.stdout) > 44:
            return res.stdout
    except Exception:
        pass
    return None


class OnDemandLlamaBackend:
    """Manages an external or on-demand `llama-server` process for GGUF TTS models."""

    def __init__(
        self,
        engine_id: str,
        label: str,
        port: int,
        model_path: Path,
        mmproj_path: Path,
        llama_server_bin: Path,
        extra_args: Optional[List[str]] = None,
        external_systemd: bool = False,
        sample_rate: int = 24000,
        auto_vram_fit: bool = False,
        cpu_moe: bool = False,
        full_gpu_mib: int = 7000,
    ):
        self.engine_id = engine_id
        self.label = label
        self.port = port
        self.model_path = model_path
        self.mmproj_path = mmproj_path
        self.llama_server_bin = llama_server_bin
        self.extra_args = extra_args or []
        self.external_systemd = external_systemd
        self.sample_rate = sample_rate
        self.auto_vram_fit = auto_vram_fit
        self.cpu_moe = cpu_moe
        self.full_gpu_mib = full_gpu_mib
        self.proc: Optional[subprocess.Popen[bytes]] = None
        self.lock = threading.Lock()

    def _compute_gpu_args(self, force_cpu: bool = False) -> List[str]:
        if force_cpu or not self.auto_vram_fit:
            return ["-ngl", "0", "--no-mmproj-offload"] if force_cpu else []
        free_mib = query_free_vram_mib()
        if free_mib is None:
            return ["-ngl", "0", "--no-mmproj-offload"]
        if free_mib >= self.full_gpu_mib:
            args = ["-fit", "on"]
            if self.cpu_moe:
                args.append("--cpu-moe")
            return args
        if free_mib >= 1250:
            args = ["-fit", "on", "--fit-target", "420", "--no-mmproj-offload"]
            if self.cpu_moe:
                args.append("--cpu-moe")
            return args
        return ["-ngl", "0", "--no-mmproj-offload"]

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def files_ready(self) -> bool:
        return (
            self.model_path.is_file()
            and self.mmproj_path.is_file()
            and self.model_path.stat().st_size > 1024 * 1024
            and self.mmproj_path.stat().st_size > 1024 * 1024
        )

    def is_listening(self, timeout: float = 0.6) -> bool:
        try:
            with urllib.request.urlopen(f"{self.base_url}/health", timeout=timeout) as r:
                return r.status == 200
        except urllib.error.HTTPError as he:
            # llama-server returns 503 while warming/loading
            return he.code in (200, 503)
        except Exception:
            return False

    def _spawn_process(self, force_cpu: bool = False) -> None:
        env = dict(os.environ)
        bin_dir = str(self.llama_server_bin.parent)
        env["LD_LIBRARY_PATH"] = f"{bin_dir}:{env.get('LD_LIBRARY_PATH', '')}"
        gpu_args = self._compute_gpu_args(force_cpu=force_cpu)
        cmd = [
            str(self.llama_server_bin),
            "-m", str(self.model_path),
            "-mm", str(self.mmproj_path),
            "--alias", self.engine_id,
            "-np", "1",
            "--host", "127.0.0.1",
            "--port", str(self.port),
            *gpu_args,
            *self.extra_args,
        ]
        log_path = self.model_path.parent / f"{self.engine_id}-server.log"
        log_f = open(log_path, "ab")
        eprint(f"[tts_server] starting on-demand {self.engine_id} on :{self.port} ({' '.join(gpu_args)})")
        self.proc = subprocess.Popen(cmd, stdout=log_f, stderr=log_f, env=env)

    def ensure_started(self, wait_seconds: float = 120.0) -> None:
        if not self.files_ready():
            raise RuntimeError(
                f"{self.label} GGUF weights are still downloading or not present on server yet "
                f"({self.model_path.name}). Check `speak voices --all` for progress."
            )

        with self.lock:
            retried_cpu = False
            if not self.is_listening(timeout=0.5):
                if self.external_systemd:
                    subprocess.run(
                        ["systemctl", "--user", "start", f"llama-{self.engine_id}.service"],
                        check=False,
                    )
                else:
                    if self.proc is None or self.proc.poll() is not None:
                        self._spawn_process(force_cpu=False)

            deadline = time.time() + wait_seconds
            while time.time() < deadline:
                try:
                    with urllib.request.urlopen(f"{self.base_url}/health", timeout=1.5) as r:
                        if r.status == 200:
                            return
                except Exception:
                    pass
                if not self.external_systemd and self.proc is not None and self.proc.poll() is not None:
                    if not retried_cpu and self.auto_vram_fit:
                        retried_cpu = True
                        eprint(f"[tts_server] {self.engine_id} exited under VRAM pressure; retrying on CPU")
                        self._spawn_process(force_cpu=True)
                        continue
                    raise RuntimeError(f"{self.label} server exited unexpectedly (code {self.proc.returncode})")
                time.sleep(0.5)
            raise RuntimeError(f"Timed out waiting for {self.label} on port {self.port}")

    def fetch_props_voices(self) -> List[str]:
        if not self.is_listening(timeout=0.5):
            return []
        try:
            with urllib.request.urlopen(f"{self.base_url}/props", timeout=1.5) as r:
                d = json.loads(r.read().decode("utf-8", errors="replace"))
                v = d.get("voices")
                if isinstance(v, list):
                    return [str(x) for x in v]
        except Exception:
            pass
        return []

    def synthesize_utterance(
        self,
        text: str,
        voice: Optional[str] = None,
        speaker_ref_b64: Optional[str] = None,
        speaker_ref_text: Optional[str] = None,
        speed: float = 1.0,
    ) -> bytes:
        self.ensure_started()
        payload: Dict[str, Any] = {
            "input": text,
            "response_format": "wav",
        }
        if speaker_ref_b64:
            payload["speaker_ref_b64"] = speaker_ref_b64
            if speaker_ref_text:
                payload["speaker_ref_text"] = speaker_ref_text
        elif voice:
            payload["voice"] = voice

        req = urllib.request.Request(
            f"{self.base_url}/tts",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=180.0) as resp:
            return resp.read()


class UnifiedTTSState:
    def __init__(
        self,
        kokoro_model_dir: Path,
        tts_root_dir: Path,
        llama_bin_dir: Path,
        prefer_gpu: bool = True,
    ):
        self.kokoro_model_dir = kokoro_model_dir
        self.tts_root_dir = tts_root_dir
        self.llama_bin_dir = llama_bin_dir
        self.hostname = socket.gethostname()
        self.kokoro_lock = threading.Lock()
        self.kokoro = None
        self.active_provider = "CPUExecutionProvider"
        self.providers: List[str] = []
        self._load_kokoro(prefer_gpu=prefer_gpu)

        llama_srv = llama_bin_dir / "llama-server"
        self.phonon_voices_meta: Dict[str, Dict[str, Any]] = {}
        pv_file = tts_root_dir / "models" / "phonon" / "phonon_voices.json"
        if pv_file.is_file():
            try:
                for item in json.loads(pv_file.read_text(encoding="utf-8")):
                    self.phonon_voices_meta[item["id"]] = item
            except Exception:
                pass

        self.llama_backends: Dict[str, OnDemandLlamaBackend] = {
            "phonon": OnDemandLlamaBackend(
                engine_id="phonon",
                label="Gradium Phonon 31M (English)",
                port=8088,
                model_path=tts_root_dir / "models" / "phonon" / "phonon-31m-en-Q8_0.gguf",
                mmproj_path=tts_root_dir / "models" / "phonon" / "mmproj-phonon-31m-en-42v-F32.gguf",
                llama_server_bin=llama_srv,
                extra_args=["-ngl", "0", "-t", "12", "-c", "2048"],
                external_systemd=True,
                sample_rate=24000,
            ),
            "s2-pro": OnDemandLlamaBackend(
                engine_id="s2-pro",
                label="Fish Audio S2 Pro (4B 44.1 kHz)",
                port=8089,
                model_path=tts_root_dir / "models" / "s2-pro" / "s2-pro-Q8_0.gguf",
                mmproj_path=tts_root_dir / "models" / "s2-pro" / "mmproj-s2-pro-BF16.gguf",
                llama_server_bin=llama_srv,
                extra_args=["-t", "16", "-c", "4096", "--sleep-idle-seconds", "300"],
                external_systemd=False,
                sample_rate=44100,
                auto_vram_fit=True,
                cpu_moe=False,
                full_gpu_mib=7000,
            ),
            "drama-3": OnDemandLlamaBackend(
                engine_id="drama-3",
                label="Fish Audio Drama 3 (35B-A3B MoE 44.1 kHz)",
                port=8090,
                model_path=tts_root_dir / "models" / "drama-3" / "drama-3-Q4_K_M.gguf",
                mmproj_path=tts_root_dir / "models" / "drama-3" / "mmproj-drama-3-BF16.gguf",
                llama_server_bin=llama_srv,
                extra_args=["-t", "18", "-c", "4096", "--sleep-idle-seconds", "300"],
                external_systemd=False,
                sample_rate=44100,
                auto_vram_fit=True,
                cpu_moe=True,
                full_gpu_mib=9500,
            ),
        }

    def _load_kokoro(self, prefer_gpu: bool = True) -> None:
        m_path = self.kokoro_model_dir / "kokoro-v1.0.onnx"
        v_path = self.kokoro_model_dir / "voices-v1.0.bin"
        if not m_path.is_file() or not v_path.is_file():
            eprint(f"[tts_server] warning: Kokoro files not found in {self.kokoro_model_dir}")
            return

        preload_nvidia_wheel_libs()
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        avail = ort.get_available_providers()
        desired: List[str] = []
        if prefer_gpu:
            if "CUDAExecutionProvider" in avail:
                desired.append("CUDAExecutionProvider")
            if "CoreMLExecutionProvider" in avail:
                desired.append("CoreMLExecutionProvider")
        desired.append("CPUExecutionProvider")

        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess = ort.InferenceSession(str(m_path), sess_options=sess_opts, providers=desired)
        if hasattr(Kokoro, "from_session"):
            self.kokoro = Kokoro.from_session(sess, str(v_path))
        else:
            self.kokoro = Kokoro(str(m_path), str(v_path))
            self.kokoro.sess = sess
        patch_kokoro_phoneme_split(self.kokoro)
        self.providers = self.kokoro.sess.get_providers()
        self.active_provider = self.providers[0] if self.providers else "CPUExecutionProvider"
        with self.kokoro_lock:
            self.kokoro.create("Ready.", voice="af_river", speed=1.0, lang="en-us")
        eprint(f"[tts_server] Kokoro ready ({self.active_provider})")

    @property
    def device_label(self) -> str:
        if "CUDA" in self.active_provider:
            return "cuda"
        if "CoreML" in self.active_provider:
            return "coreml"
        return "cpu"

    def read_download_progress(self) -> Dict[str, Any]:
        dl_file = self.tts_root_dir / "download_status.json"
        if not dl_file.is_file():
            return {}
        try:
            return json.loads(dl_file.read_text(encoding="utf-8")).get("files", {})
        except Exception:
            return {}

    def engine_download_pct(self, engine_id: str) -> Optional[float]:
        files = self.read_download_progress()
        matching = [v for v in files.values() if isinstance(v, dict) and v.get("engine") == engine_id]
        if not matching:
            return None
        tot = sum(float(m.get("total") or 0) for m in matching)
        got = sum(float(m.get("bytes") or 0) for m in matching)
        if tot > 0:
            return round(100.0 * got / tot, 1)
        return round(sum(float(m.get("pct") or 0) for m in matching) / len(matching), 1)

    def get_engines_summary(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = [
            {
                "id": "kokoro",
                "label": "Kokoro v1.0 (82M ONNX CUDA)",
                "status": "ready" if self.kokoro is not None else "unavailable",
                "resident": self.kokoro is not None,
                "device": self.device_label,
                "sample_rate": 24000,
                "default_voice": "af_river",
                "capabilities": ["blend", "speed"],
            }
        ]
        meta_specs = {
            "phonon": ("miles", []),
            "s2-pro": ("speaker_0", ["audio-tags", "voice-clone"]),
            "drama-3": ("speaker_0", ["multi-speaker"]),
        }
        for eid, backend in self.llama_backends.items():
            ready = backend.files_ready()
            live = backend.is_listening(timeout=0.35) if ready else False
            dl_pct = None if ready else self.engine_download_pct(eid)
            def_v, caps = meta_specs[eid]
            out.append(
                {
                    "id": eid,
                    "label": backend.label,
                    "status": "ready" if ready else ("downloading" if dl_pct is not None else "missing"),
                    "resident": live,
                    "download_pct": dl_pct,
                    "sample_rate": backend.sample_rate,
                    "default_voice": def_v,
                    "capabilities": caps,
                }
            )
        return out

    def list_voices_for_engine(self, engine_id: str) -> List[Dict[str, Any]]:
        if engine_id == "kokoro":
            if self.kokoro is None:
                return []
            raw_ids = sorted(list(self.kokoro.get_voices()))
            items: List[Dict[str, Any]] = []
            for vid in raw_ids:
                if vid in KOKORO_VOICE_DESCRIPTIONS:
                    lc, style, desc = KOKORO_VOICE_DESCRIPTIONS[vid]
                else:
                    pfx = vid[:3]
                    lc, style = PREFIX_LOCALE_STYLE.get(pfx, ("en-us", "Native"))
                    pretty = vid[3:].replace("_", " ").title() if "_" in vid else vid
                    desc = f"{style} voice ({pretty})."
                pretty_name = vid.split("_", 1)[1].replace("_", " ").title() if "_" in vid else vid
                items.append(
                    {
                        "id": vid,
                        "name": f"{pretty_name} ({vid})",
                        "short_name": pretty_name,
                        "engine": "kokoro",
                        "language_code": lc,
                        "style": style,
                        "description": desc,
                    }
                )
            return items

        if engine_id == "phonon":
            backend = self.llama_backends["phonon"]
            live_ids = backend.fetch_props_voices()
            if not live_ids and self.phonon_voices_meta:
                live_ids = ["default"] + sorted(self.phonon_voices_meta.keys())
            items = []
            for vid in live_ids:
                m = self.phonon_voices_meta.get(vid, {})
                locale = m.get("locale", "en-us")
                gender = str(m.get("gender", "")).capitalize()
                accent = "British" if "gb" in locale.lower() else "American"
                style = f"{accent} {gender}".strip() if gender else accent
                items.append(
                    {
                        "id": vid,
                        "name": m.get("name") or vid.replace("_", " ").title(),
                        "engine": "phonon",
                        "language_code": locale,
                        "style": style,
                        "description": m.get("description") or f"Gradium Phonon 31M {vid} voice.",
                    }
                )
            return items

        if engine_id == "s2-pro":
            items = [
                {
                    "id": f"speaker_{i}",
                    "name": f"Speaker {i}",
                    "engine": "s2-pro",
                    "language_code": "en-us",
                    "style": "Expressive 44.1 kHz",
                    "description": f"Fish Audio S2 Pro native speaker <|speaker:{i}|> (supports [laughing], [whisper], [pause]).",
                }
                for i in range(8)
            ]
            ref_dir = self.tts_root_dir / "voices_ref"
            if ref_dir.is_dir():
                for wav_p in sorted(ref_dir.glob("*.wav")):
                    stem = wav_p.stem
                    txt_p = wav_p.with_suffix(".txt")
                    desc = txt_p.read_text(encoding="utf-8").strip()[:90] if txt_p.is_file() else "Reference WAV voice clone"
                    items.append(
                        {
                            "id": f"ref:{stem}",
                            "name": f"{stem} (cloned)",
                            "engine": "s2-pro",
                            "language_code": "en-us",
                            "style": "Cloned Reference",
                            "description": desc,
                        }
                    )
            return items

        if engine_id == "drama-3":
            return [
                {
                    "id": f"speaker_{i}",
                    "name": f"Character Speaker {i}",
                    "engine": "drama-3",
                    "language_code": "en-us",
                    "style": "Drama 3 44.1 kHz",
                    "description": f"Fish Audio Drama 3 multi-character voice <|speaker:{i}|>.",
                }
                for i in range(16)
            ]

        return []

    def _resolve_kokoro_voice(self, realization: str) -> Any:
        assert self.kokoro is not None
        components = parse_realization(realization)
        if len(components) == 1 and components[0][1] == 1.0:
            return components[0][0]
        total = sum(w for _, w in components)
        if total <= 0:
            raise ValueError(f"blend weights sum to {total}; must be > 0")
        blended = None
        for voice, weight in components:
            style = self.kokoro.get_voice_style(voice)
            term = (weight / total) * style
            blended = term if blended is None else blended + term
        return blended

    def synthesize(
        self,
        engine_id: str,
        text: str,
        voice: str = "",
        lang: str = "en-us",
        speed: float = 1.0,
        style_prompt: str = "",
        speaker_ref_b64: Optional[str] = None,
        speaker_ref_text: Optional[str] = None,
    ) -> Tuple[bytes, Dict[str, Any]]:
        if style_prompt:
            text = f"{style_prompt.strip()} {text}"

        if engine_id == "kokoro":
            if self.kokoro is None:
                raise RuntimeError("Kokoro ONNX engine is not loaded on server")
            chosen = voice.strip() or "af_river"
            voice_arg = self._resolve_kokoro_voice(chosen)
            eff_lang = lang or ("en-gb" if chosen.startswith(("bf_", "bm_")) else "en-us")
            with self.kokoro_lock:
                samples, sample_rate, timing_meta = synthesize_with_timings(
                    self.kokoro,
                    text,
                    voice_arg=voice_arg,
                    speed=max(0.5, min(2.0, float(speed or 1.0))),
                    lang=eff_lang.lower(),
                )
            wav_bytes = float32_to_wav_bytes(samples, sample_rate)
            timing_meta["host"] = self.hostname
            timing_meta["device"] = self.device_label
            timing_meta["engine"] = "kokoro"
            return wav_bytes, timing_meta

        if engine_id not in self.llama_backends:
            raise ValueError(f"Unknown TTS engine on server: {engine_id}")

        backend = self.llama_backends[engine_id]
        cleaned = clean_markdown_for_speech(text) or text.strip()

        if engine_id == "phonon":
            chosen_voice = (voice or "miles").strip()
            # Group into sentence batches so Phonon maintains natural sentence prosody
            # while providing accurate per-sentence closed-caption timing cues.
            raw_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", cleaned) if s.strip()]
            if not raw_sents:
                raw_sents = [cleaned]
            pcm_parts: List[bytes] = []
            clauses: List[Dict[str, Any]] = []
            sr = backend.sample_rate
            sw = 2
            nch = 1
            total_frames = 0

            for idx, sent in enumerate(raw_sents):
                norm_sent = normalize_text_for_phonon(sent)
                chunk_wav = backend.synthesize_utterance(text=norm_sent, voice=chosen_voice)
                if abs(speed - 1.0) > 0.02:
                    scaled = apply_atempo_wav(chunk_wav, speed)
                    if scaled:
                        chunk_wav = scaled
                with wave.open(io.BytesIO(chunk_wav), "rb") as wf:
                    sr = wf.getframerate()
                    sw = wf.getsampwidth()
                    nch = wf.getnchannels()
                    nf = wf.getnframes()
                    pcm_parts.append(wf.readframes(nf))

                start_sec = total_frames / float(sr)
                speech_end_sec = (total_frames + nf) / float(sr)
                pause_frames = int(0.10 * sr) if idx < len(raw_sents) - 1 else 0
                if pause_frames > 0:
                    pcm_parts.append(b"\x00" * (pause_frames * sw * nch))
                total_frames += nf + pause_frames
                end_sec = total_frames / float(sr)
                clauses.append(
                    {
                        "text": sent,
                        "words": sent.split(),
                        "start": round(start_sec, 4),
                        "speech_end": round(speech_end_sec, 4),
                        "end": round(end_sec, 4),
                    }
                )

            out_buf = io.BytesIO()
            with wave.open(out_buf, "wb") as owf:
                owf.setnchannels(nch)
                owf.setsampwidth(sw)
                owf.setframerate(sr)
                for p in pcm_parts:
                    owf.writeframes(p)

            timing_meta = {
                "sample_rate": sr,
                "total_duration": round(total_frames / float(sr), 4),
                "cleaned_text": " ".join(c["text"] for c in clauses),
                "clauses": clauses,
                "host": self.hostname,
                "device": "llama.cpp",
                "engine": "phonon",
            }
            return out_buf.getvalue(), timing_meta

        # Fish Audio S2 Pro or Drama 3
        chosen_voice = (voice or "speaker_0").strip()
        ref_b64 = speaker_ref_b64
        ref_txt = speaker_ref_text

        if chosen_voice.startswith("ref:") and not ref_b64:
            stem = Path(chosen_voice[4:]).name
            ref_wav = self.tts_root_dir / "voices_ref" / f"{stem}.wav"
            if ref_wav.is_file():
                ref_b64 = base64.b64encode(ref_wav.read_bytes()).decode("ascii")
                ref_txt_p = ref_wav.with_suffix(".txt")
                if ref_txt_p.is_file() and not ref_txt:
                    ref_txt = ref_txt_p.read_text(encoding="utf-8").strip()

        spk_idx = 0
        m_spk = re.match(r"^(?:speaker[_:-]?)?(\d+)$", chosen_voice.lower())
        if m_spk:
            spk_idx = int(m_spk.group(1))

        # S2 Pro & Drama 3 use <|speaker:N|> inline tags (omit tag when cloning a ref WAV on S2 Pro)
        raw_paras = [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z\"'])|\n+", cleaned) if s.strip()]
        if not raw_paras:
            raw_paras = [cleaned]
        # Merge short adjacent sentences into ~220-char utterances so 4B/35B AR prosody flows naturally
        batches: List[str] = []
        cur = ""
        for p in raw_paras:
            if cur and len(cur) + len(p) + 1 > 240:
                batches.append(cur)
                cur = p
            else:
                cur = f"{cur} {p}" if cur else p
        if cur:
            batches.append(cur)

        pcm_parts = []
        clauses = []
        sr = backend.sample_rate
        sw = 2
        nch = 1
        total_frames = 0

        for idx, seg in enumerate(batches):
            prompt_seg = seg
            if not ref_b64 and "<|speaker:" not in prompt_seg:
                prompt_seg = f"<|speaker:{spk_idx}|>{prompt_seg}"
            chunk_wav = backend.synthesize_utterance(
                text=prompt_seg,
                voice=None,
                speaker_ref_b64=ref_b64,
                speaker_ref_text=ref_txt,
            )
            if abs(speed - 1.0) > 0.02:
                scaled = apply_atempo_wav(chunk_wav, speed)
                if scaled:
                    chunk_wav = scaled
            with wave.open(io.BytesIO(chunk_wav), "rb") as wf:
                sr = wf.getframerate()
                sw = wf.getsampwidth()
                nch = wf.getnchannels()
                nf = wf.getnframes()
                pcm_parts.append(wf.readframes(nf))

            start_sec = total_frames / float(sr)
            speech_end_sec = (total_frames + nf) / float(sr)
            pause_frames = int(0.10 * sr) if idx < len(batches) - 1 else 0
            if pause_frames > 0:
                pcm_parts.append(b"\x00" * (pause_frames * sw * nch))
            total_frames += nf + pause_frames
            end_sec = total_frames / float(sr)
            clean_seg = re.sub(r"<\|speaker:\d+\|>", "", seg).strip()
            clauses.append(
                {
                    "text": clean_seg,
                    "words": clean_seg.split(),
                    "start": round(start_sec, 4),
                    "speech_end": round(speech_end_sec, 4),
                    "end": round(end_sec, 4),
                }
            )

        out_buf = io.BytesIO()
        with wave.open(out_buf, "wb") as owf:
            owf.setnchannels(nch)
            owf.setsampwidth(sw)
            owf.setframerate(sr)
            for p in pcm_parts:
                owf.writeframes(p)

        timing_meta = {
            "sample_rate": sr,
            "total_duration": round(total_frames / float(sr), 4),
            "cleaned_text": " ".join(c["text"] for c in clauses),
            "clauses": clauses,
            "host": self.hostname,
            "device": "llama.cpp",
            "engine": engine_id,
        }
        return out_buf.getvalue(), timing_meta


class ThreadingHTTP11Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_handler(state: UnifiedTTSState):
    expected_key = os.environ.get("SPEAK_API_KEY", "").strip()

    class UnifiedTTSHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            eprint(f"[tts_server] {self.address_string()} - {fmt % args}")

        def _add_cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

        def _check_auth(self) -> bool:
            if not expected_key:
                return True
            auth = self.headers.get("Authorization", "")
            if auth == f"Bearer {expected_key}":
                return True
            self._send_json(401, {"error": "Unauthorized (invalid or missing Bearer token)"})
            return False

        def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self._add_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> Dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._add_cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "engine": "speak-unified-tts",
                        "host": state.hostname,
                        "device": state.device_label,
                        "active_provider": state.active_provider,
                        "providers": state.providers,
                        "engines": state.get_engines_summary(),
                    },
                )
                return

            if not self._check_auth():
                return

            if path == "/v1/engines":
                self._send_json(200, {"host": state.hostname, "engines": state.get_engines_summary()})
                return

            if path == "/v1/models":
                models = [
                    {
                        "id": e["id"],
                        "object": "model",
                        "owned_by": "speak-lumen",
                        "status": e["status"],
                        "sample_rate": e["sample_rate"],
                    }
                    for e in state.get_engines_summary()
                ]
                self._send_json(200, {"object": "list", "data": models})
                return

            if path == "/v1/voices":
                req_eng = (qs.get("engine", [""])[0] or "").strip().lower()
                if req_eng and req_eng != "all":
                    v_items = state.list_voices_for_engine(req_eng)
                    self._send_json(
                        200,
                        {
                            "engine": req_eng,
                            "voices": [v["id"] for v in v_items],
                            "voice_details": v_items,
                        },
                    )
                else:
                    by_eng: Dict[str, List[Dict[str, Any]]] = {}
                    for eid in ("kokoro", "phonon", "s2-pro", "drama-3"):
                        by_eng[eid] = state.list_voices_for_engine(eid)
                    self._send_json(
                        200,
                        {
                            "voices": [v["id"] for v in by_eng.get("kokoro", [])],
                            "engines": by_eng,
                        },
                    )
                return

            self._send_json(404, {"error": f"not found: {path}"})

        def do_POST(self) -> None:
            if not self._check_auth():
                return
            path = self.path.split("?", 1)[0]
            try:
                body = self._read_json_body()
            except Exception as exc:
                self._send_json(400, {"error": f"invalid JSON body: {exc}"})
                return

            if path == "/v1/speak/synthesize":
                text = str(body.get("text") or "").strip()
                if not text:
                    self._send_json(400, {"error": "empty text"})
                    return
                engine_id = str(body.get("engine") or "kokoro").strip().lower()
                voice = str(body.get("voice") or body.get("realization") or "").strip()
                lang = str(body.get("language_code") or "en-us").strip()
                speed = float(body.get("speed") or 1.0)
                style_prompt = str(body.get("style_prompt") or "").strip()
                ref_b64 = body.get("speaker_ref_b64")
                ref_txt = body.get("speaker_ref_text")

                try:
                    t0 = time.perf_counter()
                    wav_bytes, timing_meta = state.synthesize(
                        engine_id=engine_id,
                        text=text,
                        voice=voice,
                        lang=lang,
                        speed=speed,
                        style_prompt=style_prompt,
                        speaker_ref_b64=ref_b64,
                        speaker_ref_text=ref_txt,
                    )
                    timing_meta["synth_ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
                    timing_raw = json.dumps(timing_meta).encode("utf-8")
                    frame = struct.pack(">I", len(timing_raw)) + timing_raw + wav_bytes

                    dev_hdr = timing_meta.get("device", state.device_label)
                    self.send_response(200)
                    self._add_cors()
                    self.send_header("Content-Type", "application/x-speak-wav+timing")
                    self.send_header("Content-Length", str(len(frame)))
                    self.send_header("X-Kokoro-Host", state.hostname)
                    self.send_header("X-Kokoro-Device", str(dev_hdr))
                    self.send_header("X-Speak-Engine", engine_id)
                    self.end_headers()
                    self.wfile.write(frame)
                except Exception as exc:
                    self._send_json(500, {"error": str(exc)})
                return

            if path == "/v1/audio/speech":
                text = str(body.get("input") or "").strip()
                if not text:
                    self._send_json(400, {"error": "missing input text"})
                    return
                raw_model = str(body.get("model") or "kokoro").strip().lower()
                engine_id = raw_model if raw_model in ("kokoro", "phonon", "s2-pro", "drama-3") else "kokoro"
                voice = str(body.get("voice") or "").strip()
                if engine_id == "kokoro":
                    voice = voice.replace("+", ":1.0,")
                speed = float(body.get("speed") or 1.0)
                try:
                    wav_bytes, timing_meta = state.synthesize(
                        engine_id=engine_id,
                        text=text,
                        voice=voice,
                        speed=speed,
                        speaker_ref_b64=body.get("speaker_ref_b64"),
                        speaker_ref_text=body.get("speaker_ref_text"),
                    )
                    self.send_response(200)
                    self._add_cors()
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(wav_bytes)))
                    self.send_header("X-Kokoro-Host", state.hostname)
                    self.send_header("X-Kokoro-Device", str(timing_meta.get("device", state.device_label)))
                    self.send_header("X-Speak-Engine", engine_id)
                    self.end_headers()
                    self.wfile.write(wav_bytes)
                except Exception as exc:
                    self._send_json(500, {"error": str(exc)})
                return

            self._send_json(404, {"error": f"not found: {path}"})

    return UnifiedTTSHandler


def main() -> None:
    p = argparse.ArgumentParser(description="Unified Multi-Engine Cloudflare-Ready TTS Server for speak")
    p.add_argument("--host", default=os.environ.get("KOKORO_BIND_HOST", "0.0.0.0"))
    p.add_argument("--port", type=int, default=int(os.environ.get("KOKORO_BIND_PORT", "2480")))
    p.add_argument(
        "--model-dir",
        default=os.environ.get("KOKORO_MODEL_DIR", os.path.expanduser("~/.config/speak/models")),
    )
    p.add_argument(
        "--tts-root",
        default=os.environ.get("SPEAK_TTS_ROOT", os.path.expanduser("~/servers/speak-tts")),
    )
    p.add_argument(
        "--llama-bin-dir",
        default=os.environ.get("SPEAK_LLAMA_BIN_DIR", os.path.expanduser("~/servers/llama-qwen4/bin")),
    )
    p.add_argument("--cpu-only", action="store_true", help="Disable GPU providers for Kokoro")
    args = p.parse_args()

    state = UnifiedTTSState(
        kokoro_model_dir=Path(args.model_dir).expanduser().resolve(),
        tts_root_dir=Path(args.tts_root).expanduser().resolve(),
        llama_bin_dir=Path(args.llama_bin_dir).expanduser().resolve(),
        prefer_gpu=not args.cpu_only,
    )
    server = ThreadingHTTP11Server((args.host, args.port), make_handler(state))
    eprint(
        f"[tts_server] listening on http://{args.host}:{args.port} "
        f"(host={state.hostname}, kokoro_provider={state.active_provider})"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        eprint("[tts_server] shutting down")
        server.server_close()


if __name__ == "__main__":
    main()
