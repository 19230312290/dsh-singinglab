import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import studio_presets as studio


class PresetsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.voice, self.music, self.reference = (self.folder / f"{n}.wav" for n in ("v", "b", "r"))
        self.inputs = dict(reference=self.reference, backing=self.music)
        self.dest = self.folder / "out"
        self.rate = 24000
        rng = np.random.default_rng(474)
        v = rng.normal(0, .02, size=self.rate * 3)
        b = rng.normal(0, .02, size=(len(v), 2))
        for p, x in ((self.voice, v), (self.music, b), (self.reference, (v[:, None] + b) * .68)):
            sf.write(p, x, self.rate, subtype="FLOAT")

    def test_templates_are_distinct_disabled_and_independent(self):
        self.assertEqual(len(studio.ROLES), 8)
        params = set()
        for role in studio.ROLES:
            data = studio.preset(role)
            self.assertFalse(any(data[name]["enabled"] for name in studio._CHAIN))
            path = self.folder / f"{role}.json"
            studio.save(path, data)
            with self.assertRaises(FileExistsError):
                studio.save(path, data)
            self.assertEqual(studio.load(path), data)
            data.pop("role")
            params.add(json.dumps(data))
            data["eq"]["enabled"] = True
            self.assertFalse(studio.preset(role)["eq"]["enabled"])
        self.assertEqual(len(params), 8)

    def test_reject_malformed_config_before_writing(self):
        for section, name, value in ((None, "role", "bogus"), (None, "version", True),
                                     ("eq", "enabled", 1), ("eq", "gain", 0),
                                     ("breath", "reduction_db", 10), ("compressor", "ratio", False),
                                     ("reverb", "wet", float("nan")), ("reverb", "decay_s", .1)):
            data = studio.preset()
            (data[section] if section else data)[name] = value
            with self.assertRaises(ValueError):
                studio.save(self.dest, data)
            self.assertFalse(self.dest.exists())
        self.dest.write_text('{"version": 1, "version": 2}')
        with self.assertRaisesRegex(ValueError, "重复"):
            studio.load(self.dest)

    def test_full_bypass_and_null_effects_do_not_resum_reference(self):
        data = studio.preset()
        for folder in ("off", "null"):
            target = self.folder / folder
            report = studio.export(self.voice, target, data, **self.inputs)
            self.assertTrue(report["bypass"])
            self.assertEqual(report["output"], "mix.wav")
            self.assertEqual(report["alignment"]["status"], "aligned")
            for src, name in ((self.voice, "voice.wav"), (self.reference, "mix.wav")):
                self.assertEqual(src.read_bytes(), (target / name).read_bytes())
            for name in studio._CHAIN:
                data[name]["enabled"] = True
            data["compressor"]["ratio"] = 1
            data["reverb"]["wet"] = data["breath"]["reduction_db"] = 0

    def test_wet_chain_preserves_stereo_and_clean_tail(self):
        data = studio.preset("na")
        for effect in studio._CHAIN:
            data[effect]["enabled"] = True
        report = studio.export(self.voice, self.dest, data, **self.inputs)
        self.assertFalse(report["bypass"])
        self.assertEqual(studio.load(self.dest / "config.json"), data)
        self.assertEqual(json.loads((self.dest / "report.json").read_text(encoding="utf-8")), report)
        v, _ = sf.read(self.dest / "voice.wav")
        b, _ = sf.read(self.music)
        x, _ = sf.read(self.dest / "mix.wav")
        tail = round(.8 * self.rate) + round(.028 * self.rate) - 1
        self.assertEqual(report["tail_samples"], tail)
        self.assertEqual(len(x), len(b) + tail)
        self.assertGreater(np.linalg.norm(x[-tail:]), .001)
        gain = 10 ** (report["mix"]["trim_db"] / 20)
        np.testing.assert_allclose(x, (v[:, None] + np.pad(b, ((0, tail), (0, 0)))) * gain, atol=1e-7)
        self.assertLessEqual(report["mix"]["after"]["dbtp"], -1.5)

    def test_voice_only_skips_disabled_effects(self):
        data = studio.preset("my")
        data["eq"]["enabled"] = True
        with patch.object(studio.offline_reverb, "export", side_effect=AssertionError("disabled")):
            result = studio.export(self.voice, self.dest, data)
        self.assertEqual(result["output"], "voice.wav")
        self.assertFalse(result["bypass"])
        self.assertIsNone(result["alignment"])
        self.assertIsNone(result["breath"])
        self.assertFalse((self.dest / "mix.wav").exists())
        self.assertEqual(sf.info(self.dest / "voice.wav").frames, sf.info(self.voice).frames)

    def test_refuse_shift_unknown_and_invalid_inputs_even_with_all_effects_off(self):
        for inputs in ({"backing": self.music}, {"reference": self.voice, "backing": self.music}):
            with self.assertRaises(ValueError):
                studio.export(self.voice, self.dest, studio.preset(), **inputs)
        audio, rate = sf.read(self.music)
        for wrong in (np.roll(audio, int(.04 * rate), axis=0), np.random.default_rng(7).normal(0, .02, audio.shape)):
            sf.write(self.music, wrong, rate, subtype="FLOAT")
            with self.assertRaises(ValueError):
                studio.export(self.voice, self.dest, studio.preset(), **self.inputs)
            self.assertFalse(self.dest.exists())

    def test_duplicate_decoded_audio_cannot_stand_in_for_backing(self):
        for src in (self.reference, self.voice):
            x, rate = sf.read(src, always_2d=True)
            sf.write(self.music, np.broadcast_to(x, (len(x), 2)), rate, subtype="DOUBLE")
            with self.assertRaisesRegex(ValueError, "内容相同"):
                studio.export(self.voice, self.dest, studio.preset(), **self.inputs)
            self.assertFalse(self.dest.exists())

    def test_inactive_compressor_preserves_master_but_makeup_is_applied(self):
        data = studio.preset()
        data["compressor"].update(enabled=True, threshold_db=0)
        report = studio.export(self.voice, self.dest, data, **self.inputs)
        self.assertTrue(report["bypass"])
        self.assertEqual(self.reference.read_bytes(), (self.dest / "mix.wav").read_bytes())
        data["compressor"]["makeup_db"] = 3
        report = studio.export(self.voice, self.folder / "gain", data, **self.inputs)
        self.assertFalse(report["bypass"])
        src, _ = sf.read(self.voice)
        out, _ = sf.read(self.folder / "gain/voice.wav")
        np.testing.assert_allclose(out, src * 10 ** (3 / 20), atol=1e-7)

    def test_failure_does_not_publish_or_replace_a_previous_result(self):
        data = studio.preset("hk")
        data["reverb"]["enabled"] = True
        originals = {p: p.read_bytes() for p in self.folder.iterdir()}
        with patch.object(studio.offline_mix, "_write_mix", side_effect=RuntimeError("write failed")):
            with self.assertRaises(RuntimeError):
                studio.export(self.voice, self.dest, data, **self.inputs)
        self.assertEqual(originals, {p: p.read_bytes() for p in self.folder.iterdir()})
        self.dest.mkdir()
        with self.assertRaises(FileExistsError):
            studio.export(self.voice, self.dest, data)


class BreathSelectionTest(unittest.TestCase):
    def setUp(self):
        from scipy.signal import butter, sosfilt

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.src = self.root / "input.wav"
        self.guide = self.root / "pitch.json"
        self.out = self.root / "out"
        self.params = studio.preset()
        self.params["breath"]["enabled"] = True
        rate, self.hop = 16000, 160
        rng = np.random.default_rng(638)
        x = .21 * np.sin(np.arange(2 * rate) * 2 * np.pi * 187 / rate)
        for i in (35, 125):
            a, b = i * self.hop, (i + 28) * self.hop
            x[a-5*self.hop:b+5*self.hop] = 0
            event = sosfilt(butter(4, [500, 3700], fs=rate, btype="bandpass", output="sos"), rng.normal(size=b-a))
            x[a:b] = .018 * event / event.std()
        sf.write(self.src, x, rate, subtype="FLOAT")

    def test_scan_is_read_only_and_a_single_selection_preserves_all_other_samples(self):
        original = self.src.read_bytes()
        scan = studio.scan_breath(self.src)
        self.assertEqual([self.src], list(self.root.iterdir()))
        self.assertEqual(len(scan.candidates), 2)
        info = studio.export(self.src, self.out, self.params, breath_scan=scan, breath_index=1)
        start, stop = scan.candidates[1]
        self.assertEqual(info["breath"]["applied"], [{"start": start, "stop": stop}])
        x = sf.read(self.src)[0]
        y = sf.read(self.out / "voice.wav")[0]
        a, b = self.hop * start, self.hop * stop
        np.testing.assert_array_equal(x[:a], y[:a])
        np.testing.assert_array_equal(x[b:], y[b:])
        self.assertLess(np.linalg.norm(y[a:b]), np.linalg.norm(x[a:b]))
        self.assertFalse(studio.load(self.out / "config.json")["breath"]["enabled"])
        self.assertTrue(self.params["breath"]["enabled"])
        automatic = studio.export(self.src, self.root / "all", self.params, breath_scan=scan)
        self.assertEqual(len(automatic["breath"]["applied"]), 2)
        self.assertEqual(studio.load(self.root / "all/config.json"), self.params)
        self.assertEqual(self.src.read_bytes(), original)

    def test_protection_filters_before_selection_and_changed_guide_cannot_publish(self):
        guide = [190] * 100 + [0] * 100
        self.guide.write_text(json.dumps(guide))
        scan = studio.scan_breath(self.src, self.guide)
        self.assertEqual(len(scan.candidates), 1)
        self.assertGreater(scan.candidates[0][0], 100)
        report = studio.export(self.src, self.out, self.params, breath_scan=scan, breath_index=0)
        self.assertGreater(report["breath"]["guide"]["skipped_frames"], 0)
        self.assertNotIn("pitch.json", (self.out / "report.json").read_text(encoding="utf-8"))
        self.assertFalse(studio.portable(self.params, scan, None)["breath"]["enabled"])
        self.guide.write_text(json.dumps([0] * 200))
        with self.assertRaisesRegex(ValueError, "音高轨已变化"):
            studio.export(self.src, self.root / "bad", self.params, breath_scan=scan)
        self.assertFalse((self.root / "bad").exists())

    def test_invalid_selection_or_replaced_input_does_not_fall_back_to_all(self):
        scan = studio.scan_breath(self.src)
        for index in (-1, 2, False, "1"):
            with self.subTest(index=index), self.assertRaises(ValueError):
                studio.export(self.src, self.out, self.params, breath_scan=scan, breath_index=index)
        with self.assertRaises(ValueError):
            studio.export(self.src, self.out, self.params, breath_index=0)
        copy = self.root / "same.wav"
        copy.write_bytes(self.src.read_bytes())
        with self.assertRaisesRegex(ValueError, "人声文件已变化"):
            studio.export(copy, self.out, self.params, breath_scan=scan, breath_index=0)
        x, rate = sf.read(self.src)
        sf.write(self.src, -x, rate, subtype="FLOAT")
        with self.assertRaisesRegex(ValueError, "人声文件已变化"):
            studio.export(self.src, self.out, self.params, breath_scan=scan, breath_index=0)
        self.assertFalse(self.out.exists())
        report = studio.export(self.src, self.out, studio.preset(), breath_scan=scan, breath_index=0)
        self.assertTrue(report["bypass"])
        self.assertEqual(self.src.read_bytes(), (self.out / "voice.wav").read_bytes())

    def test_invalid_or_fully_protected_guide(self):
        for bad in ("{", "{}", "[0]", json.dumps([True] * 200), json.dumps([float("nan")] * 200)):
            self.guide.write_text(bad)
            with self.assertRaises(ValueError):
                studio.scan_breath(self.src, self.guide)
        self.guide.write_text(json.dumps([190] * 200))
        scan = studio.scan_breath(self.src, self.guide)
        self.assertEqual(scan.candidates, ())
        report = studio.export(self.src, self.out, self.params, breath_scan=scan)
        self.assertTrue(report["bypass"])
        self.assertEqual(self.src.read_bytes(), (self.out / "voice.wav").read_bytes())
