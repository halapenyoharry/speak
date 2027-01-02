#!/usr/bin/env python3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lumen_tts import run_remote_synthesis  # noqa: E402

if __name__ == "__main__":
    run_remote_synthesis("drama-3")
