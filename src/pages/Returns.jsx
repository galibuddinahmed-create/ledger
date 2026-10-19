import React, { useEffect, useMemo, useState } from 'react';
import { periodReturns, periodSummary, tradeFrequency, growthRates, projectGrowth, accountPeriodReturns } from '../../shared/growth.js';
import { bootMeanCI } from '../../shared/stats.js';
import { fR, fMoney, isNum, accountLabel, plural } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain } from '../components/ui.jsx';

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
  const until = m.filter?.to ? new Date(m.filter.to + 'T23:59:59').getTime() : null;
  const freq = useMemo(() => tradeFrequency(decs, { until }), [decs, until]);
  const [p, setP] = useState({ riskPct: +m.rec.perTrade.toFixed(2), perWeek: null, capital: 10000, edge: true });
  useEffect(() => { setP(x => ({ ...x, riskPct: +m.rec.perTrade.toFixed(2) })); }, [m.rec.perTrade]);   // follow the recommendation, like Normality
  const perWeek = p.perWeek ?? (isNum(freq.perWeek) ? +freq.perWeek.toFixed(1) : 0);
  const rateWeeks = p.perWeek == null ? freq.weeks : null;   // the rate is uncertain only when it comes from history
  const gr = useMemo(() => growthRates(rs, { riskPct: p.riskPct, perWeek, rateWeeks }), [rs, p.riskPct, perWeek, rateWeeks]);
  const proj = useMemo(() => projectGrowth(rs, { riskPct: p.riskPct, perWeek, rateWeeks, edgeUncertainty: p.edge }), [rs, p.riskPct, perWeek, rateWeeks, p.edge]);
  const rCI = useMemo(() => bootMeanCI(rs, { B: 3000 }), [rs]);

  if (rs.length < 5) return (<><PageHead title="Returns & compounding" /><Card><Empty>Needs at least 5 closed decisions with R ({rs.length} so far).</Empty></Card></>);

  const set = k => v => setP(x => ({ ...x, [k]: v }));
  const perYear = perWeek * 52, f = p.riskPct / 100;
  const per01 = Math.expm1(0.1 * f * perYear) * 100;              // what 0.1R more per decision is worth in a year
  const halfR = (rCI[1] - rCI[0]) / 2;

  return (
    <>
      <PageHead title="Returns & compounding">
        How fast the account grows at a given risk per trade and pace of trading: the growth rate your history implies, where the account could be over the next year,
        and what your weeks, months and years have actually returned.
      </PageHead>
      <div className="stack">
        <Card title="How fast it compounds" sub={`at ${p.riskPct}% per trade and ${perWeek} decisions a week · 95% ranges`}>
          <div className="controls" style={{ marginBottom: 6 }}>
            <NumField label="Risk per trade (%)" value={p.riskPct} step={0.05} min={0.01} width={90} onCommit={set('riskPct')} />
            <NumField label="Decisions per week" value={perWeek} step={1} min={0.1} width={90} onCommit={v => setP(x => ({ ...x, perWeek: v }))} />
            <NumField label="Starting capital ($)" value={p.capital} step={1000} min={100} width={120} onCommit={set('capital')} />
            <label className="toggle" title="Each simulated year first redraws what your edge might really be from your decisions">
              <input type="checkbox" checked={p.edge} onChange={e => set('edge')(e.target.checked)} />Include uncertainty about the edge
            </label>
          </div>
          <div className="note" style={{ marginBottom: 14 }}>
            Your history: {isNum(freq.perWeek) ? freq.perWeek.toFixed(1) : '—'} decisions a week over {freq.weeks.toFixed(1)} weeks (95% range {freq.range[0].toFixed(1)}–{freq.range[1].toFixed(1)}), {plural(rs.length, 'closed decision')}.
            {p.perWeek != null && <> <button className="link" onClick={() => setP(x => ({ ...x, perWeek: null }))}>use your history's pace</button></>}
          </div>
          {gr ? (
            <>
              <Tiles big>
                <Tile l="Per decision" v={<span className={tone(gr.perTrade)}>{sp(gr.perTrade, 3)}</span>} d={`95% ${sr(gr.ranges.perTrade, 3)}`} />
                <Tile l="Per week" v={<span className={tone(gr.week)}>{sp(gr.week, 2)}</span>} d={`95% ${sr(gr.ranges.week, 1)}`} />
                <Tile l="Per month" v={<span className={tone(gr.month)}>{sp(gr.month, 1)}</span>} d={`95% ${sr(gr.ranges.month, 0)}`} />
                <Tile l="Per year (CAGR)" v={<span className={tone(gr.year)}>{sp(gr.year, 0)}</span>} d={`95% ${sr(gr.ranges.year, 0)}`} />
                <Tile l="Time to double" v={span(gr.doubleWeeks)}
                  d={isFinite(gr.ranges.doubleWeeks[1]) ? `95% ${span(gr.ranges.doubleWeeks[0])} to ${span(gr.ranges.doubleWeeks[1])}` : isFinite(gr.ranges.doubleWeeks[0]) ? `fastest ${span(gr.ranges.doubleWeeks[0])}; may never` : 'not at this edge'} />
              </Tiles>
              <div className="implic">
                At {p.riskPct}% per trade and {perWeek} decisions a week, your history compounds to <b>{sp(gr.month, 1)} a month</b> and <b>{sp(gr.year, 0)} a year</b> <Certain />.
                {' '}Every 0.1R more or less per decision is worth about <b>{sp(per01, 0)} a year</b> at this risk and pace, and with {rs.length} decisions your average
                result is only known to within about ±{halfR.toFixed(2)}R. That is why the yearly range runs from {sr(gr.ranges.year, 0)}: {gr.pGrowth.toFixed(0)}% of the plausible
                edges grow the account over a year <Inference />.
                {!m.rec.confirmed && ' The edge is not confirmed yet, so treat the point figures as what the history so far implies, not as a forecast.'}
              </div>
            </>
          ) : <Empty>Needs 2+ decisions and a pace above zero.</Empty>}
        </Card>

        {proj && <Projection proj={proj} capital={p.capital} c={c} perWeek={perWeek} rateWeeks={rateWeeks} riskPct={p.riskPct} />}

        <Actual decs={decs} riskPct={p.riskPct} minN={minN} c={c} />

        <PerAccount m={m} />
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
        // log scale: equal steps are equal % moves, so the median stays readable next to a wide upper tail
        y: axis(c, { type: 'logarithmic', ticks: { callback: v => {
          const lead = v / 10 ** Math.floor(Math.log10(v));          // label 1, 2, 3, 5 and 7 × a power of ten
          return [1, 2, 3, 5, 7].some(d => Math.abs(lead - d) < 1e-6) ? money0(v) : '';
        } } }) } } };
  }, [proj, capital, c]);
  const year = proj.horizons.find(h => h.key === 'year');
  return (
    <Card title="Where the account could be" sub={`${proj.sims.toLocaleString('en-US')} simulated years from ${money0(capital)} · ${proj.edgeUncertainty ? 'edge redrawn in every run' : 'history taken as the edge'}`}>
      <div className="grid2">
        <div className="card inset"><div className="subhead">Account value month by month (log scale): median, middle 50% and middle 90% of runs</div><ChartView config={cfg} height={320} /></div>
        <div className="card inset">
          <div className="kv" style={{ gridTemplateColumns: '1fr auto', rowGap: 11 }}>
            <div className="k">Median after a year</div><div className={tone(year.p50)}>{money0(capital * (1 + year.p50 / 100))} ({sp(year.p50, 0)})</div>
            <div className="k">Middle 90% after a year</div><div>{money0(capital * (1 + year.p5 / 100))} – {money0(capital * (1 + year.p95 / 100))}</div>
            <div className="k">Chance the year ends up</div><div className={year.up >= 50 ? 'pos' : 'neg'}>{year.up.toFixed(0)}%</div>
            <div className="k">Chance to double within the year</div><div>{proj.pDouble.toFixed(0)}%{proj.medianDoubleDays <= proj.days ? ` · median ${Math.round(proj.medianDoubleDays / 30.4)} months` : ''}</div>
            <div className="k">Chance of being down over 10% at a year</div><div className={proj.pDown10 > 25 ? 'neg' : ''}>{proj.pDown10.toFixed(0)}%</div>
          </div>
        </div>
      </div>
      <div className="scroll" style={{ marginTop: 14 }}>
        <table>
          <thead><tr><th>After</th><th className="num">Median</th><th className="num">Middle 50% of runs</th><th className="num">Middle 90% of runs</th><th className="num">Chance up</th><th className="num">Median value</th></tr></thead>
          <tbody>{proj.horizons.map(h => (
            <tr key={h.key}><td>{h.label}</td><td className={'num ' + tone(h.p50)}>{sp(h.p50)}</td><td className="num">{sr([h.p25, h.p75])}</td><td className="num">{sr([h.p5, h.p95])}</td>
              <td className="num">{h.up.toFixed(0)}%</td><td className="num">{money0(capital * (1 + h.p50 / 100))}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="implic">
        Each run trades {perWeek} decisions a week on average (random from week to week{rateWeeks ? ', with the pace itself redrawn from your history' : ''}) at {riskPct}% risk, drawing results from your decisions
        {proj.edgeUncertainty ? ' after first redrawing a plausible edge from them, so the spread covers both luck and not knowing the edge' : ' as they are, so the spread covers only luck'} <Inference />.
        The median is the typical outcome; a single year can land anywhere in the 90% band. Weekends have no trades.
      </div>
    </Card>
  );
}

function Actual({ decs, riskPct, minN, c }) {
  const [period, setPeriod] = useState('month');
  const rows = useMemo(() => periodReturns(decs, { riskPct, period }), [decs, riskPct, period]);
  const sum = useMemo(() => periodSummary(rows, { minN }), [rows, minN]);
  const months = useMemo(() => periodReturns(decs, { riskPct, period: 'month' }), [decs, riskPct]);
  const years = useMemo(() => periodReturns(decs, { riskPct, period: 'year' }), [decs, riskPct]);
  const cfg = useMemo(() => ({ type: 'bar', data: { labels: rows.map(r => label(r, period)), datasets: [{ data: rows.map(r => r.pct), borderRadius: 3, maxBarThickness: 46,
    backgroundColor: rows.map(r => (r.pct >= 0 ? c.pos : c.neg)) }] },
  options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: k => { const r = rows[k.dataIndex]; return `${sp(r.pct, 2)} · ${fR(r.sumR, 1)} · ${plural(r.n, 'decision')}`; } } } },
    scales: { x: axis(c, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14 } }), y: axis(c, { ticks: { callback: v => v + '%' } }) } } }), [rows, period, c]);
  const name = PERIOD_NAME[period];
  const maxAbs = Math.max(0.01, ...months.map(r => Math.abs(r.pct)));
  const byYear = new Map();
  months.forEach(r => { const d = new Date(r.start); if (!byYear.has(d.getFullYear())) byYear.set(d.getFullYear(), new Map()); byYear.get(d.getFullYear()).set(d.getMonth(), r); });
  const cell = r => (r == null ? { background: 'transparent' } : { background: `color-mix(in srgb, ${r.pct >= 0 ? 'var(--pos)' : 'var(--neg)'} ${Math.round(8 + 42 * Math.min(1, Math.abs(r.pct) / maxAbs))}%, transparent)` });

  return (
    <Card title="Your actual returns" sub={`real decisions, all accounts combined in R, at ${riskPct}% per trade`}>
      <div className="controls" style={{ marginBottom: 14 }}>
        <div className="seg">{['week', 'month', 'year'].map(k => <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{k[0].toUpperCase() + k.slice(1)}ly</button>)}</div>
      </div>
      {rows.length === 0 ? <Empty>No closed decisions yet.</Empty> : (
        <>
          <Tiles>
            <Tile l={`${name[0].toUpperCase() + name.slice(1)}s`} v={sum.n} d={`${plural(rows.filter(r => r.n).length, name)} with trades`} />
            <Tile l={`Positive ${name}s`} v={`${sum.up} of ${sum.n}`} d={sum.n ? `${sum.upPct.toFixed(0)}% · 95% ${sum.upRange[0].toFixed(0)}–${sum.upRange[1].toFixed(0)}%` : ''} />
            <Tile l={`Average ${name}`} v={sum.insufficient ? <span className="muted">not enough data</span> : <span className={tone(sum.mean)}>{sp(sum.mean, 2)}</span>}
              d={sum.insufficient ? `${sum.n} of ${minN} ${name}s needed` : `95% ${sr(sum.meanRange, 2)}`} />
            <Tile l={`Best ${name}`} v={<span className="pos">{sp(sum.best?.pct, 2)}</span>} d={sum.best ? label(sum.best, period) : ''} />
            <Tile l={`Worst ${name}`} v={<span className={tone(sum.worst?.pct)}>{sp(sum.worst?.pct, 2)}</span>} d={sum.worst ? label(sum.worst, period) : ''} />
          </Tiles>
          <div className="subhead">Return per {name} at {riskPct}% per trade</div>
          <ChartView config={cfg} height={220} />
          <div className="subhead" style={{ marginTop: 18 }}>Month by month</div>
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
          <div className="implic">
            {sum.up} of {plural(sum.n, name)} {sum.n === 1 ? 'was' : 'were'} positive and the best {name} returned {sp(sum.best?.pct, 1)} at {riskPct}% per trade <Certain />.
            {sum.insufficient ? ` An average per ${name} needs ${minN} ${name}s; with ${sum.n} it would mostly reflect which trades happened to fall in which ${name}.` : ''}
            {' '}These are your decisions resized to {riskPct}% risk, so every account and period is on the same footing; each account's real money is below.
          </div>
        </>
      )}
    </Card>
  );
}

function PerAccount({ m }) {
  const [period, setPeriod] = useState('month');
  const rows = useMemo(() => accountPeriodReturns(m.closed, { period }), [m.closed, period]);
  const ids = [...new Set(rows.flatMap(r => Object.keys(r.byAccount)))].map(Number);
  const accts = ids.map(id => m.acctById.get(id)).filter(Boolean);
  return (
    <Card title="Each account's real %" sub="actual money from each account's own trades · % against the balance at each entry">
      <div className="controls" style={{ marginBottom: 12 }}>
        <div className="seg">{['week', 'month'].map(k => <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{k[0].toUpperCase() + k.slice(1)}ly</button>)}</div>
      </div>
      {rows.length === 0 ? <Empty>No closed trades yet.</Empty> : (
        <div className="scroll">
          <table>
            <thead><tr><th>{period === 'week' ? 'Week of' : 'Month'}</th>{accts.map(a => <th key={a.id} className="num">{accountLabel(a)}</th>)}</tr></thead>
            <tbody>{rows.map(r => (
              <tr key={r.key}><td>{label(r, period)}</td>
                {accts.map(a => { const x = r.byAccount[a.id]; return (
                  <td key={a.id} className="num">{x ? <><span className={tone(x.pct)}>{x.pct == null ? '—' : sp(x.pct, 2)}</span> <span className="muted">{fMoney(x.pnl, a.currency)} · {x.n}</span></> : ''}</td>
                ); })}</tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="note" style={{ marginTop: 10 }}>
        Each trade's P/L is taken against the balance when it was entered and compounded, so deposits and withdrawals don't count as gains or losses. Last figure: closed trades in the {period}. Dollars stay per account; accounts differ in size and currency.
      </div>
    </Card>
  );
}
