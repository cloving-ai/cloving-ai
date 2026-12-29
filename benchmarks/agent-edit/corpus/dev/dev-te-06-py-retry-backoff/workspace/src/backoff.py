from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True)
class RetryPolicy:
    base_delay: float
    factor: float = 2.0
    max_delay: float = 30.0
    jitter_ratio: float = 0.0


def compute_delay(
    policy: RetryPolicy,
    attempt: int,
    rand_fn: Callable[[], float] = lambda: 0.5,
) -> float:
    return policy.base_delay * (policy.factor ** (attempt - 1))
