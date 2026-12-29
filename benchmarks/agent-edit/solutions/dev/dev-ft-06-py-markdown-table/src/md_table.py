def is_separator_row(cells: list[str]) -> bool:
    return bool(cells) and all(set(c.strip()) <= set("-:") and "-" in c for c in cells)


def split_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    cells: list[str] = []
    buf: list[str] = []
    i = 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s) and s[i + 1] == "|":
            buf.append("|")
            i += 2
        elif s[i] == "|":
            cells.append("".join(buf).strip())
            buf = []
            i += 1
        else:
            buf.append(s[i])
            i += 1
    cells.append("".join(buf).strip())
    return cells


def parse_markdown_table(text: str) -> list[dict[str, str]]:
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    if len(lines) < 2:
        return []
    headers = split_row(lines[0])
    if not is_separator_row(split_row(lines[1])):
        raise ValueError("missing separator row")
    rows: list[dict[str, str]] = []
    width = len(headers)
    for ln in lines[2:]:
        cells = split_row(ln)
        padded = (cells + [""] * width)[:width]
        rows.append(dict(zip(headers, padded)))
    return rows
