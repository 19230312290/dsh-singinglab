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

    def test_last_half_second_and_large_local_offset_stop_export(self):
        for start, stop, ms in ((4.5, 5, 40), (0, 2, 400)):
            with self.subTest(start=start):
                i, j = round(start * self.rate), round(stop * self.rate)
                data = self.v.copy()
                gap = ms * 16
                data[i:i+gap], data[i+gap:j] = 0, self.v[i:j-gap]
                self.save(self.voice, data)
                report = self.check()
                self.assertEqual(report["status"], "inconsistent")
                detail = report["tracks"]["voice"][0]["detail"]
                self.assertEqual(detail["first_ms"], start * 1000)
                self.assertEqual(detail["lag_ms"], ms)
                with self.assertRaisesRegex(ValueError, "不一致"):
                    mix.export(self.mix, self.destination, mix.Settings(enabled=True, require_alignment=True),
                               voice=self.voice, backing=self.back)
                self.assertFalse(self.destination.exists())

    def test_half_second_slip_across_two_second_window_boundary(self):
        data = self.v.copy()
        i, j = round(1.75 * self.rate), round(2.25 * self.rate)
        data[i:j] = np.r_[np.zeros(640), data[i:j-640]]
        self.save(self.voice, data)
        result = self.check()
        self.assertEqual(result["status"], "inconsistent")
        info = result["tracks"]["voice"][0]["detail"]
        self.assertLessEqual(abs(info["first_ms"] - 1750), 125)
        self.assertEqual(info["lag_ms"], 40)

    def test_drift_between_broad_windows_is_detected(self):
        # Two seconds of content entirely between the first two coarse windows.
        def pad(x):
            data = np.zeros(70 * self.rate)
            data[:self.rate] = x[:self.rate]
            data[4*self.rate:6*self.rate] = x[self.rate:3*self.rate]
            data[-2*self.rate:] = x[-2*self.rate:]
            return data
        self.save(self.mix, pad(self.v + self.b))
        self.save(self.back, pad(self.b))
        data = pad(self.v)
        self.save(self.voice, data)
        self.assertEqual(self.check()["status"], "aligned")
        i, j = 4*self.rate, 6*self.rate
        data[i:j] = np.r_[np.zeros(640), data[i:j-640]]
        self.save(self.voice, data)
        report = self.check()
        self.assertEqual(report["status"], "inconsistent")
        first = report["tracks"]["voice"][0]["detail"]["first_ms"]
        self.assertLessEqual(abs(first - 4000), 125)
        self.assertIn(f"{first / 1000:g} 秒", align.describe(report))

    def test_long_silent_intro_low_level_and_coverage(self):
        quiet = np.zeros(90 * self.rate)
        self.save(self.mix, np.r_[quiet, self.v + self.b])
        self.save(self.back, np.r_[quiet, self.b])
        self.save(self.voice, np.r_[quiet, np.zeros(640), self.v[:-640]])
        r = self.check()
        self.assertEqual(r["status"], "shifted")
        self.assertEqual(r["tracks"]["voice"][0]["lag_ms"], 40)
        self.save(self.voice, np.r_[quiet, self.v * 1e-7])
        r = self.check()
        self.assertEqual(r["status"], "uncertain")
        self.assertEqual(r["tracks"]["voice"][0]["detail"]["active"], 0)
        self.assertIn("足够响", align.describe(r))
        json.dumps(r, allow_nan=False)

    def test_relative_skew_and_common_offsets(self):
        self.save(self.voice, np.roll(self.v, 64))
        self.save(self.back, np.roll(self.b, -64))
        r = self.check()
        self.assertEqual(r["status"], "shifted")
        self.assertEqual(r["relative_lag_ms"], [8.])
        self.assertIn("相差 8 毫秒", align.describe(r))
        self.assertEqual(self.check(tolerance_ms=8)["status"], "aligned")
        self.save(self.back, np.roll(self.b, 64))
        self.assertEqual(self.check()["status"], "aligned")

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
