import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_mix as mix


class OfflineMixTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.reference = self.root / "原混音.wav"
        self.voice, self.music = self.root / "v.wav", self.root / "b.wav"
        self.output = self.root / "导出"
        self.rate = 44100
        # 跨过分块边界，最后一个采样也有声音。
        t = np.arange(2 * self.rate) / self.rate
        self.v = (.1 * np.sin(2 * np.pi * 220 * t)).astype("float32")
        self.b = np.stack((.12 * np.cos(2 * np.pi * 890 * t), .11 * np.sin(2 * np.pi * 620 * t)), axis=1).astype("float32")
        self.v[mix.BLOCK] = .19
        self.v[-1] = .25
        sf.write(self.voice, self.v, self.rate, subtype="FLOAT")
        sf.write(self.music, self.b, self.rate, subtype="FLOAT")
        sf.write(self.reference, self.v[:, None] + self.b, self.rate, subtype="PCM_24")

    def run_cli(self, out, *args):
        return subprocess.run([sys.executable, "-B", mix.__file__, self.reference, out, *args], capture_output=True)

    def export(self, **kwargs):
        return mix.export(self.reference, self.output, mix.Settings(enabled=True, **kwargs),
                          voice=self.voice, backing=self.music)

    def test_bypass_copies_every_byte_without_meter_or_stems(self):
        with patch.object(mix, "measure", side_effect=AssertionError("不应运行")):
            mix.export(self.reference, self.output)
        self.assertEqual((self.output / "mix.wav").read_bytes(), self.reference.read_bytes())
        self.assertFalse(json.loads((self.output / "config.json").read_text())["enabled"])
        self.assertFalse((self.output / "voice.wav").exists())

    def test_cli_replay_and_no_shift_or_truncation(self):
        inputs = ["--voice", self.voice, "--backing", self.music]
        args = ["--enable", "--voice-db", "3", "--backing-db", "-2"]
        first = self.run_cli(self.output, *inputs, *args)
        self.assertEqual(first.returncode, 0, first.stderr)
        rendered, sr = sf.read(self.output / "mix.wav")
        self.assertEqual(sr, self.rate)
        expected = self.v[:, None].astype(float) * 10 ** .15 + self.b.astype(float) * 10 ** -.1
        np.testing.assert_allclose(rendered, expected, atol=1e-7)
        second = self.root / "again"
        replay = self.run_cli(second, *inputs, "--config", self.output / "config.json")
        self.assertEqual(replay.returncode, 0, replay.stderr)
        np.testing.assert_array_equal(rendered, sf.read(second / "mix.wav")[0])
        for src, name in ((self.reference, "before.wav"), (self.voice, "voice.wav"), (self.music, "backing.wav")):
            self.assertEqual(src.read_bytes(), (self.output / name).read_bytes())

    def test_linked_peak_protection_preserves_balance(self):
        report = self.export(voice_db=20, backing_db=20, ceiling_dbtp=-3)
        self.assertLess(report["trim_db"], 0)
        self.assertLessEqual(report["after"]["dbtp"], -3)
        self.assertEqual(report["after"]["full_scale_samples"], 0)
        after, _ = sf.read(self.output / "mix.wav")
        np.testing.assert_allclose(after, (self.v[:, None].astype(float) + self.b) *
                                   10 ** ((20 + report["trim_db"]) / 20), atol=1e-7)
        self.assertTrue(np.isfinite(after).all())

    def test_intersample_peak_also_triggers_protection(self):
        # 采样点都在峰值两侧，原始数字峰值低于目标但重建峰值更高。
        t = np.arange(len(self.v))
        x = np.sin(np.pi * .5 * t + np.pi / 4) * .49
        for path in (self.voice, self.music):
            sf.write(path, x, self.rate, subtype="FLOAT")
        report = self.export(ceiling_dbtp=-1.5)
        self.assertLess(report["unprotected"]["sample_peak"], 10 ** (-1.5 / 20))
        self.assertLess(report["trim_db"], 0)
        self.assertLessEqual(report["after"]["dbtp"], -1.5)

    def test_invalid_audio_keeps_sources_and_leaves_no_export(self):
        for data, rate, why in [
            (np.zeros(0), self.rate, "为空"), (np.zeros_like(self.v), self.rate, "静音"),
            (self.v[:-1], self.rate, "时长"), (self.v, 48000, "采样率"),
            (np.full_like(self.v, np.nan), self.rate, "无效"),
            (np.full_like(self.v, np.inf), self.rate, "无效"),
            (np.repeat(self.v[:, None], 3, axis=1), self.rate, "声道"),
        ]:
            with self.subTest(why=why):
                sf.write(self.voice, data, rate, subtype="FLOAT")
                before = {p: p.read_bytes() for p in self.root.iterdir()}
                with self.assertRaisesRegex(ValueError, why):
                    self.export()
                self.assertEqual(before, {p: p.read_bytes() for p in self.root.iterdir()})

    def test_phase_cancellation_and_meter_failure_are_not_success(self):
        with patch.object(mix.subprocess, "run", side_effect=FileNotFoundError()):
            with self.assertRaisesRegex(RuntimeError, "FFmpeg"):
                self.export()
        self.assertFalse(self.output.exists())
        sf.write(self.music, -self.v, self.rate, subtype="FLOAT")
        with self.assertRaisesRegex(ValueError, "静音"):
            self.export()
        self.assertFalse(self.output.exists())

    def test_refuses_overwrite_even_when_target_is_empty(self):
        self.output.mkdir()
        for path in (self.output, self.reference, self.voice, self.music):
            with self.assertRaises(FileExistsError):
                mix.export(self.reference, path)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_invalid_config_and_missing_stems(self):
        for kwargs in [dict(enabled=1), dict(backing_db=True), dict(voice_db=float("nan")),
                       dict(voice_db=float("inf")), dict(ceiling_dbtp=0), dict(backing_db=-600)]:
            with self.assertRaises(ValueError):
                mix.Settings(**kwargs)
        with self.assertRaisesRegex(ValueError, "伴奏"):
            mix.export(self.reference, self.output, mix.Settings(True), voice=self.voice)
        for args in [("--voice-db", "1"), ("--enable", "--config", self.reference)]:
            self.assertNotEqual(self.run_cli(self.output, *args).returncode, 0)
            self.assertFalse(self.output.exists())
