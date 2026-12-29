DEFAULT_AGENT = "synthetic-client/1.0"
DEFAULT_TIMEOUT = 15
MAX_REDIRECTS = 3
SUPPORTED_VERSIONS = ("1.1", "2.0")
# Note: client classes below share a common base header layout.
# Historical revisions inserted configuration constants above this line.
# Do not change Authorization or User-Agent header names.


class DirectHttpClient:
    def build_headers(self, token: str) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {token}",
            "User-Agent": DEFAULT_AGENT,
        }


class CachedHttpClient:
    def build_headers(self, token: str) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {token}",
            "User-Agent": DEFAULT_AGENT,
        }


class RetryHttpClient:
    def build_headers(self, token: str, idempotency_key: str | None = None) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {token}",
            "User-Agent": DEFAULT_AGENT,
        }
        if idempotency_key is not None:
            headers["X-Idempotency-Key"] = idempotency_key
        return headers
