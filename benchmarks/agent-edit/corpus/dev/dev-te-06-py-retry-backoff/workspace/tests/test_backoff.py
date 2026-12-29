import unittest
from src.backoff import RetryPolicy, compute_delay


class BackoffTests(unittest.TestCase):
    def test_exponential_capped(self):
        p = RetryPolicy(base_delay=1.0, factor=2.0, max_delay=5.0)
        self.assertAlmostEqual(compute_delay(p, 1), 1.0)
        self.assertAlmostEqual(compute_delay(p, 2), 2.0)
        self.assertAlmostEqual(compute_delay(p, 3), 4.0)
        self.assertAlmostEqual(compute_delay(p, 4), 5.0)

    def test_jitter_bounds_and_cap(self):
        p = RetryPolicy(base_delay=2.0, factor=2.0, max_delay=5.0, jitter_ratio=0.25)
        # attempt 2 uncapped = 4.0; rand=0 -> 3.0, rand=1 -> 5.0
        self.assertAlmostEqual(compute_delay(p, 2, lambda: 0.0), 3.0)
        self.assertAlmostEqual(compute_delay(p, 2, lambda: 1.0), 5.0)
        # attempt 3 capped to 5.0 before jitter; rand=1 -> clamped to 5.0
        self.assertAlmostEqual(compute_delay(p, 3, lambda: 1.0), 5.0)
        self.assertAlmostEqual(compute_delay(p, 3, lambda: 0.0), 3.75)

    def test_validation(self):
        with self.assertRaises(ValueError):
            compute_delay(RetryPolicy(base_delay=1.0), 0)
        with self.assertRaises(ValueError):
            compute_delay(RetryPolicy(base_delay=1.0, jitter_ratio=-0.1), 1)
        with self.assertRaises(ValueError):
            compute_delay(RetryPolicy(base_delay=1.0, jitter_ratio=1.2), 1)


if __name__ == "__main__":
    unittest.main()
