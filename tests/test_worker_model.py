"""模拟本地引擎按文件路径、大小和时间缓存网络，不依赖显卡。"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import edit_worker as worker


class Converter:
    hubert_model = True
    net_g = loaded_model_key = None
    loads = 0

    def get_vc(self, path, sid):
        file = Path(path)
        st = file.stat()
        key = path, st.st_size, st.st_mtime_ns
        if self.loaded_model_key != key:
            data = file.read_bytes()
            if data == b"bad":
                raise ValueError("invalid weights")
            self.net_g = data
            self.loads += 1
            self.loaded_model_key = key


class WorkerModelTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "角色.pth"
        self.path.write_bytes(b"one")
        self.time = self.path.stat().st_mtime_ns
        self.cfg = {"rvcModel": str(self.path)}
        self.vc = Converter()
        core = SimpleNamespace(import_voice_converter=lambda: self.vc)
        self.enterContext(patch.object(worker, "applio", return_value=core))

    def replace(self, data):
        self.path.write_bytes(data)
        os.utime(self.path, ns=(self.time, self.time))

    def test_same_metadata_reloads_only_changed_content(self):
        self.assertEqual(worker.voice(self.cfg).net_g, b"one")
        self.replace(b"two")
        self.assertEqual(worker.voice(self.cfg).net_g, b"two")
        self.assertEqual(worker.voice(self.cfg).net_g, b"two")
        self.assertEqual(self.vc.loads, 2)

    def test_failed_load_does_not_mark_replacement_as_loaded(self):
        worker.voice(self.cfg)
        self.replace(b"bad")
        for _ in range(2):
            with self.assertRaises(ValueError):
                worker.voice(self.cfg)
        self.replace(b"two")
        self.assertEqual(worker.voice(self.cfg).net_g, b"two")

    def test_change_during_load_rejects_output_and_retries(self):
        load = self.vc.get_vc

        def swap(path, sid):
            load(path, sid)
            self.replace(b"two")

        with patch.object(self.vc, "get_vc", swap), self.assertRaises(RuntimeError):
            worker.voice(self.cfg)
        self.assertEqual(worker.voice(self.cfg).net_g, b"two")

    def test_missing_model_never_falls_back_to_loaded_network(self):
        worker.voice(self.cfg)
        self.path.unlink()
        with self.assertRaises(RuntimeError):
            worker.voice(self.cfg)

    def test_only_completed_cuda_switches_count_toward_collection(self):
        self.vc.config = SimpleNamespace(device="cuda:0")
        with patch("gc.collect") as collect:
            worker.voice(self.cfg)
            for _ in range(5):
                worker.voice(self.cfg)
            self.replace(b"bad")
            with self.assertRaises(ValueError):
                worker.voice(self.cfg)
            for i in range(1, 8):
                self.replace(f"{i:03}".encode())
                worker.voice(self.cfg)
                self.assertEqual(collect.call_count, i // 3)

    def test_cpu_switches_do_not_pause_for_collection(self):
        self.vc.config = SimpleNamespace(device="cpu")
        with patch("gc.collect") as collect:
            for i in range(7):
                self.replace(f"{i:03}".encode())
                worker.voice(self.cfg)
            collect.assert_not_called()
