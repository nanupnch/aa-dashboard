'use strict';
// latest.json on stdin -> [{ plan, picks: [{ slug, picks: [{ id, label }] }] }] on stdout. Run by build.py.
const Logic = require('../site/logic.js');

const d = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const none = { minScore: null, maxTime: null };
const plans = [...new Set(d.models.map((m) => m.subscription))];
process.stdout.write(JSON.stringify(plans.map((plan) => ({
  plan,
  picks: Logic.quickPicks(d.models.filter((m) => m.subscription === plan), none, d.budget_score_floor, d.settings)
    .map((e) => ({ slug: e.variant.slug, picks: e.picks.map(({ id, label }) => ({ id, label })) })),
}))));
