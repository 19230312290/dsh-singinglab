from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
import ensemble_balance_ui as ui


class SuggestionUITest(unittest.TestCase):
    def setUp(self):
        self.before = dict(id="one", tracks=[dict(id="A", gain_db=0, locked=False, pan=.5)],
                           backing=dict(gain_db=-1, locked=False), duck_db=0)
        self.after = deepcopy(self.before)
        self.after["tracks"][0]["gain_db"] = -2
        self.after["duck_db"] = 2
        self.patch = ui.changes(self.before, self.after)
        self.proposal = dict(gains={"A": -1}, duck_db=2, details={"backing": {"level_db": -20}})
        self.engine = Mock()
        self.engine.apply.side_effect = self.apply

    @staticmethod
    def apply(doc, choice, gains, duck):
        if gains:
            doc["tracks"][0]["gain_db"] = choice["gains"]["A"]
        if duck:
            doc["duck_db"] = choice["duck_db"]

    def test_preview_independently_selects_gains_or_duck_and_leaves_inputs_alone(self):
        original = deepcopy(self.before)
        other = deepcopy(self.proposal)
        gains = ui.candidate(self.engine, self.before, self.proposal, True, False, "invalid")
        duck = ui.candidate(self.engine, self.before, self.proposal, False, True, "1.5")
        self.assertEqual(gains["tracks"][0]["gain_db"], -1)
        self.assertEqual(gains["duck_db"], 0)
        self.assertEqual(duck["tracks"], original["tracks"])
        self.assertEqual(duck["duck_db"], 1.5)
        self.assertEqual(self.before, original)
        self.assertEqual(self.proposal, other)

    def test_no_duck_on_lock_or_insufficient_evidence(self):
        for locked, level in ((True, -20), (False, None)):
            self.before["backing"]["locked"] = locked
            self.proposal["details"]["backing"]["level_db"] = level
            with self.assertRaises(ValueError):
                ui.candidate(self.engine, self.before, self.proposal, False, True, 2)
        self.engine.apply.assert_not_called()

    def test_empty_out_of_range_and_unchanged_choices_are_rejected(self):
        for gains, duck, depth in ((False, False, 2), (False, True, 15), (False, True, 0)):
            with self.assertRaises(ValueError):
                ui.candidate(self.engine, self.before, self.proposal, gains, duck, depth)

    def test_one_click_restore_keeps_unrelated_edits(self):
        current = deepcopy(self.after)
        current["tracks"][0]["pan"] = -.25
        current["backing"]["gain_db"] = -3
        ui.restore(current, self.patch)
        self.assertEqual(current["tracks"][0]["gain_db"], 0)
        self.assertEqual(current["duck_db"], 0)
        self.assertEqual(current["tracks"][0]["pan"], -.25)
        self.assertEqual(current["backing"]["gain_db"], -3)

    def test_restore_does_not_overwrite_new_edits_or_a_different_project(self):
        for change in (lambda d: d.update(id="two"), lambda d: d["tracks"][0].update(locked=True),
                       lambda d: d["tracks"][0].update(gain_db=-4), lambda d: d.update(duck_db=1),
                       lambda d: d["backing"].update(locked=True)):
            current = deepcopy(self.after)
            change(current)
            snapshot = deepcopy(current)
            with self.assertRaises(ValueError):
                ui.restore(current, self.patch)
            self.assertEqual(current, snapshot)

    def test_stale_preview_cannot_replace_later_edits(self):
        current = deepcopy(self.before)
        current["tracks"][0]["pan"] = -.5
        with self.assertRaises(ValueError):
            ui.apply_mix(current, self.before, self.after)
        self.assertEqual(current["tracks"][0]["pan"], -.5)


if __name__ == "__main__":
    unittest.main()
