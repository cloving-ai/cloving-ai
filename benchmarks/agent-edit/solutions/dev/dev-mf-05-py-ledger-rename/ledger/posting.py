from ledger.models import LedgerEntry


def post_pair(debit_account: str, credit_account: str, cents: int) -> list[LedgerEntry]:
    return [
        LedgerEntry(account=debit_account, cents=cents, direction="debit"),
        LedgerEntry(account=credit_account, cents=cents, direction="credit"),
    ]
