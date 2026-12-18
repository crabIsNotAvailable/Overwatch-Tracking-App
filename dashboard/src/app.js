// Dashboard logic.
//
// Three ideas shape this file:
//
//   1. Aggregating every player of every match together is meaningless -
//      your damage and a stranger's damage are not the same measurement. So
//      the Overview is always scoped to exactly one tracked player, and
//      everybody else lives in their own tab.
//
//   2. A capture you cannot inspect is a capture you cannot trust. The
//      Matches tab shows the scoreboard as it was read, beside the screenshot
//      it came from.
//
//   3. OCR gets things wrong, so every field is editable. Edits are kept in
//      this browser and exported as a corrections file that the capture side
//      folds back into the data - and, for names, into the matcher, so the
//      same misread is recognised next time.

import Chart from 'chart.js/auto';
import { ROLE_ORDER, HERO_ROLES, CANONICAL_MAPS, extractMapName, canonicalMapName } from './heroData.js';
import { chartTheme, crosshairPlugin, withAlpha } from './chartTheme.js';

// OW_DATA, OW_ROSTER, OW_TRACKED_PLAYERS, OW_OWNER and OW_PORTRAITS are not
// imported: the capture scripts write them as plain scripts into public/,
// loaded by index.html ahead of this module, so their format never has to
// know about the build.

const CORRECTIONS_KEY = 'owCorrections.v2';
const STATS = ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated'];

// Each stat keeps its series slot in every chart and both themes, so Deaths is
// the same colour in the combined chart and in its own. The colours behind the
// slots come from the current theme (chartTheme.js) at the moment a chart is built.
const STAT_SLOT = { Elims: 0, Damage: 0, Assists: 1, Healing: 1, Deaths: 2 };

// ---------------------------------------------------------------------------
// Corrections
// ---------------------------------------------------------------------------

function loadCorrections() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CORRECTIONS_KEY));
    return { matches: parsed?.matches || {}, roster: parsed?.roster || {} };
  } catch { return { matches: {}, roster: {} }; }
}

let corrections = loadCorrections();

function saveCorrections() {
  localStorage.setItem(CORRECTIONS_KEY, JSON.stringify(corrections));
  invalidateMatchCache();
  renderSaveBar();
}

function correctMatchField(matchId, field, value) {
  corrections.matches[matchId] = corrections.matches[matchId] || { players: {} };
  corrections.matches[matchId][field] = value;
  saveCorrections();
}

function correctPlayerField(matchId, slot, field, value) {
  const entry = corrections.matches[matchId] = corrections.matches[matchId] || { players: {} };
  entry.players = entry.players || {};
  entry.players[slot] = entry.players[slot] || {};
  entry.players[slot][field] = value;
  saveCorrections();
}

function renameEverywhere(wasCalled, name) {
  corrections.roster[wasCalled] = name;
  saveCorrections();
}

function countEdits() {
  let n = Object.keys(corrections.roster).length;
  for (const m of Object.values(corrections.matches)) {
    n += Object.keys(m).filter(k => k !== 'players').length;
    for (const p of Object.values(m.players || {})) n += Object.keys(p).length;
  }
  return n;
}

function renderSaveBar() {
  const n = countEdits();
  document.getElementById('saveBar').hidden = n === 0;
  document.getElementById('saveCount').textContent =
    `${n} correction${n === 1 ? '' : 's'} pending`;
}

// Shape matches what capture/Apply-Corrections.ps1 expects.
function buildCorrectionsFile() {
  const matches = Object.entries(corrections.matches).map(([Id, edit]) => {
    const out = { Id };
    for (const field of ['Outcome', 'Map', 'DurationSeconds', 'Excluded']) {
      if (edit[field] !== undefined) out[field] = edit[field];
    }
    out.Players = Object.entries(edit.players || {}).map(([slot, fields]) => ({
      Slot: Number(slot), ...fields,
    }));
    return out;
  });
  const roster = Object.entries(corrections.roster).map(([WasCalled, Name]) => ({ Name, WasCalled }));
  return { Matches: matches, Roster: roster };
}

// ---------------------------------------------------------------------------
// Reading the data with corrections applied
// ---------------------------------------------------------------------------

function resolveName(name) {
  return corrections.roster[name] || name;
}

// Applying corrections over the whole log means rebuilding ~2,200 player
// objects, and a render asks for it about seven times. Doing that on every
// edit was what made the page feel like it was reloading. It only changes when
// a correction changes, so build it once and keep it.
let matchCache = null;
let countedCache = null;

function invalidateMatchCache() {
  matchCache = null;
  countedCache = null;
}

function getMatches() {
  if (matchCache) return matchCache;
  matchCache = OW_DATA.map(match => {
    const edit = corrections.matches[match.Id] || {};
    return {
      ...match,
      Map: edit.Map ?? match.Map,
      Outcome: edit.Outcome ?? match.Outcome,
      DurationSeconds: edit.DurationSeconds ?? match.DurationSeconds,
      Excluded: !!(edit.Excluded ?? match.Excluded),
      Players: match.Players.map(player => {
        const pe = (edit.players || {})[player.Slot] || {};
        const merged = { ...player, ...pe };
        merged.Name = resolveName(merged.Name);
        merged.edited = new Set(Object.keys(pe));
        return merged;
      }),
    };
  }).sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp));
  return matchCache;
}

// Every statistic is built from this, never from getMatches() directly, so an
// excluded capture stays browsable in the Matches tab while contributing
// nothing to any average. Needed because a long competitive match can be
// photographed twice, and the earlier shot is a partial copy of the later one.
function getCountedMatches() {
  if (!countedCache) countedCache = getMatches().filter(m => !m.Excluded);
  return countedCache;
}

// Overwatch always lists your own team first, so AllyWin means the capturing
// player's team won; whether that is a win for a given row depends on which
// side of the scoreboard they were on.
function didWin(outcome, team) {
  if (outcome === 'AllyWin') return team === 'Ally';
  if (outcome === 'EnemyWin') return team === 'Enemy';
  return null;
}

function outcomeBadge(outcome, team = 'Ally') {
  const won = didWin(outcome, team);
  if (won === null) return '<span class="badge unknown">Unknown</span>';
  return won ? '<span class="badge win">Win</span>' : '<span class="badge loss">Loss</span>';
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const average = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round = n => Math.round(n).toLocaleString();

function per10(value, seconds) {
  if (!seconds) return null;
  return value / (seconds / 60) * 10;
}

// ---------------------------------------------------------------------------
// How a stat is normalised
// ---------------------------------------------------------------------------

// Raw per-match totals are barely comparable between games: a 19-minute
// Eichenwalde grind and a 5-minute Lijiang hold produce wildly different
// totals from identical play, and the log's lengths run from 4:23 to 19:51.
// Per 10 minutes is the default for that reason.
//
// Per life divides by deaths + 1 - you play one more life than you lose - and
// answers a different question: how much you get done before dying. A game
// spent feeding shows a healthy per-10 and a poor per-life.
const RATE_MODES = {
  per10: { label: 'Per 10 min', unit: '/ 10m', phrase: 'per 10 minutes' },
  match: { label: 'Per match', unit: '/ match', phrase: 'per match' },
  life: { label: 'Per life', unit: '/ life', phrase: 'per life' },
};
const RATE_KEY = 'owRateMode.v1';
const VOLUME_STATS = new Set(['Damage', 'Healing', 'Mitigated']);
const SHORT_STAT = { Elims: 'Elims', Assists: 'Assists', Deaths: 'Deaths',
                     Damage: 'Dmg', Healing: 'Heal', Mitigated: 'Mit' };

let rateMode = 'per10';
try {
  const saved = localStorage.getItem(RATE_KEY);
  if (saved && RATE_MODES[saved]) rateMode = saved;
} catch (e) { /* storage blocked; the default is fine */ }

function setRateMode(mode) {
  rateMode = mode;
  try { localStorage.setItem(RATE_KEY, mode); } catch (e) { /* not worth failing over */ }
}

// Deaths is the denominator of "per life", so dividing it by itself would
// print 1.0 for everyone. It stays a per-match count in that mode, and the
// column header says "/ match" rather than leaving you to guess.
function deathsStayPerMatch(stat) {
  return rateMode === 'life' && stat === 'Deaths';
}

function statUnit(stat) {
  return deathsStayPerMatch(stat) ? '/ match' : RATE_MODES[rateMode].unit;
}

// null means this row cannot answer in the current unit - an untimed match has
// no per-10 rate - and every caller drops those rows rather than counting them
// as zero, which would quietly drag an average down.
function rateOf(h, stat) {
  const value = Number(h.player[stat]) || 0;
  if (rateMode === 'match' || deathsStayPerMatch(stat)) return value;
  if (rateMode === 'life') return value / ((Number(h.player.Deaths) || 0) + 1);
  return per10(value, h.match.DurationSeconds);
}

function rateAverage(items, stat) {
  const xs = [];
  for (const h of items) {
    const v = rateOf(h, stat);
    if (v !== null && Number.isFinite(v)) xs.push(v);
  }
  return xs.length ? average(xs) : null;
}

// Rows the current unit can describe: everything except untimed matches when
// the unit is a rate over time.
function usableRows(items) {
  return rateMode === 'per10' ? items.filter(h => h.match.DurationSeconds) : items;
}

function formatStat(stat, value) {
  if (value === null) return '&mdash;';
  return VOLUME_STATS.has(stat) ? round(value) : value.toFixed(1);
}

function statHeaders() {
  return STATS.map(s =>
    `<th>${escapeHtml(SHORT_STAT[s])} <span class="unit">${escapeHtml(statUnit(s))}</span></th>`).join('');
}

function statCells(items) {
  return STATS.map(s => `<td>${formatStat(s, rateAverage(items, s))}</td>`).join('');
}

// Rendered in both the Overview and the Everyone table, so the unit can be
// changed from whichever tab you are reading.
function renderRateChips(hostId, onChange) {
  const host = document.getElementById(hostId);
  if (!host) return;
  host.innerHTML = '<span class="chipLabel">Show stats</span><span class="segmented">' +
    Object.entries(RATE_MODES).map(([mode, meta]) => `
      <button class="chip ${mode === rateMode ? 'active' : ''}" data-mode="${mode}">
        ${escapeHtml(meta.label)}
      </button>`).join('') + '</span>';
  host.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      if (chip.dataset.mode === rateMode) return;
      setRateMode(chip.dataset.mode);
      onChange();
    });
  });
}

function formatDuration(seconds) {
  if (!seconds) return '-';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function parseDuration(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const match = text.match(/^(\d{1,3})\s*:\s*([0-5]\d)$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const ALL_HEROES = ROLE_ORDER.flatMap(r => HERO_ROLES[r]).sort();
document.getElementById('mapNames').innerHTML = CANONICAL_MAPS
  .map(map => `<option value="${escapeHtml(map)}"></option>`).join('');

// Every known hero portrait is imported, so scoreboards stay recognisable;
// initials remain a fallback for a new/unknown hero only.
const PORTRAITS = typeof OW_PORTRAITS === 'undefined' ? {} : OW_PORTRAITS;

function heroPortrait(hero, size = 28) {
  const file = PORTRAITS[hero];
  const style = `width:${size}px;height:${size}px;`;
  if (!file) {
    const initials = (hero || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
    return `<span class="portrait blank" style="${style}font-size:${Math.round(size * 0.36)}px;">${escapeHtml(initials)}</span>`;
  }
  return `<img class="portrait" style="${style}" src="portraits/${encodeURIComponent(file)}"
            alt="" title="${escapeHtml(hero)}" loading="lazy">`;
}

// Every appearance of one player, newest last.
function historyFor(name) {
  const out = [];
  for (const match of getCountedMatches().slice().reverse()) {
    for (const player of match.Players) {
      if (player.Name !== name) continue;
      out.push({ match, player, won: didWin(match.Outcome, player.Team) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Overview - scoped to one tracked player
// ---------------------------------------------------------------------------

let selectedPlayer = null;
// null means "all heroes"; otherwise the Overview is narrowed to this one.
let selectedHero = null;
let charts = [];

function knownPlayerNames() {
  const counts = new Map();
  for (const match of getCountedMatches()) {
    for (const p of match.Players) counts.set(p.Name, (counts.get(p.Name) || 0) + 1);
  }
  return counts;
}

function renderPlayerChips() {
  const counts = knownPlayerNames();
  const tracked = OW_TRACKED_PLAYERS.filter(n => counts.has(n));
  // Fall back to whoever appears most often, so the page is useful before the
  // tracked names have been matched even once.
  if (tracked.length === 0) {
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]);
    tracked.push(...top);
  }
  if (!tracked.includes(selectedPlayer)) selectedPlayer = tracked[0] ?? null;

  document.getElementById('playerChips').innerHTML = tracked.map(name => `
    <button class="chip ${name === selectedPlayer ? 'active' : ''}" data-name="${escapeHtml(name)}">
      ${escapeHtml(name)}<span class="n">${counts.get(name) || 0}</span>
    </button>`).join('');

  document.querySelectorAll('#playerChips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      selectedPlayer = chip.dataset.name;
      // A hero filter from the previous player rarely makes sense for the next.
      selectedHero = null;
      renderOverview();
    });
  });
}

function renderHeroChips(history) {
  const counts = new Map();
  for (const h of history) {
    const hero = h.player.Hero || 'Unknown';
    counts.set(hero, (counts.get(hero) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!ranked.some(([hero]) => hero === selectedHero)) selectedHero = null;

  const host = document.getElementById('heroChips');
  if (ranked.length <= 1) { host.innerHTML = ''; return; }

  host.innerHTML =
    `<button class="chip ${selectedHero === null ? 'active' : ''}" data-hero="">
       All heroes<span class="n">${history.length}</span>
     </button>` +
    ranked.map(([hero, n]) => `
      <button class="chip ${hero === selectedHero ? 'active' : ''}" data-hero="${escapeHtml(hero)}">
        ${heroPortrait(hero, 24)}${escapeHtml(hero)}<span class="n">${n}</span>
      </button>`).join('');

  host.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      selectedHero = chip.dataset.hero || null;
      renderOverview();
    });
  });
}

function renderOverview() {
  renderPlayerChips();
  // Changing the unit changes the Everyone table too, but that can wait until
  // the tab is opened - the same reason edits use markStale.
  renderRateChips('rateChips', () => { renderOverview(); markStale('everyone'); });
  const body = document.getElementById('overviewBody');
  charts.forEach(c => c.destroy());
  charts = [];

  if (!selectedPlayer) {
    body.innerHTML = `<p class="empty">No matches captured yet. Run
      <code>capture\\Track-Match.ps1</code> and press your in-game screenshot key on a
      post-match scoreboard.</p>`;
    return;
  }

  const fullHistory = historyFor(selectedPlayer);
  if (fullHistory.length === 0) {
    document.getElementById('heroChips').innerHTML = '';
    body.innerHTML = `<p class="empty">No matches recorded for ${escapeHtml(selectedPlayer)} yet.</p>`;
    return;
  }

  // Chips are built from the unfiltered history (they are the filter), then
  // everything below is narrowed to the chosen hero.
  renderHeroChips(fullHistory);
  const history = selectedHero
    ? fullHistory.filter(h => (h.player.Hero || 'Unknown') === selectedHero)
    : fullHistory;
  const scope = selectedHero ? ` on ${selectedHero}` : '';

  const decided = history.filter(h => h.won !== null);
  const wins = decided.filter(h => h.won).length;
  const winPct = decided.length ? Math.round(wins / decided.length * 100) : null;

  // Every average below is built from these rows, so an untimed match is
  // excluded from a per-10 figure but still counts towards the match total.
  const usable = usableRows(history);
  const unit = RATE_MODES[rateMode].unit;
  const basis = rateMode === 'per10'
    ? `${usable.length} of ${history.length} matches timed`
    : `across ${usable.length} match${usable.length === 1 ? '' : 'es'}`;

  const elims = average(history.map(h => h.player.Elims));
  const deaths = average(history.map(h => h.player.Deaths));
  const assists = average(history.map(h => h.player.Assists));

  // Healing only means anything on a support, so the tile and the chart below
  // are both hidden for a player who has not healed in this scope - otherwise
  // the front page leads with a confident "12 healing per 10 minutes".
  const healerRows = usable.filter(isHealerRow);
  const showHealing = healerRows.length > 0;

  // The card title names the stat; the unit and scope - the parts the
  // controls above change - sit underneath it in muted text.
  const phrase = RATE_MODES[rateMode].phrase;
  const chartSub = capitalise(`${phrase}${scope}`);
  const deathSub = capitalise(`${deathsStayPerMatch('Deaths') ? 'per match' : phrase}${scope}`);

  body.innerHTML = `
    <div class="tiles">
      <div class="tile">
        <div class="label">Matches${escapeHtml(scope)}</div>
        <div class="value">${history.length}</div>
        ${selectedHero ? `<div class="note">of ${fullHistory.length} total</div>` : ''}
      </div>
      <div class="tile">
        <div class="label">Win rate</div>
        <div class="value">${winPct === null ? '&mdash;' : winPct + '%'}</div>
        <div class="note">${wins}W ${decided.length - wins}L${
          decided.length < history.length ? ` &middot; ${history.length - decided.length} unknown` : ''}</div>
      </div>
      <div class="tile">
        <div class="label">(Elims + assists) per death</div>
        <div class="value">${(deaths ? (elims + assists) / deaths : elims + assists).toFixed(2)}</div>
        <div class="note">${elims.toFixed(1)} / ${assists.toFixed(1)} / ${deaths.toFixed(1)} avg</div>
      </div>
      <div class="tile">
        <div class="label">Damage ${escapeHtml(unit)}</div>
        <div class="value">${formatStat('Damage', rateAverage(usable, 'Damage'))}</div>
        <div class="note">${basis}</div>
      </div>
      ${showHealing ? `
      <div class="tile">
        <div class="label">Healing ${escapeHtml(unit)}</div>
        <div class="value">${formatStat('Healing', rateAverage(healerRows, 'Healing'))}</div>
        <div class="note">${healerRows.length} support game${healerRows.length === 1 ? '' : 's'}</div>
      </div>` : ''}
      <div class="tile">
        <div class="label">Deaths ${escapeHtml(statUnit('Deaths'))}</div>
        <div class="value">${formatStat('Deaths', rateAverage(usable, 'Deaths'))}</div>
        <div class="note">${basis}</div>
      </div>
    </div>

    <h2>Form over time</h2>
    <p class="sub">Click any point to open that match.</p>
    <div class="chartGrid">
      ${chartCard('kdaChart', 'Eliminations, assists and deaths', chartSub,
        ['Elims', 'Assists', 'Deaths'])}
      ${chartCard('outputChart', 'Damage', chartSub)}
      ${showHealing ? chartCard('healChart', 'Healing', `${chartSub} · support games only`) : ''}
      ${chartCard('deathChart', 'Deaths', deathSub)}
    </div>

    <h2>By hero</h2>
    <p class="sub">Click a hero to narrow everything above to it.</p>
    <div class="tableCard">
      <table>
        <thead><tr>
          <th>Hero</th><th>Games</th><th>Win rate</th>${statHeaders()}
        </tr></thead>
        <tbody>${groupRows(fullHistory, h => h.player.Hero || 'Unknown', { portraits: true, selectable: true })}</tbody>
      </table>
    </div>

    <h2>By map${escapeHtml(scope)}</h2>
    <div class="tableCard">
      <table>
        <thead><tr>
          <th>Map</th><th>Games</th><th>Win rate</th>${statHeaders()}
        </tr></thead>
        <tbody>${groupRows(history, h => extractMapName(h.match.Map))}</tbody>
      </table>
    </div>`;

  body.querySelectorAll('tr[data-hero]').forEach(row => {
    row.addEventListener('click', () => {
      selectedHero = selectedHero === row.dataset.hero ? null : row.dataset.hero;
      renderOverview();
    });
  });

  drawCharts(history);
}

const capitalise = s => s.charAt(0).toUpperCase() + s.slice(1);

// Title and subtitle are HTML rather than Chart.js's own title plugin so they
// share the page's type and wrap like text. A legend is only drawn for the
// combined chart; a single series is already named by its title.
function chartCard(canvasId, title, sub, legendStats = null) {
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

function groupRows(history, keyOf, options = {}) {
  const groups = new Map();
  for (const h of history) {
    const key = keyOf(h) || 'Unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const rows = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);

  return rows.map(([key, items]) => {
    const decided = items.filter(h => h.won !== null);
    const wins = decided.filter(h => h.won).length;
    const attrs = options.selectable
      ? ` class="pickable ${key === selectedHero ? 'picked' : ''}" data-hero="${escapeHtml(key)}"` : '';
    const label = options.portraits
      ? `<span class="heroCell">${heroPortrait(key, 26)}${escapeHtml(key)}</span>`
      : escapeHtml(key);
    // Games counts every match in the group; the stat cells are averaged over
    // only the rows the current unit can describe, which is why a row can read
    // "3 games" next to a dash in per-10 mode.
    return `<tr${attrs}>
      <td>${label}</td>
      <td>${items.length}</td>
      <td>${decided.length ? `${Math.round(wins / decided.length * 100)}% <span class="muted">(${wins}-${decided.length - wins})</span>` : '&mdash;'}</td>
      ${statCells(usableRows(items))}
    </tr>`;
  }).join('');
}

// Axis numbers stay short so the plot gets the width: 12,000 reads as 12K.
function compactTick(value) {
  const n = Number(value);
  return Math.abs(n) >= 10000 ? `${Math.round(n / 1000)}K` : n.toLocaleString();
}

function tooltipValue(stat, value) {
  return VOLUME_STATS.has(stat) ? round(value) : value.toFixed(1);
}

function baseChartOptions(subtitles, theme) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    // Crosshair-style hover: one tooltip listing every series at that match,
    // so the pointer never has to land on a 2px line.
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { top: 4 } },
    font: { family: theme.font },
    plugins: {
      title: { display: false },
      // The legend, where there is one, is HTML in the card header.
      legend: { display: false },
      owCrosshair: { color: theme.crosshair },
      tooltip: {
        backgroundColor: theme.tooltipBg, titleColor: theme.tooltipInkMuted,
        bodyColor: theme.tooltipInk, borderWidth: 0,
        cornerRadius: 10, padding: { x: 12, y: 8 }, caretSize: 0, caretPadding: 10,
        titleFont: { size: 11, weight: '500' }, bodyFont: { size: 12, weight: '600' },
        titleMarginBottom: 6, boxPadding: 6,
        displayColors: true, usePointStyle: true,
        callbacks: {
          afterTitle: ctx => subtitles[ctx[0].dataIndex] || '',
          // Value first, series name second: by the time you hover you know
          // which line you are on and want the number.
          label: ctx => ctx.parsed.y === null ? ''
            : `${tooltipValue(ctx.dataset.stat, ctx.parsed.y)}  ${ctx.dataset.label}`,
          // A short stroke keys each row, matching the line it came from.
          labelPointStyle: () => ({ pointStyle: 'line', rotation: 0 }),
          labelColor: ctx => ({ borderColor: ctx.dataset.borderColor,
                                backgroundColor: ctx.dataset.borderColor, borderWidth: 2 }),
        },
      },
    },
    scales: {
      x: { ticks: { color: theme.inkMuted, font: { size: 11 }, maxRotation: 0,
                    autoSkipPadding: 24, padding: 6 },
           grid: { display: false }, border: { display: false } },
      // A few faint hairlines are the only grid; they carry the values the
      // tooltip doesn't, so they stay, but they are one step off the card.
      y: { beginAtZero: true,
           ticks: { color: theme.inkMuted, font: { size: 11 }, maxTicksLimit: 5, padding: 8,
                    callback: compactTick },
           grid: { color: theme.grid, drawTicks: false }, border: { display: false } },
    },
  };
}

// Thin smooth line, no resting markers - with this many matches, a dot on
// every one turned the line into beads. A marker appears only on hover, with
// a ring in the card colour so it stays legible where lines cross.
function lineSeries(label, stat, data, theme, { wash = false } = {}) {
  const colour = theme.series[STAT_SLOT[stat]];
  return {
    label, stat, data, borderColor: colour, backgroundColor: colour,
    borderWidth: 2, tension: 0.35, cubicInterpolationMode: 'monotone', spanGaps: true,
    borderCapStyle: 'round', borderJoinStyle: 'round',
    pointRadius: 0, pointHitRadius: 10,
    pointHoverRadius: 5, pointHoverBorderWidth: 2,
    pointHoverBackgroundColor: colour, pointHoverBorderColor: theme.surface,
    // Single-series charts get a faint wash fading to nothing at the baseline;
    // on the combined chart three washes would muddy each other.
    fill: wash ? 'origin' : false,
    ...(wash ? {
      backgroundColor: ({ chart }) => {
        const area = chart.chartArea;
        if (!area) return withAlpha(colour, 0.08);
        const gradient = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
        gradient.addColorStop(0, withAlpha(colour, 0.16));
        gradient.addColorStop(1, withAlpha(colour, 0));
        return gradient;
      },
    } : {}),
  };
}

// A support heals several thousand per 10 minutes; a damage hero or tank heals
// a few hundred at most, usually zero. Splitting on 2,000 per 10 minutes keeps
// 223 of 226 of the tracked players' support games and drops 5 of their 6 tank
// games, so the healing chart is not dominated by matches where healing was
// never the job.
//
// The test is always in per-10 terms even when the display unit is something
// else, because it is identifying support games, not formatting a number.
const HEAL_FLOOR_PER10 = 2000;

function isHealerRow(h) {
  const rate = per10(h.player.Healing, h.match.DurationSeconds);
  return rate !== null && rate >= HEAL_FLOOR_PER10;
}

function chartLabels(rows) {
  return {
    labels: rows.map((h, i) => `#${i + 1}`),
    subtitles: rows.map(h => {
      const when = new Date(h.match.Timestamp).toLocaleDateString();
      const result = h.won === null ? 'Unknown' : (h.won ? 'Win' : 'Loss');
      return `${extractMapName(h.match.Map)} · ${h.player.Hero} · ${result} · ${when}`;
    }),
  };
}

// Clicking a point opens that match. The charts are the quickest way to spot
// an outlier - a spike, a flat patch - and the next question is always "which
// game was that?".
function attachPointJump(options, rows) {
  options.onClick = (event, elements) => {
    if (!elements.length) return;
    const row = rows[elements[0].index];
    if (row) jumpToMatch(row.match.Id, row.player.Name);
  };
  // Nothing else on the page is clickable-but-unmarked, so the cursor is the
  // only hint that the points do something.
  options.onHover = (event, elements) => {
    const target = event.native && event.native.target;
    if (target) target.style.cursor = elements.length ? 'pointer' : 'default';
  };
  return options;
}

function jumpToMatch(matchId, playerName) {
  selectedMatchId = matchId;
  // The match only survives renderMatchList if it passes the filters, and the
  // one filter it is guaranteed to pass is the player whose chart was clicked.
  // Hero and map are cleared rather than guessed at.
  filters.player = playerName;
  filters.hero = '';
  filters.map = '';
  window.history.replaceState(null, '', '#matches');
  stale.delete('matches');          // about to render it regardless
  showTab('matches');
  renderMatches();
  // The list holds every match, so selecting one off-screen is no use on its
  // own. Ids are screenshot filenames and contain dots, hence CSS.escape.
  const row = document.querySelector(`.matchRow[data-id="${CSS.escape(matchId)}"]`);
  if (row) row.scrollIntoView({ block: 'center' });
}

// One series, so the card title names it and there is no legend.
function singleSeriesChart(canvasId, rows, stat, theme) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const { labels, subtitles } = chartLabels(rows);
  const options = attachPointJump(baseChartOptions(subtitles, theme), rows);
  charts.push(new Chart(canvas, {
    type: 'line',
    data: { labels, datasets: [lineSeries(stat, stat, rows.map(h => rateOf(h, stat)), theme, { wash: true })] },
    options,
    plugins: [crosshairPlugin],
  }));
}

function drawCharts(history) {
  // Untimed matches have no rate, and plotting them as gaps in every chart is
  // more confusing than leaving them out of the sequence.
  const rows = usableRows(history);
  const { labels, subtitles } = chartLabels(rows);
  // Read once per render: every chart below is drawn in the same theme.
  const theme = chartTheme();
  Chart.defaults.font.family = theme.font;

  charts.push(new Chart(document.getElementById('kdaChart'), {
    type: 'line',
    data: {
      labels,
      datasets: ['Elims', 'Assists', 'Deaths'].map(stat =>
        lineSeries(stat, stat, rows.map(h => rateOf(h, stat)), theme)),
    },
    options: attachPointJump(baseChartOptions(subtitles, theme), rows),
    plugins: [crosshairPlugin],
  }));

  // Damage lives on a completely different scale, so it gets its own chart
  // rather than a second y-axis. Deaths gets one for the same reason: against
  // 25 elims a 7-death line is squashed flat.
  singleSeriesChart('outputChart', rows, 'Damage', theme);
  singleSeriesChart('deathChart', rows, 'Deaths', theme);

  const healerRows = rows.filter(isHealerRow);
  if (healerRows.length) singleSeriesChart('healChart', healerRows, 'Healing', theme);
}

// ---------------------------------------------------------------------------
// Matches - the scoreboard, editable
// ---------------------------------------------------------------------------

let selectedMatchId = null;
// Defaults to you, so the list shows your own hero and score straight away.
const filters = { player: OW_OWNER, hero: '', map: '' };

// Whose hero and score the list rows show. With nobody selected it falls back
// to you rather than showing nothing.
function listFocusPlayer() {
  return filters.player || OW_OWNER;
}

// With a player and a hero both chosen, the same row has to satisfy both -
// "Lisse on Juno", not "a match with Lisse in it and Juno in it somewhere".
function matchPassesFilters(match) {
  if (filters.map && extractMapName(match.Map) !== filters.map) return false;
  if (!filters.player && !filters.hero) return true;
  return match.Players.some(p =>
    (!filters.player || p.Name === filters.player) &&
    (!filters.hero || p.Hero === filters.hero));
}

function getFilteredMatches() {
  return getMatches().filter(matchPassesFilters);
}

function renderFilterControls() {
  const matches = getMatches();
  const players = new Map();
  const maps = new Map();
  for (const match of matches) {
    const map = extractMapName(match.Map);
    maps.set(map, (maps.get(map) || 0) + 1);
    for (const p of match.Players) players.set(p.Name, (players.get(p.Name) || 0) + 1);
  }

  // Same chips as the Overview: the people this is about, not the hundreds of
  // strangers they were queued against.
  const tracked = OW_TRACKED_PLAYERS.filter(n => players.has(n));
  document.getElementById('filterPlayerChips').innerHTML =
    `<button class="chip ${filters.player ? '' : 'active'}" data-player="">
       Anyone<span class="n">${matches.length}</span>
     </button>` +
    tracked.map(name => `
      <button class="chip ${name === filters.player ? 'active' : ''}" data-player="${escapeHtml(name)}">
        ${escapeHtml(name)}<span class="n">${players.get(name)}</span>
      </button>`).join('');

  // Heroes are scoped to the chosen player, which keeps the row to their own
  // pool instead of every hero in the data.
  const heroes = new Map();
  for (const match of matches) {
    for (const p of match.Players) {
      if (filters.player && p.Name !== filters.player) continue;
      if (!p.Hero || p.Hero === 'Unknown') continue;
      heroes.set(p.Hero, (heroes.get(p.Hero) || 0) + 1);
    }
  }
  const ranked = [...heroes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  // A hero the chosen player never played can't stay selected.
  if (filters.hero && !heroes.has(filters.hero)) filters.hero = '';

  document.getElementById('filterHeroChips').innerHTML = ranked.length <= 1 ? '' :
    `<button class="chip ${filters.hero ? '' : 'active'}" data-hero="">All heroes</button>` +
    ranked.map(([hero, n]) => `
      <button class="chip ${hero === filters.hero ? 'active' : ''}" data-hero="${escapeHtml(hero)}">
        ${heroPortrait(hero, 22)}${escapeHtml(hero)}<span class="n">${n}</span>
      </button>`).join('');

  document.getElementById('filterMap').innerHTML =
    '<option value="">Any map</option>' +
    [...maps.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) =>
      `<option value="${escapeHtml(name)}"${name === filters.map ? ' selected' : ''}>${escapeHtml(name)} (${n})</option>`).join('');

  // "Default" here is you, so offering to clear back to that is only useful
  // once something other than that is set.
  const active = filters.player !== OW_OWNER || filters.hero || filters.map;
  document.getElementById('clearFilters').hidden = !active;
  const shown = getFilteredMatches().length;
  document.getElementById('filterCount').textContent = `${shown} of ${matches.length} matches`;

  document.querySelectorAll('#filterPlayerChips .chip').forEach(chip => {
    chip.addEventListener('click', () => { filters.player = chip.dataset.player; renderMatches(); });
  });
  document.querySelectorAll('#filterHeroChips .chip').forEach(chip => {
    chip.addEventListener('click', () => { filters.hero = chip.dataset.hero; renderMatches(); });
  });
}

function renderMatchList() {
  const matches = getFilteredMatches();
  const list = document.getElementById('matchList');

  if (matches.length === 0) {
    const anyAtAll = getMatches().length > 0;
    list.innerHTML = `<p class="empty" style="padding:16px;">${anyAtAll
      ? 'No matches match these filters.'
      : 'No matches captured yet.'}</p>`;
    document.getElementById('matchDetail').innerHTML = '';
    return;
  }
  // Keep the selection when it survives the filter, so narrowing down doesn't
  // yank you away from the match you were looking at.
  if (!matches.some(m => m.Id === selectedMatchId)) selectedMatchId = matches[0].Id;

  const focus = listFocusPlayer();
  list.innerHTML = matches.map(match => {
    const me = match.Players.find(p => p.Name === focus);
    const team = me ? me.Team : 'Ally';
    // Their hero and line for this match, so the list is scannable without
    // opening each one. Blank when they weren't in it.
    const line = me
      ? `<span class="rowHero">${heroPortrait(me.Hero, 20)}${escapeHtml(me.Hero)}</span>
         <span class="rowScore">${me.Elims}<i>/</i>${me.Assists}<i>/</i>${me.Deaths}</span>`
      : '<span class="rowHero muted">not in this match</span>';

    return `<div class="matchRow ${match.Id === selectedMatchId ? 'active' : ''} ${match.Excluded ? 'excluded' : ''}" data-id="${escapeHtml(match.Id)}">
      <span class="when">${new Date(match.Timestamp).toLocaleString()}</span>
      <span class="rowDur">${formatDuration(match.DurationSeconds)}</span>
      <span class="map">${escapeHtml(extractMapName(match.Map))}</span>
      <span>${match.Excluded ? '<span class="badge unknown">Not counted</span>' : outcomeBadge(match.Outcome, team)}</span>
      ${line}
    </div>`;
  }).join('');

  list.querySelectorAll('.matchRow').forEach(row => {
    row.addEventListener('click', () => { selectedMatchId = row.dataset.id; renderMatches(); });
  });
}

function renderMatchDetail() {
  const match = getMatches().find(m => m.Id === selectedMatchId);
  const host = document.getElementById('matchDetail');
  if (!match) { host.innerHTML = ''; return; }

  // A heading wherever the team changes, rather than after a fixed five rows:
  // a 6v6 scoreboard has six a side, and the slot order is what says where
  // one team ends.
  const sorted = match.Players.slice().sort((a, b) => a.Slot - b.Slot);
  const rows = sorted.map((player, index) => {
    const divider = index === 0 || sorted[index - 1].Team !== player.Team
      ? `<tr class="teamSplit"><td colspan="9">${player.Team === 'Enemy' ? 'Enemy team' : 'Your team'}</td></tr>` : '';
    const unread = new Set(player.UnreadColumns || []);
    const nameClass = player.edited.has('Name') ? 'edited'
      : (['Low', 'None'].includes(player.NameConfidence) ? 'lowconf' : '');

    const statCells = STATS.map(stat => {
      const cls = player.edited.has(stat) ? 'edited' : (unread.has(stat) ? 'unread' : '');
      const hint = unread.has(stat) ? ' title="There was a value here but it could not be read"' : '';
      // Elims/assists/deaths are one or two digits; damage and healing run to
      // five, so they get the width and the narrow ones give it up.
      const wide = ['Damage', 'Healing', 'Mitigated'].includes(stat) ? ' wide' : '';
      return `<td><input class="num${wide} ${cls}" type="number" min="0" value="${player[stat]}"
        data-slot="${player.Slot}" data-field="${stat}"${hint}></td>`;
    }).join('');

    return `${divider}
      <tr class="${player.Team.toLowerCase()} ${player.Name === selectedPlayer ? 'me' : ''}">
        <td><input value="${escapeHtml(player.Name)}" class="${nameClass}"
              data-slot="${player.Slot}" data-field="Name" maxlength="12"
              ${nameClass === 'lowconf' ? 'title="OCR was not confident about this name"' : ''}></td>
        <td class="role">${escapeHtml(player.Role)}</td>
        <td><span class="heroCell">${heroPortrait(player.Hero, 24)}
          <select data-slot="${player.Slot}" data-field="Hero">
            <option value="Unknown"${player.Hero === 'Unknown' ? ' selected' : ''}>Unknown</option>
            ${ALL_HEROES.map(h => `<option${h === player.Hero ? ' selected' : ''}>${escapeHtml(h)}</option>`).join('')}
          </select></span></td>
        ${statCells}
      </tr>`;
  }).join('');

  host.innerHTML = `
    <div class="detail">
      <div class="head">
        <span class="sub">${new Date(match.Timestamp).toLocaleString()}</span>
        <label class="matchField">Map
          <input id="mapInput" list="mapNames" value="${escapeHtml(extractMapName(match.Map))}" maxlength="40">
        </label>
        <label class="matchField">Duration
          <input id="durationInput" value="${formatDuration(match.DurationSeconds)}" inputmode="numeric" pattern="\\d{1,3}:\\d{2}|\\d+" title="Use m:ss, for example 8:35">
        </label>
        <select id="outcomeSelect" style="width:auto;">
          <option value="AllyWin"${match.Outcome === 'AllyWin' ? ' selected' : ''}>Your team won</option>
          <option value="EnemyWin"${match.Outcome === 'EnemyWin' ? ' selected' : ''}>Your team lost</option>
          <option value="Unknown"${!['AllyWin', 'EnemyWin'].includes(match.Outcome) ? ' selected' : ''}>Unknown</option>
        </select>
        <label class="matchField excludeToggle" title="A long match can get photographed twice - after a round and again at the end - and the scoreboard accumulates, so the earlier shot is a partial copy. Untick it out of the stats rather than editing the names.">
          <input type="checkbox" id="excludeToggle"${match.Excluded ? ' checked' : ''}>
          Don't count this match
        </label>
      </div>
      ${match.Excluded ? '<p class="sub" style="margin:0 0 10px;">Kept for reference, left out of every stat.</p>' : ''}

      <table class="sbTable">
        <thead><tr>
          <th>Player</th><th>Role</th><th>Hero</th>
          <th>E</th><th>A</th><th>D</th><th>DMG</th><th>Heal</th><th>Mit</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>

      <p class="flagKey">
        <span><i class="dot w"></i>value on screen but unreadable</span>
        <span><i class="dot d"></i>name OCR was unsure of</span>
        <span><i class="dot g"></i>your correction</span>
      </p>

      <div class="shotWrap">
        <img class="shot" id="matchShot" src="../screenshots/${encodeURIComponent(match.Screenshot || '')}" alt=""
             title="Open full size"
             onerror="this.replaceWith(Object.assign(document.createElement('p'),
               {className:'shotMissing', textContent:'Source screenshot not found in screenshots\\\\'}))">
        <p class="shotHint">Click to open full size.</p>
      </div>
    </div>`;

  // Editing a field used to call renderAll(), which rebuilt both charts and all
  // three tabs - so the row you were working in was destroyed and rebuilt under
  // the cursor. Now each handler touches only what it changed and marks the
  // tabs you can't see as stale, so they refresh when you next look at them.
  host.querySelectorAll('input[data-field], select[data-field]').forEach(el => {
    el.addEventListener('change', () => {
      const slot = Number(el.dataset.slot);
      const field = el.dataset.field;
      const value = el.type === 'number' ? Number(el.value) : el.value.trim();
      correctPlayerField(match.Id, slot, field, value);

      el.classList.remove('unread', 'lowconf');
      el.classList.add('edited');
      if (field === 'Hero') {
        // Keep the portrait beside the dropdown honest.
        const cell = el.closest('.heroCell');
        const portrait = cell && cell.querySelector('.portrait');
        if (portrait) portrait.outerHTML = heroPortrait(value, 24);
      }
      markStale('overview', 'everyone');
    });
  });

  const shot = document.getElementById('matchShot');
  if (shot) shot.addEventListener('click', () => window.open(shot.src, '_blank'));

  document.getElementById('excludeToggle').addEventListener('change', e => {
    correctMatchField(match.Id, 'Excluded', e.target.checked);
    // The list row and the header count both show this, and they are cheap.
    renderMatchList();
    renderMatchCount();
    markStale('overview', 'everyone');
  });

  document.getElementById('outcomeSelect').addEventListener('change', e => {
    correctMatchField(match.Id, 'Outcome', e.target.value);
    renderMatchList();
    markStale('overview');
  });

  document.getElementById('mapInput').addEventListener('change', e => {
    const value = canonicalMapName(e.target.value) || e.target.value.trim();
    if (!value) return;
    e.target.value = value;
    correctMatchField(match.Id, 'Map', value);
    renderMatchList();
    markStale('overview');
  });

  document.getElementById('durationInput').addEventListener('change', e => {
    const seconds = parseDuration(e.target.value);
    if (seconds === null) {
      e.target.setCustomValidity('Use m:ss, for example 8:35.');
      e.target.reportValidity();
      return;
    }
    e.target.setCustomValidity('');
    correctMatchField(match.Id, 'DurationSeconds', seconds);
    markStale('overview');
  });
}

function renderMatches() {
  renderFilterControls();
  renderMatchList();
  renderMatchDetail();
}

document.getElementById('filterMap').addEventListener('change', e => {
  filters.map = e.target.value;
  renderMatches();
});
document.getElementById('clearFilters').addEventListener('click', () => {
  filters.player = OW_OWNER; filters.hero = ''; filters.map = '';
  renderMatches();
});

// ---------------------------------------------------------------------------
// Everyone seen
// ---------------------------------------------------------------------------

function renderEveryone() {
  renderRateChips('everyoneRateChips', () => { renderEveryone(); markStale('overview'); });
  document.getElementById('everyoneHead').innerHTML =
    `<th>Name</th><th>Seen</th><th>Status</th>${statHeaders()}<th>Top hero</th>`;

  const byName = new Map();
  for (const match of getCountedMatches()) {
    for (const p of match.Players) {
      if (!byName.has(p.Name)) byName.set(p.Name, []);
      byName.get(p.Name).push({ match, player: p });
    }
  }

  const rosterByName = new Map((typeof OW_ROSTER !== 'undefined' ? OW_ROSTER : []).map(r => [r.Name, r]));

  const rows = [...byName.entries()].sort((a, b) => {
    const at = OW_TRACKED_PLAYERS.includes(a[0]), bt = OW_TRACKED_PLAYERS.includes(b[0]);
    if (at !== bt) return at ? -1 : 1;
    return b[1].length - a[1].length;
  });

  document.getElementById('everyoneBody').innerHTML = rows.map(([name, items]) => {
    const heroes = {};
    for (const i of items) heroes[i.player.Hero] = (heroes[i.player.Hero] || 0) + 1;
    const topHero = Object.entries(heroes).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Unknown';

    const entry = rosterByName.get(name);
    const renamed = Object.values(corrections.roster).includes(name);
    const status = OW_TRACKED_PLAYERS.includes(name) ? 'Tracked'
      : renamed || entry?.Confirmed ? 'Confirmed'
      : items.some(i => ['Low', 'None'].includes(i.player.NameConfidence)) ? 'Unsure' : 'Read';

    return `<tr>
      <td><input value="${escapeHtml(name)}" data-was="${escapeHtml(name)}" maxlength="12"
            class="${renamed ? 'edited' : status === 'Unsure' ? 'lowconf' : ''}"></td>
      <td>${items.length}</td>
      <td class="muted">${status}</td>
      ${statCells(usableRows(items))}
      <td><span class="heroCell right">${heroPortrait(topHero, 22)}${escapeHtml(topHero)}</span></td>
    </tr>`;
  }).join('');

  document.querySelectorAll('#everyoneBody input').forEach(input => {
    input.addEventListener('change', () => {
      const wasCalled = input.dataset.was;
      const name = input.value.trim();
      if (!name || name === wasCalled) return;
      renameEverywhere(wasCalled, name);
      // A rename merges rows together, so this table really does have to be
      // rebuilt - but the other tabs can wait until you open them.
      input.classList.add('edited');
      renderEveryone();
      markStale('overview', 'matches');
    });
  });
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function renderMatchCount() {
  const total = OW_DATA.length;
  const skipped = total - getCountedMatches().length;
  document.getElementById('matchCount').textContent =
    `${total} match${total === 1 ? '' : 'es'} captured` +
    (skipped ? ` · ${skipped} not counted` : '');
}

function renderAll() {
  stale.clear();
  renderMatchCount();
  renderSaveBar();
  renderOverview();
  renderMatches();
  renderEveryone();
}

const TABS = ['overview', 'matches', 'everyone'];
const RENDERERS = { overview: renderOverview, matches: renderMatches, everyone: renderEveryone };

// Tabs marked stale are re-rendered when you switch to them, not when the edit
// happens - so correcting a scoreboard never pays for rebuilding charts and
// tables you aren't looking at.
const stale = new Set();
let activeTab = 'overview';

function markStale(...tabs) {
  for (const tab of tabs) {
    if (tab === activeTab) RENDERERS[tab]();
    else stale.add(tab);
  }
}

function showTab(tab) {
  if (!TABS.includes(tab)) tab = 'overview';
  activeTab = tab;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  // Panel ids are prefixed so they can't collide with the "#overview" style
  // hash - otherwise loading a bookmarked tab made the browser scroll the
  // section into view and pushed the header off screen.
  for (const id of TABS) document.getElementById('panel-' + id).hidden = id !== tab;
  if (stale.has(tab)) { stale.delete(tab); RENDERERS[tab](); }
}

document.querySelectorAll('nav button').forEach(button => {
  // Reflected in the URL so a tab can be linked to, and so a reload keeps you
  // where you were.
  button.addEventListener('click', () => {
    history.replaceState(null, '', '#' + button.dataset.tab);
    showTab(button.dataset.tab);
  });
});
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

// Everything drawn in HTML follows the theme through CSS on its own; only the
// canvases have colours baked in, and they live on the Overview.
window.addEventListener('owthemechange', () => markStale('overview'));

document.getElementById('downloadBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(buildCorrectionsFile(), null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'ow-corrections.json';
  link.click();
  URL.revokeObjectURL(link.href);
});

document.getElementById('discardBtn').addEventListener('click', () => {
  if (!confirm('Discard all pending corrections?')) return;
  corrections = { matches: {}, roster: {} };
  saveCorrections();
  renderAll();
});

// Called by main.js once the theme is settled, so the first charts are drawn
// in the right colours.
export function start() {
  renderAll();
  showTab(location.hash.slice(1));
}
