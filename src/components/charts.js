// Chart.js configs shared by several pages. One measure per chart, no dual axes.
import { axis, legend } from './ui.jsx';
import { fR } from '../lib.js';

export function verticalFill(chart, hex) {
  const { ctx, chartArea } = chart;
  if (!chartArea) return hex + '22';
  const g = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  g.addColorStop(0, hex + '36');
  g.addColorStop(1, hex + '02');
  return g;
}

export function equityConfig(rs, c, { label = 'Cumulative R', times } = {}) {
  let e = 0, pk = 0;
  const eq = [], dd = [];
  for (const r of rs) { e += r; pk = Math.max(pk, e); eq.push(+e.toFixed(3)); dd.push(+(e - pk).toFixed(3)); }
  return {
    type: 'line',
    data: { labels: rs.map((_, i) => i + 1), datasets: [
      { label, data: eq, borderColor: c.gold, backgroundColor: ctx => verticalFill(ctx.chart, c.gold), fill: 'origin', tension: 0.15, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2 },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: items => `Decision ${items[0].label}${times ? ' · ' + new Date(times[items[0].dataIndex]).toLocaleDateString('en-GB') : ''}`,
        label: ctx => `${fR(ctx.parsed.y)} · drawdown ${fR(dd[ctx.dataIndex])}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Trade decisions' }), y: axis(c, { title: 'R' }) },
    },
  };
}

export function drawdownConfig(rs, c, { times } = {}) {
  let e = 0, pk = 0;
  const dd = [];
  for (const r of rs) { e += r; pk = Math.max(pk, e); dd.push(+(e - pk).toFixed(3)); }
  return {
    type: 'line',
    data: { labels: rs.map((_, i) => i + 1), datasets: [
      { label: 'Drawdown', data: dd, borderColor: c.neg, backgroundColor: ctx => verticalFill(ctx.chart, c.neg), fill: 'origin', tension: 0.12, pointRadius: 0, pointHoverRadius: 4, borderWidth: 1.8 },
    ] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: items => `Decision ${items[0].label}${times ? ' · ' + new Date(times[items[0].dataIndex]).toLocaleDateString('en-GB') : ''}`,
        label: ctx => `Drawdown ${fR(ctx.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Trade decisions' }), y: axis(c, { max: 0, title: 'Drawdown (R)' }) },
    },
  };
}

export const R_BUCKETS = [
  ['≤ −2R', r => r <= -2], ['−2 to −1R', r => r > -2 && r <= -1], ['−1 to 0R', r => r > -1 && r <= 0], ['0 to 1R', r => r > 0 && r < 1],
  ['1 to 2R', r => r >= 1 && r < 2], ['2 to 3R', r => r >= 2 && r < 3], ['3 to 5R', r => r >= 3 && r < 5], ['≥ 5R', r => r >= 5],
];

export function distConfig(rs, c) {
  const counts = R_BUCKETS.map(([, f]) => rs.filter(f).length);
  return {
    type: 'bar',
    data: { labels: R_BUCKETS.map(b => b[0]), datasets: [{ data: counts, backgroundColor: R_BUCKETS.map((_, i) => (i < 3 ? c.neg : c.pos)), borderRadius: 4 }] },
    options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.parsed.y} decisions` } } },
      scales: { x: axis(c, { grid: { display: false } }), y: axis(c, { ticks: { precision: 0 }, title: 'Decisions' }) } },
  };
}

export function lineVsConfig(series, c, { xTitle, yTitle } = {}) {
  return {
    type: 'line',
    data: { labels: series[0].data.map((_, i) => i + 1), datasets: series.map(s => ({ pointRadius: 0, borderWidth: 2, tension: 0.15, spanGaps: true, ...s })) },
    options: { interaction: { mode: 'index', intersect: false }, plugins: { legend: legend(c) },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: xTitle }), y: axis(c, { title: yTitle }) } },
  };
}
