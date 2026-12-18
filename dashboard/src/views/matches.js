// Match History: one row per match - what and when, your hero and line, your
// numbers, both teams - with awards (MVP, most damage ...). The chevron opens
// the full scoreboard under the row: every field editable and saved straight
// to the database, with the screenshot beneath when it's available.

import { view, passesScope, inPeriod, mapTypeOf, per10, STATS } from '../state.js';
import { ROLE_ORDER, HERO_ROLES, CANONICAL_MAPS, extractMapName, canonicalMapName } from '../heroData.js';
import { getMatches, didWin, heroPortrait, mapImage, correctMatchField, correctPlayerField, isReadOnly } from '../data.js';
import { matchAwards, milestones } from '../awards.js';
import { gamePlaystyle } from '../playstyle.js';
import { escapeHtml, formatDuration, parseDuration, round } from '../util.js';
import { markStale } from '../nav.js';

const ALL_HEROES = ROLE_ORDER.flatMap(r => HERO_ROLES[r]).sort();
const PAGE = 30;
let selectedMatchId = null;
let scrollToSelected = false;
let shown = PAGE;
const filters = { hero: '', map: '' };

const CHEVRON = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// From a chart point: open this match and bring it into view. Hero and map
// filters are cleared, as they're the ones that could hide it.
export function selectMatch(matchId) {
  selectedMatchId = matchId;
  scrollToSelected = true;
  filters.hero = '';
  filters.map = '';
}

function accountRow(match) {
  const player = match.Players.find(p => p.Name === view.account);
  return player ? { match, player, won: didWin(match.Outcome, player.Team) } : null;
}
function inScope(match) { const r = accountRow(match); return r && passesScope(r) && inPeriod(r); }
function passesLocal(match) {
  if (filters.map && extractMapName(match.Map) !== filters.map) return false;
  if (filters.hero && accountRow(match).player.Hero !== filters.hero) return false;
  return true;
}

function timeAgo(ts) {
  const mins = (Date.now() - new Date(ts).getTime()) / 60000;
  if (mins < 60) return `${Math.max(1, Math.round(mins))} min ago`;
  const hours = mins / 60;
  if (hours < 24) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return new Date(ts).toLocaleDateString();
}

export function renderMatches() {
  document.getElementById('mapNames').innerHTML = CANONICAL_MAPS.map(m => `<option value="${escapeHtml(m)}"></option>`).join('');
  const scoped = getMatches().filter(inScope);
  renderFilterControls(scoped);
  const matches = scoped.filter(passesLocal);
  document.getElementById('filterCount').textContent = `${matches.length} of ${scoped.length} matches`;

  const host = document.getElementById('matchList');
  if (!matches.length) {
    host.innerHTML = '<div class="card"><p class="empty">No matches in these filters.</p></div>';
    return;
  }
  // A match opened from elsewhere is shown even if it's past the first page.
  const index = matches.findIndex(m => m.Id === selectedMatchId);
  if (index >= shown) shown = Math.ceil((index + 1) / PAGE) * PAGE;

  host.innerHTML = matches.slice(0, shown).map(m =>
    rowHtml(m) + (m.Id === selectedMatchId ? `<div class="mhDetail">${detailHtml(m)}</div>` : '')).join('') +
    (matches.length > shown ? `<button class="ghost mhMore" id="mhMore" type="button">Show ${Math.min(PAGE, matches.length - shown)} more of ${matches.length - shown}</button>` : '');

  host.querySelectorAll('.mhRow').forEach(row => row.addEventListener('click', () => {
    selectedMatchId = selectedMatchId === row.dataset.id ? null : row.dataset.id;
    renderMatches();
  }));
  const more = document.getElementById('mhMore');
  if (more) more.addEventListener('click', () => { shown += PAGE; renderMatches(); });

  const open = matches.find(m => m.Id === selectedMatchId);
  if (open) {
    wireDetail(host.querySelector('.mhDetail'), open);
    if (scrollToSelected) {
      host.querySelector(`.mhRow[data-id="${CSS.escape(open.Id)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }
  scrollToSelected = false;
}

function renderFilterControls(scoped) {
  const heroes = new Map(), maps = new Map();
  for (const m of scoped) {
    const hero = accountRow(m).player.Hero;
    if (hero && hero !== 'Unknown') heroes.set(hero, (heroes.get(hero) || 0) + 1);
    const map = extractMapName(m.Map);
    maps.set(map, (maps.get(map) || 0) + 1);
  }
  if (filters.hero && !heroes.has(filters.hero)) filters.hero = '';
  if (filters.map && !maps.has(filters.map)) filters.map = '';
  const ranked = [...heroes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  document.getElementById('filterHeroChips').innerHTML = ranked.length <= 1 ? '' :
    `<button class="chip ${filters.hero ? '' : 'active'}" data-hero="">All heroes</button>` +
    ranked.map(([hero, n]) => `<button class="chip ${hero === filters.hero ? 'active' : ''}" data-hero="${escapeHtml(hero)}">
        ${heroPortrait(hero, 22)}${escapeHtml(hero)}<span class="n">${n}</span></button>`).join('');
  document.getElementById('filterMap').innerHTML = '<option value="">Any map</option>' +
    [...maps.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) =>
      `<option value="${escapeHtml(name)}"${name === filters.map ? ' selected' : ''}>${escapeHtml(name)} (${n})</option>`).join('');
  document.getElementById('clearFilters').hidden = !(filters.hero || filters.map);
  document.querySelectorAll('#filterHeroChips .chip').forEach(chip =>
    chip.addEventListener('click', () => { filters.hero = chip.dataset.hero; shown = PAGE; renderMatches(); }));
}

// ---------------------------------------------------------------------------
// A row
// ---------------------------------------------------------------------------

function statLine(label, value, seconds) {
  if (!value) return '';
  const rate = per10(value, seconds);
  return `<span><b>${round(value)}</b> ${label}${rate !== null ? ` <span class="unit">· ${round(rate)} / 10m</span>` : ''}</span>`;
}

function teamHtml(players, mvp) {
  return `<div class="mhTeam">${players.map(p => `
      <span class="mhPlayer ${p.Name === view.account ? 'me' : ''}" title="${escapeHtml(`${p.Name} · ${p.Hero}`)}">
        ${heroPortrait(p.Hero, 18)}<span>${escapeHtml(p.Name)}${p.Slot === mvp ? ' <b title="MVP">★</b>' : ''}</span>
      </span>`).join('')}</div>`;
}

function rowHtml(match) {
  const { player: me, won } = accountRow(match);
  const result = won === null ? 'unknown' : won ? 'win' : 'loss';
  const awards = matchAwards(match);
  // Awards against the lobby first (MVP leads), then the game's playstyle
  // (its best fit, see playstyle.js), then personal milestones.
  const style = gamePlaystyle(me, match.DurationSeconds);
  const tags = [
    ...(awards.tags.get(me.Slot) || []).map(label => ({ label, tier: label === 'MVP' ? 'mvp' : '' })),
    ...(style ? [{ label: style.name, tier: 'style', title: `${style.profile}: ${style.blurb}` }] : []),
    ...milestones(me, match.DurationSeconds),
  ];
  const ratio = me.Deaths ? ((Number(me.Elims) + Number(me.Assists)) / me.Deaths).toFixed(2) : 'Perfect';
  const ally = match.Players.filter(p => p.Team === 'Ally').sort((a, b) => a.Slot - b.Slot);
  const enemy = match.Players.filter(p => p.Team === 'Enemy').sort((a, b) => a.Slot - b.Slot);
  const img = mapImage(extractMapName(match.Map));
  return `<div class="card mhRow ${result} ${match.Id === selectedMatchId ? 'open' : ''} ${match.Excluded ? 'excluded' : ''}" data-id="${escapeHtml(match.Id)}">
      ${img ? `<div class="mhBg" style="--map-img:url(${img})" aria-hidden="true"></div>` : ''}
      <div class="mhMeta">
        <span class="mhMap">${escapeHtml(extractMapName(match.Map))}</span>
        <span class="mhAgo">${escapeHtml(mapTypeOf(match.Map))} · ${escapeHtml(timeAgo(match.Timestamp))}</span>
        <hr>
        <span class="mhResult">${match.Excluded ? 'Not counted' : result === 'win' ? 'Victory' : result === 'loss' ? 'Defeat' : 'Result unknown'}</span>
        <span class="mhAgo">${formatDuration(match.DurationSeconds)}</span>
      </div>
      <div class="mhYou">
        ${heroPortrait(me.Hero, 52)}
        <div>
          <div class="mhScore" title="Eliminations / assists / deaths">${me.Elims}<i>/</i>${me.Assists}<i>/</i><span class="d">${me.Deaths}</span></div>
          <div class="mhRatio">${ratio} (E+A)/D</div>
          <div class="mhHero">${escapeHtml(me.Hero)}</div>
        </div>
      </div>
      <div class="mhStats">
        ${statLine('damage', Number(me.Damage), match.DurationSeconds)}
        ${statLine('healing', Number(me.Healing), match.DurationSeconds)}
        ${statLine('mitigated', Number(me.Mitigated), match.DurationSeconds)}
        ${tags.length ? `<span class="mhTags">${tags.map(t =>
          `<span class="tag ${t.tier}"${t.title ? ` title="${escapeHtml(t.title)}"` : ''}>${t.tier && t.tier !== 'mvp' && t.tier !== 'style' ? '<i class="medal"></i>' : ''}${escapeHtml(t.label)}</span>`).join('')}</span>` : ''}
      </div>
      <div class="mhTeams">${teamHtml(ally, awards.mvp)}${teamHtml(enemy, awards.mvp)}</div>
      <button class="mhExpand" type="button" aria-label="${match.Id === selectedMatchId ? 'Close scoreboard' : 'Open scoreboard'}">${CHEVRON}</button>
    </div>`;
}

// ---------------------------------------------------------------------------
// The scoreboard under an open row
// ---------------------------------------------------------------------------

function detailHtml(match) {
  const sorted = match.Players.slice().sort((a, b) => a.Slot - b.Slot);
  const rows = sorted.map((player, index) => {
    const divider = index === 0 || sorted[index - 1].Team !== player.Team
      ? `<tr class="teamSplit"><td colspan="9">${player.Team === 'Enemy' ? 'Enemy team' : 'Your team'}</td></tr>` : '';
    const unread = new Set(player.UnreadColumns || []);
    const nameClass = player.edited.has('Name') ? 'edited' : (['Low', 'None'].includes(player.NameConfidence) ? 'lowconf' : '');
    const statCells = STATS.map(stat => {
      const cls = player.edited.has(stat) ? 'edited' : (unread.has(stat) ? 'unread' : '');
      const hint = unread.has(stat) ? ' title="There was a value here but it could not be read"' : '';
      const wide = ['Damage', 'Healing', 'Mitigated'].includes(stat) ? ' wide' : '';
      return `<td><input class="num${wide} ${cls}" type="number" min="0" value="${player[stat]}" data-slot="${player.Slot}" data-field="${stat}"${hint}></td>`;
    }).join('');
    return `${divider}
      <tr class="${player.Team.toLowerCase()} ${player.Name === view.account ? 'me' : ''}">
        <td><input value="${escapeHtml(player.Name)}" class="${nameClass}" data-slot="${player.Slot}" data-field="Name" maxlength="12"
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

  return `<div class="detail">
      <div class="head">
        <span class="sub">${new Date(match.Timestamp).toLocaleString()}</span>
        <label class="matchField">Map <input id="mapInput" list="mapNames" value="${escapeHtml(extractMapName(match.Map))}" maxlength="40"></label>
        <label class="matchField">Duration
          <input id="durationInput" value="${formatDuration(match.DurationSeconds)}" inputmode="numeric" pattern="\\d{1,3}:\\d{2}|\\d+" title="Use m:ss, for example 8:35"></label>
        <select id="outcomeSelect" style="width:auto;">
          <option value="AllyWin"${match.Outcome === 'AllyWin' ? ' selected' : ''}>Your team won</option>
          <option value="EnemyWin"${match.Outcome === 'EnemyWin' ? ' selected' : ''}>Your team lost</option>
          <option value="Unknown"${!['AllyWin', 'EnemyWin'].includes(match.Outcome) ? ' selected' : ''}>Unknown</option>
        </select>
        <label class="matchField excludeToggle" title="A long match can get photographed twice - after a round and again at the end - and the earlier shot is a partial copy. Leave it out of the stats rather than editing the names.">
          <input type="checkbox" id="excludeToggle"${match.Excluded ? ' checked' : ''}> Don't count this match</label>
      </div>
      <table class="sbTable">
        <thead><tr><th>Player</th><th>Role</th><th>Hero</th><th>E</th><th>A</th><th>D</th><th>DMG</th><th>Heal</th><th>Mit</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="flagKey">
        <span><i class="dot w"></i>value on screen but unreadable</span>
        <span><i class="dot d"></i>name OCR was unsure of</span>
        <span><i class="dot g"></i>set by hand</span>
      </p>
      <div class="shotWrap">
        <img class="shot" id="matchShot" src="screenshots/${encodeURIComponent(match.Screenshot || '')}" alt="" title="Open full size"
             onerror="this.parentNode.replaceWith(Object.assign(document.createElement('p'), {className:'shotMissing', textContent:'Screenshot not available here.'}))">
      </div>
    </div>`;
}

function wireDetail(host, match) {
  // A change redraws only what it affects; other tabs refresh when opened.
  const touched = () => markStale('overview', 'heroes', 'maps', 'profile', 'everyone');
  host.querySelectorAll('input[data-field], select[data-field]').forEach(el => {
    el.addEventListener('click', e => e.stopPropagation());
    el.addEventListener('change', () => {
      const value = el.type === 'number' ? Number(el.value) : el.value.trim();
      correctPlayerField(match.Id, Number(el.dataset.slot), el.dataset.field, value);
      el.classList.remove('unread', 'lowconf');
      el.classList.add('edited');
      if (el.dataset.field === 'Hero') {
        const portrait = el.closest('.heroCell')?.querySelector('.portrait');
        if (portrait) portrait.outerHTML = heroPortrait(value, 24);
      }
      touched();
    });
  });
  const shot = host.querySelector('#matchShot');
  if (shot) shot.addEventListener('click', () => window.open(shot.src, '_blank'));
  host.querySelector('#excludeToggle').addEventListener('change', e => { correctMatchField(match.Id, 'Excluded', e.target.checked); touched(); renderMatches(); });
  host.querySelector('#outcomeSelect').addEventListener('change', e => { correctMatchField(match.Id, 'Outcome', e.target.value); touched(); renderMatches(); });
  host.querySelector('#mapInput').addEventListener('change', e => {
    const value = canonicalMapName(e.target.value) || e.target.value.trim();
    if (!value) return;
    correctMatchField(match.Id, 'Map', value);
    touched();
    renderMatches();
  });
  host.querySelector('#durationInput').addEventListener('change', e => {
    const seconds = parseDuration(e.target.value);
    if (seconds === null) { e.target.setCustomValidity('Use m:ss, for example 8:35.'); e.target.reportValidity(); return; }
    e.target.setCustomValidity('');
    correctMatchField(match.Id, 'DurationSeconds', seconds);
    touched();
    renderMatches();
  });
  if (isReadOnly()) host.querySelectorAll('input, select').forEach(el => { el.disabled = true; });
}

export function wireMatchFilters() {
  document.getElementById('filterMap').addEventListener('change', e => { filters.map = e.target.value; shown = PAGE; renderMatches(); });
  document.getElementById('clearFilters').addEventListener('click', () => { filters.hero = ''; filters.map = ''; shown = PAGE; renderMatches(); });
}
