"""The committed synthetic fixtures must be exactly what make_fixtures.py generates, so the generator can't rot unnoticed."""
import sys
import unittest
from pathlib import Path

FX = Path(__file__).resolve().parent / "fixtures"
sys.path.insert(0, str(FX.parent.parent / "scripts"))
sys.path.insert(0, str(FX))
import aa  # noqa: E402
import make_fixtures  # noqa: E402


class Generator(unittest.TestCase):
    def test_committed_fixtures_match_generator(self):
        _, _, settings = aa.load_config()
        for rel, value in make_fixtures.fixtures(settings).items():
            with self.subTest(fixture=rel):
                self.assertEqual(aa.read_json(FX / rel), value,
                                 f"tests/fixtures/{rel} differs; run python tests/fixtures/make_fixtures.py")


if __name__ == "__main__":
    unittest.main()
