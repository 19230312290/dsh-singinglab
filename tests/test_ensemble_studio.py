import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_studio as studio
import ensemble_transport as transport


class TimelineTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.parts = [dict(id="a", start=0, end=100, tracks=[], harmony={}),
                      dict(id="b", start=100, end=200, tracks=["y"], harmony={"y": -3}),
                      dict(id="c", start=250, end=320, tracks=[], harmony={})]

    def test_compare_uses_same_bounded_range_and_unchanged_original_tracks(self):
        hint = dict(track="backing", start=31000, end=32200)
        doc = dict(rate=16000, frames=64000, alignment=dict(status="inconsistent", local_hint=hint))
        before = json.dumps(doc)
        app = object.__new__(studio.Studio)
        app.editor, app.busy, app.play_frames = Mock(doc=doc), False, 64000
        app.player, app.channel, app.loop = Mock(), Mock(), Mock()
        app.switch, app.follow, app.notice, app.enabled = Mock(), Mock(), Mock(), Mock()
        app.sources = dict(backing="processed", music="original", voice="singer", reference="mix")
        app.original = dict(backing="original", voice="singer", reference="mix")
        app.current_path = lambda: list(app.sources.values())[app.channel.current.call_args.args[0]]
        app.audition()
        app.player.play.assert_called_once_with("original", 15000, 48200)
        app.loop.set.assert_called_once_with(False)
        app.audition(True)
        app.player.play.assert_called_with("mix", 15000, 48200)
        app.sources = app.original.copy()
        app.audition()
        app.player.play.assert_called_with("original", 15000, 48200)
        self.assertEqual(before, json.dumps(doc))
        app.busy = True
        app.audition()
        self.assertEqual(app.player.play.call_count, 3)

    def test_local_hint_bounds_reject_missing_invalid_or_global_timings(self):
        timing = dict(status="inconsistent")
        doc = dict(rate=16000, frames=48000, alignment=timing)
        self.assertIsNone(studio.audition_range(doc))
        for a, b in [(1, 90), (47920, 48000), (-1, 20), (1, 48001), (4, 4), (0, 40000), (True, 3)]:
            timing["local_hint"] = dict(track="voice", start=a, end=b)
            expected = {(1, 90): (0, 16090), (47920, 48000): (31920, 48000)}.get((a, b))
            self.assertEqual(studio.audition_range(doc), expected)
        timing.update(status="uncertain", local_hint=dict(track="voice", start=10, end=100))
        self.assertIsNone(studio.audition_range(doc))

    def test_pixel_mapping_clamps_and_snaps_only_when_requested(self):
        self.assertEqual(transport.coordinate(-1, 100, 44100, 1000), 0)
        self.assertEqual(transport.coordinate(100, 100, 44100, 1000), 1000)
        self.assertEqual(transport.coordinate(39, 100, 44100, 44100), 17199)
        self.assertEqual(transport.coordinate(39, 100, 44100, 44100, True), 17640)
        self.assertEqual(transport.clock(44100 * 60 - 1, 44100), "01:00.000")

    def test_conflicting_timing_still_asks_before_export(self):
        import ensemble_project
        app = Mock(project=ensemble_project, stems={"test": "rendered"})
        app.doc = dict(alignment=dict(status="uncertain", original_status="inconsistent"))
        app.messages.askyesno.return_value = False
        studio.Studio.export_dialog(app)
        app.messages.askyesno.assert_called_once()
        app.popup.assert_not_called()

    def test_boundary_is_owned_by_next_line_and_backwards_drag_is_supported(self):
        self.assertEqual(transport.touching(self.parts, 100, 100), ["b"])
        self.assertEqual(transport.touching(self.parts, 50, 100), ["a"])
        self.assertEqual(transport.touching(self.parts, 250, 200), [])
        self.assertEqual(transport.touching(self.parts, 251, 20), ["a", "b", "c"])

    def test_loop_resumes_inside_and_resets_at_exclusive_end(self):
        selected = ["c", "b"]
        self.assertEqual(transport.region(self.parts, selected, 160, 500, True), (160, 320))
        self.assertEqual(transport.region(self.parts, selected, 320, 500, True), (100, 320))
        self.assertEqual(transport.region(self.parts, selected, 320, 500, False), (320, 500))
        self.assertEqual(transport.region(self.parts, [], 500, 500, False), (0, 500))

    def test_batch_harmony_clear_and_track_identity(self):
        doc = {"segments": self.parts, "tracks": [dict(id="x", name="甲"), dict(id="y", name="乙")]}
        names = studio.track_names(doc)
        self.assertEqual(names, {"x": "01  甲", "y": "02  乙"})
        studio.set_voices(doc, ["a", "c"], ["x", "y"], {"x": 0, "y": 3})
        self.assertEqual(studio.selection_label(self.parts[0], names), "甲 + 乙 +3")
        self.assertEqual(self.parts[1]["harmony"], {"y": -3})
        self.assertIsNot(self.parts[0]["tracks"], self.parts[2]["tracks"])
        studio.set_voices(doc, ["c"], [], {})
        self.assertFalse(self.parts[2]["harmony"])
        self.assertEqual(studio.selection_label(self.parts[2], names), "仅伴奏")

    def test_waveform_includes_stereo_peaks_and_the_last_sample(self):
        audio = np.zeros((130003, 2))
        audio[0, 1], audio[-1, 0] = -.8, .6
        original = self.folder / "original.wav"
        sf.write(original, audio, 44100, subtype="FLOAT")
        values, step = transport.peaks(original, bins=300)
        self.assertLessEqual(len(values), 300)
        self.assertGreater(step, 1)
        self.assertAlmostEqual(values[0], .8)
        self.assertAlmostEqual(values[-1], .6)
        out = transport.pcm(original, self.folder / "clip.wav")
        info = sf.info(out)
        self.assertEqual((info.frames, info.channels, info.samplerate, info.subtype), (130003, 2, 44100, "PCM_16"))
        with self.assertRaises((OSError, RuntimeError, ValueError)):
            transport.pcm(original, out)

    def test_invalid_audio_is_not_a_waveform(self):
        original = self.folder / "broken.wav"
        sf.write(original, np.array([np.nan]), 44100, subtype="FLOAT")
        with self.assertRaises(ValueError):
            transport.peaks(original)

    def test_player_resumes_and_switches_only_its_own_device(self):
        player = transport.Player()
        player._cmd = Mock(side_effect=lambda s: "149" if s.endswith("position") else "")
        player.play("a.wav", 100, 200)
        self.assertEqual(player.pause(), 149)
        player.play("a.wav", 149, 200)
        player.play("b.wav", 5, 123)
        player._cmd.assert_any_call("play @device from 149 to 200")
        self.assertEqual(sum(call.args[0].startswith("open ") for call in player._cmd.call_args_list), 2)
        player._cmd.side_effect = lambda text: "stopped"
        self.assertEqual(player.position(), 123)
        self.assertFalse(player.playing)
        player.close()
        player._cmd.assert_called_with("close @device")
        with self.assertRaises(ValueError):
            player.play("a.wav", 200, 200)

    def test_pause_when_device_just_finished_selected_line(self):
        player = transport.Player()
        player._cmd = Mock(return_value="")
        player.play("a.wav", 60000, 64190)
        player._cmd.side_effect = [OSError("invalid command sequence"), "stopped", "64190"]
        self.assertEqual(player.pause(), 64190)
        self.assertFalse(player.playing)
        self.assertEqual([c.args[0] for c in player._cmd.call_args_list[-3:]], [
            "pause @device", "status @device mode", "status @device position"])
        # The next loop or resume can use the existing device without stopping it again.
        player._cmd = Mock(return_value="")
        player.play("a.wav", 60000, 64190)
        player._cmd.assert_called_once_with("play @device from 60000 to 64190")

    def test_pause_never_treats_unexpected_device_errors_as_completion(self):
        for replies in (["playing"], ["stopped", "64000"], ["stopped", ""],
                        [OSError("device unavailable")], ["stopped", OSError("position unavailable")]):
            with self.subTest(replies=replies):
                player = transport.Player()
                player._cmd = Mock(return_value="")
                player.play("a.wav", 60000, 64190)
                failure = OSError("cannot pause")
                player._cmd.side_effect = [failure, *replies]
                with self.assertRaises(OSError) as raised:
                    player.pause()
                self.assertIs(raised.exception, failure)
        idle = transport.Player()
        idle._cmd = Mock(side_effect=OSError("not open"))
        with self.assertRaisesRegex(OSError, "not open"):
            idle.pause()
        idle._cmd.assert_called_once_with("pause @device")

    def test_no_inference_on_reopening_and_cancellation_stops_export(self):
        render, mix, cancel = Mock(), Mock(), threading.Event()
        target = self.folder / "out"
        args = self.folder, {}, render, mix, self.folder, None, cancel
        studio.build_preview(*args, output=target, dry=True)
        render.render.assert_not_called()
        render.cached.assert_called_once()
        mix.export.assert_called_once_with(self.folder, {}, render.cached.return_value, target, dry=True, cancel=cancel)
        cancel.set()
        with self.assertRaises(InterruptedError):
            studio.build_preview(*args, generate=True)
        mix.export.assert_called_once()

    def test_previous_result_is_not_replaced_when_new_mix_fails(self):
        render, mix, cancel = Mock(), Mock(), threading.Event()

        def export(folder, doc, stems, target, **kwargs):
            target.mkdir()
            for key in ("mix", "backing"):
                sf.write(target / (key + ".wav"), np.zeros((32, 2)), 44100)
            return dict(mix="mix.wav", files={"backing": "backing.wav"})

        mix.export.side_effect = export
        args = self.folder, {}, render, mix, self.folder, None, cancel
        target, stems, paths, report = studio.build_preview(*args, generate=True)
        self.assertEqual(set(paths), {"mix", "backing"})
        self.assertTrue(all(sf.info(p).frames == 32 for p in paths.values()))
        mix.export.side_effect = RuntimeError("no result")
        with self.assertRaises(RuntimeError):
            studio.build_preview(*args, generate=True)
        self.assertTrue((target / report["mix"]).is_file())

    def test_reopen_uses_only_the_same_projects_complete_exports(self):
        self.assertIsNone(studio.last_export(self.folder, "a"))
        for i, key in enumerate(("a", "b", "a", "a")):
            out = self.folder / "exports" / f"SingingLab-{i}"
            out.mkdir(parents=True)
            report = json.dumps(dict(project_id=key, mix="mix.wav"))
            (out / "manifest.json").write_text(report if i != 3 else "{}", encoding="utf-8")
            if i != 2:
                (out / "mix.wav").touch()
        self.assertEqual(studio.last_export(self.folder, "a"), self.folder / "exports" / "SingingLab-0")
        self.assertIsNone(studio.last_export(self.folder, "c"))


if __name__ == "__main__":
    unittest.main()
