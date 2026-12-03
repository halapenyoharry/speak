#!/usr/bin/env python3
"""
engines/kokoro_server.py — Remote GPU/CPU HTTP server for `speak` Kokoro TTS.

Designed to run persistently on a fast LAN GPU host (such as `lumen`'s RTX 3090
over 10GbE) while `speak` runs on the user's desktop/laptop (`lothal`).

Exposes:
  - GET  /health               -> JSON health, hostname, active ONNX provider (CUDA/CPU)
  - GET  /v1/voices            -> JSON list of available native voices
  - POST /v1/speak/synthesize  -> Single-round-trip binary frame:
                                  [4-byte uint32 BE timing_json_len][timing_json][wav_bytes]
                                  Supports full N-voice style blends + sample-accurate clause timings.
  - POST /v1/audio/speech      -> OpenAI-compatible audio endpoint (returns lossless WAV).
"""

import argparse
import io
import json
import os
import socket
import struct
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

# Ensure sibling kokoro.py helpers are importable regardless of working directory
THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from kokoro import (  # noqa: E402
    clean_markdown_for_speech,
    parse_realization,
    patch_kokoro_phoneme_split,
    synthesize_with_timings,
)


def eprint(*a, **k):
    print(*a, file=sys.stderr, flush=True, **k)


def preload_nvidia_wheel_libs():
    """When onnxruntime-gpu[cuda,cudnn] is installed via pip/uv in a venv, preload
    bundled CUDA/cuDNN shared libraries so systemd user services work without
    system-wide /usr/local/cuda installations."""
    try:
        import onnxruntime as ort
        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls(cuda=True, cudnn=True, directory="")
    except Exception as exc:
        eprint(f"[kokoro_server] note: ort.preload_dlls warning: {exc}")


def float32_to_wav_bytes(samples: np.ndarray, sample_rate: int = 24000) -> bytes:
    """Encode mono float32 [-1.0, 1.0] samples to 16-bit PCM WAV in memory."""
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


class KokoroEngineState:
    def __init__(self, model_dir: Path, prefer_gpu: bool = True):
        self.model_dir = model_dir
        self.model_path = model_dir / "kokoro-v1.0.onnx"
        self.voices_path = model_dir / "voices-v1.0.bin"
        self.lock = threading.Lock()
        self.hostname = socket.gethostname()
        self.kokoro = None
        self.active_provider = "CPUExecutionProvider"
        self.providers = []
        self._load(prefer_gpu=prefer_gpu)

    def _load(self, prefer_gpu: bool = True):
        if not self.model_path.is_file() or not self.voices_path.is_file():
            raise FileNotFoundError(
                f"Missing Kokoro model files in {self.model_dir} "
                f"(expected kokoro-v1.0.onnx and voices-v1.0.bin)"
            )

        preload_nvidia_wheel_libs()
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        avail = ort.get_available_providers()
        eprint(f"[kokoro_server] available ONNX providers: {avail}")

        desired = []
        if prefer_gpu:
            if "CUDAExecutionProvider" in avail:
                desired.append("CUDAExecutionProvider")
            if "CoreMLExecutionProvider" in avail:
                desired.append("CoreMLExecutionProvider")
        desired.append("CPUExecutionProvider")

        t0 = time.perf_counter()
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess = ort.InferenceSession(
            str(self.model_path),
            sess_options=sess_opts,
            providers=desired,
        )
        if hasattr(Kokoro, "from_session"):
            self.kokoro = Kokoro.from_session(sess, str(self.voices_path))
        else:
            self.kokoro = Kokoro(str(self.model_path), str(self.voices_path))
            self.kokoro.sess = sess
        patch_kokoro_phoneme_split(self.kokoro)
        self.providers = self.kokoro.sess.get_providers()
        self.active_provider = self.providers[0] if self.providers else "CPUExecutionProvider"
        t_load = (time.perf_counter() - t0) * 1000.0
        eprint(
            f"[kokoro_server] loaded model in {t_load:.0f} ms "
            f"(active provider: {self.active_provider})"
        )

        # Warm up GPU/CPU kernels across short and medium clause shapes so first user request is instant
        t_w0 = time.perf_counter()
        with self.lock:
            self.kokoro.create("All systems nominal.", voice="am_puck", speed=1.0, lang="en-us")
            self.kokoro.create(
                "Information has shape, and the shape persists across substrate without drift.",
                voice="af_river",
                speed=1.0,
                lang="en-us",
            )
        t_warm = (time.perf_counter() - t_w0) * 1000.0
        eprint(f"[kokoro_server] warmup inference completed in {t_warm:.0f} ms")

    @property
    def device_label(self) -> str:
        if "CUDA" in self.active_provider:
            return "cuda"
        if "CoreML" in self.active_provider:
            return "coreml"
        return "cpu"

    def list_voices(self) -> list[str]:
        try:
            return sorted(list(self.kokoro.get_voices()))
        except Exception:
            return []

    def resolve_voice_arg(self, realization: str):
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

    def synthesize_speak(self, text: str, realization: str, lang: str = "en-us", speed: float = 1.0):
        voice_arg = self.resolve_voice_arg(realization)
        with self.lock:
            samples, sample_rate, timing_meta = synthesize_with_timings(
                self.kokoro,
                text,
                voice_arg=voice_arg,
                speed=speed,
                lang=(lang or "en-us").lower(),
            )
        wav_bytes = float32_to_wav_bytes(samples, sample_rate)
        timing_meta["host"] = self.hostname
        timing_meta["device"] = self.device_label
        return wav_bytes, timing_meta


class ThreadingHTTP11Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_handler(state: KokoroEngineState):
    class KokoroRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            eprint(f"[kokoro_server] {self.address_string()} - {fmt % args}")

        def _send_json(self, status: int, payload: dict):
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> dict:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "engine": "kokoro",
                        "host": state.hostname,
                        "device": state.device_label,
                        "active_provider": state.active_provider,
                        "providers": state.providers,
                    },
                )
            elif path == "/v1/voices":
                self._send_json(200, {"voices": state.list_voices()})
            elif path == "/v1/models":
                self._send_json(
                    200,
                    {
                        "object": "list",
                        "data": [{"id": "kokoro-v1.0.onnx", "object": "model", "owned_by": "kokoro"}],
                    },
                )
            else:
                self._send_json(404, {"error": f"not found: {path}"})

        def do_POST(self):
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
                realization = str(body.get("realization") or "am_puck").strip()
                lang = str(body.get("language_code") or "en-us").strip()
                speed = float(body.get("speed") or 1.0)

                try:
                    t0 = time.perf_counter()
                    wav_bytes, timing_meta = state.synthesize_speak(
                        text=text, realization=realization, lang=lang, speed=speed
                    )
                    timing_meta["synth_ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
                    timing_raw = json.dumps(timing_meta).encode("utf-8")
                    frame = struct.pack(">I", len(timing_raw)) + timing_raw + wav_bytes

                    self.send_response(200)
                    self.send_header("Content-Type", "application/x-speak-wav+timing")
                    self.send_header("Content-Length", str(len(frame)))
                    self.send_header("X-Kokoro-Host", state.hostname)
                    self.send_header("X-Kokoro-Device", state.device_label)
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
                voice = str(body.get("voice") or "am_puck").strip().replace("+", ":1.0,")
                speed = float(body.get("speed") or 1.0)
                lang = "en-gb" if voice.startswith(("bf_", "bm_")) else "en-us"
                cleaned = clean_markdown_for_speech(text) or text
                try:
                    wav_bytes, _ = state.synthesize_speak(
                        text=cleaned, realization=voice, lang=lang, speed=speed
                    )
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(wav_bytes)))
                    self.send_header("X-Kokoro-Host", state.hostname)
                    self.send_header("X-Kokoro-Device", state.device_label)
                    self.end_headers()
                    self.wfile.write(wav_bytes)
                except Exception as exc:
                    self._send_json(500, {"error": str(exc)})
                return

            self._send_json(404, {"error": f"not found: {path}"})

    return KokoroRequestHandler


def main():
    p = argparse.ArgumentParser(description="Remote GPU/CPU HTTP server for speak Kokoro TTS")
    p.add_argument("--host", default=os.environ.get("KOKORO_BIND_HOST", "0.0.0.0"))
    p.add_argument("--port", type=int, default=int(os.environ.get("KOKORO_BIND_PORT", "2480")))
    p.add_argument(
        "--model-dir",
        default=os.environ.get("KOKORO_MODEL_DIR", os.path.expanduser("~/.config/speak/models")),
    )
    p.add_argument("--cpu-only", action="store_true", help="Disable GPU providers")
    args = p.parse_args()

    state = KokoroEngineState(Path(args.model_dir).expanduser().resolve(), prefer_gpu=not args.cpu_only)
    server = ThreadingHTTP11Server((args.host, args.port), make_handler(state))
    eprint(
        f"[kokoro_server] listening on http://{args.host}:{args.port} "
        f"(host={state.hostname}, provider={state.active_provider})"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        eprint("[kokoro_server] shutting down")
        server.server_close()


if __name__ == "__main__":
    main()
