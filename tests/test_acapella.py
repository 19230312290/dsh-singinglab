"""清唱路由。临时合成音源和换声音色，不需要下载模型、联网或使用个人歌库。"""
import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets" / "sing"))
import edit_worker
import pitch_fix
import prepare
import quality


class AcapellaTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(edit_worker._cache.clear)
        self.root = Path(temp.name)
        self.sr = prepare.SR
        self.t = np.arange(3 * self.sr) / self.sr
        self.vocal = .25 * np.sin(2 * np.pi * 220 * self.t)
        self.audio = self.root / "input.wav"
        self.out = self.root / "result"
        self.cfg = self.root / "config.json"
        self.calls = []

    def write(self, path, x):
        sf.write(path, x, self.sr, subtype="FLOAT")

    def test_auto_requires_both_quiet_residual_and_no_short_instrumental(self):
        vocals = self.root / "voice.wav"
        self.write(vocals, self.vocal)
        self.write(self.audio, self.vocal * .99)
        self.assertTrue(quality.is_acapella(self.audio, vocals))
        # 只有很短的纯伴奏，总能量比虽然很低，也不能抹掉它。
        singing = self.vocal.copy()
        singing[:self.sr // 2] = 0
        song = singing.copy()
        song[:self.sr // 2] = self.vocal[:self.sr // 2] * .1
        self.write(vocals, singing)
        self.write(self.audio, song)
        self.assertFalse(quality.is_acapella(self.audio, vocals))
        self.write(vocals, song[:-1])
        self.assertFalse(quality.is_acapella(self.audio, vocals))
        for f in (vocals, self.audio):
            self.write(f, np.zeros_like(song))
        self.assertFalse(quality.is_acapella(self.audio, vocals))

    def test_sparse_clean_voice_passes_but_missing_pitch_does_not(self):
        m = {"singingSec": 5, "pitchedSec": 4, "pitchCover": .8}
        self.assertIsNotNone(quality.verdict(m, 30))
        self.assertIsNone(quality.verdict(m, 30, acapella=True))
        for bad in ({}, {"pitchedSec": .1}, {"pitchedSec": 4, "pitchCover": .1}):
            self.assertIsNotNone(quality.verdict({"singingSec": 5, **bad}, 30, acapella=True))

    def test_lead_loss_after_rescue_falls_back_to_separated_vocals_in_auto_only(self):
        paths = [self.root / f"{n}.wav" for n in ("v", "lead", "back")]
        # 多段各 100ms 的遗漏，低于单段补唱门槛。
        v = self.vocal.copy()
        v[np.arange(len(v)) % (self.sr // 2) >= self.sr // 10] = 0
        for allow in (False, True):
            for f, x in zip(paths, (v, np.zeros_like(v), v)):
                self.write(f, x)
            result = prepare.rescue_lead(*paths, allow_fallback=allow)
            self.assertEqual(result.get("fallback"), "leadLost" if allow else None)
            np.testing.assert_allclose(sf.read(paths[1])[0], v if allow else 0, atol=1e-6)
            np.testing.assert_allclose(sf.read(paths[2])[0], 0 if allow else v, atol=1e-6)

    def test_pitch_only_mode_keeps_editable_measurement_without_harmony(self):
        self.write(self.audio, self.vocal)
        raw, plan = self.root / "raw.npy", self.root / "pitch.npy"
        args = ["pitch_fix", "--applio", ".", "--dry", str(self.audio), "--vocals", str(self.audio),
                "--out", str(plan), "--raw-out", str(raw), "--measure-only"]
        measured = np.full(300, 220.)
        with patch.object(sys, "argv", args), patch.object(pitch_fix, "rmvpe_f0", return_value=measured), \
                patch.object(pitch_fix, "octave_spikes", side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()):
            pitch_fix.main()
        np.testing.assert_equal(np.load(raw), measured)
        np.testing.assert_equal(np.load(plan), measured)

    def test_silent_conversion_never_produces_a_successful_cover(self):
        cover = self.root / "cover.wav"
        cfg = {"rvcModel": "mock.pth", "rvcPython": "python", "applioDir": "."}
        with patch.object(prepare, "run", side_effect=lambda _: self.write(cover, np.zeros(self.sr))), \
                self.assertRaisesRegex(RuntimeError, "没有听到歌声"):
            prepare.rvc(cfg, self.audio, cover, 0, None)

    def run_song(self, mode, *, source=None, forced=None, pitched=True):
        self.write(self.audio, self.vocal if source is None else source)
        self.cfg.write_text(json.dumps({"sourceMode": mode, "voiceFocus": False, "rvcModel": "voice.pth",
                                       "separator": "sep", "karaoke": "kar", "dereverb": "drv", "keepWork": True}))
        args = ["prepare", "--config", str(self.cfg), "--audio", str(self.audio), "--out", str(self.out), "--key", "1"]
        if forced:
            args += ["--source-mode", forced]

        def msst(cfg, model, src, folder, **opts):
            self.calls.append((model, opts.get("augment", False)))
            folder.mkdir(exist_ok=True)
            shutil.copy(src, folder / ("noreverb.wav" if model == "drv" else "vocals.wav"))
            return folder

        def pitch(cfg, dry, vocals, back, out):
            f0 = np.full(300, 220. if pitched else 0.)
            np.save(out, f0)
            np.save(out.with_name("raw.npy"), f0)
            return {"loweredSec": 0.}

        def convert(cfg, dry, out, key, plan):
            self.calls.append(("rvc", key))
            self.write(out, .25 * np.sin(2 * np.pi * 440 * self.t))

        with patch.object(sys, "argv", args), patch.object(prepare, "msst", msst), patch.object(prepare, "pitch_fix", pitch), \
                patch.object(prepare, "rvc", convert), contextlib.redirect_stdout(io.StringIO()):
            prepare.main()
        return json.loads((self.out / "song.json").read_text(encoding="utf-8"))

    @unittest.skipUnless(shutil.which("ffmpeg"), "缺 ffmpeg")
    def test_forced_acapella_ignores_stale_stems_and_never_mixes_original(self):
        for folder, filename in (("edit", "back.mp3"), ("work", "back.wav")):
            stale = self.out / folder / filename
            stale.parent.mkdir(parents=True)
            stale.touch()
        song = self.run_song("mix", forced="acapella")
        self.assertEqual(self.calls, [("rvc", 1)])
        self.assertEqual(song["sourceMode"], "acapella")
        self.assertFalse(song["preciseSeparation"])
        self.assertFalse(song["lyricsFrom"]["found"])
        edit = self.out / "edit"
        self.assertFalse((edit / "back.mp3").exists())
        self.assertEqual(edit_worker.info(edit)["frames"], 300)
        np.testing.assert_equal(edit_worker._get_acc(edit, 0, False), 0)
        audio, sr = sf.read(self.out / "mix.mp3", always_2d=True)
        self.assertAlmostEqual(len(audio) / sr, 3, delta=.025)
        spectrum = np.abs(np.fft.rfft(audio[:sr].mean(1)))
        self.assertEqual(np.argmax(spectrum), 440)
        self.assertLess(spectrum[220], spectrum[440] * .005)

    @unittest.skipUnless(shutil.which("ffmpeg"), "缺 ffmpeg")
    def test_auto_detects_clean_source_but_explicit_mix_still_separates(self):
        auto = self.run_song("auto")
        self.assertEqual(self.calls, [("sep", False), ("rvc", 1)])
        self.assertEqual(auto["sourceModeRequested"], "auto")
        self.assertEqual(auto["vocalRoute"], "acapella")
        self.calls.clear()
        mix = self.run_song("mix")
        self.assertEqual(self.calls, [("sep", False), ("kar", True), ("drv", False), ("rvc", 1)])
        self.assertTrue(mix["preciseSeparation"])
        self.assertEqual(mix["vocalRoute"], "lead")

    @unittest.skipUnless(shutil.which("ffmpeg"), "缺 ffmpeg")
    def test_empty_or_pitchless_acapella_never_starts_conversion_even_with_fixed_key(self):
        for wave in (np.zeros_like(self.vocal), self.vocal):
            with self.assertRaises(SystemExit):
                self.run_song("acapella", source=wave, pitched=False)
            self.assertFalse(self.calls)
            self.assertFalse((self.out / "song.json").exists())
