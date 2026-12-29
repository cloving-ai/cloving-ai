def is_separator_row(cells: list[str]) -> bool:
    return bool(cells) and all(set(c.strip()) <= set("-:") and "-" in c for c in cells)


def split_row(line: str) -> list[str]:
    stripped = line.strip().strip("|")
    return [cell.strip() for cell in stripped.split("|")]


def parse_markdown_table(text: str) -> list[dict[str, str]]:
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    if len(lines) < 2:
        return []
    headers = split_row(lines[0])
    if not is_separator_row(split_row(lines[1])):
        raise ValueError("missing separator row")
    rows: list[dict[str, str]] = []
    for ln in lines[2:]:
        cells = split_row(ln)
        rows.append(dict(zip(headers, cells)))
    return rows
