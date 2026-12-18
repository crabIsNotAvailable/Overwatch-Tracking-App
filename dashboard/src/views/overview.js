// Overview: the account's headline numbers, four form-over-time charts, their
// heroes down the right, and their maps underneath. Every list links through
// to its own tab.

import { view, setView, PERIODS, filterRows, usableRows, isHealerRow, statPhrase, RATE_MODES } from '../state.js';
import { historyFor, heroPortrait, mapImage } from '../data.js';
import { bucketRows, lineChart, destroyCharts } from '../charts.js';
import { extractMapName } from '../heroData.js';
import { mapTypeOf } from '../state.js';
import { escapeHtml, formatPct, capitalise, plural } from '../util.js';
import { navigate } from '../nav.js';
import { tilesHtml, chartCard, cardHead, groupBy, summarise, winBar, emptyState, noGamesMessage } from './common.js';

export function renderOverview() {
  destroyCharts('overview');
  const host = document.getElementById('overviewBody');
  const rows = filterRows(historyFor(view.account));
  if (!rows.length) { host.innerHTML = emptyState(noGamesMessage()); return; }

  const usable = usableRows(rows);
  const healer = usable.filter(isHealerRow);
  const period = PERIODS[view.period];
  const pointNote = period.bucket === 'game' ? 'each game' : period.bucket === 'week' ? 'weekly averages' : 'monthly averages';
  const sub = stat => capitalise(`${statPhrase(stat)} · ${pointNote}`);

  const heroes = [...groupBy(rows, r => r.player.Hero || 'Unknown')].map(([k, v]) => summarise(k, v))
    .sort((a, b) => b.games - a.games || (b.winPct ?? -1) - (a.winPct ?? -1));
  const maps = [...groupBy(rows, r => extractMapName(r.match.Map))].map(([k, v]) => summarise(k, v))
    .sort((a, b) => b.games - a.games || a.key.localeCompare(b.key));

  host.innerHTML = `
    ${tilesHtml(rows)}

    <div class="overviewMain">
      <section class="cluster">
        <div class="sectionHead">
          <div><h2>Form over time</h2>
            </div>
          <button class="toggle ${view.trendLines ? 'on' : ''}" id="trendToggle" type="button" aria-pressed="${view.trendLines}">
            <i class="dash"></i>Trend lines</button>
        </div>
        <div class="chartGrid">
          ${chartCard('ovKda', 'Eliminations, assists and deaths', capitalise(`${RATE_MODES[view.rateMode].phrase} · ${pointNote}`), ['Elims', 'Assists', 'Deaths'])}
          ${chartCard('ovDamage', 'Damage', sub('Damage'))}
          ${healer.length ? chartCard('ovHealing', 'Healing', `${sub('Healing')} · support games`) : ''}
          ${chartCard('ovDeaths', 'Deaths', sub('Deaths'))}
        </div>
      </section>

      <aside class="card sideList">
        ${cardHead('Heroes', plural(heroes.length, 'hero'), 'heroes', 'Open the Heroes tab')}
        <div class="listScroll">
          ${heroes.map(h => `<button class="listRow" type="button" data-hero="${escapeHtml(h.key)}">
              ${heroPortrait(h.key, 38)}
              <span class="listMain"><span class="listName">${escapeHtml(h.key)}</span>
                <span class="listMeta">${plural(h.games, 'game')}</span></span>
              <span class="listWin">${formatPct(h.winPct)}${winBar(h.winPct)}</span>
            </button>`).join('')}
        </div>
      </aside>
    </div>

    <section class="card mapsCard">
      ${cardHead('Maps', plural(maps.length, 'map'), 'maps', 'Open the Maps tab')}
      <div class="mapGrid">
        ${maps.map(m => { const img = mapImage(m.key); return `<button class="mapTile ${img ? 'hasImg' : ''}" type="button" data-map="${escapeHtml(m.key)}"${img ? ` style="--map-img:url(${img})"` : ''}>
            <span class="mapName">${escapeHtml(m.key)}</span>
            <span class="pill">${escapeHtml(mapTypeOf(m.key))}</span>
            <span class="mapStats"><b>${formatPct(m.winPct)}</b> win · ${plural(m.games, 'game')}</span>
            ${winBar(m.winPct)}
          </button>`; }).join('')}
      </div>
    </section>`;

  host.querySelector('#trendToggle').addEventListener('click', () => { setView({ trendLines: !view.trendLines }); renderOverview(); });
  host.querySelectorAll('[data-hero]').forEach(el => el.addEventListener('click', () => navigate('heroes', { hero: el.dataset.hero })));
  host.querySelectorAll('[data-map]').forEach(el => el.addEventListener('click', () => navigate('maps', { map: el.dataset.map })));
  host.querySelectorAll('[data-go]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.go)));

  const buckets = bucketRows(usable, period.bucket);
  const opts = { trend: view.trendLines, onPick: b => navigate('matches', { matchId: b.row.match.Id }) };
  lineChart('overview', 'ovKda', buckets, [{ stat: 'Elims', label: 'Elims' }, { stat: 'Assists', label: 'Assists' }, { stat: 'Deaths', label: 'Deaths' }], opts);
  lineChart('overview', 'ovDamage', buckets, [{ stat: 'Damage', label: 'Damage' }], opts);
  if (healer.length) lineChart('overview', 'ovHealing', bucketRows(healer, period.bucket), [{ stat: 'Healing', label: 'Healing' }], opts);
  lineChart('overview', 'ovDeaths', buckets, [{ stat: 'Deaths', label: 'Deaths' }], opts);
}
