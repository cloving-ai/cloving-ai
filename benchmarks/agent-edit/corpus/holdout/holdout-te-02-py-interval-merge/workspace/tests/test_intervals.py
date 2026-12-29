import unittest
from src.intervals import merge_intervals, total_span


class IntervalTests(unittest.TestCase):
    def test_overlap_only_by_default(self):
        self.assertEqual(merge_intervals([(5, 7), (1, 3), (4, 5)]), [(1, 3), (4, 7)])

    def test_merge_adjacent_enabled(self):
        self.assertEqual(
            merge_intervals([(5, 7), (1, 3), (4, 5)], merge_adjacent=True),
            [(1, 7)],
        )

    def test_invalid_interval_raises(self):
        with self.assertRaises(ValueError):
            merge_intervals([(5, 2)])

    def test_total_span(self):
        self.assertEqual(total_span([(1, 3), (10, 10)]), 4)


if __name__ == "__main__":
    unittest.main()
