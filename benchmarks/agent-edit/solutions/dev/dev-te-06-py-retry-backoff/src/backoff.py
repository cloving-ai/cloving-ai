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
    if attempt < 1:
        raise ValueError("attempt must be >= 1")
    if policy.jitter_ratio < 0.0 or policy.jitter_ratio > 1.0:
        raise ValueError("jitter_ratio must be in [0.0, 1.0]")
    raw = min(policy.max_delay, policy.base_delay * (policy.factor ** (attempt - 1)))
    if policy.jitter_ratio == 0.0:
        return max(0.0, raw)
    multiplier = 1.0 - policy.jitter_ratio + (2.0 * policy.jitter_ratio * rand_fn())
    return max(0.0, min(policy.max_delay, raw * multiplier))
