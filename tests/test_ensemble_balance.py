from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_balance as balance
import ensemble_mix as mix
import ensemble_project as project


class BalanceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.root = self.folder / "工程"
        self.rate = r = 16000
        self.rng = np.random.default_rng(417)
        self.n = n = 8 * r
        original = self.rng.uniform(-.1, .1, n)
        self.music = np.tile([.125, -.0625], (n, 1))
        self.doc = project.create(self.root, "测试", self.write("输入", original), self.write("伴奏", self.music),
                                  roles=("na", "my", "to"))
        self.a, self.b, self.h = [t["id"] for t in self.doc["tracks"]]
        self.doc["segments"] = [
            project.segment(2 * r, 4 * r, tracks=[self.a, self.h]),
            project.segment(4 * r, 6 * r, tracks=[self.b, self.h]),
        ]
        for seg in self.doc["segments"]:
            seg["harmony"][self.h] = 3
        self.stems = {}
        for k, start, stop, level in [(self.a, 2, 4, .05), (self.b, 4, 6, .025), (self.h, 2, 6, .08)]:
            x = np.zeros(n)
            x[start * r:stop * r] = level * self.rng.choice([-1, 1], (stop - start) * r)
            self.stems[k] = self.write(k, x)

    def write(self, name, samples):
        path = self.folder / (name + ".wav")
        sf.write(path, samples, self.rate, subtype="FLOAT")
        return path

    def suggest(self, **kwargs):
        return balance.suggest(self.root, self.doc, self.stems, **kwargs)

    def exported(self, folder, **opts):
        dest = self.folder / folder
        report = mix.export(self.root, self.doc, self.stems, dest, **opts)
        audio = {k: sf.read(dest / name)[0] for k, name in report["files"].items()}
        reference = sf.read(dest / report["reference"])[0]
        summed = sum(audio[k] for k in report["active"])
        np.testing.assert_array_equal(summed.astype(np.float32), reference)
        return report, audio

    def test_preview_then_apply_independently_with_undo(self):
        original = deepcopy(self.doc)
        proposal = self.suggest()
        self.assertEqual(original, self.doc)
        self.assertEqual(json.loads(json.dumps(proposal, allow_nan=False)), proposal)
        self.assertEqual(proposal["details"][self.a]["seconds"], 2.)
        self.assertEqual(proposal["details"][self.h]["seconds"], 4.)
        self.assertEqual(proposal["details"]["backing"]["seconds"], 4.)
        self.assertEqual(proposal["gains"][self.a], -3.)
        self.assertEqual(proposal["gains"][self.b], 3.)
        self.assertEqual(proposal["gains"][self.h], -3.)
        self.assertLess(proposal["gains"]["backing"], 0)
        self.assertEqual(proposal["duck_db"], 3.)
        editor = project.Editor(self.doc)
        editor.change(lambda doc: balance.apply(doc, proposal, duck=False))
        self.assertEqual(editor.doc["duck_db"], 0.)
        self.assertEqual(editor.doc["tracks"][1]["gain_db"], 3.)
        self.assertTrue(editor.undo())
        self.assertEqual(editor.doc, original)
        editor.change(lambda doc: balance.apply(doc, proposal, gains=False))
        self.assertEqual(editor.doc["tracks"], original["tracks"])
        self.assertEqual(editor.doc["duck_db"], 3.)
        self.assertTrue(editor.undo())
        self.assertEqual(editor.doc, original)

    def test_locked_anchor_and_inactive_channels(self):
        a, b, h = self.doc["tracks"]
        a.update(locked=True, gain_db=-1.5)
        b["mute"] = True
        h["gain_db"] = -5.
        self.doc["backing"]["locked"] = True
        suggestion = self.suggest()
        self.assertEqual(suggestion["gains"][self.a], -1.5)
        self.assertEqual(suggestion["gains"][self.b], 0)
        self.assertLess(suggestion["gains"][self.h], -5)
        self.assertEqual(suggestion["gains"]["backing"], 0)
        self.assertEqual(suggestion["duck_db"], 0)
        suggestion["gains"][self.a] = 12
        suggestion["duck_db"] = 12
        balance.apply(self.doc, suggestion)
        self.assertEqual(self.doc["tracks"][0]["gain_db"], -1.5)
        self.assertEqual(self.doc["backing"]["gain_db"], 0)
        self.assertEqual(self.doc["duck_db"], 0)

    def test_invalid_suggestions_cannot_leave_partial_edits(self):
        original = deepcopy(self.doc)
        suggestion = self.suggest()
        suggestion["duck_db"] = 13
        with self.assertRaises(ValueError):
            balance.apply(self.doc, suggestion)
        self.assertEqual(self.doc, original)
        self.doc["tracks"][0]["mute"] = True
        with self.assertRaisesRegex(ValueError, "重新分析"):
            balance.apply(self.doc, suggestion)
        cancel = threading.Event()
        cancel.set()
        with self.assertRaises(InterruptedError):
            self.suggest(cancel=cancel)

    def test_insufficient_silent_or_unassigned_parts_leave_gains(self):
        for t in self.doc["tracks"]:
            t["gain_db"] = -1.
            self.stems[t["id"]] = self.write(t["id"], np.zeros(self.n))
        original = deepcopy(self.doc)
        suggestion = self.suggest()
        self.assertTrue(suggestion["warnings"])
        balance.apply(self.doc, suggestion)
        self.assertEqual(self.doc, original)
        self.doc["duck_db"] = 6
        result, audio = self.exported("只有伴奏")
        self.assertTrue(result["ducking"]["bypass"])
        np.testing.assert_array_equal(audio["backing"], self.music)
        # 未分配的强噪声，以及不足 0.3 秒的片段都不应成为整首歌的音量锚点。
        self.write(self.a, self.rng.uniform(-.8, .8, self.n))
        self.doc["segments"] = [project.segment(self.rate, self.rate + 1600, tracks=[self.a])]
        self.assertTrue(self.suggest()["warnings"])

    def test_mixed_roles_and_alignment(self):
        self.doc["segments"][1]["harmony"].clear()
        self.doc["alignment"]["status"] = "shifted"
        proposal = self.suggest()
        self.assertIn("兼唱", proposal["details"][self.h]["reason"])
        self.assertEqual(proposal["duck_db"], 0)
        self.assertEqual(proposal["gains"]["backing"], 0)
        self.assertTrue(proposal["warnings"])
        self.doc["alignment"].update(status="uncertain", original_status="inconsistent")
        pending = self.suggest()
        self.assertEqual(pending["duck_db"], 0)
        self.assertEqual(pending["gains"]["backing"], 0)
        self.assertTrue(pending["warnings"])

    def test_smooth_depth_and_recombination_across_blocks(self):
        before, original = self.exported("原始")
        self.assertTrue(before["ducking"]["bypass"])
        self.doc["duck_db"] = 6.
        changed, processed = self.exported("处理")
        self.assertFalse(changed["ducking"]["bypass"])
        for k in self.stems:
            np.testing.assert_array_equal(processed[k], original[k])
        db = -20 * np.log10(processed["backing"] / self.music)
        np.testing.assert_array_equal(db[:, 0], db[:, 1])
        self.assertFalse(db[:2 * self.rate].any())
        self.assertLessEqual(np.max(db), 6.00001)
        self.assertGreater(np.min(db[3 * self.rate:6 * self.rate]), 5.99)
        self.assertLess(db[-1, 0], .001)
        self.assertLess(abs(np.diff(db[:, 0])).max(), .008)
        self.assertEqual(changed["bus"]["delay_samples"], 0)
        self.assertEqual(changed["frames"], self.n)
        self.doc["duck_db"] = 0.
        _, restored = self.exported("还原")
        np.testing.assert_array_equal(restored["backing"], original["backing"])

    def test_manual_offset_and_bypass(self):
        self.doc["duck_db"] = 5.
        a, b, h = self.doc["tracks"]
        a["offset"] = self.rate // 2
        b["mute"] = h["mute"] = True
        active, audio = self.exported("偏移")
        index = int(2.5 * self.rate)
        np.testing.assert_array_equal(audio["backing"][:index], self.music[:index])
        self.assertLess(audio["backing"][index + self.rate, 0], self.music[index + self.rate, 0])
        self.assertEqual(active["frames"], self.n + self.rate // 2)
        dry, raw = self.exported("干声", dry=True)
        self.assertTrue(dry["ducking"]["bypass"])
        np.testing.assert_array_equal(raw["backing"][:self.n], self.music)
        self.doc["backing"]["locked"] = True
        locked, _ = self.exported("锁定")
        self.assertTrue(locked["ducking"]["bypass"])
        self.doc["backing"].update(locked=False, solo=True)
        solo, alone = self.exported("独听伴奏")
        self.assertTrue(solo["ducking"]["bypass"])
        np.testing.assert_array_equal(alone["backing"][:self.n], self.music)

    def test_no_double_duck_when_harmony_enters_and_quiet_bed_does_not_change(self):
        self.doc["duck_db"] = 3.
        self.doc["backing"]["gain_db"] = -28.
        suggestion = self.suggest()
        self.assertEqual(suggestion["duck_db"], 0.)
        self.assertEqual(suggestion["gains"]["backing"], -28.)
        depth, _ = balance._envelope(self.doc, self.stems, [self.a, self.b], None)
        with_harmony, _ = balance._envelope(self.doc, self.stems, [self.a, self.b, self.h], None)
        np.testing.assert_array_equal(depth, with_harmony)

    def test_a_cappella_backing_is_reported_as_silent(self):
        self.root = self.folder / "清唱"
        song = project.create(self.root, "清唱", self.folder / "输入.wav",
                              self.write("空伴奏", np.zeros(self.n)), roles=("na",))
        key = song["tracks"][0]["id"]
        song["segments"][0]["tracks"] = [key]
        self.doc, self.stems = song, {key: self.stems[self.a]}
        self.assertEqual(self.suggest()["duck_db"], 0.)
        self.doc["duck_db"] = 3.
        result, files = self.exported("清唱导出")
        self.assertEqual(result["ducking"]["reason"], "伴奏全程静音")
        self.assertTrue(result["ducking"]["bypass"])
        self.assertFalse(files["backing"].any())


if __name__ == "__main__":
    unittest.main()
