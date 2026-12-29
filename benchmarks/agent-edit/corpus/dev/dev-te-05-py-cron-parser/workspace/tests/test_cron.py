import unittest
from src.cron import expand_field


class CronExpandTests(unittest.TestCase):
    def test_wildcard_step(self):
        self.assertEqual(expand_field("*/15", 0, 59), [0, 15, 30, 45])

    def test_range_step(self):
        self.assertEqual(expand_field("10-20/3", 0, 59), [10, 13, 16, 19])

    def test_single_start_step(self):
        self.assertEqual(expand_field("50/4", 0, 59), [50, 54, 58])

    def test_combined_list(self):
        self.assertEqual(expand_field("0,10-14/2,55", 0, 59), [0, 10, 12, 14, 55])

    def test_invalid_step_rejected(self):
        with self.assertRaises(ValueError):
            expand_field("*/0", 0, 59)
        with self.assertRaises(ValueError):
            expand_field("1-10/-2", 0, 59)
        with self.assertRaises(ValueError):
            expand_field("1-70/5", 0, 59)


if __name__ == "__main__":
    unittest.main()
