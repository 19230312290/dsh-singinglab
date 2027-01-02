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

    def test_silent_backing_does_not_hide_a_slip_in_a_matching_solo(self):
        for lag in (-23, 17):
            with self.subTest(lag=lag):
                moved = self.slip(self.v, lag, duration=.085)
                self.write(-.43 * self.v, moved, np.zeros_like(self.b))
                before = timing.track_alignment.check(*self.paths)
                self.assertEqual(before["status"], "uncertain")
                result = timing.check(*self.paths)
                self.assertEqual(result["status"], "inconsistent")
                hint = result["local_hint"]
                self.assertEqual((hint["track"], hint["lag_ms"]), ("voice", lag))
                self.assertLess(hint["start"], self.rate * 4.025)
                self.assertGreater(hint["end"], self.rate * 3.94)
                self.assertEqual(result["tracks"], before["tracks"])

    def test_solo_evidence_must_be_unique_and_representative(self):
        empty = np.zeros_like(self.b)
        echo = self.v + .15 * np.roll(self.v, 800)
        unrelated = self.b.copy()
        unrelated[self.rate * 3:self.rate * 5] = self.v[self.rate * 3:self.rate * 5]
        self.assertIsNone(timing._solo_gain(unrelated, self.v, self.rate))
        self.assertIsNone(timing._solo_gain(echo, self.v, self.rate))
        self.assertIsNone(timing._solo_gain(empty, empty, self.rate))
        for reference in (self.v, echo, unrelated):
            self.write(reference, self.v, empty)
            result = timing.check(*self.paths)
            self.assertEqual(result["status"], "uncertain")
            self.assertNotIn("local_hint", result)

    def test_solo_hint_survives_import_without_moving_the_original(self):
        self.write(self.v * .55, self.slip(self.v, 20, duration=.085), self.b * 0)
        before = [project.digest(f) for f in self.paths]
        ref, voice, backing = self.paths
        root = self.root / "solo"
        project.create(root, "solo", voice, backing, reference=ref)
        doc = project.load(root)
        self.assertEqual(doc["alignment"]["local_hint"]["lag_ms"], 20)
        self.assertEqual(doc["backing"]["offset"], 0)
        self.assertTrue(all(t["offset"] == 0 for t in doc["tracks"]))
        self.assertEqual([project.digest(f) for f in self.paths], before)

    def test_quiet_voice_slip_under_mild_master_compression(self):
        voice = self.v.copy()
        voice[self.rate * 3:self.rate * 5] *= .018
        reference = np.arctan(2 * (.8 * voice + 1.7 * self.b)) / 2
        for lag in (-27, 19):
            with self.subTest(lag=lag):
                self.write(reference, self.slip(voice, lag), self.b)
                originals = [project.digest(p) for p in self.paths]
                with patch.object(timing, "_linearize", return_value=None):
                    self.assertNotIn("local_hint", timing.check(*self.paths))
                result = timing.check(*self.paths)
                self.assertEqual(result["status"], "inconsistent")
                hint = result["local_hint"]
                self.assertEqual((hint["track"], hint["lag_ms"]), ("voice", lag))
                self.assertLess(hint["start"], round(self.rate * 4.065))
                self.assertGreater(hint["end"], round(self.rate * 3.94))
                self.assertEqual([project.digest(p) for p in self.paths], originals)

    def test_reference_fit_cross_checks_untouched_windows_and_fails_closed(self):
        factors = (.6, .25)
        self.assertIsNone(timing._linearize(self.mix, self.v, self.b, self.rate, factors))
        limited = np.tanh(self.mix)
        self.assertIsNotNone(timing._linearize(limited, self.v, self.b, self.rate, factors))
        alternating = limited.copy()
        indices = np.arange(len(limited)) // (self.rate // 4) % 2 == 1
        alternating[indices] = self.mix[indices] * .96
        self.assertIsNone(timing._linearize(alternating, self.v, self.b, self.rate, factors))
        with patch.object(np.linalg, "lstsq", side_effect=np.linalg.LinAlgError):
            self.assertIsNone(timing._linearize(limited, self.v, self.b, self.rate, factors))
        self.write(limited, self.v, self.b)
        self.assertEqual(timing.check(*self.paths)["status"], "aligned")

    def test_compressed_reference_already_contains_the_offbeat(self):
        moved = self.slip(self.v, 27)
        self.write(np.tanh(.6 * moved + .25 * self.b), moved, self.b)
        self.assertEqual(timing.check(*self.paths)["status"], "aligned")
        self.write(self.mix, moved, self.b)
        with patch.object(timing, "_linearize", side_effect=AssertionError):
            self.assertEqual(timing.check(*self.paths)["local_hint"]["lag_ms"], 27)

    def test_delayed_bleed_in_reference_does_not_prove_misalignment(self):
        voice = self.v.copy()
        n = self.rate * 3
        voice[:n] = .08 * np.roll(self.b, round(.126 * self.rate))[:n]
        dry = .74 * voice + .62 * self.b
        for signal in (dry, np.tanh(dry)):
            self.write(signal, voice, self.b)
            basic = timing.track_alignment.check(*self.paths)
            self.assertEqual(basic["status"], "inconsistent")
            result = timing.check(*self.paths)
            self.assertEqual(result["status"], "uncertain")
            self.assertEqual(result["original_status"], basic["status"])
            self.assertEqual(result["tracks"], basic["tracks"])
            self.assertIn("有分歧", result["reason"])
        root = self.root / "conflict"
        ref, v, b = self.paths
        saved = project.create(root, "demo", v, b, reference=ref)
        self.assertEqual(saved["alignment"], result)
        self.assertTrue(project.timing_warning(project.load(root)))
        self.assertEqual(saved["backing"]["offset"], 0)

    def test_conflict_needs_every_sample_of_each_channel(self):
        voice = self.v.copy()
        n = self.rate * 3
        voice[:n] = .08 * np.roll(self.b, round(.126 * self.rate))[:n]
        dry = .74 * voice + .62 * self.b
        edited = voice.copy()
        edited[-1] += .00001
        for ref, stem in ((dry, edited), (dry, np.column_stack((voice, edited))),
                          (dry, self.slip(voice, -20, start=9.8)), (np.clip(dry, -.07, .07), voice)):
            self.write(ref, stem, self.b)
            self.assertFalse(timing._same_mix(*self.paths))
            self.assertEqual(timing.check(*self.paths)["status"], "inconsistent")
        self.assertIsNone(timing._mix_ratio(dry, self.v, np.zeros_like(self.b)))
        self.assertIsNone(timing._mix_ratio(self.v, self.v, -self.v))
