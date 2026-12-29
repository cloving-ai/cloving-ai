import unittest
from metrics.registry import Registry
from metrics.exporter import export_text


class MetricsTagTests(unittest.TestCase):
    def test_tagged_and_untagged_export(self):
        reg = Registry()
        reg.counter("requests", {"method": "GET", "status": "200"}).inc(3)
        reg.counter("requests", {"status": "200", "method": "GET"}).inc(2)
        reg.counter("requests", {"method": "POST", "status": "201"}).inc(1)
        reg.counter("uptime").inc(10)

        self.assertEqual(
            export_text(reg),
            'requests{method="GET",status="200"} 5\n'
            'requests{method="POST",status="201"} 1\n'
            "uptime 10",
        )


if __name__ == "__main__":
    unittest.main()
