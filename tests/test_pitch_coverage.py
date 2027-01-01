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
    def test_peak_diagnostics_never_change_scores_even_when_reference_was_excluded(self):
        args = dict(target=[200]*6, crepe=[150]*6, confidence=[.1]*6,
                    rmvpe=[200, 201, 310, 243, 200, 200], keep=[1, 0, 1, 1, 1, 1],
                    start=1, stop=5)
        base = coverage.report(**args)
        info = coverage.report(**args, peak=[200, 200, 200, 240, 204, 205], peak_confidence=[.8]*6)
        self.assertIn("不计分", coverage.table(info))
        self.assertEqual(info.pop("peak_review"), {
            "candidates": 4, "excluded_by_keep": [1], "conflict": [2],
            "corroborated": [1, 3, 4], "both_near_target": [1, 4],
        })
        self.assertEqual(info, base)
        self.assertIsNone(base["all"]["hit_rate"])
        self.assertEqual(base["all"]["missing_ms"], 40)

    def test_peak_review_requires_real_measurements_and_never_pads_a_hit(self):
        n = 15
        data = coverage.report([200]*12+[0, 200, 200], [200]*9+[0, np.inf, 200, 200],
                               [200]*7+[np.nan, 0]+[200]*6,
                               [.49, .5, 0, -.1, np.nan, .1, .2, .3, .3, .3, .3, .3, .3, .3],
                               peak=[200]*5+[np.nan, 200, 200, 200, 200, 200, 0, 200, 200, 200],
                               peak_confidence=[.5]*6+[1.1]+[1]*(n-7))
        self.assertEqual(data["peak_review"]["corroborated"], [0])
        self.assertEqual(data["peak_review"]["candidates"], 1)
        self.assertEqual(data["all"]["valid"], 1)
        json.dumps(data, allow_nan=False)

    def test_peak_review_needs_both_arrays_and_checks_alignment(self):
        for extra in (dict(peak=[220]), dict(peak_confidence=[1]),
                      dict(peak=[[220]], peak_confidence=[1]), dict(peak=[220], peak_confidence=[1, 1])):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                coverage.report([220], [110], [220], [.2], **extra)
        info = coverage.report([220]*3, [110]*3, [220]*3, [.1]*3, peak=[220]*2, peak_confidence=[.9])
        self.assertEqual(info["peak_review"]["corroborated"], [0])

    def test_cli_peak_review_is_opt_in_and_missing_data_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "aligned.npz"
            args = [sys.executable, "-B", coverage.__file__, str(path), "--json"]
            fields = dict(target=[220], crepe=[170], rmvpe=[220], confidence=[.1])
            np.savez(path, **fields)
            missing = subprocess.run(args + ["--inspect-peaks"], capture_output=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(b"peak", missing.stderr)
            np.savez(path, **fields, peak=[221], peak_confidence=[.8])
            raw = path.read_bytes()
            original = json.loads(subprocess.check_output(args))
            reviewed = json.loads(subprocess.check_output(args + ["--inspect-peaks"]))
            self.assertEqual(reviewed.pop("peak_review")["both_near_target"], [0])
            self.assertEqual(reviewed, original)
            self.assertEqual(raw, path.read_bytes())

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
