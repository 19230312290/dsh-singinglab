from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_mixer as mixer


def project():
    backing = dict(mute=False, solo=False, locked=False, gain_db=0., offset=0)
    tracks = [dict(**backing, id=key, role=key, model="voice-nine-" + key, pan=0., key=0, index_rate=0.,
                   protect=.33, effects=mixer.presets.preset(key), bypass=False, deess=False)
              for key in ("my", "na")]
    return dict(rate=44100, frames=44100, tracks=tracks, backing=backing)


class MixerTest(unittest.TestCase):
    def setUp(self):
        self.doc = project()
        self.track = self.doc["tracks"][0]
        self.data = mixer.snapshot(self.track, self.doc["rate"])

    def read(self, **overrides):
        return mixer.read_track(self.track, {**self.data, **overrides}, self.doc["rate"], self.track["effects"])

    def test_offset_roundtrip_preserves_single_sample_edits(self):
        for rate in (16000, 44100, 48000, 96000, 192000):
            for value in (-13, -1, 0, 1, 473):
                self.track["offset"] = value
                saved = mixer.snapshot(self.track, rate)
                self.assertEqual(mixer.read_track(self.track, saved, rate, self.track["effects"]), self.track)

    def test_mix_change_is_isolated_and_does_not_require_inference(self):
        before = deepcopy(self.doc)
        edited = self.read(gain_db="-4.5", pan="-75", offset="20", solo=True, deess=True, locked=True)
        edited["effects"]["eq"]["enabled"] = True
        edited["effects"]["eq"]["high_db"] = 1
        self.assertEqual(before, self.doc)
        self.assertFalse(mixer.needs_render(self.doc, {"my": edited}))
        mixer.replace_tracks(self.doc, {"my": edited})
        self.assertEqual(self.track["offset"], 882)
        self.assertEqual(self.track["pan"], -.75)
        self.assertEqual(self.track["gain_db"], -4.5)
        self.assertTrue(self.track["locked"] and self.track["solo"] and self.track["deess"])
        edited["effects"]["eq"]["enabled"] = False
        self.assertTrue(self.track["effects"]["eq"]["enabled"])
        self.assertEqual(before["tracks"][1], self.doc["tracks"][1])
        self.assertEqual(before["backing"], self.doc["backing"])
        self.assertEqual(mixer.presets.preset("my"), before["tracks"][0]["effects"])

    def test_voice_change_is_flagged_without_changing_model(self):
        for update in ({"key": -2}, {"index_rate": .25}, {"protect": .2}):
            changed = self.read(**update)
            self.assertTrue(mixer.needs_render(self.doc, {"my": changed}))
            self.assertEqual(changed["model"], self.track["model"])

    def test_temporary_bypass_keeps_effect_settings(self):
        self.track["effects"]["compressor"]["enabled"] = True
        result = self.read(bypass=True)
        self.assertTrue(result["bypass"] and result["effects"]["compressor"]["enabled"])
        self.assertFalse(self.track["bypass"])

    def test_invalid_values_are_rejected(self):
        for data in ({"pan": 105}, {"gain_db": "nan"}, {"offset": 2001},
                     {"key": 1.1}, {"protect": ".6"}, {"index_rate": "-0.05"}):
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.read(**data)
        with self.assertRaises(ValueError):
            mixer.replace_tracks(self.doc, {"my": self.read(offset="1000")})

    def test_no_cross_track_write_even_if_a_later_draft_belongs_to_another_project(self):
        before = deepcopy(self.doc)
        with self.assertRaises(ValueError):
            mixer.replace_tracks(self.doc, {"my": self.read(gain_db=2), "na": self.read(pan=90)})
        self.assertEqual(self.doc, before)

    def test_backing_keeps_original_channels_and_has_independent_mute_and_solo(self):
        track = self.doc["backing"]
        data = mixer.snapshot(track, 44100)
        data.update(mute=True, solo=True, offset="-30")
        edited = mixer.read_track(track, data, 44100)
        self.assertEqual(edited["offset"], -1323)
        self.assertNotIn("pan", edited)
        self.assertIn("静音", mixer.state_text(edited))
        self.assertFalse(mixer.needs_render(self.doc, {"backing": edited}))


if __name__ == "__main__":
    unittest.main()
