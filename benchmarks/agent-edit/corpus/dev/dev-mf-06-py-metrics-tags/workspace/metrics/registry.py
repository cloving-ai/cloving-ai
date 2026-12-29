from metrics.counter import Counter


class Registry:
    def __init__(self) -> None:
        self._counters: dict[str, Counter] = {}

    def counter(self, name: str) -> Counter:
        if name not in self._counters:
            self._counters[name] = Counter(name)
        return self._counters[name]

    def all_counters(self) -> list[Counter]:
        return [self._counters[k] for k in sorted(self._counters)]
