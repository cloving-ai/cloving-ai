import unittest
from src.duration import parse_duration_seconds


class DurationParseTests(unittest.TestCase):
    def test_compound_and_fractional(self):
        self.assertAlmostEqual(parse_duration_seconds("1h30m"), 5400.0)
        self.assertAlmostEqual(parse_duration_seconds("2d 4h 5.5s"), 187205.5)
        self.assertAlmostEqual(parse_duration_seconds("250ms"), 0.25)
        self.assertAlmostEqual(parse_duration_seconds("1m 500ms"), 60.5)

    def test_rejects_invalid(self):
        for bad in ["", "  ", "-5s", "10x", "1h bad", "5"]:
            with self.assertRaises(ValueError, msg=f"should reject {bad!r}"):
                parse_duration_seconds(bad)


if __name__ == "__main__":
    unittest.main()
