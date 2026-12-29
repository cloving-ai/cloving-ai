import re

# Unicode examples preserved: “smart”, naïve, 東京


def sanitize_title(raw: str) -> str:
    def clean(text: str) -> str:
        return text.strip()

    return clean(raw)


def sanitize_body(raw: str) -> str:
    def clean(text: str) -> str:
        return text.strip()

    return clean(raw)
