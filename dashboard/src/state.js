// What you're looking at: which account, which period, which map type and
// role, and in what unit. Every tab reads the same state, so changing a filter
// on one tab carries to the others.

import { extractMapName } from './heroData.js';

// ---------------------------------------------------------------------------
// Map types
// ---------------------------------------------------------------------------

// Read off the mode text in the map banner of the user's own screenshots
// ("HYBRID - COMPETITIVE | NEON JUNCTION"), which covered every map in the log
// except Grimsvotn - whose banner, checked by eye, says PAYLOAD. "Payload" is
// what the in-game banner calls escort maps in competitive.
export const MAP_TYPES = ['Control', 'Payload', 'Hybrid', 'Push', 'Flashpoint'];
const MAP_TYPE_OF = {
  'Antarctic Peninsula': 'Control', 'Busan': 'Control', 'Ilios': 'Control', 'Lijiang Tower': 'Control',
  'Nepal': 'Control', 'Oasis': 'Control', 'Samoa': 'Control',
  'Circuit Royal': 'Payload', 'Dorado': 'Payload', 'Grimsvotn': 'Payload', 'Havana': 'Payload',
  'Junkertown': 'Payload', 'Rialto': 'Payload', 'Route 66': 'Payload', 'Shambali Monastery': 'Payload',
  'Watchpoint: Gibraltar': 'Payload',
  'Blizzard World': 'Hybrid', 'Eichenwalde': 'Hybrid', 'Hollywood': 'Hybrid', "King's Row": 'Hybrid',
  'Midtown': 'Hybrid', 'Neon Junction': 'Hybrid', 'Numbani': 'Hybrid', 'Paraíso': 'Hybrid',
  'Colosseo': 'Push', 'Esperança': 'Push', 'New Queen Street': 'Push', 'Runasapi': 'Push',
  'Aatlis': 'Flashpoint', 'New Junk City': 'Flashpoint', 'Suravasa': 'Flashpoint',
  'Hanaoka': 'Clash', 'Throne of Anubis': 'Clash',
};
export function mapTypeOf(mapText) { return MAP_TYPE_OF[extractMapName(mapText)] || 'Other'; }

export const ROLES = ['Tank', 'DPS', 'Support'];

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

// Rolling windows ending now, rather than calendar ones: on the 1st of the
// month a calendar "this month" would be empty. `bucket` is how charts group
// games in that period - every game is readable for a week or a month, but a
// year of games as single points is noise, so those are averaged per week,
// and all time per month.
export const PERIODS = {
  week: { label: 'Week', days: 7, bucket: 'game', phrase: 'the last 7 days' },
  month: { label: 'Month', days: 30, bucket: 'game', phrase: 'the last 30 days' },
  year: { label: 'Year', days: 365, bucket: 'week', phrase: 'the last 12 months' },
  all: { label: 'All time', days: null, bucket: 'month', phrase: 'all time' },
};

// A specific calendar week, month or year can be picked instead of the
// rolling window (the ^ on the period bar). Keys are local-time:
// week 'YYYY-MM-DD' (its Monday), month 'YYYY-MM', year 'YYYY'.
const pad = n => String(n).padStart(2, '0');
function unitStart(period, date) {
  const d = new Date(date);
  if (period === 'week') { d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; }
  if (period === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
  return new Date(d.getFullYear(), 0, 1);
}
function unitAfter(period, start) {
  const d = new Date(start);
  if (period === 'week') d.setDate(d.getDate() + 7);
  else if (period === 'month') d.setMonth(d.getMonth() + 1);
  else d.setFullYear(d.getFullYear() + 1);
  return d;
}
function unitBefore(period, start) {
  const d = new Date(start);
  if (period === 'week') d.setDate(d.getDate() - 7);
  else if (period === 'month') d.setMonth(d.getMonth() - 1);
  else d.setFullYear(d.getFullYear() - 1);
  return d;
}
function keyOf(period, start) {
  if (period === 'week') return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  if (period === 'month') return `${start.getFullYear()}-${pad(start.getMonth() + 1)}`;
  return String(start.getFullYear());
}
function startOfKey(period, key) {
  const [y, m = 1, d = 1] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const KEY_SHAPE = { week: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-\d{2}$/, year: /^\d{4}$/ };
export function isPickable(period) { return !!KEY_SHAPE[period]; }
export function validPick(period, key) { return !!(key && KEY_SHAPE[period] && KEY_SHAPE[period].test(key)); }

// "Week of 14 Dec 2026" / "November 2026" / "2026", and a short form for the
// period bar button.
export function pickLabel(period, key, short = false) {
  const s = startOfKey(period, key);
  if (period === 'week') {
    const day = s.toLocaleDateString(undefined, short ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
    return short ? `Wk of ${day}` : `the week of ${day}`;
  }
  if (period === 'month') return s.toLocaleDateString(undefined, short ? { month: 'short', year: 'numeric' } : { month: 'long', year: 'numeric' });
  return key;
}

// The weeks/months/years that have games in them, newest first.
export function availablePicks(period, rows) {
  const counts = new Map();
  for (const r of rows) {
    const k = keyOf(period, unitStart(period, r.match.Timestamp));
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([key, games]) => ({ key, games, label: pickLabel(period, key) }));
}

// [start, end) of what the period bar selects, in ms.
export function periodRange(period = view.period, pick = view.periodPick) {
  if (validPick(period, pick)) {
    const s = startOfKey(period, pick);
    return { start: s.getTime(), end: unitAfter(period, s).getTime() };
  }
  return { start: periodStart(period), end: Infinity };
}
// The calendar unit before a picked one (Trends compares the two).
export function previousPick(period, pick) { return keyOf(period, unitBefore(period, startOfKey(period, pick))); }

export function periodPhrase(period = view.period, pick = view.periodPick) {
  return validPick(period, pick) ? pickLabel(period, pick) : PERIODS[period].phrase;
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

// Raw per-match totals are barely comparable between games: a 19-minute
// grind and a 5-minute hold produce wildly different totals from identical
// play, so per 10 minutes is the default. Per life divides by deaths + 1 - you
// play one more life than you lose - and answers how much you get done
// before dying.
export const RATE_MODES = {
  per10: { label: 'Per 10 min', unit: '/ 10m', phrase: 'per 10 minutes' },
  match: { label: 'Per match', unit: '/ match', phrase: 'per match' },
  life: { label: 'Per life', unit: '/ life', phrase: 'per life' },
};
export const STATS = ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated'];
export const VOLUME_STATS = new Set(['Damage', 'Healing', 'Mitigated']);
export const SHORT_STAT = { Elims: 'Elims', Assists: 'Assists', Deaths: 'Deaths', Damage: 'Dmg', Healing: 'Heal', Mitigated: 'Mit' };

// ---------------------------------------------------------------------------
// The state itself, remembered between visits
// ---------------------------------------------------------------------------

const KEY = 'owView.v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })();
// The unit used to be remembered under its own key; carry it over.
const legacyRate = (() => { try { return localStorage.getItem('owRateMode.v1'); } catch (e) { return null; } })();

export const view = {
  account: saved.account || null,
  period: PERIODS[saved.period] ? saved.period : 'month',
  // null = the rolling window ("the last 30 days"); otherwise a calendar key.
  periodPick: validPick(saved.period, saved.periodPick) ? saved.periodPick : null,
  mapType: MAP_TYPES.includes(saved.mapType) ? saved.mapType : '',
  role: ROLES.includes(saved.role) ? saved.role : '',
  rateMode: RATE_MODES[saved.rateMode] ? saved.rateMode : (RATE_MODES[legacyRate] ? legacyRate : 'per10'),
  trendLines: saved.trendLines !== false,
};

export function setView(changes) {
  Object.assign(view, changes);
  try { localStorage.setItem(KEY, JSON.stringify(view)); } catch (e) { /* not worth failing over */ }
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

export function periodStart(period = view.period, now = Date.now()) {
  const days = PERIODS[period].days;
  return days === null ? -Infinity : now - days * 86400000;
}

// The map type and role filters, without the period - Trends needs to compare
// one period with the one before it, so it applies the dates itself.
export function passesScope(row) {
  if (view.mapType && mapTypeOf(row.match.Map) !== view.mapType) return false;
  if (view.role && row.player.Role !== view.role) return false;
  return true;
}

export function inPeriod(row, period = view.period) {
  const t = new Date(row.match.Timestamp).getTime();
  const { start, end } = periodRange(period, period === view.period ? view.periodPick : null);
  return t >= start && t < end;
}

// Everything the bars at the top and bottom of the page select.
export function filterRows(rows) { return rows.filter(r => passesScope(r) && inPeriod(r)); }

// ---------------------------------------------------------------------------
// Stats in the chosen unit
// ---------------------------------------------------------------------------

export const average = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function per10(value, seconds) {
  if (!seconds) return null;
  return value / (seconds / 60) * 10;
}

// Deaths is the denominator of "per life", so dividing it by itself would
// print 1.0 for everyone. It stays a per-match count in that mode.
export function deathsStayPerMatch(stat) { return view.rateMode === 'life' && stat === 'Deaths'; }
export function statUnit(stat) { return deathsStayPerMatch(stat) ? '/ match' : RATE_MODES[view.rateMode].unit; }
export function statPhrase(stat) { return deathsStayPerMatch(stat) ? 'per match' : RATE_MODES[view.rateMode].phrase; }

// null means the row can't answer in this unit - an untimed match has no
// per-10 rate - and callers drop it rather than counting it as zero.
export function rateOf(row, stat) {
  const value = Number(row.player[stat]) || 0;
  if (view.rateMode === 'match' || deathsStayPerMatch(stat)) return value;
  if (view.rateMode === 'life') return value / ((Number(row.player.Deaths) || 0) + 1);
  return per10(value, row.match.DurationSeconds);
}

export function rateValues(rows, stat) {
  const xs = [];
  for (const r of rows) { const v = rateOf(r, stat); if (v !== null && Number.isFinite(v)) xs.push(v); }
  return xs;
}

export function rateAverage(rows, stat) {
  const xs = rateValues(rows, stat);
  return xs.length ? average(xs) : null;
}

export function usableRows(rows) {
  return view.rateMode === 'per10' ? rows.filter(r => r.match.DurationSeconds) : rows;
}

// A support heals several thousand per 10 minutes; anyone else a few hundred
// at most. Splitting at 2,000 kept 223 of 226 support games and dropped 5 of
// 6 tank games, so healing figures are taken from games where healing was the
// job. Always tested per 10 minutes, whatever the display unit.
const HEAL_FLOOR_PER10 = 2000;
export function isHealerRow(row) {
  const rate = per10(row.player.Healing, row.match.DurationSeconds);
  return rate !== null && rate >= HEAL_FLOOR_PER10;
}

export function winRate(rows) {
  const decided = rows.filter(r => r.won !== null);
  const wins = decided.filter(r => r.won).length;
  return { wins, losses: decided.length - wins, unknown: rows.length - decided.length,
           pct: decided.length ? wins / decided.length * 100 : null };
}
