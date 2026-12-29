from metrics.counter import Counter


class Registry:
    def __init__(self) -> None:
        self._counters: dict[tuple[str, tuple[tuple[str, str], ...]], Counter] = {}

    def counter(self, name: str, tags: dict[str, str] | None = None) -> Counter:
        key = (name, tuple(sorted((tags or {}).items())))
        if key not in self._counters:
            self._counters[key] = Counter(name, tags)
        return self._counters[key]

    def all_counters(self) -> list[Counter]:
        return [self._counters[k] for k in sorted(self._counters)]
