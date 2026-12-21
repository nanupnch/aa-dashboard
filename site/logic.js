'use strict';
/* Pick and filter rules, free of DOM access so tests/logic.test.js can run them in Node.
   limits = { minScore, maxTime }; null means no limit. */
(function (root) {
  const isBetter = (key, a, b) => (key === 'intelligence' ? a > b : a < b);
  // Is v equal to `ref` within the noise tolerance?
  function within(key, ref, v, tol) {
    if (key === 'intelligence') return Math.abs(ref - v) <= tol.intelligence_abs;
    return Math.abs(v - ref) / ref <= (key === 'cost' ? tol.cost_rel : tol.time_rel);
  }

  const isCurrent = (v) => v.status === 'ok';
  const limitsOn = (l) => l.minScore != null || l.maxTime != null;
  function qualifies(v, l) {
    if (l.minScore != null && !(v.intelligence != null && v.intelligence >= l.minScore)) return false;
    if (l.maxTime != null && !(v.time != null && v.time <= l.maxTime)) return false;
    return true;
  }
  const byCost = (a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity)
    || (b.intelligence ?? -Infinity) - (a.intelligence ?? -Infinity) || (a.time ?? Infinity) - (b.time ?? Infinity);

  /* ---------- quick picks ---------- */
  // What a pick can choose from: the variants the lineup shows, that meet the limits and have a score and a cost.
  // A folded or beaten variant comes back only when the one that replaced it misses the limits.
  function pickPool(models, l) {
    const all = models.filter((m) => !m.superseded_by).flatMap((m) => m.variants.filter(isCurrent).map((v) => ({ m, v })));
    const ok = new Set(all.filter(({ v }) => qualifies(v, l)).map(({ v }) => v.slug));
    return all.filter(({ v }) => ok.has(v.slug) && v.intelligence != null && v.cost != null
      && !ok.has(v.merged_into) && !ok.has(v.dominated_by?.slug));
  }
  // Costs within the tolerance of the lowest are a tie, and a tie goes to the higher score.
  function cheapest(pool, tol) {
    if (!pool.length) return null;
    const limit = Math.min(...pool.map(({ v }) => v.cost)) * (1 + tol.cost_rel);
    return pool.filter(({ v }) => v.cost <= limit)
      .sort((a, b) => b.v.intelligence - a.v.intelligence || byCost(a.v, b.v))[0];
  }
  // Smartest, Value and Budget are one rule, "cheapest at or above a score", with three different scores.
  // Returns one entry per winning variant: [{ model, variant, picks: [{ id, label, why }] }].
  function quickPicks(models, l, floor, settings) {
    const tol = settings.tolerance, pool = pickPool(models, l);
    if (!pool.length) return [];
    const top = Math.max(...pool.map(({ v }) => v.intelligence));
    const min = l.minScore ?? floor;
    const at = (score) => cheapest(pool.filter(({ v }) => v.intelligence >= score), tol);
    const smart = at(top - tol.intelligence_abs);
    const rules = [
      ['smartest', 'Smartest', smart, (v) => (v.intelligence === top ? 'Highest score' : `${gap(top - v.intelligence)} below the top score, but cheaper`)],
      ['value', 'Value', at(top - settings.value_points_below_top), (v) => against(v, smart.v)],
      ['budget', 'Budget', at(min), () => `Lowest cost for a score of ${min} or more`],
    ];
    const out = new Map();
    for (const [id, label, win, why] of rules) {
      if (!win) continue;
      if (!out.has(win.v.slug)) out.set(win.v.slug, { model: win.m, variant: win.v, picks: [] });
      out.get(win.v.slug).picks.push({ id, label, why: why(win.v) });
    }
    return [...out.values()];
  }
  const gap = (n) => { const x = Number(n.toFixed(1)); return `${x} point${x === 1 ? '' : 's'}`; };
  // "10 points below Smartest for 8% of its cost"
  function against(v, smart) {
    if (v === smart) return '';
    const share = Math.max(1, Math.round(100 * v.cost / smart.cost));
    const d = smart.intelligence - v.intelligence;
    return `${d > 0 ? `${gap(d)} below Smartest` : 'Scores like Smartest'} for ${share}% of its cost`;
  }
  // Models no wait limit can judge, because none of their variants has a measured wait.
  const waitUnknown = (models) => models.filter((m) => !m.superseded_by && !m.variants.some((v) => isCurrent(v) && v.time != null));

  /* ---------- lineup ---------- */
  // The cheapest effort of this model that meets every limit, or the closest one when none does.
  function goodEnough(model, l) {
    const vs = model.variants.filter(isCurrent);
    const ok = vs.filter((v) => qualifies(v, l)).sort(byCost);
    if (ok.length) return { v: ok[0], meets: true };
    const closest = l.minScore != null
      ? vs.filter((v) => v.intelligence != null).sort((a, b) => b.intelligence - a.intelligence)[0]
      : vs.filter((v) => v.time != null).sort((a, b) => a.time - b.time)[0];
    return { v: closest || null, meets: false };
  }
  const candidates = (models) => models.filter((m) => !m.superseded_by).flatMap((m) => m.variants).filter(isCurrent);
  // The two winners can be different efforts of the same model.
  function bestPicks(models, l) {
    const ok = candidates(models).filter((v) => qualifies(v, l));
    return {
      cheap: ok.filter((v) => v.cost != null).sort(byCost)[0],
      fast: ok.filter((v) => v.time != null).sort((a, b) => a.time - b.time || byCost(a, b))[0],
    };
  }
  // Rank rows best first. Values within the tolerance of the best in their group share its rank; comparing with
  // the group's best, not the row above, stops a chain of small steps from becoming one big tie.
  function rankRows(rows, key, tol) {
    const val = (r) => r.v?.[key] ?? null;
    rows.sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null || y == null) return (x == null) - (y == null);
      return x === y ? 0 : isBetter(key, x, y) ? -1 : 1;
    });
    let lead = null;
    rows.forEach((r, i) => {
      r.tie = false;
      r.rank = val(r) == null ? null : i + 1;
      if (r.rank == null) return;
      if (lead && within(key, val(lead), val(r), tol)) { r.rank = lead.rank; r.tie = lead.tie = true; } else lead = r;
    });
    return rows;
  }

  /* ---------- slider stops ---------- */
  // A slider stops only where the suggestion changes. Each slider is computed with the other limit off.
  // Score: where the overall cheapest or fastest pick changes. Wait: where any model's suggested effort changes.
  function stops(models, name) {
    const score = name === 'score';
    const key = score ? 'intelligence' : 'time';
    const values = [...new Set(candidates(models).map((v) => v[key]).filter((x) => x != null))]
      .sort((a, b) => (score ? a - b : b - a)); // loose to strict
    const out = [];
    let prev = null;
    for (const x of values) {
      const l = score ? { minScore: x, maxTime: null } : { minScore: null, maxTime: x };
      let sig;
      if (score) { const b = bestPicks(models, l); sig = `${b.cheap?.slug}|${b.fast?.slug}`; }
      else sig = models.filter((m) => !m.superseded_by).map((m) => { const p = goodEnough(m, l); return p.meets ? p.v.slug : '-'; }).join();
      if (sig !== prev) { out.push(x); prev = sig; }
    }
    return { values, stops: out.sort((a, b) => a - b) };
  }
  // Slider index of limit t. Score: 0 = any, i = stops[i-1]. Wait: i = stops[i], n = any.
  function sliderIndex(name, { values, stops: st }, t) {
    const n = st.length;
    if (name === 'score') {
      if (t == null) return 0;
      const x = values.find((v) => v >= t);
      return x == null ? n : st.filter((s) => s <= x).length;
    }
    if (t == null) return n;
    const x = values.find((v) => v <= t);
    if (x == null) return 0;
    const k = st.findIndex((s) => s >= x);
    return k < 0 ? n - 1 : k;
  }
  function sliderValue(name, { stops: st }, i) {
    const n = st.length;
    if (name === 'score') return i <= 0 ? null : st[Math.min(i, n) - 1];
    return i >= n ? null : st[Math.max(0, i)];
  }

  const api = { isBetter, within, isCurrent, limitsOn, qualifies, byCost, quickPicks, waitUnknown, goodEnough, bestPicks,
    rankRows, stops, sliderIndex, sliderValue };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Logic = api;
}(this));
