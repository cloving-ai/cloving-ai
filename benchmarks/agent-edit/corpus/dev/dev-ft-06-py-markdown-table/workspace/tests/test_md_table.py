import unittest
from src.md_table import parse_markdown_table


class MarkdownTableTests(unittest.TestCase):
    def test_escaped_pipe_and_ragged_rows(self):
        md = r"""
| Name | Pattern | Notes |
| --- | :---: | ---: |
| or-op | a \| b | logical |
| short | only-two |
| wide | x | y | ignored |
"""
        self.assertEqual(
            parse_markdown_table(md),
            [
                {"Name": "or-op", "Pattern": "a | b", "Notes": "logical"},
                {"Name": "short", "Pattern": "only-two", "Notes": ""},
                {"Name": "wide", "Pattern": "x", "Notes": "y"},
            ],
        )


if __name__ == "__main__":
    unittest.main()
