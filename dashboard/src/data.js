// The matches as the views see them, and editing them.
//
// OW_DATA (and OW_ROSTER, OW_TRACKED_PLAYERS, OW_OWNER) are filled from the
// database by db.js before any view is imported; OW_PORTRAITS comes from
// public/portraits.js.

import { saveMatchField, savePlayerField, renamePlayerEverywhere, applyMatchEdit, applyPlayerEdit, isReadOnly } from './db.js';
import { escapeHtml } from './util.js';
import { clearAwards } from './awards.js';
import { clearPlaystyle } from './playstyle.js';

// Overwatch always lists your own team first, so AllyWin means the capturing
// player's team won; whether it's a win for a given row depends on which side
// of the scoreboard they were on.
export function didWin(outcome, team) {
  if (outcome === 'AllyWin') return team === 'Ally';
  if (outcome === 'EnemyWin') return team === 'Enemy';
  return null;
}

export function outcomeBadge(outcome, team = 'Ally') {
  const won = didWin(outcome, team);
  if (won === null) return '<span class="badge unknown">Unknown</span>';
  return won ? '<span class="badge win">Win</span>' : '<span class="badge loss">Loss</span>';
}

// Which fields of a row a person set rather than OCR - drawn green.
function editedFields(player) {
  const fields = new Set(player.StatsConfirmed || []);
  if (player.HeroConfirmed) fields.add('Hero');
  if (player.NameConfirmed) fields.add('Name');
  return fields;
}

// Rebuilding ~5,800 player objects on every render made the page feel like it
// was reloading. They only change when an edit does, so build them once.
let matchCache = null;
let countedCache = null;
const historyCache = new Map();

export function invalidateMatchCache() { matchCache = null; countedCache = null; historyCache.clear(); clearAwards(); clearPlaystyle(); }

export function getMatches() {
  if (matchCache) return matchCache;
  matchCache = OW_DATA.map(match => ({
    ...match,
    Excluded: !!match.Excluded,
    Players: match.Players.map(player => ({ ...player, edited: editedFields(player) })),
  })).sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp));
  return matchCache;
}

// Every statistic is built from this: an excluded capture (the same match
// photographed twice) stays browsable in Matches but counts towards nothing.
export function getCountedMatches() {
  if (!countedCache) countedCache = getMatches().filter(m => !m.Excluded);
  return countedCache;
}

// Every appearance of one player, oldest first: { match, player, won }.
export function historyFor(name) {
  if (historyCache.has(name)) return historyCache.get(name);
  const out = [];
  for (const match of getCountedMatches().slice().reverse()) {
    for (const player of match.Players) {
      if (player.Name === name) out.push({ match, player, won: didWin(match.Outcome, player.Team) });
    }
  }
  historyCache.set(name, out);
  return out;
}

// Every row of every counted match, oldest first - for comparing an account
// with everyone else on the same hero or map.
export function allRows() {
  const out = [];
  for (const match of getCountedMatches().slice().reverse()) {
    for (const player of match.Players) out.push({ match, player, won: didWin(match.Outcome, player.Team) });
  }
  return out;
}

export function trackedAccounts() {
  const counts = new Map();
  for (const m of getCountedMatches()) for (const p of m.Players) counts.set(p.Name, (counts.get(p.Name) || 0) + 1);
  const tracked = OW_TRACKED_PLAYERS.filter(n => counts.has(n));
  return tracked.map(name => ({ name, games: counts.get(name) }));
}

// ---------------------------------------------------------------------------
// Map pictures
// ---------------------------------------------------------------------------

// public/maps/<slug>.webp, 640x400, downloaded from owherostats.com
// (2026-12-18). The two Clash maps have no picture; their tiles stay plain.
const MAP_SLUGS = new Set([
  'aatlis', 'antarctic-peninsula', 'blizzard-world', 'busan', 'circuit-royal', 'colosseo', 'dorado',
  'eichenwalde', 'esperanca', 'grimsvotn', 'havana', 'hollywood', 'ilios', 'junkertown', 'king-s-row',
  'lijiang-tower', 'midtown', 'neon-junction', 'nepal', 'new-junk-city', 'new-queen-street', 'numbani',
  'oasis', 'paraiso', 'rialto', 'route-66', 'runasapi', 'samoa', 'shambali-monastery', 'suravasa',
  'watchpoint-gibraltar',
]);
const mapSlug = name => (name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The picture's URL for a map name ("King's Row"), or null.
export function mapImage(name) {
  const slug = mapSlug(name);
  // A full URL, not "maps/x.webp": these go into CSS variables, and a relative
  // url() there resolves against the stylesheet - /assets/ in a build - not
  // the page, so on the hosted site the pictures 404'd while dev was fine.
  return MAP_SLUGS.has(slug) ? new URL(`maps/${slug}.webp`, document.baseURI).href : null;
}

// A small rounded thumbnail, or nothing when there's no picture.
export function mapThumb(name, width = 48) {
  const src = mapImage(name);
  return src ? `<img class="mapThumb" src="${src}" alt="" loading="lazy" style="width:${width}px;height:${Math.round(width * 0.625)}px">` : '';
}

// ---------------------------------------------------------------------------
// Portraits
// ---------------------------------------------------------------------------

const PORTRAITS = typeof OW_PORTRAITS === 'undefined' ? {} : OW_PORTRAITS;

export function heroPortrait(hero, size = 28) {
  const file = PORTRAITS[hero];
  const style = `width:${size}px;height:${size}px;`;
  if (!file) {
    const initials = (hero || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
    return `<span class="portrait blank" style="${style}font-size:${Math.round(size * 0.36)}px;">${escapeHtml(initials)}</span>`;
  }
  return `<img class="portrait" style="${style}" src="portraits/${encodeURIComponent(file)}"
            alt="" title="${escapeHtml(hero)}" loading="lazy">`;
}

// An account's picture: public/avatars/<name>.webp, or .png if there's no
// .webp; the first letter in the circle shows through when neither exists.
export function accountAvatar(name, size = 40) {
  const initial = escapeHtml((name || '?').charAt(0).toUpperCase());
  return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">
      <img src="avatars/${encodeURIComponent(name)}.webp" alt="" onerror="if (this.src.endsWith('.webp')) this.src = this.src.replace(/\.webp$/, '.png'); else this.remove()">
      <span class="avatarInitial">${initial}</span>
    </span>`;
}

// ---------------------------------------------------------------------------
// Editing - straight to the database
// ---------------------------------------------------------------------------

// The shell registers how to redraw after a failed save puts a value back.
let redrawAll = () => {};
export function onRevert(fn) { redrawAll = fn; }

let statusTimer = null;
function setSaveStatus(text, kind = '') {
  const el = document.getElementById('saveStatus');
  if (!el) return;
  clearTimeout(statusTimer);
  el.textContent = text;
  el.className = `saveStatus ${kind}`;
  if (kind === 'ok') statusTimer = setTimeout(() => { el.textContent = ''; }, 2500);
}

// The local copy changes first, so the page responds instantly; if the save
// is refused or fails, the copy is put back and the page redrawn, so the page
// never claims a change the database doesn't have.
async function persist(write, revert) {
  setSaveStatus('Saving…');
  try {
    await write();
    setSaveStatus('Saved', 'ok');
  } catch (e) {
    revert();
    invalidateMatchCache();
    setSaveStatus(isReadOnly() ? 'View only - this account can\'t edit' : `Not saved: ${e.message}`, 'error');
    document.body.classList.toggle('readOnly', isReadOnly());
    redrawAll();
  }
}

const rawMatch = id => OW_DATA.find(m => m.Id === id);
function restore(target, snapshot) {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, snapshot);
}

export function correctMatchField(matchId, field, value) {
  const match = rawMatch(matchId);
  const before = structuredClone(match);
  applyMatchEdit(match, field, value);
  invalidateMatchCache();
  persist(() => saveMatchField(matchId, field, value), () => restore(match, before));
}

export function correctPlayerField(matchId, slot, field, value) {
  const match = rawMatch(matchId);
  const before = structuredClone(match);
  applyPlayerEdit(match.Players.find(p => p.Slot === slot), field, value);
  invalidateMatchCache();
  persist(() => savePlayerField(matchId, slot, field, value), () => restore(match, before));
}

export function renameEverywhere(wasCalled, name) {
  // The database write needs the matches as they were, to find who to rename.
  const affected = OW_DATA.filter(m => m.Players.some(p => p.Name === wasCalled));
  const before = affected.map(m => structuredClone(m));
  for (const m of affected) for (const p of m.Players) if (p.Name === wasCalled) applyPlayerEdit(p, 'Name', name);
  invalidateMatchCache();
  persist(() => renamePlayerEverywhere(before, wasCalled, name), () => affected.forEach((m, i) => restore(m, before[i])));
}

export { isReadOnly };
