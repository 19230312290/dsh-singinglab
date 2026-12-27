"""用学歌环境运行 python -m unittest discover -s tests。不需要声库或 GPU。"""

import contextlib
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets" / "sing"))
import pitch_fix
import prepare
import quality


class PitchTest(unittest.TestCase):
    def test_short_chorus_counts_even_below_five_percent(self):
        f0 = np.full(1000, 440.)
        f0[300:340] = 880
        for f, hop in [(f0, 10), (f0[::2], 20)]:
            key, median, scores = prepare.choose_key(f, hop)
            self.assertEqual(median, 440)
            self.assertLess(scores[str(key)], scores["0"])
            self.assertLess(880 * 2 ** (key / 12), 679)
            self.assertEqual(prepare.backing_shift(key) % 12, key % 12)

    def test_isolated_measurement_errors_do_not_move_key(self):
        f0 = np.full(1000, 523.25)
        key = prepare.choose_key(f0)[0]
        f0[250:253] *= 2
        f0[680] = np.nan
        self.assertEqual(prepare.choose_key(f0)[0], key)
        self.assertEqual(prepare.choose_key(np.array([0., np.inf, np.nan]))[0], 0)

    def test_low_register_keeps_weight(self):
        # 96% A#3，不能为 4% 的高音把整首移到低音区。
        f0 = np.r_[np.full(960, 233.08), np.full(40, 880.)]
        self.assertGreaterEqual(prepare.choose_key(f0)[0], 0)

    def test_octave_spike_needs_waveform_evidence(self):
        raw = np.full(40, 440.)
        raw[15:19] *= 2
        t = np.arange(6400) / 16000
        low = np.sin(2 * np.pi * 440 * t)
        corrected = pitch_fix.octave_spikes(low, raw)
        np.testing.assert_allclose(corrected, 440)
        self.assertEqual(raw[16], 880)
        # 这次声音确实跳到了高八度，前后仍为原音。
        sl = slice(15 * 160 - 80, 19 * 160 - 80)
        low[sl] = np.sin(2 * np.pi * 880 * t[sl])
        np.testing.assert_equal(pitch_fix.octave_spikes(low, raw), raw)

    def test_long_note_and_pause_untouched(self):
        raw = np.full(80, 440.)
        raw[10:30] = 880
        raw[42:45] = 0
        raw[45:49] = 880
        dry = np.sin(2 * np.pi * 440 * np.arange(12800) / 16000)
        np.testing.assert_equal(pitch_fix.octave_spikes(dry, raw), raw)


class AudioTest(unittest.TestCase):
    sr = 16000

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.vocals, self.lead, self.back = [self.work / f"{s}.wav" for s in ("vocals", "lead", "back")]
        self.t = np.arange(3 * self.sr) / self.sr
        self.v = (0.8 * np.sin(440 * 2 * np.pi * self.t)).astype(np.float32)

    def write(self, path, x):
        sf.write(path, x, self.sr, subtype="FLOAT")

    def rescue(self):
        return prepare.rescue_lead(self.vocals, self.lead, self.back)

    def test_short_dropout_complementary_fades_and_stereo(self):
        v = np.column_stack((self.v, self.v * 1.5))
        ld = v * .8
        ld[16000:20800] *= .02
        self.write(self.vocals, v)
        self.write(self.lead, ld)
        self.write(self.back, v - ld)
        result = self.rescue()
        self.assertEqual(result["spans"], [[1., 1.3]])
        lead, _ = sf.read(self.lead)
        back, _ = sf.read(self.back)
        np.testing.assert_allclose(lead + back, v, atol=3e-7)
        np.testing.assert_allclose(lead[16000:20800], v[16000:20800], atol=2e-7)
        np.testing.assert_equal(back[16000:20800], 0)
        np.testing.assert_equal(lead[:15000], ld[:15000])
        self.assertGreater(np.abs(lead).max(), 1)

    def test_single_output_model_reconstructs_backing(self):
        self.write(self.vocals, self.v)
        self.write(self.lead, self.v * .6)
        self.assertTrue(self.rescue()["residualBack"])
        np.testing.assert_allclose(sf.read(self.back)[0], .4 * self.v, atol=1e-7)

    def test_keep_real_harmony_and_noise_bursts(self):
        ld = self.v.copy()
        ld[:6400] = 0                 # 开头只有和声，没有左侧主唱
        ld[16000:16800] = 0           # 50 ms
        ld[32000:36800] = 0           # 和声里也没信号
        bk = self.v - ld
        bk[32000:36800] = 0
        for p, x in [(self.vocals, self.v), (self.lead, ld), (self.back, bk)]:
            self.write(p, x)
        self.assertFalse(self.rescue()["spans"])
        np.testing.assert_equal(sf.read(self.back)[0], bk)

    def test_preserve_recovered_middle_of_long_dropout(self):
        ld = self.v * .01
        ld[20000:24800] = self.v[20000:24800] * .7
        self.write(self.vocals, self.v)
        self.write(self.lead, ld)
        self.assertEqual(len(self.rescue()["spans"]), 2)
        np.testing.assert_equal(sf.read(self.lead)[0][21000:23800], ld[21000:23800])

    def test_silent_input_is_not_singing(self):
        for path in [self.work / "mix.wav", self.vocals, self.lead]:
            self.write(path, np.zeros(16000))
        self.assertEqual(self.rescue()["rescuedSec"], 0)
        metrics = quality.measure(self.work, None)
        self.assertEqual(metrics["singingSec"], 0)
        self.assertTrue(quality.verdict(metrics, 1))
        json.dumps(metrics, allow_nan=False)

    def test_reject_misaligned_stems(self):
        self.write(self.vocals, self.v)
        for data in (self.v[:-1], self.v * np.nan):
            self.write(self.lead, data)
            with self.assertRaises(RuntimeError):
                self.rescue()

    def test_separation_retry_invalidates_dependents(self):
        self.write(self.vocals, self.v)
        calls = []
        def run(key=0, cfg=None):
            step, _ = prepare.resume_steps(self.work, self.vocals, cfg or {}, key, 10)
            def split():
                calls.append("split")
                self.write(self.lead, self.v)
                self.write(self.back, self.v * 0)
            def dry():
                calls.append("dry")
                self.write(self.work / "dry.wav", self.v)
            with contextlib.redirect_stdout(io.StringIO()):
                step("karaoke", self.lead, split, self.back)
                step("dereverb", self.work / "dry.wav", dry)
        run()
        run()
        self.assertEqual(calls, ["split", "dry"])
        self.back.unlink()
        run()
        run(key=2)
        run(key=2, cfg={"pitchFix": False})
        self.write(self.vocals, self.v * .8)
        run(key=2, cfg={"pitchFix": False})
        self.assertEqual(calls, ["split", "dry"] * 5)

    def test_managed_batch_is_bounded_without_modifying_original(self):
        self.write(self.vocals, self.v)
        config = self.work / "model.yaml"
        text = "training: {batch_size: 2}\ninference: {batch_size: 4, num_overlap: 2}\nmodel: !!python/tuple [1, 2]\n"
        config.write_text(text)
        model = {"config": str(config), "type": "bs_roformer", "checkpoint": "model.ckpt"}
        cfg = {"msstDir": str(self.work), "msstPython": "python"}
        for managed in (True, False):
            with patch.object(prepare, "run") as run:
                prepare.msst(dict(cfg, recipe="recommended") if managed else cfg, model, self.vocals, self.work / "sep")
                cmd = run.call_args.args[0]
            settings = yaml.full_load(Path(cmd[cmd.index("--config_path") + 1]).read_text())
            self.assertEqual(settings["training"]["batch_size"], 2)
            self.assertEqual(settings["model"], (1, 2))
            self.assertEqual(settings["inference"], {"batch_size": 1 if managed else 4, "num_overlap": 2})
            self.assertEqual(config.read_text(), text)

    def test_pitch_shift_keeps_the_original_harmony(self):
        self.write(self.back, self.v)
        dest = self.work / "shift.wav"
        prepare.shift_backing(self.back, 2, dest)
        np.testing.assert_equal(sf.read(self.back)[0], self.v)
        self.assertEqual(sf.info(dest).subtype, "FLOAT")
        self.assertEqual(sf.info(dest).frames, len(self.v))

    @unittest.skipUnless(shutil.which("ffmpeg"), "缺 ffmpeg")
    def test_mixes_leave_mp3_headroom(self):
        for p in (self.vocals, self.lead, self.back):
            self.write(p, np.column_stack((self.v, self.v)) * 1.75)
        for premixed in (False, True):
            out = self.work / "mix.mp3"
            prepare.mix_song(self.lead, self.vocals, None if premixed else self.back, out, premixed=premixed)
            audio, sr = sf.read(out)
            self.assertAlmostEqual(len(audio) / sr, 3, delta=.02)
            self.assertGreater(np.abs(audio).max(), .5)
            self.assertLess(np.abs(audio).max(), .99)
