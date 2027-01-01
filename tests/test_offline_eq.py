import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from scipy.signal import sosfilt
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_eq as eq


class EqualizerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "人声.wav"
        self.out = self.root / "另存"
        self.rate = 44100
        self.t = np.arange(2 * self.rate) / self.rate
        self.tone = np.sin(2 * np.pi * self.t * 1500)
        sf.write(self.source, .1 * self.tone, self.rate, subtype="PCM_24")

    def test_off_and_flat_copy_every_byte_without_meter(self):
        with patch.object(eq, "measure", side_effect=AssertionError("不应调用 FFmpeg")):
            for i, options in enumerate(({}, dict(high_db=6), dict(enabled=True))):
                out = self.root / str(i)
                report = eq.export(self.source, out, **options)
                self.assertTrue(report["bypass"])
                self.assertEqual(self.source.read_bytes(), (out / "voice.wav").read_bytes())

    def test_separate_gain_at_three_frequencies(self):
        frequencies = [40, 2400, 16000]
        x = sum(.04 * np.sin(2 * np.pi * f * self.t) for f in frequencies)
        sf.write(self.source, x, self.rate, subtype="FLOAT")
        report = eq.export(self.source, self.out, enabled=True, low_db=-6, mid_db=4, mid_hz=2400, high_db=5)
        y, rate = sf.read(self.out / "voice.wav")
        self.assertEqual((len(y), rate, report["trim_db"]), (len(x), self.rate, 0.))
        levels = abs(np.fft.rfft(y[-rate:]))[frequencies] * (2 / rate)
        np.testing.assert_allclose(20 * np.log10(levels / .04), [-6, 4, 5], atol=.35)

    def test_stereo_linked_trim_and_filter_state_survive_block_boundary(self):
        x = .86 * self.tone
        source = np.column_stack((x, -.25 * x))
        source[eq.BLOCK - 1] = [.2, .1]
        source[-1] = [.15, .11]
        sf.write(self.source, source, self.rate, subtype="DOUBLE")
        original = self.source.read_bytes()
        info = eq.export(self.source, self.out, enabled=True, mid_db=12, ceiling_dbtp=-3)
        samples, sr = sf.read(self.out / "voice.wav")
        self.assertEqual((sr, samples.shape), (self.rate, source.shape))
        expected = sosfilt(eq._filters(sr, 0, 12, 0, 1500), source, axis=0)
        self.assertLess(info["trim_db"], -10)
        self.assertLessEqual(info["after"]["dbtp"], -3)
        self.assertFalse(info["after"]["full_scale_samples"])
        np.testing.assert_allclose(samples, expected * 10 ** (info["trim_db"] / 20), atol=1e-7)
        self.assertEqual(self.source.read_bytes(), original)
        self.assertEqual({p.name for p in self.out.iterdir()}, {"voice.wav", "report.json"})

    def test_cli_report_replays_exact_samples(self):
        command = [sys.executable, "-B", eq.__file__, self.source, self.out, "--enable", "--mid-db", "2"]
        subprocess.run(command, check=True, capture_output=True)
        saved = json.loads((self.out / "report.json").read_text())
        self.assertFalse(saved["bypass"])
        repeat = self.root / "重放"
        self.assertEqual(eq.export(self.source, repeat, **saved["settings"]), saved)
        np.testing.assert_array_equal(sf.read(repeat / "voice.wav")[0], sf.read(self.out / "voice.wav")[0])

    def test_limits_are_stable_at_extreme_rates(self):
        for rate in (16000, 40000, 48000, 192000):
            for gain, center in ((12, 5000), (-12, 300)):
                sos = eq._filters(rate, gain, -gain, gain, center)
                for row in sos:
                    self.assertTrue((abs(np.roots(row[3:])) < 1).all())

    def test_invalid_settings_never_publish(self):
        for options in (dict(enabled=1), dict(low_db=True), dict(mid_db=13), dict(high_db=-13),
                        dict(high_db=np.nan), dict(mid_hz=0), dict(mid_hz=np.inf), dict(ceiling_dbtp=0)):
            with self.subTest(options=options), self.assertRaises(ValueError):
                eq.export(self.source, self.out, **options)
            self.assertFalse(self.out.exists())
        self.out.mkdir()
        with self.assertRaises(FileExistsError):
            eq.export(self.source, self.out, enabled=True, low_db=-1)

    def test_invalid_audio_and_meter_failure_leave_originals_untouched(self):
        for x, rate in ((np.array([]), 16000), (np.zeros(5000), 16000), (np.ones((5000, 3)), 48000),
                        (self.tone, 8000), (np.array([np.nan]), 44100)):
            sf.write(self.source, x, rate, subtype="FLOAT")
            with self.assertRaises(ValueError):
                eq.export(self.source, self.out, enabled=True, mid_db=1)
            self.assertFalse(self.out.exists())
        sf.write(self.source, .05 * self.tone, self.rate)
        original = self.source.read_bytes()
        with patch.object(eq, "measure", side_effect=RuntimeError("测量失败")), self.assertRaises(RuntimeError):
            eq.export(self.source, self.out, enabled=True, low_db=-2)
        self.assertEqual(list(self.root.iterdir()), [self.source])
        self.assertEqual(self.source.read_bytes(), original)

    def test_failed_readback_is_not_published(self):
        meter = eq.measure

        def altered(path):
            result = meter(path)
            if path.name == "voice.wav":
                result["frames"] -= 1
            return result

        with patch.object(eq, "measure", side_effect=altered), self.assertRaises(RuntimeError):
            eq.export(self.source, self.out, enabled=True, high_db=-2)
        self.assertFalse(self.out.exists())
