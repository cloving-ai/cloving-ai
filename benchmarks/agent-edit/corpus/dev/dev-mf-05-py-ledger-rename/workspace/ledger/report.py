from ledger.models import BookEntry


def trial_balance(entries: list[BookEntry]) -> dict[str, int]:
    totals: dict[str, int] = {}
    for entry in entries:
        totals[entry.account] = totals.get(entry.account, 0) + entry.net_amount
    return totals
