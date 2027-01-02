"""只用噪声、脉冲和单一测试音，不调用换声引擎。"""

from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_mix as mix
import ensemble_project as project
from test_offline_deess import fixture as hiss


def routed_example(rate=16000):
    """30 秒非旋律测试。换声和和声已在上游完成，这里单独检查各区间的路由。"""
    rng = np.random.default_rng(257)
    n = 30 * rate
    a, b = np.zeros(n), np.zeros(n)
    for samples, start, stop in [(a, 4, 10), (b, 10, 16), (a, 16, 30), (b, 16, 28)]:
        samples[start * rate:stop * rate] = rng.uniform(-.12, .12, (stop - start) * rate)
    backing = rng.uniform(-.03, .03, (n, 2))
    return a, b, backing


class EnsembleMixTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.root = self.folder / "工程"
        self.out = self.folder / "导出"
        self.rate = 16000
        self.rng = np.random.default_rng(817)

    def prepare(self, voices=None, backing=None, *, original=None, roles=("na", "my")):
        if voices is None:
            voices = [self.rng.uniform(-.1, .1, self.rate) for _ in roles]
        if original is None:
            original = voices[0]
        if backing is None:
            backing = self.rng.uniform(-.1, .1, (len(original), 2))
        self.stems = {}
        v, b = self.folder / "v.wav", self.folder / "b.wav"
        sf.write(v, original, self.rate, subtype="FLOAT")
        sf.write(b, backing, self.rate, subtype="FLOAT")
        self.doc = project.create(self.root, "路由检查", v, b, roles=roles)
        for t, samples in zip(self.doc["tracks"], voices):
            p = self.folder / (t["role"] + ".wav")
            self.stems[t["id"]] = p
            sf.write(p, samples, self.rate, subtype="FLOAT")
        self.doc["segments"][0]["tracks"] = list(self.stems)
        return self.doc["tracks"]

    def export(self, **kwargs):
        return mix.export(self.root, self.doc, self.stems, self.out, **kwargs)

    def audio(self, name):
        return sf.read(self.out / name)[0]

    def verify_sum(self, report):
        stems = [self.audio(report["files"][key]) for key in report["active"]]
        summed = np.sum(stems, axis=0, dtype=np.float64)
        reference = self.audio(report["reference"])
        np.testing.assert_array_equal(summed.astype(np.float32), reference)
        gain = 10 ** (report["bus"]["trim_db"] / 20)
        np.testing.assert_array_equal((reference * gain).astype(np.float32), self.audio(report["mix"]))
        self.assertEqual(report["bus"]["after"]["full_scale_samples"], 0)
        self.assertLessEqual(report["bus"]["after"]["dbtp"], mix.CEILING)
        self.assertEqual(json.loads((self.out / "manifest.json").read_text(encoding="utf-8")), report)
        for name, fingerprint in report["sha256"].items():
            self.assertEqual(project.digest(self.out / name), fingerprint)
            meta = sf.info(self.out / name)
            self.assertEqual((meta.frames, meta.samplerate), (report["frames"], self.rate))

    def test_thirty_seconds_unison_harmony_and_tail(self):
        x, y, backing = routed_example(self.rate)
        a, b = self.prepare([x, y], backing)
        left, right, r = a["id"], b["id"], self.rate
        self.doc["segments"] = [project.segment(start * r, end * r, tracks=ids)
                                for start, end, ids in [(0, 4, []), (4, 10, [left]), (10, 16, [right]),
                                                        (16, 24, [left, right]), (24, 28, [left, right]),
                                                        (28, 30, [left])]]
        self.doc["segments"][4]["harmony"][right] = 3
        a["effects"]["reverb"]["enabled"] = True
        dry = self.export(dry=True)
        self.verify_sum(dry)
        for track, expected in [(left, x), (right, y)]:
            self.assertEqual(dry["sha256"][dry["raw"][track]], project.digest(self.stems[track]))
            np.testing.assert_array_equal(self.audio(dry["files"][track])[:, 0], expected.astype(np.float32))
        ref = self.audio(dry["reference"])
        np.testing.assert_array_equal(ref[:4 * r], backing[:4 * r].astype(np.float32))
        self.out = self.folder / "带尾音"
        wet = self.export()
        self.verify_sum(wet)
        self.assertGreater(wet["frames"], 30 * r)
        self.assertEqual(wet["frames"], 30 * r + wet["tracks"][left]["tail_samples"])
        lead = self.audio(wet["files"][left])
        self.assertFalse(lead[:4 * r].any())
        self.assertTrue(lead[30 * r:].any())
        for other in [right, "backing"]:
            self.assertFalse(self.audio(wet["files"][other])[30 * r:].any())
        self.out = self.folder / "关闭和声"
        self.doc["segments"][4]["tracks"].remove(right)
        self.doc["segments"][4]["harmony"].clear()
        y[24 * r:28 * r] = 0
        sf.write(self.stems[right], y, r, subtype="FLOAT")
        no_harmony = self.export()
        np.testing.assert_array_equal(self.audio(no_harmony["files"][left]), lead)
        self.assertFalse(self.audio(no_harmony["files"][right])[24 * r:28 * r].any())

    def test_seven_voices_common_trim_no_independent_gain_change(self):
        voices = [self.rng.uniform(-.85, .85, self.rate) for _ in range(7)]
        self.prepare(voices, roles=tuple(project.ROLES))
        before = deepcopy(self.doc)
        report = self.export()
        self.assertEqual(len(report["files"]), 8)
        self.assertEqual(len(report["active"]), 8)
        self.assertLess(report["bus"]["trim_db"], 0)
        self.assertGreater(report["bus"]["before"]["full_scale_samples"], 0)
        self.assertEqual(self.doc, before)
        self.verify_sum(report)
        for key, expected in zip(self.stems, voices):
            np.testing.assert_array_equal(self.audio(report["files"][key])[:, 0], expected.astype(np.float32))

    def test_solo_mute_balance_advance_and_delay(self):
        a, b = self.prepare()
        a.update(pan=-1., solo=True, gain_db=-6., offset=41)
        b.update(pan=1., solo=True, offset=-73)
        self.doc["backing"].update(mute=True, solo=True)
        self.assertEqual(mix.participants(self.doc), [a["id"], b["id"]])
        report = self.export(dry=True)
        self.verify_sum(report)
        self.assertEqual(report["frames"], self.rate + 41)
        result = self.audio(report["reference"])
        x = sf.read(self.stems[a["id"]])[0]
        y = sf.read(self.stems[b["id"]])[0]
        np.testing.assert_array_equal(result[:, 0], np.pad((x * 10 ** (-6 / 20)).astype(np.float32), (41, 0)))
        np.testing.assert_array_equal(result[:, 1], np.pad(y[73:], (0, 114)))
        np.testing.assert_array_equal(self.audio(report["raw"][b["id"]]), np.pad(y, (0, 41)))
        self.assertTrue(any("零点" in w for w in report["warnings"]))
        a["mute"] = True
        b["mute"] = True
        self.assertEqual(mix.participants(self.doc), [])
        self.out = self.folder / "静音"
        with self.assertRaisesRegex(ValueError, "轨道"):
            self.export()
        self.assertFalse(self.out.exists())

    def test_deess_guard_and_chain_are_per_track(self):
        voice, original, _ = hiss(self.rate)
        a, b = self.prepare([voice, voice], original=original)
        for t in [a, b]:
            t["deess"] = True
            for name in ["breath", "compressor", "eq"]:
                t["effects"][name]["enabled"] = True
        b["bypass"] = True
        report = self.export()
        fx = report["tracks"][a["id"]]["effects"]
        self.assertTrue(fx["deess"]["applied"])
        self.assertFalse(fx["bypass"])
        self.assertTrue(report["tracks"][b["id"]]["effects"]["bypass"])
        np.testing.assert_array_equal(self.audio(report["files"][b["id"]])[:, 0], voice.astype(np.float32))
        self.verify_sum(report)
        self.out = self.folder / "只开齿音"
        for name in ["breath", "compressor", "eq"]:
            a["effects"][name]["enabled"] = False
        result = self.export()
        diff = self.audio(result["files"][a["id"]])[:, 0] - voice.astype(np.float32)
        self.assertTrue(diff.any())
        self.assertFalse(diff[:6400].any())
        self.assertFalse(diff[7680:].any())

    def test_silence_and_inadequate_deess_anchor_preserve_source(self):
        a, b = self.prepare([self.rng.uniform(-.05, .05, self.rate), np.zeros(self.rate)])
        a["deess"] = True
        b["effects"]["reverb"]["enabled"] = True
        report = self.export()
        self.assertTrue(report["tracks"][a["id"]]["effects"]["deess"]["reason"])
        self.assertTrue(report["tracks"][b["id"]]["effects"]["bypass"])
        self.assertEqual(report["frames"], self.rate)
        self.assertFalse(self.audio(report["files"][b["id"]]).any())
        self.verify_sum(report)
        self.out = self.folder / "无有效声音"
        b["solo"] = True
        with self.assertRaisesRegex(ValueError, "静音"):
            self.export()
        self.assertFalse(self.out.exists())

    def test_reject_wrong_stem_set_bad_audio_and_offset(self):
        a, b = self.prepare()
        wrong = self.stems.pop(b["id"])
        with self.assertRaisesRegex(ValueError, "角色列表"):
            self.export()
        self.stems[b["id"]] = self.stems[a["id"]]
        with self.assertRaisesRegex(ValueError, "同一文件"):
            self.export()
        self.stems[b["id"]] = wrong
        a["offset"] = self.rate
        with self.assertRaisesRegex(ValueError, "偏移"):
            self.export()
        a["offset"] = 0
        for data, rate in [(np.ones(self.rate - 1), self.rate), (np.ones(self.rate), 44100),
                           (np.full(self.rate, np.nan), self.rate)]:
            with self.subTest(rate=rate, length=len(data)):
                sf.write(wrong, data, rate, subtype="FLOAT")
                with self.assertRaises(ValueError):
                    self.export()
                self.assertFalse(self.out.exists())

    def test_corrupt_binding_and_mid_export_change_abort(self):
        self.prepare()
        current = next(iter(self.stems.values()))

        def replace_source(*args):
            sf.write(current, self.rng.normal(size=self.rate), self.rate, subtype="FLOAT")

        with patch.object(mix, "_master", side_effect=replace_source):
            with self.assertRaisesRegex(ValueError, "分轨已变化"):
                self.export()
        self.assertFalse(self.out.exists())
        (self.root / "media" / "voice.wav").unlink()
        with self.assertRaisesRegex(ValueError, "缺失"):
            self.export()
        self.assertFalse(self.out.exists())

    def test_out_of_space_cancel_and_occupied_destination(self):
        self.prepare()
        report = self.export()
        preserved = self.out / report["mix"]
        digest = project.digest(preserved)
        with self.assertRaises(FileExistsError):
            self.export()
        self.out = self.folder / "不会发布"
        event = threading.Event()
        with patch.object(mix, "_master", side_effect=OSError(28, "no space")):
            with self.assertRaises(OSError):
                self.export()
        self.assertFalse(self.out.exists())
        original = mix._sum

        def stop(*args):
            original(*args)
            event.set()

        with patch.object(mix, "_sum", side_effect=stop):
            with self.assertRaises(InterruptedError):
                self.export(cancel=event)
        self.assertFalse(self.out.exists())
        self.assertEqual(project.digest(preserved), digest)
        self.assertFalse(list(self.folder.glob(".ensemble-*")))

    def test_destination_becomes_occupied_while_rendering(self):
        self.prepare()
        original = mix._master

        def occupy(*args):
            original(*args)
            self.out.mkdir()
            (self.out / "mix.wav").write_bytes(b"preserve")

        with patch.object(mix, "_master", side_effect=occupy):
            with self.assertRaises(FileExistsError):
                self.export()
        self.assertEqual((self.out / "mix.wav").read_bytes(), b"preserve")
        self.assertFalse((self.out / "manifest.json").exists())


if __name__ == "__main__":
    unittest.main()
