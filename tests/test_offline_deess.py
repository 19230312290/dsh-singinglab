import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from scipy.signal import firwin, oaconvolve, resample_poly
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_deess as de


def fixture(rate, *, length=8, ratio=.4):
    """稳定音中插入同一个带限噪声，原声和换声只差噪声幅度。"""
    hop = rate // 100
    rng = np.random.default_rng(4)
    pitch = np.full(100, 180.)
    pitch[40:40 + length] = 0.
    voice = .12 * np.sin(2 * np.pi * 180 * np.arange(rate) / rate)
    ref = voice.copy()
    filt = firwin(2 * round(.002 * rate) + 1, [4900, 7350], pass_zero=False, fs=rate)
    noise = oaconvolve(rng.normal(size=length * hop), filt, mode="same") * .25
    voice[40 * hop:(40 + length) * hop] = noise
    ref[40 * hop:(40 + length) * hop] = noise * ratio
    return voice, ref, pitch


class DeessTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.v, self.r, self.p = (self.root / f for f in ("原件.wav", "原干声.wav", "计划.npy"))
        self.save()

    def save(self, subtype="FLOAT", rate=40000, ref_rate=40000):
        x, r, f = fixture(rate)
        if ref_rate != rate:
            r = resample_poly(r, ref_rate, rate)
        sf.write(self.v, x, rate, subtype=subtype)
        sf.write(self.r, r, ref_rate, subtype="FLOAT")
        np.save(self.p, f)

    def export(self, name="输出", selection=(40, 48)):
        return de.export(self.v, self.r, self.p, self.root / name, selection=selection)

    def test_dry_run_short_selection_and_no_excess_are_bit_exact(self):
        for i, selection in enumerate((None, (40, 47), (48, 100))):
            info = self.export(str(i), selection)
            self.assertEqual(len(info["candidates"]), 1)
            self.assertFalse(info["applied"])
            self.assertEqual(self.v.read_bytes(), (self.root / str(i) / "voice.wav").read_bytes())
        self.r.write_bytes(self.v.read_bytes())
        self.assertFalse(self.export()["candidates"])
        self.assertEqual(self.v.read_bytes(), (self.root / "输出/voice.wav").read_bytes())

    def test_only_one_selected_event_changes_and_replay_matches(self):
        x, r, f = fixture(40000)
        for array in (x, r):
            array[24000:27200] = array[16000:19200]
        f[60:68] = 0.
        np.save(self.p, f)
        sf.write(self.v, x, 40000, subtype="DOUBLE")
        sf.write(self.r, r, 40000, subtype="DOUBLE")
        before = [file.read_bytes() for file in (self.v, self.r, self.p)]
        info = self.export()
        self.assertEqual(len(info["candidates"]), 2)
        self.assertEqual(len(info["applied"]), 1)
        self.assertEqual(info["applied"][0]["reduction_db"], 3)
        result = self.root / "输出"
        y, rate = sf.read(result / "voice.wav")
        self.assertEqual((rate, len(y)), (40000, len(x)))
        np.testing.assert_array_equal(y[:16001], x[:16001])
        np.testing.assert_array_equal(y[19199:], x[19199:])
        self.assertLess(np.linalg.norm(y[16400:18800]), .85 * np.linalg.norm(x[16400:18800]))
        self.assertGreater(np.linalg.norm(y[16400:18800]), .65 * np.linalg.norm(x[16400:18800]))
        cfg = json.loads((result / "report.json").read_text())
        self.export("重放", cfg["selection"])
        # 浮点 WAV 的 PEAK 块可能带写入时间。重放比对原精度的采样，旁路仍要求整份文件一致。
        replay = self.root / "重放"
        samples, replay_rate = sf.read(replay / "voice.wav")
        self.assertEqual(replay_rate, rate)
        self.assertEqual(sf.info(replay / "voice.wav").subtype, "DOUBLE")
        np.testing.assert_array_equal(samples, y)
        self.assertEqual(json.loads((replay / "report.json").read_text()), cfg)
        self.assertEqual(before, [file.read_bytes() for file in (self.v, self.r, self.p)])

    def test_different_rates_and_pcm_formats_preserve_other_samples(self):
        for sr, subtype in [(40000, "PCM_16"), (44100, "PCM_24"), (48000, "PCM_32")]:
            with self.subTest(sr=sr, subtype=subtype):
                self.save(subtype, sr, 16000)
                report = self.export(str(sr), (0, 100))
                self.assertTrue(report["applied"])
                before, _ = sf.read(self.v)
                path = self.root / str(sr) / "voice.wav"
                self.assertEqual(sf.info(path).subtype, subtype)
                after, saved_rate = sf.read(path)
                self.assertEqual((len(after), saved_rate), (len(before), sr))
                np.testing.assert_array_equal(after[:40 * (sr // 100)], before[:40 * (sr // 100)])
                np.testing.assert_array_equal(after[48 * (sr // 100):], before[48 * (sr // 100):])

    def test_pitched_missed_harmonics_short_long_and_breath_are_protected(self):
        for length in (1, 8, 20):
            x, r, f = fixture(40000, length=length)
            if length == 8:
                f[:] = 180.
            self.assertFalse(de.detect(x, 40000, r, 40000, f)[0])
        x, r, f = fixture(40000)
        x[16000:19200] *= .001
        r[16000:19200] *= .001
        self.assertFalse(de.detect(x, 40000, r, 40000, f)[0])
        for tones in ((6000,), (5000, 5500, 6000, 6500)):
            x[16000:19200] = sum(.045 * np.sin(2*np.pi*k*np.arange(3200)/40000) for k in tones)
            r[16000:19200] = x[16000:19200] * .4
            self.assertFalse(de.detect(x, 40000, r, 40000, f)[0])

    def test_no_reliable_reference_or_malformed_pitch(self):
        x, r, f = fixture(40000)
        for bad in (f[:-1], f[:, None], -f, f * np.nan, np.zeros(100), f.astype(str)):
            with self.assertRaises(ValueError):
                de.detect(x, 40000, r, 40000, bad)
        x[f.repeat(400) > 0] = 0
        with self.assertRaisesRegex(ValueError, "共同有声"):
            de.detect(x, 40000, r, 40000, f)

    def test_invalid_selection_misaligned_files_and_existing_directory(self):
        for bounds in ((-1, 42), (0, 101), (50, 50), (4.5, 35)):
            with self.assertRaises(ValueError):
                self.export(selection=bounds)
        x, _, _ = fixture(40000)
        sf.write(self.r, x[:-1], 40000)
        with self.assertRaisesRegex(ValueError, "时长"):
            self.export()
        self.assertFalse((self.root / "输出").exists())
        with self.assertRaises(FileExistsError):
            self.export(".")

    def test_rejects_stereo_empty_nonfinite_and_silent_inputs(self):
        for samples in (np.ones((100, 2)), np.zeros(0), np.array([np.nan]), np.zeros(40000)):
            sf.write(self.v, samples, 40000, subtype="FLOAT")
            with self.assertRaises(ValueError):
                self.export()
            self.assertFalse((self.root / "输出").exists())

    def test_quantized_full_scale_and_write_failure_never_publish(self):
        self.save("PCM_16")
        edited, _ = sf.read(self.v)
        edited[17600] = -.99999  # 写入 16 位后会量化到 -1。
        with patch.object(de, "_apply", return_value=edited), self.assertRaisesRegex(ValueError, "满幅"):
            self.export()
        self.assertFalse((self.root / "输出").exists())
        with patch.object(de.sf, "write", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.export()
        self.assertEqual(set(self.root.iterdir()), {self.v, self.r, self.p})

    def test_cli_default_is_analysis_only(self):
        result = subprocess.run([sys.executable, de.__file__, self.v, self.r, self.p, self.root / "扫描"],
                                capture_output=True, check=True)
        self.assertIn(b"--apply 40 48", result.stdout)
        self.assertEqual(self.v.read_bytes(), (self.root / "扫描/voice.wav").read_bytes())
