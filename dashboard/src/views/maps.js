// Maps: win rate by map type, every map sortable by any stat, a detail panel
// for one map, and the account's best maps per stat.

import { view, PERIODS, periodPhrase, MAP_TYPES, mapTypeOf, filterRows, isHealerRow, statUnit, rateAverage, usableRows, average } from '../state.js';
import { historyFor, heroPortrait, outcomeBadge, mapImage, mapThumb, didWin } from '../data.js';
import { matchAwards } from '../awards.js';
import { gamePlaystyle } from '../playstyle.js';
import { extractMapName, getHeroRole } from '../heroData.js';
import { destroyCharts } from '../charts.js';
import { escapeHtml, formatStat, formatPct, plural, round, formatDuration } from '../util.js';
import { navigate } from '../nav.js';
import {
  MIN_GAMES, groupBy, summarise, statColumns, sortSummaries, sortableHeader, wireSortable,
  rankingList, wireRankings, cardHead, winBar, emptyState, noGamesMessage,
} from './common.js';

// The table shows the top 10 by default, like Heroes shows 8: with all 31
// maps listed, the rankings underneath started a whole screen further down.
const TOP = 10;
let selectedMap = null;
let showAll = false;
let reveal = false;   // opened from elsewhere: show it once, even past the top 10
const sort = { key: 'games', dir: 'desc' };

export function selectMap(map) { selectedMap = map; showAll = false; reveal = true; }

export function renderMaps() {
  destroyCharts('maps');
  const host = document.getElementById('mapsBody');
  const rows = filterRows(historyFor(view.account));
  if (!rows.length) { host.innerHTML = emptyState(noGamesMessage()); return; }

  const columns = [{ key: 'type', label: 'Type', value: () => null, cell: s => `<span class="pill">${escapeHtml(mapTypeOf(s.key))}</span>` }, ...statColumns()];
  const summaries = sortSummaries([...groupBy(rows, r => extractMapName(r.match.Map))].map(([k, v]) => summarise(k, v)), columns, sort);
  if (selectedMap && !summaries.some(s => s.key === selectedMap)) selectedMap = null;
  if (!selectedMap) selectedMap = summaries.slice().sort((a, b) => b.games - a.games)[0].key;
  // A map picked from elsewhere stays on screen: past the top 10, the list opens up.
  if (reveal && summaries.findIndex(s => s.key === selectedMap) >= TOP) showAll = true;
  reveal = false;
  const expanded = showAll;
  const visible = expanded ? summaries : summaries.slice(0, TOP);

  const types = MAP_TYPES.map(t => summarise(t, rows.filter(r => mapTypeOf(r.match.Map) === t))).filter(t => t.games);
  const ranked = summaries.filter(s => s.games >= MIN_GAMES);
  const rankings = rankingSpecs(ranked);

  host.innerHTML = `
    <section class="card typeCard">
      ${cardHead('Win rate by map type', `${escapeHtml(periodPhrase())}`)}
      <div class="typeGrid">${types.map(t => `
        <div class="typeTile">
          <span class="typeName">${escapeHtml(t.key)}</span>
          <span class="typeWin">${formatPct(t.winPct)}</span>
          ${winBar(t.winPct)}
          <span class="sub">${t.wins}W ${t.losses}L · ${plural(t.games, 'game')}</span>
          <span class="sub">${formatStat('Damage', t.stats.Damage)} dmg · ${formatStat('Deaths', t.stats.Deaths)} deaths <span class="unit">${escapeHtml(statUnit('Damage'))}</span></span>
        </div>`).join('')}</div>
    </section>

    <div class="splitLayout">
      <div class="mainCol">
      <div class="card tableCard">
        <table class="statTable">
          <thead>${sortableHeader('Map', columns, sort)}</thead>
          <tbody>${visible.map(s => `
            <tr class="pickable ${s.key === selectedMap ? 'picked' : ''}" data-map="${escapeHtml(s.key)}">
              <td><span class="heroCell">${mapThumb(s.key, 40)}${escapeHtml(s.key)}</span></td>${columns.map(c => `<td>${c.cell(s)}</td>`).join('')}
            </tr>`).join('')}</tbody>
        </table>
        ${summaries.length > TOP ? `<button class="ghost showMore" id="mapShowAll" type="button">
          ${expanded ? `Show top ${TOP}` : `Show all ${summaries.length} maps`}</button>` : ''}
      </div>
      <!-- The rankings sit under the table, beside the map panel, rather than
           below both: the panel is the taller of the two, and underneath it
           they started a long way down the page. -->
      <div class="sectionHead"><div><h2>Best maps</h2>
        <p class="sub">Maps with ${MIN_GAMES}+ games in ${escapeHtml(periodPhrase())}. Click one to open it.</p></div></div>
      ${ranked.length < 2 ? emptyState(`Not enough maps with ${MIN_GAMES}+ games to rank yet.`) : `
      <div class="rankGrid">${rankings.map(r => rankingList(r)).join('')}</div>`}
      </div>
      <div class="card detailCard">${detailHtml(summaries.find(s => s.key === selectedMap))}</div>
    </div>`;

  wireSortable(host, columns.filter(c => c.key !== 'type'), sort, renderMaps);
  host.querySelectorAll('tr[data-map]').forEach(tr => tr.addEventListener('click', () => { selectedMap = tr.dataset.map; renderMaps(); }));
  const more = host.querySelector('#mapShowAll');
  if (more) more.addEventListener('click', () => { showAll = !expanded; renderMaps(); });
  host.querySelectorAll('[data-match]').forEach(el => el.addEventListener('click', () => navigate('matches', { matchId: el.dataset.match })));
  host.querySelectorAll('[data-hero]').forEach(el => el.addEventListener('click', () => navigate('heroes', { hero: el.dataset.hero })));

  wireRankings(host, map => { selectedMap = map; reveal = true; renderMaps(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
}

function rankingSpecs(ranked) {
  const by = (stat, low = false, keep = () => true) => ranked.filter(s => s.stats[stat] !== null && keep(s))
    .sort((a, b) => (low ? a.stats[stat] - b.stats[stat] : b.stats[stat] - a.stats[stat])).slice(0, 8)
    .map(s => ({ label: s.key, value: s.stats[stat], sub: `${mapTypeOf(s.key)} · ${plural(s.games, 'game')}` }));
  return [
    { id: 'rmWin', stat: 'WinRate', title: 'Best win rate', sub: 'Decided games only',
      items: ranked.filter(s => s.winPct !== null).sort((a, b) => b.winPct - a.winPct).slice(0, 8)
        .map(s => ({ label: s.key, value: s.winPct, sub: `${s.wins}W ${s.losses}L` })) },
    { id: 'rmDamage', stat: 'Damage', title: 'Most damage', sub: statUnit('Damage'), items: by('Damage') },
    { id: 'rmElims', stat: 'Elims', title: 'Most eliminations', sub: statUnit('Elims'), items: by('Elims') },
    { id: 'rmAssists', stat: 'Assists', title: 'Most assists', sub: statUnit('Assists'), items: by('Assists') },
    // Healing from support games, and only on maps with 3+ of them.
    { id: 'rmHealing', stat: 'Healing', title: 'Most healing', sub: `${statUnit('Healing')} · support games`,
      items: by('Healing', false, s => s.rows.filter(isHealerRow).length >= MIN_GAMES) },
    { id: 'rmDeaths', stat: 'Deaths', title: 'Fewest deaths', sub: statUnit('Deaths'), low: true, items: by('Deaths', true) },
  ].filter(r => r.items.length);
}

function detailHtml(s) {
  if (!s) return '<p class="empty">Pick a map.</p>';
  const heroes = [...groupBy(s.rows, r => r.player.Hero || 'Unknown')].map(([k, v]) => summarise(k, v))
    .sort((a, b) => b.games - a.games).slice(0, 6);
  const recent = s.rows.slice().reverse().slice(0, 5);
  const img = mapImage(s.key);
  return `${img ? `<div class="mapBanner" style="--map-img:url(${img})"></div>` : ''}<div class="detailHead"><div>
      <h2>${escapeHtml(s.key)}</h2>
      <p class="sub"><span class="pill">${escapeHtml(mapTypeOf(s.key))}</span> ${plural(s.games, 'game')} · ${formatPct(s.winPct)} win rate (${s.wins}W ${s.losses}L)</p>
    </div></div>
    ${statGrid(s)}
    <h3 class="detailTitle">Heroes on ${escapeHtml(s.key)} <span class="unit">${escapeHtml(statUnit('Elims'))}</span></h3>
    <div class="miniList">${heroes.map(h => `<button class="listRow heroMapRow" type="button" data-hero="${escapeHtml(h.key)}">
        ${heroPortrait(h.key, 32)}<span class="listMain"><span class="listName">${escapeHtml(h.key)}</span>
        <span class="listMeta">${plural(h.games, 'game')}</span></span>
        ${heroStatLine(h)}
        <span class="listWin">${formatPct(h.winPct)}${winBar(h.winPct)}</span></button>`).join('')}</div>
    <h3 class="detailTitle">Latest games here</h3>
    <div class="recentGames">${recent.map(recentGame).join('')}</div>`;
}

// A hero's averages on this map, in the chosen unit: eliminations / assists /
// deaths, then damage, healing (support games) and mitigation (tanks).
function heroStatLine(h) {
  const v = stat => h.stats[stat];
  const vol = [['Damage', 'dmg'], ['Healing', 'heal'], ['Mitigated', 'mit']]
    .filter(([stat]) => v(stat) !== null && (stat !== 'Mitigated' || getHeroRole(h.key) === 'Tank') && (stat !== 'Healing' || v(stat) > 0))
    .map(([stat, label]) => `<span><b>${formatStat(stat, v(stat))}</b> ${label}</span>`).join('');
  const kda = ['Elims', 'Assists', 'Deaths'].map(stat => (v(stat) === null ? '&mdash;' : formatStat(stat, v(stat)))).join('<i>/</i>');
  return `<span class="heroMapStats"><span class="hmKda">${kda}</span><span class="hmVol">${vol}</span></span>`;
}

// The numbers that are the role's job, for one game: damage for everyone,
// plus healing for a support or mitigation for a tank.
const ROLE_VOLUME = {
  DPS: [['Damage', 'dmg']],
  Support: [['Damage', 'dmg'], ['Healing', 'heal']],
  Tank: [['Damage', 'dmg'], ['Mitigated', 'mit']],
};
function volumeLine(p) {
  const role = ROLE_VOLUME[p.Role] ? p.Role : (getHeroRole(p.Hero) || 'DPS');
  return (ROLE_VOLUME[role] || ROLE_VOLUME.DPS).map(([stat, label]) =>
    `<span><b>${round(Number(p[stat]) || 0)}</b> ${label}</span>`).join('');
}

// Six stats in a 3x2 grid: the number in the chosen unit, and underneath the
// other reading - your average per game (or per 10 minutes when the unit is
// already per match). Healing counts support games only, mitigation tank
// games only; a stat with no such games here shows a dash.
const GRID_STATS = [
  ['Elims', 'Eliminations'], ['Assists', 'Assists'], ['Deaths', 'Deaths'],
  ['Damage', 'Damage'], ['Healing', 'Healing'], ['Mitigated', 'Mitigation'],
];
function statGrid(s) {
  const poolFor = stat => (stat === 'Healing' ? s.rows.filter(isHealerRow)
    : stat === 'Mitigated' ? s.rows.filter(r => r.player.Role === 'Tank') : s.rows);
  return `<div class="statGrid">${GRID_STATS.map(([stat, label]) => {
    const pool = poolFor(stat);
    const main = pool.length ? rateAverage(usableRows(pool), stat) : null;
    const perGame = pool.length ? average(pool.map(r => Number(r.player[stat]) || 0)) : null;
    const per10Avg = pool.length ? rateAverage(pool.filter(r => r.match.DurationSeconds), stat) : null;
    const second = view.rateMode === 'match'
      ? (per10Avg === null ? '' : `${formatStat(stat, per10Avg)} per 10 min`)
      : (perGame === null ? '' : `${formatStat(stat, perGame)} a game`);
    const note = stat === 'Healing' ? 'support games' : stat === 'Mitigated' ? 'tank games' : '';
    return `<div class="statCell"${note ? ` title="From ${note} only"` : ""}>
        <span class="label">${escapeHtml(label)} <span class="unit">${escapeHtml(statUnit(stat))}</span></span>
        <b>${main === null ? '&mdash;' : formatStat(stat, main)}</b>
        <span class="sub">${main === null ? (note ? `no ${note} here` : '') : escapeHtml(second)}</span>
      </div>`;
  }).join('')}</div>`;
}

// A latest game: hero, score, when and how long, the headline number, and any
// MVP / playstyle tag, with the result as a coloured edge and a badge.
function recentGame(r) {
  const p = r.player, m = r.match;
  const won = didWin(m.Outcome, p.Team);
  const awards = matchAwards(m);
  const style = gamePlaystyle(p, m.DurationSeconds);
  const tags = [
    ...(awards.mvp === p.Slot ? ['<span class="tag mvp">MVP</span>'] : []),
    ...(style ? [`<span class="tag style" title="${escapeHtml(style.profile)}">${escapeHtml(style.name)}</span>`] : []),
  ];
  const when = new Date(m.Timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `<button class="recentGame ${won === null ? 'unknown' : won ? 'win' : 'loss'}" type="button" data-match="${escapeHtml(m.Id)}">
      ${heroPortrait(p.Hero, 40)}
      <span class="rgMain">
        <span class="rgScore">${p.Elims}<i>/</i>${p.Assists}<i>/</i>${p.Deaths}</span>
        <span class="sub">${escapeHtml(p.Hero)} · ${escapeHtml(when)}${m.DurationSeconds ? ` · ${formatDuration(m.DurationSeconds)}` : ''}</span>
      </span>
      <span class="rgSide">
        <span class="rgVolume">${volumeLine(p)}</span>
        ${tags.length ? `<span class="rgTags">${tags.join('')}</span>` : ''}
      </span>
      ${outcomeBadge(m.Outcome, p.Team)}
    </button>`;
}
