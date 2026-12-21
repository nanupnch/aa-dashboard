'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../site/logic.js');

const settings = { tolerance: { intelligence_abs: 2, cost_rel: 0.1, time_rel: 0.2 }, value_points_below_top: 10 };
const tol = settings.tolerance;
const none = { minScore: null, maxTime: null };
const V = (slug, intelligence, cost, time, extra = {}) => ({ slug, effort: slug, status: 'ok', intelligence, cost, time, merged_into: null, dominated_by: null, ...extra });
const M = (key, ...variants) => ({ key, superseded_by: null, variants });
const winners = (models, l = none, floor = 40) => Object.fromEntries(
  L.quickPicks(models, l, floor, settings).flatMap((e) => e.picks.map((p) => [p.id, e.variant.slug])));

test('each pick is the cheapest effort at or above its score', () => {
  const models = [M('a', V('max', 65, 11, 90), V('low', 59, 1.4, 9)), M('b', V('mid', 48, 0.5, 3), V('tiny', 20, 0.01, 1))];
  assert.deepEqual(winners(models), { smartest: 'max', value: 'low', budget: 'mid' });
});

test('a near-tie on cost goes to the higher score', () => {
  const models = [M('a', V('terra', 41, 0.46, 37)), M('b', V('sol', 48, 0.47, 3), V('top', 61, 8, 150))];
  assert.equal(winners(models).budget, 'sol');
});

test('removing a model that did not win never changes a pick', () => {
  const vs = [V('luna', 9, 0.005, 2), V('sol', 48, 0.47, 3), V('high', 51, 0.65, 12), V('astra', 54, 1.2, 3), V('max', 61, 8, 150)];
  const all = winners([M('a', ...vs)]);
  for (const v of vs) {
    if (Object.values(all).includes(v.slug)) continue;
    assert.deepEqual(winners([M('a', ...vs.filter((x) => x !== v))]), all, v.slug);
  }
});

test('one variant can win several picks, in one entry', () => {
  const out = L.quickPicks([M('a', V('only', 50, 1, 5))], none, 40, settings);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].picks.map((p) => p.id), ['smartest', 'value', 'budget']);
});

test('each pick says why in a few words', () => {
  const why = (models) => L.quickPicks(models, none, 40, settings).flatMap((e) => e.picks.map((p) => p.why));
  assert.deepEqual(why([M('a', V('max', 65, 10, 90), V('low', 59, 1.4, 9), V('mid', 48, 0.5, 3))]),
    ['Highest score', '6 points below Smartest for 14% of its cost', 'Lowest cost for a score of 40 or more']);
  assert.deepEqual(why([M('a', V('top', 65, 10, 90), V('near', 64, 5, 9))]).slice(0, 2),
    ['1 point below the top score, but cheaper', '']);
});

test('folded, beaten, superseded, unpinned and unpriced variants never win', () => {
  const models = [
    M('a', V('keep', 50, 2, 5), V('folded', 51, 1, 5, { merged_into: 'keep' }), V('beaten', 50, 1, 5, { dominated_by: { slug: 'keep' } }),
      V('unpinned', 70, 0.1, 1, { status: 'unconfirmed' }), V('unpriced', 70, null, 1)),
    { ...M('old', V('old', 70, 0.1, 1)), superseded_by: { models: ['a'] } },
  ];
  assert.deepEqual(winners(models), { smartest: 'keep', value: 'keep', budget: 'keep' });
});

test('limits apply to every pick', () => {
  const models = [M('a', V('slow', 65, 5, 90), V('quick', 55, 1, 8)), M('b', V('unknown', 70, 1, null))];
  assert.deepEqual(winners(models, { minScore: null, maxTime: 10 }), { smartest: 'quick', value: 'quick', budget: 'quick' });
  assert.deepEqual(winners(models, { minScore: 80, maxTime: null }), {});
  assert.equal(winners(models, { minScore: 60, maxTime: null }).budget, 'unknown');
  assert.deepEqual(L.waitUnknown(models).map((m) => m.key), ['b']);
});

test('a beaten variant returns when the one that beat it misses the limit', () => {
  const models = [M('a', V('winner', 55, 1, 11), V('beaten', 55, 1.5, 9.5, { dominated_by: { slug: 'winner' } }))];
  assert.equal(winners(models, { minScore: null, maxTime: 10 }).smartest, 'beaten');
});

test('budget has no winner when nothing reaches the floor', () => {
  assert.deepEqual(winners([M('a', V('x', 30, 1, 1))]), { smartest: 'x', value: 'x' });
});

test('goodEnough takes the cheapest qualifying effort, else the closest', () => {
  const m = M('a', V('low', 40, 1, 2), V('high', 50, 2, 20));
  assert.deepEqual(L.goodEnough(m, { minScore: 45, maxTime: null }), { v: m.variants[1], meets: true });
  assert.deepEqual(L.goodEnough(m, { minScore: 60, maxTime: null }), { v: m.variants[1], meets: false });
  assert.deepEqual(L.goodEnough(m, { minScore: null, maxTime: 1 }), { v: m.variants[0], meets: false });
});

test('ties are measured from the best of the group, so small steps do not chain', () => {
  const rows = [57, 65, 61, 63, null, 59].map((s) => ({ v: s == null ? null : V(`s${s}`, s, 1, 1) }));
  L.rankRows(rows, 'intelligence', tol);
  assert.deepEqual(rows.map((r) => [r.v?.intelligence, r.rank, r.tie]),
    [[65, 1, true], [63, 1, true], [61, 3, true], [59, 3, true], [57, 5, false], [undefined, null, false]]);
});

test('slider positions and values round-trip, with "any" at the loose end', () => {
  const models = [M('a', V('a1', 30, 0.1, 2), V('a2', 45, 0.5, 10), V('a3', 60, 3, 60)), M('b', V('b1', 50, 0.4, 5))];
  for (const name of ['score', 'time']) {
    const scale = L.stops(models, name);
    const n = scale.stops.length;
    assert.ok(n > 1);
    for (let i = 0; i <= n; i++) assert.equal(L.sliderIndex(name, scale, L.sliderValue(name, scale, i)), i, `${name} ${i}`);
    assert.equal(L.sliderValue(name, scale, name === 'score' ? 0 : n), null);
  }
});
