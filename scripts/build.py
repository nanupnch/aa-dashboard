"""Turn the latest data + config into site/data/latest.json, which the page reads.

  python scripts/build.py                     # data/latest.json + config/ -> site/data/
  python scripts/build.py --demo              # synthetic fixtures -> site/data/ (local preview only)

The quick-pick rules live in site/logic.js, because the page re-applies them with your limits. add_picks runs
that same file in Node to publish each plan's picks for other programs. First Intelligence reads this file:
keep `schema`, `data_date`, `models` and `plan_picks` as they are, or raise `schema` and update it too.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import aa


LABEL = {"intelligence": "intelligence", "cost": "cost", "time": "wait"}


class BuildError(Exception):
    pass


# ---------------------------------------------------------------- helpers

def major_of(version) -> str | None:
    if not version:
        return None
    return str(version).lstrip("vV").split(".")[0]


def clearly_better(measure, a, b, tol) -> bool:
    if measure == "intelligence":
        return a - b > tol["intelligence_abs"]
    rel = tol["cost_rel"] if measure == "cost" else tol["time_rel"]
    return a < b * (1 - rel)


def beats(a: dict, b: dict, tol: dict) -> bool:
    """a beats b: b is not clearly better on any measure, and a is clearly better on at least one.

    Differences within the tolerances count as equal. A missing value can't be judged, so it never beats
    and is never beaten.
    """
    if any(x[m] is None for x in (a, b) for m in aa.MEASURES):
        return False
    return not any(clearly_better(m, b[m], a[m], tol) for m in aa.MEASURES) and any(
        clearly_better(m, a[m], b[m], tol) for m in aa.MEASURES)


def merge_close(variants: list, tol: dict) -> None:
    """Within one model, fold a variant into a cheaper one whose intelligence is within tolerance.

    Variants are visited cheapest first; each either becomes a kept representative or is merged
    into the cheapest kept variant with a score within ±intelligence_abs. Variants without a score
    or a cost can't be judged and are always kept.
    """
    judged = [v for v in variants if v["status"] != "unconfirmed"
              and v["intelligence"] is not None and v["cost"] is not None]
    kept: list = []
    for v in sorted(judged, key=lambda v: v["cost"]):  # stable: equal cost keeps the lower effort
        rep = next((k for k in kept if abs(k["intelligence"] - v["intelligence"]) <= tol["intelligence_abs"]), None)
        if rep is None:
            kept.append(v)
        else:
            v["merged_into"] = rep["slug"]
            rep["merged"].append(v["effort"])


def supersede(models: list, tol: dict) -> None:
    """Mark a model superseded when newer models on the same plan cover every one of its efforts.

    An effort is covered when a current effort of a model released later, on the same plan, scores at
    least as high (within the intelligence tolerance) and costs clearly less. Wait is not compared: a
    model whose whole score range is available for clearly less from a newer model on its plan has been
    replaced, and the wait measure is a stand-in. An effort with no score or cost can't be judged, so its
    model is kept; so is a model with no release date.
    """
    for m in models:
        own = [v for v in m["variants"] if v["status"] != "unconfirmed"]
        if not m["release_date"] or not own or any(v["intelligence"] is None or v["cost"] is None for v in own):
            continue
        newer = [(n, w) for n in models if n["subscription"] == m["subscription"]
                 and n["release_date"] and n["release_date"] > m["release_date"]
                 for w in n["variants"] if w["status"] == "ok"
                 and w["intelligence"] is not None and w["cost"] is not None]
        covers = []
        for v in own:
            match = [(n, w) for n, w in newer if w["intelligence"] >= v["intelligence"] - tol["intelligence_abs"]
                     and clearly_better("cost", w["cost"], v["cost"], tol)]
            if not match:
                break
            n, w = min(match, key=lambda p: (p[1]["cost"], -p[1]["intelligence"]))
            covers.append({"effort": v["effort"], "slug": w["slug"], "model": n["display_name"],
                           "model_effort": w["effort"], "release_date": n["release_date"],
                           "cost_ratio": round(v["cost"] / w["cost"], 2)})
        else:
            names = list(dict.fromkeys(c["model"] for c in covers))
            m["superseded_by"] = {"models": names, "covers": covers}


def mark_beaten(models: list, tol: dict) -> None:
    """Set dominated_by on variants beaten by another on the same plan (allowances don't convert across plans).

    Because near-equal counts as equal, a can beat b, b beat c and c beat a. So variants are removed one at a
    time, lowest score first, and only one still standing can remove another: a group never vanishes entirely.
    A superseded model can be beaten but never beats. A model's keep_distinct_efforts are safe from its own efforts.
    """
    for sub in {m["subscription"] for m in models}:
        pool = [(m, v) for m in models if m["subscription"] == sub for v in m["variants"]
                if v["status"] == "ok" and not v["merged_into"] and all(v[k] is not None for k in aa.MEASURES)]
        pool.sort(key=lambda p: (p[1]["intelligence"], -p[1]["cost"]))
        standing = list(pool)
        for m, v in pool:
            winners = [(n, w) for n, w in standing if w is not v and not n["superseded_by"] and beats(w, v, tol)
                       and not (n is m and v["effort"] in m["keep_distinct_efforts"])]
            if winners:
                n, w = max(winners, key=lambda p: (p[1]["intelligence"], -p[1]["cost"]))
                v["dominated_by"] = {"slug": w["slug"], "label": f"{n['display_name']} ({w['effort']})"}
                standing = [p for p in standing if p[1] is not v]


# ---------------------------------------------------------------- variants

def make_variant(rec: dict, status: str, pinned_index, settings: dict) -> dict:
    _, effort, note = aa.parse_name(rec.get("name"), settings)
    ms = aa.measures_of(rec)
    evals = rec.get("evaluations") or {}
    caps = {k: aa.number(v) for k, v in evals.items()
            if k != aa.INTELLIGENCE_KEY and aa.number(v) is not None}
    return {
        "id": rec.get("id"),
        "slug": rec.get("slug"),
        "name": rec.get("name"),
        "effort": effort,
        "note": note,
        **ms,
        "status": status,
        "dominated_by": None,
        "merged_into": None,
        "merged": [],
        "clamped": [],
        "capabilities": caps,
        "prices": {
            "input": aa.number(aa.get_path(rec, aa.FIELDS["price_input"])),
            "output": aa.number(aa.get_path(rec, aa.FIELDS["price_output"])),
        },
        "_pin": pinned_index,
        "_release": rec.get("release_date"),
    }


# ---------------------------------------------------------------- build

def build_latest(data: dict, slate: dict, axes: dict, settings: dict, demo: bool = False) -> dict:
    records = data.get("records", [])
    version = data.get("intelligence_index_version")
    major = major_of(version)
    if major not in axes:
        raise BuildError(f"config/axes.json has no entry for index major version {major!r} "
                         f"(version {version!r}); add one before building")
    ax = axes[major]
    if major not in settings["budget_score_by_index_major"]:
        raise BuildError(f"configure a Budget score floor for index major version {major}")
    budget_floor = settings["budget_score_by_index_major"][major]
    tol = settings["tolerance"]
    by_slug = {r.get("slug"): r for r in records}
    by_id = {r["id"]: r for r in records if r.get("id")}
    health = {"not_tracked": [], "unconfirmed": [], "missing": [], "renamed": [], "duplicates": [],
              "candidates": [], "off_scale": [], "unmeasured": []}
    models = []

    for m in slate["models"]:
        variants, confirmed = [], []
        for i, (slug, rid) in enumerate(m.get("slugs", {}).items()):
            # The pin as written wins; its id finds the variant again if AA changed the slug.
            rec = by_slug.get(slug) or by_id.get(rid)
            if rec is None:
                health["missing"].append({"model": m["display_name"], "key": m["key"], "slug": slug})
                continue
            variants.append(make_variant(rec, "ok", i, settings))
            confirmed.append(rec)
            if rec.get("slug") != slug:
                health["renamed"].append({"model": m["display_name"], "key": m["key"], "old": slug,
                                          "new": rec.get("slug"), "id": rec.get("id")})
        for r in records:
            if aa.matches(r.get("name"), m["aa_name"]) and not any(r is c for c in confirmed):
                variants.append(make_variant(r, "unconfirmed", None, settings))
                health["unconfirmed"].append({"name": r.get("name"), "slug": r.get("slug"), "id": r.get("id"),
                                              "key": m["key"]})
        if not variants:
            health["not_tracked"].append(m["display_name"])
            continue

        # One variant per effort: pinned before unconfirmed, no note before note, pin order.
        by_effort: dict = {}
        for v in sorted(variants, key=lambda v: (v["status"] != "ok", v["note"] is not None,
                                                 v["_pin"] if v["_pin"] is not None else 999)):
            if v["effort"] in by_effort:
                health["duplicates"].append({"model": m["display_name"], "kept": by_effort[v["effort"]]["slug"],
                                             "dropped": v["slug"]})
                if v["status"] == "unconfirmed":
                    health["unconfirmed"] = [u for u in health["unconfirmed"] if u["slug"] != v["slug"]]
            else:
                by_effort[v["effort"]] = v
        variants = sorted(by_effort.values(), key=lambda v: aa.effort_rank(v["effort"], settings))

        gaps: dict = {}
        for v in variants:
            for k in aa.MEASURES:
                val = v[k]
                if val is None:
                    gaps.setdefault(k, []).append(v["effort"])
                elif val < ax[k]["min"] or val > ax[k]["max"]:
                    v["clamped"].append(k)
                    health["off_scale"].append(
                        f"{m['display_name']} {v['effort']}: {LABEL[k]} {val:g} off scale "
                        f"({ax[k]['min']}–{ax[k]['max']} in config/axes.json)")
            del v["_pin"]
        if gaps:
            health["unmeasured"].append({"model": m["display_name"], "of": len(variants), "gaps": gaps})
        # The model's launch: the earliest release date among its confirmed variants.
        release = min((v["_release"] for v in variants if v["status"] != "unconfirmed" and v["_release"]), default=None)
        for v in variants:
            del v["_release"]
        distinct_efforts = m.get("keep_distinct_efforts", [])
        merge_close([v for v in variants if v["effort"] not in distinct_efforts], tol)
        models.append({
            "key": m["key"], "display_name": m["display_name"], "subscription": m["subscription"],
            "tier_role": m["tier_role"], "release_date": release,
            "superseded_by": None, "keep_distinct_efforts": distinct_efforts, "variants": variants,
        })

    supersede(models, tol)

    mark_beaten(models, tol)
    health["candidates"] = find_candidates(records, slate, settings)

    return {
        "schema": 1,
        "demo": demo,
        "data_date": (data.get("fetched_at") or "")[:10],
        "fetched_at": data.get("fetched_at"),
        "index_version": version,
        "axes": ax,
        "settings": {k: settings[k] for k in ("effort_order", "default_effort", "tolerance", "value_points_below_top",
                                              "stale_hours")},
        "budget_score_floor": budget_floor,
        "models": models,
        "health": health,
    }


def find_candidates(records: list, slate: dict, settings: dict) -> list:
    """New models from tracked creators released after the newest slate model from that creator."""
    creators = set(settings.get("tracked_creators", []))
    bases = [m["aa_name"] for m in slate["models"]]
    ignored = slate.get("ignored", [])
    pins = aa.pins_of(slate)
    newest: dict = {}
    for r in records:
        if aa.matches_any(r.get("name"), bases) or aa.is_pinned(r, pins):
            c, rd = aa.creator_of(r), r.get("release_date")
            if c and isinstance(rd, str) and rd > newest.get(c, ""):
                newest[c] = rd
    out: dict = {}
    for r in records:
        c, rd, name = aa.creator_of(r), r.get("release_date"), r.get("name") or ""
        if c not in creators or aa.matches_any(name, bases) or aa.is_pinned(r, pins) \
                or aa.matches_any(name, ignored):
            continue
        if not isinstance(rd, str) or rd <= newest.get(c, ""):
            continue
        base = aa.parse_name(name, settings)[0]
        entry = out.setdefault(base, {"name": base, "creator": c, "release_date": rd,
                                      "suggested_name": base, "slugs": []})
        entry["slugs"].append(r.get("slug"))
    return sorted(out.values(), key=lambda e: e["release_date"], reverse=True)


def add_picks(latest: dict) -> None:
    """Add plan_picks: each plan's picks with no limits set, computed by site/logic.js."""
    try:
        out = subprocess.run(["node", str(aa.ROOT / "scripts" / "plan_picks.js")], input=json.dumps(latest),
                             capture_output=True, text=True, encoding="utf-8", timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise BuildError(f"could not run Node for the quick picks: {e}") from None
    if out.returncode:
        raise BuildError(f"scripts/plan_picks.js failed: {out.stderr.strip()}")
    latest["plan_picks"] = json.loads(out.stdout)


def validate(latest: dict) -> None:
    """Stop the deploy when the data looks wrong, so the previous page stays up."""
    if not latest["models"]:
        raise BuildError("no slate model has any data")
    variants = [v for m in latest["models"] for v in m["variants"]]
    for k in aa.MEASURES:
        if all(v[k] is None for v in variants):
            raise BuildError(f"no variant has a value for {LABEL[k]}; has AA moved {aa.FIELDS[k]}?")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--demo", action="store_true", help="build from tests/fixtures (synthetic data)")
    args = ap.parse_args(argv)

    slate, axes, settings = aa.load_config()
    if args.demo:
        fx = aa.ROOT / "tests" / "fixtures"
        slate, data = aa.read_json(fx / "slate.json"), aa.read_json(fx / "latest.json")
        # Synthetic data; show it as just fetched so the badge reads normally.
        data["fetched_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    else:
        data = aa.read_json(aa.LATEST_PATH)
    try:
        if data is None:
            raise BuildError("data/latest.json is missing; run scripts/fetch.py first")
        latest = build_latest(data, slate, axes, settings, demo=args.demo)
        validate(latest)
        add_picks(latest)
    except BuildError as e:
        print(f"::error::{e}")
        return 1
    aa.write_json(aa.SITE_DATA_DIR / "latest.json", latest)
    print(f"Built {len(latest['models'])} models, {sum(len(m['variants']) for m in latest['models'])} variants; health: "
          + ", ".join(f"{k}={len(v)}" for k, v in latest["health"].items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
