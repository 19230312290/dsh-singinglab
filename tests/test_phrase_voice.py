"""用合成测试信号检查逐句修音的时间轴、模型选择、局部增益与频率响应。"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
from phrase_voice import HOP, SCALE, SEAM, SR, mix, render_track


def tone(hz, frames=100):
    return (.2 * np.sin((2 * np.pi * hz / SR) * np.arange(frames * HOP))).astype("f")


def db_change(result, original):
    return 20 * np.log10(np.linalg.norm(result) / np.linalg.norm(original))


class PhraseVoiceTest(unittest.TestCase):
    def setUp(self):
        self.base = dict(voiceId="a", rvcModel="a.pth", rvcIndex="a.index",
                         indexRate=.95, voiceFocus=True, rvcPython="engine")
        self.other = dict(voiceId="b", override=dict(voiceId="b", rvcModel="b.pth",
                                                   rvcIndex="b.index", rvcPython="ignored"))
        self.pitch = np.full(300, 220, dtype="f")
        self.calls = []

    def synth(self, cfg, a, b):
        self.calls.append((cfg.copy(), a, b))
        # 相反的直流电平让换人时的交接位置和窗函数可以直接测量。
        return np.full((b - a) * HOP, .1 if cfg["voiceId"] == "a" else -.2, dtype="f")

    def render(self, edits, first=0, last=100, synth=None):
        return render_track(self.base, edits, first, last, self.pitch, synth or self.synth)

    def test_preview_uses_absolute_frames_and_merges_overlapping_model_contexts(self):
        x = self.render([dict(a=120, b=160, **self.other, indexRate=.36)], 90, 210)
        self.assertEqual(x.shape, (120 * HOP,))
        self.assertEqual([(cfg["voiceId"], a, b) for cfg, a, b in self.calls],
                         [("a", 90, 210), ("b", 90, 210)])
        cfg = self.calls[1][0]
        self.assertEqual((cfg["rvcPython"], cfg["indexRate"]), ("engine", .36))
        for i, direction in ((30, -1), (70, 1)):
            cross = x[i * HOP - SEAM:i * HOP + SEAM]
            self.assertAlmostEqual(cross[0], -direction * SCALE, places=5)
            self.assertAlmostEqual(cross[-1], direction * SCALE, places=5)
            self.assertTrue(np.all(np.diff(cross) * direction >= -1e-7))
        self.assertLess(np.max(np.abs(np.diff(x))), .001)

    def test_short_role_and_clipped_window_never_overlap_or_extend_audio(self):
        x = self.render([dict(a=0, b=41, **self.other), dict(a=42, b=70, **self.other)], 40, 43)
        self.assertEqual(len(x), 3 * HOP)
        np.testing.assert_allclose(x[HOP // 2::HOP], [-SCALE, SCALE, -SCALE], atol=1e-5)
        self.assertLessEqual(np.max(np.abs(x)), SCALE + 1e-6)

    def test_switch_does_not_rebalance_unselected_phrases(self):
        # 模拟一首由轻到响的歌。切开后分别算响度，会让前一句变响、后一句变轻。
        wave = tone(220, 800) * np.linspace(.15, 1, 800 * HOP, dtype="f")

        def source(cfg, a, b):
            self.calls.append((cfg["voiceId"], a, b))
            return wave[a * HOP:b * HOP] * (1 if cfg["voiceId"] == "a" else -1)

        ref = self.render([], 50, 750, source)
        for ranges in ([(210, 490)], [(50, 300)], [(400, 750)], [(75, 250), (400, 650)]):
            with self.subTest(ranges=ranges):
                self.calls.clear()
                result = self.render([dict(a=a, b=b, **self.other) for a, b in ranges], 50, 750, source)
                outside = np.ones(len(ref), dtype=bool)
                for a, b in ranges:
                    lo, hi = (a - 50) * HOP, (b - 50) * HOP
                    outside[max(0, lo - SEAM):hi + SEAM] = False
                    self.assertLess(np.dot(result[lo + SEAM:hi - SEAM], ref[lo + SEAM:hi - SEAM]), 0)
                np.testing.assert_array_equal(result[outside], ref[outside])
                self.assertEqual([c for c in self.calls if c[0] == "a"], [("a", 50, 750)])

    def test_complete_switch_skips_original_and_partial_switch_limits_guest_context(self):
        self.render([dict(a=0, b=300, **self.other)], 0, 300)
        self.assertEqual([cfg["voiceId"] for cfg, _, _ in self.calls], ["b"])
        self.calls.clear()
        self.render([dict(a=111, b=181, **self.other)], 0, 300)
        self.assertEqual([(a, b) for cfg, a, b in self.calls if cfg["voiceId"] == "b"], [(51, 241)])

    def test_gain_overrides_are_local_last_wins_and_do_not_resynthesize(self):
        dry = self.render([], 20, 120)
        self.calls.clear()
        x = self.render([dict(a=40, b=100, gainDb=3), dict(a=55, b=75, gainDb=-3),
                         dict(a=60, b=70)], 20, 120)
        self.assertEqual(len(self.calls), 1)
        # 量取每段的稳定部分，避开两端各 13 ms 的淡入淡出。
        for frame, expected in [(30, 0), (50, 3), (57, -3), (65, 0), (72, -3), (80, 3), (110, 0)]:
            pos = (frame - 20) * HOP
            self.assertAlmostEqual(db_change(x[pos:pos + HOP], dry[pos:pos + HOP]), expected, places=4)
        np.testing.assert_array_equal(x[:20 * HOP], dry[:20 * HOP])
        np.testing.assert_array_equal(x[80 * HOP:], dry[80 * HOP:])

    def test_weak_vowels_recover_but_unvoiced_breath_stays_unchanged(self):
        wave = tone(220)
        wave[44 * HOP:56 * HOP] *= .15
        region = slice(48 * HOP, 52 * HOP)
        def source(cfg, a, b):
            return wave
        edit = [dict(a=100, b=200, level=1)]
        dry = self.render([], 100, 200, source)
        wet = self.render(edit, 100, 200, source)
        gain = db_change(wet[region], dry[region])
        self.assertGreater(gain, 3)
        self.assertLessEqual(gain, 4.51)
        self.pitch[140:160] = 0
        breath = self.render(edit, 100, 200, source)
        np.testing.assert_array_equal(breath[region], dry[region])

    def test_dynamic_deesser_and_clarity_target_different_bands(self):
        def response(hz, **settings):
            def source(cfg, a, b):
                return tone(hz, b - a)
            dry = self.render([], synth=source)
            wet = self.render([dict(a=15, b=85, **settings)], synth=source)
            np.testing.assert_array_equal(wet[:15 * HOP], dry[:15 * HOP])
            np.testing.assert_array_equal(wet[85 * HOP:], dry[85 * HOP:])
            mid = slice(25 * HOP, 75 * HOP)
            return db_change(wet[mid], dry[mid])
        self.assertLess(response(9000, deEss=1), -3)
        self.assertAlmostEqual(response(300, deEss=1), 0, places=3)
        self.assertGreater(response(1780, clarity=1), 2)
        self.assertLess(response(360, clarity=1), -1)

    def test_zero_index_disables_retrieval_without_mutating_global_settings(self):
        self.render([dict(a=0, b=100, indexRate=0)])
        cfg = self.calls[0][0]
        self.assertEqual((cfg["indexRate"], cfg["rvcIndex"]), (0, ""))
        self.assertEqual((self.base["indexRate"], self.base["rvcIndex"]), (.95, "a.index"))

    def test_invalid_edits_fail_before_synthesis(self):
        for fields in [dict(a=False), dict(a=-1), dict(b=0), dict(b=2.5),
                       dict(gainDb=12.1), dict(level=float("nan")), dict(clarity=True),
                       dict(deEss=-.1), dict(indexRate=1.1), dict(voiceId="missing"),
                       dict(voiceId="c", override=self.other["override"]),
                       dict(voiceId="b", override=dict(voiceId="b", rvcModel="b.pth"), indexRate=.5)]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.render([{"a": 0, "b": 100, **fields}])
        self.assertFalse(self.calls)

    def test_rejects_invalid_model_output_but_pads_a_short_tail_without_stretch(self):
        for wave in [np.zeros(0), np.zeros(SR // 2), np.full(SR, np.nan), np.zeros((SR, 2))]:
            with self.subTest(shape=wave.shape), self.assertRaises(RuntimeError):
                self.render([], synth=lambda cfg, a, b: wave)
        x = self.render([], synth=lambda cfg, a, b: np.ones(SR - HOP, dtype="f"))
        self.assertEqual(len(x), SR)
        np.testing.assert_array_equal(x[-HOP:], 0)
        self.assertAlmostEqual(x[-HOP - 1], SCALE, places=5)

    def test_solo_is_dual_mono_mix_keeps_stereo_tail_and_limits_both_channels_together(self):
        voice = np.full(10 * HOP, .1, dtype="f")
        solo = mix(voice)
        np.testing.assert_array_equal(solo[:, 0], voice)
        np.testing.assert_array_equal(solo[:, 1], voice)
        back = np.zeros((12 * HOP, 2), dtype="f")
        back[-HOP:] = [.2, -.1]
        back[4 * HOP] = [1.9, .9]
        result = mix(voice, back)
        self.assertEqual(result.shape, back.shape)
        self.assertLessEqual(np.max(np.abs(result)), .84001)
        self.assertAlmostEqual(result[4 * HOP, 0], 2 * result[4 * HOP, 1], places=5)
        np.testing.assert_array_equal(result[-HOP:], back[-HOP:])


if __name__ == "__main__":
    unittest.main()
