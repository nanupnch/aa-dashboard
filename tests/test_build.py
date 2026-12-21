import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import aa  # noqa: E402
import build  # noqa: E402

FX = Path(__file__).resolve().parent / "fixtures"
_, AXES, SETTINGS = aa.load_config()
TOL = SETTINGS["tolerance"]


def v(i, c, t):
    return {"intelligence": i, "cost": c, "time": t}


class Beats(unittest.TestCase):
    def test_clearly_better_and_not_clearly_worse(self):
        self.assertTrue(build.beats(v(42, 0.2, 7), v(41, 0.7, 9), TOL))
        self.assertFalse(build.beats(v(50, 0.2, 12), v(41, 0.7, 9), TOL))  # 33% longer wait

    def test_differences_within_tolerance_count_as_equal(self):
        self.assertFalse(build.beats(v(43, 0.69, 8.9), v(42, 0.7, 9), TOL))  # equal on all three
        # Dec 21: GPT-6.2 Sol Medium cost a cent more than GPT-6.1 Terra XHigh, scored 7 higher and waited 34 s less.
        self.assertTrue(build.beats(v(48, 0.47, 3.0), v(41, 0.46, 36.6), TOL))

    def test_missing_value_never_beats_or_is_beaten(self):
        self.assertFalse(build.beats(v(60, 0.1, None), v(41, 0.7, 9), TOL))
        self.assertFalse(build.beats(v(60, 0.1, 1), v(41, 0.7, None), TOL))


def mv(slug, effort, i, c):
    return {"slug": slug, "effort": effort, "status": "ok", "intelligence": i, "cost": c, "time": 1.0,
            "merged_into": None, "merged": []}


class MergeClose(unittest.TestCase):
    def test_close_scores_merge_into_cheaper(self):
        vs = [mv("a-high", "high", 54.8, 3.24), mv("a-xhigh", "xhigh", 55.3, 3.66), mv("a-max", "max", 56.9, 6.24)]
        build.merge_close(vs, TOL)
        self.assertEqual(vs[1]["merged_into"], "a-high")
        self.assertEqual(vs[0]["merged"], ["xhigh"])
        self.assertIsNone(vs[2]["merged_into"])  # 2.1 points above the kept High: not close

    def test_cheaper_lower_effort_absorbs_pricier(self):
        vs = [mv("l-none", "non-reasoning", 9.4, 0.0714), mv("l-low", "low", 9.7, 0.0051)]
        build.merge_close(vs, TOL)
        self.assertEqual(vs[0]["merged_into"], "l-low")

    def test_missing_cost_or_score_never_merges(self):
        vs = [mv("f-low", "low", 30.0, None), mv("f-med", "medium", 30.1, 6.2), mv("f-x", "high", None, 7.0)]
        build.merge_close(vs, TOL)
        self.assertTrue(all(v["merged_into"] is None for v in vs))


def sm(name, release, *variants, plan="Google AI Pro"):
    return {"key": name.lower(), "display_name": name, "subscription": plan, "release_date": release,
            "superseded_by": None, "keep_distinct_efforts": [], "variants": list(variants)}


class Supersede(unittest.TestCase):
    def test_newer_model_covering_every_effort_supersedes(self):
        # Argon on Dec 4: Hydrogen High scores as high as both efforts for 3.8-4.6x less, though it waits longer.
        argon = sm("Argon", "2026-09-30", dict(mv("a-med", "medium", 48, 8.63), time=8.6),
                   dict(mv("a-high", "high", 51, 7.06), time=33.1))
        hydrogen = sm("Hydrogen", "2026-11-12", dict(mv("h-med", "medium", 41, 0.80), time=11.4),
                      dict(mv("h-high", "high", 51, 1.87), time=17.7))
        build.supersede([argon, hydrogen], TOL)
        s = argon["superseded_by"]
        self.assertEqual(s["models"], ["Hydrogen"])
        self.assertEqual([(c["effort"], c["slug"], c["cost_ratio"]) for c in s["covers"]],
                         [("medium", "h-high", 4.61), ("high", "h-high", 3.78)])
        self.assertIsNone(hydrogen["superseded_by"])  # older models never supersede newer ones

    def test_one_uncovered_effort_keeps_the_model(self):
        old = sm("Old", "2026-09-01", mv("o-low", "low", 29, 0.07), mv("o-high", "high", 43, 0.26))
        new = sm("New", "2026-11-01", mv("n-low", "low", 41, 0.18))
        build.supersede([old, new], TOL)
        self.assertIsNone(old["superseded_by"])  # nothing newer reaches 27 for less than $0.063

    def test_cover_needs_clearly_lower_cost_and_score_within_tolerance(self):
        old = sm("Old", "2026-09-01", mv("o", "high", 50, 1.0))
        for newer in (mv("n", "high", 50, 0.95), mv("n", "high", 47.9, 0.1)):  # 5% cheaper; 2.1 points lower
            new = sm("New", "2026-11-01", newer)
            build.supersede([old, new], TOL)
            self.assertIsNone(old["superseded_by"])
        new = sm("New", "2026-11-01", mv("n", "high", 48, 0.89))
        build.supersede([old, new], TOL)
        self.assertEqual(old["superseded_by"]["models"], ["New"])

    def test_other_plans_and_unknowns_never_supersede(self):
        cheap = mv("n", "high", 60, 0.1)
        cases = [
            (sm("Old", "2026-09-01", mv("o", "high", 50, 1.0)), sm("New", "2026-11-01", cheap, plan="Claude Pro")),
            (sm("Old", None, mv("o", "high", 50, 1.0)), sm("New", "2026-11-01", cheap)),
            (sm("Old", "2026-09-01", mv("o", "high", 50, 1.0)), sm("New", "2026-09-01", cheap)),   # same day
            (sm("Old", "2026-09-01", mv("o", "high", 50, None)), sm("New", "2026-11-01", cheap)),  # no cost
            (sm("Old", "2026-09-01", mv("o", "high", 50, 1.0)), sm("New", "2026-11-01", dict(cheap, status="unconfirmed"))),
        ]
        for old, new in cases:
            build.supersede([old, new], TOL)
            self.assertIsNone(old["superseded_by"])


class MarkBeaten(unittest.TestCase):
    def marks(self, *models):
        models = [dict(m, variants=[dict(x, dominated_by=None) for x in m["variants"]]) for m in models]
        build.mark_beaten(models, TOL)
        return {x["slug"]: (x["dominated_by"] or {}).get("slug") for m in models for x in m["variants"]}

    def test_only_within_a_plan(self):
        good, bad = mv("good", "high", 50, 1.0), mv("bad", "high", 40, 2.0)
        self.assertEqual(self.marks(sm("A", None, good), sm("B", None, bad))["bad"], "good")
        self.assertIsNone(self.marks(sm("A", None, good), sm("B", None, bad, plan="Claude Pro"))["bad"])

    def test_a_cycle_never_hides_everything(self):
        # a wins on wait, b on cost, c on score; every other difference is within tolerance.
        a, b, c = (dict(mv(s, "high", i, k), time=t) for s, i, k, t in
                   (("a", 50, 1.05, 10), ("b", 51.5, 1.0, 12.6), ("c", 53, 1.12, 11.5)))
        self.assertTrue(build.beats(a, b, TOL) and build.beats(b, c, TOL) and build.beats(c, a, TOL))
        self.assertEqual(self.marks(sm("A", None, a), sm("B", None, b), sm("C", None, c)),
                         {"a": "c", "b": None, "c": "b"})

    def test_superseded_models_never_beat(self):
        old = dict(sm("A", None, mv("good", "high", 50, 1.0)), superseded_by={"models": ["X"]})
        self.assertIsNone(self.marks(old, sm("B", None, mv("bad", "high", 40, 2.0)))["bad"])

    def test_distinct_effort_is_safe_from_its_own_model_only(self):
        neon = dict(sm("Neon", None, mv("n-high", "high", 57, 4.39), mv("n-xhigh", "xhigh", 59, 7.52)),
                    keep_distinct_efforts=["xhigh"])
        self.assertIsNone(self.marks(neon)["n-xhigh"])
        self.assertEqual(self.marks(neon, sm("Other", None, mv("o", "max", 60, 3.0)))["n-xhigh"], "o")


class BuildLatest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.slate = aa.read_json(FX / "slate.json")
        cls.data = aa.read_json(FX / "latest.json")
        cls.latest = build.build_latest(cls.data, cls.slate, AXES, SETTINGS)
        cls.models = {m["display_name"]: m for m in cls.latest["models"]}
        build.validate(cls.latest)

    def variant(self, model, effort):
        return next(x for x in self.models[model]["variants"] if x["effort"] == effort)

    def test_all_models_and_effort_order(self):
        self.assertEqual(len(self.models), 10)
        self.assertEqual([x["effort"] for x in self.models["Claude Opus 5.5"]["variants"]],
                         ["low", "medium", "high", "max"])

    def test_duplicate_effort_keeps_unnoted_row(self):
        self.assertEqual(self.variant("Claude Opus 5.5", "max")["slug"], "claude-opus-5-5-max")
        self.assertEqual(self.latest["health"]["duplicates"][0]["dropped"], "claude-opus-5-5-max-default-fallback")
        self.assertNotIn("claude-opus-5-5-max-default-fallback",
                         [u["slug"] for u in self.latest["health"]["unconfirmed"]])

    def test_unconfirmed_variant(self):
        x = self.variant("GPT-6.1 Terra", "xhigh")
        self.assertEqual(x["status"], "unconfirmed")
        self.assertEqual(self.latest["health"]["unconfirmed"][0]["slug"], "gpt-6-1-terra-xhigh")

    def test_missing_variant_is_left_off_and_reported(self):
        self.assertEqual([x["effort"] for x in self.models["GPT-6 Astra"]["variants"]], ["high", "xhigh"])
        self.assertEqual([x["slug"] for x in self.latest["health"]["missing"]], ["gpt-6-astra-medium"])

    def test_dominance_within_subscription(self):
        self.assertEqual(self.variant("Gemini 4 Argon", "low")["dominated_by"]["label"], "Gemini 3.8 Flash (medium)")
        self.assertIsNone(self.variant("Gemini 3.8 Flash", "medium")["dominated_by"])

    def test_candidates(self):
        names = [c["name"] for c in self.latest["health"]["candidates"]]
        self.assertEqual(names, ["Gemini 4.1 Neon"])

    def test_capabilities_exclude_headline_index(self):
        caps = self.variant("Claude Opus 5.5", "max")["capabilities"]
        self.assertNotIn(aa.INTELLIGENCE_KEY, caps)
        self.assertEqual(len(caps), 6)

    def test_ignored_models_are_not_candidates(self):
        slate = copy.deepcopy(self.slate)
        slate["ignored"] = ["Gemini 4.1 Neon"]
        latest = build.build_latest(self.data, slate, AXES, SETTINGS)
        self.assertEqual(latest["health"]["candidates"], [])

    def test_not_tracked_model_is_omitted(self):
        slate = copy.deepcopy(self.slate)
        slate["models"].append({"key": "ghost", "display_name": "Ghost 1", "subscription": "Claude Pro",
                                "tier_role": "Small", "aa_name": "Ghost 1", "slugs": {}})
        latest = build.build_latest(self.data, slate, AXES, SETTINGS)
        self.assertEqual(latest["health"]["not_tracked"], ["Ghost 1"])
        self.assertNotIn("Ghost 1", [m["display_name"] for m in latest["models"]])

    def test_out_of_range_is_clamped_and_warned(self):
        axes = copy.deepcopy(AXES)
        axes["5"]["cost"]["max"] = 5
        latest = build.build_latest(self.data, self.slate, axes, SETTINGS)
        astra = next(m for m in latest["models"] if m["display_name"] == "GPT-6 Astra")
        self.assertIn("cost", next(x for x in astra["variants"] if x["effort"] == "xhigh")["clamped"])
        self.assertTrue(any("off scale" in w for w in latest["health"]["off_scale"]))

    def test_renamed_slug_is_found_by_id(self):
        data = copy.deepcopy(self.data)
        r = next(x for x in data["records"] if x["slug"] == "claude-opus-5-5-high")
        r["slug"] = "claude-opus-5-5-thinking-high"
        latest = build.build_latest(data, self.slate, AXES, SETTINGS)
        opus = next(m for m in latest["models"] if m["display_name"] == "Claude Opus 5.5")
        high = next(x for x in opus["variants"] if x["effort"] == "high")
        self.assertEqual((high["status"], high["slug"]), ("ok", "claude-opus-5-5-thinking-high"))
        self.assertEqual([(x["old"], x["new"]) for x in latest["health"]["renamed"]],
                         [("claude-opus-5-5-high", "claude-opus-5-5-thinking-high")])
        self.assertNotIn("claude-opus-5-5-high", [x["slug"] for x in latest["health"]["missing"]])
        self.assertNotIn("claude-opus-5-5-thinking-high", [u["slug"] for u in latest["health"]["unconfirmed"]])

    def test_without_ids_a_renamed_slug_is_missing(self):
        data = copy.deepcopy(self.data)
        for x in data["records"]:
            x.pop("id", None)
        r = next(x for x in data["records"] if x["slug"] == "claude-opus-5-5-high")
        r["slug"] = "claude-opus-5-5-thinking-high"
        latest = build.build_latest(data, self.slate, AXES, SETTINGS)
        self.assertIn("claude-opus-5-5-high", [x["slug"] for x in latest["health"]["missing"]])

    def test_minor_index_bump_keeps_axes_and_floor(self):
        data = copy.deepcopy(self.data)
        data["intelligence_index_version"] = 5.1  # the API sends a number
        latest = build.build_latest(data, self.slate, AXES, SETTINGS)
        self.assertEqual((latest["index_version"], latest["budget_score_floor"]),
                         (5.1, SETTINGS["budget_score_by_index_major"]["5"]))

    def test_unknown_index_major_fails(self):
        data = copy.deepcopy(self.data)
        data["intelligence_index_version"] = "6.0.0"
        with self.assertRaises(build.BuildError):
            build.build_latest(data, self.slate, AXES, SETTINGS)

    def test_missing_values_are_grouped_by_model(self):
        data = copy.deepcopy(self.data)
        for r in data["records"]:
            if r["name"].startswith("GPT-6.1 Sol"):
                r["performance_v3"] = None
        latest = build.build_latest(data, self.slate, AXES, SETTINGS)
        self.assertEqual(latest["health"]["unmeasured"],
                         [{"model": "GPT-6.1 Sol", "of": 4, "gaps": {"time": ["low", "medium", "high", "xhigh"]}}])

    def test_validate_stops_when_a_field_has_moved(self):
        data = copy.deepcopy(self.data)
        for r in data["records"]:
            r["performance_v4"] = r.pop("performance_v3")
        with self.assertRaisesRegex(build.BuildError, "wait"):
            build.validate(build.build_latest(data, self.slate, AXES, SETTINGS))
        with self.assertRaises(build.BuildError):
            build.validate(build.build_latest(dict(self.data, records=[]), self.slate, AXES, SETTINGS))


class PublishedFormat(unittest.TestCase):
    """First Intelligence reads site/data/latest.json; these are the fields it relies on."""
    def test_fields_and_plan_picks(self):
        data = aa.read_json(FX / "latest.json")
        latest = build.build_latest(data, aa.read_json(FX / "slate.json"), AXES, SETTINGS)
        build.add_picks(latest)
        self.assertEqual((latest["schema"], latest["demo"], latest["data_date"]), (1, False, "2026-11-11"))
        self.assertEqual(latest["settings"]["tolerance"]["intelligence_abs"], 2)
        slugs = {x["slug"]: m["subscription"] for m in latest["models"] for x in m["variants"]}
        self.assertEqual({p["plan"] for p in latest["plan_picks"]}, set(slugs.values()))
        for plan in latest["plan_picks"]:
            self.assertEqual({p["id"] for e in plan["picks"] for p in e["picks"]}, {"smartest", "value", "budget"})
            self.assertTrue(all(slugs[e["slug"]] == plan["plan"] for e in plan["picks"]))


class LiveConfig(unittest.TestCase):
    """The real config/ files, which a hand edit can break."""
    def test_slate_is_well_formed(self):
        models = aa.load_config()[0]["models"]
        keys = [m["key"] for m in models]
        slugs = [s for m in models for s in m["slugs"]]
        ids = [i for m in models for i in m["slugs"].values() if i]
        for xs in (keys, slugs, ids):
            self.assertEqual(len(xs), len(set(xs)))
        for m in models:
            self.assertTrue(m["slugs"], m["key"])
            self.assertTrue(set(m.get("keep_distinct_efforts", [])) <= set(SETTINGS["effort_order"]))

    def test_settings_cover_every_index_version(self):
        self.assertEqual(set(AXES) - {"_comment"}, set(SETTINGS["budget_score_by_index_major"]))
        self.assertIn(SETTINGS["default_effort"], SETTINGS["effort_order"])


if __name__ == "__main__":
    unittest.main()
