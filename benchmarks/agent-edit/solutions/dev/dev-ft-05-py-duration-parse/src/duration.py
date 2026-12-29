import re

UNIT_SECONDS = {
    "ms": 0.001,
    "s": 1.0,
    "m": 60.0,
    "h": 3600.0,
    "d": 86400.0,
}

_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|s|m|h|d)")


def parse_duration_seconds(text: str) -> float:
    cleaned = text.strip()
    if not cleaned:
        raise ValueError("duration cannot be empty")
    total = 0.0
    pos = 0
    matched_any = False
    while pos < len(cleaned):
        while pos < len(cleaned) and cleaned[pos].isspace():
            pos += 1
        if pos >= len(cleaned):
            break
        m = _TOKEN_RE.match(cleaned, pos)
        if not m:
            raise ValueError(f"invalid duration near: {cleaned[pos:]!r}")
        matched_any = True
        total += float(m.group(1)) * UNIT_SECONDS[m.group(2)]
        pos = m.end()
    if not matched_any:
        raise ValueError(f"invalid duration: {text}")
    return total
