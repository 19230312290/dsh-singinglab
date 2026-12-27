"""验证整曲、修音和伴奏缓存的音色设置，不需要 GPU。"""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import edit_worker as worker
from voice_focus import options, require_retrieval


class FocusTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.addCleanup(worker._cache.clear)

    def test_old_recipe_can_switch_without_mutating_its_original_rate(self):
        cfg = {"rvcIndex": "voice.index", "indexRate": 0.3}
        self.assertEqual(options(cfg, True)["indexRate"], 0.75)
        self.assertEqual(options(cfg)["indexRate"], 0.3)
        self.assertEqual(options({}, True)["indexRate"], 0)
        self.assertEqual(options({**cfg, "voiceFocus": True}, False)["indexRate"], 0.3)

    def test_original_harmony_never_reused_after_switch(self):
        samples = np.ones((44100, 2), dtype=np.float32)
        (self.d / "back.mp3").touch()
        with patch.object(worker, "load44", return_value=samples):
            for focus, level in [(False, 1), (True, 0.6), (False, 1)]:
                np.testing.assert_allclose(worker._get_acc(self.d, 0, focus), level)

    def test_strength_is_used_only_when_retrieval_enabled(self):
        cfg = {"voiceFocus": True, "indexRate": .3, "rvcIndex": "voice.index"}
        for rate in (.75, .85, .95):
            self.assertEqual(options({**cfg, "focusRate": rate})["indexRate"], rate)
        self.assertEqual(options({**cfg, "focusRate": .95}, False)["indexRate"], .3)
        self.assertEqual(options({**cfg, "rvcIndex": "", "focusRate": .95})["indexRate"], 0)

    def test_relearning_invalidates_cached_vocal_and_accompaniment(self):
        samples = np.ones((220, 2), dtype=np.float32)
        with patch.object(worker, "load44", side_effect=[samples, samples * 0]), \
             patch.object(worker.librosa, "load", side_effect=[(samples[:, 0], 16000), (samples[:, 0] * .2, 16000)]):
            np.testing.assert_allclose(worker._get_acc(self.d, 0), .6)
            np.testing.assert_allclose(worker.dry16(self.d), 1)
            (self.d / "dry.flac").touch()
            (self.d / "inst.mp3").touch()
            np.testing.assert_allclose(worker._get_acc(self.d, 0), 0)
            np.testing.assert_allclose(worker.dry16(self.d), .2)

    def test_index_failure_is_not_silent_and_hook_is_restored(self):
        index = self.d / "中文.index"
        with self.assertRaises(RuntimeError), require_retrieval(index, True):
            pass
        index.touch()

        class Pipeline:
            def _retrieve_speaker_embeddings(self, feats, index, vectors, rate):
                return feats

        before = Pipeline._retrieve_speaker_embeddings
        with patch.dict(sys.modules, {"rvc.infer.pipeline": SimpleNamespace(Pipeline=Pipeline)}):
            with self.assertRaises(RuntimeError), require_retrieval(index, True):
                pass
            self.assertIs(Pipeline._retrieve_speaker_embeddings, before)
            with require_retrieval(index, True):
                self.assertEqual(Pipeline()._retrieve_speaker_embeddings(3, SimpleNamespace(ntotal=100), None, 0.75), 3)
            self.assertIs(Pipeline._retrieve_speaker_embeddings, before)

    def test_save_target_respects_rename_and_refuses_ambiguity(self):
        renamed = self.d / "如月 結那.MP3"
        renamed.touch()
        self.assertEqual(worker.mix_target(self.d), renamed)
        (self.d / "原唱.mp3").touch()
        with self.assertRaises(RuntimeError):
            worker.mix_target(self.d)
        (self.d / "mix.mp3").touch()
        self.assertEqual(worker.mix_target(self.d), self.d / "mix.mp3")

    def test_busy_audio_does_not_leave_new_voice_metadata(self):
        recipe, song, audio = [self.d / name for name in ("recipe.json", "song.json", "mix.mp3")]
        new = self.d / "new.mp3"
        for file in (recipe, song, audio, new):
            file.write_text(file.name)
        replace = Path.replace

        def locked(src, dest):
            if dest == audio:
                raise PermissionError("busy")
            return replace(src, dest)

        with patch.object(Path, "replace", locked), self.assertRaises(PermissionError):
            worker.publish_mix(audio, new, {recipe: {"voice": "other"}, song: {"voice": "other"}})
        for file in (recipe, song, audio):
            self.assertEqual(file.read_text(), file.name)
