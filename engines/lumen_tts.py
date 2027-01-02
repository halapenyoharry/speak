#!/usr/bin/env python3
"""
engines/lumen_tts.py — Client adapter for `speak` remote/unified TTS engines
(`phonon`, `s2-pro`, `drama-3`, and custom/modified remote voices).

Conforms to engines/CONTRACT.md:
  printf '%s' "$text" | python3 engines/lumen_tts.py \
      --engine <phonon|s2-pro|drama-3|kokoro> \
      --realization <voice_or_json_spec> \
      --output <WAV> [--language-code <LC>] [--model <M>]
"""

import argparse
import base64
import json
import os
import struct
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def eprint(*a, **k):
    print(*a, file=sys.stderr, **k)


def resolve_tts_server_url() -> str:
    for env_key in ("SPEAK_TTS_URL", "SPEAK_KOKORO_URL"):
        v = os.environ.get(env_key, "").strip()
        if v and v.lower() not in ("local", "off", "none", "false"):
            return v.rstrip("/")
    cfg_path = os.path.expanduser("~/.config/speak/config")
    if os.path.isfile(cfg_path):
        found_kokoro = ""
        try:
            with open(cfg_path, encoding="utf-8") as fh:
                for line in fh:
                    s = line.strip()
                    if not s or s.startswith("#") or "=" not in s:
                        continue
                    k, val = s.split("=", 1)
                    k = k.strip()
                    val = val.strip()
                    if k == "tts_url" and val and val.lower() not in ("local", "off", "none", "false"):
                        return val.rstrip("/")
                    if k == "kokoro_url" and val and val.lower() not in ("local", "off", "none", "false"):
                        found_kokoro = val.rstrip("/")
        except Exception:
            pass
        if found_kokoro:
            return found_kokoro
    return ""


def normalize_base_url(raw_url: str) -> str:
    u = raw_url.strip().rstrip("/")
    for suffix in ("/v1/speak/synthesize", "/v1/audio/speech", "/v1"):
        if u.endswith(suffix):
            u = u[: -len(suffix)]
            break
    if u and not u.startswith(("http://", "https://")):
        u = "http://" + u
    return u.rstrip("/")


def unpack_realization(raw: str) -> dict:
    """Support either a plain voice string ('miles') or a JSON-encoded custom voice spec."""
    s = raw.strip()
    if s.startswith("{") and s.endswith("}"):
        try:
            d = json.loads(s)
            if isinstance(d, dict):
                return d
        except Exception:
            pass
    return {"voice": s}


def run_remote_synthesis(default_engine: str | None = None) -> None:
    p = argparse.ArgumentParser(description="Remote unified TTS adapter for speak")
    p.add_argument("--engine", default=default_engine or "phonon")
    p.add_argument("--realization", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--language-code", dest="language_code", default="en-us")
    p.add_argument("--model", default=None)
    p.add_argument("--tts-url", dest="tts_url", default=None)
    p.add_argument("--text", default=None)
    args = p.parse_args()

    out = args.output
    err_path = out + ".err"
    tokens_path = out + ".tokens"

    def fail(msg: str) -> None:
        try:
            with open(err_path, "w", encoding="utf-8") as f:
                f.write(f"CHUNK_ERROR:{msg}\n")
        except Exception:
            pass
        eprint(f"  \033[31m✗ {msg}\033[0m")
        sys.exit(1)

    text = args.text if args.text is not None else sys.stdin.read()
    if not text.strip():
        fail("empty chunk text")

    base_url = normalize_base_url(args.tts_url or resolve_tts_server_url())
    if not base_url:
        fail(
            f"Engine '{args.engine}' requires a configured TTS server URL "
            "(run: speak set tts_url http://<host>:2480)"
        )

    spec = unpack_realization(args.realization)
    payload: dict = {
        "engine": args.engine,
        "text": text.strip(),
        "voice": str(spec.get("base") or spec.get("voice") or "").strip(),
        "language_code": spec.get("language_code") or args.language_code or "en-us",
        "speed": float(spec.get("speed") or 1.0),
    }
    if spec.get("prefix"):
        payload["style_prompt"] = str(spec["prefix"])

    ref_wav = spec.get("ref_wav")
    if ref_wav:
        ref_p = Path(os.path.expanduser(str(ref_wav)))
        if not ref_p.is_file():
            fail(f"Custom voice reference WAV not found: {ref_p}")
        payload["speaker_ref_b64"] = base64.b64encode(ref_p.read_bytes()).decode("ascii")
        if spec.get("ref_text"):
            payload["speaker_ref_text"] = str(spec["ref_text"])

    headers = {"Content-Type": "application/json"}
    api_key = os.environ.get("SPEAK_API_KEY", "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(
        f"{base_url}/v1/speak/synthesize",
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=240.0) as resp:
            frame = resp.read()
            hdr_host = resp.headers.get("X-Kokoro-Host") or (urllib.parse.urlparse(base_url).hostname or "remote")
            hdr_dev = resp.headers.get("X-Kokoro-Device") or args.engine

        if len(frame) < 8:
            fail("truncated binary response from TTS server")
        json_len = struct.unpack(">I", frame[:4])[0]
        timing_meta = json.loads(frame[4 : 4 + json_len].decode("utf-8"))
        wav_bytes = frame[4 + json_len :]

        with open(out, "wb") as wf:
            wf.write(wav_bytes)
        with open(tokens_path, "w", encoding="utf-8") as tf:
            tf.write(f"{hdr_host}:{hdr_dev}")
        with open(out + ".timing.json", "w", encoding="utf-8") as jf:
            json.dump(timing_meta, jf)
        if os.path.exists(err_path):
            os.remove(err_path)
    except urllib.error.HTTPError as he:
        detail = ""
        try:
            err_json = json.loads(he.read().decode("utf-8", errors="replace"))
            detail = err_json.get("error") or str(err_json)
        except Exception:
            detail = f"HTTP {he.code}"
        fail(detail)
    except Exception as exc:
        fail(f"TTS server {base_url} request failed: {exc}")


if __name__ == "__main__":
    run_remote_synthesis()
