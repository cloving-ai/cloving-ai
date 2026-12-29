def total_span(intervals: list[tuple[int, int]]) -> int:
    return sum(end - start + 1 for start, end in intervals)


def merge_intervals(
    intervals: list[tuple[int, int]],
    merge_adjacent: bool = False,
) -> list[tuple[int, int]]:
    for start, end in intervals:
        if start > end:
            raise ValueError(f"invalid interval: {(start, end)}")
    if not intervals:
        return []
    ordered = sorted(intervals)
    gap = 1 if merge_adjacent else 0
    merged = [ordered[0]]
    for start, end in ordered[1:]:
        cur_start, cur_end = merged[-1]
        if start <= cur_end + gap:
            merged[-1] = (cur_start, max(cur_end, end))
        else:
            merged.append((start, end))
    return merged
