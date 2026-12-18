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


class Dominance(unittest.TestCase):
    def test_clear_domination(self):
        self.assertTrue(build.dominates(v(42, 0.2, 7), v(41, 0.7, 9), TOL))

    def test_within_tolerance_is_not_domination(self):
        self.assertFalse(build.dominates(v(43, 0.69, 8.9), v(42, 0.7, 9), TOL))

    def test_worse_on_one_measure(self):
        self.assertFalse(build.dominates(v(50, 0.2, 10), v(41, 0.7, 9), TOL))

    def test_missing_value_never_dominates(self):
        self.assertFalse(build.dominates(v(60, 0.1, None), v(41, 0.7, 9), TOL))
        self.assertFalse(build.dominates(v(60, 0.1, 1), v(41, 0.7, None), TOL))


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


class QuickPicks(unittest.TestCase):
    def test_merges_and_has_reasons(self):
        snaps = build.load_snapshots(FX / "snapshots")
        latest = build.build_latest(snaps, {}, aa.read_json(FX / "slate.json"), AXES, SETTINGS)
        qp = latest["quick_picks"]
        ids = [p["id"] for e in qp for p in e["picks"]]
        self.assertIn("smartest", ids)
        self.assertEqual(len({e["slug"] for e in qp}), len(qp))        # one entry per variant
        self.assertTrue(all(p["why"] for e in qp for p in e["picks"]))

    def test_knee_needs_three_frontier_points(self):
        m = {"key": "m", "variants": [mv("a", "low", 10, 0.1), mv("b", "high", 20, 1.0)]}
        self.assertIsNone(build._knee([(m, v) for v in m["variants"]], "cost", TOL))

    def test_flat_or_noisy_knee_abstains(self):
        for middle in (18, 20, 21.9):
            points = [({}, v(10, 1, 1)), ({}, v(middle, 10, 2)), ({}, v(30, 100, 3))]
            self.assertIsNone(build._knee(points, "cost", TOL))

    def test_picks_use_current_unfolded_scores(self):
        cheap = mv("cheap", "low", 38, 1)
        near = mv("near", "medium", 40, 2)
        peak = mv("peak", "high", 42, 3)
        stale = dict(mv("old", "max", 60, 0.1), status="stale")
        unpinned = dict(mv("unknown", "xhigh", 60, 0.1), status="unconfirmed")
        build.merge_close([near, peak], TOL)
        self.assertEqual(peak["merged_into"], "near")
        models = [{"key": "one", "variants": [near, peak, stale, unpinned]},
                  {"key": "two", "variants": [cheap]}]
        picks = build.quick_picks(models, TOL, 41)
        winners = {p["id"]: e["slug"] for e in picks for p in e["picks"]}
        self.assertEqual(winners["smartest"], "near")
        self.assertEqual(winners["budget"], "peak")
        unavailable = build.quick_picks(models, TOL, 43)
        self.assertFalse(any(p["id"] == "budget" for e in unavailable for p in e["picks"]))


def sm(name, release, *variants, plan="Google AI Pro"):
    return {"key": name.lower(), "display_name": name, "subscription": plan, "release_date": release,
            "superseded_by": None, "variants": list(variants)}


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
            (sm("Old", "2026-09-01", mv("o", "high", 50, 1.0)), sm("New", "2026-11-01", dict(cheap, status="stale"))),
        ]
        for old, new in cases:
            build.supersede([old, new], TOL)
            self.assertIsNone(old["superseded_by"])

    def test_superseded_models_never_win_picks(self):
        fast = sm("Fast", "2026-09-01", dict(mv("f", "medium", 48, 1.0), time=1.0))
        others = sm("Other", "2026-11-01", dict(mv("o1", "low", 20, 0.1), time=5.0),
                    dict(mv("o2", "medium", 40, 0.5), time=10.0), dict(mv("o3", "high", 50, 2.0), time=40.0))
        winners = lambda: {p["id"]: e["slug"] for e in build.quick_picks([fast, others], TOL, 45) for p in e["picks"]}
        self.assertEqual(winners()["budget"], "f")
        fast["superseded_by"] = {"models": ["Other"], "covers": []}
        self.assertEqual(winners()["budget"], "o3")
        self.assertNotIn("f", winners().values())


class Changed(unittest.TestCase):
    def test_tolerances(self):
        self.assertFalse(build.changed("intelligence", 50, 52, TOL))
        self.assertTrue(build.changed("intelligence", 50, 53, TOL))
        self.assertFalse(build.changed("cost", 1.0, 1.09, TOL))
        self.assertTrue(build.changed("cost", 1.0, 0.85, TOL))
        self.assertFalse(build.changed("time", 5.0, 5.3, TOL))
        self.assertTrue(build.changed("time", None, 5.0, TOL))


class BuildLatest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.slate = aa.read_json(FX / "slate.json")
        cls.snaps = build.load_snapshots(FX / "snapshots")
        cls.latest = build.build_latest(cls.snaps, {}, cls.slate, AXES, SETTINGS)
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

    def test_missing_variant_keeps_last_known(self):
        x = self.variant("GPT-6 Astra", "medium")
        self.assertEqual((x["status"], x["as_of"]), ("stale", "2026-11-10"))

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
        latest = build.build_latest(self.snaps, {}, slate, AXES, SETTINGS)
        self.assertEqual(latest["health"]["candidates"], [])

    def test_not_tracked_model_is_omitted(self):
        slate = copy.deepcopy(self.slate)
        slate["models"].append({"key": "ghost", "display_name": "Ghost 1", "subscription": "Claude Pro",
                                "tier_role": "Small", "aa_name": "Ghost 1", "slugs": []})
        latest = build.build_latest(self.snaps, {}, slate, AXES, SETTINGS)
        self.assertEqual(latest["health"]["not_tracked"], ["Ghost 1"])
        self.assertNotIn("Ghost 1", [m["display_name"] for m in latest["models"]])

    def test_out_of_range_is_clamped_and_warned(self):
        axes = copy.deepcopy(AXES)
        axes["5"]["cost"]["max"] = 5
        latest = build.build_latest(self.snaps, {}, self.slate, axes, SETTINGS)
        astra = next(m for m in latest["models"] if m["display_name"] == "GPT-6 Astra")
        self.assertIn("cost", next(x for x in astra["variants"] if x["effort"] == "xhigh")["clamped"])
        self.assertTrue(any("off scale" in w for w in latest["health"]["warnings"]))

    def test_renamed_slug_is_found_by_id(self):
        snaps = copy.deepcopy(self.snaps)
        r = next(x for x in snaps[-1][1]["records"] if x["slug"] == "claude-opus-5-5-high")
        r["slug"] = "claude-opus-5-5-thinking-high"
        latest = build.build_latest(snaps, {}, self.slate, AXES, SETTINGS)
        opus = next(m for m in latest["models"] if m["display_name"] == "Claude Opus 5.5")
        high = next(x for x in opus["variants"] if x["effort"] == "high")
        self.assertEqual((high["status"], high["slug"]), ("ok", "claude-opus-5-5-thinking-high"))
        self.assertEqual([(x["old"], x["new"]) for x in latest["health"]["renamed"]],
                         [("claude-opus-5-5-high", "claude-opus-5-5-thinking-high")])
        self.assertNotIn("claude-opus-5-5-high", [x["slug"] for x in latest["health"]["missing"]])
        self.assertNotIn("claude-opus-5-5-thinking-high", [u["slug"] for u in latest["health"]["unconfirmed"]])

    def test_without_ids_a_renamed_slug_is_missing(self):
        snaps = copy.deepcopy(self.snaps)
        for _, s in snaps:
            for x in s["records"]:
                x.pop("id", None)
        r = next(x for x in snaps[-1][1]["records"] if x["slug"] == "claude-opus-5-5-high")
        r["slug"] = "claude-opus-5-5-thinking-high"
        latest = build.build_latest(snaps, {}, self.slate, AXES, SETTINGS)
        self.assertIn("claude-opus-5-5-high", [x["slug"] for x in latest["health"]["missing"]])

    def test_minor_index_bump_keeps_axes_and_floor(self):
        snaps = copy.deepcopy(self.snaps)
        snaps[-1][1]["intelligence_index_version"] = 5.1  # the API sends a number
        latest = build.build_latest(snaps, {}, self.slate, AXES, SETTINGS)
        self.assertEqual((latest["index_version"], latest["budget_score_floor"]),
                         (5.1, SETTINGS["budget_score_by_index_major"]["5"]))
        stale = next(x for m in latest["models"] for x in m["variants"] if x["status"] == "stale")
        self.assertEqual(stale["as_of"], "2026-11-10")  # 5.0 history still counts within major 5

    def test_unknown_index_major_fails(self):
        snaps = copy.deepcopy(self.snaps)
        snaps[-1][1]["intelligence_index_version"] = "6.0.0"
        with self.assertRaises(build.BuildError):
            build.build_latest(snaps, {}, self.slate, AXES, SETTINGS)


class Changes(unittest.TestCase):
    def setUp(self):
        self.slate = aa.read_json(FX / "slate.json")
        self.snaps = build.load_snapshots(FX / "snapshots")

    def test_events(self):
        ev = build.build_changes(self.snaps, self.slate, SETTINGS)
        kinds = sorted((e["type"], e.get("slug") or e.get("model")) for e in ev)
        self.assertEqual(kinds, [
            ("measure_changed", "claude-sonnet-5-5-high"),
            ("new_model", "Gemini 4.1 Neon"),
            ("variant_added", "gpt-6-1-terra-xhigh"),
            ("variant_removed", "gpt-6-astra-medium"),
        ])  # Luna's +6% wait is within tolerance: no event

    def test_version_change_suppresses_index_defined_diffs(self):
        snaps = copy.deepcopy(self.snaps)
        snaps[-1][1]["intelligence_index_version"] = 5.1
        for r in snaps[-1][1]["records"]:
            r["evaluations"]["artificial_analysis_intelligence_index"] += 5
            r["artificial_analysis_intelligence_index_cost"]["cost_per_task"]["total_cost"] *= 1.5
            r["performance_v3"]["mean_time_to_first_answer_token_seconds"] *= 2
        ev = build.build_changes(snaps, self.slate, SETTINGS)
        self.assertIn("index_version", [e["type"] for e in ev])
        measures = {e.get("measure") for e in ev if e["type"] == "measure_changed"}
        self.assertEqual(measures, {"time"})  # score and cost per task depend on the index; wait doesn't

    def test_renamed_slug_is_not_an_add_and_remove(self):
        snaps = copy.deepcopy(self.snaps)
        r = next(x for x in snaps[-1][1]["records"] if x["slug"] == "claude-opus-5-5-high")
        r["slug"] = "claude-opus-5-5-thinking-high"
        kinds = [(e["type"], e.get("slug")) for e in build.build_changes(snaps, self.slate, SETTINGS)]
        self.assertNotIn(("variant_removed", "claude-opus-5-5-high"), kinds)
        self.assertNotIn(("variant_added", "claude-opus-5-5-thinking-high"), kinds)

    def test_first_snapshot_with_ids_is_not_an_add_and_remove(self):
        snaps = copy.deepcopy(self.snaps)
        for x in snaps[0][1]["records"]:
            del x["id"]  # saved before ids were kept
        aa.backfill_ids(snaps)
        self.assertEqual(build.build_changes(snaps, self.slate, SETTINGS),
                         build.build_changes(self.snaps, self.slate, SETTINGS))

    def test_window_keeps_only_the_last_week(self):
        last = self.snaps[-1][0]  # the fixtures' only change day
        day = lambda n: (build.dt.date.fromisoformat(last) + build.dt.timedelta(days=n)).isoformat()
        all_events = build.build_changes(self.snaps, self.slate, SETTINGS)
        self.assertEqual(SETTINGS["changes_window_days"], 7)
        self.assertEqual(build.build_changes(self.snaps, self.slate, SETTINGS, today=last), all_events)
        self.assertEqual(build.build_changes(self.snaps, self.slate, SETTINGS, today=day(6)), all_events)
        self.assertEqual(build.build_changes(self.snaps, self.slate, SETTINGS, today=day(7)), [])


if __name__ == "__main__":
    unittest.main()
