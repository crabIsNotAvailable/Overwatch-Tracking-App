// Pieces several views share: the stat tiles, chart cards, grouping rows,
// and sortable stat tables.

import {
  view, PERIODS, periodPhrase, STATS, SHORT_STAT, RATE_MODES, rateAverage, usableRows, isHealerRow, winRate,
  statUnit, average,
} from '../state.js';
import { STAT_SLOT } from '../charts.js';
import { escapeHtml, formatStat, formatPct, plural, ARROW_ICON } from '../util.js';

export const MIN_GAMES = 3;   // below this, a hero's or map's averages are too noisy to rank

export function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const r of rows) {
    const key = keyOf(r) || 'Unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return groups;
}

// Everything a table row or ranking needs about one group of games.
export function summarise(key, rows) {
  const usable = usableRows(rows);
  const wr = winRate(rows);
  const stats = {};
  for (const s of STATS) stats[s] = rateAverage(usable, s);
  // Healing is averaged over support games only, like the tiles.
  const healer = usable.filter(isHealerRow);
  stats.Healing = healer.length ? rateAverage(healer, 'Healing') : null;
  return { key, rows, games: rows.length, winPct: wr.pct, wins: wr.wins, losses: wr.losses, stats };
}

export function emptyState(message) {
  return `<div class="card emptyCard"><p class="empty">${message}</p></div>`;
}

export function noGamesMessage() {
  const scope = [view.mapType && `${view.mapType} maps`, view.role && `${view.role} games`].filter(Boolean).join(', ');
  return `No games ${scope ? `(${escapeHtml(scope)}) ` : ''}in ${escapeHtml(periodPhrase())}.` +
    (view.periodPick ? ' Pick another one with the arrow on the bar at the bottom.' : view.period !== 'all' ? ' Try a longer period in the bar at the bottom.' : '');
}

export function tilesHtml(rows) {
  const wr = winRate(rows);
  const usable = usableRows(rows);
  const healer = usable.filter(isHealerRow);
  const elims = average(rows.map(r => r.player.Elims));
  const assists = average(rows.map(r => r.player.Assists));
  const deaths = average(rows.map(r => r.player.Deaths));
  const unit = RATE_MODES[view.rateMode].unit;
  const basis = view.rateMode === 'per10' ? `${usable.length} of ${rows.length} timed` : plural(usable.length, 'match');
  return `<div class="tiles">
      <div class="tile"><div class="label">Matches</div><div class="value">${rows.length}</div>
        <div class="note">${escapeHtml(periodPhrase())}</div></div>
      <div class="tile"><div class="label">Win rate</div><div class="value">${formatPct(wr.pct)}</div>
        <div class="note">${wr.wins}W ${wr.losses}L${wr.unknown ? ` · ${wr.unknown} unknown` : ''}</div></div>
      <div class="tile"><div class="label">(Elims + assists) per death</div>
        <div class="value">${(deaths ? (elims + assists) / deaths : elims + assists).toFixed(2)}</div>
        <div class="note">${elims.toFixed(1)} / ${assists.toFixed(1)} / ${deaths.toFixed(1)} avg</div></div>
      <div class="tile"><div class="label">Damage ${escapeHtml(unit)}</div>
        <div class="value">${formatStat('Damage', rateAverage(usable, 'Damage'))}</div><div class="note">${basis}</div></div>
      ${healer.length ? `<div class="tile"><div class="label">Healing ${escapeHtml(unit)}</div>
        <div class="value">${formatStat('Healing', rateAverage(healer, 'Healing'))}</div>
        <div class="note">${plural(healer.length, 'support game')}</div></div>` : ''}
      <div class="tile"><div class="label">Deaths ${escapeHtml(statUnit('Deaths'))}</div>
        <div class="value">${formatStat('Deaths', rateAverage(usable, 'Deaths'))}</div><div class="note">${basis}</div></div>
    </div>`;
}

// Title and subtitle are HTML, so they share the page's type; a legend only
// for multi-series charts - one series is named by its title.
export function chartCard(canvasId, title, sub, legendStats = null) {
  const legend = legendStats
    ? `<div class="legend">${legendStats.map(stat =>
        `<span><i style="background:var(--series-${STAT_SLOT[stat] + 1})"></i>${escapeHtml(stat)}</span>`).join('')}</div>`
    : '';
  return `<div class="chartCard">
      <div class="cardHead">
        <div><h3 class="cardTitle">${escapeHtml(title)}</h3><p class="cardSub">${escapeHtml(sub)}</p></div>
        ${legend}
      </div>
      <div class="chartBox"><canvas id="${canvasId}"></canvas></div>
    </div>`;
}

// A "best X" ranking as a list rather than a bar chart: position, the hero's
// portrait (heroes only), name, a slim bar and the value, each row clickable.
// For "fewest" rankings the best (lowest) value gets the longest bar.
// `portrait(label)` returns the icon HTML, or omit it for no icon.
export function rankingList({ title, sub, items, stat, low = false, portrait = null }) {
  const colour = stat === 'WinRate' ? 'var(--accent)' : `var(--series-${(STAT_SLOT[stat] ?? 0) + 1})`;
  const values = items.map(i => i.value);
  const max = Math.max(...values), min = Math.min(...values);
  const width = v => Math.max(4, Math.round((low ? (v ? min / v : 1) : (max ? v / max : 0)) * 100));
  const show = v => (stat === 'WinRate' ? formatPct(v) : formatStat(stat, v));
  return `<div class="card rankCard">
      <div class="cardHead"><div><h3 class="cardTitle">${escapeHtml(title)}</h3><p class="cardSub">${escapeHtml(sub)}</p></div></div>
      <ol class="rankList">${items.map((it, i) => `
        <li><button class="rankRow ${i === 0 ? 'top' : ''}" type="button" data-rank-pick="${escapeHtml(it.label)}" title="${escapeHtml(it.sub || '')}">
          <span class="rankPos">${i + 1}</span>
          ${portrait ? portrait(it.label) : ''}
          <span class="rankMain">
            <span class="rankName">${escapeHtml(it.label)}</span>
            <span class="rankBar"><i style="width:${width(it.value)}%;background:${colour}"></i></span>
          </span>
          <span class="rankVal"><b>${show(it.value)}</b><span class="sub">${escapeHtml(it.sub || '')}</span></span>
        </button></li>`).join('')}
      </ol>
    </div>`;
}

export function wireRankings(host, onPick) {
  host.querySelectorAll('[data-rank-pick]').forEach(b => b.addEventListener('click', () => onPick(b.dataset.rankPick)));
}
export function cardHead(title, sub = '', goTab = null, goLabel = '') {
  return `<div class="cardHead">
      <div><h3 class="cardTitle">${escapeHtml(title)}</h3>${sub ? `<p class="cardSub">${escapeHtml(sub)}</p>` : ''}</div>
      ${goTab ? `<button class="arrowBtn" type="button" data-go="${goTab}" title="${escapeHtml(goLabel)}" aria-label="${escapeHtml(goLabel)}">${ARROW_ICON}</button>` : ''}
    </div>`;
}

export function winBar(pct) {
  if (pct === null) return '<span class="winBar empty"></span>';
  return `<span class="winBar"><i style="width:${Math.max(2, pct)}%"></i></span>`;
}

// ---------------------------------------------------------------------------
// Sortable stat tables
// ---------------------------------------------------------------------------

// columns: [{ key, label, unit?, value(s) -> number|null, cell(s) -> html, lowIsGood? }]
export function statColumns() {
  return [
    { key: 'games', label: 'Games', value: s => s.games, cell: s => s.games },
    { key: 'winPct', label: 'Win rate', value: s => s.winPct,
      cell: s => `${formatPct(s.winPct)} <span class="muted">${s.wins}-${s.losses}</span>` },
    ...STATS.map(stat => ({
      key: stat, label: SHORT_STAT[stat], unit: statUnit(stat), value: s => s.stats[stat],
      cell: s => formatStat(stat, s.stats[stat]), lowIsGood: stat === 'Deaths',
    })),
  ];
}

export function sortSummaries(list, columns, sort) {
  const col = columns.find(c => c.key === sort.key) || columns[0];
  return list.slice().sort((a, b) => {
    const va = col.value(a), vb = col.value(b);
    if (va === null && vb === null) return b.games - a.games;
    if (va === null) return 1;
    if (vb === null) return -1;
    return sort.dir === 'asc' ? va - vb : vb - va;
  });
}

export function sortableHeader(firstLabel, columns, sort) {
  const arrow = key => (sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
  return `<tr><th>${escapeHtml(firstLabel)}</th>${columns.map(c =>
    `<th class="sortable${sort.key === c.key ? ' sorted' : ''}" data-sort="${c.key}" title="Sort by ${escapeHtml(c.label)}">${escapeHtml(c.label)}${c.unit ? ` <span class="unit">${escapeHtml(c.unit)}</span>` : ''}${arrow(c.key)}</th>`).join('')}</tr>`;
}

// Clicking a header sorts by it; clicking it again flips the direction.
// Deaths sort lowest-first on the first click, since fewer is better.
export function wireSortable(host, columns, sort, rerender) {
  host.querySelectorAll('th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const col = columns.find(c => c.key === th.dataset.sort);
      if (sort.key === col.key) sort.dir = sort.dir === 'asc' ? 'desc' : 'asc';
      else { sort.key = col.key; sort.dir = col.lowIsGood ? 'asc' : 'desc'; }
      rerender();
    });
  });
}
