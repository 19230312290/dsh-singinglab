from copy import deepcopy
from pathlib import Path
import sys
import tempfile
import threading
import unittest

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_harmony as h
import ensemble_project as project
import ensemble_render as render


def tone(hz, t):
    return .12 * np.sin(2 * np.pi * hz * t)


class HarmonyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.folder = self.base / "session"
        self.t = np.arange(24000) / 16000

    def session(self, x=None, bed=None):
        if x is None:
            x = tone(261.6256, self.t)
        if bed is None:
            bed = sum(tone(f, self.t) for f in (261.6256, 329.6276, 391.9954))
        sf.write(self.base / "v.wav", x, 16000, subtype="FLOAT")
        sf.write(self.base / "b.wav", bed, 16000, subtype="FLOAT")
        self.doc = project.create(self.folder, "isolated test", self.base / "v.wav", self.base / "b.wav")
        self.lead, self.second = self.doc["tracks"]
        self.a, self.b = self.lead["id"], self.second["id"]
        self.line = self.doc["segments"][0]
        self.line.update(text="long test vowel", tracks=[self.a])

    def analyze(self, key="C 大调", **kwargs):
        return h.suggest(self.folder, self.doc, [self.line["id"]], self.a, self.b, key, **kwargs)

    def test_long_tone_preview_edit_apply_undo_and_save(self):
        self.session()
        old = deepcopy(self.doc)
        proposal = self.analyze()
        self.assertEqual([s["shift"] for s in proposal["items"]], [4])
        self.assertEqual(self.doc, old)
        ed = project.Editor(self.doc)
        ed.change(lambda d: h.apply(d, proposal, [3]))
        self.assertEqual(render._intervals(ed.doc, self.lead), [[0, len(self.t), 0]])
        self.assertEqual(render._intervals(ed.doc, self.second)[0][2], 3)
        words = [s for s in ed.doc["segments"] if s["text"]]
        self.assertEqual(len(words), 1)
        self.assertEqual(words[0]["id"], self.line["id"])
        self.assertGreater(words[0]["end"] - words[0]["start"], 16000)
        project.save(self.folder, ed.doc)
        self.assertEqual(project.load(self.folder), ed.doc)
        self.assertTrue(ed.undo())
        self.assertEqual(ed.doc, old)
        h.apply(self.doc, proposal, [0])
        self.assertEqual(self.doc, old)

    def test_key_change_and_unrelated_melody(self):
        self.session()
        self.assertFalse(self.analyze("F♯ 大调")["items"])
        self.assertTrue(self.analyze("C 大调")["items"])
        self.lead["key"] = 1
        self.assertFalse(self.analyze()["items"])

    def test_conflicting_timing_still_blocks_automatic_harmony(self):
        self.session()
        self.doc["alignment"].update(status="uncertain", original_status="inconsistent")
        with self.assertRaisesRegex(ValueError, "核对起点"):
            self.analyze()

    def test_target_track_transpose_and_range(self):
        self.session()
        self.second["key"] = 2
        self.assertEqual(self.analyze()["items"][0]["shift"], 2)
        with self.assertRaises(ValueError):
            h.apply(self.doc, self.analyze(), [-2])
        self.second.update(role="to", model="voice-nine-to")
        self.assertFalse(self.analyze()["items"])

    def test_consensus_requires_evidence_and_rejects_conflicting_chords(self):
        t = np.arange(4800) / h.RATE
        def triad(freqs):
            return h._chroma(sum(tone(f, t) for f in freqs))
        c = triad((261.6256, 329.6276, 391.9954))
        g = triad((196., 246.94, 293.66))
        self.assertEqual(h._consensus([c] * 8 + [None])[0], 0)
        self.assertIsNone(h._consensus([c] * 8 + [g]))
        self.assertIsNone(h._consensus([c] + [None] * 9))

    def test_ultrahigh_period_cannot_fold_into_an_eligible_octave(self):
        t = np.arange(1200) / h.RATE
        for f in (880, 960, 987.77, 1045, 1046.50, 1174.66, 1318.51, 1567.98, 1605):
            self.assertIsNone(h._note(tone(f, t)))
            self.assertIsNone(h._note(sum(tone(k*f, t)*a for k, a in enumerate((0, .3, 1, .4, .4)))))
        self.session(tone(1046.5, self.t))
        self.assertFalse(self.analyze()["items"])

    def test_one_instrument_and_its_overtones_are_not_a_chord(self):
        t = np.arange(4800) / h.RATE
        for hz in (41.2, 49., 55., 61.735, 110., 130.8128, 146.832):
            bed = sum(tone(i * hz, t) * a for i, a in ((1, 1), (2, .45), (3, .42), (5, .37)))
            self.assertIsNone(h._chord(bed))

    def test_no_evidence_or_noisy_voice_no_change(self):
        self.session(np.random.default_rng(72).normal(0, .1, len(self.t)))
        self.assertFalse(self.analyze()["items"])
        self.assertIsNone(h._note(np.zeros(1200)))
        self.assertIsNone(h._chord(np.zeros(4800)))

    def test_wide_vibrato_and_continuous_slide(self):
        hz = 261.6256 * 2 ** ((1.2 * np.sin(2 * np.pi * 5 * self.t) + 4 * self.t) / 12)
        self.session(.2 * np.sin(2 * np.pi * np.cumsum(hz) / 16000))
        self.assertFalse(self.analyze()["items"])

    def test_existing_part_not_overwritten(self):
        self.session()
        proposal = self.analyze()
        self.line["tracks"].append(self.b)
        self.assertFalse(self.analyze()["items"])
        with self.assertRaises(ValueError):
            h.apply(self.doc, proposal, [3])
        self.line["tracks"].remove(self.b)
        self.doc["backing"]["offset"] = 50
        with self.assertRaises(ValueError):
            self.analyze()

    def test_cancellation_and_invalid_edits(self):
        self.session()
        flag = threading.Event()
        flag.set()
        with self.assertRaises(InterruptedError):
            self.analyze(cancel=flag)
        draft = self.analyze()
        with self.assertRaises(ValueError):
            h.apply(self.doc, draft, [13])
        with self.assertRaises(ValueError):
            h.apply(self.doc, draft, [])
        draft["items"][0]["start"] = -1
        with self.assertRaises(ValueError):
            h.apply(self.doc, draft, [3])
        self.assertEqual(len(self.doc["segments"]), 1)
