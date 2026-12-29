class Counter:
    def __init__(self, name: str, tags: dict[str, str] | None = None) -> None:
        self.name = name
        self.tags: tuple[tuple[str, str], ...] = tuple(sorted((tags or {}).items()))
        self.value = 0

    def inc(self, amount: int = 1) -> None:
        if amount < 0:
            raise ValueError("counter increment must be non-negative")
        self.value += amount
