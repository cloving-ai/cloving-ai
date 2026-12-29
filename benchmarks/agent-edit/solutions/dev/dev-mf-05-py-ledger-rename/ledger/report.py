from ledger.models import LedgerEntry


def trial_balance(entries: list[LedgerEntry]) -> dict[str, int]:
    totals: dict[str, int] = {}
    for entry in entries:
        totals[entry.account] = totals.get(entry.account, 0) + entry.signed_amount
    return totals
