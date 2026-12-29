import unittest
from src.scorer import active_score, legacy_score


class ScorerTests(unittest.TestCase):
    def test_active_score_adds_bonus_and_clamps(self):
        self.assertAlmostEqual(active_score(40.0, 2.0, bonus=10.0), 90.0)
        self.assertAlmostEqual(active_score(60.0, 2.0, bonus=5.0), 100.0)
        self.assertAlmostEqual(active_score(-10.0, 2.0, bonus=5.0), 0.0)

    def test_legacy_score_unchanged(self):
        self.assertAlmostEqual(legacy_score(60.0, 2.0), 120.0)
        self.assertAlmostEqual(legacy_score(-5.0, 2.0), -10.0)


if __name__ == "__main__":
    unittest.main()
