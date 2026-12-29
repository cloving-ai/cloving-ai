from ledger.models import BookEntry


def post_pair(debit_account: str, credit_account: str, cents: int) -> list[BookEntry]:
    return [
        BookEntry(account=debit_account, cents=cents, direction="debit"),
        BookEntry(account=credit_account, cents=cents, direction="credit"),
    ]
