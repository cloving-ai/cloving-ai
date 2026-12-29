import unittest
from src.shortest_path import shortest_path


class DijkstraTests(unittest.TestCase):
    def test_finds_optimal_path_over_longer_direct_edge(self):
        graph = {
            "A": [("B", 10), ("C", 2)],
            "C": [("B", 3)],
            "B": [("D", 1)],
            "D": [],
        }
        self.assertEqual(shortest_path(graph, "A", "D"), (6, ["A", "C", "B", "D"]))

    def test_unreachable_returns_none(self):
        graph = {"A": [("B", 1)], "B": [], "Z": []}
        self.assertIsNone(shortest_path(graph, "A", "Z"))

    def test_negative_weight_raises(self):
        graph = {"A": [("B", -2)], "B": []}
        with self.assertRaises(ValueError):
            shortest_path(graph, "A", "B")


if __name__ == "__main__":
    unittest.main()
