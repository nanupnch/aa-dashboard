"""Download the AA model list and save the trimmed result to data/latest.json, replacing the previous one.

No history is kept: data/ is git-ignored, and CI starts from an empty checkout on every run.

Usage: AA_API_KEY=... python scripts/fetch.py
"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import aa


def run(out: Path, config_dir: Path, key: str | None, now: datetime | None = None, fetcher=aa.fetch_all) -> int:
    slate, _axes, settings = aa.load_config(config_dir)
    now = now or datetime.now(timezone.utc)
    if not key:
        print("::error::AA_API_KEY is not set")
        return 1
    try:
        records, meta, rate = fetcher(key)
    except aa.ApiError as e:
        print(f"::error::{e}" + (f" (Retry-After: {e.retry_after})" if e.retry_after else ""))
        return 1

    kept = aa.trim(records, slate, settings, now.date())
    aa.write_json(out, {
        "fetched_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "intelligence_index_version": meta.get("intelligence_index_version"),
        "records": kept,
    })
    print(f"Fetched {len(records)} records, kept {len(kept)}. Rate limit: {rate}")
    return 0


if __name__ == "__main__":
    sys.exit(run(aa.LATEST_PATH, aa.CONFIG_DIR, os.environ.get("AA_API_KEY")))
