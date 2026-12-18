// Trends, for the Profile page: plain-language notes on what's getting
// better, worse, or holding steady - overall, and for heroes played enough to
// say. The last 30 days against the 30 before, or 7 against 7.
//
// A change only counts when it is both big enough to matter and bigger than
// the game-to-game noise: the difference has to exceed 1 standard error of
// the difference between the two averages, and be at least 8% (5 points for
// win rate). Over a handful of games almost nothing passes that, which is the
// point - the alternative is announcing coin flips as trends.

import { view, usableRows, isHealerRow, rateValues, statPhrase, average, winRate } from '../state.js';
import { heroPortrait } from '../data.js';
import { escapeHtml, formatStat, plural } from '../util.js';
import { groupBy, emptyState } from './common.js';

const HERO_MIN = 4;           // games on a hero needed in *each* window
const MIN_REL = 0.08;
const MIN_WIN_POINTS = 5;

// The Profile page doesn't follow the period bar: it compares the last 30
// days with the 30 before ('month', the default) or the last 7 with the 7
// before ('week').
const WINDOW_DAYS = { month: 30, week: 7 };
function windows(rows, mode) {
  const days = WINDOW_DAYS[mode] || 30;
  const now = Date.now(), start = now - days * 86400000, prevStart = start - days * 86400000;
  const t = r => new Date(r.match.Timestamp).getTime();
  return { recent: rows.filter(r => t(r) >= start), before: rows.filter(r => t(r) >= prevStart && t(r) < start),
           label: `the last ${days} days`, beforeLabel: `the ${days} days before` };
}
const mean = xs => average(xs);
function stderr(xs) {
  if (xs.length < 2) return Infinity;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length);
}

// One finding per metric: { verdict: 'better'|'worse'|'same', text }.
function compareStat(stat, recent, before, { label, lowIsGood = false, healerOnly = false } = {}) {
  const pick = rows => (healerOnly ? usableRows(rows).filter(isHealerRow) : usableRows(rows));
  const a = rateValues(pick(recent), stat), b = rateValues(pick(before), stat);
  if (a.length < 3 || b.length < 3) return null;
  const ma = mean(a), mb = mean(b);
  if (!mb) return null;
  const rel = (ma - mb) / mb;
  const se = Math.sqrt(stderr(a) ** 2 + stderr(b) ** 2);
  const real = Math.abs(rel) >= MIN_REL && Math.abs(ma - mb) > se;
  const name = `${label} ${statPhrase(stat)}`;
  const numbers = `${formatStat(stat, ma)} vs ${formatStat(stat, mb)}`;
  if (!real) return { verdict: 'same', text: `${capFirst(name)} is holding steady (${numbers}).`, size: 0 };
  const up = rel > 0;
  const good = lowIsGood ? !up : up;
  return {
    verdict: good ? 'better' : 'worse', size: Math.abs(rel),
    text: `${capFirst(name)} ${up ? 'is up' : 'is down'} ${Math.round(Math.abs(rel) * 100)}% (${numbers}).`,
  };
}

function compareWinRate(recent, before) {
  const a = winRate(recent), b = winRate(before);
  const na = a.wins + a.losses, nb = b.wins + b.losses;
  if (na < 5 || nb < 5) return null;
  const pa = a.pct / 100, pb = b.pct / 100;
  const se = Math.sqrt(pa * (1 - pa) / na + pb * (1 - pb) / nb);
  const diff = (pa - pb) * 100;
  const real = Math.abs(diff) >= MIN_WIN_POINTS && Math.abs(pa - pb) > se;
  const numbers = `${Math.round(a.pct)}% vs ${Math.round(b.pct)}%`;
  if (!real) return { verdict: 'same', text: `Win rate is holding steady (${numbers}).`, size: 0 };
  return { verdict: diff > 0 ? 'better' : 'worse', size: Math.abs(diff) / 100,
           text: `Win rate is ${diff > 0 ? 'up' : 'down'} ${Math.round(Math.abs(diff))} points (${numbers}).` };
}

const capFirst = s => s.charAt(0).toUpperCase() + s.slice(1);

function overallFindings(recent, before) {
  return [
    compareWinRate(recent, before),
    compareStat('Elims', recent, before, { label: 'Eliminations' }),
    compareStat('Assists', recent, before, { label: 'Assists' }),
    compareStat('Deaths', recent, before, { label: 'Deaths', lowIsGood: true }),
    compareStat('Damage', recent, before, { label: 'Damage' }),
    compareStat('Healing', recent, before, { label: 'Healing', healerOnly: true }),
  ].filter(Boolean);
}

// Per hero, only the clear movements make the list - "holding steady" for
// every hero would bury the few that matter.
function heroFindings(rows, recentAll, beforeAll) {
  const out = [];
  for (const [hero, heroRows] of groupBy(rows, r => r.player.Hero || 'Unknown')) {
    if (hero === 'Unknown') continue;
    const recent = heroRows.filter(r => recentAll.has(r)), before = heroRows.filter(r => beforeAll.has(r));
    if (recent.length < HERO_MIN || before.length < HERO_MIN) continue;
    const span = `${plural(recent.length, 'game')} vs ${before.length} before`;
    const findings = [
      compareStat('Elims', recent, before, { label: 'eliminations' }),
      compareStat('Deaths', recent, before, { label: 'deaths', lowIsGood: true }),
      compareStat('Damage', recent, before, { label: 'damage' }),
      compareStat('Assists', recent, before, { label: 'assists' }),
      compareStat('Healing', recent, before, { label: 'healing', healerOnly: true }),
    ].filter(f => f && f.verdict !== 'same');
    if (!findings.length) continue;
    findings.sort((a, b) => b.size - a.size);
    const better = findings.filter(f => f.verdict === 'better').length;
    const worse = findings.length - better;
    const verdict = better > worse ? 'better' : worse > better ? 'worse' : 'mixed';
    out.push({ hero, verdict, span, findings, games: recent.length + before.length });
  }
  return out.sort((a, b) => b.findings[0].size - a.findings[0].size);
}

// The better / worse / steady notes and the per-hero movements, as HTML.
// Clicks on a hero (data-hero) are wired by the page.
export function trendsHtml(rows, mode) {
  const w = windows(rows, mode);
  if (w.recent.length < 5 || w.before.length < 5) {
    return emptyState(`Not enough games to compare: ${plural(w.recent.length, 'game')} in ${escapeHtml(w.label)} and ${plural(w.before.length, 'game')} in ${escapeHtml(w.beforeLabel)}. ` +
      'Trends need at least 5 in each.');
  }
  const findings = overallFindings(w.recent, w.before);
  const heroes = heroFindings(rows, new Set(w.recent), new Set(w.before));
  const column = (verdict, title) => {
    const items = findings.filter(f => f.verdict === verdict);
    return `<div class="card trendCol ${verdict}">
        <h3 class="cardTitle">${title}</h3>
        ${items.length ? `<ul>${items.map(f => `<li>${escapeHtml(f.text)}</li>`).join('')}</ul>` : '<p class="sub">Nothing here.</p>'}
      </div>`;
  };
  return `
    <p class="sub trendScope">Comparing ${escapeHtml(w.label)} (${plural(w.recent.length, 'game')}) with ${escapeHtml(w.beforeLabel)} (${plural(w.before.length, 'game')})${
      view.mapType || view.role ? `, ${[view.mapType && `${view.mapType} maps`, view.role && `${view.role} games`].filter(Boolean).join(' and ')} only` : ''}.</p>
    <div class="trendCols">
      ${column('better', 'Getting better')}
      ${column('worse', 'Getting worse')}
      ${column('same', 'Holding steady')}
    </div>
    ${heroes.length ? `<h3 class="subHead">Heroes on the move</h3><div class="heroTrends">${heroes.map(h => `
      <div class="card heroTrend ${h.verdict}">
        <button class="heroTrendHead" type="button" data-hero="${escapeHtml(h.hero)}">${heroPortrait(h.hero, 36)}
          <span><b>${escapeHtml(h.hero)}</b> ${h.verdict === 'better' ? 'is getting better' : h.verdict === 'worse' ? 'is getting worse' : 'is mixed'}
          <span class="sub">${escapeHtml(h.span)}</span></span></button>
        <ul>${h.findings.map(f => `<li class="${f.verdict}">${escapeHtml(f.text)}</li>`).join('')}</ul>
      </div>`).join('')}</div>` : ''}`;
}