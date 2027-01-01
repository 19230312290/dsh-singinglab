import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_mix as mix
import track_alignment as align


class AlignmentTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.mix, self.voice, self.back, self.destination = (root / f for f in ("mix.wav", "v.wav", "b.wav", "out"))
        self.rate = 16000
        rng = np.random.default_rng(875)
        self.v, self.b = rng.normal(0, .07, (2, self.rate * 5))
        self.save(self.mix, self.v + self.b)
        self.save(self.voice, self.v)
        self.save(self.back, self.b)

    def save(self, path, x):
        sf.write(path, x, self.rate, subtype="FLOAT")

    def check(self, **kwargs):
        return align.check(self.mix, self.voice, self.back, **kwargs)

    def test_direction_tolerance_and_level(self):
        for ms in (0, 4, 5, -8, 20, -160, 245):
            with self.subTest(ms=ms):
                data = np.roll(self.v, ms * 16) * -.3
                if ms > 0:
                    data[:ms * 16] = 0
                if ms < 0:
                    data[ms * 16:] = 0
                self.save(self.voice, data)
                report = self.check()
                self.assertEqual(report["tracks"]["voice"][0]["lag_ms"], ms)
                self.assertEqual(report["tracks"]["backing"][0]["lag_ms"], 0)
                self.assertEqual(report["status"], "aligned" if abs(ms) <= 5 else "shifted")
                json.dumps(report, allow_nan=False)

    def test_right_channel_and_mid_track_slip(self):
        shifted = np.roll(self.b, 480)
        self.save(self.back, np.column_stack((self.b, shifted)))
        self.assertEqual([c["lag_ms"] for c in self.check()["tracks"]["backing"]], [0, 30])
        self.save(self.back, np.r_[self.b[:40000], shifted[40000:]])
        self.assertEqual(self.check()["status"], "inconsistent")

    def test_wrong_reference_short_silence_and_single_tone_are_not_alignment(self):
        self.save(self.voice, np.random.default_rng(8).normal(0, .1, len(self.v)))
        self.assertEqual(self.check()["status"], "uncertain")
        for data in (self.v[:1000], np.zeros(32000), np.sin(np.arange(32000) * 2*np.pi*200/self.rate)):
            for path in (self.mix, self.voice, self.back):
                self.save(path, data)
            self.assertEqual(self.check()["status"], "uncertain")

    def test_bad_input_and_tolerance(self):
        for limit in (-1, 51, np.nan, True):
            with self.assertRaises(ValueError):
                self.check(tolerance_ms=limit)
        self.save(self.back, self.b[:-1])
        with self.assertRaisesRegex(ValueError, "时长"):
            self.check()

    def test_mixer_blocks_shift_and_strict_uncertainty_before_publication(self):
        for x, strict, message in ((np.roll(self.b, -640), False, "早"),
                                   (np.ones_like(self.b)*.1, True, "无法确认")):
            self.save(self.back, x)
            before = self.back.read_bytes()
            with self.assertRaisesRegex(ValueError, message):
                mix.export(self.mix, self.destination, mix.Settings(enabled=True, require_alignment=strict),
                           voice=self.voice, backing=self.back)
            self.assertFalse(self.destination.exists())
            self.assertEqual(self.back.read_bytes(), before)
