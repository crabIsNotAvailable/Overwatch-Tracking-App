// Everyone seen: every player in the filtered matches, with a box to fix a
// misread name everywhere it appears. Reached from the account menu - most
// strangers' names come through garbled, so it's a tool, not a main tab.

import { passesScope, inPeriod, STATS, SHORT_STAT, statUnit, usableRows, rateAverage } from '../state.js';
import { allRows, heroPortrait, renameEverywhere, isReadOnly } from '../data.js';
import { escapeHtml, formatStat } from '../util.js';
import { markStale } from '../nav.js';

export function renderEveryone() {
  document.getElementById('everyoneHead').innerHTML =
    `<th>Name</th><th>Seen</th><th>Status</th>${STATS.map(s => `<th>${escapeHtml(SHORT_STAT[s])} <span class="unit">${escapeHtml(statUnit(s))}</span></th>`).join('')}<th>Top hero</th>`;

  const byName = new Map();
  for (const r of allRows()) {
    if (!passesScope(r) || !inPeriod(r)) continue;
    if (!byName.has(r.player.Name)) byName.set(r.player.Name, []);
    byName.get(r.player.Name).push(r);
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
    const renamed = items.some(i => i.player.NameConfirmed);
    const status = OW_TRACKED_PLAYERS.includes(name) ? 'Tracked'
      : renamed || rosterByName.get(name)?.Confirmed ? 'Confirmed'
      : items.some(i => ['Low', 'None'].includes(i.player.NameConfidence)) ? 'Unsure' : 'Read';
    const usable = usableRows(items);
    return `<tr>
      <td><input value="${escapeHtml(name)}" data-was="${escapeHtml(name)}" maxlength="12" class="${renamed ? 'edited' : status === 'Unsure' ? 'lowconf' : ''}"></td>
      <td>${items.length}</td>
      <td class="muted">${status}</td>
      ${STATS.map(s => `<td>${formatStat(s, rateAverage(usable, s))}</td>`).join('')}
      <td><span class="heroCell right">${heroPortrait(topHero, 22)}${escapeHtml(topHero)}</span></td>
    </tr>`;
  }).join('');

  document.querySelectorAll('#everyoneBody input').forEach(input => {
    input.addEventListener('change', () => {
      const wasCalled = input.dataset.was, name = input.value.trim();
      if (!name || name === wasCalled) return;
      renameEverywhere(wasCalled, name);
      renderEveryone();
      markStale('overview', 'heroes', 'maps', 'profile', 'matches');
    });
    if (isReadOnly()) input.disabled = true;
  });
}
