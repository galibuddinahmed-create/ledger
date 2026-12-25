import React, { useEffect, useMemo, useState } from 'react';
import { periodReturns, periodSummary, tradeFrequency, growthRates, projectGrowth, accountPeriodReturns } from '../../shared/growth.js';
import { bootMeanCI } from '../../shared/stats.js';
import { fR, fMoney, isNum, accountLabel, plural } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain, VerdictBadge, ProgressBar } from '../components/ui.jsx';

const sp = (v, d = 1) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%' : '—');   // signed %
const sr = (a, d = 1) => (a && isNum(a[0]) && isNum(a[1]) ? `${sp(a[0], d)} to ${sp(a[1], d)}` : '—');
const money0 = n => '$' + Math.round(n).toLocaleString('en-US');
const span = w => (!isFinite(w) ? 'never' : w < 8 ? `${w.toFixed(1)} weeks` : w < 104 ? `${(w * 12 / 52).toFixed(1)} months` : `${(w / 52).toFixed(1)} years`);
const tone = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PERIOD_NAME = { week: 'week', month: 'month', year: 'year' };
const label = (row, period) => {
  const d = new Date(row.start);
  return period === 'year' ? String(d.getFullYear()) : period === 'month' ? `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`
    : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

export default function Returns({ m }) {
  const c = useColors();
  const decs = m.decisions, rs = m.rs, minN = m.settings.minSample;
  // with a date filter, the pace is measured up to the filter's last day, not today
  const until = m.filter?.to ? new Date(m.filter.to + 'T23:59:59.999').getTime() : null;
  const freq = useMemo(() => tradeFrequency(decs, { until }), [decs, until]);
  const [p, setP] = useState({ riskPct: +m.rec.perTrade.toFixed(2), perWeek: null, capital: 10000, edge: true });
  useEffect(() => { setP(x => ({ ...x, riskPct: +m.rec.perTrade.toFixed(2) })); }, [m.rec.perTrade]);   // follow the recommendation, like Normality
  const perWeek = p.perWeek ?? (isNum(freq.perWeek) ? +freq.perWeek.toFixed(1) : 0);
  const rateWeeks = p.perWeek == null ? freq.weeks : null;   // the rate is uncertain only when it comes from history
  const gr = useMemo(() => growthRates(rs, { riskPct: p.riskPct, perWeek, rateWeeks }), [rs, p.riskPct, perWeek, rateWeeks]);
  const proj = useMemo(() => projectGrowth(rs, { riskPct: p.riskPct, perWeek, rateWeeks, edgeUncertainty: p.edge }), [rs, p.riskPct, perWeek, rateWeeks, p.edge]);
  const rCI = useMemo(() => bootMeanCI(rs, { B: 3000 }), [rs]);

  if (rs.length < 5) {
    return (
      <>
        <PageHead title="Returns & compounding" right={<VerdictBadge cls="muted" label={`Need 5 (${rs.length}/5)`} tag="inference" />} />
        <Card><Empty>Needs at least 5 closed decisions with R ({rs.length} so far).</Empty></Card>
      </>
    );
  }

  const set = k => v => setP(x => ({ ...x, [k]: v }));
  const perYear = perWeek * 52, f = p.riskPct / 100;
  const per01 = Math.expm1(0.1 * f * perYear) * 100;              // what 0.1R more per decision is worth in a year
  const halfR = (rCI[1] - rCI[0]) / 2;
  const paceBadge = gr
    ? { cls: gr.year > 0 ? 'pos' : gr.year < 0 ? 'neg' : 'muted', label: `${sp(gr.year, 0)}/yr · ${perWeek}/wk` }
    : { cls: 'muted', label: `${perWeek}/wk` };

  return (
    <>
      <PageHead title="Returns & compounding" right={<VerdictBadge cls={paceBadge.cls} label={paceBadge.label} tag="inference" />}>
        How fast an account compounds at a given risk per trade and trading pace: implied growth rates, a 12-month simulation, and actual weekly/monthly/yearly returns.
      </PageHead>

      <div className="stack">
        <div className="card toolbar-card">
          <div className="controls">
            <NumField label="Risk per trade (%)" value={p.riskPct} step={0.05} min={0.01} width={84} onCommit={set('riskPct')} />
            <NumField label="Decisions / week" value={perWeek} step={1} min={0.1} width={84} onCommit={v => setP(x => ({ ...x, perWeek: v }))} />
            <NumField label="Starting capital ($)" value={p.capital} step={1000} min={100} width={110} onCommit={set('capital')} />
            <label className="toggle" title="Each simulated year first redraws what your edge might really be from your decisions">
              <input type="checkbox" checked={p.edge} onChange={e => set('edge')(e.target.checked)} />Include edge uncertainty
            </label>
          </div>
          <div className="note" style={{ maxWidth: 420 }}>
            History pace: <b>{isNum(freq.perWeek) ? freq.perWeek.toFixed(1) : '—'}/wk</b> over {freq.weeks.toFixed(1)}w (95% {freq.range[0].toFixed(1)}–{freq.range[1].toFixed(1)}, {plural(rs.length, 'decision')}).
            {p.perWeek != null && <> <button className="link" onClick={() => setP(x => ({ ...x, perWeek: null }))}>use history pace</button></>}
          </div>
        </div>

        {gr ? (
          <>
            <div className="hero-kpis cols-5">
              <div className="kpi kpi-accent">
                <div className="l">Annual rate (CAGR)</div>
                <div className={'v ' + tone(gr.year)}>{sp(gr.year, 0)}</div>
                <div className="d">95% {sr(gr.ranges.year, 0)} · n={rs.length}</div>
              </div>
              <div className="kpi">
                <div className="l">Chance of 1-yr growth</div>
                <div className={'v ' + (gr.pGrowth >= 60 ? 'pos' : gr.pGrowth >= 45 ? 'mid' : 'neg')}>{gr.pGrowth.toFixed(0)}%</div>
                <ProgressBar value={gr.pGrowth} max={100} tone={gr.pGrowth >= 60 ? 'pos' : gr.pGrowth >= 45 ? 'mid' : 'neg'} />
                <div className="d">of plausible edges grow</div>
              </div>
              <div className="kpi">
                <div className="l">Per month</div>
                <div className={'v ' + tone(gr.month)}>{sp(gr.month, 1)}</div>
                <div className="d">95% {sr(gr.ranges.month, 0)}</div>
              </div>
              <div className="kpi">
                <div className="l">Per week / decision</div>
                <div className={'v ' + tone(gr.week)}>{sp(gr.week, 2)}</div>
                <div className="d">{sp(gr.perTrade, 3)} / trade · 95% {sr(gr.ranges.perTrade, 3)}</div>
              </div>
              <div className="kpi">
                <div className="l">Time to double</div>
                <div className="v">{span(gr.doubleWeeks)}</div>
                <div className="d">
                  {isFinite(gr.ranges.doubleWeeks[1]) ? `95% ${span(gr.ranges.doubleWeeks[0])}–${span(gr.ranges.doubleWeeks[1])}` : isFinite(gr.ranges.doubleWeeks[0]) ? `fastest ${span(gr.ranges.doubleWeeks[0])}` : 'not at this edge'}
                </div>
              </div>
            </div>

            <Card title="What the compounding rates imply">
              <div className="implic" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
                At {p.riskPct}% per trade and {perWeek} decisions/week, history compounds to <b>{sp(gr.month, 1)}/month</b> and <b>{sp(gr.year, 0)}/year</b> <Certain />.
                {' '}Every ±0.1R per decision changes yearly return by about <b>{sp(per01, 0)}</b>, and across {rs.length} decisions the true edge is only known within ±{halfR.toFixed(2)}R — which is why the 95% yearly range spans {sr(gr.ranges.year, 0)} ({gr.pGrowth.toFixed(0)}% positive) <Inference />.
                {!m.rec.confirmed && ' Your edge is not confirmed yet, so treat these figures as illustrations of past trades, not a forecast.'}
              </div>
            </Card>
          </>
        ) : <Card><Empty>Needs 2+ decisions and a pace above zero.</Empty></Card>}

        {proj && <Projection proj={proj} capital={p.capital} c={c} perWeek={perWeek} rateWeeks={rateWeeks} riskPct={p.riskPct} />}

        <Actual decs={decs} riskPct={p.riskPct} minN={minN} c={c} m={m} />
      </div>
    </>
  );
}

function Projection({ proj, capital, c, perWeek, rateWeeks, riskPct }) {
  const cfg = useMemo(() => {
    const pts = [{ p5: 1, p25: 1, p50: 1, p75: 1, p95: 1 }, ...proj.fan];
    const ds = (key, extra) => ({ data: pts.map(x => x[key] * capital), pointRadius: 0, borderWidth: 0, tension: 0.2, ...extra });
    return { type: 'line', data: { labels: ['Start', ...proj.fan.map(x => `M${x.month}`)], datasets: [
      ds('p5', { label: 'p5', fill: false }), ds('p95', { label: '90% of runs', fill: '-1', backgroundColor: c.gold + '24' }),
      ds('p25', { label: 'p25', fill: false }), ds('p75', { label: '50% of runs', fill: '-1', backgroundColor: c.gold + '44' }),
      ds('p50', { label: 'Median run', borderColor: c.gold, borderWidth: 2 }),
      { label: 'Starting capital', data: pts.map(() => capital), borderColor: c.muted, borderWidth: 1, borderDash: [4, 4], pointRadius: 0 },
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, filter: i => !['p5', 'p25', 'p75'].includes(i.text) } },
        tooltip: { filter: i => !['p5', 'p25'].includes(i.dataset.label), callbacks: { label: k => `${k.dataset.label}: ${money0(k.parsed.y)} (${sp((k.parsed.y / capital - 1) * 100)})` } } },
      scales: { x: axis(c, { grid: { display: false } }),
        y: axis(c, { type: 'logarithmic', ticks: { callback: v => {
          const lead = v / 10 ** Math.floor(Math.log10(v));
          return [1, 2, 3, 5, 7].some(d => Math.abs(lead - d) < 1e-6) ? money0(v) : '';
        } } }) } } };
  }, [proj, capital, c]);
  const year = proj.horizons.find(h => h.key === 'year');
  return (
    <Card title="12-month simulation" sub={`${proj.sims.toLocaleString('en-US')} paths from ${money0(capital)} · ${proj.edgeUncertainty ? 'edge redrawn per run' : 'fixed edge'}`}>
      <div className="grid2">
        <div className="card inset"><div className="subhead">Account value month by month (log scale)</div><ChartView config={cfg} height={310} /></div>
        <div className="card inset">
          <div className="kv" style={{ gridTemplateColumns: '1fr auto', rowGap: 11 }}>
            <div className="k">Median after a year</div><div className={tone(year.p50)}>{money0(capital * (1 + year.p50 / 100))} ({sp(year.p50, 0)})</div>
            <div className="k">Middle 90% after a year</div><div>{money0(capital * (1 + year.p5 / 100))} – {money0(capital * (1 + year.p95 / 100))}</div>
            <div className="k">Chance the year ends up</div><div className={year.up >= 50 ? 'pos' : 'neg'}>{year.up.toFixed(0)}%</div>
            <div className="k">Chance to double within 1 yr</div><div>{proj.pDouble.toFixed(0)}%{proj.medianDoubleDays <= proj.days ? ` · median ${Math.round(proj.medianDoubleDays / 30.4)} mo` : ''}</div>
            <div className="k">Chance down &gt;10% at 1 yr</div><div className={proj.pDown10 > 25 ? 'neg' : ''}>{proj.pDown10.toFixed(0)}%</div>
          </div>
          <div className="scroll" style={{ marginTop: 14 }}>
            <table>
              <thead><tr><th>Horizon</th><th className="num">Median</th><th className="num">50% band</th><th className="num">Up</th></tr></thead>
              <tbody>{proj.horizons.map(h => (
                <tr key={h.key}><td>{h.label}</td><td className={'num ' + tone(h.p50)}>{sp(h.p50)}</td><td className="num">{sr([h.p25, h.p75])}</td><td className="num">{h.up.toFixed(0)}%</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="implic">
        Each run trades {perWeek} decisions/week at {riskPct}% risk{rateWeeks ? ' (pace also redrawn from history)' : ''},
        {proj.edgeUncertainty ? ' redrawing a plausible edge first so the band reflects both luck and uncertainty' : ' treating history as exact'} <Inference />.
      </div>
    </Card>
  );
}

function Actual({ decs, riskPct, minN, c, m }) {
  const [view, setView] = useState('chart');
  const [period, setPeriod] = useState('month');
  const [acctPeriod, setAcctPeriod] = useState('month');

  const rows = useMemo(() => periodReturns(decs, { riskPct, period }), [decs, riskPct, period]);
  const sum = useMemo(() => periodSummary(rows, { minN }), [rows, minN]);
  const months = useMemo(() => periodReturns(decs, { riskPct, period: 'month' }), [decs, riskPct]);
  const years = useMemo(() => periodReturns(decs, { riskPct, period: 'year' }), [decs, riskPct]);
  const cfg = useMemo(() => ({ type: 'bar', data: { labels: rows.map(r => label(r, period)), datasets: [{ data: rows.map(r => r.pct), borderRadius: 3, maxBarThickness: 46,
    backgroundColor: rows.map(r => (r.pct >= 0 ? c.pos : c.neg)) }] },
  options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: k => { const r = rows[k.dataIndex]; return `${sp(r.pct, 2)} · ${fR(r.sumR, 1)} · ${plural(r.n, 'decision')}`; } } } },
    scales: { x: axis(c, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14 } }), y: axis(c, { ticks: { callback: v => v + '%' } }) } } }), [rows, period, c]);

  const acctRows = useMemo(() => accountPeriodReturns(m.closed, { period: acctPeriod }), [m.closed, acctPeriod]);
  const ids = [...new Set(acctRows.flatMap(r => Object.keys(r.byAccount)))].map(Number);
  const accts = ids.map(id => m.acctById.get(id)).filter(Boolean);

  const name = PERIOD_NAME[period];
  const maxAbs = Math.max(0.01, ...months.map(r => Math.abs(r.pct)));
  const byYear = new Map();
  months.forEach(r => { const d = new Date(r.start); if (!byYear.has(d.getFullYear())) byYear.set(d.getFullYear(), new Map()); byYear.get(d.getFullYear()).set(d.getMonth(), r); });
  const cell = r => (r == null ? { background: 'transparent' } : { background: `color-mix(in srgb, ${r.pct >= 0 ? 'var(--pos)' : 'var(--neg)'} ${Math.round(8 + 42 * Math.min(1, Math.abs(r.pct) / maxAbs))}%, transparent)` });

  return (
    <Card
      title="Actual historical returns"
      sub={(
        <div className="tab-bar">
          {[['chart', 'Chart & Summary'], ['grid', 'Month-by-Month'], ['accounts', 'Per-Account Real %']].map(([k, lbl]) => (
            <button key={k} className={'tab-btn' + (view === k ? ' on' : '')} onClick={() => setView(k)}>{lbl}</button>
          ))}
        </div>
      )}
    >
      {view !== 'accounts' ? (
        <>
          <div className="controls" style={{ marginBottom: 14, alignItems: 'center' }}>
            {view === 'chart' && (
              <div className="seg">{['week', 'month', 'year'].map(k => <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{k[0].toUpperCase() + k.slice(1)}ly</button>)}</div>
            )}
            <span className="note">real decisions resized to {riskPct}% per trade · all accounts combined in R</span>
          </div>
          {rows.length === 0 ? <Empty>No closed decisions yet.</Empty> : view === 'chart' ? (
            <>
              <Tiles>
                <Tile l={`${name[0].toUpperCase() + name.slice(1)}s`} v={sum.n} d={`${plural(rows.filter(r => r.n).length, name)} active`} />
                <Tile l={`Positive ${name}s`} v={`${sum.up} of ${sum.n}`} d={sum.n ? `${sum.upPct.toFixed(0)}% · 95% ${sum.upRange[0].toFixed(0)}–${sum.upRange[1].toFixed(0)}%` : ''} />
                <Tile l={`Average ${name}`} v={sum.insufficient ? <span className="muted">not enough data</span> : <span className={tone(sum.mean)}>{sp(sum.mean, 2)}</span>}
                  d={sum.insufficient ? `${sum.n} of ${minN} ${name}s needed` : `95% ${sr(sum.meanRange, 2)}`} />
                <Tile l={`Best ${name}`} v={<span className={tone(sum.best?.pct)}>{sp(sum.best?.pct, 2)}</span>} d={sum.best ? label(sum.best, period) : ''} />
                <Tile l={`Worst ${name}`} v={<span className={tone(sum.worst?.pct)}>{sp(sum.worst?.pct, 2)}</span>} d={sum.worst ? label(sum.worst, period) : ''} />
              </Tiles>
              <div className="subhead">Return per {name} at {riskPct}% risk</div>
              <ChartView config={cfg} height={225} />
              <div className="implic">
                {sum.up} of {plural(sum.n, name)} {sum.n === 1 ? 'was' : 'were'} positive and the best {name} returned {sp(sum.best?.pct, 1)} <Certain />.
                {sum.insufficient ? ` An average per ${name} needs ${minN} ${name}s.` : ''}
              </div>
            </>
          ) : (
            <div className="scroll">
              <table className="calgrid">
                <thead><tr><th>Year</th>{MONTHS.map(mo => <th key={mo} className="num">{mo}</th>)}<th className="num">Year</th></tr></thead>
                <tbody>{[...byYear.keys()].sort((a, b) => b - a).map(y => {
                  const yr = years.find(r => new Date(r.start).getFullYear() === y);
                  return (
                    <tr key={y}><td>{y}</td>
                      {MONTHS.map((_, i) => { const r = byYear.get(y).get(i); return <td key={i} className="num" style={cell(r)} title={r ? `${sp(r.pct, 2)} · ${fR(r.sumR, 1)} · ${plural(r.n, 'decision')}` : ''}>{r ? sp(r.pct) : ''}</td>; })}
                      <td className={'num yr ' + tone(yr?.pct)}>{yr ? sp(yr.pct) : ''}</td></tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="controls" style={{ marginBottom: 12, alignItems: 'center' }}>
            <div className="seg">{['week', 'month'].map(k => <button key={k} className={acctPeriod === k ? 'on' : ''} onClick={() => setAcctPeriod(k)}>{k[0].toUpperCase() + k.slice(1)}ly</button>)}</div>
            <span className="note">actual money P/L vs balance at entry per account (deposits/withdrawals excluded)</span>
          </div>
          {acctRows.length === 0 ? <Empty>No closed trades yet.</Empty> : (
            <div className="scroll">
              <table>
                <thead><tr><th>{acctPeriod === 'week' ? 'Week of' : 'Month'}</th>{accts.map(a => <th key={a.id} className="num">{accountLabel(a)}</th>)}</tr></thead>
                <tbody>{acctRows.map(r => (
                  <tr key={r.key}><td>{label(r, acctPeriod)}</td>
                    {accts.map(a => { const x = r.byAccount[a.id]; return (
                      <td key={a.id} className="num">{x ? <><span className={tone(x.pct)}>{x.pct == null ? '—' : sp(x.pct, 2)}</span> <span className="muted">{fMoney(x.pnl, a.currency)} · {x.n}</span></> : ''}</td>
                    ); })}</tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
