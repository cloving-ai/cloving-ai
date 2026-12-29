import re

UNIT_SECONDS = {
    "ms": 0.001,
    "s": 1.0,
    "m": 60.0,
    "h": 3600.0,
    "d": 86400.0,
}


def parse_duration_seconds(text: str) -> float:
    m = re.match(r"^(\d+)(s|m|h|d)$", text.strip())
    if not m:
        raise ValueError(f"invalid duration: {text}")
    return int(m.group(1)) * UNIT_SECONDS[m.group(2)]
