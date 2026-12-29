from metrics.registry import Registry


def export_text(registry: Registry) -> str:
    lines = [f"{c.name} {c.value}" for c in registry.all_counters()]
    return "\n".join(lines)
