import json
import tempfile
import unittest
from pathlib import Path

import voice_catalog as vc


class VoiceCatalogTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg_dir = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_validate_engines_yaml_passes(self) -> None:
        errors = vc.validate_engines_yaml()
        self.assertEqual(errors, [])

    def test_native_voice_and_short_alias_resolution(self) -> None:
        # Exact Kokoro native voice
        r1 = vc.resolve_voice("kokoro", "af_river", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(r1["voice_id"], "af_river")
        self.assertEqual(r1["realization"], "af_river")
        self.assertEqual(r1["language_code"], "en-us")

        # Short friendly alias `river` -> `af_river`
        r2 = vc.resolve_voice("kokoro", "river", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(r2["voice_id"], "af_river")

        # British voice locale comes from engines.yaml (`en-gb`)
        r3 = vc.resolve_voice("kokoro", "daniel", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(r3["voice_id"], "bm_daniel")
        self.assertEqual(r3["language_code"], "en-gb")

        # Phonon voice & S2-Pro numeric speaker shortcut
        r4 = vc.resolve_voice("phonon", "miles", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(r4["voice_id"], "miles")
        r5 = vc.resolve_voice("s2-pro", "3", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(r5["voice_id"], "speaker_3")

    def test_seamless_engine_switching_never_fails_on_other_engines_voice(self) -> None:
        # Simulate user config having Kokoro's `af_river` saved while switching to `phonon` or `s2-pro`
        (self.cfg_dir / "config").write_text("engine=phonon\nvoice=af_river\n", encoding="utf-8")

        res_phonon = vc.resolve_voice("phonon", "", explicit=False, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(res_phonon["voice_id"], "miles")
        self.assertTrue(res_phonon["fallback_used"])

        res_s2 = vc.resolve_voice("s2-pro", "af_river", explicit=False, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(res_s2["voice_id"], "speaker_0")
        self.assertTrue(res_s2["fallback_used"])

        # Explicit invalid `-v` still raises a clear ValueError
        with self.assertRaises(ValueError):
            vc.resolve_voice("phonon", "nonexistent_voice_xyz", explicit=True, config_dir=self.cfg_dir, use_remote=False)

    def test_favorites_and_custom_modified_voices(self) -> None:
        # Favorite voice becomes default pick when no voice.<engine> is set
        now_fav, favs = vc.set_favorite_voice("phonon", "juniper", favorite=True, config_dir=self.cfg_dir)
        self.assertTrue(now_fav)
        self.assertIn("juniper", favs)

        picked = vc.resolve_voice("phonon", "", explicit=False, config_dir=self.cfg_dir, use_remote=False)
        self.assertEqual(picked["voice_id"], "juniper")
        self.assertTrue(picked["is_favorite"])

        # Save a modified Kokoro blend + speed tweak
        saved = vc.save_custom_voice(
            name="Warm River",
            engine="kokoro",
            base="river:0.7,heart:0.3",
            speed=1.06,
            config_dir=self.cfg_dir,
        )
        self.assertEqual(saved["id"], "warm-river")

        resolved = vc.resolve_voice("kokoro", "warm-river", explicit=True, config_dir=self.cfg_dir, use_remote=False)
        self.assertTrue(resolved["is_custom"])
        payload = json.loads(resolved["realization"])
        self.assertEqual(payload["base"], "af_river:0.7,af_heart:0.3")
        self.assertAlmostEqual(payload["speed"], 1.06)

        # Delete custom voice
        self.assertTrue(vc.delete_custom_voice("warm-river", config_dir=self.cfg_dir))
        self.assertEqual(vc.load_user_voices(self.cfg_dir)["custom_voices"], {})


if __name__ == "__main__":
    unittest.main()
