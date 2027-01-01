import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_compressor as comp


class CompressorTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.voice = self.root / "原件.wav"
        self.rate = 40000
        t = np.arange(self.rate * 2 + 7) / self.rate
        self.x = np.where((t >= .4) & (t < 1.4), .5, .02) * np.sin(2*np.pi*400*t)
        self.save(self.x)

    def save(self, x):
        sf.write(self.voice, x, self.rate, subtype="FLOAT")

    def run_effect(self, name, **params):
        path = self.root / name
        report = comp.export(self.voice, path, enabled=True, **params)
        self.assertEqual(json.loads((path / "report.json").read_text()), report)
        out, rate = sf.read(path / "voice.wav")
        self.assertEqual(rate, self.rate)
        self.assertEqual(len(out), len(self.x))
        return out, report

    def test_default_and_unity_chain_copy_files_without_ffmpeg(self):
        before = self.voice.read_bytes()
        with patch.object(comp.mix, "measure", side_effect=AssertionError("unexpected meter")):
            for i, settings in enumerate(({}, {"enabled": True, "ratio": 1})):
                dest = self.root / str(i)
                self.assertTrue(comp.export(self.voice, dest, **settings)["bypass"])
                self.assertEqual((dest / "voice.wav").read_bytes(), before)

    def test_steady_ratio_under_threshold_and_unchanged_silence(self):
        self.x[-5000:] = 0
        self.save(self.x)
        out, stats = self.run_effect("压缩", ratio=2., threshold_db=-21.)
        expected = (20*np.log10(.5 / np.sqrt(2)) + 21) / 2
        self.assertAlmostEqual(stats["max_reduction_db"], expected, delta=.01)
        np.testing.assert_array_equal(out[:15000], self.x[:15000].astype("float32"))
        self.assertTrue(np.all(out[-5000:] == 0))
        gain = out[38000:50000] / .5
        self.assertAlmostEqual(-20*np.log10(abs(gain).max()), expected, delta=.01)
        # 第 40960 个采样跨过约一秒的缓冲边界，不应重置包络。
        self.assertAlmostEqual(out[40960]/self.x[40960], 10**(-expected/20), delta=.001)

    def test_attack_and_release_work_in_opposite_directions(self):
        quick, _ = self.run_effect("fast", attack_ms=2, release_ms=30)
        slow, _ = self.run_effect("slow", attack_ms=80, release_ms=500)
        self.assertLess(abs(quick[16825]), abs(slow[16825]))
        self.assertGreater(abs(quick[60025]), abs(slow[60025]))
        self.assertTrue(np.allclose(quick[38000:45000], slow[38000:45000], atol=.001))

    def test_stereo_link_no_delay_at_44100_hz_and_partial_end(self):
        self.rate = 44100
        self.x = np.linspace(-.5, .5, 106987)
        self.x[78412:] = 0
        self.x[-1] = .125
        self.save(np.column_stack((self.x, -self.x / 8)))
        out, _ = self.run_effect("stereo")
        np.testing.assert_array_equal(out[:, 0], -8*out[:, 1])
        np.testing.assert_array_equal(out[:, 0] != 0, self.x != 0)
        self.assertGreater(out[-1, 0], 0)

    def test_makeup_has_peak_protection_and_no_new_clipped_samples(self):
        out, report = self.run_effect("gain", ratio=1, makeup_db=12)
        self.assertLess(report["trim_db"], 0)
        self.assertLessEqual(report["after"]["dbtp"], -1)
        self.assertLessEqual(np.max(abs(out)), 10**(-1/20))
        self.assertEqual(report["after"]["full_scale_samples"], 0)
        gain = 10**((12+report["trim_db"])/20)
        np.testing.assert_allclose(out, self.x*gain, atol=1e-7)

    def test_cli_replays_settings_and_protects_existing_results(self):
        before = self.voice.read_bytes()
        y, _ = self.run_effect("first", threshold_db=-23, ratio=3, makeup_db=1.2)
        cmd = [sys.executable, "-B", comp.__file__, self.voice, self.root / "again",
               "--config", self.root / "first/report.json"]
        subprocess.run(cmd, capture_output=True, check=True)
        file = self.root / "again/voice.wav"
        x, rate = sf.read(file)
        self.assertEqual(rate, self.rate)
        np.testing.assert_array_equal(y, x)
        snapshot = file.read_bytes()
        self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
        self.assertEqual(snapshot, file.read_bytes())
        self.assertEqual(before, self.voice.read_bytes())

    def test_failure_never_publishes_partial_audio(self):
        for kwargs in (dict(enabled=1), dict(threshold_db=-61), dict(ratio=.1), dict(ratio=True),
                       dict(attack_ms=0), dict(release_ms=float("nan")), dict(makeup_db=float("inf"))):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                comp.export(self.voice, self.root / "bad", **kwargs)
        with patch.object(comp.mix, "measure", side_effect=RuntimeError("meter")), self.assertRaises(RuntimeError):
            self.run_effect("bad")
        for samples in (np.zeros(0), np.zeros(4000), np.full(8000, np.nan), np.ones((30, 3))):
            self.save(samples)
            with self.assertRaises(ValueError):
                self.run_effect("bad")
        self.assertEqual(list(self.root.iterdir()), [self.voice])
