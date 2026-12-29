FIELD_LIMITS = {
    "minute": (0, 59),
    "hour": (0, 23),
    "day": (1, 31),
    "month": (1, 12),
    "weekday": (0, 6),
}


def expand_field(expr: str, minimum: int, maximum: int) -> list[int]:
    values: set[int] = set()
    for part in expr.split(","):
        part = part.strip()
        if part == "*":
            values.update(range(minimum, maximum + 1))
        elif "-" in part:
            start_s, end_s = part.split("-", 1)
            start, end = int(start_s), int(end_s)
            if start < minimum or end > maximum or start > end:
                raise ValueError(f"range out of bounds: {part}")
            values.update(range(start, end + 1))
        else:
            val = int(part)
            if val < minimum or val > maximum:
                raise ValueError(f"value out of bounds: {part}")
            values.add(val)
    return sorted(values)
