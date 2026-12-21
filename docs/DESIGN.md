# Design notes

What the dashboard is for, and why its rules are what they are. How it works is in the code; setup is in the [README](../README.md).

## Purpose

**The decision it serves:** "For this task, which model and effort should I use without wasting my subscription allowance?"

1. **Decision first.** A feature earns its place only if it changes which model you pick.
2. **Honest measurement.** Small differences are ties. Missing values are never zero. Stand-ins are labelled as stand-ins.
3. **Latest data only.** No history is stored, so there is no change log, no trend, and no "last known" value for a variant that disappears.

## Measures

| Lane | Meaning | Stand-in for |
| --- | --- | --- |
| Smarter | AA Intelligence Index, 0–100 | How good the answer will be |
| Cheaper | API cost per benchmark task, US$ | Allowance used. Valid only within one plan. |
| Faster | API wait before the first answer token, s | Time you wait in the app |

- **Ties:** ±2 points, ±10% cost, ±20% wait (`tolerance` in `config/settings.json`). These are judgement calls, not computed error bars. Scores arrive as whole numbers, so a shown gap of 2 can really be anything from just over 1 to just under 3.
- **Axes are fixed** per index major version (`config/axes.json`), so dots move only when the data does. A new major version stops the build until it has axes and a Budget score.
- **Index versions aren't comparable.** AA changes tests even in minor versions.

## Rules

One tie rule runs through all of these: a difference within the tolerance counts as equal.

**Folded efforts** (`merge_close`). Within a model, an effort scoring within 2 points of a cheaper one is folded into it. `keep_distinct_efforts` in the slate exempts an effort; Gemini 4 Neon XHigh uses it.

**Beaten** (`mark_beaten`). Another variant on the same plan is clearly better on at least one measure and not clearly worse on any. Never across plans, because allowances don't convert. Counting near-equal as equal allows a cycle (a beats b, b beats c, c beats a), so variants are removed one at a time, lowest score first. At least one always stays.

**Superseded models** (`supersede`). A newer model on the same plan matches the score of every effort for clearly less. Age alone is not the test: an old model's score isn't stale. Wait is ignored, or one slow effort would keep alive a model that costs several times more.

**Quick picks** (`site/logic.js`, also run by the build to publish `plan_picks`). One rule, "the cheapest effort at or above a score", with three scores:

| Pick | Score |
| --- | --- |
| Smartest | within 2 points of the top |
| Value | within 10 points of the top (`value_points_below_top`) |
| Budget | at least 40, or the Score ≥ limit when set |

When costs are within 10%, the higher score wins. Only variants the lineup shows can win, and both limits apply to every pick.

- **Why not a "bend in the curve" rule for Value?** That rule was used until Dec 21, 2026. It measures from the ends of the cost range, so an irrelevant model could change the answer: removing GPT-6 Luna Low (score 9) moved the pick from Claude Opus 5.6 Low to GPT-6.2 Sol Medium. A fixed points-per-cost rate was no steadier. With "within N points of the top", only the top score and the winner matter.
- **Why 10 points?** On Dec 21 data, 8 to 10 gave the same Claude and overall picks. 5 landed on expensive XHigh efforts, and 15 dropped to a score of 48 for ChatGPT.
- **Why no Fast+smart pick?** Waits jitter by 20% or more from day to day. Replayed over 40 days, that pick changed 11 times for Claude and 7 for Google. The Wait ≤ limit answers the same question directly.

**Score and Wait limits.** Each model shows its cheapest effort that meets both. Sliders stop only where a suggestion changes. A model whose wait AA hasn't measured can't be judged by a wait limit, and the page says so.

**Pins** (`config/slate.json`). Each slug is stored with AA's stable id, so a renamed slug is still found. A variant that isn't pinned shows as a grey dot and takes no part in any rule until you confirm it.

## Page

- **The plan tab controls everything.** Costs compare only within one plan, so picks, lineup, slider stops and chart all show one plan. "All" is for looking, not choosing.
- **The best line is drawn only within a plan,** for the same reason. The gold "smarter and cheaper than the median" area is gone: it compared plans and moved whenever a model was added.
- **Effort and limits are separate.** Setting the first limit turns on Auto; choosing an effort keeps the limits and dims the models that miss them.
- **The chart is drawn at its real pixel width,** so labels don't shrink on a phone.
- **Colours are defined once** with `light-dark()`. Browsers from before mid-2024 aren't supported.

## Refresh

`.github/workflows/refresh.yml` tests, fetches, builds and deploys in one run. If any step fails, the previous page stays up.

- **Every 12 hours.** GitHub delivered about half of the scheduled runs between Dec 11 and 21, 2026, usually late. The badge allows for that: amber means two runs in a row are missing, red means four.
- **Nothing is committed,** so a separate job adds a small dated commit when the last one is over 30 days old. GitHub disables schedules in public repositories after 60 days without activity.
- **Field check.** The build stops if no variant has a value for a measure, which is what a moved API field looks like.
