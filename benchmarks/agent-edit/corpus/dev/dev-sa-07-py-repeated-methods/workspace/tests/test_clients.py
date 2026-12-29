import unittest
from src.clients import CachedHttpClient, DirectHttpClient, RetryHttpClient


class HttpClientHeaderTests(unittest.TestCase):
    def test_only_retry_client_accepts_idempotency_key(self):
        retry = RetryHttpClient()
        self.assertEqual(
            retry.build_headers("tok", idempotency_key="req-42"),
            {
                "Authorization": "Bearer tok",
                "User-Agent": "synthetic-client/1.0",
                "X-Idempotency-Key": "req-42",
            },
        )
        self.assertEqual(
            retry.build_headers("tok"),
            {
                "Authorization": "Bearer tok",
                "User-Agent": "synthetic-client/1.0",
            },
        )
        self.assertEqual(
            DirectHttpClient().build_headers("tok"),
            {"Authorization": "Bearer tok", "User-Agent": "synthetic-client/1.0"},
        )
        self.assertEqual(
            CachedHttpClient().build_headers("tok"),
            {"Authorization": "Bearer tok", "User-Agent": "synthetic-client/1.0"},
        )


if __name__ == "__main__":
    unittest.main()
