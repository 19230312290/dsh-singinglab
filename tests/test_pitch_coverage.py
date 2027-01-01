import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pitch_coverage as coverage


class PitchCoverageTest(unittest.TestCase):
    def test_rounding_does_not_hide_one_miss_or_one_hit(self):
        target = np.full(3000, 220.)
        confidence = np.ones(3000)
        confidence[-1] = 0
        for q, expected in [(confidence, "<100%"), (1 - confidence, "<0.1%")]:
            data = coverage.report(target, target, target, q)
            self.assertEqual(coverage.table(data).splitlines()[3].split("\t")[-1], expected)

    def test_missing_onset_and_truncated_tail_keep_full_duration(self):
        target = np.full(40, 250.)
        keep = np.arange(40) >= 16
        before = target.copy()
        data = coverage.report(target, target[:-2], target, np.ones(40), keep=keep)
        self.assertEqual(data["all"], {
            "targets": 40, "eligible": 24, "valid": 22, "hits": 22,
            "excluded": 16, "undetected": 2, "off_pitch": 0, "missing_ms": 180,
            "coverage": .55, "hit_rate": .55,
        })
        self.assertIsNone(data["onset"]["hit_rate"])
        self.assertEqual(data["onset"]["missing_ms"], 40)
        self.assertEqual(data["release"]["undetected"], 2)
        np.testing.assert_array_equal(target, before)
        np.testing.assert_array_equal(keep, np.arange(40) >= 16)

    def test_glide_and_octave_error_are_distinct_from_missing_pitch(self):
        target = np.r_[0, np.geomspace(200., 300., 9), 0]
        guess = target.copy()
        guess[5] *= 2
        data = coverage.report(target, guess, target, np.ones(11), silence=target == 0)
        self.assertEqual(data["silence"], 2)
        self.assertEqual(data["all"]["valid"], 9)
        self.assertEqual(data["all"]["hits"], 8)
        self.assertEqual(data["transition"]["off_pitch"], 1)
        self.assertEqual(data["all"]["missing_ms"], 0)

    def test_silence_and_unpitched_breath_do_not_become_misses_or_hits(self):
        data = coverage.report([0, 0, 0], [200]*3, [200]*3, [1]*3, silence=[1, 0, 1])
        self.assertEqual((data["silence"], data["untargeted"]), (2, 1))
        self.assertEqual(data["all"]["targets"], 0)
        self.assertEqual(data["all"]["missing_ms"], 0)
        self.assertIsNone(data["all"]["coverage"])
        self.assertIsNone(data["all"]["hit_rate"])

    def test_unscorable_is_not_perfect_and_never_serializes_nan(self):
        data = coverage.report([100]*5, [0, 100, np.nan, 100, 100],
                               [100, np.inf, 100, 100, 100], [1, 1, 1, .49, np.nan])
        self.assertEqual(data["all"]["missing_ms"], 50)
        self.assertEqual(data["all"]["coverage"], 0)
        self.assertIsNone(data["all"]["hit_rate"])
        self.assertIn("不可评", coverage.table(data))
        json.dumps(data, allow_nan=False)

    def test_phase_depends_on_complete_target_not_crop_or_measurements(self):
        target = np.r_[200., 0., np.full(32, 300.), np.zeros(4), np.linspace(420, 350, 5)]
        data = coverage.report(target, target, target, np.ones(len(target)))
        for key in ("targets", "eligible", "valid", "hits", "missing_ms"):
            self.assertEqual(data["all"][key], sum(data[p][key] for p in coverage.PHASES))
        cropped = coverage.report(target, [], [], [], start=10, stop=18)
        self.assertEqual(cropped["steady"]["targets"], 8)
        self.assertEqual(cropped["steady"]["missing_ms"], 80)
        self.assertEqual(cropped["onset"]["targets"], 0)

    def test_bad_alignment_or_ambiguous_reference_fails_closed(self):
        for invalid in (dict(keep=[1]), dict(keep=[1, 2]), dict(silence=[0, 1]),
                        dict(start=1, stop=1), dict(start=-1), dict(stop=3)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                coverage.report([200, 200], [200]*2, [200]*2, [1]*2, **invalid)
        for target in ([], [np.nan], [-1], [[220]], [1j]):
            with self.subTest(target=target), self.assertRaises(ValueError):
                coverage.report(target, [], [], [])
        with self.assertRaises(ValueError):
            coverage.report([100], [100, 100], [100], [1])

    def test_cli_reports_a_missing_prefix_without_rewriting_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "aligned.npz"
            np.savez(path, target=[220]*20, crepe=[np.nan]*16+[220]*4,
                     rmvpe=[220]*20, confidence=[1]*20)
            raw = path.read_bytes()
            result = subprocess.run([sys.executable, "-B", coverage.__file__, str(path), "--json"],
                                    check=True, capture_output=True)
            row = json.loads(result.stdout)["all"]
            self.assertEqual((row["hits"], row["targets"], row["missing_ms"]), (4, 20, 160))
            self.assertEqual(row["hit_rate"], .2)
            self.assertEqual(path.read_bytes(), raw)
