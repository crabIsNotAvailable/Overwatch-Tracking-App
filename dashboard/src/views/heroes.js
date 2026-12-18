// Heroes: every hero the account played in the period, sortable by any stat;
// a detail panel for one hero, including how the account compares with
// everyone else who played that hero in the same matches; and rankings of
// the account's best heroes per stat.

import { view, PERIODS, periodPhrase, filterRows, passesScope, inPeriod, usableRows, isHealerRow, rateAverage, statUnit, statPhrase, RATE_MODES } from '../state.js';
import { historyFor, allRows, heroPortrait } from '../data.js';
import { getHeroRole } from '../heroData.js';
import { bucketRows, lineChart, destroyCharts } from '../charts.js';
import { escapeHtml, formatStat, formatPct, capitalise, plural } from '../util.js';
import { navigate } from '../nav.js';
import {
  MIN_GAMES, groupBy, summarise, statColumns, sortSummaries, sortableHeader, wireSortable,
  chartCard, rankingList, wireRankings, emptyState, noGamesMessage,
} from './common.js';

const TOP = 8;
let selectedHero = null;
let showAll = false;
// Set when a hero is opened from elsewhere: if it's past the top 8 the list
// opens once to show it. Afterwards the button alone decides, so 'Show top 8'
// always collapses, even with a lower hero picked.
let reveal = false;
const sort = { key: 'games', dir: 'desc' };

// From another tab: land here with this hero picked and in view.
export function selectHero(hero) {
  selectedHero = hero;
  showAll = false;
  reveal = true;
}

export function renderHeroes() {
  destroyCharts('heroes');
  const host = document.getElementById('heroesBody');
  const rows = filterRows(historyFor(view.account));
  if (!rows.length) { host.innerHTML = emptyState(noGamesMessage()); return; }

  const columns = statColumns();
  const summaries = sortSummaries([...groupBy(rows, r => r.player.Hero || 'Unknown')].map(([k, v]) => summarise(k, v)), columns, sort);
  if (selectedHero && !summaries.some(s => s.key === selectedHero)) selectedHero = null;
  if (!selectedHero) selectedHero = summaries.slice().sort((a, b) => b.games - a.games)[0].key;

  // The picked hero is always on screen: if the sort puts it past the top 8,
  // the list opens up rather than hiding it.
  const selectedIndex = summaries.findIndex(s => s.key === selectedHero);
  if (reveal && selectedIndex >= TOP) showAll = true;
  reveal = false;
  const expanded = showAll;
  const visible = expanded ? summaries : summaries.slice(0, TOP);

  const ranked = summaries.filter(s => s.games >= MIN_GAMES);
  const rankings = rankingSpecs(ranked);

  // One grid: table and hero panel share the first row, so they are the same
  // height while the list is at its top 8 (expanded, the panel keeps its own
  // height); the rankings sit under the table in the left column.
  host.innerHTML = `
    <div class="heroGrid ${expanded ? 'expanded' : ''}">
      <div class="card tableCard">
        <table class="statTable">
          <thead>${sortableHeader('Hero', columns, sort)}</thead>
          <tbody>${visible.map(s => `
            <tr class="pickable ${s.key === selectedHero ? 'picked' : ''}" data-hero="${escapeHtml(s.key)}">
              <td><span class="heroCell">${heroPortrait(s.key, 26)}${escapeHtml(s.key)}</span></td>
              ${columns.map(c => `<td>${c.cell(s)}</td>`).join('')}
            </tr>`).join('')}</tbody>
        </table>
        ${summaries.length > TOP ? `<button class="ghost showMore" id="heroShowAll" type="button">
          ${expanded ? `Show top ${TOP}` : `Show all ${summaries.length} heroes`}</button>` : ''}
      </div>
      <div class="card detailCard" id="heroDetail">${detailHtml(summaries.find(s => s.key === selectedHero))}</div>
      <div class="rankSection">
        <div class="sectionHead"><div><h2>Top performers</h2>
          <p class="sub">Your heroes with ${MIN_GAMES}+ games in ${escapeHtml(periodPhrase())}. Click one to open it.</p></div></div>
        ${ranked.length < 2 ? emptyState(`Not enough heroes with ${MIN_GAMES}+ games to rank yet.`) : `
        <div class="rankGrid three">${rankings.map(r => rankingList({ ...r, portrait: hero => heroPortrait(hero, 30) })).join('')}</div>`}
      </div>
    </div>`;

  wireSortable(host, columns, sort, renderHeroes);
  host.querySelectorAll('tr[data-hero]').forEach(tr => tr.addEventListener('click', () => { selectedHero = tr.dataset.hero; renderHeroes(); }));
  const more = host.querySelector('#heroShowAll');
  if (more) more.addEventListener('click', () => { showAll = !expanded; renderHeroes(); });
  wireRankings(host, hero => { selectedHero = hero; reveal = true; renderHeroes(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

  drawDetailChart(summaries.find(s => s.key === selectedHero));
}
function rankingSpecs(ranked) {
  const by = (stat, { low = false, healerOnly = false } = {}) => ranked
    .filter(s => s.stats[stat] !== null && (!healerOnly || s.rows.some(isHealerRow)))
    .sort((a, b) => (low ? a.stats[stat] - b.stats[stat] : b.stats[stat] - a.stats[stat]))
    .slice(0, 8)
    .map(s => ({ label: s.key, value: s.stats[stat], sub: plural(s.games, 'game') }));
  const unit = stat => statUnit(stat);
  return [
    { id: 'rkDamage', stat: 'Damage', title: 'Most damage', sub: unit('Damage'), items: by('Damage') },
    { id: 'rkElims', stat: 'Elims', title: 'Most eliminations', sub: unit('Elims'), items: by('Elims') },
    { id: 'rkAssists', stat: 'Assists', title: 'Most assists', sub: unit('Assists'), items: by('Assists') },
    { id: 'rkDeaths', stat: 'Deaths', title: 'Fewest deaths', sub: unit('Deaths'), low: true, items: by('Deaths', { low: true }) },
    { id: 'rkHealing', stat: 'Healing', title: 'Most healing', sub: `${unit('Healing')} · support games`, items: by('Healing', { healerOnly: true }) },
    { id: 'rkWin', stat: 'WinRate', title: 'Best win rate', sub: 'Decided games only',
      items: ranked.filter(s => s.winPct !== null).sort((a, b) => b.winPct - a.winPct).slice(0, 8)
        .map(s => ({ label: s.key, value: s.winPct, sub: `${s.wins}W ${s.losses}L` })) },
  ].filter(r => r.items.length);
}

// How the account's averages on this hero compare with every other player on
// the same hero in matches inside the same filters. Most of those players are
// strangers from the same lobbies, so it reads as "for this hero, at this
// level, am I above or below the others who play it".
// Always five rows tall - four shared stats plus healing (supports) or
// mitigation (tanks) - with blank filler rows otherwise, so the hero panel
// keeps the same height whichever hero is picked.
const COMPARE_ROWS = 5;
function comparisonHtml(s) {
  const others = allRows().filter(r => r.player.Hero === s.key && r.player.Name !== view.account && passesScope(r) && inPeriod(r));
  const enough = others.length >= MIN_GAMES;
  const mine = usableRows(s.rows), theirs = usableRows(others);
  const stats = ['Elims', 'Assists', 'Deaths', 'Damage', ...(s.rows.some(isHealerRow) ? ['Healing'] : []), ...(getHeroRole(s.key) === 'Tank' ? ['Mitigated'] : [])];
  const rows = stats.map(stat => {
    const a = stat === 'Healing' ? rateAverage(mine.filter(isHealerRow), stat) : rateAverage(mine, stat);
    const b = !enough ? null : stat === 'Healing' ? rateAverage(theirs.filter(isHealerRow), stat) : rateAverage(theirs, stat);
    if (a === null) return '';
    if (b === null || !b) {
      return `<tr><td>${escapeHtml(stat)} <span class="unit">${escapeHtml(statUnit(stat))}</span></td>
        <td><b>${formatStat(stat, a)}</b></td><td>&mdash;</td><td></td></tr>`;
    }
    return compareRow(stat, a, b);
  }).filter(Boolean);
  while (rows.length < COMPARE_ROWS) rows.push('<tr class="filler" aria-hidden="true"><td colspan="4">&nbsp;</td></tr>');
  return `<table class="compareTable">
      <thead><tr><th></th><th>You</th><th>Others</th><th></th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <p class="sub compareNote">${enough ? `Others: ${plural(others.length, 'game')} by other players on ${escapeHtml(s.key)} in your matches.`
      : `Not enough other ${escapeHtml(s.key)} players in these matches to compare with yet.`}</p>`;
}

function compareRow(stat, a, b) {
  const diff = (a - b) / b * 100;
  const better = stat === 'Deaths' ? diff < 0 : diff > 0;
  const tag = Math.abs(diff) < 5 ? '<span class="delta same">about the same</span>'
    : `<span class="delta ${better ? 'good' : 'bad'}">${Math.abs(Math.round(diff))}% ${diff > 0 ? 'higher' : 'lower'}</span>`;
  return `<tr><td>${escapeHtml(stat)} <span class="unit">${escapeHtml(statUnit(stat))}</span></td>
    <td><b>${formatStat(stat, a)}</b></td><td>${formatStat(stat, b)}</td><td>${tag}</td></tr>`;
}

function detailHtml(s) {
  if (!s) return '<p class="empty">Pick a hero.</p>';
  const role = getHeroRole(s.key) || 'Unknown role';
  return `<div class="detailHead">${heroPortrait(s.key, 56)}
      <div><h2>${escapeHtml(s.key)}</h2><p class="sub">${escapeHtml(role)} · ${plural(s.games, 'game')} · ${formatPct(s.winPct)} win rate (${s.wins}W ${s.losses}L)</p></div>
    </div>
    <h3 class="detailTitle">You vs everyone else on ${escapeHtml(s.key)}</h3>
    ${comparisonHtml(s)}
    ${chartCard('heroForm', `Form on ${s.key}`, capitalise(`${RATE_MODES[view.rateMode].phrase}`), ['Elims', 'Assists', 'Deaths'])}`;
}

function drawDetailChart(s) {
  if (!s) return;
  const buckets = bucketRows(usableRows(s.rows), PERIODS[view.period].bucket);
  lineChart('heroes', 'heroForm', buckets, [{ stat: 'Elims', label: 'Elims' }, { stat: 'Assists', label: 'Assists' }, { stat: 'Deaths', label: 'Deaths' }],
    { trend: view.trendLines, onPick: b => navigate('matches', { matchId: b.row.match.Id }) });
}
