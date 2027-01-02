from copy import deepcopy
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_project as ep


class ProjectTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.voice, self.music, self.ref = [self.folder / s for s in ("v.wav", "b.wav", "r.wav")]
        self.root = self.folder / "原工程"
        self.rate = 44100
        self.n = 3 * self.rate
        x, y = np.random.default_rng(24).normal(0, .05, (2, self.n))
        for f, signal in zip((self.voice, self.music, self.ref), (x, y, x + y)):
            sf.write(f, signal, self.rate, subtype="FLOAT")

    def make(self, **args):
        return ep.create(self.root, "相同的歌名", self.voice, self.music, **args)

    def test_stable_owner_with_identical_inputs_and_names(self):
        doc = self.make(reference=self.ref)
        self.assertEqual(doc["alignment"]["status"], "aligned")
        moved = self.folder / "改名"
        self.root.rename(moved)
        other = self.make(reference=self.ref)
        self.assertNotEqual(doc["id"], other["id"])
        with self.assertRaises(ValueError):
            ep.save(moved, other)
        self.assertEqual(ep.verify(moved, ep.load(moved)), doc)
        shutil.copyfile(self.root / "project.json", moved / "autosave.json")
        with self.assertRaises(ValueError):
            ep.load(moved, recover=True)
        with self.assertRaises(FileExistsError):
            self.make()

    def test_missing_changed_and_wrong_file(self):
        doc = self.make()
        self.assertEqual(doc["alignment"]["status"], "uncertain")
        target = self.root / "media/voice.wav"
        target.unlink()
        self.assertEqual(ep.missing(self.root, ep.load(self.root)), ["voice"])
        with self.assertRaises(ValueError):
            ep.relocate(self.root, doc, "voice", self.music)
        self.assertFalse(target.exists())
        target.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            ep.verify(self.root, doc)
        ep.relocate(self.root, doc, "voice", self.voice)
        self.assertEqual(next(self.root.glob("changed-*.wav")).read_bytes(), b"changed")
        self.assertEqual(target.read_bytes(), self.voice.read_bytes())
        self.assertEqual(ep.missing(self.root, doc), [])

    def test_duplicate_assignment_and_damaged_bindings_fail_closed(self):
        doc = self.make()
        for path in ("../voice.wav", "/audio.wav", "media/backing.wav"):
            bad = deepcopy(doc)
            bad["media"]["voice"]["path"] = path
            with self.assertRaises(ValueError):
                ep.save(self.root, bad)
        bad = deepcopy(doc)
        bad["media"]["voice"]["sha256"] = "a" * 64
        (self.root / "project.json").write_text(json.dumps(bad))
        with self.assertRaises(ValueError):
            ep.load(self.root)
        ed = ep.Editor(doc)
        with self.assertRaises(ValueError):
            ed.add_track("na")
        with self.assertRaises(ValueError):
            ed.change(lambda d: d["tracks"][0].update(model="../wrong.pth"))
        with self.assertRaises(ValueError):
            ed.change(lambda d: d["tracks"][0].update(pan=float("nan")))
        self.assertEqual(ed.doc, doc)

    def test_editor_independent_tracks_split_merge_recovery(self):
        doc = self.make()
        ed = ep.Editor(doc)
        a, b = [t["id"] for t in doc["tracks"]]
        s = doc["segments"][0]["id"]
        ed.split(s, 44101)
        ed.boundary(s, "end", 44102)
        self.assertEqual(ed.doc["segments"][1]["start"], 44102)
        parts = [p["id"] for p in ed.doc["segments"]]
        ed.assign(parts, [a, b])
        ed.assign([s], [b])
        with self.assertRaises(ValueError):
            ed.merge(parts)
        self.assertTrue(ed.undo())
        self.assertTrue(ed.redo())
        ed.undo()
        ed.merge(parts)
        self.assertEqual(ed.doc["segments"][0]["end"], self.n)
        c = ed.add_track("yn")
        ed.assign([s], [c])
        ed.change(lambda d: d["segments"][0]["harmony"].update({c: -3}))
        ed.remove_track(c)
        self.assertEqual(ed.doc["segments"][0]["harmony"], {})
        ed.undo()
        ep.save(self.root, ed.doc, autosave=True)
        self.assertEqual(ep.load(self.root), doc)
        self.assertEqual(ep.load(self.root, recover=True), ed.doc)
        ep.save(self.root, ed.doc)
        self.assertFalse((self.root / "autosave.json").exists())
        (self.root / "project.json").write_bytes(b"{")
        recovered = ep.load(self.root, recover=True)
        self.assertEqual(recovered, doc)
        ep.save(self.root, recovered)
        self.assertEqual(next(self.root.glob("broken-*.json")).read_bytes(), b"{")

    def test_transaction_keeps_previous_version_on_replace_error(self):
        doc = self.make()
        change = dict(doc, title="新名字")
        real = ep.os.replace

        def interrupt(a, b):
            if b.name == "project.json":
                raise PermissionError("busy")
            return real(a, b)

        with patch.object(ep.os, "replace", side_effect=interrupt), self.assertRaises(PermissionError):
            ep.save(self.root, change)
        self.assertEqual(ep.load(self.root), doc)
        self.assertEqual(ep.load(self.root, recover=True), doc)
        self.assertFalse(list(self.root.glob(".save-*")))

    def test_lyrics_absolute_timestamps_gaps_and_lrc_end(self):
        lyrics = self.folder / "timing.lrc"
        lyrics.write_text("[offset:10]\n[00:00.001][00:00.909]a\n[00:02.110]b\n[00:02.850]", encoding="utf-8")
        doc = self.make(lyrics=lyrics)
        parts = doc["segments"]
        self.assertEqual([p["start"] for p in parts], [485, 40528, 93492])
        self.assertEqual(parts[-1]["end"], 126126)
        subs = self.folder / "timing.srt"
        subs.write_text("1\n00:00:00,101 --> 00:00:01,105\none\n\n2\n00:00:01,207 --> 00:00:02,000\ntwo")
        edit = ep.Editor(doc)
        edit.lyrics(subs)
        self.assertEqual(edit.doc["segments"][0]["end"], 48730)
        self.assertEqual(edit.doc["segments"][1]["start"], 53229)
        edit.undo()
        self.assertEqual(edit.doc, doc)

    def test_convert_mixed_rates_and_restore(self):
        sf.write(self.music, np.random.default_rng(12).normal(0, .02, (48000 * 3, 2)), 48000)
        self.voice = self.folder / "v.flac"
        sf.write(self.voice, np.random.default_rng(3).normal(0, .03, self.n), self.rate)
        doc = self.make()
        self.assertEqual(doc["media"]["backing"]["source_rate"], 48000)
        for key, src in (("voice", self.voice), ("backing", self.music)):
            (self.root / "media" / (key + ".wav")).unlink()
            ep.relocate(self.root, doc, key, src)
        ep.verify(self.root, doc)

    def test_no_fake_vocals_or_truncation(self):
        with self.assertRaises(ValueError):
            ep.create(self.root, "x", self.voice, self.voice)
        sf.write(self.music, np.zeros(self.n - 882), self.rate)
        with self.assertRaises(ValueError):
            self.make()
        self.assertFalse(self.root.exists())
        sf.write(self.voice, np.zeros(self.n - 882), self.rate)
        with self.assertRaises(ValueError):
            self.make()
