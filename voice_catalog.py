#!/usr/bin/env python3
"""
voice_catalog.py — Native engine voice discovery, Favorites (★), Custom / Modified
Voices (✦), and seamless cross-engine voice resolution for `speak` and `web_ui.py`.

Retires cross-platform persona gating (`voices.yaml` lock-in) so:
  1. Every engine reports its real available voices (live from `/v1/voices` on the
     configured unified TTS server when reachable, merged with `engines.yaml`).
  2. Users can mark liked voices as Favorites (`★`) and save Custom / Modified
     Voices (`✦` blends, speed tweaks, delivery prefixes, or reference WAV clones)
     in `~/.config/speak/user_voices.json`.
  3. Switching engines (`speak set engine phonon`, `-e s2-pro`, Web UI dropdown,
     or VS Code picker) automatically picks a valid preferred/favorite/default voice
     for that engine instead of failing on another engine's voice name—while still
     resolving friendly short aliases (`river` -> `af_river`, `puck` -> `am_puck` /
     `Puck`, `0` -> `speaker_0`) and legacy `voices.yaml` names for compatibility.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_ENGINES_YAML = BASE_DIR / "engines.yaml"
DEFAULT_VOICES_YAML = BASE_DIR / "voices.yaml"

ENGINE_ANSI_COLORS: Dict[str, int] = {
    "kokoro": 36,
    "phonon": 32,
    "s2-pro": 35,
    "drama-3": 33,
    "gemini": 34,
    "gcloud": 34,
    "bark": 31,
}

ANSI_TO_HEX: Dict[int, str] = {
    31: "#ff6b6b",
    32: "#51cf66",
    33: "#fcc419",
    34: "#5c7cfa",
    35: "#cc5de8",
    36: "#00f5d4",
}


def get_config_dir(config_dir: Optional[Path] = None) -> Path:
    if config_dir is not None:
        return Path(config_dir)
    env_dir = os.environ.get("SPEAK_CONFIG_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    return Path.home() / ".config" / "speak"


def read_speak_config(config_dir: Optional[Path] = None) -> Dict[str, str]:
    cdir = get_config_dir(config_dir)
    cfg_file = cdir / "config"
    out: Dict[str, str] = {}
    if not cfg_file.is_file():
        return out
    try:
        for line in cfg_file.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            out[k.strip()] = v.strip()
    except Exception:
        pass
    return out


def resolve_tts_url(config: Optional[Dict[str, str]] = None, config_dir: Optional[Path] = None) -> str:
    for env_key in ("SPEAK_TTS_URL", "SPEAK_KOKORO_URL"):
        v = os.environ.get(env_key, "").strip()
        if v:
            if v.lower() in ("local", "off", "none", "false"):
                return ""
            return normalize_server_url(v)
    cfg = config if config is not None else read_speak_config(config_dir)
    for key in ("tts_url", "kokoro_url", "kokoro_host"):
        val = (cfg.get(key) or "").strip()
        if val and val.lower() not in ("local", "off", "none", "false"):
            return normalize_server_url(val)
    return ""


def normalize_server_url(raw: str) -> str:
    u = raw.strip().rstrip("/")
    for suffix in ("/v1/speak/synthesize", "/v1/audio/speech", "/v1"):
        if u.endswith(suffix):
            u = u[: -len(suffix)]
            break
    if u and not u.startswith(("http://", "https://")):
        u = "http://" + u
    return u.rstrip("/")


def load_yaml_file(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    with open(path, "r", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def load_user_voices(config_dir: Optional[Path] = None) -> Dict[str, Any]:
    cdir = get_config_dir(config_dir)
    uv_path = cdir / "user_voices.json"
    default_payload: Dict[str, Any] = {"favorites": {}, "custom_voices": {}}
    if not uv_path.is_file():
        return default_payload
    try:
        raw = json.loads(uv_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return default_payload
        favs = raw.get("favorites")
        cust = raw.get("custom_voices")
        return {
            "favorites": favs if isinstance(favs, dict) else {},
            "custom_voices": cust if isinstance(cust, dict) else {},
        }
    except Exception:
        return default_payload


def save_user_voices(data: Dict[str, Any], config_dir: Optional[Path] = None) -> Path:
    cdir = get_config_dir(config_dir)
    cdir.mkdir(parents=True, exist_ok=True)
    uv_path = cdir / "user_voices.json"
    clean = {
        "favorites": data.get("favorites") if isinstance(data.get("favorites"), dict) else {},
        "custom_voices": data.get("custom_voices") if isinstance(data.get("custom_voices"), dict) else {},
    }
    fd, tmp = tempfile.mkstemp(dir=str(cdir), suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(clean, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, uv_path)
    return uv_path


def set_favorite_voice(
    engine: str,
    voice_id: str,
    favorite: Optional[bool] = None,
    config_dir: Optional[Path] = None,
) -> Tuple[bool, List[str]]:
    """Add, remove, or toggle (`favorite=None`) a favorite voice for `engine`."""
    data = load_user_voices(config_dir)
    favs_by_eng: Dict[str, List[str]] = data.setdefault("favorites", {})
    cur = [str(x) for x in (favs_by_eng.get(engine) or []) if str(x).strip()]
    exists = any(x.lower() == voice_id.lower() for x in cur)
    target_state = (not exists) if favorite is None else bool(favorite)

    if target_state and not exists:
        cur.append(voice_id)
    elif not target_state and exists:
        cur = [x for x in cur if x.lower() != voice_id.lower()]

    favs_by_eng[engine] = cur
    save_user_voices(data, config_dir)
    return target_state, cur


def slugify_custom_name(raw_name: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9_-]+", "-", raw_name.strip().lower()).strip("-_")
    if not s:
        raise ValueError("Custom voice name must contain letters or digits.")
    return s


def save_custom_voice(
    name: str,
    engine: str,
    base: str = "",
    speed: float = 1.0,
    prefix: str = "",
    ref_wav: str = "",
    ref_text: str = "",
    label: str = "",
    description: str = "",
    language_code: str = "",
    favorite: bool = True,
    config_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    slug = slugify_custom_name(name)
    spd = round(max(0.5, min(2.0, float(speed or 1.0))), 3)
    base_clean = base.strip()
    prefix_clean = prefix.strip()
    ref_wav_clean = ref_wav.strip()
    ref_text_clean = ref_text.strip()

    if not base_clean and not ref_wav_clean:
        raise ValueError("Custom voice requires either a base voice/blend or a reference WAV file.")

    summary_parts: List[str] = []
    if base_clean:
        summary_parts.append(base_clean)
    if ref_wav_clean:
        summary_parts.append(f"clone:{Path(ref_wav_clean).name}")
    if abs(spd - 1.0) > 0.01:
        summary_parts.append(f"{spd:g}x")
    if prefix_clean:
        summary_parts.append(f"prefix:{prefix_clean[:28]}")

    entry = {
        "id": slug,
        "name": label.strip() or name.strip() or slug,
        "engine": engine.strip().lower(),
        "base": base_clean,
        "speed": spd,
        "prefix": prefix_clean,
        "ref_wav": ref_wav_clean,
        "ref_text": ref_text_clean,
        "language_code": language_code.strip(),
        "description": description.strip() or " · ".join(summary_parts),
        "updated_at": int(time.time()),
    }

    data = load_user_voices(config_dir)
    data.setdefault("custom_voices", {})[slug] = entry
    if favorite:
        favs = [str(x) for x in (data.setdefault("favorites", {}).get(entry["engine"]) or [])]
        if not any(x.lower() == slug for x in favs):
            favs.insert(0, slug)
            data["favorites"][entry["engine"]] = favs
    save_user_voices(data, config_dir)
    return entry


def delete_custom_voice(name: str, config_dir: Optional[Path] = None) -> bool:
    slug = slugify_custom_name(name)
    data = load_user_voices(config_dir)
    cust = data.get("custom_voices") or {}
    removed = False
    for k in list(cust.keys()):
        if k.lower() == slug.lower():
            del cust[k]
            removed = True
    if removed:
        for eng, fav_list in list((data.get("favorites") or {}).items()):
            data["favorites"][eng] = [x for x in fav_list if str(x).lower() != slug.lower()]
        save_user_voices(data, config_dir)
    return removed


def fetch_remote_catalog(
    tts_url: str,
    config_dir: Optional[Path] = None,
    refresh: bool = False,
    timeout: float = 0.75,
) -> Dict[str, Any]:
    """Query `/v1/engines` and `/v1/voices` from the unified TTS server with a 60s disk cache."""
    if not tts_url:
        return {}
    cdir = get_config_dir(config_dir)
    cache_file = cdir / "remote_voices_cache.json"
    now = time.time()

    if not refresh and cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if (
                isinstance(cached, dict)
                and cached.get("tts_url") == tts_url
                and now - float(cached.get("fetched_at") or 0) < 45.0
            ):
                return cached
        except Exception:
            pass

    headers: Dict[str, str] = {}
    api_key = os.environ.get("SPEAK_API_KEY", "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    engines_payload: Dict[str, Any] = {}
    voices_payload: Dict[str, Any] = {}
    try:
        req_e = urllib.request.Request(f"{tts_url}/v1/engines", headers=headers, method="GET")
        with urllib.request.urlopen(req_e, timeout=timeout) as resp_e:
            engines_payload = json.loads(resp_e.read().decode("utf-8", errors="replace"))
        req_v = urllib.request.Request(f"{tts_url}/v1/voices", headers=headers, method="GET")
        with urllib.request.urlopen(req_v, timeout=timeout) as resp_v:
            voices_payload = json.loads(resp_v.read().decode("utf-8", errors="replace"))
    except Exception:
        # Return stale cache if server is temporarily unreachable
        if cache_file.is_file():
            try:
                stale = json.loads(cache_file.read_text(encoding="utf-8"))
                if isinstance(stale, dict) and stale.get("tts_url") == tts_url:
                    stale["offline_cached"] = True
                    return stale
            except Exception:
                pass
        return {}

    result = {
        "tts_url": tts_url,
        "fetched_at": now,
        "host": engines_payload.get("host") or "",
        "engines": {
            e["id"]: e
            for e in (engines_payload.get("engines") or [])
            if isinstance(e, dict) and e.get("id")
        },
        "voices_by_engine": voices_payload.get("engines") if isinstance(voices_payload.get("engines"), dict) else {},
    }
    try:
        cdir.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(json.dumps(result, indent=2), encoding="utf-8")
    except Exception:
        pass
    return result


def pretty_kokoro_label(vid: str) -> str:
    if "_" in vid and len(vid.split("_", 1)[0]) == 2:
        short = vid.split("_", 1)[1].replace("_", " ").title()
        return f"{short} ({vid})"
    return vid


def build_engine_voices(
    engine_id: str,
    engines_data: Optional[Dict[str, Any]] = None,
    user_voices: Optional[Dict[str, Any]] = None,
    remote_catalog: Optional[Dict[str, Any]] = None,
    config_dir: Optional[Path] = None,
    engines_yaml_path: Path = DEFAULT_ENGINES_YAML,
) -> List[Dict[str, Any]]:
    """Return sorted list of available voices for `engine_id`:
    Favorites (`★`) & Custom (`✦`) first, followed by native voices."""
    edata = engines_data if engines_data is not None else load_yaml_file(engines_yaml_path)
    uv = user_voices if user_voices is not None else load_user_voices(config_dir)
    einfo = ((edata.get("engines") or {}).get(engine_id)) or {}
    native_map: Dict[str, Any] = einfo.get("native_voices") or {}
    default_lang = str(einfo.get("default_language_code") or "en-us")
    default_voice = str(einfo.get("default_voice") or "")

    fav_ids_lower = {str(x).lower() for x in ((uv.get("favorites") or {}).get(engine_id) or [])}
    ansi_code = ENGINE_ANSI_COLORS.get(engine_id, 36)
    hex_color = ANSI_TO_HEX.get(ansi_code, "#00f5d4")

    by_id: Dict[str, Dict[str, Any]] = {}

    # 1. Static native catalog from engines.yaml
    for vid, meta in native_map.items():
        m = meta if isinstance(meta, dict) else {}
        disp = m.get("name") or (pretty_kokoro_label(vid) if engine_id == "kokoro" else vid)
        is_fav = vid.lower() in fav_ids_lower
        by_id[vid] = {
            "id": vid,
            "name": str(disp),
            "engine": engine_id,
            "language_code": str(m.get("language_code") or default_lang),
            "style": str(m.get("style") or "Native"),
            "description": str(m.get("description") or ""),
            "is_favorite": is_fav,
            "is_custom": False,
            "is_default": vid.lower() == default_voice.lower(),
            "glyph": "★" if is_fav else "●",
            "ansi_color": 33 if is_fav else ansi_code,
            "hex_color": "#fcc419" if is_fav else hex_color,
        }

    # 2. Live remote voices from `/v1/voices` (adds any new model voices or `ref:*` clones)
    if remote_catalog:
        remote_list = (remote_catalog.get("voices_by_engine") or {}).get(engine_id) or []
        for rv in remote_list:
            if not isinstance(rv, dict) or not rv.get("id"):
                continue
            rvid = str(rv["id"])
            existing = by_id.get(rvid)
            is_fav = rvid.lower() in fav_ids_lower
            if existing:
                if not existing["description"] and rv.get("description"):
                    existing["description"] = str(rv["description"])
                if existing["style"] == "Native" and rv.get("style"):
                    existing["style"] = str(rv["style"])
            else:
                by_id[rvid] = {
                    "id": rvid,
                    "name": str(rv.get("name") or rvid),
                    "engine": engine_id,
                    "language_code": str(rv.get("language_code") or default_lang),
                    "style": str(rv.get("style") or "Live"),
                    "description": str(rv.get("description") or ""),
                    "is_favorite": is_fav,
                    "is_custom": rvid.startswith("ref:"),
                    "is_default": rvid.lower() == default_voice.lower(),
                    "glyph": "★" if is_fav else ("✦" if rvid.startswith("ref:") else "●"),
                    "ansi_color": 33 if is_fav else ansi_code,
                    "hex_color": "#fcc419" if is_fav else hex_color,
                }

    # 3. User-defined Custom / Modified Voices (`✦`) for this engine
    custom_items: List[Dict[str, Any]] = []
    for slug, cmeta in (uv.get("custom_voices") or {}).items():
        if not isinstance(cmeta, dict):
            continue
        if str(cmeta.get("engine") or "").lower() != engine_id.lower():
            continue
        is_fav = slug.lower() in fav_ids_lower
        custom_items.append(
            {
                "id": slug,
                "name": str(cmeta.get("name") or slug),
                "engine": engine_id,
                "language_code": str(cmeta.get("language_code") or default_lang),
                "style": "Modified Voice",
                "description": str(cmeta.get("description") or ""),
                "is_favorite": is_fav,
                "is_custom": True,
                "is_default": slug.lower() == default_voice.lower(),
                "glyph": "★" if is_fav else "✦",
                "ansi_color": 33 if is_fav else 35,
                "hex_color": "#fcc419" if is_fav else "#cc5de8",
                "custom_spec": {
                    "base": cmeta.get("base", ""),
                    "speed": float(cmeta.get("speed") or 1.0),
                    "prefix": cmeta.get("prefix", ""),
                    "ref_wav": cmeta.get("ref_wav", ""),
                    "ref_text": cmeta.get("ref_text", ""),
                },
            }
        )

    native_items = list(by_id.values())

    def sort_key(item: Dict[str, Any]) -> Tuple[int, int, int, str]:
        return (
            0 if item["is_favorite"] else 1,
            0 if item["is_custom"] else 1,
            0 if item["is_default"] else 1,
            item["id"].lower(),
        )

    combined = custom_items + native_items
    combined.sort(key=sort_key)
    return combined


def _match_short_alias(
    engine_id: str,
    token: str,
    voices_by_lower: Dict[str, Dict[str, Any]],
    legacy_personas: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    want = token.strip().lower()
    if not want:
        return None
    if want in voices_by_lower:
        return voices_by_lower[want]

    # Kokoro prefix convenience (`river` -> `af_river`, `puck` -> `am_puck`, `daniel` -> `bm_daniel`)
    if engine_id == "kokoro":
        for pfx in (
            "af_", "am_", "bf_", "bm_", "ef_", "em_", "ff_",
            "hf_", "hm_", "if_", "im_", "jf_", "jm_", "pf_", "pm_", "zf_", "zm_",
        ):
            cand = f"{pfx}{want}"
            if cand in voices_by_lower:
                return voices_by_lower[cand]

    # Phonon friendly short names (`aldric` -> `master_aldric`, `silas` -> `captain_silas_blackwater`)
    if engine_id == "phonon":
        norm_want = want.replace("-", "_")
        if norm_want in voices_by_lower:
            return voices_by_lower[norm_want]
        phonon_shortcuts = {
            "aldric": "master_aldric",
            "silas": "captain_silas_blackwater",
            "elodie": "elodie_rose",
            "mortlake": "old_mortlake",
            "morwenna": "morwenna_of_the_deep",
            "fennick": "fennick_the_young_elf",
            "vyrmathrax": "vyrmathrax_the_ancient",
            "grub": "grub_the_ogre",
            "snow_queen": "the_snow_queen",
            "bramwell": "sir_bramwell",
        }
        if norm_want in phonon_shortcuts and phonon_shortcuts[norm_want] in voices_by_lower:
            return voices_by_lower[phonon_shortcuts[norm_want]]

    # Fish Audio S2 Pro / Drama 3 numeric or `speaker0` alias -> `speaker_0`
    if engine_id in ("s2-pro", "drama-3"):
        m = re.match(r"^(?:speaker[_:-]?|character[_:-]?)?(\d+)$", want)
        if m:
            cand = f"speaker_{int(m.group(1))}"
            if cand in voices_by_lower:
                return voices_by_lower[cand]

    # Google Cloud Chirp 3 HD short name (`puck` -> `en-US-Chirp3-HD-Puck`)
    if engine_id == "gcloud":
        cand = f"en-us-chirp3-hd-{want}"
        if cand in voices_by_lower:
            return voices_by_lower[cand]

    # Suno Bark short speaker number (`6` or `speaker_6` -> `v2/en_speaker_6`)
    if engine_id == "bark":
        m = re.match(r"^(?:v2/)?(?:en_)?(?:speaker[_:-]?)?(\d+)$", want)
        if m:
            cand = f"v2/en_speaker_{int(m.group(1))}"
            if cand in voices_by_lower:
                return voices_by_lower[cand]

    # Strip Kokoro prefix when switching from Kokoro to Gemini/Phonon (`am_puck` -> `puck` -> `Puck`, `am_adam` -> `adam`)
    for pfx in ("af_", "am_", "bf_", "bm_"):
        if want.startswith(pfx):
            stripped = want[len(pfx):]
            if stripped in voices_by_lower:
                return voices_by_lower[stripped]
            if engine_id == "gcloud" and f"en-us-chirp3-hd-{stripped}" in voices_by_lower:
                return voices_by_lower[f"en-us-chirp3-hd-{stripped}"]

    # Legacy `voices.yaml` persona compatibility bridge (e.g. `.project-bible.json` `speak_voice: "charon"`)
    if legacy_personas and want in legacy_personas:
        p_entry = legacy_personas.get(want) or {}
        r_entry = (p_entry.get("realizations") or {}).get(engine_id)
        if isinstance(r_entry, dict):
            if "voice" in r_entry:
                rv = str(r_entry["voice"]).lower()
                if rv in voices_by_lower:
                    return voices_by_lower[rv]
            elif "blend" in r_entry and engine_id == "kokoro":
                comps = r_entry["blend"]
                if isinstance(comps, list) and comps:
                    blend_spec = ",".join(f"{c['voice']}:{c['weight']}" for c in comps)
                    first_v = str(comps[0]["voice"]).lower()
                    lang = voices_by_lower.get(first_v, {}).get("language_code", "en-us")
                    return {
                        "id": blend_spec,
                        "name": f"{want} ({'+'.join(str(c['voice']) for c in comps)})",
                        "engine": "kokoro",
                        "language_code": lang,
                        "style": p_entry.get("style", "Blend"),
                        "description": p_entry.get("intent", ""),
                        "is_favorite": False,
                        "is_custom": True,
                        "glyph": p_entry.get("glyph", "✦"),
                        "ansi_color": int(p_entry.get("color", 36)),
                    }
    return None


def _encode_custom_realization(engine_id: str, spec: Dict[str, Any], voices_by_lower: Dict[str, Dict[str, Any]]) -> Tuple[str, str]:
    """Build the adapter `--realization` payload and `language_code` for a custom voice."""
    raw_base = str(spec.get("base") or "").strip()
    resolved_base = raw_base
    lang = str(spec.get("language_code") or "").strip()

    if engine_id == "kokoro" and raw_base:
        norm_base, norm_lang, _ = _try_resolve_kokoro_blend_or_single(raw_base, voices_by_lower)
        if norm_base:
            resolved_base = norm_base
            if not lang:
                lang = norm_lang
    elif raw_base:
        matched = _match_short_alias(engine_id, raw_base, voices_by_lower)
        if matched:
            resolved_base = matched["id"]
            if not lang:
                lang = matched.get("language_code", "")

    spd = float(spec.get("speed") or 1.0)
    pfx = str(spec.get("prefix") or "").strip()
    ref_wav = str(spec.get("ref_wav") or "").strip()
    ref_text = str(spec.get("ref_text") or "").strip()

    # For Kokoro pure blends with 1.0x speed and no prefix, pass plain blend spec
    if engine_id == "kokoro" and abs(spd - 1.0) <= 0.01 and not pfx and not ref_wav:
        return resolved_base, (lang or "en-us")

    payload: Dict[str, Any] = {"base": resolved_base, "speed": spd}
    if pfx:
        payload["prefix"] = pfx
    if ref_wav:
        payload["ref_wav"] = ref_wav
    if ref_text:
        payload["ref_text"] = ref_text
    if lang:
        payload["language_code"] = lang
    return json.dumps(payload, separators=(",", ":")), (lang or "en-us")


def _try_resolve_kokoro_blend_or_single(
    raw_spec: str,
    voices_by_lower: Dict[str, Dict[str, Any]],
) -> Tuple[Optional[str], str, str]:
    """Support ad-hoc Kokoro blends on the CLI like `-v af_river:0.7,af_heart:0.3`,
    `-v river:0.7,heart:0.3`, or `-v river+heart`."""
    s = raw_spec.strip()
    if "+" in s and ":" not in s and "," not in s:
        parts = [p.strip() for p in s.split("+") if p.strip()]
        if len(parts) >= 2:
            s = ",".join(f"{p}:1.0" for p in parts)

    if ":" not in s and "," not in s:
        m = _match_short_alias("kokoro", s, voices_by_lower)
        if not m or m.get("is_custom"):
            return None, "en-us", ""
        return m["id"], m.get("language_code", "en-us"), m["id"]

    pairs: List[Tuple[str, float]] = []
    first_lang = "en-us"
    for idx, chunk in enumerate(s.split(",")):
        chunk = chunk.strip()
        if not chunk:
            continue
        if ":" in chunk:
            v_tok, w_tok = chunk.rsplit(":", 1)
            weight = float(w_tok)
        else:
            v_tok, weight = chunk, 1.0
        matched = _match_short_alias("kokoro", v_tok.strip(), voices_by_lower)
        if not matched or matched.get("is_custom"):
            return None, "en-us", ""
        if idx == 0:
            first_lang = matched.get("language_code", "en-us")
        pairs.append((matched["id"], weight))

    if not pairs:
        return None, "en-us", ""
    realization = ",".join(f"{vid}:{w:g}" for vid, w in pairs)
    badge = "+".join(vid for vid, _ in pairs) + (" blend" if len(pairs) > 1 else "")
    return realization, first_lang, badge


def pick_default_voice_for_engine(
    engine_id: str,
    voices: List[Dict[str, Any]],
    config: Dict[str, str],
    engine_default: str,
) -> Dict[str, Any]:
    voices_by_lower = {v["id"].lower(): v for v in voices}

    # 1. Per-engine saved preferred voice (`voice.<engine>`)
    per_eng = (config.get(f"voice.{engine_id}") or "").strip()
    if per_eng:
        m = _match_short_alias(engine_id, per_eng, voices_by_lower)
        if m:
            return m

    # 2. First starred favorite (`★`) on this engine
    fav = next((v for v in voices if v.get("is_favorite")), None)
    if fav:
        return fav

    # 3. Engine's declared `default_voice`
    if engine_default and engine_default.lower() in voices_by_lower:
        return voices_by_lower[engine_default.lower()]

    # 4. First available voice
    if voices:
        return voices[0]

    return {
        "id": engine_default or "default",
        "name": engine_default or "default",
        "engine": engine_id,
        "language_code": "en-us",
        "style": "Default",
        "is_favorite": False,
        "is_custom": False,
        "glyph": "●",
        "ansi_color": ENGINE_ANSI_COLORS.get(engine_id, 36),
    }


def resolve_voice(
    engine_id: str,
    requested_voice: str = "",
    explicit: bool = False,
    config_dir: Optional[Path] = None,
    engines_yaml_path: Path = DEFAULT_ENGINES_YAML,
    voices_yaml_path: Path = DEFAULT_VOICES_YAML,
    use_remote: bool = True,
) -> Dict[str, Any]:
    """Resolve `(engine_id, requested_voice)` into a concrete adapter realization.

    When `explicit=False` (voice came from general config or another engine's default),
    an unrecognised voice seamlessly falls back to `engine_id`'s per-engine saved voice,
    favorite voice, or `default_voice` so switching engines never fails!
    When `explicit=True` (user passed `-v <name>`), an unknown voice raises `ValueError`.
    """
    edata = load_yaml_file(engines_yaml_path)
    engines_map = edata.get("engines") or {}
    if engine_id not in engines_map:
        raise ValueError(
            f"Invalid engine '{engine_id}'. Available engines: {', '.join(engines_map.keys())}"
        )

    einfo = engines_map[engine_id]
    cfg = read_speak_config(config_dir)
    uv = load_user_voices(config_dir)
    tts_url = resolve_tts_url(cfg, config_dir) if use_remote else ""
    remote_cat = fetch_remote_catalog(tts_url, config_dir=config_dir) if tts_url else {}

    voices = build_engine_voices(
        engine_id=engine_id,
        engines_data=edata,
        user_voices=uv,
        remote_catalog=remote_cat,
        config_dir=config_dir,
        engines_yaml_path=engines_yaml_path,
    )
    voices_by_lower = {v["id"].lower(): v for v in voices}
    legacy_personas = (load_yaml_file(voices_yaml_path).get("personas")) or {}
    engine_default = str(einfo.get("default_voice") or "")

    # Candidate voice string: explicit `-v` > `voice.<engine>` > legacy `voice`/`persona`
    cand = requested_voice.strip()
    if not cand:
        cand = (cfg.get(f"voice.{engine_id}") or cfg.get("voice") or cfg.get("persona") or "").strip()

    chosen_item: Optional[Dict[str, Any]] = None
    fallback_used = False

    if cand:
        # Check if cand is a custom voice defined on a DIFFERENT engine
        all_custom = uv.get("custom_voices") or {}
        other_custom = next(
            (
                c
                for k, c in all_custom.items()
                if k.lower() == cand.lower() and str(c.get("engine", "")).lower() != engine_id.lower()
            ),
            None,
        )
        if other_custom and explicit:
            other_eng = other_custom.get("engine")
            raise ValueError(
                f"Custom voice '{cand}' belongs to engine '{other_eng}' (active engine is '{engine_id}'). "
                f"Use '-e {other_eng} -v {cand}' or pick a '{engine_id}' voice."
            )

        # Direct ad-hoc Kokoro blend (`river:0.7,heart:0.3` or `af_river+af_heart`)
        if engine_id == "kokoro" and (":" in cand or "," in cand or "+" in cand):
            try:
                b_real, b_lang, b_badge = _try_resolve_kokoro_blend_or_single(cand, voices_by_lower)
            except ValueError as exc:
                raise ValueError(f"Invalid Kokoro blend '{cand}': {exc}") from exc
            if b_real:
                return {
                    "engine": engine_id,
                    "voice_id": b_real,
                    "realization": b_real,
                    "language_code": b_lang,
                    "badge": b_badge,
                    "glyph": "✦",
                    "ansi_color": 35,
                    "style": "Custom Blend",
                    "is_favorite": False,
                    "is_custom": True,
                    "fallback_used": False,
                }

        chosen_item = _match_short_alias(engine_id, cand, voices_by_lower, legacy_personas=legacy_personas)

        if chosen_item is None:
            if explicit:
                sample_ids = ", ".join(v["id"] for v in voices[:8])
                raise ValueError(
                    f"Voice '{cand}' is not available on engine '{engine_id}'. "
                    f"Available on {engine_id}: {sample_ids}{'...' if len(voices) > 8 else ''} "
                    f"(run 'speak voices {engine_id}' to see all)."
                )
            fallback_used = True

    if chosen_item is None:
        chosen_item = pick_default_voice_for_engine(engine_id, voices, cfg, engine_default)

    if chosen_item.get("is_custom") and isinstance(chosen_item.get("custom_spec"), dict):
        realization, lang = _encode_custom_realization(engine_id, chosen_item["custom_spec"], voices_by_lower)
        spec = chosen_item["custom_spec"]
        desc_bits = [str(spec.get("base") or "clone")]
        if abs(float(spec.get("speed") or 1.0) - 1.0) > 0.01:
            desc_bits.append(f"{float(spec['speed']):g}x")
        badge = f"{chosen_item['id']} ({', '.join(desc_bits)})"
    else:
        realization = chosen_item["id"]
        lang = chosen_item.get("language_code") or str(einfo.get("default_language_code") or "en-us")
        badge = chosen_item["id"]

    return {
        "engine": engine_id,
        "voice_id": chosen_item["id"],
        "realization": realization,
        "language_code": lang,
        "badge": badge,
        "glyph": chosen_item.get("glyph") or "●",
        "ansi_color": int(chosen_item.get("ansi_color") or ENGINE_ANSI_COLORS.get(engine_id, 36)),
        "style": chosen_item.get("style") or "",
        "is_favorite": bool(chosen_item.get("is_favorite")),
        "is_custom": bool(chosen_item.get("is_custom")),
        "fallback_used": fallback_used,
    }


def build_full_schema_catalog(
    config_dir: Optional[Path] = None,
    engines_yaml_path: Path = DEFAULT_ENGINES_YAML,
    refresh_remote: bool = False,
) -> Dict[str, Any]:
    """Assemble full engines + native/custom/favorite voices catalog for `web_ui.py` and CLI."""
    edata = load_yaml_file(engines_yaml_path)
    cfg = read_speak_config(config_dir)
    uv = load_user_voices(config_dir)
    tts_url = resolve_tts_url(cfg, config_dir)
    remote_cat = fetch_remote_catalog(tts_url, config_dir=config_dir, refresh=refresh_remote) if tts_url else {}
    remote_engines = remote_cat.get("engines") or {}

    engines_out: List[Dict[str, Any]] = []
    voices_by_engine: Dict[str, List[Dict[str, Any]]] = {}

    for eid, einfo in (edata.get("engines") or {}).items():
        vlist = build_engine_voices(
            engine_id=eid,
            engines_data=edata,
            user_voices=uv,
            remote_catalog=remote_cat,
            config_dir=config_dir,
            engines_yaml_path=engines_yaml_path,
        )
        voices_by_engine[eid] = vlist
        r_meta = remote_engines.get(eid) or {}
        default_v = pick_default_voice_for_engine(
            eid, vlist, cfg, str(einfo.get("default_voice") or "")
        )["id"]

        status = r_meta.get("status")
        if not status:
            if einfo.get("deployment") == "remote-server":
                status = "remote-unconfigured" if not tts_url else "ready"
            else:
                status = "ready"

        engines_out.append(
            {
                "id": eid,
                "label": einfo.get("label", eid),
                "deployment": einfo.get("deployment", ""),
                "capabilities": einfo.get("capabilities", []),
                "ui_features": einfo.get("ui_features", []),
                "models": list((einfo.get("models") or {}).keys()),
                "default_voice": default_v,
                "declared_default_voice": einfo.get("default_voice", default_v),
                "status": status,
                "resident": bool(r_meta.get("resident", False)),
                "download_pct": r_meta.get("download_pct"),
                "sample_rate": r_meta.get("sample_rate") or (44100 if eid in ("s2-pro", "drama-3") else 24000),
                "voice_count": len(vlist),
                "favorite_count": sum(1 for v in vlist if v.get("is_favorite")),
                "custom_count": sum(1 for v in vlist if v.get("is_custom")),
            }
        )

    return {
        "tts_url": tts_url,
        "remote_host": remote_cat.get("host") or "",
        "engines": engines_out,
        "voices_by_engine": voices_by_engine,
        "favorites": uv.get("favorites") or {},
        "custom_voices": uv.get("custom_voices") or {},
    }


def validate_engines_yaml(engines_yaml_path: Path = DEFAULT_ENGINES_YAML) -> List[str]:
    errors: List[str] = []
    try:
        engines = load_yaml_file(engines_yaml_path)
    except Exception as exc:
        return [f"engines.yaml is not valid YAML: {exc}"]

    if not isinstance(engines, dict):
        return ["engines.yaml: top-level must be a mapping"]

    opt = engines.get("optimizer")
    if not isinstance(opt, dict):
        errors.append("engines.yaml: missing top-level `optimizer` section")
    else:
        for k in ("model", "auth", "provides_capability"):
            if k not in opt:
                errors.append(f"engines.yaml: optimizer missing `{k}`")

    eng_map = engines.get("engines")
    if not isinstance(eng_map, dict) or not eng_map:
        errors.append("engines.yaml: missing `engines` mapping")
        return errors

    valid_formats = {"pcm-s16le-24k-mono", "linear16", "wav"}
    valid_billing = {"tokens", "characters", "none"}

    for name, e in eng_map.items():
        if not isinstance(e, dict):
            errors.append(f"engines.yaml: engine `{name}` must be a mapping")
            continue
        for f in (
            "label", "deployment", "auth", "capabilities", "default_model", "models",
            "output_format", "needs_transcode", "billing_unit", "max_in_flight",
            "default_voice", "native_voices", "preconditions",
        ):
            if f not in e:
                errors.append(f"engines.yaml: engine `{name}` missing field `{f}`")
        if e.get("deployment") == "cloud-api" and not e.get("endpoint"):
            errors.append(f"engines.yaml: cloud engine `{name}` missing `endpoint`")
        if e.get("output_format") not in valid_formats:
            errors.append(f"engines.yaml: engine `{name}` invalid output_format `{e.get('output_format')}`")
        if e.get("billing_unit") not in valid_billing:
            errors.append(f"engines.yaml: engine `{name}` invalid billing_unit `{e.get('billing_unit')}`")
        models = e.get("models")
        if not isinstance(models, dict) or e.get("default_model") not in models:
            errors.append(f"engines.yaml: engine `{name}` default_model not in models")
        nv = e.get("native_voices")
        if not isinstance(nv, dict) or not nv:
            errors.append(f"engines.yaml: engine `{name}` native_voices must be non-empty")
        elif e.get("default_voice") not in nv:
            errors.append(
                f"engines.yaml: engine `{name}` default_voice `{e.get('default_voice')}` not in native_voices"
            )
    return errors


# ── CLI subcommands invoked by `./speak` ─────────────────────────────
def _cli_main() -> int:
    parser = argparse.ArgumentParser(description="speak native voice catalog & favorites helper")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_val = sub.add_parser("validate")
    p_val.add_argument("--engines-yaml", default=str(DEFAULT_ENGINES_YAML))

    p_res = sub.add_parser("resolve")
    p_res.add_argument("--engine", required=True)
    p_res.add_argument("--voice", default="")
    p_res.add_argument("--explicit", action="store_true")
    p_res.add_argument("--no-remote", action="store_true")

    p_list = sub.add_parser("list")
    p_list.add_argument("--engine", default="kokoro")
    p_list.add_argument("--all", action="store_true")
    p_list.add_argument("--fav", action="store_true")
    p_list.add_argument("--custom", action="store_true")
    p_list.add_argument("--refresh", action="store_true")
    p_list.add_argument("--json", action="store_true")

    p_fav = sub.add_parser("fav")
    p_fav.add_argument("action", choices=["list", "add", "rm", "toggle"])
    p_fav.add_argument("--engine", required=True)
    p_fav.add_argument("--voice", default="")

    p_cust = sub.add_parser("custom")
    p_cust.add_argument("action", choices=["list", "save", "rm"])
    p_cust.add_argument("--name", default="")
    p_cust.add_argument("--engine", default="kokoro")
    p_cust.add_argument("--base", default="")
    p_cust.add_argument("--speed", type=float, default=1.0)
    p_cust.add_argument("--prefix", default="")
    p_cust.add_argument("--ref-wav", default="")
    p_cust.add_argument("--ref-text", default="")
    p_cust.add_argument("--label", default="")
    p_cust.add_argument("--description", default="")

    args = parser.parse_args()

    if args.cmd == "validate":
        errs = validate_engines_yaml(Path(args.engines_yaml))
        if errs:
            print("\n".join(errs))
            return 2
        return 0

    if args.cmd == "resolve":
        try:
            res = resolve_voice(
                engine_id=args.engine,
                requested_voice=args.voice,
                explicit=args.explicit,
                use_remote=not args.no_remote,
            )
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        # Line-oriented output consumed by bash `speak`
        print(res["voice_id"])
        print(res["realization"])
        print(res["language_code"])
        print(res["badge"])
        print(res["glyph"])
        print(res["ansi_color"])
        print("1" if res["fallback_used"] else "0")
        return 0

    is_tty = sys.stderr.isatty()
    BOLD = "\033[1m" if is_tty else ""
    DIM = "\033[2m" if is_tty else ""
    RESET = "\033[0m" if is_tty else ""
    GREEN = "\033[32m" if is_tty else ""
    YELLOW = "\033[33m" if is_tty else ""
    CYAN = "\033[36m" if is_tty else ""
    MAGENTA = "\033[35m" if is_tty else ""

    if args.cmd == "list":
        cat = build_full_schema_catalog(refresh_remote=args.refresh)
        if args.json:
            print(json.dumps(cat, indent=2))
            return 0

        engines_to_show = [e["id"] for e in cat["engines"]] if args.all else [args.engine]
        if cat["tts_url"]:
            host_note = f" ({cat['remote_host']})" if cat["remote_host"] else ""
            print(f"  {DIM}TTS server: {cat['tts_url']}{host_note}{RESET}", file=sys.stderr)

        for eid in engines_to_show:
            emeta = next((e for e in cat["engines"] if e["id"] == eid), None)
            if not emeta:
                print(f"Unknown engine: {eid}", file=sys.stderr)
                return 1
            vlist = cat["voices_by_engine"].get(eid) or []
            if args.fav:
                vlist = [v for v in vlist if v.get("is_favorite")]
            if args.custom:
                vlist = [v for v in vlist if v.get("is_custom")]

            status_badge = f"{GREEN}● ready{RESET}"
            if emeta["status"] == "downloading":
                pct = emeta.get("download_pct")
                pct_s = f" {pct}%" if pct is not None else ""
                status_badge = f"{YELLOW}↓ downloading{pct_s}{RESET}"
            elif emeta["status"] != "ready":
                status_badge = f"{DIM}○ {emeta['status']}{RESET}"

            print(
                f"\n  {BOLD}{CYAN}{eid}{RESET} — {BOLD}{emeta['label']}{RESET}  {status_badge}  "
                f"{DIM}({emeta['voice_count']} voices · default: {emeta['default_voice']}){RESET}",
                file=sys.stderr,
            )
            print(f"  {DIM}{'─' * 68}{RESET}", file=sys.stderr)
            if not vlist:
                print(f"    {DIM}(no matching voices){RESET}", file=sys.stderr)
                continue
            for v in vlist:
                vid = v["id"]
                glyph = f"{YELLOW}★{RESET}" if v["is_favorite"] else (
                    f"{MAGENTA}✦{RESET}" if v["is_custom"] else f"{DIM}·{RESET}"
                )
                def_tag = f" {GREEN}← preferred{RESET}" if vid == emeta["default_voice"] else ""
                style = v.get("style") or ""
                desc = v.get("description") or ""
                if len(desc) > 54:
                    desc = desc[:51] + "..."
                print(
                    f"    {glyph} {BOLD}{vid:<24}{RESET} {DIM}{style:<18}{RESET} {DIM}{desc}{RESET}{def_tag}",
                    file=sys.stderr,
                )
        print(
            f"\n  {DIM}Like a voice: speak fav add <voice>  ·  Modify/blend: speak custom save <name> --base ...{RESET}\n",
            file=sys.stderr,
        )
        return 0

    if args.cmd == "fav":
        if args.action == "list":
            cat = build_full_schema_catalog()
            any_found = False
            for e in cat["engines"]:
                eid = e["id"]
                favs = [v for v in (cat["voices_by_engine"].get(eid) or []) if v.get("is_favorite")]
                if favs:
                    any_found = True
                    names = ", ".join(v["id"] for v in favs)
                    print(f"  {YELLOW}★{RESET} {BOLD}{eid:<10}{RESET} {names}", file=sys.stderr)
            if not any_found:
                print(f"  {DIM}No favorite voices marked yet. Run: speak fav add <voice>{RESET}", file=sys.stderr)
            return 0

        if not args.voice.strip():
            print("Voice ID is required (e.g. speak fav add af_river)", file=sys.stderr)
            return 1
        try:
            resolved = resolve_voice(args.engine, args.voice, explicit=True)
            vid = resolved["voice_id"]
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 1

        fav_arg: Optional[bool] = None
        if args.action == "add":
            fav_arg = True
        elif args.action == "rm":
            fav_arg = False
        now_fav, _ = set_favorite_voice(args.engine, vid, favorite=fav_arg)
        if now_fav:
            print(f"  {YELLOW}★{RESET} Marked {BOLD}{vid}{RESET} ({args.engine}) as a favorite voice.", file=sys.stderr)
        else:
            print(f"  {DIM}☆{RESET} Removed {BOLD}{vid}{RESET} ({args.engine}) from favorites.", file=sys.stderr)
        return 0

    if args.cmd == "custom":
        if args.action == "list":
            uv = load_user_voices()
            cust = uv.get("custom_voices") or {}
            if not cust:
                print(
                    f"  {DIM}No custom/modified voices saved yet. Example:\n"
                    f"  speak custom save warm-river --engine kokoro --base af_river:0.7,af_heart:0.3 --speed 1.04{RESET}",
                    file=sys.stderr,
                )
                return 0
            for slug, item in cust.items():
                eng = item.get("engine", "kokoro")
                desc = item.get("description", "")
                print(f"  {MAGENTA}✦{RESET} {BOLD}{slug:<18}{RESET} [{eng}]  {DIM}{desc}{RESET}", file=sys.stderr)
            return 0

        if args.action == "rm":
            if not args.name.strip():
                print("Custom voice name is required (speak custom rm <name>)", file=sys.stderr)
                return 1
            if delete_custom_voice(args.name):
                print(f"  {GREEN}✓{RESET} Removed custom voice {BOLD}{args.name}{RESET}.", file=sys.stderr)
                return 0
            print(f"Custom voice '{args.name}' not found.", file=sys.stderr)
            return 1

        if args.action == "save":
            if not args.name.strip():
                print("Custom voice name is required (speak custom save <name> --base ...)", file=sys.stderr)
                return 1
            try:
                entry = save_custom_voice(
                    name=args.name,
                    engine=args.engine,
                    base=args.base,
                    speed=args.speed,
                    prefix=args.prefix,
                    ref_wav=args.ref_wav,
                    ref_text=args.ref_text,
                    label=args.label,
                    description=args.description,
                )
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 1
            print(
                f"  {MAGENTA}✦{RESET} Saved custom voice {BOLD}{entry['id']}{RESET} "
                f"for {BOLD}{entry['engine']}{RESET} ({entry['description']}).",
                file=sys.stderr,
            )
            return 0

    return 0


if __name__ == "__main__":
    sys.exit(_cli_main())
