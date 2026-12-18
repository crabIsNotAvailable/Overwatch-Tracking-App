// Every chart on the dashboard: form-over-time lines (with optional trend
// lines) and horizontal ranking bars.

import Chart from 'chart.js/auto';
import { chartTheme, crosshairPlugin, withAlpha } from './chartTheme.js';
import { extractMapName } from './heroData.js';
import { VOLUME_STATS, rateAverage } from './state.js';
import { round } from './util.js';

// Each stat keeps its colour slot everywhere, so Deaths is the same colour in
// every chart and both themes.
export const STAT_SLOT = { Elims: 0, Damage: 0, Assists: 1, Healing: 1, Deaths: 2, Mitigated: 2 };

// Charts belong to a tab; re-rendering a tab destroys its old ones first.
const registry = new Map();
export function destroyCharts(scope) {
  for (const c of registry.get(scope) || []) c.destroy();
  registry.set(scope, []);
}
function keep(scope, chart) {
  if (!registry.has(scope)) registry.set(scope, []);
  registry.get(scope).push(chart);
  return chart;
}

const compactTick = v => (Math.abs(Number(v)) >= 10000 ? `${Math.round(Number(v) / 1000)}K` : Number(v).toLocaleString());
const valueText = (stat, v) => (stat === 'WinRate' ? `${Math.round(v)}%` : VOLUME_STATS.has(stat) ? round(v) : v.toFixed(1));

// ---------------------------------------------------------------------------
// Grouping games into points
// ---------------------------------------------------------------------------

function weekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));   // back to Monday
  return d;
}

// One point per game, or per week / month averaged. A point per game is only
// readable over a week or a month; over a year it's hundreds of points of
// noise, which is why longer periods are averaged.
export function bucketRows(rows, mode) {
  if (mode === 'game') {
    return rows.map((r, i) => {
      const result = r.won === null ? 'Unknown' : (r.won ? 'Win' : 'Loss');
      return {
        label: new Date(r.match.Timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
        sub: `#${i + 1} · ${extractMapName(r.match.Map)} · ${r.player.Hero} · ${result}`,
        rows: [r], row: r,
      };
    });
  }
  const groups = new Map();
  for (const r of rows) {
    const t = new Date(r.match.Timestamp);
    const start = mode === 'week' ? weekStart(t) : new Date(t.getFullYear(), t.getMonth(), 1);
    const key = start.getTime();
    if (!groups.has(key)) groups.set(key, { start, rows: [] });
    groups.get(key).rows.push(r);
  }
  return [...groups.values()].sort((a, b) => a.start - b.start).map(g => ({
    label: mode === 'week'
      ? g.start.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
      : g.start.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
    sub: `${mode === 'week' ? 'Week of ' + g.start.toLocaleDateString() : g.start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })} · ${g.rows.length} game${g.rows.length === 1 ? '' : 's'}`,
    rows: g.rows,
  }));
}

// Least-squares line through the points that have a value. Drawn dashed in
// the series' colour, so it reads as "the direction" rather than as data.
function trendValues(values) {
  const pts = values.map((y, x) => [x, y]).filter(([, y]) => y !== null && Number.isFinite(y));
  if (pts.length < 3) return null;
  const n = pts.length;
  const sx = pts.reduce((a, [x]) => a + x, 0), sy = pts.reduce((a, [, y]) => a + y, 0);
  const sxx = pts.reduce((a, [x]) => a + x * x, 0), sxy = pts.reduce((a, [x, y]) => a + x * y, 0);
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
  const intercept = (sy - slope * sx) / n;
  return values.map((_, x) => intercept + slope * x);
}

// ---------------------------------------------------------------------------
// Line charts
// ---------------------------------------------------------------------------

function baseOptions(theme, subs) {
  return {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { top: 4 } },
    plugins: {
      legend: { display: false },
      owCrosshair: { color: theme.crosshair },
      tooltip: {
        backgroundColor: theme.tooltipBg, titleColor: theme.tooltipInkMuted, bodyColor: theme.tooltipInk,
        borderWidth: 0, cornerRadius: 10, padding: { x: 12, y: 8 }, caretSize: 0, caretPadding: 10,
        titleFont: { size: 11, weight: '500' }, bodyFont: { size: 12, weight: '600' },
        titleMarginBottom: 6, boxPadding: 6, displayColors: true, usePointStyle: true,
        // Trend lines are a reading aid, not data: keep them out of the tooltip.
        filter: item => !item.dataset.isTrend,
        callbacks: {
          afterTitle: ctx => (subs ? subs[ctx[0].dataIndex] || '' : ''),
          label: ctx => (ctx.parsed.y === null ? '' : `${valueText(ctx.dataset.stat, ctx.parsed.y)}  ${ctx.dataset.label}`),
          labelPointStyle: () => ({ pointStyle: 'line', rotation: 0 }),
          labelColor: ctx => ({ borderColor: ctx.dataset.borderColor, backgroundColor: ctx.dataset.borderColor, borderWidth: 2 }),
        },
      },
    },
    scales: {
      x: { ticks: { color: theme.inkMuted, font: { size: 11 }, maxRotation: 0, autoSkipPadding: 24, padding: 6 },
           grid: { display: false }, border: { display: false } },
      y: { beginAtZero: true, ticks: { color: theme.inkMuted, font: { size: 11 }, maxTicksLimit: 5, padding: 8, callback: compactTick },
           grid: { color: theme.grid, drawTicks: false }, border: { display: false } },
    },
  };
}

function lineDataset(label, stat, data, colour, theme, wash) {
  return {
    label, stat, data, borderColor: colour, backgroundColor: colour,
    // Straight segments and a visible dot per game/bucket, so you can count
    // how many games a line is made of. Dots shrink when there are a lot.
    borderWidth: 2, tension: 0.1, spanGaps: true,
    borderCapStyle: 'round', borderJoinStyle: 'round',
    pointRadius: data.length > 60 ? 2.5 : 3.5, pointBorderWidth: 1.5,
    pointBackgroundColor: colour, pointBorderColor: theme.surface,
    pointHitRadius: 10, pointHoverRadius: 6, pointHoverBorderWidth: 2,
    pointHoverBackgroundColor: colour, pointHoverBorderColor: theme.surface,
    fill: wash ? 'origin' : false,
    ...(wash ? {
      backgroundColor: ({ chart }) => {
        const area = chart.chartArea;
        if (!area) return withAlpha(colour, 0.08);
        const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
        g.addColorStop(0, withAlpha(colour, 0.16));
        g.addColorStop(1, withAlpha(colour, 0));
        return g;
      },
    } : {}),
  };
}

// buckets: from bucketRows. series: [{ stat, label }]. onPick(bucket) fires
// when a point is clicked - only offered when a point is a single game.
export function lineChart(scope, canvasId, buckets, series, { trend = false, onPick = null } = {}) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const theme = chartTheme();
  Chart.defaults.font.family = theme.font;
  const datasets = [];
  for (const s of series) {
    const colour = theme.series[STAT_SLOT[s.stat] ?? 0];
    const values = buckets.map(b => rateAverage(b.rows, s.stat));
    datasets.push(lineDataset(s.label, s.stat, values, colour, theme, series.length === 1));
    const t = trend && trendValues(values);
    if (t) {
      datasets.push({
        label: `${s.label} trend`, stat: s.stat, isTrend: true, data: t,
        borderColor: withAlpha(colour, 0.85), borderWidth: 1.5, borderDash: [6, 5],
        pointRadius: 0, pointHitRadius: 0, pointHoverRadius: 0, fill: false, tension: 0,
      });
    }
  }
  const options = baseOptions(theme, buckets.map(b => b.sub));
  if (onPick && buckets.every(b => b.row)) {
    options.onClick = (e, els) => { if (els.length) onPick(buckets[els[0].index]); };
    options.onHover = (e, els) => { if (e.native && e.native.target) e.native.target.style.cursor = els.length ? 'pointer' : 'default'; };
  }
  return keep(scope, new Chart(canvas, { type: 'line', data: { labels: buckets.map(b => b.label), datasets }, options, plugins: [crosshairPlugin] }));
}

// ---------------------------------------------------------------------------
// Ranking bars
// ---------------------------------------------------------------------------

// The value printed at the end of each bar, so the ranking reads without a
// tooltip. In the ink colour, not the bar's - text wears text colours.
const barLabels = {
  id: 'owBarLabels',
  afterDatasetsDraw(chart, args, opts) {
    const { ctx } = chart;
    ctx.save();
    ctx.font = `600 11px ${opts.font}`;
    ctx.fillStyle = opts.color;
    ctx.textBaseline = 'middle';
    const meta = chart.getDatasetMeta(0);
    meta.data.forEach((bar, i) => {
      const v = chart.data.datasets[0].data[i];
      if (v === null || v === undefined) return;
      ctx.fillText(valueText(opts.stat, v), bar.x + 6, bar.y);
    });
    ctx.restore();
  },
};

// items: [{ label, value, sub }], best first. stat picks the colour slot
// ('WinRate' uses the accent). onPick(label) on click.
export function rankingChart(scope, canvasId, items, stat, { onPick = null } = {}) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const theme = chartTheme();
  const colour = stat === 'WinRate' ? theme.accent : theme.series[STAT_SLOT[stat] ?? 0];
  const max = Math.max(...items.map(i => i.value), 0);
  const options = {
    indexAxis: 'y', responsive: true, maintainAspectRatio: false,
    // Room on the right for the value labels.
    layout: { padding: { right: 44 } },
    plugins: {
      legend: { display: false },
      owBarLabels: { color: theme.ink, font: theme.font, stat },
      tooltip: {
        backgroundColor: theme.tooltipBg, titleColor: theme.tooltipInk, bodyColor: theme.tooltipInkMuted,
        borderWidth: 0, cornerRadius: 10, padding: { x: 12, y: 8 }, displayColors: false,
        callbacks: { label: ctx => items[ctx.dataIndex].sub || '' },
      },
    },
    scales: {
      x: { display: false, beginAtZero: true, suggestedMax: max * 1.05 },
      y: { ticks: { color: theme.ink, font: { size: 12 }, padding: 6 }, grid: { display: false }, border: { display: false } },
    },
  };
  if (onPick) {
    options.onClick = (e, els) => { if (els.length) onPick(items[els[0].index].label); };
    options.onHover = (e, els) => { if (e.native && e.native.target) e.native.target.style.cursor = els.length ? 'pointer' : 'default'; };
  }
  return keep(scope, new Chart(canvas, {
    type: 'bar',
    data: {
      labels: items.map(i => i.label),
      datasets: [{ data: items.map(i => i.value), backgroundColor: colour, borderRadius: 4, borderSkipped: false,
                   barThickness: 14, maxBarThickness: 16 }],
    },
    options,
    plugins: [barLabels],
  }));
}
