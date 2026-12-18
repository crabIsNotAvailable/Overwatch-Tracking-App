// The shell: header (account, tabs), the scope bar at the top (map type,
// role, unit), the period bar at the bottom, and switching between tabs.
//
// Three ideas shape the dashboard:
//
//   1. It's about one account at a time. Averaging your damage with nine
//      strangers' means nothing, so every tab shows the account picked in the
//      top-left, and strangers only appear when compared against.
//
//   2. A capture you cannot inspect is a capture you cannot trust. Match
//      History shows each scoreboard as it was read, beside its screenshot.
//
//   3. OCR gets things wrong, so every field is editable, and an edit is
//      saved to the database the moment you make it (db.js). The capture side
//      keeps your values on a re-read and learns from corrected names and
//      heroes.

import { view, setView, PERIODS, MAP_TYPES, ROLES, RATE_MODES, isPickable, pickLabel, availablePicks } from './state.js';
import { trackedAccounts, accountAvatar, onRevert, invalidateMatchCache, historyFor } from './data.js';
import { registerNav } from './nav.js';
import { escapeHtml, plural, capitalise } from './util.js';
import { renderOverview } from './views/overview.js';
import { renderHeroes, selectHero } from './views/heroes.js';
import { renderMaps, selectMap } from './views/maps.js';
import { renderMatches, selectMatch, wireMatchFilters } from './views/matches.js';
import { renderProfile } from './views/profile.js';
import { renderEveryone } from './views/everyone.js';

const TABS = ['overview', 'heroes', 'maps', 'matches', 'profile', 'everyone'];
const RENDERERS = { overview: renderOverview, heroes: renderHeroes, maps: renderMaps, matches: renderMatches, profile: renderProfile, everyone: renderEveryone };

// Tabs you aren't looking at re-render when you open them, not when something
// changes - an edit never pays for rebuilding charts you can't see.
const stale = new Set();
let activeTab = 'overview';

function markStale(...tabs) {
  for (const tab of tabs) {
    if (tab === activeTab) RENDERERS[tab]();
    else stale.add(tab);
  }
}

// After any filter or account change everything is out of date; only the
// tab on screen is drawn now.
function refreshAll() {
  for (const t of TABS) stale.add(t);
  stale.delete(activeTab);
  RENDERERS[activeTab]();
  renderChrome();
}

function showTab(tab) {
  if (tab === 'trends') tab = 'profile';   // the old name, in bookmarks
  if (!TABS.includes(tab)) tab = 'overview';
  // Profile reads every game, per 10 minutes: neither bar applies there.
  document.querySelector('.periodBar').hidden = tab === 'profile';
  document.querySelector('.scopeBar').hidden = tab === 'profile';
  activeTab = tab;
  document.querySelectorAll('nav [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  for (const id of TABS) document.getElementById('panel-' + id).hidden = id !== tab;
  if (stale.has(tab)) { stale.delete(tab); RENDERERS[tab](); }
}

function navigate(tab, opts = {}) {
  if (opts.hero) selectHero(opts.hero);
  if (opts.map) selectMap(opts.map);
  if (opts.matchId) selectMatch(opts.matchId);
  window.history.replaceState(null, '', '#' + tab);
  stale.add(tab);
  showTab(tab);
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------------------
// The bars and the account picker
// ---------------------------------------------------------------------------

function segmented(id, options, current, onPick) {
  const host = document.getElementById(id);
  host.innerHTML = options.map(([value, label]) =>
    `<button class="chip ${value === current ? 'active' : ''}" type="button" data-value="${escapeHtml(value)}">${escapeHtml(label)}</button>`).join('');
  host.querySelectorAll('[data-value]').forEach(b => b.addEventListener('click', () => onPick(b.dataset.value)));
}

function renderChrome() {
  segmented('mapTypeSeg', [['', 'All maps'], ...MAP_TYPES.map(t => [t, t])], view.mapType,
    v => { setView({ mapType: v }); refreshAll(); });
  segmented('roleSeg', [['', 'All roles'], ...ROLES.map(r => [r, r])], view.role,
    v => { setView({ role: v }); refreshAll(); });
  segmented('rateSeg', Object.entries(RATE_MODES).map(([k, m]) => [k, m.label]), view.rateMode,
    v => { setView({ rateMode: v }); refreshAll(); });
  renderPeriodBar();

  const accounts = trackedAccounts();
  document.getElementById('accountBtn').innerHTML = accountAvatar(view.account, 48);
  document.getElementById('accountName').textContent = view.account || '';
  document.getElementById('accountList').innerHTML = accounts.map(a => `
    <button class="accountItem ${a.name === view.account ? 'active' : ''}" type="button" role="menuitem" data-account="${escapeHtml(a.name)}">
      ${accountAvatar(a.name, 40)}<span><b>${escapeHtml(a.name)}</b><span class="sub">${plural(a.games, 'match')}</span></span>
    </button>`).join('');
  document.querySelectorAll('[data-account]').forEach(b => b.addEventListener('click', () => {
    setView({ account: b.dataset.account });
    closeMenu();
    refreshAll();
  }));
  const total = OW_DATA.length, skipped = OW_DATA.filter(m => m.Excluded).length;
  document.getElementById('matchCount').textContent = `${total} matches captured${skipped ? ` · ${skipped} not counted` : ''}`;
}

// Week / Month / Year / All time. The active one (bar All time) carries a ^
// that opens a list of the specific weeks/months/years with games in them;
// the first entry goes back to the rolling window.
const CARET = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m6 15 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const periodMenu = () => document.getElementById('periodMenu');

function renderPeriodBar() {
  const host = document.getElementById('periodSeg');
  host.innerHTML = Object.entries(PERIODS).map(([k, p]) => {
    if (k !== view.period) return `<button class="chip" type="button" data-period="${k}">${escapeHtml(p.label)}</button>`;
    const label = view.periodPick ? pickLabel(k, view.periodPick, true) : p.label;
    if (!isPickable(k)) return `<button class="chip active" type="button" data-period="${k}">${escapeHtml(label)}</button>`;
    return `<span class="chip active pickChip">
        <button type="button" class="pickLabel" data-open-picks>${escapeHtml(label)}</button>
        <button type="button" class="pickCaret" data-open-picks aria-haspopup="menu" aria-expanded="${!periodMenu().hidden}" aria-label="Choose a specific ${p.label.toLowerCase()}">${CARET}</button>
      </span>`;
  }).join('');
  host.querySelectorAll('[data-period]').forEach(b => b.addEventListener('click', () => {
    closePeriodMenu();
    if (b.dataset.period === view.period && !view.periodPick) return;
    setView({ period: b.dataset.period, periodPick: null });
    refreshAll();
  }));
  host.querySelectorAll('[data-open-picks]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    if (periodMenu().hidden) openPeriodMenu(); else closePeriodMenu();
  }));
}

function openPeriodMenu() {
  const period = view.period, p = PERIODS[period];
  const picks = availablePicks(period, historyFor(view.account));
  const item = (key, label, meta, on = (key || null) === view.periodPick) => `<button type="button" role="menuitemradio" class="periodItem ${on ? 'active' : ''}"
      aria-checked="${on}" data-pick="${escapeHtml(key)}"><span>${escapeHtml(label)}</span><span class="sub">${escapeHtml(meta)}</span></button>`;
  periodMenu().innerHTML = `<p class="menuLabel">Choose a ${p.label.toLowerCase()}</p>
    <div class="periodList">
      ${item('', capitalise(p.phrase), 'rolling')}
      ${picks.map(x => item(x.key, capitalise(x.label), plural(x.games, 'game'))).join('')}
    </div>`;
  periodMenu().hidden = false;
  periodMenu().querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    setView({ periodPick: b.dataset.pick || null });
    closePeriodMenu();
    refreshAll();
  }));
  const current = periodMenu().querySelector('.periodItem.active');
  if (current) current.scrollIntoView({ block: 'nearest' });
  renderPeriodBar();
}
function closePeriodMenu() {
  if (periodMenu().hidden) return;
  periodMenu().hidden = true;
  renderPeriodBar();
}

const menu = () => document.getElementById('accountMenu');
function closeMenu() { menu().hidden = true; document.getElementById('accountBtn').setAttribute('aria-expanded', 'false'); }

function wireChrome() {
  const btn = document.getElementById('accountBtn');
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const open = menu().hidden;
    menu().hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', e => { if (!menu().hidden && !menu().contains(e.target)) closeMenu(); });
  document.addEventListener('click', e => { if (!periodMenu().hidden && !periodMenu().contains(e.target)) closePeriodMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closePeriodMenu(); } });
  document.getElementById('everyoneLink').addEventListener('click', () => { closeMenu(); navigate('everyone'); });

  document.querySelectorAll('nav [data-tab]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.tab)));
  window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));
  // Only canvases have colours baked in; HTML follows the theme through CSS.
  window.addEventListener('owthemechange', () => markStale('overview', 'heroes', 'maps'));
  wireMatchFilters();
}

// Called by main.js once you're signed in and the matches have loaded.
export function start() {
  const accounts = trackedAccounts().map(a => a.name);
  if (!accounts.includes(view.account)) setView({ account: accounts.includes(OW_OWNER) ? OW_OWNER : accounts[0] || null });
  registerNav({ navigate, markStale });
  onRevert(() => { invalidateMatchCache(); refreshAll(); });
  wireChrome();
  renderChrome();
  for (const t of TABS) stale.add(t);
  showTab(location.hash.slice(1));
}
