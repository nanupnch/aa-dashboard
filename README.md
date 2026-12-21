# AI Model Lineup

A one-page dashboard comparing the models in ChatGPT Plus, Claude Pro and Google AI Pro on three measures: intelligence, cost per task, and wait before answer. It covers every effort level, uses [Artificial Analysis](https://artificialanalysis.ai/) (AA) data, and refreshes every 12 hours. Hosting and scheduling are free (GitHub Pages and GitHub Actions).

The reasons behind the rules are in [docs/DESIGN.md](docs/DESIGN.md).

## Data use

Only the latest data is kept. Each run fetches it, builds the page and deploys it; nothing from AA is committed, and `data/` is git-ignored. The deployed page does include the values it shows, in `data/latest.json`.

AA requires attribution, which the page footer provides. Its [Data Platform Terms](https://artificialanalysiscdn.com/legal/ProDataPlatformTerms.pdf) also restrict making raw data available to others (section 2.4) and public model-comparison products (section 2.5). Read them before sharing the site.

## Setup

1. Get a free API key at [Artificial Analysis](https://artificialanalysis.ai/api-key-management-redirect).
2. Push this folder to a GitHub repository. Under **Settings → Secrets and variables → Actions**, add `AA_API_KEY`. Under **Settings → Pages**, set **Source** to "GitHub Actions".
3. Run **Actions → refresh → Run workflow**. The site address appears in the run summary.

## Day to day

- **Refreshes** are scheduled at 00:43 and 12:43 UTC. GitHub often starts scheduled runs hours late or skips one, so trust the badge, not the schedule. A push to `main` or a manual run also fetches fresh data. A run uses about 5 of the 100 daily API calls.
- **The badge** turns amber when the data is over 30 hours old (two runs missed) and red over 54 hours (four missed).
- **Needs attention** on the page lists anything you should act on, with the exact line to paste: new models, new or renamed variants, missing variants, and values outside the axis range.
- **Budget** defaults to a score of at least 40 (`budget_score_by_index_major` in `config/settings.json`). **Score ≥** and **Wait ≤** on the page apply to every quick pick and to the lineup.
- **Plan tabs** switch the whole page. Setting a limit turns on **Auto** (each model at its cheapest effort that meets the limits); pick an effort to see that effort instead, with the limits still on.

## Adding or replacing a model

Add an entry to `models` in `config/slate.json` with `"slugs": {}`, then pin its variants:

```bash
AA_API_KEY=your-key python3 scripts/discover.py --write
```

Without a key on your machine, push the entry with empty `slugs`. The page then lists each variant under **Needs attention** with the line to paste.

## Other readers

The First Intelligence app reads the deployed `data/latest.json`. It relies on `schema` 1, `data_date`, `settings.tolerance`, `models` and `plan_picks`; a test covers them.

## Development

Python 3.12 and Node (the build runs it too), with nothing to install:

```bash
python3 -m unittest discover -s tests     # data pipeline
node --test tests/*.test.js               # pick and filter rules
python3 scripts/build.py --demo           # synthetic data -> site/data
python3 -m http.server -d site 8765
```

With a key, `python3 scripts/fetch.py && python3 scripts/build.py` builds from live data. All test fixtures are synthetic; `python3 tests/fixtures/make_fixtures.py` regenerates them.
