import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import offline_breath as breath


def fixture(rate=40000, kind="breath", offset=35, frames=28):
    hop = rate // 100
    length = (offset + frames + 35) * hop + 13
    tone = .21 * np.sin(np.arange(length) * 2 * np.pi * 180 / rate)
    start, end = offset * hop, (offset + frames) * hop
    tone[start - 5*hop:end + 5*hop] = 0
    rng = np.random.default_rng(53)
    noise = rng.normal(size=end - start)
    band = [5100, 7400] if kind == "hiss" else [500, 3700]
    event = sosfilt(butter(4, band, fs=rate, btype="bandpass", output="sos"), noise)
    event *= .018 / event.std()
    if kind == "vowel":
        event = .04 * np.sin(2 * np.pi * 360 * np.arange(len(event)) / rate)
    if kind == "consonant":
        tone[end:end + 5*hop] = .21 * np.sin(2 * np.pi * 300 * np.arange(5*hop) / rate)
    tone[start:end] = event
    return tone


class BreathTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.source = self.root / "人声.wav"
        self.path = self.root / "处理"
        self.write(fixture())

    def write(self, x, rate=40000, subtype="FLOAT"):
        sf.write(self.source, x, rate, subtype=subtype)

    def test_default_scan_and_zero_gain_produce_byte_exact_copies(self):
        original = self.source.read_bytes()
        for i, options in enumerate(({}, dict(enabled=True, reduction_db=0), dict(enabled=True, selection=(3, 31)))):
            dest = self.root / str(i)
            info = breath.export(self.source, dest, **options)
            self.assertTrue(info["candidates"])
            self.assertEqual(info["applied"], [])
            self.assertEqual((dest / "voice.wav").read_bytes(), original)
            self.assertEqual(json.loads((dest / "report.json").read_text("utf-8")), info)
        self.assertEqual(original, self.source.read_bytes())

    def test_selection_clips_at_user_bounds_and_does_not_cut_the_breath(self):
        x, sr = sf.read(self.source)
        info = breath.export(self.source, self.path, enabled=True, selection=[42, 55], reduction_db=6)
        self.assertEqual(info["applied"], [{"start": 42, "stop": 55}])
        y, rate = sf.read(self.path / "voice.wav")
        self.assertEqual((len(y), rate), (len(x), sr))
        np.testing.assert_array_equal(x[:42*400+1], y[:42*400+1])
        np.testing.assert_array_equal(x[55*400-1:], y[55*400-1:])
        np.testing.assert_allclose(y[44*400:53*400], x[44*400:53*400] * 10**(-6/20), atol=1e-8)
        self.assertTrue(np.all(np.abs(y) <= np.abs(x)))
        self.assertGreater(np.linalg.norm(y[42*400:55*400]), 0)
        self.assertEqual(sf.read(self.source)[0].tobytes(), x.tobytes())

    def test_preserves_breathy_release_and_next_onset_even_with_wide_selection(self):
        # 前一个字的弱周期被气流声掩盖，不能单靠周期阈值判断它已结束。
        x = fixture()
        hop = 400
        release = np.arange(4 * hop) / 40000
        x[35*hop:39*hop] += .012 * np.sin(2 * np.pi * 180 * release)
        self.write(x)
        original, _ = sf.read(self.source)
        info = breath.export(self.source, self.path, enabled=True, selection=(25, 70))
        self.assertEqual(info["applied"], [{"start": 39, "stop": 61}])
        new, _ = sf.read(self.path / "voice.wav")
        np.testing.assert_array_equal(new[:39*hop], original[:39*hop])
        np.testing.assert_array_equal(new[61*hop:], original[61*hop:])
        self.assertLess(np.linalg.norm(new), np.linalg.norm(original))

    def test_minimum_length_keeps_both_margins_and_audible_breath(self):
        self.write(fixture(frames=10))
        info = breath.export(self.source, self.path, enabled=True, reduction_db=9)
        self.assertEqual(info["applied"], [{"start": 39, "stop": 43}])
        x, _ = sf.read(self.source)
        y, _ = sf.read(self.path / "voice.wav")
        gain = np.linalg.norm(y[39*400:43*400]) / np.linalg.norm(x[39*400:43*400])
        self.assertTrue(10**(-9/20) < gain < 1)

    def test_guide_protects_a_soft_note_inside_breath_with_margin_on_both_sides(self):
        # 音高轨可保留被气声掩盖的弱字，前后两段换气仍可单独减轻。
        guide = np.zeros(98)
        guide[48:51] = 192
        info = breath.export(self.source, self.path, enabled=True, pitch_guide=guide)
        self.assertEqual(info["applied"], [{"start": 39, "stop": 46}, {"start": 53, "stop": 61}])
        self.assertEqual(info["guide"]["skipped_frames"], 7)
        self.assertEqual(info["guide"]["voiced_frames"], 3)
        x, _ = sf.read(self.source)
        y, _ = sf.read(self.path / "voice.wav")
        np.testing.assert_array_equal(x[46*400:53*400], y[46*400:53*400])
        for i, j in [(39, 46), (53, 61)]:
            self.assertLess(np.linalg.norm(y[i*400:j*400]), np.linalg.norm(x[i*400:j*400]))
        self.assertEqual(json.loads((self.path / "report.json").read_text(encoding="utf-8")), info)

    def test_bad_or_misaligned_guides_cannot_publish(self):
        for bad in (np.zeros(99), np.zeros(97), np.zeros((98, 1)), ["0"] * 98,
                    [False] + [0] * 97, [-1] * 98, [np.nan] * 98, [np.inf] * 98, 440):
            with self.subTest(value=repr(bad)[:32]), self.assertRaises(ValueError):
                breath.export(self.source, self.path, enabled=True, pitch_guide=bad)
            self.assertFalse(self.path.exists())

    def test_guide_from_cli_protects_even_with_selection(self):
        path = self.root / "音高.json"
        args = [sys.executable, "-B", breath.__file__, self.source, self.path, "--enable",
                "--selection", "40", "59", "--pitch-guide", path]
        path.write_text("null", encoding="utf-8")
        self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)
        self.assertFalse(self.path.exists())
        path.write_text(json.dumps([196] * 98), encoding="utf-8-sig")
        subprocess.run(args, check=True, capture_output=True)
        self.assertEqual(self.source.read_bytes(), (self.path / "voice.wav").read_bytes())
        report = json.loads((self.path / "report.json").read_text(encoding="utf-8"))
        self.assertFalse(report["applied"])
        self.assertIn("音高保护", report["message"])

    def test_protects_vowels_sibilants_short_and_sustained_noises_and_attached_onset(self):
        for kind, frames in (("vowel", 24), ("hiss", 24), ("breath", 6), ("breath", 79), ("consonant", 27)):
            with self.subTest(kind=kind, frames=frames):
                self.write(fixture(kind=kind, frames=frames))
                dest = self.root / f"{kind}{frames}"
                info = breath.export(self.source, dest, enabled=True)
                self.assertFalse(info["candidates"])
                self.assertEqual((dest / "voice.wav").read_bytes(), self.source.read_bytes())

    def test_chunk_boundary_and_stereo_linkage_preserve_polarity_and_other_samples(self):
        for sr, subtype in ((16000, "PCM_16"), (44100, "PCM_24"), (48000, "DOUBLE")):
            with self.subTest(rate=sr, subtype=subtype):
                x = fixture(sr, offset=244)
                self.write(np.column_stack((x, -x)), sr, subtype)
                folder = self.root / str(sr)
                info = breath.export(self.source, folder, enabled=True)
                self.assertEqual(len(info["applied"]), 1)
                self.assertLess(info["applied"][0]["start"], 256)
                self.assertGreater(info["applied"][0]["stop"], 256)
                old, _ = sf.read(self.source)
                new, rate = sf.read(folder / "voice.wav")
                self.assertEqual((new.shape, rate), (old.shape, sr))
                np.testing.assert_array_equal(old[:2*sr], new[:2*sr])
                np.testing.assert_array_equal(old[-sr//4:], new[-sr//4:])
                np.testing.assert_allclose(new[:, 0], -new[:, 1], atol=2/32768)
                self.assertLess(np.linalg.norm(new), np.linalg.norm(old))

    def test_vowel_on_one_side_vetoes_both(self):
        self.write(np.column_stack((fixture(), fixture(kind="vowel"))))
        self.assertFalse(breath.export(self.source, self.path, enabled=True)["applied"])
        self.assertEqual(self.source.read_bytes(), (self.path / "voice.wav").read_bytes())

    def test_invalid_parameters_and_input_cannot_publish(self):
        for options in (dict(enabled=1), dict(reduction_db=np.nan), dict(reduction_db=10), dict(reduction_db=-1),
                        dict(selection=[0, 0]), dict(selection=[-2, 3]), dict(selection=[2, 200]),
                        dict(selection=[2.5, 10]), dict(selection=[1]), dict(selection=True)):
            with self.subTest(options=options), self.assertRaises(ValueError):
                breath.export(self.source, self.path, **options)
        for x in (np.zeros(0), np.zeros(1000), np.full(1000, np.nan), np.full(1000, 2.), np.ones((1000, 3))):
            self.write(x)
            with self.assertRaises(ValueError):
                breath.export(self.source, self.path, enabled=True)
        self.assertFalse(self.path.exists())

    def test_storage_failure_and_existing_destination_preserve_files(self):
        original = self.source.read_bytes()
        with patch.object(breath, "_process", side_effect=OSError("full")), self.assertRaises(OSError):
            breath.export(self.source, self.path, enabled=True)
        self.assertEqual(list(self.root.iterdir()), [self.source])
        self.path.mkdir()
        with self.assertRaises(FileExistsError):
            breath.export(self.source, self.path, enabled=True)
        self.assertEqual(original, self.source.read_bytes())

    def test_cli_requires_enable_and_writes_replayable_selection(self):
        args = [sys.executable, "-B", breath.__file__, self.source, self.path, "--selection", "42", "55"]
        subprocess.run(args, check=True, capture_output=True)
        self.assertEqual(self.source.read_bytes(), (self.path / "voice.wav").read_bytes())
        args[4] = self.root / "重放"
        subprocess.run(args + ["--enable", "--reduction-db", "4.5"], check=True, capture_output=True)
        report = json.loads((args[4] / "report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["applied"], [{"start": 42, "stop": 55}])
        self.assertEqual(report["reduction_db"], 4.5)
