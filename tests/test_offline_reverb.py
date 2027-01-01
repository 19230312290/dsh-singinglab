import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from scipy.signal import fftconvolve
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_reverb as rv


class ReverbTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.voice = self.root / "in.wav"
        self.dest = self.root / "out"
        self.rate = 40000
        self.x = np.zeros(68001)
        self.x[[1400, 65535, 65536, -1]] = [.21, -.28, .13, .3]
        sf.write(self.voice, self.x, self.rate, subtype="FLOAT")

    def test_dry_and_zero_send_are_exact_copies(self):
        with patch.object(rv.mix, "measure", side_effect=AssertionError("meter")):
            for i, settings in enumerate(({}, dict(enabled=True, wet=0))):
                dest = self.root / str(i)
                result = rv.export(self.voice, dest, **settings)
                self.assertTrue(result["bypass"])
                self.assertEqual(self.voice.read_bytes(), (dest / "voice.wav").read_bytes())
                self.assertEqual(result["tail_samples"], 0)

    def test_delay_tail_and_cross_block_full_convolution(self):
        result = rv.export(self.voice, self.dest, enabled=True, wet=.25, decay_s=2., predelay_ms=40.)
        y, rate = sf.read(self.dest / "voice.wav")
        dry, _ = sf.read(self.voice)
        ir = rv._impulse(rate, 2., 40.)
        expected = np.pad(dry, (0, len(ir)-1)) + .25 * fftconvolve(dry, ir)
        np.testing.assert_allclose(y, expected, atol=2e-7)
        self.assertEqual(len(y)-len(dry), result["tail_samples"])
        self.assertGreater(np.linalg.norm(y[len(dry):]), .01)
        self.assertEqual(result["trim_db"], 0.)
        np.testing.assert_allclose(y[:3000], dry[:3000], atol=1e-11)
        self.assertGreater(np.linalg.norm(y[3000:6500]), .01)

    def test_stereo_silence_and_replay(self):
        x = np.column_stack([self.x, np.zeros_like(self.x)])
        sf.write(self.voice, x, self.rate, subtype="FLOAT")
        rv.export(self.voice, self.dest, enabled=True, predelay_ms=0., decay_s=.2)
        report = json.loads((self.dest / "report.json").read_text())
        rv.export(self.voice, self.root / "repeat", **report["settings"])
        a, _ = sf.read(self.dest / "voice.wav")
        b, _ = sf.read(self.root / "repeat/voice.wav")
        np.testing.assert_array_equal(a, b)
        self.assertTrue(np.all(a[:, 1] == 0))

    def test_peak_safety_and_failures(self):
        rng = np.random.default_rng(33)
        sf.write(self.voice, rng.choice([-.95, .95], size=50001), 44100, subtype="FLOAT")
        before = self.voice.read_bytes()
        with patch.object(rv.mix, "measure", side_effect=RuntimeError("no ffmpeg")), self.assertRaises(RuntimeError):
            rv.export(self.voice, self.dest, enabled=True)
        self.assertFalse(self.dest.exists())
        stats = rv.export(self.voice, self.dest, enabled=True, wet=.5, decay_s=4., predelay_ms=120.)
        self.assertLess(stats["trim_db"], 0)
        self.assertLessEqual(stats["after"]["dbtp"], -1.5)
        self.assertFalse(stats["after"]["full_scale_samples"])
        with self.assertRaises(FileExistsError):
            rv.export(self.voice, self.dest)
        self.assertEqual(self.voice.read_bytes(), before)

    def test_invalid_parameters_and_silence(self):
        for invalid in (dict(enabled=1), dict(wet=np.nan), dict(wet=.51),
                        dict(decay_s=-.1), dict(predelay_ms=121), dict(decay_s=True)):
            with self.assertRaises(ValueError):
                rv.export(self.voice, self.dest, **invalid)
        sf.write(self.voice, np.zeros(32000), 16000)
        with self.assertRaises(ValueError):
            rv.export(self.voice, self.dest, enabled=True)
        self.assertFalse(self.dest.exists())
