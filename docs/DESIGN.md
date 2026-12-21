# AI Model Dashboard — Project Design (v2)

Nov 12, 2026 · supersedes the v1 design doc · checked against the code Dec 11, 2026

## 1. Purpose

**The decision this serves:** "For this task, which model and effort should I use without wasting my subscription allowance?"

Everything on the page exists to answer that question, for the models (§2) unlocked by ChatGPT Plus, Claude Pro and Google AI Pro. Data comes from the Artificial Analysis (AA) free API. The page is a static site on GitHub Pages, refreshed by a GitHub Actions job every 6 hours. It costs nothing.

### Design principles

1. **Decision first.** A feature earns its place only if it changes which model you pick.
2. **Start simple and grow** (Gall's law). Ship the smallest dashboard that works, then extend it.
3. **Honest measurement.** Differences smaller than the noise are shown as ties. Missing values are never shown as zero. Stand-in measures are labelled as stand-ins.
4. **Evidence before code.** Every API field is checked against a real response (step 0) before anything depends on it.

### Changes from v1, and why

| v1 | v2 | Reason |
| --- | --- | --- |
| 4 lanes, including output size | 3 lanes: Smarter, Cheaper, Faster | Output size mostly repeats cost (for allowance) and time (for waiting). It needs a US$417/mo key and would sit empty. |
| Free now, Pro later | Free key only | Removes two open questions and a code path |
| Rows sorted globally | One flat list in tier order (Largest → Small); each model is marked by plan colour × tier shape (◆ ● ■ ▲); sorting ranks across all models | No group headers to read. Colour and shape together identify every model in both the lineup and the chart, without text labels. Dominance (hollow dots) stays within one plan, because allowances are metered per provider. |
| Pareto marking in the trade-off chart only | Dominated variants are hollow dots in the Lineup | Shows "never worth picking" without reading across lanes |
| Snapshot every check | Check every 6 hours and snapshot only when a displayed value changes | Daily snapshots would be near-duplicates. Speed is already a 5-day average. |
| History line chart | Change log (line chart deferred) | Index scores for a fixed variant are flat, so lines would carry no information. The question you actually check for is "what's new?" |
| Axes fitted to each day's data | Fixed axis ranges per index major version | Dots must not move unless the data moved. |
| Exact ranking | Ties within a noise tolerance | A gap of 1–2 index points is within sampling error. |
| Drift checks on prefixes only | Also detects new models from the three providers | The most common churn is a new model, not a new effort level. |
| `site/data` committed | `site/data` built in CI and not committed | Derived data; the snapshots are the source of truth |

## 2. Scope

**In scope:** the language models in the table below (Gemini 3.5 Flash-Lite was dropped Nov 12; GPT-6.2 Astra was dropped Dec 12, replaced by GPT-6.3 Astra; Claude Opus 5.5 and Sonnet 5.5 were replaced by 5.6, and Gemini 4 Argon and Hydrogen were dropped, Dec 21: AI Pro now offers only Helium and Neon), every effort variant AA lists, and three measures: intelligence, cost per task, and time.

| Subscription | Model | Tier |
| --- | --- | --- |
| ChatGPT Plus | GPT-6.3 Astra | Largest (added Dec 11; AA had not measured its wait yet; Persistent mode pinned as its own effort) |
| ChatGPT Plus | GPT-6.2 Sol | Flagship |
| ChatGPT Plus | GPT-6.1 Terra | Mid |
| ChatGPT Plus | GPT-6 Luna | Small |
| Claude Pro | Claude Opus 5.6 | Flagship (added Dec 21; AA had not measured its wait yet) |
| Claude Pro | Claude Sonnet 5.6 | Mid (added Dec 21; AA had not measured its wait yet) |
| Claude Pro | Claude Haiku 5.5 | Small |
| Google AI Pro | Gemini 4 Neon | Largest (added Nov 18) |
| Google AI Pro | Gemini Helium | Small (added Dec 18: budget model; AA names it without the "4", efforts Minimal–Xhigh) |

**Quick picks per plan** (added Nov 12): tabs above Quick picks switch between Overall and each plan (ChatGPT Plus, Claude Pro, Google AI Pro). Each plan's picks are computed only from that plan's models (`plan_picks` in `latest.json`), because allowances are per plan. The chosen tab is remembered per browser.

**Out of scope:** non-text models; measuring your own usage or limits; privacy (the site and repository are public); output size; the Pro key.

**Assumption:** every effort level AA lists for a model is available to you in its app.

## 3. Measures

| Lane | Meaning | AA field (free key) | Better | Scale |
| --- | --- | --- | --- | --- |
| **Smarter** | Intelligence Index, 0–100 | `evaluations.artificial_analysis_intelligence_index` | higher | linear, fixed range |
| **Cheaper** | Cost per task, US$ | `artificial_analysis_intelligence_index_cost.cost_per_task.total_cost` | lower | log, fixed range |
| **Faster** | Wait before answer, s (stand-in for time per task) | `performance_v3.mean_time_to_first_answer_token_seconds` | lower | log, fixed range |

Every lane runs better toward the right. The "Faster" lane header reads "Faster (wait before answer)" so the stand-in is never mistaken for time per task.

**Detail view only:** the six capability indexes and token prices (input and output, per million tokens).

**Noise tolerances**, stored in `config/settings.json` and used for ties, dominance and the change log:

| Measure | Tie / "no change" tolerance | Reasoning |
| --- | --- | --- |
| Intelligence | ±2 points | Sampling error of the composite index, roughly √(p(1−p)/n), averaged over the component benchmarks |
| Cost per task | ±10% | Price and token-count rounding |
| Wait before answer | ±20% | Day-to-day load variation on top of the 5-day average |

All field paths were checked against the real step-0 response (§10). `tests/test_real.py` keeps checking them against `tests/fixtures/real_sample.json`. One known gap: GPT-6.3 Astra had no wait measured on Dec 11.

## 4. Architecture

```
GitHub Actions (every 6 h)                            GitHub Pages
┌──────────────────────────────────────────────┐     ┌─────────────────────┐
│ fetch.py ──► data/snapshots/DATE.json        │     │ index.html          │
│   │          (only when changed)             │     │ app.js  style.css   │
│   └────────► data/last_checked.json (always) │     │ data/latest.json ◄──┼─ loaded on open
│ build.py ──► site/data/latest.json           │──►  │ data/changes.json   │
│              site/data/changes.json          │     └─────────────────────┘
│ git commit data/ → deploy site/              │
└──────────────────────────────────────────────┘
        ▲ AA_API_KEY (repo secret)
        │
 artificialanalysis.ai/api/v2/language/models/free
```

The key exists only as a repository secret, and the browser loads only pre-built JSON. Dependencies: the Python 3.12 standard library, plus vanilla HTML, CSS, JS and inline SVG. Nothing needs installing.

### Repository layout

```
aa-dashboard/
  .github/workflows/six-hour-refresh.yml
  config/
    slate.json          models, pinned slugs, ignored models, notes
    axes.json           fixed axis ranges per index major version
    settings.json       tolerances, tracked creators, effort order
  data/
    snapshots/2026-11-12.json   written only when a displayed value changes
    last_checked.json           written every successful run (keeps the repo active)
  scripts/
    aa.py               shared: HTTP with retries, pagination, record trimming
    fetch.py            API → snapshot
    build.py            snapshots + config → site/data/*.json
    discover.py         step-0 check; prints matching rows for each slate model
  tests/
    fixtures/make_fixtures.py       generates the synthetic fixtures (own slate; invented numbers)
    fixtures/sample_response.json   synthetic API response (with slate.json, snapshots/)
    fixtures/real_sample.json       trimmed real AA response
    test_parse.py  test_fetch.py  test_build.py  test_real.py  test_fixtures.py
  site/
    index.html  app.js  style.css
    data/       (generated in CI, git-ignored)
  docs/DESIGN.md
```

## 5. Configuration

### `config/slate.json`

```json
{
  "models": [
    {
      "key": "claude-opus-5-5",
      "display_name": "Claude Opus 5.5",
      "subscription": "Claude Pro",
      "tier_role": "Flagship",
      "aa_name": "Claude Opus 5.5",
      "slugs": ["claude-opus-5-5-max", "claude-opus-5-5-high"],
      "my_notes": ""
    }
  ]
}
```

- **Pinned `slugs` are authoritative** for what is displayed. `aa_name` is used only for drift detection.
- **Pin by slug, track by `id`.** AA recommends its record `id` as the stable identifier, because slugs and names can change. Snapshots keep `id`, and `build.py` gives each pinned slug the id it last had in the snapshots. A pinned slug that is absent today is looked up by that id. If found, it is shown with today's values and listed in health as renamed. History, change events and the trim all use the id, so a rename is never reported as a removal plus an addition. Snapshots from before ids were kept get the id their slug had later (`aa.backfill_ids`). A slug never seen with an id falls back to slug-only matching.
- A row matches when its name equals `aa_name` or starts with `aa_name (`, so "GPT-6 Sol" cannot match "GPT-6.1 Sol (High)". The step-0 spike showed AA lists some single-setting models with no bracket ("Gemini 3.5 Flash-Lite"); those get effort `default`.

### `config/axes.json`

```json
{
  "5": {
    "intelligence": { "min": 5, "max": 70 },
    "cost":         { "min": 0.003, "max": 30 },
    "time":         { "min": 1, "max": 900 }
  }
}
```

Ranges are keyed by index **major** version. They are set once from step-0 data, with headroom. A value outside its range is drawn at the edge with a ▸ marker and raises a health warning. A new major version with no entry stops the build with a clear message.

### `config/settings.json`

```json
{
  "effort_order": ["non-reasoning", "minimal", "low", "medium", "high", "xhigh", "max"],
  "effort_aliases": { "x-high": "xhigh", "extra high": "xhigh", "extra-high": "xhigh", "med": "medium", "maximum": "max" },
  "tolerance": { "intelligence_abs": 2, "cost_rel": 0.10, "time_rel": 0.20 },
  "budget_score_by_index_major": { "5": 40 },
  "tracked_creators": ["OpenAI", "Anthropic", "Google"],
  "candidate_window_days": 120,
  "changes_window_days": 7,
  "stale_hours": { "amber": 9, "red": 24 },
  "min_hours_between_checks": 2,
  "timezone": "America/Los_Angeles"
}
```

## 6. Data pipeline

### 6.1 `fetch.py`

1. If `last_checked.json` shows a check less than `min_hours_between_checks` (2) hours ago and `--force` is not set, write `skip=true` to `$GITHUB_OUTPUT` and exit 0. This keeps code pushes right after a scheduled run from spending API calls. (Until Nov 18 the guard was once per Pacific day.) Snapshots are still named by Pacific date, so a second change on the same day overwrites that day's file.
2. Request every page of `/api/v2/language/models/free` with header `x-api-key`.
   - Retry 5xx responses and timeouts 3 times (waits of 2 s, 8 s and 32 s).
   - Exit 1 on 401.
   - Exit 1 on 429, logging `Retry-After`.
3. If any page fails, discard the whole run.
4. **Trim:** keep only records whose name matches a slate `aa_name`, whose slug or id is pinned, or whose creator is in `tracked_creators` and which were released within the last `candidate_window_days` (needed to detect new models). From each, keep only the fields listed in §3 plus `id`, `name`, `slug`, `release_date`, `model_creator`, the capability indexes and the prices. This minimises how much of AA's data is republished.
5. Compute a **display fingerprint**: a SHA-256 hash of each tracked record's id, slug, name and displayed values, rounded to display precision, plus the index version. Compare it with the latest snapshot's fingerprint. If they differ, write `data/snapshots/<date>.json`.
6. Always write `data/last_checked.json` with `checked_at`, `tier`, `index_version`, `fingerprint`, `snapshot_written` and the rate-limit headers.

**Snapshot schema**

```json
{
  "schema": 1,
  "fetched_at": "2026-11-12T19:43:10Z",
  "tier": "free",
  "intelligence_index_version": "5.0.1",
  "fingerprint": "sha256:…",
  "records": [ { "id": "...", "slug": "...", "name": "...", "...": "trimmed fields" } ]
}
```

### 6.2 `build.py`

Input: every snapshot, `last_checked.json` and the three config files. Output: `site/data/latest.json` and `site/data/changes.json`.

**Variant parsing.** Split `name` at the first ` (`. The left part is the model name. The text in brackets, split on `,`, gives the effort label (first part, lowercased) and an optional note (the rest). A label not in `effort_order` keeps its text and sorts last.

**Duplicate efforts.** If two pinned slugs parse to the same effort (for example "(Max)" and "(Max, Default Fallback)"), keep the one without a note. Otherwise keep the first in `slugs` order. The other is listed in health.

**Drift detection** (results go to `health`):

| Check | Rule | Shown as |
| --- | --- | --- |
| Unconfirmed variant | Prefix matches but neither the slug nor its id is pinned | Grey dot, plus a health line with the slug to paste in |
| Renamed variant | Pinned slug absent, but its id is in the latest snapshot under a new slug | Shown normally, plus a health line with the replacement slug |
| Missing variant | Pinned slug and its id both absent from the latest snapshot | Last known values, labelled "as of <date>" |
| Candidate new model | Creator tracked, release date later than the newest slate model from that creator, matches no `aa_name` | Health line: "New from Anthropic: Claude X (2026-12-01) — add to slate?" |
| Out-of-range value | Outside the `axes.json` range | ▸ edge marker plus a health line |
| Missing field | An expected field is absent or null | "not measured" plus a health line |

**Dominance.** Compared within one subscription only, because allowances don't convert between providers. Variant A dominates variant B when:

- A is no worse than B on all three measures (higher intelligence; lower cost; lower time), **and**
- A is better than B by more than the tolerance on at least one measure.

A measure missing on either side counts as "no worse" for neither variant, so the pair can't dominate each other. Dominated variants get `"dominated_by": "<slug>"`.

**Merging close variants.** Within one model, two efforts whose intelligence scores are within the tolerance (±2 points) count as the same result, so only the cheaper one is shown. Variants are visited cheapest first. Each one either becomes a kept representative, or is merged into the cheapest kept variant whose score is within tolerance (`merged_into` on the folded variant, `merged` on the one kept). Selecting a merged effort shows the cheaper one, tagged with its effort. Merged variants don't take part in dominance and appear greyed in the detail table. Variants with no score or no cost are never merged. On the first real data this folded Astra XHigh into High, Opus and Haiku Max into XHigh, Flash High into Medium, and Terra and Luna "No reasoning" into Low.

**Superseded models** (added Dec 10). A model is superseded when, for every one of its efforts, a model released later on the same plan has a current effort that scores at least as high (within ±2 points) and costs clearly less (beyond the 10% tolerance). The model's release date is the earliest `release_date` among its confirmed variants. The result goes on the model as `superseded_by`: the newer models' names, plus, for each effort, the cheapest covering effort and the cost ratio.

- **Why age isn't the test.** Every model is measured on the same index, so an older model's score isn't stale. Age matters only through what the newer model offers. A newer model that covers the old one's whole score range for clearly less has replaced it.
- **Why wait is not compared.** Wait is the stand-in measure, and the decision this page serves is about allowance. If any newer model's effort waited longer, letting wait count would keep alive a model that costs several times more at every score.
- **When a model is kept.** A model is kept when any of its efforts has no score or cost, when it has no release date, or when the only covering effort is stale.
- **How the page treats it.**
  - Superseded models never win Quick picks and are never suggested by the Score or Wait thresholds.
  - They never mark another variant beaten.
  - They are hidden from the Lineup and the trade-off chart until the "beaten" chip is on. Then they appear with hollow dots and a "superseded" tag.
  - The detail panel explains which model replaced them.
- **First real result (Dec 4 data).** Only Gemini 4 Argon (released Sep 30) qualifies. Gemini 4 Hydrogen High (released Nov 12) scores as high as Argon Medium for 4.6× less and Argon High for 3.8× less. Argon Medium had been Google's Fast+smart pick on 18 of 23 days, because Fast+smart ignores cost. A replay over every snapshot flagged no other model.

**Ranking with ties.** When sorting by a lane, values within the tolerance of the value ranked just above share its rank. Ties are broken alphabetically and drawn with an "≈" before the rank.

**Change log.** Compare consecutive snapshots and emit events:

| Event | Trigger |
| --- | --- |
| `variant_added` / `variant_removed` | A variant's id (slug for records without one) appears or disappears (tracked or candidate) |
| `index_version` | Version changes. The API sends major.minor as a number (`5`, `5.1`). Score and cost-per-task changes are not reported that day, because both are defined by the index (cost per task is the cost of running its tests); wait changes still are. A new major starts a new history segment. A minor bump keeps the axes, Budget floor and history of its major, and the page labels it a methodology update |
| `measure_changed` | A displayed value moves beyond its tolerance |

`changes.json` keeps only the events from the last `changes_window_days` (7) days, counted back from the Pacific date of the last check (`last_checked.date`), so the window keeps moving on days the data doesn't change. Each event has date, model, effort, measure, old and new values. Older events are dropped at build time; the snapshots stay, so a longer window is a one-line settings change.

### 6.3 `latest.json` schema (what the page reads)

```json
{
  "schema": 1,
  "data_date": "2026-11-12",
  "last_checked": "2026-11-12T19:43:10Z",
  "index_version": "5.0.1",
  "tier": "free",
  "axes": { "intelligence": {...}, "cost": {...}, "time": {...} },
  "models": [
    {
      "key": "claude-opus-5-5",
      "display_name": "Claude Opus 5.5",
      "subscription": "Claude Pro",
      "tier_role": "Flagship",
      "notes": "",
      "release_date": "2026-09-22",
      "superseded_by": null,
      "variants": [
        {
          "slug": "claude-opus-5-5-max", "effort": "max", "note": null,
          "intelligence": 58, "cost": 1.84, "time": 41.2,
          "dominated_by": null, "status": "ok",
          "as_of": "2026-11-12",
          "capabilities": { "...": 0 }, "prices": { "input": 0, "output": 0 }
        }
      ]
    }
  ],
  "health": { "unconfirmed": [], "missing": [], "candidates": [], "warnings": [] }
}
```

`status` is one of `ok`, `unconfirmed`, `stale` or `missing_field`.

## 7. The page

### 7.1 Layout (top to bottom, one scrolling page)

```
┌ AI Models · data 12 Nov · index v5.0.1 · [● fresh] ─────────────────────┐
│ Effort: [Low] [Med] [High] [XHigh] [Max]      Group: [By plan ✓]         │
├──────────────────────┬──────────────┬──────────────┬─────────────────────┤
│                      │  Smarter →   │  Cheaper →   │ Faster → (wait)     │
├ Claude Pro ──────────┼──────────────┼──────────────┼─────────────────────┤
│ Opus 5.5  Flagship   │   ·──·──● 58 │ ●──·──·  $1.8│ ●──·──·   41 s      │
│ Sonnet 5.5  Mid      │  ·──·──● 51  │   ·──● $0.40 │   ·──●  12 s        │
│ Haiku 5.5  Small     │ ·──○ 38      │      ·──●$.05│      ·──● 3 s       │
├ ChatGPT Plus ────────┼──────────────┼──────────────┼─────────────────────┤
│ …                                                                         │
└──────────────────────────────────────────────────────────────────────────┘
  Changes (last 7 days) · Trade-off chart · Data health · Footer
```

This is an early sketch. The built page has no plan groups and no Group toggle: it is one flat list in tier order, with plan colour × tier shape marking each model (§1). Quick picks sit above the Lineup (§7.1a).

- **Row:** model name and tier role. In each lane there is one small dot per effort, joined low → max by a thin line. The selected effort is a large dot with its value printed. **A hollow dot means dominated.** A grey dot means unconfirmed.
- **Beaten variants are hidden by default.** The "○ beaten N" chip in the key toggles them back on, as hollow dots. While they're hidden, a row whose selected effort is beaten shows its closest effort that isn't, tagged with that effort's name. A row with every effort beaten still shows its closest one, dimmed. The chip also hides superseded models (§6.2) entirely. The detail table always lists every variant.
- **Wait threshold:** a second control, "Wait ≤ … s", identical in shape (slider, − / +, number box in seconds, ✕). Both thresholds combine: each row shows its cheapest effort meeting *every* active threshold. Its slider runs from fastest (left) to "any" (right), so both controls read as number lines. Each control's stops are computed independently (the other threshold off) and never shift. Wait stops trigger when *any* model's suggested effort changes (11 on the first real data). The overall-pick rule used for score gave only 3, because cheap small models win regardless of wait. The limit is drawn in the Faster lane and, in the Wait view, as a vertical line on the trade-off chart.
- **Good-enough threshold:** a "Score" control next to the effort buttons: a slider and − / + steppers that move only between **stops** (the scores where the suggested cheapest or fastest model changes, 18 on the first real data instead of ~60 integer steps), a number box for typing any exact value (kept as typed even beyond the available scores, with Esc to clear) and a ✕ reset. Stops are computed in the browser from the loaded data. Per-row picks were considered as the trigger but change at almost every score (34 of 35), so they wouldn't reduce the steps. Off by default. When it's set, each row shows that model's *cheapest* effort scoring at least the threshold, tagged with the effort. Models that never reach it drop to the bottom, dimmed, showing their best effort. Good-enough rows are ordered by cost. The cheapest and fastest qualifying efforts are marked $ and ⚡. When they differ within one model, the fastest badge names its effort and wait. A dashed line marks the threshold in the Smarter lane and across the trade-off chart, where points below it fade and the furthest-right point above it is ringed. Choosing an effort button turns the threshold off. This replaces composite intelligence-per-$ axes: those are dominated by cost's 2,000× range, need ratio-scale scores, and hide a weighting that varies by task. A threshold matches how the choice is actually made (cheapest model that's good enough).
- **Effort selector:** Low to Max (no "None": non-reasoning variants are merged into Low where scores match, and listed in the detail panel). The default is **Max**. If a model lacks the selected effort, the highest effort below it is used and printed with its label ("High").
- **Lane header tap:** expands that lane to full width with finer ticks, hides the other two, and sorts all rows by it (best first, ties marked "≈"). Tapping ✕ brings back all three.
- **Row tap:** opens the detail panel. **Dot tap or hover:** shows effort, exact value and rank.
- **Colour** means subscription only, using Okabe-Ito colours (blue, vermillion, bluish green) that are colour-blind safe. The colour is always paired with the group label.

### 7.1a Quick picks (top of the page)

Cards for the variants that clearly win a common trade-off. They are computed in `build.py` (`quick_picks`) from the data alone, with no hand-picked winners:

| Pick | Rule |
| --- | --- |
| Smartest | Lowest measured cost within two points of the highest current raw score. The card shows the top score and the tie band. |
| Value | Compare score against log cost on the Pareto frontier. The bend must rise more than the score tolerance above the line joining the endpoints. Among meaningful bends within tolerance of the strongest one, choose the cheapest. Compare it with the next higher-scoring frontier effort. |
| Fast+smart | Apply the same rule to wait and choose the fastest tied effort. Compare it with Value, or with the next higher-scoring wait-frontier effort when Value is unavailable or identical. |
| Budget | Lowest benchmark API cost per task at or above the configured score floor. Index v5 defaults to 40. A selected minimum score replaces the default, and an active maximum wait also applies. |

Every confirmed effort in the latest snapshot is eligible, including efforts folded in the default chart. Stale and unconfirmed entries are excluded, and so are superseded models (§6.2). Each winning effort gets one row with its labels, measurements and explanation. A flat frontier or one with fewer than three distinct points yields “no clear trade-off.” Budget reports when no priced effort meets its limits. The Overall tab compares benchmark API dollars per task. Each subscription tab repeats the calculations within that plan.

### 7.2 Below the Lineup

1. **Changes:** the `changes.json` events (last 7 days), newest first. Hidden when nothing changed that week. (Until Nov 30 it showed 30 days with a "show all" button.)
2. **Trade-off chart:** intelligence (up) against cost or time (right, log scale; one tap switches). One dot per variant; each model's dots joined in effort order. Dominated variants are hollow, as in the Lineup. (A per-plan frontier step line was tried in the first build and dropped: with three plans the overlapping staircases hid the dots.) A shaded **golden quadrant** marks variants smarter than the median variant *and* better than the median on the x measure; dashed median lines bound it. Markers use the model's tier shape in its plan colour, with no text labels (hover for the name). A soft grey **Pareto line** joins the variants (across all plans) that no other variant beats on both shown axes.
3. **Data health:**
   - data date and age, last check, index version and tier
   - unconfirmed and missing variants, candidate new models and warnings
   - each item with the exact line to paste into `slate.json`
   - Shown as **Needs attention** (only when something is listed). Each item is a one-line summary that expands to explain what it means and what to do, with ready-to-paste snippets (for a new model: a slate entry pre-filled with its plan, the `discover.py --write` command, and the `ignored` alternative).
4. **Footer:** "Data: Artificial Analysis" with a link, the data date, the index version, and a "How to read this" link to the caveats.

### 7.3 Detail panel

A table with one row per effort and columns for intelligence, cost per task, wait before answer, input and output price, and a dominance note. It also shows the six capability indexes as a small dot strip and your `my_notes`.

### 7.4 Freshness badge

| Badge | Condition |
| --- | --- |
| Green | `last_checked` less than 9 h ago |
| Amber | `last_checked` 9–24 h ago |
| Red | `last_checked` more than 24 h ago, or `latest.json` failed to load |

The badge follows `last_checked`, not `data_date`. Unchanged data still counts as fresh. The thresholds are `stale_hours` in `config/settings.json`. They were 36 h and 72 h while checks ran once a day.

### 7.5 Responsive and accessibility

- **Width ≥ 720 px:** the name column is 200 px and the lanes share the remainder.
- **Below 720 px:** the name moves to its own line, and the three lanes run full width at about 110 px each on a 375 px phone, with 16 px gutters.
- **System / Light / Dark themes:** follows the OS preference by default (`color-scheme: light dark` and `light-dark()`, with `@media (prefers-color-scheme: dark)` fallbacks), with a three-state `System | Light | Dark` control in the header backed by `<meta name="color-scheme">` and `localStorage`; colours are CSS variables on `:root`.
- **Keyboard:** each row is one tab stop with an `aria-label` that summarises the row ("Claude Opus 5.5, max effort: intelligence 58, $1.80 per task, 41 s wait"). Enter opens the detail table with every value. This replaces about 90 per-dot tab stops.
- **Tables:** the detail panel is a real `<table>`; there is no separate all-variants table.
- **No JavaScript:** the page shows a static message linking to `data/latest.json`.

### 7.6 How to read this (caveats shown on the page)

1. Cost per task approximates how fast you use up an allowance, and only within one subscription. It is not your bill.
2. "Wait before answer" is AA's API speed test, run from us-central1. It is useful for ranking models, not for predicting your wait in the app.
3. Speed values are 5-day averages. Single-day moves are noise.
4. Ties (≈) mean the difference is within measurement noise.
5. Index versions are not comparable. A score change at a version change is the test changing, not the model. This holds for minor bumps too (v5 → v5.1 swapped one test), though the scale stays the same.
6. Benchmarks are not your work. Use `my_notes`.

## 8. Workflow (`.github/workflows/six-hour-refresh.yml`)

```yaml
name: six-hour-refresh
on:
  schedule:
    # Every 6 hours. fetch.py skips if the last check was under 2 hours ago.
    - cron: '43 */6 * * *'
  workflow_dispatch:
    inputs:
      force: { type: boolean, default: false, description: 'Re-fetch even if checked in the last 2 hours' }
permissions: { contents: write, pages: write, id-token: write }
concurrency: { group: six-hour-refresh, cancel-in-progress: false }
jobs:
  refresh:
    runs-on: ubuntu-latest
    environment: github-pages
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: '3.12' }
      - id: fetch
        run: python scripts/fetch.py ${{ inputs.force && '--force' || '' }}
        env: { AA_API_KEY: '${{ secrets.AA_API_KEY }}' }
      - if: steps.fetch.outputs.skip != 'true'
        run: python -m unittest discover -s tests && python scripts/build.py
      - if: steps.fetch.outputs.skip != 'true'
        run: |
          git config user.name 'github-actions[bot]'
          git config user.email 'github-actions[bot]@users.noreply.github.com'
          git add data
          git commit -m "data: $(date -u +%F)" || echo 'no changes'
          git pull --rebase && git push
      - if: steps.fetch.outputs.skip != 'true'
        uses: actions/configure-pages@v5
      - if: steps.fetch.outputs.skip != 'true'
        uses: actions/upload-pages-artifact@v3
        with: { path: site }
      - if: steps.fetch.outputs.skip != 'true'
        uses: actions/deploy-pages@v4
```

**As built** (see `.github/workflows/six-hour-refresh.yml`, which supersedes the sketch above): when the last check is recent, the guard skips only the fetch and the data commit. Tests, build and deploy always run, so manual runs and code pushes always reach the site. A `push` to `main` also triggers it; the bot's own data commits use `GITHUB_TOKEN`, so they don't re-trigger it. Action versions: checkout v7, setup-python v7, configure-pages v6, upload-pages-artifact v5, deploy-pages v5. The first deploy showed why: the snapshot committed on day one marked the day as checked, so the original guard skipped the deploy entirely.

**Superseded Nov 18 by a 3-hourly cron and a 2-hour guard, and Dec 3 by the current 6-hourly cron.** Original rationale — **why three UTC crons and no `timezone:` key.** The three times cover both Pacific offsets, so the schedule doesn't depend on GitHub honouring a time-zone setting. Daylight-saving changes need no edits. In any season, the first run lands before 3 pm Pacific and at least one more follows as a safety net. The "already checked today (Pacific)" guard makes the later runs free.

**Deploys within the same job** because commits pushed with `GITHUB_TOKEN` do not trigger other workflows.

**60-day rule:** `last_checked.json` changes on every successful run, so the repository always has a commit within the last day.

### Error handling

| Event | Job | You see |
| --- | --- | --- |
| 401 (bad or missing key) | Fails before writing anything | GitHub email; badge turns amber after 9 h |
| 429 (quota used) | Fails; logs `Retry-After` | Email; the safety-net run retries |
| 5xx or timeout | 3 retries, then fails | Email if all retries fail |
| Partial pagination | Discards the run | Nothing changes |
| Unknown index major version | Build fails with "add axes for v6" | Email; the page keeps the previous deploy |
| Unit test failure | No deploy | Email; the page keeps the previous deploy |
| Run delayed or dropped | Next scheduled run six hours after the missed slot | Badge turns amber after nine hours without a check |

GitHub fires `schedule` triggers on a best-effort basis, and in practice this is the most common event. From Dec 4 to Dec 11, 13 of 31 slots ran, between 23 and 317 minutes late. The cron settings are not the cause: each run started as soon as GitHub created it. Until a fix is chosen, a manual run with **force** ticked is the way to pick up a change at once.

**Security.**

- The key exists only in `secrets.AA_API_KEY` and is never printed.
- There is no `pull_request` trigger.
- The site holds no key.
- Actions are pinned to major versions; pinning to commit SHAs would be safer if you prefer.

## 9. Testing

| Test | Covers |
| --- | --- |
| `test_parse.py` | Name → (model, effort, note); aliases; unknown labels; name collisions (GPT-6 Sol vs GPT-6.1 Sol); bare names; number parsing; pagination shapes and partial failure |
| `test_fetch.py` | Trimming (slate, recent tracked models, dropped fields); fingerprint stable under sub-precision jitter; snapshot only on change; the 2-hour guard; same-day overwrite; Pacific date; API errors write nothing; missing key |
| `test_build.py` | Dominance with tolerances and missing values; merging close variants; Quick picks; supersession (full cover, tolerances, other plans, missing data, picks); duplicate-effort choice; drift checks (unconfirmed, missing, candidate, ignored); out-of-range values; unknown index major; change events beyond tolerance only, version changes, the 7-day window |
| `test_real.py` | The live slate against `real_sample.json`: every pinned slug present, field paths resolve, effort labels known, values within axes, merges and picks on real numbers |
| `test_fixtures.py` | The committed synthetic fixtures equal what `make_fixtures.py` generates |
| Fixtures | Synthetic: `sample_response.json`, `slate.json` and `snapshots/` (invented numbers, generated by `make_fixtures.py` from its own slate). Real: `real_sample.json`, a trimmed AA response. |

The page gets a manual check at 375 px and 1280 px, in light and dark mode, and by keyboard only. `build.py` validates `latest.json` against the schema before writing it.

## 10. Build plan

| Step | Work | Done when |
| --- | --- | --- |
| **0. Spike** (≈30 min) | Get a free key; `curl` both pages; save the JSON locally | Confirmed: all 10 models present; effort labels; every §3 field on the free tier; creator and release-date field names; how many pages. Whether GitHub honours `timezone:` is confirmed on the first scheduled run. |
| 1. Repo | Public repo; `AA_API_KEY` secret; Pages source set to "GitHub Actions" | Secret set |
| 2. Slate | `discover.py`; pin slugs; set `axes.json` from the spike data | `slate.json` has slugs for all 10 models |
| 3. Pipeline | `aa.py`, `fetch.py`, `build.py` and the tests | Tests pass; `latest.json` looks right locally |
| 4. Page | Lineup, effort selector, sorting, freshness badge, health panel, footer | Usable on a phone with local data |
| 5. Live | `six-hour-refresh.yml`; run it manually once | Site is live; next day's scheduled run succeeds |
| 6. Extend | Detail panel, change log, trade-off chart | All §7 views working |
| Later | History line chart, only if the change log shows it would earn its place | — |

## 11. Decisions and remaining checks

- [x] **Time zone:** Pacific (`America/Los_Angeles`, so daylight saving is handled).
- [x] **Public site:** acceptable.
- [x] **Models AA doesn't track:** left off the page. The health panel lists them in one line so their absence is visible.
- [x] **Step-0 outcomes:** every §3 field is on the free tier. Non-reasoning variants got their own `non-reasoning` effort at the front of `effort_order`. `aa.py` handles the pagination shape. Later, on Dec 11, GPT-6.3 Astra's "Persistent" label arrived. It is kept as is and sorts last.

  All field paths live in one table, `FIELDS` in `scripts/aa.py`, so a correction is a one-line change.

## Glossary

| Term | Meaning |
| --- | --- |
| Variant | One model at one effort level; one row in the API |
| Dominated | Another variant from the same subscription is no worse on all three measures and clearly better on at least one |
| Superseded | A model whose every effort is matched in score, for clearly less cost, by a newer model on the same plan |
| Tolerance | The difference below which two values count as equal |
| Fingerprint | Hash of the displayed values; a snapshot is written only when it changes |
| Lane | One of the three measure strips in the Lineup |
| Slug | A variant's readable name in the AA API, pinned in the slate; it can change |
| ID | A variant's stable identifier in the AA API (`id`); used to track it across slug changes |
| Snapshot | A saved copy of the trimmed data, written when it changes |
