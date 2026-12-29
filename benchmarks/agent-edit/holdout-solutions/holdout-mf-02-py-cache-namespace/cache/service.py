from cache.keying import make_key, namespace_prefix
from cache.store import MemoryStore


class CacheService:
    def __init__(self, store: MemoryStore) -> None:
        self._store = store

    def set(self, namespace: str, key: str, value: str) -> None:
        self._store.put(make_key(namespace, key), value)

    def get(self, namespace: str, key: str) -> str | None:
        return self._store.get(make_key(namespace, key))

    def clear_namespace(self, namespace: str) -> int:
        return self._store.delete_prefix(namespace_prefix(namespace))
