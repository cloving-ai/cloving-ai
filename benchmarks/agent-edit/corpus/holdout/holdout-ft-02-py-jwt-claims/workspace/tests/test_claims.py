import unittest
from src.claims import ClaimValidationError, validate_claims


class ClaimTests(unittest.TestCase):
    def test_leeway_on_exp_and_nbf(self):
        validate_claims({"exp": 100, "nbf": 105, "aud": "api"}, now=102, expected_aud="api", leeway_sec=5)
        with self.assertRaises(ClaimValidationError):
            validate_claims({"exp": 100, "aud": "api"}, now=106, expected_aud="api", leeway_sec=5)
        with self.assertRaises(ClaimValidationError):
            validate_claims({"nbf": 110, "aud": "api"}, now=102, expected_aud="api", leeway_sec=5)

    def test_aud_accepts_list_or_string(self):
        validate_claims({"exp": 200, "aud": ["web", "api"]}, now=100, expected_aud="api")
        with self.assertRaises(ClaimValidationError):
            validate_claims({"exp": 200, "aud": ["web", "admin"]}, now=100, expected_aud="api")


if __name__ == "__main__":
    unittest.main()
