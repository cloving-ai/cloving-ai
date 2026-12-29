import unittest
from ledger.models import LedgerEntry
from ledger.posting import post_pair
from ledger.report import trial_balance


class LedgerRefactorTests(unittest.TestCase):
    def test_renamed_entry_and_signed_amount(self):
        entry = LedgerEntry(account="cash", cents=500, direction="debit")
        self.assertEqual(entry.signed_amount, 500)
        credit = LedgerEntry(account="revenue", cents=500, direction="credit")
        self.assertEqual(credit.signed_amount, -500)

    def test_posting_and_trial_balance(self):
        entries = post_pair("cash", "revenue", 1200)
        self.assertTrue(all(isinstance(e, LedgerEntry) for e in entries))
        self.assertEqual(trial_balance(entries), {"cash": 1200, "revenue": -1200})


if __name__ == "__main__":
    unittest.main()
