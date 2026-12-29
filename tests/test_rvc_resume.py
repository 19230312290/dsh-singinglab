"""断点只绑定换声真正使用的模型文件。合成夹具，无需声库和 GPU。"""

import contextlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets" / "sing"))
import prepare


class RvcResumeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.audio = self.work / "input.wav"
        self.model = self.work / "角色 (A).pth"
        self.index = self.work / "角色 (A).index"
        self.out = self.work / "cover.wav"
        self.audio.write_bytes(b"audio")
        self.model.write_bytes(b"A")
        self.index.write_bytes(b"1")
        self.cfg = dict(rvcModel=str(self.model), rvcIndex=str(self.index), indexRate=.95)
        self.calls = []

    def resume(self, render=None):
        step, _ = prepare.resume_steps(self.work, self.audio, self.cfg, -2, 10)
        dry = self.work / "dry.wav"

        def load():
            self.calls.append("load")
            dry.write_bytes(self.audio.read_bytes())

        def convert():
            self.calls.append("rvc")
            index = self.index.read_bytes() if self.cfg["indexRate"] else b""
            self.out.write_bytes(self.model.read_bytes() + index)

        with patch.object(prepare, "emit"):
            step("load", dry, load)
            step("rvc", self.out, render or convert)

    def replace(self, path, data):
        old = path.stat()
        path.write_bytes(data)
        os.utime(path, ns=(old.st_atime_ns, old.st_mtime_ns))

    def test_same_path_and_metadata_changed_weights(self):
        self.resume()
        self.resume()
        self.replace(self.model, b"B")
        self.resume()
        self.resume()
        self.assertEqual(self.out.read_bytes(), b"B1")
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_only_active_index_changes(self):
        self.resume()
        self.replace(self.index, b"2")
        self.resume()
        self.resume()
        self.assertEqual(self.out.read_bytes(), b"A2")
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_disabled_index_and_touch_do_not_invalidate(self):
        self.cfg["indexRate"] = 0
        self.resume()
        self.index.unlink()
        os.utime(self.model, (1_000_000, 1_000_000))
        self.resume()
        self.assertEqual(self.calls, ["load", "rvc"])

    def test_relative_model_is_read_in_converter_directory(self):
        engine = self.work / "engine"
        engine.mkdir()
        self.cfg.update(applioDir=str(engine), rvcModel=self.model.name)
        self.model = engine / self.model.name
        self.model.write_bytes(b"A")
        with contextlib.chdir(self.work):
            self.resume()
            self.replace(self.model, b"B")
            self.resume()
            self.resume()
        self.assertEqual(self.out.read_bytes(), b"B1")
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_applio_uses_added_index_for_trained_path(self):
        alias = self.work / "trained.index"
        alias.write_bytes(b"0")
        self.index = self.work / "added.index"
        self.index.write_bytes(b"1")
        self.cfg["rvcIndex"] = str(alias)
        self.resume()
        self.replace(self.index, b"2")
        self.resume()
        self.resume()
        self.assertEqual(self.out.read_bytes(), b"A2")
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_missing_asset_cannot_hide_behind_cached_output(self):
        for path in (self.index, self.model):
            with self.subTest(path=path.name):
                self.resume()
                data = path.read_bytes()
                path.unlink()
                with self.assertRaises(FileNotFoundError):
                    self.resume()
                path.write_bytes(data)

    def test_legacy_manifest_keeps_upstream_only(self):
        self.resume()
        manifest = self.work / "resume.json"
        saved = json.loads(manifest.read_text(encoding="utf-8"))
        stat = self.out.stat()
        saved["steps"][-1] = ["rvc", [stat.st_size, stat.st_mtime_ns]]
        manifest.write_text(json.dumps(saved), encoding="utf-8")
        self.resume()
        self.resume()
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_failed_render_is_never_reused(self):
        self.resume()
        self.model.write_bytes(b"B")

        def fail():
            self.out.write_bytes(b"partial")
            raise RuntimeError("cancelled")

        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.resume(fail)
        self.resume()
        self.assertEqual(self.out.read_bytes(), b"B1")
        self.assertEqual(self.calls, ["load", "rvc", "rvc"])

    def test_change_during_render_cannot_seed_the_next_hit(self):
        def swap():
            self.out.write_bytes(b"A1")
            self.replace(self.model, b"B")

        self.resume(swap)
        self.resume()
        self.assertEqual(self.out.read_bytes(), b"B1")
        self.assertEqual(self.calls, ["load", "rvc"])
