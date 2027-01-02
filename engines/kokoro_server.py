#!/usr/bin/env python3
"""
engines/kokoro_server.py — Entry point compatibility wrapper for `engines/tts_server.py`.

Upgrades existing `speak-kokoro-gpu.service` deployments in place to the Unified
Multi-Engine Cloudflare-Ready `speak` TTS Server (Kokoro + Phonon 31M + Fish Audio S2 Pro + Drama 3).
"""

import sys
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from tts_server import main  # noqa: E402

if __name__ == "__main__":
    main()
