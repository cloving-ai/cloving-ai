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
        step = 1
        base = part
        has_step = "/" in part
        if has_step:
            base, step_s = part.split("/", 1)
            step = int(step_s)
            if step <= 0:
                raise ValueError(f"step must be positive: {part}")
        if base == "*":
            start, end = minimum, maximum
        elif "-" in base:
            start_s, end_s = base.split("-", 1)
            start, end = int(start_s), int(end_s)
            if start < minimum or end > maximum or start > end:
                raise ValueError(f"range out of bounds: {part}")
        else:
            start = int(base)
            if start < minimum or start > maximum:
                raise ValueError(f"value out of bounds: {part}")
            end = maximum if has_step else start
        values.update(range(start, end + 1, step))
    return sorted(values)
