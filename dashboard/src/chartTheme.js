// What Chart.js paints, by role.
//
// Canvas can't see CSS, so the chart colours are read back from the custom
// properties in tokens.css rather than written out a second time here - the
// two copies would drift. Read on demand rather than cached, so a chart built
// straight after a theme switch can never pick up the old palette.

export function chartTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  return {
    series: [v('--series-1'), v('--series-2'), v('--series-3')],
    accent: v('--accent'),
    surface: v('--surface'),
    ink: v('--ink'),
    inkMuted: v('--ink-muted'),
    grid: v('--chart-grid'),
    crosshair: v('--baseline'),
    tooltipBg: v('--tooltip-bg'),
    tooltipInk: v('--tooltip-ink'),
    tooltipInkMuted: v('--tooltip-ink-muted'),
    font: v('--font-sans'),
  };
}

// With ~200 matches on one line, the hovered match is hard to place by eye; a
// hairline down the plot marks which column the tooltip is describing.
export const crosshairPlugin = {
  id: 'owCrosshair',
  afterDatasetsDraw(chart, args, opts) {
    const active = chart.tooltip && chart.tooltip.getActiveElements();
    if (!active || !active.length) return;
    const { ctx, chartArea } = chart;
    const x = active[0].element.x;
    ctx.save();
    ctx.strokeStyle = opts.color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

// '#rrggbb' -> rgba() at the given alpha, for the area wash under a line.
export function withAlpha(hex, alpha) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
