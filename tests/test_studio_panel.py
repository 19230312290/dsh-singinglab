import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import studio_panel as panel


def controls():
    entries = dict(reduction_db="3", low_db="-1", mid_db="2", mid_hz="1300", high_db="-0.5",
                   threshold_db="-18", ratio="2.2", attack_ms="15", release_ms="120", makeup_db="0",
                   wet="13.5", decay_s="1.2", predelay_ms="20")
    flags = dict(breath=True, eq=True, compressor=False, reverb=True)
    return entries, flags


class PanelTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.paths = {"parent": str(self.folder)}
        for key in ("voice", "backing", "reference"):
            path = self.folder / (key + ".wav")
            path.write_bytes(key.encode())
            self.paths[key] = str(path)
        self.settings = panel.configuration("neutral", *controls())
        self.engine = Mock()

    def test_configuration_retains_numbers_and_temporary_bypass_does_not_erase_switches(self):
        fields, flags = controls()
        disabled = panel.configuration("neutral", fields, flags, True)
        self.assertFalse(any(disabled[name]["enabled"] for name in flags))
        self.assertEqual(flags, dict(breath=True, eq=True, compressor=False, reverb=True))
        self.assertEqual(disabled["reverb"]["wet"], .135)
        self.assertEqual(disabled["eq"]["mid_hz"], 1300)
        self.assertEqual(disabled["compressor"]["ratio"], 2.2)
        self.assertEqual(self.settings["reverb"]["enabled"], True)
        self.assertEqual(json.loads(json.dumps(self.settings, allow_nan=False)), self.settings)

    def test_invalid_numbers_and_infinities_are_rejected(self):
        for key, raw in (("wet", "50.1"), ("release_ms", "9"), ("makeup_db", ""),
                         ("low_db", "inf"), ("ratio", "nan"), ("decay_s", "0")):
            values, flags = controls()
            values[key] = raw
            with self.subTest(key=key), self.assertRaises(ValueError):
                panel.configuration("neutral", values, flags)

    def test_destination_requires_existing_parent_but_never_reuses_previous_result(self):
        for bad in ("", self.paths["voice"], str(self.folder / "missing")):
            with self.assertRaises(ValueError):
                panel.new_destination(bad)
        first = panel.new_destination(str(self.folder))
        self.assertFalse(first.exists())
        self.assertEqual(first.parent, self.folder)
        first.mkdir()
        self.assertNotEqual(panel.new_destination(str(self.folder)), first)

    def test_wrong_or_missing_stems_are_rejected_before_export(self):
        for key, path in (("reference", ""), ("backing", str(self.folder / "missing.wav")),
                          ("backing", self.paths["voice"]), ("voice", self.paths["reference"])):
            with self.subTest(key=key), self.assertRaises(ValueError):
                panel.render(self.engine, dict(self.paths, **{key: path}), True, self.settings)
        self.engine.export.assert_not_called()

    def test_comparison_uses_matching_original_and_does_not_mutate_controls(self):
        def export(voice, target, config, *, reference, backing):
            self.assertEqual(voice, Path(self.paths["voice"]))
            self.assertEqual(backing, Path(self.paths["backing"]) if reference else None)
            config["eq"]["enabled"] = False
            name = "mix.wav" if reference else "voice.wav"
            target.mkdir()
            (target / name).write_bytes(b"fixture")
            return {"output": name, "bypass": False}

        self.engine.export.side_effect = export
        for mixed in (False, True):
            a, b, report = panel.render(self.engine, self.paths, mixed, self.settings)
            self.assertEqual(a, Path(self.paths["reference" if mixed else "voice"]))
            self.assertEqual(b.name, "mix.wav" if mixed else "voice.wav")
            self.assertEqual(report["output"], b.name)
            self.assertTrue(self.settings["eq"]["enabled"])

    def test_missing_output_is_not_presented_as_success(self):
        self.engine.export.return_value = {"output": "voice.wav", "bypass": False}
        with self.assertRaises(ValueError):
            panel.render(self.engine, self.paths, False, self.settings)
        self.engine.export.side_effect = ValueError("伴奏错位")
        with self.assertRaisesRegex(ValueError, "错位"):
            panel.render(self.engine, self.paths, True, self.settings)

    def test_selected_breath_is_forwarded_separately_from_the_portable_settings(self):
        scan = object()
        self.engine.export.side_effect = ValueError("音高轨已变化")
        with self.assertRaisesRegex(ValueError, "音高轨已变化"):
            panel.render(self.engine, self.paths, False, self.settings, scan, 0)
        call = self.engine.export.call_args
        self.assertIs(call.kwargs["breath_scan"], scan)
        self.assertEqual(call.kwargs["breath_index"], 0)
        self.assertEqual(set(call.args[2]["breath"]), {"enabled", "reduction_db"})

    def test_switching_voice_discards_protection_selection_and_switch(self):
        model = Mock(scan_result=object(), switches={"breath": Mock()})
        panel.Panel.clear_scan(model)
        model.show_scan.assert_called_once_with(None)
        model.switches["breath"].set.assert_called_once_with(False)
        model.stop.assert_called_once()

    def test_breath_time_and_counts_use_ten_ms_units(self):
        info = panel.describe(dict(bypass=False, breath=dict(candidates=[{}, {}], applied=[dict(start=12, stop=48)])))
        self.assertIn("0.12–0.48", info)
        self.assertIn("候选 2", info)
        self.assertIn("处理 1", info)

    def test_preview_uses_bounded_decode_and_stops_without_touching_real_audio(self):
        sound = Mock(SND_FILENAME=1, SND_ASYNC=2, SND_NODEFAULT=4)
        process = Mock()
        process.poll.return_value = 0
        process.returncode = 0

        def decode(cmd, **kwargs):
            self.assertEqual(cmd[cmd.index("-ss") + 1], "1.25")
            self.assertEqual(cmd[cmd.index("-t") + 1], "15")
            with wave.open(cmd[-1], "wb") as w:
                w.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                w.writeframes(b"\x00" * 320)
            return MockContext(process)

        with patch.dict(sys.modules, winsound=sound), patch.object(panel.subprocess, "Popen", side_effect=decode):
            stop = threading.Event()
            stop.set()
            panel.preview(Path(self.paths["voice"]), 1.25, stop)
            sound.PlaySound.assert_not_called()
            panel.preview(Path(self.paths["voice"]), 1.25, threading.Event())
            self.assertEqual(sound.PlaySound.call_count, 2)
            sound.PlaySound.assert_called_with(None, 0)

    def test_cancel_during_decode_stops_the_worker(self):
        process = Mock()
        process.poll.return_value = None
        stop = threading.Event()
        stop.set()
        with patch.dict(sys.modules, winsound=Mock()), patch.object(
            panel.subprocess, "Popen", return_value=MockContext(process)
        ):
            panel.preview(Path(self.paths["voice"]), 0, stop)
        process.kill.assert_called_once()


class MockContext:
    def __init__(self, result):
        self.result = result

    def __enter__(self):
        return self.result

    def __exit__(self, *args):
        return False
