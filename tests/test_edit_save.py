"""保存后的音频、歌曲资料和修音记录必须属于同一次编辑。"""
import base64
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import edit_worker as worker


class EditSaveTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        edit = root / "edit"
        edit.mkdir()
        self.audio, self.song, self.cfg = (root / name for name in ("mix.mp3", "song.json", "recipe.json"))
        self.state = edit / "edit.json"
        self.audio.write_bytes(b"old")
        self.song.write_bytes(b'{"keyShift":0}')
        self.cfg.write_bytes(b'{"voice":"A"}')
        self.state.write_bytes(b'{"format":1,"key":0,"ops":[]}')
        self.files = [self.audio, self.song, self.cfg, self.state]
        self.msg = {
            "cmd": "saveEdit", "dir": str(edit), "cfg": str(self.cfg), "override": {"voice": "B"},
            "f0": base64.b64encode(np.full(10, 220, dtype=np.float32)).decode(),
            "editState": {"format": 1, "key": 2, "autoKey": 0, "voiceFocus": True,
                          "ops": [{"kind": "shift", "a": 0, "b": 3, "semitones": 1}]},
        }
        # 只替代声音合成与编码。保留实际的命令分发、文件暂存、替换和回退。
        voice = np.ones(4410, dtype=np.float32)
        self.enterContext(patch.object(worker, "dry16", return_value=voice))
        self.render = self.enterContext(patch.object(worker, "render", return_value=(voice, 44100)))
        self.enterContext(patch.object(worker, "_get_acc", return_value=voice))
        self.enterContext(patch.object(worker.P, "mix_song",
                                       side_effect=lambda *a, **kw: a[3].write_bytes(b"new")))

    def snapshot(self):
        return [p.read_bytes() if p.exists() else None for p in self.files]

    def test_save_updates_all_files(self):
        worker.handle(self.msg)
        self.assertEqual(self.audio.read_bytes(), b"new")
        self.assertEqual(json.loads(self.state.read_bytes()), self.msg["editState"])
        self.assertEqual(json.loads(self.song.read_bytes())["keyShift"], 2)
        self.assertEqual(json.loads(self.cfg.read_bytes())["voice"], "B")
        self.assertEqual(self.render.call_args.args[-1], 2)
        self.assertTrue(self.render.call_args.args[0]["voiceFocus"])

    def assert_busy_preserves_files(self, busy):
        before = self.snapshot()
        replace = Path.replace

        def locked(src, dest):
            if dest == busy:
                raise PermissionError("busy")
            return replace(src, dest)

        with patch.object(Path, "replace", locked), self.assertRaises(PermissionError):
            worker.handle(self.msg)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(list(self.song.parent.glob(".singinglab-save-*")))

    def test_busy_edit_record_keeps_original_song_and_recipe(self):
        self.assert_busy_preserves_files(self.state)

    def test_busy_audio_restores_edit_record(self):
        self.assert_busy_preserves_files(self.audio)

    def test_first_save_removes_new_record_on_failure_then_can_retry(self):
        self.state.unlink()
        self.assert_busy_preserves_files(self.audio)
        worker.handle(self.msg)
        self.assertEqual(json.loads(self.state.read_bytes()), self.msg["editState"])

    def test_record_changed_during_render_is_preserved(self):
        before = self.snapshot()
        def render(*args):
            self.state.write_bytes(b'{"key":-1}')
            return np.ones(4410, dtype=np.float32), 44100
        self.render.side_effect = render
        with self.assertRaisesRegex(RuntimeError, "歌曲文件变了"):
            worker.handle(self.msg)
        self.assertEqual(self.snapshot(), before[:-1] + [b'{"key":-1}'])

    def test_missing_or_invalid_record_fails_before_render(self):
        for state in (None, {}, {**self.msg["editState"], "ops": "bad"}):
            with self.assertRaises(ValueError):
                worker.handle({**self.msg, "editState": state})
        self.render.assert_not_called()

    def test_legacy_command_still_leaves_record_to_caller(self):
        old = self.state.read_bytes()
        worker.handle({**self.msg, "cmd": "save", "key": 1})
        self.assertEqual(json.loads(self.song.read_bytes())["keyShift"], 1)
        self.assertEqual(self.state.read_bytes(), old)
