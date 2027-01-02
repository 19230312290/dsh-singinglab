from copy import deepcopy
import os
from pathlib import Path
import random
import sys
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_project as project
import ensemble_render as render
import ensemble_worker as worker


class TimelineTest(unittest.TestCase):
    def test_seed_stream_is_independent_of_model_loads_and_continues_across_blocks(self):
        import edit_worker

        # Simulate Torch randomness consumed by cold voice and lazy pitch
        # initialization. Some engines also split a block into two calls.
        rng = random.Random()
        torch = SimpleNamespace(manual_seed=rng.seed, cuda=SimpleNamespace(is_available=lambda: False))
        seeds = []

        class Generator:
            def infer(self, n, *, amplitude):
                value = rng.random() * amplitude
                seeds.append(value)
                return np.full(n, value, np.float32)

        def pipeline(*, net_g, audio, **kwargs):
            for _ in range(pitch_cost):
                rng.random()
            n = len(audio) // 2
            return np.r_[net_g.infer(n, amplitude=.5), net_g.infer(len(audio)-n, amplitude=.5)]

        def load(cfg):
            for _ in range(voice_cost):
                rng.random()
            return SimpleNamespace(net_g=model, hubert_model=None, vc=SimpleNamespace(pipeline=pipeline),
                                   use_f0=True, version="v2", tgt_sr=16000)

        model = Generator()
        state, np_state = random.getstate(), np.random.get_state()
        self.addCleanup(random.setstate, state)
        self.addCleanup(np.random.set_state, np_state)
        with TemporaryDirectory() as tmp, patch.dict(sys.modules, torch=torch), patch.object(edit_worker, "voice", load):
            src, out = Path(tmp) / "input.wav", Path(tmp) / "output.wav"
            sf.write(src, np.full(13 * 16000, .1, np.float32), 16000)
            takes = []
            for voice_cost, pitch_cost in ((73, 22), (0, 0), (12, 0)):
                worker._run(dict(source=src, output=out, cfg={}, key=0))
                takes.append(sf.read(out)[0])
            np.testing.assert_array_equal(takes[0], takes[1])
            np.testing.assert_array_equal(takes[0], takes[2])
            self.assertEqual(len(set(seeds[:4])), 4)
            self.assertEqual(seeds, seeds[:4] * 3)
            self.assertNotIn("infer", vars(model))
            # Regular single-voice edits must still use the unwrapped engine.
            rng.seed(991)
            edit_worker.render({}, np.ones(16000), None, 0)
            self.assertNotIn(seeds[-1], seeds[:4])

    def test_short_engine_output_keeps_every_sample_and_the_last_word(self):
        # Simulate the ContentVec shortfall across both 12 s block boundaries.
        rng = np.random.default_rng(585)
        x = rng.normal(0, .03, 16000 * 30 + 121).astype("f")
        out = worker.convert(x, 16000, lambda v: (v[:-320], 16000))
        np.testing.assert_allclose(out, x, atol=1e-7)

    def test_other_clocks_and_tiny_final_block(self):
        for rate in (40000, 44100, 48000):
            x = np.zeros(12 * rate + 3, np.float32)
            positions = (rate + 23, 12 * rate - 11)
            x[list(positions)] = 1
            out = worker.convert(x, rate, lambda v: (v[:-160], 16000))
            self.assertEqual(len(out), len(x))
            for pos in positions:
                a = pos - 60
                self.assertLessEqual(abs(a + np.argmax(out[a:pos + 60]) - pos), 1)

    def test_broken_engine_is_not_padded_into_a_success(self):
        with self.assertRaisesRegex(RuntimeError, "时长"):
            worker.convert(np.ones(16000), 16000, lambda v: (v[:-2000], 16000))
        with self.assertRaisesRegex(RuntimeError, "无效"):
            worker.convert(np.ones(16000), 16000, lambda v: (v * np.nan, 16000))


class RenderTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.root = self.home / "session"
        self.rate = r = 16000
        self.n = r * 30
        src, backing = self.home / "v.wav", self.home / "b.wav"
        rng = np.random.default_rng(588)
        for p in (src, backing):
            sf.write(p, rng.normal(0, .03, self.n), r, subtype="FLOAT")
        self.doc = project.create(self.root, "test", src, backing)
        self.a, self.b = a, b = [track["id"] for track in self.doc["tracks"]]
        self.doc["segments"] = [
            project.segment(start * r, end * r, tracks=ids)
            for start, end, ids in ((0, 4, []), (4, 10, [a]), (10, 16, [b]),
                                    (16, 24, [a, b]), (24, 28, [a, b]), (28, 30, [a]))]
        self.doc["segments"][4]["harmony"][b] = 3
        project.save(self.root, self.doc)
        for t in self.doc["tracks"]:
            folder = self.home / "voices" / t["model"]
            folder.mkdir(parents=True)
            for ext in ("pth", "index"):
                (folder / ("model." + ext)).write_bytes(b"fixture-a")
        self.calls = []
        self.enterContext(patch.object(render, "_HOME", self.home))
        self.enterContext(patch.object(render._Worker, "convert", side_effect=self.synthesize))

    def synthesize(self, source, cfg, key, out):
        model = Path(cfg["rvcModel"]).parent.name
        self.calls.append((model, key))
        value = (.2 if model.endswith("na") else .3) + key * .01
        sf.write(out, np.full(self.n, value, dtype="f"), self.rate, subtype="FLOAT")

    def test_duet_and_harmony_then_reassign_reopen_undo(self):
        snapshot = deepcopy(self.doc)
        paths = render.render(self.root, self.doc)
        self.assertEqual(snapshot, self.doc)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(paths, render.cached(self.root, project.load(self.root)))
        a, b = (sf.read(paths[t])[0] for t in (self.a, self.b))
        r = self.rate
        self.assertEqual(len(a), self.n)
        self.assertFalse(a[:4*r].any() or a[10*r:16*r].any() or b[:10*r].any() or b[28*r:].any())
        self.assertAlmostEqual(a[5*r], .2)
        self.assertAlmostEqual(a[24*r], .2)  # No dip when only the other track changes key.
        self.assertAlmostEqual(a[-1], .2)
        self.assertAlmostEqual(b[12*r], .3)
        self.assertAlmostEqual(b[22*r], .3)
        self.assertAlmostEqual(b[26*r], .33)
        ed = project.Editor(self.doc)
        ed.assign([self.doc["segments"][2]["id"]], [self.a])
        with self.assertRaises(RuntimeError):
            render.cached(self.root, ed.doc)
        reassigned = render.render(self.root, ed.doc)
        self.assertNotEqual(paths, reassigned)
        self.assertEqual(len(self.calls), 3)
        ed.undo()
        self.assertEqual(paths, render.cached(self.root, ed.doc))
        ed.doc["tracks"][0].update(gain_db=-3, pan=.4, mute=True, solo=True,
                                   locked=True, bypass=True, offset=150, deess=True)
        ed.doc["tracks"][0]["effects"]["eq"]["enabled"] = True
        self.assertEqual(paths, render.cached(self.root, ed.doc))

    def test_order_dependent_v1_cache_is_neither_reused_nor_removed(self):
        with patch.object(render, "_VERSION", "ensemble-v1"):
            old = render.render(self.root, self.doc)
        with self.assertRaises(RuntimeError):
            render.cached(self.root, self.doc)
        new = render.render(self.root, self.doc)
        self.assertNotEqual(new, old)
        self.assertEqual(len(self.calls), 6)
        self.assertEqual(render.cached(self.root, self.doc), new)
        with patch.object(render, "_VERSION", "ensemble-v1"):
            self.assertEqual(render.cached(self.root, self.doc), old)

    def test_cache_corruption_time_and_pitch(self):
        paths = render.render(self.root, self.doc)
        paths[self.a].write_bytes(b"truncated")
        paths[self.b].with_suffix(".json").write_text("[", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            render.cached(self.root, self.doc)
        self.assertEqual(paths, render.render(self.root, self.doc))
        self.assertEqual(len(self.calls), 3)
        self.doc["segments"][1]["start"] += 1
        with self.assertRaises(RuntimeError):
            render.cached(self.root, self.doc)
        render.render(self.root, self.doc)
        self.assertEqual(len(self.calls), 3)
        self.doc["tracks"][0]["key"] = 2
        with self.assertRaises(RuntimeError):
            render.cached(self.root, self.doc)
        render.render(self.root, self.doc)
        self.assertEqual(self.calls[3:], [("voice-nine-na", 2)])

    def test_model_and_active_index_invalidate_even_with_same_stat(self):
        render.render(self.root, self.doc)
        for ext in ("pth", "index"):
            if ext == "index":
                self.doc["tracks"][0]["index_rate"] = .1
                render.render(self.root, self.doc)
            original = self.home / "voices/voice-nine-na" / ("model." + ext)
            stat = original.stat()
            original.write_bytes(b"fixture-b")
            os.utime(original, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            with self.assertRaises(RuntimeError):
                render.cached(self.root, self.doc)
            before = len(self.calls)
            render.render(self.root, self.doc)
            self.assertEqual(len(self.calls), before + 1)

    def test_cancel_retries_without_repeating_finished_parts(self):
        stop, events = Event(), []

        def progress(tid, status, message):
            events.append((tid, status))
            if tid == self.a and status == "完成":
                stop.set()

        with self.assertRaises(render.Cancelled):
            render.render(self.root, self.doc, progress=progress, cancel=stop)
        self.assertIn((self.b, "已取消"), events)
        self.assertEqual(len(self.calls), 1)
        render.render(self.root, project.load(self.root))
        self.assertEqual(len(self.calls), 3)

    def test_missing_role_continues_other_tracks_and_retry(self):
        model = self.home / "voices/voice-nine-na/model.pth"
        model.unlink()
        events = []
        with self.assertRaisesRegex(RuntimeError, "模型"):
            render.render(self.root, self.doc, progress=lambda t, s, m: events.append((t, s)))
        self.assertIn((self.a, "失败"), events)
        self.assertIn((self.b, "完成"), events)
        model.write_bytes(b"new")
        render.render(self.root, self.doc)
        self.assertEqual([key for _, key in self.calls], [0, 3, 0])

    def test_silent_tracks_do_not_need_the_engine(self):
        self.doc["segments"] = [project.segment(0, self.n)]
        with patch.object(render, "_voice", side_effect=AssertionError):
            paths = render.render(self.root, self.doc)
            self.assertEqual(paths, render.cached(self.root, self.doc))
        self.assertFalse(self.calls)
        for p in paths.values():
            audio, rate = sf.read(p)
            self.assertEqual((len(audio), rate), (self.n, self.rate))
            self.assertFalse(audio.any())

    def test_missing_engine_and_failed_write_preserve_prior_results(self):
        paths = render.render(self.root, self.doc)
        old = deepcopy(self.doc)
        self.doc["tracks"][0]["protect"] = .23
        with patch.object(render._Worker, "convert", side_effect=OSError("磁盘不足")):
            with self.assertRaisesRegex(RuntimeError, "磁盘不足"):
                render.render(self.root, self.doc)
        self.assertEqual(paths, render.cached(self.root, old))
        with self.assertRaisesRegex(RuntimeError, "引擎"):
            render._Worker(None, None)._start({"applioDir": str(self.home)})
        self.assertFalse(list(self.root.rglob(".part-*")))

    def test_changed_source_or_illegal_model_rejected_before_conversion(self):
        self.doc["tracks"][0]["model"] = "../other"
        with self.assertRaises(ValueError):
            render.render(self.root, self.doc)
        (self.root / "media/voice.wav").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            render.render(self.root, project.load(self.root))
        self.assertFalse(self.calls)
