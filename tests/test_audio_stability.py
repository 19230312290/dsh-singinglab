import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import lyrics
import prepare


class AudioStabilityTest(unittest.TestCase):
    def test_dropout_does_not_move_stereo_harmony_into_lead(self):
        sr = 16000
        t = np.arange(3 * sr) / sr
        center = np.sin(2 * np.pi * 440 * t).astype(np.float32) * .3
        left = np.sin(2 * np.pi * 659 * t).astype(np.float32) * .19
        lead = np.stack((center, center), axis=1)
        harmony = np.stack((left, -left), axis=1)
        vocals = lead + harmony
        damaged = lead.copy()
        damaged[sr:sr + sr // 2] = 0
        with tempfile.TemporaryDirectory() as tmp:
            paths = [Path(tmp) / (name + ".wav") for name in ("v", "l", "b")]
            for p, y in zip(paths, (vocals, damaged, vocals - damaged)):
                sf.write(p, y, sr, subtype="FLOAT")
            self.assertGreater(prepare.rescue_lead(*paths)["rescuedSec"], .49)
            recovered, _ = sf.read(paths[1])
            backing, _ = sf.read(paths[2])
            np.testing.assert_allclose(recovered, lead, atol=1e-6)
            np.testing.assert_allclose(backing, harmony, atol=1e-6)
            np.testing.assert_allclose(recovered + backing, vocals, atol=1e-6)

    def test_focus_tie_break_is_bounded_by_hoarseness_and_low_notes(self):
        for f0 in (np.full(1000, 420.), np.r_[np.full(850, 400.), np.full(150, 240.)], np.full(1000, 200.)):
            old, _, scores = prepare.choose_key(f0)
            for target in (190., 351., 600.):
                key = prepare.choose_key(f0, target_hz=target)[0]
                self.assertLessEqual(abs(key - old), 3)
                self.assertLessEqual(scores[str(key)], min(scores.values()) + prepare.NEAR + .001)
                notes = np.round(69 + 12 * np.log2(f0 / 440))
                self.assertLessEqual(np.mean(notes + key < 58), max(prepare.LOW_SHARE, np.mean(notes + old < 58)))
        self.assertLess(prepare.choose_key(np.full(1000, 420.), target_hz=351.)[0], 0)
        low = np.full(1000, 261.63)
        self.assertEqual(prepare.choose_key(low, focus=True)[0], prepare.choose_key(low)[0])

    def test_precision_is_explicit_on_the_selected_msst_call(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = folder / "in.wav"
            source.touch()
            model = {"type": "mel_band_roformer", "config": "example.yaml", "checkpoint": "example.ckpt"}
            cfg = {"msstPython": "python", "msstDir": tmp}
            with patch.object(prepare, "run") as run:
                prepare.msst(cfg, model, source, folder / "standard")
                self.assertNotIn("--use_tta", run.call_args.args[0])
                prepare.msst(cfg, model, source, folder / "precise", augment=True)
                self.assertIn("--use_tta", run.call_args.args[0])

    def whisper(self, gpu, error=None):
        calls = []
        class Model:
            def __init__(self, path, *, device, compute_type):
                self.device = device
                calls.append((device, compute_type))

            def transcribe(self, audio, **options):
                def segments():
                    yield SimpleNamespace(text="first", words=[])
                    if self.device == "cuda" and error:
                        raise error
                    yield SimpleNamespace(text="last", words=[SimpleNamespace(word="go", start=1., end=2.)])
                return segments(), None

        # Windows 加载 DLL 时会导入 torch。避免 patch.dict 退出后卸掉真实原生扩展再导入。
        fake = {"torch": SimpleNamespace(), "faster_whisper": SimpleNamespace(WhisperModel=Model),
                "ctranslate2": SimpleNamespace(get_cuda_device_count=lambda: int(gpu))}
        return patch.dict(sys.modules, fake), calls

    def test_lazy_gpu_error_retries_whole_audio_once(self):
        fake, calls = self.whisper(True, RuntimeError("Library cublas64_12.dll is not found"))
        with fake:
            self.assertEqual(lyrics.transcribe(np.zeros(100), "model"), "first last")
        self.assertEqual(calls, [("cuda", "float16"), ("cpu", "int8")])

    def test_cpu_word_timings_and_non_device_errors(self):
        fake, calls = self.whisper(False)
        with fake:
            self.assertEqual(lyrics.heard_units(np.zeros(100), "model"), [("g", 1., 1.5), ("o", 1.5, 2.)])
        self.assertEqual(calls, [("cpu", "int8")])
        fake, calls = self.whisper(True, RuntimeError("Missing model file"))
        with fake, self.assertRaisesRegex(RuntimeError, "model file"):
            lyrics.transcribe(np.zeros(100), "model")
        self.assertEqual(calls, [("cuda", "float16")])
