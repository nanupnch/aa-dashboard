'use strict';
/* AI Model Lineup — reads data/latest.json and draws everything with inline SVG. The rules are in logic.js. */

const SUBS = { 'ChatGPT Plus': 'chatgpt', 'Claude Pro': 'claude', 'Google AI Pro': 'google' };
const PLAN_KEY = 'aa-dashboard:picks-plan';
const THEME_KEY = 'aa-dashboard:theme';
const LANES = [
  { key: 'intelligence', title: 'Smarter', tip: 'Intelligence Index' },
  { key: 'cost', title: 'Cheaper', tip: 'Cost per task (log scale)' },
  { key: 'time', title: 'Faster', tip: 'Wait before answer (log scale)' },
];
const MEASURE = { intelligence: 'Intelligence', cost: 'Cost/task', time: 'Wait' };
const X0 = 0.06, X1 = 0.94; // lane padding so edge dots stay inside

const state = { theme: 'system', plan: null, data: null, effort: null, effortPicked: false, auto: false, sortBy: null, tradeX: 'cost', showBeaten: false, focus: null, minScore: null, maxTime: null };

const $ = (s, el = document) => el.querySelector(s);
// Replace an element's contents without losing keyboard focus: the control with the same data-* gets it back.
function setHtml(el, html) {
  const was = el.contains(document.activeElement) ? document.activeElement : null;
  el.innerHTML = html;
  if (!was || el.contains(was)) return;
  const key = ['effort', 'plan', 'focus', 'open', 'pick'].find((k) => k in was.dataset);
  if (key) el.querySelector(`[data-${key}="${CSS.escape(was.dataset[key])}"]`)?.focus({ preventScroll: true });
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const subKey = (sub) => SUBS[sub] || 'other';
const EFFORT_LABELS = { xhigh: 'XHigh', 'non-reasoning': 'None', default: 'Default' };
const effLabel = (e) => esc(EFFORT_LABELS[e] || (e ? e[0].toUpperCase() + e.slice(1) : '?')); // safe as HTML

/* ---------- formatting ---------- */
function money(v) {
  if (v === 0) return '$0.00';
  const p = Number(v.toPrecision(2));
  if (p >= 10) return '$' + Math.round(p);
  if (p >= 1) return '$' + p.toFixed(1);
  return '$' + p.toFixed(Math.max(2, 1 - Math.floor(Math.log10(p))));
}
function seconds(v) {
  if (v < 10) return v.toFixed(1) + ' s';
  if (v < 60) return Math.round(v) + ' s';
  return Number((v / 60).toPrecision(2)) + ' min';
}
function fmt(key, v) {
  if (v == null) return '—';
  if (key === 'intelligence') return String(Math.round(v));
  return key === 'cost' ? money(v) : seconds(v);
}
function tickLabel(key, v) {
  if (key === 'intelligence') return String(v);
  if (key === 'cost') return '$' + v;
  return v < 60 ? v + ' s' : v / 60 + ' min';
}
function shortDate(iso) {
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function age(hours) {
  return hours < 48 ? `${Math.max(1, Math.round(hours))} h` : `${Math.round(hours / 24)} d`;
}

/* ---------- scales ---------- */
function pos(key, v) {
  const a = state.data.axes[key];
  const t = key === 'intelligence'
    ? (v - a.min) / (a.max - a.min)
    : (Math.log(a.max) - Math.log(v)) / (Math.log(a.max) - Math.log(a.min)); // lower is better -> right
  return Math.min(1, Math.max(0, t));
}
const pct = (t) => ((X0 + t * (X1 - X0)) * 100).toFixed(2);
function ticks(key, dense = false) {
  const a = state.data.axes[key];
  if (key === 'intelligence') {
    const out = [];
    const step = dense ? 5 : 10;
    for (let v = Math.ceil(a.min / step) * step; v <= a.max; v += step) out.push(v);
    return out;
  }
  const cand = key === 'cost'
    ? (dense ? [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100] : [0.001, 0.01, 0.1, 1, 10, 100])
    : (dense ? [0.3, 1, 3, 10, 30, 60, 180, 600, 1800] : [0.1, 1, 10, 60, 600, 3600]);
  return cand.filter((v) => v >= a.min && v <= a.max);
}
const tol = () => state.data.settings.tolerance;

/* ---------- selection & ranking ---------- */
// The plan tab decides which models every section shows. 'overall' is all of them.
const plansOf = () => [...new Set(state.data.models.map((m) => m.subscription))];
const isAll = () => state.plan === 'overall';
const models = () => state.data.models.filter((m) => isAll() || m.subscription === state.plan);
function effortIdx(e) {
  const i = state.data.settings.effort_order.indexOf(e);
  return i < 0 ? 999 : i;
}
const bySlug = (slug) => state.data.models.flatMap((m) => m.variants).find((v) => v.slug === slug);
// Beaten variants and superseded models are hidden until the "beaten" chip is on.
const shown = (v) => v.status !== 'unconfirmed' && !v.merged_into && (state.showBeaten || (!v.dominated_by && !v.superseded));
/* ---------- good-enough thresholds: minimum score and/or maximum wait ---------- */
const TH = { score: { state: 'minScore' }, time: { state: 'maxTime' } };
const limits = () => ({ minScore: state.minScore, maxTime: state.maxTime });
const thresholdOn = () => Logic.limitsOn(limits());
const qualifies = (v) => Logic.qualifies(v, limits());
const below = (v) => thresholdOn() && !qualifies(v);
const current = Logic.isCurrent;
const byCost = Logic.byCost;
// Auto: each model at the cheapest effort that meets the limits. Otherwise every model at the chosen effort.
const autoOn = () => state.auto && thresholdOn();
const sliderIndex = (name, t) => Logic.sliderIndex(name, TH[name].scale, t);
const valueAt = (name, i) => Logic.sliderValue(name, TH[name].scale, i);
function pick(model) {
  if (autoOn()) return Logic.goodEnough(model, limits()).v;
  const vs = model.variants.filter((v) => v.status !== 'unconfirmed');
  if (!vs.length) return null;
  // An explicit selection can inspect a benchmark that is grouped in the default lineup.
  const exact = vs.find((v) => v.effort === state.effort);
  if (state.effortPicked && exact?.merged_into) return exact;
  // For fallback choices, resolve merged variants and skip hidden beaten variants.
  const rep = (v) => (v.merged_into ? bySlug(v.merged_into) : v);
  const want = effortIdx(state.effort);
  const rank = (v) => { const d = effortIdx(v.effort) - want; return d === 0 ? 0 : d < 0 ? -d : 100 + d; };
  const order = vs.slice().sort((a, b) => rank(a) - rank(b));
  for (const v of order) { const r = rep(v); if (shown(r)) return r; }
  return rep(order[0]); // every variant is beaten: show the closest anyway
}
function pickReason(model, v) {
  const exact = model.variants.find((x) => x.effort === state.effort);
  if (!exact) return 'Closest available effort';
  if (exact.merged_into === v.slug) return 'Same score within noise, cheaper';
  return 'Selected effort is beaten; closest that isn\'t';
}
const effName = (v) => effLabel(v.effort) + (v.merged.length ? ' ≈ ' + v.merged.map(effLabel).join(' ≈ ') : '');

/* ---------- lineup ---------- */
function dotClass(v) {
  if (v.status === 'unconfirmed') return 'unconf';
  return v.dominated_by || v.superseded ? 'hollow' : '';
}
function laneSvg(m, sel, key) {
  const CY = 31; // dots sit low; the selected value is printed above them so it never covers a dot
  const grid = ticks(key, !!state.focus).map((t) => { const x = pct(pos(key, t)); return `<line class="grid" x1="${x}%" x2="${x}%" y1="22" y2="40"/>`; }).join('');
  const pts = m.variants.filter((v) => v[key] != null && (v === sel || shown(v))).map((v) => ({ v, x: pct(pos(key, v[key])) }));
  const solid = pts.filter((p) => p.v.status !== 'unconfirmed');
  let links = '';
  for (let i = 1; i < solid.length; i++) links += `<line class="link" x1="${solid[i - 1].x}%" x2="${solid[i].x}%" y1="${CY}" y2="${CY}"/>`;
  const dots = pts.filter((p) => p.v !== sel).map((p) => `<circle class="dot ${dotClass(p.v)}${below(p.v) ? ' below' : ''}" cx="${p.x}%" cy="${CY}" r="4"/>`).join('');
  const tv = key === 'intelligence' ? state.minScore : key === 'time' ? state.maxTime : null;
  const tline = tv != null ? `<line class="thresh-line" x1="${pct(pos(key, tv))}%" x2="${pct(pos(key, tv))}%" y1="20" y2="42"/>` : '';
  let big = '';
  if (sel && sel[key] != null) {
    const t = pos(key, sel[key]);
    const x = pct(t);
    const anchor = t < 0.15 ? 'start' : t > 0.85 ? 'end' : 'middle';
    const dx = anchor === 'start' ? -6 : anchor === 'end' ? 6 : 0;
    const text = (sel.clamped.includes(key) ? (t > 0.5 ? '▸ ' : '◂ ') : '') + fmt(key, sel[key]);
    big = `<circle class="dot sel ${dotClass(sel)}" cx="${x}%" cy="${CY}" r="6.5"/>`
      + `<text class="val" x="${x}%" y="17" dx="${dx}" text-anchor="${anchor}">${esc(text)}</text>`;
  } else if (sel) {
    big = `<text class="na" x="50%" y="17" text-anchor="middle">—</text>`;
  }
  const hits = pts.map((p) => `<circle class="hit" cx="${p.x}%" cy="${CY}" r="11" data-model="${esc(m.key)}" data-slug="${esc(p.v.slug)}" data-lane="${key}"/>`).join('');
  return `<div class="lane"><svg class="lane-svg" aria-hidden="true">${grid}${tline}${links}${dots}${big}${hits}</svg></div>`;
}
const lanes = () => (state.focus ? LANES.filter((l) => l.key === state.focus) : LANES);
function headRow() {
  const narrow = innerWidth < 720 && !state.focus;
  const cells = lanes().map((l) => {
    const pressed = state.focus === l.key;
    const axis = ticks(l.key, !!state.focus).filter((_, i) => !narrow || i % 2 === 0).map((t) => {
      const p = pos(l.key, t);
      const anchor = p < 0.08 ? 'start' : p > 0.92 ? 'end' : 'middle';
      return `<text x="${pct(p)}%" y="11" text-anchor="${anchor}" dx="${anchor === 'start' ? -4 : anchor === 'end' ? 4 : 0}">${esc(tickLabel(l.key, t))}</text>`;
    }).join('');
    return `<div class="lane-head"><button type="button" data-focus="${l.key}" aria-pressed="${pressed}" title="${pressed ? 'Show all three' : l.tip + ' · tap to expand and sort'}">${l.title} →${pressed ? '<span class="x" aria-label="close">✕</span>' : ''}</button>`
      + `<svg class="axis" aria-hidden="true">${axis}</svg></div>`;
  }).join('');
  return `<div class="row head"><div class="name"></div>${cells}</div>`;
}
function rowHtml(r) {
  const m = r.model, v = r.v, sk = subKey(m.subscription);
  const rank = state.sortBy && r.rank ? `<span class="rank" title="${r.tie ? 'Tie within noise' : 'Rank'}">${r.tie ? '≈' : ''}${r.rank}</span>` : '';
  const gm = autoOn();
  const effNote = v && (gm || v.effort !== state.effort || v.merged_into)
    ? ` <span class="eff" title="${gm ? (r.meets ? 'Cheapest effort that meets the thresholds' : 'Never meets the thresholds; closest effort shown') : v.effort === state.effort ? 'Selected effort' : pickReason(m, v)}">${effLabel(v.effort)}</span>` : '';
  const badges = (state.maxTime != null && r.waitUnknown ? '<span class="eff" title="Artificial Analysis has not measured this model\'s wait yet, so the limit can\'t judge it">wait not measured</span>' : '')
    + (m.superseded_by ? `<span class="eff" title="${esc(supersededText(m))}">superseded</span>` : '')
    + (r.badges || []).map((b) => `<span class="pick-badge" title="${esc(b.title)}">${esc(b.text)}</span>`).join('');
  const aria = v ? `${m.display_name} (${m.subscription}), ${effLabel(v.effort)}: intelligence ${fmt('intelligence', v.intelligence)}, ${fmt('cost', v.cost)} per task, ${fmt('time', v.time)} wait` : m.display_name;
  const dim = !r.meets || (!gm && v && v.dominated_by && !state.showBeaten) ? ' dim' : '';
  const rowLabel = [aria, ...(r.badges || []).map((b) => b.title)].join('. ');
  return `<div class="row${dim}" data-key="${esc(m.key)}" style="--c:var(--${sk})">`
    + `<div class="name">${rank}${glyph(m)}<button type="button" class="open" data-open="${esc(m.key)}" aria-haspopup="dialog" aria-label="${esc(rowLabel)}">${esc(m.display_name)}</button>${effNote}${badges}</div>`
    + lanes().map((l) => laneSvg(m, v, l.key)).join('') + '</div>';
}
const TIER_ORDER = ['Largest', 'Flagship', 'Mid', 'Small'];
const tierIdx = (t) => (TIER_ORDER.includes(t) ? TIER_ORDER.indexOf(t) : TIER_ORDER.length);
const TIER_SHAPE = { Largest: 'diamond', Flagship: 'circle', Mid: 'square', Small: 'triangle' };
function shape(tier, cx, cy, r, cls = '', style = '') {
  const s = TIER_SHAPE[tier] || 'circle';
  const at = `class="${cls}"${style ? ` style="${style}"` : ''}`;
  const f = (n) => n.toFixed(1);
  if (s === 'square') { const h = r * 0.88; return `<rect ${at} x="${f(cx - h)}" y="${f(cy - h)}" width="${f(2 * h)}" height="${f(2 * h)}" rx="1"/>`; }
  if (s === 'diamond') { const h = r * 1.25; return `<polygon ${at} points="${f(cx)},${f(cy - h)} ${f(cx + h)},${f(cy)} ${f(cx)},${f(cy + h)} ${f(cx - h)},${f(cy)}"/>`; }
  if (s === 'triangle') { const h = r * 1.2; return `<polygon ${at} points="${f(cx)},${f(cy - h)} ${f(cx + h)},${f(cy + h * 0.8)} ${f(cx - h)},${f(cy + h * 0.8)}"/>`; }
  return `<circle ${at} cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}"/>`;
}
const glyph = (m) => `<svg class="glyph" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style="--c:var(--${subKey(m.subscription)})">${shape(m.tier_role, 7, 7, 4.6, 'gdot')}</svg>`;
function renderLineup() {
  // One list, largest tier first; sorting (via an expanded lane) ranks across every model shown.
  const rows = models().filter((m) => state.showBeaten || !m.superseded_by)
    .sort((a, b) => tierIdx(a.tier_role) - tierIdx(b.tier_role))
    .map((model) => { const v = pick(model); return { model, v, meets: !thresholdOn() || (!!v && qualifies(v)) }; });
  const unknown = Logic.waitUnknown(models());
  for (const r of rows) r.waitUnknown = unknown.includes(r.model);
  if (state.sortBy) Logic.rankRows(rows, state.sortBy, tol());
  if (thresholdOn()) {
    // Models that meet the limits first (cheapest first in Auto unless a lane sort is active), the rest after, dimmed.
    if (autoOn() && !state.sortBy) rows.sort((a, b) => (a.v?.cost ?? Infinity) - (b.v?.cost ?? Infinity));
    rows.sort((a, b) => Number(b.meets) - Number(a.meets));
  }
  if (autoOn()) {
    const bp = Logic.bestPicks(models(), limits());
    for (const r of rows) {
      r.badges = [];
      if (bp.cheap && bp.cheap === r.v) r.badges.push({ text: '$', title: 'Cheapest qualifying effort' });
      if (bp.fast && r.model.variants.includes(bp.fast)) {
        const detail = `${effLabel(bp.fast.effort)} · ${seconds(bp.fast.time)}`;
        r.badges.push({ text: bp.fast === r.v ? '⚡' : `⚡ ${detail}`, title: `Fastest qualifying effort: ${detail}` });
      }
    }
  }
  setHtml($('#lineup'), headRow() + rows.map(rowHtml).join(''));
  $('#lineup').classList.toggle('focused', !!state.focus);
  const nBeaten = models().flatMap((m) => m.variants)
    .filter((v) => (v.dominated_by || v.superseded) && v.status !== 'unconfirmed' && !v.merged_into).length;
  const tb = $('#beaten');
  tb.setAttribute('aria-pressed', String(state.showBeaten));
  $('#beaten-n').textContent = nBeaten;
  tb.hidden = $('#beaten-info').hidden = !nBeaten;
}
function renderEfforts() {
  const present = new Set(models().flatMap((m) => m.variants.map((v) => v.effort)));
  const efforts = state.data.settings.effort_order.filter((e) => present.has(e) && e !== 'non-reasoning');
  const auto = autoOn();
  setHtml($('#efforts'), efforts.map((e) => `<button type="button" data-effort="${esc(e)}" aria-pressed="${!auto && e === state.effort}">${effLabel(e)}</button>`).join('')
    + `<button type="button" data-effort="auto" aria-pressed="${auto}"${thresholdOn() ? '' : ' disabled'} title="Each model at the cheapest effort that meets your limits. Set a Score or Wait limit first.">Auto</button>`);
}

/* ---------- detail ---------- */
function supersededText(m) {
  const s = m.superseded_by;
  const by = s.models.map((name) => {
    const c = s.covers.find((x) => x.model === name);
    return `${name} (released ${shortDate(c.release_date)})`;
  }).join(' and ');
  const ratios = s.covers.map((c) => c.cost_ratio);
  const lo = times(Math.min(...ratios)), hi = times(Math.max(...ratios));
  const range = lo === hi ? `${lo}×` : `${lo}–${hi}×`;
  return `Superseded by ${by}, which matches the score of every effort for ${range} less. `
    + 'Left out of the picks and hidden from the lineup; "beaten" shows it.';
}
const times = (x) => Number(x.toPrecision(2));
function noteFor(v) {
  const n = [];
  if (v.status === 'unconfirmed') n.push('unpinned');
  if (v.merged_into) n.push(`≈ ${effLabel(bySlug(v.merged_into).effort)}, cheaper`);
  if (v.dominated_by) n.push(`beaten by ${v.dominated_by.label.replace(/\((\w[\w-]*)\)$/, (_, e) => effLabel(e))}`);
  const cover = v.superseded?.covers.find((c) => c.effort === v.effort);
  if (cover) n.push(`superseded: ${cover.model} ${effLabel(cover.model_effort)} scores as high for ${times(cover.cost_ratio)}× less`);
  if (v.clamped.length) n.push('off scale');
  return n.join(' · ');
}
// Notes get their own line under the effort, so the table fits a phone.
function variantTable(m) {
  const body = m.variants.map((v) => {
    const cls = v.dominated_by || v.merged_into || v.superseded ? 'beaten' : '', note = noteFor(v);
    return `<tr class="${cls}${note ? ' noted' : ''}"><th scope="row">${effLabel(v.effort)}</th>${LANES.map(({ key }) => `<td class="num">${fmt(key, v[key])}</td>`).join('')}</tr>`
      + (note ? `<tr class="${cls}"><td class="note" colspan="4">${esc(note)}</td></tr>` : '');
  }).join('');
  const price = (x) => (x == null ? '—' : '$' + x);
  const prices = [...new Set(m.variants.map((v) => `${price(v.prices.input)} in, ${price(v.prices.output)} out`))];
  return `<table><thead><tr><th scope="col">Effort</th><th scope="col" class="num">Score</th><th scope="col" class="num">$/task</th><th scope="col" class="num">Wait</th></tr></thead><tbody>${body}</tbody></table>`
    + `<p class="pick-note">API price per million tokens: ${esc(prices.join(' · '))}</p>`;
}
function capBars(m) {
  const caps = [...new Set(m.variants.flatMap((v) => Object.keys(v.capabilities)))].sort();
  if (!caps.length) return '';
  const name = (k) => k.replace(/^artificial_analysis_/, '').replace(/_index$/, '').replace(/_and_/g, ' & ').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  const ax = state.data.axes.intelligence;
  const x = (val) => pct(Math.min(1, Math.max(0, (val - ax.min) / (ax.max - ax.min))));
  // One strip per capability; one dot per effort, same scale and effort-joining line as the Lineup.
  const rows = caps.map((c) => {
    const pts = m.variants.filter((v) => v.capabilities[c] != null && !v.merged_into).map((v) => ({ v, x: x(v.capabilities[c]) }));
    let links = '';
    for (let i = 1; i < pts.length; i++) links += `<line class="link" x1="${pts[i - 1].x}%" x2="${pts[i].x}%" y1="10" y2="10"/>`;
    const top = pts[pts.length - 1];
    const dots = pts.map((p) => `<circle class="dot${p === top ? ' sel' : ''}" cx="${p.x}%" cy="10" r="${p === top ? 5 : 3.5}"><title>${effLabel(p.v.effort)}: ${Math.round(p.v.capabilities[c])}</title></circle>`).join('');
    return `<div class="cap"><span>${esc(name(c))}</span><svg class="cap-svg" style="--c:var(--${subKey(m.subscription)})">${links}${dots}</svg><b>${top ? Math.round(top.v.capabilities[c]) : '—'}</b></div>`;
  }).join('');
  return `<h3>Capabilities</h3><div class="caps">${rows}</div>`;
}
function openDetail(key, pickReason = '') {
  const m = state.data.models.find((x) => x.key === key);
  if (!m) return;
  const dlg = $('#detail');
  $('#detail-h').innerHTML = `<span class="swatch" style="--c:var(--${subKey(m.subscription)})"></span>${esc(m.display_name)} <span class="muted">${esc(m.tier_role)}</span>`;
  $('.dlg-body', dlg).innerHTML = (pickReason ? `<p class="pick-detail">${esc(pickReason)}</p>` : '')
    + (m.superseded_by ? `<p class="pick-detail">${esc(supersededText(m))}</p>` : '')
    + variantTable(m)
    + capBars(m);
  dlg.showModal();
  dlg.scrollTop = 0;
}

/* ---------- tooltip ---------- */
const tip = $('#tip');
function findVariant(modelKey, slug) {
  const m = state.data.models.find((x) => x.key === modelKey);
  return m ? { m, v: m.variants.find((x) => x.slug === slug) } : {};
}
function showTip(el, x, y) {
  const { m, v } = findVariant(el.dataset.model, el.dataset.slug);
  if (!v) return;
  const lanes = el.dataset.lane ? [el.dataset.lane] : ['intelligence', 'cost', 'time'];
  const note = noteFor(v);
  tip.innerHTML = `<b>${esc(m.display_name)} · ${esc(effName(v))}</b><br>`
    + lanes.map((k) => `${MEASURE[k]} ${fmt(k, v[k])}`).join('<br>')
    + (note ? `<br><span>${esc(note)}</span>` : '');
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(x + 12, innerWidth - r.width - 8)) + 'px';
  tip.style.top = Math.max(8, Math.min(y + 12, innerHeight - r.height - 8)) + 'px';
}
const hideTip = () => { tip.hidden = true; };

/* ---------- trade-off chart ---------- */
function renderTradeoff() {
  const d = state.data, xKey = state.tradeX;
  // Drawn at the real width, one SVG unit per CSS pixel, so labels keep their size on a phone.
  const W = Math.max(280, Math.round($('#tradeoff').clientWidth - 16)), H = Math.round(Math.min(480, Math.max(300, W * 0.5)));
  const L = 34, R = 14, T = 14, B = 46;
  const ax = d.axes.intelligence;
  const xs = (t) => L + t * (W - L - R);
  const ys = (v) => H - B - Math.min(1, Math.max(0, (v - ax.min) / (ax.max - ax.min))) * (H - T - B);
  let g = '';
  for (const t of ticks(xKey)) { const x = xs(pos(xKey, t)); g += `<line class="grid" x1="${x}" x2="${x}" y1="${T}" y2="${H - B}"/><text x="${x}" y="${H - B + 16}" text-anchor="middle">${esc(tickLabel(xKey, t))}</text>`; }
  for (const t of ticks('intelligence')) { const y = ys(t); g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="${L - 6}" y="${y + 4}" text-anchor="end">${t}</text>`; }
  g += `<text class="axis-title" x="${W - R}" y="${H - 8}" text-anchor="end">${xKey === 'cost' ? 'Cheaper' : 'Faster'} →</text>`;
  g += `<text class="axis-title" x="${L}" y="${T - 2}" text-anchor="start" dy="10" dx="6">↑ Smarter</text>`;

  const all = [];
  let lines = '', dots = '', hits = '';
  for (const m of models()) {
    const sk = subKey(m.subscription);
    const pts = m.variants.filter((v) => (thresholdOn() ? current(v) && (qualifies(v) || shown(v)) : shown(v))
      && (state.showBeaten || !v.superseded) && v.intelligence != null && v[xKey] != null)
      .map((v) => ({ m, v, sk, x: xs(pos(xKey, v[xKey])), y: ys(v.intelligence) }));
    if (!pts.length) continue;
    all.push(...pts);
    lines += `<polyline class="mline" style="--c:var(--${sk})" points="${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
  }
  // Best line: variants nothing else shown beats on both axes. Only within one plan, since costs don't compare across plans.
  const front = isAll() ? [] : all.filter((p) => !all.some((q) => q !== p && q.v.intelligence >= p.v.intelligence && q.x >= p.x
    && (q.v.intelligence > p.v.intelligence || q.x > p.x))).sort((a, b) => a.x - b.x);
  let thresh = '', ring = '';
  if (state.minScore != null) {
    const y = ys(state.minScore);
    thresh += `<line class="thresh-line" x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="thresh-lbl" x="${L + 6}" y="${(y - 5).toFixed(1)}">≥ ${state.minScore}</text>`;
  }
  if (state.maxTime != null && xKey === 'time') {
    const x = xs(pos('time', state.maxTime));
    thresh += `<line class="thresh-line" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${T}" y2="${H - B}"/><text class="thresh-lbl" x="${(x + 5).toFixed(1)}" y="${T + 12}">≤ ${esc(seconds(state.maxTime))}</text>`;
  }
  if (thresholdOn() && !isAll()) {
    const okPts = all.filter((p) => qualifies(p.v));
    const bestPt = okPts.sort((a, b) => a.v[xKey] - b.v[xKey] || byCost(a.v, b.v))[0];
    if (bestPt) ring = `<circle class="ring" cx="${bestPt.x.toFixed(1)}" cy="${bestPt.y.toFixed(1)}" r="11"/>`;
  }
  let pareto = '';
  if (front.length > 1) {
    pareto = `<polyline class="pareto" points="${front.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"></polyline>`;
  }
  for (const p of all) {
    dots += shape(p.m.tier_role, p.x, p.y, 5.5, `dot ${dotClass(p.v)}${below(p.v) ? ' below' : ''}`, `--c:var(--${p.sk})`);
    hits += `<circle class="hit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="11" data-model="${esc(p.m.key)}" data-slug="${esc(p.v.slug)}"/>`;
  }
  $('#tradeoff').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Intelligence against ${xKey === 'cost' ? 'cost per task' : 'wait before answer'} for every variant; values are in each model's details.">${g}${pareto}${lines}${thresh}${dots}${ring}${hits}</svg>`;
  const tiers = TIER_ORDER.filter((t) => models().some((m) => m.tier_role === t));
  $('#trade-key').innerHTML = tiers.map((t) => `<span class="k"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">${shape(t, 7, 7, 4.6, 'kdot')}</svg>${esc(t)}</span>`).join('')
    + (front.length > 1 ? `<span class="k"><svg width="22" height="14" aria-hidden="true"><line class="pareto" x1="3" x2="19" y1="7" y2="7"/></svg>best score at each ${xKey === 'cost' ? 'cost' : 'wait'}</span>` : '');
  const gone = xKey === 'time' ? Logic.waitUnknown(models()) : [];
  $('#trade-note').textContent = gone.length ? `Not shown, wait not measured yet: ${listed(gone.map((m) => m.display_name))}.` : '';
  document.querySelectorAll('#trade-x button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.x === xKey)));
}

/* ---------- health ---------- */
const CREATOR_PLAN = { OpenAI: 'ChatGPT Plus', Anthropic: 'Claude Pro', Google: 'Google AI Pro' };
const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pre = (t) => `<pre><code>${esc(t)}</code></pre>`;
// Each item: one-line summary; expanding shows what it means and what to do about it.
function healthItem(icon, cls, summary, body) {
  return `<li><details><summary><span class="ev ${cls}">${icon}</span>${summary}</summary><div class="why">${body}</div></details></li>`;
}
const OFF_SCALE = '<p>This value is outside the fixed axis range, so its dot is pinned to the lane edge (▸ / ◂) and its position is not to scale.</p>'
  + '<p>Widen the range for this measure in <code>config/axes.json</code>, leaving some headroom. The ranges stay fixed on purpose, so dots only move when the data does.</p>';
const listed = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
// "Claude Opus 5.6: wait" or "GPT-6.3 Astra: score and cost (Persistent)"
function gapText(u) {
  const by = new Map();
  for (const [k, efforts] of Object.entries(u.gaps)) {
    const where = efforts.length === u.of ? '' : ` (${efforts.map(effLabel).join(', ')})`;
    by.set(where, [...(by.get(where) || []), { intelligence: 'score', cost: 'cost', time: 'wait' }[k]]);
  }
  return `<b>${esc(u.model)}</b>: ${[...by].map(([where, names]) => listed(names) + where).join('; ')}`;
}
function renderHealth() {
  const h = state.data.health;
  const items = [
    ...h.candidates.map((c) => {
      const plan = CREATOR_PLAN[c.creator] || 'ChatGPT Plus | Claude Pro | Google AI Pro';
      const entry = JSON.stringify({ key: slugify(c.name), display_name: c.name, subscription: plan,
        tier_role: 'Flagship | Mid | Small', aa_name: c.suggested_name, slugs: {} }, null, 2);
      return healthItem('★', 'new', `<b>${esc(c.name)}</b> <span class="muted">${esc(c.creator)} · ${esc(shortDate(c.release_date))}</span>`,
        `<p>A new model from ${esc(c.creator)}, released after the newest one on your slate. It isn't on the dashboard yet. Artificial Analysis lists ${c.slugs.length} variant${c.slugs.length > 1 ? 's' : ''}: ${c.slugs.map((x) => `<code>${esc(x)}</code>`).join(' ')}.</p>`
        + `<p><b>To track it</b>, add this to <code>models</code> in <code>config/slate.json</code> (check the plan and tier), then pin its slugs:</p>${pre(entry)}${pre('AA_API_KEY=… python3 scripts/discover.py --write')}`
        + `<p><b>To stop seeing it</b>, add <code>"${esc(c.name)}"</code> to <code>ignored</code> in the same file.</p>`);
    }),
    ...h.unconfirmed.map((u) => healthItem('?', 'warn', `${esc(u.name)} <code>${esc(u.slug)}</code>`,
      `<p>Artificial Analysis now lists this variant, but its slug isn't pinned in the slate. It shows as a grey dot and is left out of the filters, merging, beaten marks and quick picks until you confirm it.</p>`
      + `<p><b>To confirm</b>, add this to the <code>slugs</code> of <code>${esc(u.key)}</code> in <code>config/slate.json</code>:</p>${pre(`${JSON.stringify(u.slug)}: ${JSON.stringify(u.id)}`)}`)),
    ...(h.renamed || []).map((r) => healthItem('↻', 'warn', `${esc(r.model)} <code>${esc(r.old)}</code> → <code>${esc(r.new)}</code>`,
      `<p>Artificial Analysis changed this variant's slug. It is still the same variant (same ID), so the page keeps showing it with today's values and no action is needed for that.</p>`
      + `<p><b>To tidy up</b>, replace <code>"${esc(r.old)}"</code> with <code>"${esc(r.new)}"</code> in the <code>slugs</code> of <code>${esc(r.key)}</code> in <code>config/slate.json</code>.</p>`)),
    ...h.missing.map((x) => healthItem('−', 'rem', `${esc(x.model)} <code>${esc(x.slug)}</code>`,
      `<p>This pinned variant isn't in the data, so it's left off the page. It may have been retired, or the slug may be a typo.</p>`
      + `<p>Run <code>python3 scripts/discover.py</code> to see the model's current rows, then update or remove the slug under <code>${esc(x.key)}</code> in <code>config/slate.json</code>.</p>`)),
    ...h.not_tracked.map((n) => healthItem('∅', '', esc(n),
      `<p>Artificial Analysis doesn't publish results for this model, so it's left off the page. It appears automatically once they start tracking it, as long as its name in <code>config/slate.json</code> matches theirs.</p>`)),
    ...h.off_scale.map((w) => healthItem('!', 'warn', esc(w), OFF_SCALE)),
  ];
  $('#health-sec').hidden = !items.length;
  $('#health-count').textContent = items.length || '';
  $('#health').innerHTML = items.join('');
  const names = new Set(models().map((m) => m.display_name));
  const gaps = h.unmeasured.filter((u) => names.has(u.model));
  $('#unmeasured').hidden = !gaps.length;
  $('#unmeasured').innerHTML = `Not measured yet, no action needed. ${gaps.map(gapText).join(' · ')}`;
}

/* ---------- header ---------- */
function renderHeader() {
  const d = state.data;
  const hrs = (Date.now() - Date.parse(d.fetched_at)) / 36e5;
  const s = d.settings.stale_hours;
  const badge = $('#badge');
  const date = shortDate(d.fetched_at);
  badge.title = `Checked ${age(hrs)} ago`;
  if (!(hrs >= 0) && !(hrs < 0)) { badge.className = 'badge red'; badge.textContent = '■ ' + date; }
  else if (hrs < s.amber) { badge.className = 'badge fresh'; badge.textContent = '● ' + date; }
  else if (hrs < s.red) { badge.className = 'badge amber'; badge.textContent = `▲ ${date} · ${age(hrs)} old`; }
  else { badge.className = 'badge red'; badge.textContent = `■ ${date} · ${age(hrs)} old`; }
  $('#meta').textContent = `· Intelligence Index v${d.index_version}`;
  setHtml($('#plan-tabs'), [...plansOf().map((p) => ({ id: p, label: p.split(' ')[0], title: p, sk: subKey(p) })), { id: 'overall', label: 'All', title: 'All plans side by side' }]
    .map((t) => `<button type="button" data-plan="${esc(t.id)}" aria-pressed="${t.id === state.plan}" title="${esc(t.title)}"${t.sk ? ` style="--c:var(--${t.sk})"` : ''}>${t.sk ? '<span class="pbar" aria-hidden="true"></span>' : ''}${esc(t.label)}</button>`).join(''));
  $('#demo').hidden = !d.demo;
}

function syncThresholds() {
  for (const name of Object.keys(TH)) {
    const v = state[TH[name].state], on = v != null;
    const wrap = document.querySelector(`.thresh[data-th="${name}"]`);
    const r = wrap.querySelector('.th-range');
    r.max = TH[name].scale.stops.length;
    r.value = sliderIndex(name, v);
    const n = wrap.querySelector('.th-num');
    if (document.activeElement !== n) n.value = on ? v : '';
    wrap.querySelector('.reset').hidden = !on;
    wrap.classList.toggle('on', on);
  }
}
// Typed limits are exact, even outside the range of the slider.
function setThreshold(name, v) {
  const had = thresholdOn();
  state[TH[name].state] = Number.isFinite(v) && v >= 0 ? v : null;
  if (!had && thresholdOn()) state.auto = true; // the first limit switches to Auto; picking an effort switches back
  syncThresholds();
  renderPicks();
  renderEfforts();
  renderLineup();
  renderTradeoff();
}
// Slider stops depend on which models are shown.
function setPlan(plan) {
  state.plan = plan === 'overall' || plansOf().includes(plan) ? plan : plansOf()[0];
  for (const name of Object.keys(TH)) TH[name].scale = Logic.stops(models(), name);
}

/* ---------- quick picks ---------- */
function renderPicks() {
  // One row per winning variant: labels, model + effort and why | score · cost · wait (aligned columns).
  const d = state.data;
  const entries = Logic.quickPicks(models(), limits(), d.budget_score_floor, d.settings);
  const floor = state.minScore ?? d.budget_score_floor;
  const messages = [];
  if (!entries.length) messages.push('No effort meets these limits.');
  else if (!entries.some((e) => e.picks.some((p) => p.id === 'budget'))) messages.push(`Budget: nothing scores ${floor} or more.`);
  const unknown = state.maxTime == null ? [] : Logic.waitUnknown(models());
  if (unknown.length) messages.push(`Left out, wait not measured yet: ${listed(unknown.map((m) => m.display_name))}.`);
  if (isAll()) messages.push("API prices don't convert to allowances, so use a plan tab to choose within a plan.");
  $('#picks-sec').hidden = !d.models.length;
  $('#pick-status').textContent = messages.join(' ');
  setHtml($('#picks'), entries.map((e) => {
    const m = e.model, v = e.variant;
    return `<button type="button" class="pick" data-pick="${esc(m.key)}/${esc(v.effort)}" data-key="${esc(m.key)}" aria-haspopup="dialog" style="--c:var(--${subKey(m.subscription)})">`
      + `<span class="pick-labels">${e.picks.map((p) => `<span class="pick-label">${esc(p.label)}</span>`).join('')}</span>`
      + `<span class="pick-model">${glyph(m)}<span class="pm-name">${esc(m.display_name)}</span> <span class="eff">${effLabel(v.effort)}</span></span>`
      + `<span class="pick-why">${esc(e.picks.map((p) => p.why).filter(Boolean).join('. '))}</span>`
      + LANES.map(({ key }) => {
        const amount = v[key];
        const magnitude = amount == null ? 0 : key === 'intelligence' ? pos(key, amount) : 1 - pos(key, amount);
        return `<span class="pv"><span class="sr-only">${MEASURE[key]} </span>${fmt(key, amount)}${amount == null ? '' : `<i aria-hidden="true" style="--amount:${(100 * magnitude).toFixed(1)}%"></i>`}</span>`;
      }).join('')
      + '</button>';
  }).join(''));
}

function renderAll() {
  renderHeader();
  syncThresholds();
  renderPicks();
  renderEfforts();
  renderLineup();
  renderTradeoff();
  renderHealth();
}

/* ---------- theme ---------- */
const themeMeta = () => $('meta[name="color-scheme"]');
const normalizeTheme = (v) => (v === 'light' || v === 'dark' ? v : 'system');
const nextTheme = (mode) => ({ system: 'light', light: 'dark', dark: 'system' }[mode]);
function readStoredTheme() {
  try {
    return normalizeTheme(localStorage.getItem(THEME_KEY));
  } catch (_) {
    return normalizeTheme(themeMeta()?.content);
  }
}
function applyTheme(mode, persist = true) {
  const next = normalizeTheme(mode);
  state.theme = next;
  const meta = themeMeta();
  if (meta) meta.content = next === 'system' ? 'light dark' : next;
  const b = $('#theme');
  b.dataset.mode = next;
  b.title = `Theme: ${next}`;
  b.setAttribute('aria-label', `Theme: ${next}. Switch to ${nextTheme(next)}`);
  if (persist) {
    try {
      if (next === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch (_) { /* no storage */ }
  }
}
function initTheme() {
  applyTheme(readStoredTheme(), false);
  $('#theme').addEventListener('click', () => applyTheme(nextTheme(state.theme)));
  addEventListener('storage', (e) => {
    if (e.key === null || e.key === THEME_KEY) applyTheme(readStoredTheme(), false);
  });
}

/* ---------- events ---------- */
function wire() {
  initTheme();
  $('#efforts').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-effort]');
    if (!b) return;
    // Limits stay set: with an effort chosen, models that miss them are dimmed.
    state.auto = b.dataset.effort === 'auto';
    if (!state.auto) { state.effort = b.dataset.effort; state.effortPicked = true; }
    renderEfforts();
    renderLineup();
  });
  const lineup = $('#lineup');
  lineup.addEventListener('click', (e) => {
    const lane = e.target.closest('button[data-focus]');
    if (lane) {
      // Tap a lane header: expand it (others hidden) and sort by it. Tap again: back to all three.
      state.focus = state.focus === lane.dataset.focus ? null : lane.dataset.focus;
      state.sortBy = state.focus;
      renderLineup();
      return;
    }
    const hit = e.target.closest('.hit');
    if (hit && e.pointerType !== 'mouse') { const r = hit.getBoundingClientRect(); showTip(hit, r.left + r.width / 2, r.top + r.height / 2); e.stopPropagation(); return; }
    const row = e.target.closest('.row[data-key]');
    if (row) { hideTip(); openDetail(row.dataset.key); }
  });
  for (const el of [lineup, $('#tradeoff')]) {
    el.addEventListener('pointerover', (e) => { const hit = e.target.closest('.hit'); if (hit && e.pointerType === 'mouse') showTip(hit, e.clientX, e.clientY); });
    el.addEventListener('pointerout', (e) => { if (e.target.closest('.hit') && e.pointerType === 'mouse') hideTip(); });
  }
  $('#tradeoff').addEventListener('click', (e) => {
    const hit = e.target.closest('.hit');
    if (!hit) return;
    if (e.pointerType === 'mouse') { openDetail(hit.dataset.model); return; }
    const r = hit.getBoundingClientRect(); showTip(hit, r.left + r.width / 2, r.top + r.height / 2);
  });
  $('#trade-x').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-x]');
    if (b) { state.tradeX = b.dataset.x; renderTradeoff(); }
  });
  // Info button: hover or focus on desktop, tap on touch.
  const info = $('#beaten-info');
  const showInfo = () => {
    const r = info.getBoundingClientRect();
    tip.innerHTML = `<b>Beaten</b><br>${esc($('#beaten-def').textContent)}`;
    tip.hidden = false;
    const t = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(r.left, innerWidth - t.width - 8)) + 'px';
    tip.style.top = (r.bottom + 6) + 'px';
  };
  info.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') showInfo(); });
  info.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hideTip(); });
  info.addEventListener('focus', showInfo);
  info.addEventListener('blur', hideTip);
  info.addEventListener('click', (e) => { e.stopPropagation(); tip.hidden ? showInfo() : hideTip(); });
  for (const wrap of document.querySelectorAll('.thresh[data-th]')) {
    const name = wrap.dataset.th;
    const num = wrap.querySelector('.th-num');
    wrap.querySelector('.th-range').addEventListener('input', (e) => setThreshold(name, valueAt(name, Number(e.target.value))));
    num.addEventListener('input', () => setThreshold(name, num.value === '' ? null : Number(num.value)));
    num.addEventListener('change', () => { setThreshold(name, num.value === '' ? null : Number(num.value)); num.value = state[TH[name].state] ?? ''; });
    num.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setThreshold(name, null); num.value = ''; num.blur(); } });
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('button.step');
      // − / + move to the previous / next stop where the suggestion changes.
      if (b) { setThreshold(name, valueAt(name, sliderIndex(name, state[TH[name].state]) + Number(b.dataset.step))); return; }
      if (e.target.closest('button.reset')) setThreshold(name, null);
    });
  }
  $('#beaten').addEventListener('click', () => { state.showBeaten = !state.showBeaten; renderLineup(); renderTradeoff(); });
  // Phones fold the limits away until asked for; a limit that is set always shows.
  $('#limits-btn').addEventListener('click', (e) => {
    const open = $('.pickers').classList.toggle('show-limits');
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });
  $('#plan-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-plan]');
    if (!b) return;
    setPlan(b.dataset.plan);
    try { localStorage.setItem(PLAN_KEY, state.plan); } catch (_) { /* no storage */ }
    renderAll();
  });
  $('#picks').addEventListener('click', (e) => {
    const p = e.target.closest('.pick');
    if (p) openDetail(p.dataset.key, `${[...p.querySelectorAll('.pick-label')].map((x) => x.textContent).join(' + ')}: ${$('.pick-why', p).textContent}.`);
  });
  const dlg = $('#detail');
  $('.close', dlg).addEventListener('click', () => dlg.close());
  // closedby="any" closes on a click outside; Safari doesn't support it yet.
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dlg.addEventListener('click', (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
    });
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('.hit')) hideTip(); });
  addEventListener('scroll', hideTip, { passive: true });
  let wasNarrow = innerWidth < 720, chartWidth = 0;
  new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (!state.data || w === chartWidth) return;
    chartWidth = w;
    renderTradeoff();
    const narrow = innerWidth < 720;
    if (narrow !== wasNarrow) { wasNarrow = narrow; renderLineup(); }
  }).observe($('#tradeoff'));
}

async function main() {
  wire();
  try {
    const r = await fetch('data/latest.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const latest = await r.json();
    state.data = latest;
    for (const m of latest.models) for (const v of m.variants) v.superseded = m.superseded_by;
    let saved = null;
    try { saved = localStorage.getItem(PLAN_KEY); } catch (_) { /* no storage */ }
    setPlan(saved);
    state.effort = latest.settings.default_effort;
    renderAll();
  } catch (err) {
    const badge = $('#badge');
    badge.className = 'badge red';
    badge.textContent = '■ No data';
    $('#lineup').innerHTML = `<p class="empty" style="padding:16px">data/latest.json didn't load (${esc(err.message)}).</p>`;
  }
}
main();
