import contextlib
import copy
import io
import shutil
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import aa  # noqa: E402
import fetch  # noqa: E402

FX = Path(__file__).resolve().parent / "fixtures"
SETTINGS = aa.read_json(aa.CONFIG_DIR / "settings.json")


def quiet(fn, *args, **kwargs):
    """Run without printing: fetch.py's "::error::" lines would become CI error annotations."""
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*args, **kwargs)


def response():
    return aa.read_json(FX / "sample_response.json")


class Trim(unittest.TestCase):
    def setUp(self):
        self.slate = aa.read_json(FX / "slate.json")
        self.kept = aa.trim(response()["data"], self.slate, SETTINGS, date(2026, 11, 11))
        self.names = {r["name"] for r in self.kept}

    def test_keeps_slate_and_recent_tracked(self):
        self.assertIn("Claude Opus 5.5 (Max)", self.names)
        self.assertIn("Gemini 4.1 Neon (High)", self.names)
        self.assertIn("Gemini 3.1 Pro (High)", self.names)  # recent enough for the window

    def test_drops_untracked_creator_and_fields(self):
        self.assertNotIn("GLM-5.3 (High)", self.names)
        self.assertTrue(all("unused_field" not in r for r in self.kept))
        self.assertTrue(all(r.get("id") for r in self.kept))  # AA's stable identifier is kept

    def test_pinned_id_keeps_a_fully_renamed_variant(self):
        recs = copy.deepcopy(response()["data"])
        r = next(x for x in recs if x["name"] == "Claude Opus 5.5 (Max)")
        r["slug"], r["name"] = "opus-5-5-maximum", "Opus Five Point Five (Max)"
        kept = aa.trim(recs, self.slate, SETTINGS, date(2027, 6, 1))
        self.assertIn("opus-5-5-maximum", {x["slug"] for x in kept})
        r["id"] = "someone-else"
        kept = aa.trim(recs, self.slate, SETTINGS, date(2027, 6, 1))
        self.assertNotIn("opus-5-5-maximum", {x["slug"] for x in kept})

    def test_window_excludes_old_models(self):
        kept = aa.trim(response()["data"], self.slate, SETTINGS, date(2027, 6, 1))
        self.assertNotIn("Gemini 4.1 Neon (High)", {r["name"] for r in kept})
        self.assertIn("Claude Opus 5.5 (Max)", {r["name"] for r in kept})  # slate always kept


class FetchRun(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = self.tmp / "config"
        shutil.copytree(aa.CONFIG_DIR, self.cfg)
        shutil.copy(FX / "slate.json", self.cfg / "slate.json")
        self.out = self.tmp / "data" / "latest.json"

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_at(self, hour, key="key", fetcher=None):
        def ok(_key):
            r = response()
            return r["data"], {"intelligence_index_version": r["intelligence_index_version"]}, {}
        return quiet(fetch.run, self.out, self.cfg, key, now=datetime(2026, 11, 11, hour, tzinfo=timezone.utc),
                     fetcher=fetcher or ok)

    def test_each_run_replaces_the_only_copy(self):
        self.assertEqual(self.run_at(0), 0)
        self.assertEqual(self.run_at(12), 0)
        self.assertEqual([p.name for p in self.out.parent.iterdir()], ["latest.json"])
        data = aa.read_json(self.out)
        self.assertEqual(data["fetched_at"], "2026-11-11T12:00:00Z")
        self.assertEqual(data["records"], aa.read_json(FX / "latest.json")["records"])

    def test_failure_writes_nothing(self):
        def bad(_key):
            raise aa.ApiError(401, "nope")
        self.assertEqual(self.run_at(0, fetcher=bad), 1)
        self.assertEqual(self.run_at(0, key=None), 1)
        self.assertFalse(self.out.parent.exists())


if __name__ == "__main__":
    unittest.main()
