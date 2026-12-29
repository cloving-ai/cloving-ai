NAMESPACE_SEP = ":"


def make_key(namespace: str, key: str) -> str:
    ns = namespace.strip()
    if not ns:
        raise ValueError("namespace must not be blank")
    return f"{ns}{NAMESPACE_SEP}{key}"


def namespace_prefix(namespace: str) -> str:
    ns = namespace.strip()
    if not ns:
        raise ValueError("namespace must not be blank")
    return f"{ns}{NAMESPACE_SEP}"
