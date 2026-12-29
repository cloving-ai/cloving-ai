import heapq


def shortest_path(
    graph: dict[str, list[tuple[str, int]]],
    start: str,
    goal: str,
) -> tuple[int, list[str]] | None:
    for edges in graph.values():
        for _, weight in edges:
            if weight < 0:
                raise ValueError("negative edge weight not allowed")
    dist: dict[str, int] = {start: 0}
    prev: dict[str, str] = {}
    heap: list[tuple[int, str]] = [(0, start)]
    while heap:
        cost, node = heapq.heappop(heap)
        if cost > dist.get(node, 10**18):
            continue
        if node == goal:
            break
        for nxt, weight in graph.get(node, []):
            new_cost = cost + weight
            if new_cost < dist.get(nxt, 10**18):
                dist[nxt] = new_cost
                prev[nxt] = node
                heapq.heappush(heap, (new_cost, nxt))
    if goal not in dist:
        return None
    path = [goal]
    cur = goal
    while cur in prev:
        cur = prev[cur]
        path.append(cur)
    path.reverse()
    return (dist[goal], path)
