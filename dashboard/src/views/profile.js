// Profile: what kind of player this is. A player card with the headline
// playstyle, every playstyle and trait the numbers support, the account
// against the lobby in each role, trends month by month (or week by week),
// maps and roles, and a page of odd facts - streaks, sessions, time of day,
// friends, records.
//
// It ignores every filter bar on purpose - period, map type, role and unit:
// a playstyle is read off all your games, per 10 minutes. Both bars are
// hidden on this tab (app.js).

import { view, winRate, rateAverage, usableRows, isHealerRow, statUnit, mapTypeOf, MAP_TYPES } from '../state.js';
import { historyFor, allRows, heroPortrait, accountAvatar, mapThumb } from '../data.js';
import { extractMapName } from '../heroData.js';
import { playerProfile, roleBenchmarks, sessions, PLAYSTYLES } from '../playstyle.js';
import { bucketRows } from '../charts.js';
import { escapeHtml, formatStat, formatPct, plural, round } from '../util.js';
import { navigate } from '../nav.js';
import { trendsHtml } from './trends.js';
import { emptyState, groupBy } from './common.js';

let trendMode = 'month';

const ROLE_STATS = {
  Tank: ['Elims', 'Assists', 'Deaths', 'Damage', 'Mitigated'],
  DPS: ['Elims', 'Assists', 'Deaths', 'Damage'],
  Support: ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing'],
};
const STAT_NAME = { Elims: 'Eliminations', Assists: 'Assists', Deaths: 'Deaths', Damage: 'Damage', Healing: 'Healing', Mitigated: 'Mitigated' };

export function renderProfile() {
  // The shared helpers read the unit and filters off `view`; for this page
  // they're pinned to all games, per 10 minutes, and put back afterwards
  // without being saved.
  const saved = { rateMode: view.rateMode, mapType: view.mapType, role: view.role };
  Object.assign(view, { rateMode: 'per10', mapType: '', role: '' });
  try { draw(); } finally { Object.assign(view, saved); }
}

function draw() {
  const host = document.getElementById('profileBody');
  const rows = historyFor(view.account);
  if (rows.length < 5) { host.innerHTML = emptyState('Not enough games yet to say much.'); return; }
  const prof = playerProfile(rows, allRows());
  const benches = roleBenchmarks(rows);

  host.innerHTML = `
    ${playerCard(rows, prof, benches)}
    ${section('Playstyle')}
    ${playstyleCards(prof)}
    ${allStylesTable(prof)}
    ${section('You vs the lobby')}
    <div class="benchGrid">${benches.map(benchCard).join('')}</div>
    <div class="sectionHead"><div><h2>Trends</h2>
      </div>
      <div class="segmented" id="trendModeSeg">
        <button class="chip ${trendMode === 'month' ? 'active' : ''}" type="button" data-mode="month">Months</button>
        <button class="chip ${trendMode === 'week' ? 'active' : ''}" type="button" data-mode="week">Weeks</button>
      </div></div>
    ${trendTable(rows)}
    ${trendsHtml(rows, trendMode)}
    ${section('Maps and roles')}
    <div class="factGrid">${mapRoleFacts(rows)}</div>
    ${section('By the numbers')}
    <div class="factGrid">${facts(rows)}</div>`;

  host.querySelectorAll('#trendModeSeg [data-mode]').forEach(b => b.addEventListener('click', () => { trendMode = b.dataset.mode; renderProfile(); }));
  host.querySelectorAll('[data-hero]').forEach(el => el.addEventListener('click', () => navigate('heroes', { hero: el.dataset.hero })));
  host.querySelectorAll('[data-map]').forEach(el => el.addEventListener('click', () => navigate('maps', { map: el.dataset.map })));
  host.querySelectorAll('[data-match]').forEach(el => el.addEventListener('click', () => navigate('matches', { matchId: el.dataset.match })));
}

// ---------------------------------------------------------------------------
// Maps and roles
// ---------------------------------------------------------------------------

const MIN_LIST = 5;

// A ranked list of clickable names with win rates: best (or worst) first.
//
// Ranked on a win rate that weighs in how much you've played it: every
// record is padded with PRIOR_GAMES games at your overall win rate before
// comparing. With a 60% average, 6W 2L (75%) counts as 67% and 22W 6L (79%)
// as 74% - so a hero only tops the list by winning a lot *and* often. The delta shown is that adjusted rate against
// your average, in points.
const PRIOR_GAMES = 10;
function rankedWins(groups, { attr, worst = false, portrait = false, count = 3, base }) {
  const p0 = (base.pct ?? 50) / 100;
  const items = groups.map(([key, rows]) => {
    const wr = winRate(rows), n = wr.wins + wr.losses;
    return { key, rows, wr, n, score: (wr.wins + PRIOR_GAMES * p0) / (n + PRIOR_GAMES) };
  })
    .filter(x => x.n >= MIN_LIST)
    .sort((a, b) => (worst ? a.score - b.score : b.score - a.score) || b.n - a.n)
    .filter(x => (worst ? x.score < p0 : x.score > p0))
    .slice(0, count);
  if (!items.length) return '<p class="sub">Nothing stands out from your average yet.</p>';
  return `<div class="recordList">${items.map(x => {
    const delta = Math.round((x.score - p0) * 100);
    return `
      <button class="recordRow" type="button" data-${attr}="${escapeHtml(x.key)}" title="Weighted for games played: ${Math.round(x.score * 100)}%. The number is points above or below your average win rate.">
        ${portrait ? heroPortrait(x.key, 30) : (mapThumb(x.key, 48) || `<span class="mapDot ${worst ? 'bad' : 'good'}"></span>`)}
        <span><b>${escapeHtml(x.key)}</b><span class="sub">${x.wr.wins}W ${x.wr.losses}L · ${formatPct(x.wr.pct)}</span></span>
        <span class="deltaBox"><b class="${worst ? 'bad' : 'good'}Text">${delta > 0 ? '+' : ''}${delta}</b><span class="sub">vs avg</span></span></button>`;
  }).join('')}</div>`;
}

function mapRoleFacts(rows) {
  const out = [];
  const byMap = [...groupBy(rows, r => extractMapName(r.match.Map))];
  const byHero = [...groupBy(rows.filter(r => r.player.Hero && r.player.Hero !== 'Unknown'), r => r.player.Hero)];
  const base = winRate(rows);

  out.push(factCard('Map types', 'Win rate per mode', winRows(MAP_TYPES.map(t => [t, rows.filter(r => mapTypeOf(r.match.Map) === t)]))));
  out.push(factCard('Home turf', 'Best maps, weighted for games played', rankedWins(byMap, { attr: 'map', base })));
  out.push(factCard('Nemesis maps', 'Worst maps, weighted for games played', rankedWins(byMap, { attr: 'map', worst: true, base })));

  // Each role: win rate, share of games, and the hero carrying it.
  const roleRows = ['Tank', 'DPS', 'Support'].map(role => {
    const rr = rows.filter(r => r.player.Role === role);
    const top = [...groupBy(rr, r => r.player.Hero || 'Unknown')].sort((a, b) => b[1].length - a[1].length)[0];
    return [role, rr, top ? top[0] : null];
  });
  out.push(factCard('Roles', 'Win rate per role, and your go-to hero in each', `<div class="winRows">${roleRows.map(([role, rr, hero]) => {
    const wr = winRate(rr), n = wr.wins + wr.losses;
    return `<div class="winRow roleRow ${n < 3 ? 'thin' : ''}"><span>${escapeHtml(role)}${hero ? `<button class="inlineHero" type="button" data-hero="${escapeHtml(hero)}" title="Most played: ${escapeHtml(hero)}">${heroPortrait(hero, 20)}</button>` : ''}</span>
      <span class="miniBar"><i style="width:${n ? wr.pct : 0}%"></i></span>
      <b>${n ? formatPct(wr.pct) : '&mdash;'}</b><span class="sub">${plural(rr.length, 'game')}</span></div>`;
  }).join('')}</div>`));
  out.push(factCard('Best heroes', 'Win rate weighted for games played', rankedWins(byHero, { attr: 'hero', portrait: true, base })));
  out.push(factCard('Toughest heroes', 'Win rate weighted for games played', rankedWins(byHero, { attr: 'hero', portrait: true, worst: true, base })));

  // Map type x role: which role wins where. Cells under 3 decided games fade.
  const ROLES3 = ['Tank', 'DPS', 'Support'];
  const cell = rr => { const wr = winRate(rr), n = wr.wins + wr.losses;
    return `<td class="${n < 3 ? 'thinCell' : ''}" title="${plural(rr.length, 'game')}">${n ? formatPct(wr.pct) : '&mdash;'}</td>`; };
  out.push(factCard('Roles by mode', 'Win rate for each role on each map type', `<table class="compactTable">
      <thead><tr><th></th>${ROLES3.map(r => `<th>${r}</th>`).join('')}</tr></thead>
      <tbody>${MAP_TYPES.map(t => `<tr><td>${t}</td>${ROLES3.map(r => cell(rows.filter(x => x.player.Role === r && mapTypeOf(x.match.Map) === t))).join('')}</tr>`).join('')}</tbody>
    </table>`));

  // Most-played map, and how many different maps.
  const mostMap = byMap.slice().sort((a, b) => b[1].length - a[1].length)[0];
  const perType = MAP_TYPES.map(t => [t, rows.filter(r => mapTypeOf(r.match.Map) === t).length]).sort((a, b) => b[1] - a[1])[0];
  out.push(factCard('Map pool', '', `<div class="bigFacts">
      <div><b>${byMap.length}</b><span>different maps played</span></div>
      <div><b title="${escapeHtml(mostMap[0])}">${mostMap[1].length}</b><span>games on ${escapeHtml(mostMap[0])}, your most played</span></div>
      <div><b>${Math.round(perType[1] / rows.length * 100)}%</b><span>of games on ${escapeHtml(perType[0])}</span></div></div>`));
  return out.join('');
}
const section = (title, sub = '') => `<div class="sectionHead"><div><h2>${escapeHtml(title)}</h2>${sub ? `<p class="sub">${escapeHtml(sub)}</p>` : ''}</div></div>`;

// ---------------------------------------------------------------------------
// The player card
// ---------------------------------------------------------------------------

// The stats each playstyle is about, for the "why" line under the headline.
const STYLE_STATS = {
  assassin: ['Elims', 'Deaths'], teamfighter: ['Elims', 'Assists'], berserker: ['Elims', 'Deaths'],
  demolisher: ['Damage'], glasscannon: ['Damage', 'Deaths'], medic: ['Healing'], combatmedic: ['Healing', 'Damage'],
  juggernaut: ['Mitigated'], guardian: ['Assists', 'Deaths'], bulletproof: ['Deaths'], survivor: ['Elims', 'Deaths'],
};
// How far into the lobby a stat ranks, with deaths turned round so higher is better.
// The signature stat in words: what it is, and how it reads against the role.
const SIGNATURE = {
  Deaths: { verb: 'dies less than' }, Elims: { verb: 'more eliminations than' }, Assists: { verb: 'more assists than' },
  Damage: { verb: 'out-damages' }, Healing: { verb: 'out-heals' }, Mitigated: { verb: 'blocks more than' },
};
const ROLE_PLURAL = { Tank: 'tanks', DPS: 'DPS', Support: 'supports' };
const betterThan = s => (s.youPct === null ? null : s.stat === 'Deaths' ? 100 - s.youPct : s.youPct);

function playerCard(rows, prof, benches) {
  const wr = winRate(rows);
  const first = new Date(rows[0].match.Timestamp).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const head = prof.earned[0];
  const chips = [...prof.earned.slice(1, 4).map(s => s.style.name), ...prof.traits.map(t => t.name)];
  const total = rows.length;
  const roles = ['Tank', 'DPS', 'Support'].map((r, i) => ({ r, n: prof.byRole[r], i })).filter(x => x.n);
  const benchOf = role => benches.find(b => b.role === role);

  // Main role, and the stat that ranks best in it.
  const mainRole = roles.slice().sort((a, b) => b.n - a.n)[0]?.r;
  const main = benchOf(mainRole);
  const signature = main && main.games ? main.stats.filter(s => ROLE_STATS[mainRole].includes(s.stat) && betterThan(s) !== null)
    .sort((a, b) => betterThan(b) - betterThan(a))[0] : null;

  // The headline's evidence, in the role you play most among those it counts in.
  let why = '';
  if (head) {
    const eligible = (head.style.roles || ['Tank', 'DPS', 'Support']).filter(r => benchOf(r)?.games);
    const role = eligible.sort((a, b) => benchOf(b).games - benchOf(a).games)[0];
    const stats = role ? benchOf(role).stats.filter(s => (STYLE_STATS[head.style.id] || []).includes(s.stat)) : [];
    // One sentence: how often, then the numbers behind it.
    const facts = stats.map(s => `<b>${formatStat(s.stat, s.you)}</b> ${STAT_NAME[s.stat].toLowerCase()} / 10m against the lobby's ${formatStat(s.stat, s.lobbyAvg)}`
      + ` (better than ${Math.round(betterThan(s))}% of ${escapeHtml(role)} games)`);
    why = `<p class="pcWhy">Earned in <b>${Math.round(head.rate * 100)}%</b> of your ${head.style.roles ? head.style.roles.join('/') + ' ' : ''}games,
        <b>${head.lift.toFixed(1)}x</b> as often as other players in the same roles${facts.length ? ` - as ${escapeHtml(role)}, ${facts.join(' and ')}` : ''}.</p>`;
  }

  return `<section class="card playerCard">
      <div class="pcWho">
        ${accountAvatar(view.account, 96)}
        <div>
          <h2 class="pcName">${escapeHtml(view.account)}</h2>
          <p class="sub">${plural(total, 'game')} since ${escapeHtml(first)}</p>
          <p class="pcRecord"><b>${formatPct(wr.pct)}</b> win rate <span class="sub">${wr.wins}W ${wr.losses}L</span></p>
          <div class="roleSplit" aria-label="Games per role">${roles.map(x =>
            `<span style="flex:${x.n};background:var(--series-${x.i + 1})" title="${x.r}: ${x.n} games"></span>`).join('')}</div>
          <p class="roleLegend">${roles.map(x => `<span><i style="background:var(--series-${x.i + 1})"></i>${x.r} ${Math.round(x.n / total * 100)}%</span>`).join('')}</p>
          ${signature ? `<p class="pcSignature" title="Per 10 minutes, among all ${escapeHtml(mainRole)} games in your lobbies"><span class="pcKicker">Signature stat:</span>
            <b>${SIGNATURE[signature.stat].verb} ${Math.round(betterThan(signature))}% of ${ROLE_PLURAL[mainRole]}</b></p>` : ''}
        </div>
      </div>
      <div class="pcStyle">
        <span class="pcKicker">Playstyle</span>
        ${head ? `<span class="pcHeadline">${escapeHtml(head.style.name)}</span>
          <p class="pcBlurb">${escapeHtml(head.style.blurb)}</p>${why}`
        : `<span class="pcHeadline">All-Rounder</span><p class="pcBlurb">No single profile stands out: you play close to the lobby's norm across the board.</p>`}
        ${chips.length ? `<div class="pcChips"><span class="sub">Also:</span>${chips.map(c => `<span class="styleChip">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="pcHeroes">
        <span class="pcKicker">Most played</span>
        ${prof.heroes.slice(0, 3).map(([hero, n]) => `<button class="pcHero" type="button" data-hero="${escapeHtml(hero)}">
          ${heroPortrait(hero, 44)}<span><b>${escapeHtml(hero)}</b><span class="sub">${plural(n, 'game')} · ${Math.round(n / total * 100)}%</span></span></button>`).join('')}
      </div>
    </section>`;
}
// ---------------------------------------------------------------------------
// Playstyles and traits
// ---------------------------------------------------------------------------

function playstyleCards(prof) {
  const cards = [
    ...prof.earned.map(s => `<div class="card styleCard">
        <span class="styleName">${escapeHtml(s.style.name)}</span>
        <span class="styleProfile">${escapeHtml(s.style.profile)}</span>
        <p>${escapeHtml(s.style.blurb)}</p>
        <p class="styleEvidence"><b>${Math.round(s.rate * 100)}%</b> of your ${s.style.roles ? s.style.roles.join('/') + ' ' : ''}games · <b>${s.lift.toFixed(1)}x</b> as often as other players in the same roles</p>
      </div>`),
    ...prof.traits.map(t => `<div class="card styleCard trait">
        <span class="styleName">${escapeHtml(t.name)}</span>
        <span class="styleProfile">Over all your games</span>
        <p>${escapeHtml(t.blurb)}</p>
        <p class="styleEvidence">${escapeHtml(t.evidence)}</p>
      </div>`),
  ];
  // Balanced rows: up to 5 across, and 6 cards as 3 + 3 rather than 5 + 1.
  const cols = cards.length <= 5 ? cards.length : Math.ceil(cards.length / Math.ceil(cards.length / 5));
  return cards.length ? `<div class="styleGrid" style="--cols:${cols}">${cards.join('')}</div>` : emptyState('Nothing stands out from the lobby yet - an all-rounder.');
}

// Every playstyle: how often you hit it vs how often the lobby does.
function allStylesTable(prof) {
  const byId = new Map(prof.styles.map(s => [s.style.id, s]));
  const max = Math.max(0.01, ...prof.styles.map(s => Math.max(s.rate, s.expected)));
  return `<details class="card allStyles">
      <summary>All playstyles: how often you vs the lobby</summary>
      <table class="styleTable">
        <thead><tr><th>Playstyle</th><th>Profile</th><th>You</th><th>Lobby</th><th></th></tr></thead>
        <tbody>${PLAYSTYLES.map(st => {
          const s = byId.get(st.id);
          if (!s) return `<tr class="na"><td>${escapeHtml(st.name)}</td><td>${escapeHtml(st.profile)}</td><td colspan="3">Not a role you play here</td></tr>`;
          return `<tr class="${prof.earned.includes(s) ? 'earned' : ''}"><td>${escapeHtml(st.name)}</td><td>${escapeHtml(st.profile)}</td>
            <td><b>${Math.round(s.rate * 100)}%</b></td><td>${Math.round(s.expected * 100)}%</td>
            <td class="pairBars"><span class="you" style="width:${s.rate / max * 100}%"></span><span class="them" style="width:${s.expected / max * 100}%"></span></td></tr>`;
        }).join('')}</tbody>
      </table>
    </details>`;
}

// ---------------------------------------------------------------------------
// The lobby, per role
// ---------------------------------------------------------------------------

function benchCard(b) {
  const stats = b.stats.filter(s => ROLE_STATS[b.role].includes(s.stat));
  return `<div class="card benchCard ${b.games ? '' : 'none'}">
      <div class="cardHead"><div><h3 class="cardTitle">${escapeHtml(b.role)}</h3>
        <p class="cardSub">${b.games ? `${plural(b.games, 'timed game')} of yours · ` : ''}${round(b.lobbyGames)} lobby games</p></div></div>
      <table class="benchTable">
        <thead><tr><th></th><th>${b.games ? 'You' : ''}</th><th>Lobby</th><th>${b.games ? 'Ranks better than' : ''}</th></tr></thead>
        <tbody>${stats.map(s => {
          // For deaths, fewer is better: rank by the share of games with more.
          const better = s.youPct === null ? null : s.stat === 'Deaths' ? 100 - s.youPct : s.youPct;
          const tone = better === null ? '' : better >= 60 ? 'good' : better <= 40 ? 'bad' : '';
          return `<tr><td>${STAT_NAME[s.stat]} <span class="unit">/ 10m</span></td>
            <td><b>${s.you === null ? '' : formatStat(s.stat, s.you)}</b></td>
            <td>${formatStat(s.stat, s.lobbyAvg)}</td>
            <td>${better === null ? '' : `<span class="rankMeter ${tone}"><i style="width:${better}%"></i><em></em></span><span class="rankPct">${Math.round(better)}%</span>`}</td></tr>`;
        }).join('')}</tbody>
      </table>
      ${b.games ? '' : `<p class="sub">You haven't played ${escapeHtml(b.role)} in these filters - lobby averages only.</p>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

function trendTable(rows) {
  const buckets = bucketRows(rows, trendMode).slice(-12);
  const cols = [
    { key: 'Elims', label: 'Elims' }, { key: 'Deaths', label: 'Deaths', low: true },
    { key: 'Damage', label: 'Damage' }, { key: 'Healing', label: 'Healing', healer: true },
  ];
  const valueOf = (b, c) => {
    const usable = usableRows(b.rows);
    return rateAverage(c.healer ? usable.filter(isHealerRow) : usable, c.key);
  };
  const arrow = (cur, prev, low) => {
    if (cur === null || prev === null || !prev) return '';
    const rel = (cur - prev) / prev;
    if (Math.abs(rel) < 0.05) return '';
    const good = low ? rel < 0 : rel > 0;
    return `<span class="delta ${good ? 'good' : 'bad'}">${rel > 0 ? '▲' : '▼'}</span>`;
  };
  const body = buckets.map((b, i) => {
    const wr = winRate(b.rows), prevWr = i ? winRate(buckets[i - 1].rows) : null;
    return `<tr><td>${escapeHtml(b.sub.split(' · ')[0])}</td><td>${b.rows.length}</td>
      <td><b>${formatPct(wr.pct)}</b> ${prevWr && wr.pct !== null && prevWr.pct !== null && Math.abs(wr.pct - prevWr.pct) >= 5
        ? `<span class="delta ${wr.pct > prevWr.pct ? 'good' : 'bad'}">${wr.pct > prevWr.pct ? '▲' : '▼'}</span>` : ''}
        <span class="miniBar"><i style="width:${wr.pct ?? 0}%"></i></span></td>
      ${cols.map(c => { const v = valueOf(b, c); const p = i ? valueOf(buckets[i - 1], c) : null;
        return `<td>${v === null ? '&mdash;' : formatStat(c.key, v)} ${arrow(v, p, c.low)}</td>`; }).join('')}</tr>`;
  }).reverse().join('');
  return `<div class="card tableCard trendTable"><table class="statTable">
      <thead><tr><th>${trendMode === 'month' ? 'Month' : 'Week'}</th><th>Games</th><th>Win rate</th>
        ${cols.map(c => `<th>${c.label} <span class="unit">${escapeHtml(statUnit(c.key))}</span></th>`).join('')}</tr></thead>
      <tbody>${body}</tbody></table>
      <p class="sub tableNote">Newest first. Arrows compare with the ${trendMode} before (5%+ change; win rate 5+ points). Healing from support games only.</p></div>`;
}

// ---------------------------------------------------------------------------
// By the numbers
// ---------------------------------------------------------------------------

function factCard(title, sub, body) {
  return `<div class="card factCard"><h3 class="cardTitle">${escapeHtml(title)}</h3>${sub ? `<p class="cardSub">${escapeHtml(sub)}</p>` : ''}${body}</div>`;
}

// Rows of "label · bar · win rate (games)" - buckets under 3 games are greyed.
function winRows(groups) {
  return `<div class="winRows">${groups.map(([label, rows]) => {
    const wr = winRate(rows), n = wr.wins + wr.losses;
    return `<div class="winRow ${n < 3 ? 'thin' : ''}"><span>${escapeHtml(label)}</span>
      <span class="miniBar"><i style="width:${n ? wr.pct : 0}%"></i></span>
      <b>${n ? formatPct(wr.pct) : '&mdash;'}</b><span class="sub">${plural(rows.length, 'game')}</span></div>`;
  }).join('')}</div>`;
}

function streaks(rows) {
  let bestW = 0, bestL = 0, w = 0, l = 0;
  for (const r of rows) {
    if (r.won === true) { w++; l = 0; } else if (r.won === false) { l++; w = 0; } else continue;
    bestW = Math.max(bestW, w); bestL = Math.max(bestL, l);
  }
  let cur = 0, kind = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.won === null) continue;
    if (kind === null) kind = r.won;
    if (r.won !== kind) break;
    cur++;
  }
  return { bestW, bestL, cur, kind };
}

function facts(rows) {
  const out = [];
  const st = streaks(rows);
  out.push(factCard('Streaks', 'Unknown results are skipped', `<div class="bigFacts">
      <div><b>${st.bestW}</b><span>longest win streak</span></div>
      <div><b>${st.bestL}</b><span>longest loss streak</span></div>
      <div><b>${st.cur}</b><span>current ${st.kind === null ? 'streak' : st.kind ? 'win streak' : 'loss streak'}</span></div></div>`));

  const sess = sessions(rows);
  const avg = rows.length / Math.max(1, sess.length);
  const byPos = [1, 2, 3, 4].map(i => [i < 4 ? `Game ${i}` : 'Game 4+', sess.flatMap(s => (i < 4 ? s.slice(i - 1, i) : s.slice(3)))]);
  out.push(factCard('Sessions', `A break of 45 minutes starts a new session · ${sess.length} sessions, ${avg.toFixed(1)} games on average`,
    winRows(byPos)));

  const hour = r => new Date(r.match.Timestamp).getHours();
  out.push(factCard('Time of day', 'Win rate by when the game was played', winRows([
    ['Morning 06-12', rows.filter(r => hour(r) >= 6 && hour(r) < 12)],
    ['Afternoon 12-18', rows.filter(r => hour(r) >= 12 && hour(r) < 18)],
    ['Evening 18-24', rows.filter(r => hour(r) >= 18)],
    ['Night 00-06', rows.filter(r => hour(r) < 6)],
  ])));

  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  out.push(factCard('Day of the week', 'Win rate by weekday', winRows(days.map((d, i) => [d, rows.filter(r => (new Date(r.match.Timestamp).getDay() + 6) % 7 === i)]))));

  const len = r => r.match.DurationSeconds || 0;
  out.push(factCard('Match length', 'Win rate by how long the game ran', winRows([
    ['Under 10 min', rows.filter(r => len(r) && len(r) < 600)],
    ['10-15 min', rows.filter(r => len(r) >= 600 && len(r) < 900)],
    ['15-20 min', rows.filter(r => len(r) >= 900 && len(r) < 1200)],
    ['Over 20 min', rows.filter(r => len(r) >= 1200)],
  ])));

  // Wins vs losses: the same stats, split by result.
  const won = usableRows(rows.filter(r => r.won === true)), lost = usableRows(rows.filter(r => r.won === false));
  const wl = ['Elims', 'Assists', 'Deaths', 'Damage'].map(s => {
    const a = rateAverage(won, s), b = rateAverage(lost, s);
    return `<tr><td>${STAT_NAME[s]}</td><td><b>${a === null ? '&mdash;' : formatStat(s, a)}</b></td><td>${b === null ? '&mdash;' : formatStat(s, b)}</td></tr>`;
  }).join('');
  out.push(factCard('Wins vs losses', `Your averages ${statUnit('Elims')} in each`, `<table class="compactTable"><thead><tr><th></th><th>Wins</th><th>Losses</th></tr></thead><tbody>${wl}</tbody></table>`));

  // Friends: the other tracked accounts on your team.
  const friends = OW_TRACKED_PLAYERS.filter(n => n !== view.account);
  if (friends.length) {
    const withF = name => rows.filter(r => r.match.Players.some(p => p.Name === name && p.Team === r.player.Team));
    const solo = rows.filter(r => !r.match.Players.some(p => friends.includes(p.Name) && p.Team === r.player.Team));
    out.push(factCard('Playing with friends', 'Win rate with each tracked friend on your team',
      winRows([...friends.map(n => [`With ${n}`, withF(n)]), ['Without them', solo]])));
  }

  // Records.
  const timed = rows.filter(r => r.match.DurationSeconds);
  const best = (stat, low = false) => {
    const pool = stat === 'Healing' ? timed.filter(isHealerRow) : timed;
    if (!pool.length) return null;
    return pool.reduce((a, r) => ((low ? Number(r.player[stat]) < Number(a.player[stat]) : Number(r.player[stat]) > Number(a.player[stat])) ? r : a));
  };
  const rec = [['Most eliminations', 'Elims'], ['Most assists', 'Assists'], ['Most damage', 'Damage'], ['Most healing', 'Healing'], ['Most mitigated', 'Mitigated']]
    .map(([label, stat]) => [label, stat, best(stat)]).filter(([, stat, r]) => r && Number(r.player[stat]) > 0);
  out.push(factCard('Records', 'Single-game bests · click one to open the match', `<div class="recordList">${rec.map(([label, stat, r]) => `
      <button class="recordRow" type="button" data-match="${escapeHtml(r.match.Id)}">${heroPortrait(r.player.Hero, 30)}
        <span><span class="sub">${escapeHtml(label)}</span><b>${round(Number(r.player[stat]))}</b></span>
        <span class="sub">${escapeHtml(r.player.Hero)} · ${new Date(r.match.Timestamp).toLocaleDateString()}</span></button>`).join('')}</div>`));

  return out.join('');
}
