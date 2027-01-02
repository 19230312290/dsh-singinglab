import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_bridge as bridge
import ensemble_studio as studio


class BridgeTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.source = root / "测试 歌曲"
        self.edit = self.source / "edit"
        self.edit.mkdir(parents=True)
        self.folder = root / hashlib.sha256(b"song").hexdigest()
        x, y = np.random.default_rng(5).normal(0, .05, (2, 64000))
        sf.write(self.edit / "dry.flac", x, 32000)
        sf.write(self.edit / "inst.wav", y, 32000)
        self.request = dict(id="song", title="同名", folder=str(self.folder), directory=str(self.source),
                            sources={k: bridge.project.digest(p) for k, p in bridge.source_files(self.source).items()},
                            lines=[dict(start=.3, text="甲"), dict(start=1, text="乙"),
                                   dict(start=1, text="丙"), dict(start=2, text="越界")])

    def test_alternate_preserve_pickup_and_release_reopen_existing_take(self):
        folder = bridge.prepare(self.request)
        doc = bridge.project.load(folder)
        a, b = doc["tracks"]
        self.assertEqual([(s["start"], s["end"], s["tracks"], s["text"]) for s in doc["segments"]],
                         [(0, 32000, [a["id"]], "甲"), (32000, 64000, [b["id"]], "乙 / 丙")])
        self.assertEqual(bridge.phrases(doc, [])[0]["end"], 64000)
        doc["segments"][0]["tracks"].append(b["id"])
        bridge.project.save(folder, doc)
        self.assertEqual(bridge.project.load(bridge.prepare(dict(self.request, lines=[]))), doc)
        path = folder / "binding.json"
        binding = json.loads(path.read_text())
        path.write_text(json.dumps(dict(binding, song="other")))
        with self.assertRaises(ValueError):
            bridge.prepare(self.request)
        self.assertEqual(bridge.project.load(folder), doc)

    def test_abort_never_publishes_or_overwrites(self):
        with self.assertRaises(InterruptedError):
            bridge.prepare(self.request, Mock(is_set=lambda: True))
        self.assertFalse(self.folder.exists())
        with self.assertRaises(ValueError):
            bridge.prepare(dict(self.request, id="other"))
        (self.edit / "inst.wav").write_bytes(b"wrong")
        with self.assertRaises(ValueError):
            bridge.prepare(self.request)
        self.assertFalse(self.folder.exists())

    def test_host_shutdown_during_edit_retains_explicit_save(self):
        app = object.__new__(studio.Studio)
        app.busy, app.dirty, app.project_dir = False, True, bridge.prepare(self.request)
        app.project = bridge.project
        app.root, app.player, app.temp = Mock(), Mock(), Mock()
        doc = bridge.project.load(self.folder)
        app.editor = bridge.project.Editor(doc)
        app.editor.doc["title"] = "未保存"
        app.host_exit()
        self.assertEqual(bridge.project.load(self.folder)["title"], "同名")
        self.assertEqual(bridge.project.load(self.folder, recover=True)["title"], "未保存")
        app.root.destroy.assert_called_once()
