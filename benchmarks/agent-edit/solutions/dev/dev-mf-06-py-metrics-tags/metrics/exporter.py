from metrics.registry import Registry


def export_text(registry: Registry) -> str:
    lines: list[str] = []
    for c in registry.all_counters():
        if c.tags:
            tag_str = ",".join(f'{k}="{v}"' for k, v in c.tags)
            lines.append(f"{c.name}{{{tag_str}}} {c.value}")
        else:
            lines.append(f"{c.name} {c.value}")
    return "\n".join(lines)
