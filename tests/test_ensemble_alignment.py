from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_alignment as timing
import ensemble_project as project


class ImportTimingTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.paths = [self.root / f"{i}.wav" for i in range(3)]
        self.rate = 16000
        self.v, self.b = np.random.default_rng(73).normal(0, .04, (2, self.rate * 10))
        self.mix = .6 * self.v + .25 * self.b

    def write(self, ref, voice, music):
        for p, data in zip(self.paths, (ref, voice, music)):
            sf.write(p, data, self.rate, subtype="FLOAT")

    def slip(self, x, ms, start=3.94, duration=.125):
        y = x.copy()
        i, count, d = (round(k * self.rate) for k in (start, duration, ms / 1000))
        y[i:i + count] = x[i - d:i - d + count]
        return y

    def test_local_early_and_late_even_without_inserted_silence(self):
        for ms in (-20, 20):
            with self.subTest(ms=ms):
                self.write(self.mix, self.slip(self.v, ms), self.b)
                self.assertEqual(timing.track_alignment.check(*self.paths)["status"], "aligned")
                info = timing.check(*self.paths)
                self.assertEqual(info["status"], "inconsistent")
                self.assertIn("人声", info["reason"])
                self.assertIn("早" if ms < 0 else "晚", info["reason"])
                self.assertEqual(info["local_hint"]["lag_ms"], ms)
                self.assertGreaterEqual(info["local_hint"]["start"], round(3.9 * self.rate))
                self.assertLess(info["local_hint"]["end"], round(4.1 * self.rate))

    def test_import_preserves_media_and_persists_the_first_warning(self):
        self.write(self.mix, self.slip(self.v, 20), self.b)
        ref, voice, backing = self.paths
        before = [project.digest(f) for f in self.paths]
        out = self.root / "new"
        doc = project.create(out, "test", voice, backing, reference=ref)
        self.assertEqual(doc["alignment"]["local_hint"]["track"], "voice")
        self.assertEqual(project.load(out)["alignment"], doc["alignment"])
        self.assertEqual([project.digest(f) for f in self.paths], before)
        self.assertEqual(project.digest(out / "media/voice.wav"), before[1])
        self.assertEqual(doc["backing"]["offset"], 0)
        self.assertTrue(all(t["offset"] == 0 for t in doc["tracks"]))

    def test_second_channel_beyond_block_boundary_and_quiet_tail(self):
        b = np.column_stack([self.b, self.slip(self.b, -20, start=7.95)])
        self.write(self.mix, self.v, b)
        hint = timing.check(*self.paths)["local_hint"]
        self.assertEqual((hint["track"], hint["channel"], hint["lag_ms"]), ("backing", 2, -20))
        quiet = self.v.copy()
        quiet[-self.rate:] *= .001
        self.write(.65 * quiet + .45 * self.b, self.slip(quiet, 20, start=9.875), self.b)
        info = timing.check(*self.paths)
        self.assertEqual(info["local_hint"]["lag_ms"], 20)
        self.assertGreater(info["local_hint"]["start"], self.rate * 9.8)

    def test_intended_offbeat_in_reference_and_processed_vocal_are_not_misreported(self):
        offbeat = np.roll(self.v, self.rate // 8)
        self.write(.8 * offbeat - .5 * self.b, offbeat, self.b)
        self.assertEqual(timing.check(*self.paths)["status"], "aligned")
        wet = self.v + .2 * np.roll(self.v, self.rate // 30)
        self.write(self.mix, wet, self.b)
        self.assertNotIn("local_hint", timing.check(*self.paths))

    def test_does_not_upgrade_old_failures_or_guess_without_reference(self):
        with patch.object(timing, "_probe", side_effect=AssertionError):
            for original in ("uncertain", "shifted", "inconsistent"):
                report = dict(status=original, tracks={})
                with patch.object(timing.track_alignment, "check", return_value=report):
                    self.assertEqual(timing.check(*self.paths), report)
            self.write(self.mix, self.v, self.b)
            with patch.object(timing, "check", side_effect=AssertionError):
                doc = project.create(self.root / "no-reference", "test", *self.paths[1:])
                self.assertEqual(doc["alignment"]["status"], "uncertain")

    def test_repeated_notes_and_correlated_sources_are_not_unique_evidence(self):
        samples = np.arange(self.rate * 4)
        wave = np.sin(samples * 2 * np.pi / 80)
        self.assertIsNone(timing._match(wave, np.roll(wave, 34), self.rate, 5))
        self.assertIsNone(timing._gains(self.mix, self.v, self.v, self.rate))
        self.assertIsNone(timing._gains(self.mix, self.v, self.b * 0, self.rate))
        self.assertIsNone(timing._gains(self.mix, self.v, np.roll(self.b, self.rate), self.rate))

    def test_uniform_gain_and_five_ms_tolerance(self):
        self.write(self.mix, -.23 * self.v, self.b * 2)
        self.assertEqual(timing.check(*self.paths)["status"], "aligned")
        self.write(self.mix, self.slip(self.v, 5), self.b)
        self.assertNotIn("local_hint", timing.check(*self.paths))
