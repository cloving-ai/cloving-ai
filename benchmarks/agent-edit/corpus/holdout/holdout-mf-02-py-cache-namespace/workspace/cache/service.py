from cache.keying import make_key
from cache.store import MemoryStore


class CacheService:
    def __init__(self, store: MemoryStore) -> None:
        self._store = store

    def set(self, key: str, value: str) -> None:
        self._store.put(make_key(key), value)

    def get(self, key: str) -> str | None:
        return self._store.get(make_key(key))
