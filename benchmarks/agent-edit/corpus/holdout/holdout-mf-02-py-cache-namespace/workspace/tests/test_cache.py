import unittest
from cache.service import CacheService
from cache.store import MemoryStore


class CacheNamespaceTests(unittest.TestCase):
    def test_namespace_isolation_and_clear(self):
        svc = CacheService(MemoryStore())
        svc.set("users", "1", "alice")
        svc.set("teams", "1", "core")
        self.assertEqual(svc.get("users", "1"), "alice")
        self.assertEqual(svc.get("teams", "1"), "core")

        removed = svc.clear_namespace("users")
        self.assertEqual(removed, 1)
        self.assertIsNone(svc.get("users", "1"))
        self.assertEqual(svc.get("teams", "1"), "core")

    def test_blank_namespace_raises(self):
        svc = CacheService(MemoryStore())
        with self.assertRaises(ValueError):
            svc.set(" ", "1", "x")


if __name__ == "__main__":
    unittest.main()
