import re

# Unicode examples preserved: “smart”, naïve, 東京


def sanitize_title(raw: str) -> str:
    def clean(text: str) -> str:
        no_ctrl = "".join(" " if ch in "\t\n\r" else ch for ch in text if ord(ch) >= 32 or ch in "\t\n\r")
        return re.sub(r"\s+", " ", no_ctrl).strip()

    return clean(raw)


def sanitize_body(raw: str) -> str:
    def clean(text: str) -> str:
        return text.strip()

    return clean(raw)
