import React from 'react';
import { MC_METRICS, summarizeMetric, metricDomain } from '../../shared/mc-metrics.js';
import { Inference } from './ui.jsx';

// One card per Monte Carlo path metric: what it measures, where the simulated runs fall against rule-of-thumb
// zones, and a plain reading of the numbers.

const TONE = { pos: 'var(--pos)', mid: 'var(--gold)', warn: 'var(--warn)', neg: 'var(--neg)', none: 'var(--muted)' };
const tint = (tone, pct) => `color-mix(in srgb, ${TONE[tone]} ${pct}%, transparent)`;

const f1 = v => (Number.isFinite(v) ? v.toFixed(1) : '∞');
const f2 = v => (Number.isFinite(v) ? v.toFixed(2) : '∞');
const pct = v => (Number.isFinite(v) ? Math.abs(v).toFixed(1) + '%' : '∞');
const signed = v => (Number.isFinite(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '%' : '∞');
const r0 = v => Math.round(v);
const share = (s, label) => Math.round(s.zones.find(z => z.label === label)?.share ?? 0);

export function McMetrics({ res, n }) {
  const ctx = { trades: res.trades, riskPct: res.riskPct, n };
  const sums = Object.fromEntries(MC_METRICS.map(spec => [spec.key, summarizeMetric(res.values[spec.key], spec, ctx)]));
  return (
    <div className="mcm-grid">
      {MC_METRICS.map(spec => <MetricCard key={spec.key} spec={spec} s={sums[spec.key]} all={sums} ctx={ctx} />)}
    </div>
  );
}

// Legend for the range bar, shown once above the cards.
export function McLegend() {
  return (
    <div className="mcm-legend">
      <span><i className="l90" />middle 90% of runs</span><span><i className="l50" />middle 50%</span>
      <span><i className="lmed" />median run</span><span><i className="lext" />best and worst run</span>
      <span><i className="lzone" />shaded zones: rules of thumb</span>
    </div>
  );
}

function MetricCard({ spec, s, all, ctx }) {
  const [lo, hi] = metricDomain(s, spec, ctx);
  const x = v => ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100;
  const zone = s.medianZone;
  const zoned = s.zones.filter(z => z.tone !== 'none');
  // axis labels at the zone boundaries, plus the ends of the scale when they don't crowd a boundary
  const bounds = s.zones.map(z => z.to).filter(v => Number.isFinite(v) && v > lo && v < hi);
  const ticks = [...(!bounds.length || x(bounds[0]) > 9 ? [lo] : []), ...bounds, ...(!bounds.length || x(bounds[bounds.length - 1]) < 91 ? [hi] : [])];
  const tick = v => {
    const a = Math.abs(v), t = spec.unit || a >= 10 ? Math.round(v) : a >= 1 ? +v.toFixed(1) : +v.toFixed(2);
    return `${t}${spec.percent ? '%' : ''}`;
  };
  const tickClass = v => (v === lo ? 'first' : v === hi ? 'last' : undefined);
  const unit = spec.unit ? ' ' + spec.unit : '';
  return (
    <div className="mcm">
      <div className="mcm-head">
        <div><div className="mcm-title">{spec.label}</div><div className="mcm-sub">{spec.sub}</div></div>
        {zone && zone.label && <span className="mcm-chip" style={{ color: TONE[zone.tone], background: tint(zone.tone, 16) }}>{zone.label}</span>}
      </div>
      <div className="mcm-what">{spec.what}</div>
      <div className="mcm-nums">
        <div><div className="k">Median run</div><div className="v" style={zone ? { color: TONE[zone.tone] } : undefined}>{spec.fmt(s.p50)}{unit}</div></div>
        <div><div className="k">90% of runs</div><div className="v2">{spec.fmt(s.p5)} to {spec.fmt(s.p95)}{unit}</div></div>
        <div><div className="k">Worst · best</div><div className="v2">{spec.fmt(spec.lowerIsBetter ? s.max : s.min)} · {spec.fmt(spec.lowerIsBetter ? s.min : s.max)}</div></div>
      </div>
      <div className="mcm-strip" title={`median ${spec.fmt(s.p50)}, middle 50% ${spec.fmt(s.p25)} to ${spec.fmt(s.p75)}, middle 90% ${spec.fmt(s.p5)} to ${spec.fmt(s.p95)}`}>
        {zoned.map(z => {
          const a = x(Math.max(z.from, lo)), b = x(Math.min(z.to, hi));
          return b > a ? <div key={z.label} className="zone" style={{ left: a + '%', width: b - a + '%', background: tint(z.tone, 15) }} /> : null;
        })}
        <div className="r90" style={{ left: x(s.p5) + '%', width: Math.max(0.6, x(s.p95) - x(s.p5)) + '%' }} />
        <div className="r50" style={{ left: x(s.p25) + '%', width: Math.max(0.6, x(s.p75) - x(s.p25)) + '%' }} />
        <div className="ext" style={{ left: `calc(${x(s.min)}% - 3px)` }} />
        <div className="ext" style={{ left: `calc(${x(s.max)}% - 3px)` }} />
        <div className="med" style={{ left: `calc(${x(s.p50)}% - 1.5px)` }} />
      </div>
      <div className="mcm-ticks">{ticks.map((v, i) => <span key={i} className={tickClass(v)} style={{ left: x(v) + '%' }}>{tick(v)}</span>)}</div>
      {zoned.length > 1 && (
        <div className="mcm-shares">
          {zoned.map(z => <span key={z.label}><i style={{ background: TONE[z.tone] }} />{z.label} <b>{Math.round(z.share)}%</b></span>)}
          <span className="muted">of runs</span>
        </div>
      )}
      <div className="mcm-read">{reading(spec.key, s, all, ctx)} <Inference /></div>
    </div>
  );
}

// Plain reading of one metric, from its own spread and, where it helps, the other metrics.
function reading(key, s, all, { trades: N, riskPct, n }) {
  switch (key) {
    case 'stability': {
      // direction comes from the average decision; steadiness is what R² adds on top
      const fall = share(s, 'Falling');
      const dir = fall >= 65 ? `Most runs (${fall}%) slope down: reshuffled every way, your losses outweigh your wins.`
        : fall > 35 ? `Whether a run climbs or falls is close to a coin toss: ${fall}% slope down and ${100 - fall}% slope up, so the edge in your history is too small to set the direction.`
          : `Most runs (${100 - fall}%) slope up.`;
      const steady = ` Only ${share(s, 'Smooth')}% climb smoothly (above 0.8); ${share(s, 'Choppy')}% rise in ragged bursts with no clear trend.`;
      const spread = s.p95 - s.p5 > 1
        ? ` The same ${n} decisions in a different order range from ${f2(s.p5)} to ${f2(s.p95)}, so how smooth any one stretch of your real curve looks says little about the edge.` : '';
      return dir + steady + spread;
    }
    case 'retDD': {
      const ret = all.totalRet.p50, dd = all.maxDD.p50;
      const lead = s.p50 < 0 ? `A typical run ends below where it started (${signed(ret)}), so it never earns back its deepest fall (${pct(dd)}).`
        : s.p50 < 1 ? `A typical run makes less (${signed(ret)}) than its deepest fall costs (${pct(dd)}).`
          : `A typical run makes ${f2(s.p50)}× its deepest fall: ${signed(ret)} against a ${pct(dd)} drawdown.`;
      return `${lead} ${share(s, 'Losing')}% of runs end at a loss; ${share(s, 'Strong')}% make more than 3× their deepest fall.`;
    }
    case 'maxDD':
      return `Half the runs fall ${pct(s.p50)} or more from a high at some point; 1 in 20 falls ${pct(s.p95)} or more, and the worst ${pct(s.max)}. `
        + `Size so that the 1-in-20 fall is one you would sit through without changing the plan.${s.p95 >= 10 ? ' Many prop-firm accounts close at a 10% total loss.' : ''}`;
    case 'ulcer':
      return `A typical run sits on average ${f1(s.p50)}% below its last high. `
        + (s.p50 < 2 ? 'Dips are short and shallow.' : s.p50 < 5 ? 'Expect regular stretches a few percent below the high.' : 'Drawdowns are deep or long: much of the run is spent recovering.')
        + ` 1 in 20 runs scores ${f1(s.p95)} or worse.`;
    case 'sharpe': {
      const t = s.p50 * Math.sqrt(N);
      return `The typical run averages ${f2(s.p50)} standard deviations per trade. Over ${N} trades that is a t-value of about ${t.toFixed(1)}: `
        + (t >= 2 ? 'hard to get from luck alone.' : t > 0 ? 'a run like this can come from luck alone (it takes about 2).' : 'the run loses on average.');
    }
    case 'sortino': {
      const sh = all.sharpe.p50;
      if (s.p50 <= 0) return 'Negative: in a typical run the losses outweigh the gains, so there is no upside to reward.';
      return `Sortino ${f2(s.p50)} against Sharpe ${f2(sh)}: `
        + (sh > 0 && s.p50 / sh > 1.3 ? 'losses are smaller and steadier than wins, so much of the variation is upside, which is good variation.' : 'losses vary about as much as wins, so the downside is a large part of the swings.');
    }
    case 'totalRet':
      return `Half the runs end above ${signed(s.p50)}; ${share(s, 'Loss')}% end at a loss. The middle 90% spans ${signed(s.p5)} to ${signed(s.p95)} over ${N} trades at ${riskPct}% risk per trade.`;
    case 'maxLossRun': {
      const cost = (1 - (1 - riskPct / 100) ** r0(s.p95)) * 100;
      return `Expect about ${r0(s.p50)} losses in a row in a typical run of ${N} trades; 1 in 20 runs has ${r0(s.p95)} or more (worst ${r0(s.max)}). `
        + `At ${riskPct}% per trade, ${r0(s.p95)} full losses in a row cost about ${cost.toFixed(1)}%.`;
    }
    case 'maxUnder':
      return `A typical run spends up to ${r0(s.p50)} of its ${N} trades below its previous high; 1 in 20 waits ${r0(s.p95)} trades or more for a new high.`
        + (s.p50 > N / 2 ? ' Being underwater for over half the run is normal here: new highs are rare.' : '');
    default: return '';
  }
}
