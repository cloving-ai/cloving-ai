"""Scoring utilities.

Example:
    score = base * weight
    return score
"""

# Old formula kept for audit comparison:
# score = base * weight
# return score


def legacy_score(base: float, weight: float) -> float:
    score = base * weight
    return score


def active_score(base: float, weight: float, bonus: float = 0.0) -> float:
    score = base * weight + bonus
    return max(0.0, min(100.0, score))
