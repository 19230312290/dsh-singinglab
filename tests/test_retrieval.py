"""Exercise the inverse-square calculation used by Applio without requiring a GPU."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets/sing"))
from voice_focus import require_retrieval


class Pipeline:
    def _retrieve_speaker_embeddings(self, feats, index, vectors, rate):
        score, ids = index.search(feats[0], k=8)
        weight = np.square(1 / score)
        weight /= weight.sum(axis=1, keepdims=True)
        near = np.sum(vectors[ids] * weight[..., None], axis=1)
        return near[None] * rate + (1 - rate) * feats


class RetrievalTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.bank = Path(tmp.name) / "测试.index"
        self.bank.touch()
        modules = {"rvc.infer.pipeline": SimpleNamespace(Pipeline=Pipeline)}
        self.enterContext(patch.dict(sys.modules, modules))
        self.vectors = np.arange(16, dtype=np.float32).reshape(8, 2)

    def convert(self, distances, ids=None, *, focus=True, rate=1):
        scores = np.array(distances, dtype=np.float32)
        matches = np.array(ids if ids is not None else [list(range(8))] * len(scores))
        inputs = np.full((1, len(scores), 2), 23, dtype=np.float32)
        count = 0

        def search(q, k):
            nonlocal count
            count += 1
            self.assertEqual(k, 8)
            return scores.copy(), matches.copy()

        index = SimpleNamespace(ntotal=len(self.vectors), search=search)
        before = Pipeline._retrieve_speaker_embeddings
        try:
            with np.errstate(divide="raise", invalid="raise", over="raise"), require_retrieval(self.bank, focus):
                actual = Pipeline()._retrieve_speaker_embeddings(inputs, index, self.vectors, rate)
        finally:
            self.assertIs(Pipeline._retrieve_speaker_embeddings, before)
        self.assertEqual(count, 1)
        self.assertTrue(np.isfinite(actual).all())
        return actual[0]

    def test_exact_match_and_duplicate_take_precedence(self):
        for focus in (False, True):
            got = self.convert([[0, 0, 1, 2, 3, 4, 5, 6], [0, 1, 1, 1, 1, 1, 1, 1]], focus=focus)
            np.testing.assert_array_equal(got, [[1, 2], [0, 1]])

    def test_missing_neighbors_are_not_negative_indices(self):
        got = self.convert([[1, 2, 0, 1, np.nan, np.inf, -1, 0]],
                           [[0, 1, -1, 99, 2, 3, 4, -1]])
        np.testing.assert_allclose(got, [[.4, 1.4]])

    def test_empty_row_keeps_its_own_features(self):
        got = self.convert([[1] * 8, [0] * 8], [[-1] * 8, [1] * 8], rate=.75)
        np.testing.assert_array_equal(got, [[23, 23], [7.25, 8]])

    def test_padding_does_not_read_an_unrelated_corrupt_vector(self):
        self.vectors[0] = np.nan
        got = self.convert([[0, 2] + [np.inf] * 6], [[1, 2] + [-1] * 6])
        np.testing.assert_array_equal(got, [[2, 3]])

    def test_no_match_does_not_touch_infinite_padding(self):
        self.vectors[0] = np.inf
        got = self.convert([[1] * 8, [0] * 8], [[-1] * 8, [1] * 8])
        np.testing.assert_array_equal(got, [[23, 23], [2, 3]])
        got = self.convert([[1] * 8], [[-1] * 8], focus=False)
        np.testing.assert_array_equal(got, [[23, 23]])

    def test_unusable_index_does_not_report_focus_success(self):
        with self.assertRaisesRegex(RuntimeError, "索引"):
            self.convert([[np.inf] * 8], [[-1] * 8])
        np.testing.assert_array_equal(self.convert([[np.inf] * 8], [[-1] * 8], focus=False), [[23, 23]])
        self.vectors = self.vectors[:0]
        np.testing.assert_array_equal(self.convert_empty_bank(), [[[23, 23]]])

    def convert_empty_bank(self):
        with require_retrieval(self.bank, False):
            return Pipeline()._retrieve_speaker_embeddings(
                np.full((1, 1, 2), 23), SimpleNamespace(ntotal=0), self.vectors, .5)

    def test_extreme_distances_keep_the_relative_weights(self):
        for unit in (1e-30, 1e28):
            got = self.convert([[unit, 2 * unit] + [np.inf] * 6])
            np.testing.assert_allclose(got, [[.4, 1.4]], rtol=1e-6)

    def test_normal_rows_are_unchanged_even_next_to_exact_match(self):
        scores = np.arange(1, 9, dtype=np.float32)[None]
        idx = SimpleNamespace(search=lambda q, k: (scores, np.arange(8)[None]))
        expected = Pipeline()._retrieve_speaker_embeddings(
            np.full((1, 1, 2), 23, dtype=np.float32), idx, self.vectors, .65)
        got = self.convert([scores[0], np.zeros(8)], rate=.65)
        np.testing.assert_array_equal(got[0], expected[0, 0])

    def test_no_index_does_not_install_a_hook(self):
        original = Pipeline._retrieve_speaker_embeddings
        with require_retrieval("", True):
            self.assertIs(Pipeline._retrieve_speaker_embeddings, original)
