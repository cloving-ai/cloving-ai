import unittest
from src.sanitize import sanitize_body, sanitize_title


class SanitizeTests(unittest.TestCase):
    def test_title_strips_controls_and_collapses_whitespace_preserving_unicode(self):
        self.assertEqual(
            sanitize_title("  “Café”\t\n\x07  東京  "),
            "“Café” 東京",
        )

    def test_body_preserves_internal_newlines(self):
        self.assertEqual(
            sanitize_body("  line1\n\nline2 naïve  "),
            "line1\n\nline2 naïve",
        )


if __name__ == "__main__":
    unittest.main()
