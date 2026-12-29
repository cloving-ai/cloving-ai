from dataclasses import dataclass


@dataclass(frozen=True)
class LedgerEntry:
    account: str
    cents: int
    direction: str

    def __post_init__(self) -> None:
        if self.direction not in ("debit", "credit"):
            raise ValueError(f"invalid direction: {self.direction}")
        if self.cents < 0:
            raise ValueError("cents must be non-negative")

    @property
    def signed_amount(self) -> int:
        return self.cents if self.direction == "debit" else -self.cents
