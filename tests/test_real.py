"""Checks against trimmed real AA data (captured in the step-0 spike), so field paths and naming stay honest."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import aa  # noqa: E402
import build  # noqa: E402

FX = Path(__file__).resolve().parent / "fixtures"
SLATE, AXES, SETTINGS = aa.load_config()


class RealSample(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        blob = aa.read_json(FX / "real_sample.json")
        cls.meta, cls.records = blob["meta"], blob["records"]
        cls.slugs = {r["slug"] for r in cls.records}

    def test_every_slate_model_and_pinned_slug_present(self):
        for m in SLATE["models"]:
            self.assertTrue(m["slugs"], f"{m['display_name']} has no pinned slugs")
            for s in m["slugs"]:
                self.assertIn(s, self.slugs)

    def test_field_paths_resolve(self):
        missing = [(r["slug"], k) for r in self.records for k, v in aa.measures_of(r).items() if v is None]
        # No gaps for the current slate at capture time (Gemini 3.8 Flash Low, which lacked cost, was removed),
        # except the wait of models captured on release day, before AA measured it: GPT-6.3 Astra (Dec 11) and
        # Claude Opus 5.6 and Sonnet 5.6 (Dec 21). The path resolves for every other row.
        no_wait = {r["slug"] for r in self.records
                   if r["slug"].startswith(("gpt-6-3-astra", "claude-opus-5-6", "claude-sonnet-5-6"))}
        self.assertEqual(len(no_wait), 16)
        self.assertEqual(set(missing), {(s, "time") for s in no_wait})
        for r in self.records:
            self.assertIsNotNone(aa.creator_of(r))
            self.assertIsNotNone(aa.get_path(r, aa.FIELDS["price_input"]))

    def test_effort_labels_known(self):
        known = set(SETTINGS["effort_order"]) | {"default"}
        unknown = {aa.parse_name(r["name"], SETTINGS)[1] for r in self.records} - known
        # GPT-6.3 Astra's Persistent mode (Dec 11) is a new AA label; it is kept as is and sorts last.
        self.assertEqual(unknown, {"persistent"})

    def test_builds_within_axes(self):
        snap = {"intelligence_index_version": self.meta["intelligence_index_version"], "tier": "free",
                "fetched_at": "2026-11-12T19:00:00Z", "records": self.records}
        latest = build.build_latest([("2026-11-12", snap)], {}, SLATE, AXES, SETTINGS)
        build.validate(latest)
        self.assertEqual(len(latest["models"]), len(SLATE["models"]))
        self.assertFalse([w for w in latest["health"]["warnings"] if "off scale" in w])
        self.assertEqual(latest["health"]["unconfirmed"], [])


    def test_close_variants_merged_on_real_data(self):
        snap = {"intelligence_index_version": self.meta["intelligence_index_version"], "tier": "free",
                "fetched_at": "2026-11-12T19:00:00Z", "records": self.records}
        latest = build.build_latest([("2026-11-12", snap)], {}, SLATE, AXES, SETTINGS)
        merged = {v["slug"]: v["merged_into"] for m in latest["models"] for v in m["variants"] if v["merged_into"]}
        self.assertEqual(merged["gpt-6-3-astra-xhigh"], "gpt-6-3-astra-high")     # 62 vs 61
        self.assertEqual(merged["gpt-6-3-astra-persistent"], "gpt-6-3-astra-high")  # 63 vs 61
        self.assertNotIn("gemini-4-neon", merged)  # Keep Neon XHigh visible at its measured score.
        self.assertEqual(merged["claude-opus-5-6-high"], "claude-opus-5-6-low")    # 61 vs 59
        self.assertNotIn("claude-opus-5-6", merged)                                # 65 vs 62
        self.assertEqual(merged["gpt-6-luna-non-reasoning"], "gpt-6-luna-low")     # 9.4 vs 9.7, Low cheaper
        self.assertNotIn("gpt-6-2-sol", merged)                                    # 57.3 vs 55.7
        for m in latest["models"]:
            for v in m["variants"]:
                if v["dominated_by"]:
                    self.assertFalse(v["merged_into"])

    def test_quick_picks_on_real_data(self):
        snap = {"intelligence_index_version": self.meta["intelligence_index_version"], "tier": "free",
                "fetched_at": "2026-11-12T19:00:00Z", "records": self.records}
        latest = build.build_latest([("2026-11-12", snap)], {}, SLATE, AXES, SETTINGS)
        picks = {p["id"]: e["slug"] for e in latest["quick_picks"] for p in e["picks"]}
        self.assertEqual(picks["smartest"], "gpt-6-3-astra")           # 64 is within two points of Opus 5.6 Max's 65, for less
        self.assertEqual(picks["value"], "gpt-6-2-sol-medium")         # flat cost knee; cheapest within noise
        self.assertEqual(picks["fast"], "gpt-6-2-sol-medium")          # GPT-6.3 Astra and Opus 5.6 have no wait in this sample, so they can't win
        self.assertNotIn("dominant", picks)                              # dropped Nov 12
        self.assertEqual(picks["budget"], "gpt-6-2-sol-low")           # cheapest at the index v5 floor of 40
        sol = next(e for e in latest["quick_picks"] if e["slug"] == "gpt-6-2-sol-medium")
        self.assertEqual(len(sol["picks"]), 2)                           # Value and Fast+smart
        self.assertGreater(sol["beats"], 0)

    def test_plan_picks_on_real_data(self):
        # Picks within each plan, from that plan's models only.
        snap = {"intelligence_index_version": self.meta["intelligence_index_version"], "tier": "free",
                "fetched_at": "2026-11-12T19:00:00Z", "records": self.records}
        latest = build.build_latest([("2026-11-12", snap)], {}, SLATE, AXES, SETTINGS)
        plans = {p["plan"]: {x["id"]: e["slug"] for e in p["picks"] for x in e["picks"]} for p in latest["plan_picks"]}
        self.assertEqual(list(plans), ["ChatGPT Plus", "Claude Pro", "Google AI Pro"])
        self.assertEqual(plans["ChatGPT Plus"]["smartest"], "gpt-6-3-astra-xhigh")
        self.assertEqual(plans["Claude Pro"]["smartest"], "claude-opus-5-6")
        self.assertEqual(plans["Claude Pro"]["value"], "claude-opus-5-6-low")
        self.assertEqual(plans["Google AI Pro"]["smartest"], "gemini-4-neon-high")
        subs = {m["key"]: m["subscription"] for m in latest["models"]}
        for p in latest["plan_picks"]:
            self.assertTrue(all(subs[e["model"]] == p["plan"] for e in p["picks"]))

if __name__ == "__main__":
    unittest.main()
