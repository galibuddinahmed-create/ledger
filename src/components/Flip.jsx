import React, { useMemo, useState } from 'react';
import { flipPlanNow, flipProgress, flipOdds, bandRisk } from '../../shared/flip.js';
import { tradeFrequency } from '../../shared/growth.js';
import { fR, fPct, fMoney, fDate, plural, isNum, cls } from '../lib.js';
import { Tile, Tiles, Card, NumField, ChartView, Certain, Inference, axis, legend } from './ui.jsx';

const HORIZONS = [[13, '3 months'], [26, '6 months'], [52, '1 year'], [104, '2 years']];

// Account flip (1.19): the account's flip plan in force today, its progress, and its odds replayed from the journal's
// own decisions. Nothing shows without a flip plan (Settings → Accounts → Flip plan).
export default function FlipCards({ m, a, now, c }) {
  const plan = flipPlanNow(m.accountRisk, a.id, now);
  const trades = useMemo(() => (m.allTrades || m.trades).filter(t => !t.archived && t.account_id === a.id), [m.allTrades, m.trades, a.id]);
  const prog = useMemo(() => (plan ? flipProgress({ plan, balance: a.balance, trades }) : null), [plan, a.balance, trades]);
  if (!plan || !prog) return null;
  return (
    <>
      <Tracker plan={plan} prog={prog} a={a} c={c} />
      <Odds m={m} plan={plan} prog={prog} a={a} c={c} />
    </>
  );
}

const moneyOf = ccy => v => (isNum(v) ? fMoney(v, ccy).replace('+', '').replace(/\.\d\d$/, '') : '—');

function Tracker({ plan, prog, a, c }) {
  const money = moneyOf(a.currency);
  const b = prog.band, bandText = band => `${bandRisk(plan.bands[band.index], a.currency)}${band.risk_pct != null ? ` = ${money(band.money)}` : ` = ${fPct(band.pct, 2)}`}`;
  const cfg = useMemo(() => {
    const pts = prog.path, labels = pts.map((p, i) => (i ? new Date(p.time).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : 'Start'));
    const hi = Math.max(...pts.map(p => p.balance), prog.now), lo = Math.min(...pts.map(p => p.balance));
    const pad = Math.max(1, (hi - lo) * 0.15);
    const top = hi + pad, low = lo - pad;
    const flat = (v, extra) => ({ data: pts.map(() => v), pointRadius: 0, borderWidth: 1, borderDash: [4, 4], ...extra });
    const levels = plan.bands.slice(1).filter(x => x.from > low && x.from < top);
    return { type: 'line', data: { labels, datasets: [
      { label: 'Balance', data: pts.map(p => p.balance), borderColor: c.gold, backgroundColor: c.gold + '22', fill: 'start', pointRadius: pts.length < 40 ? 2 : 0, borderWidth: 2, tension: 0.15 },
      ...levels.map(x => flat(x.from, { label: `${bandRisk(x, a.currency)} from ${money(x.from)}`, borderColor: c.blue })),
      ...(plan.target < top * 1.5 ? [flat(plan.target, { label: `Target ${money(plan.target)}`, borderColor: c.pos, borderDash: [] })] : []),
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { label: k => `${k.dataset.label}: ${money(k.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false } }), y: axis(c, { title: `Balance (${a.currency || ''})` }) } } };
  }, [prog, plan, c, a.currency]); // eslint-disable-line react-hooks/exhaustive-deps -- money follows a.currency
  return (
    <Card title="Account flip" sub={`from ${fDate(plan.from_time)} · ${money(plan.start_balance)} → ${money(plan.target)}`}>
      <div className="flip-bar" title={prog.progress != null ? `${fPct(prog.progress * 100, 0)} of the way` : ''}><div style={{ width: `${(prog.progress ?? 0) * 100}%` }} /></div>
      <div className="note" style={{ marginBottom: 10 }}>
        {prog.reached ? <b className="pos">Target reached: {money(prog.now)}.</b> : <>{money(prog.now)} now: ×{prog.multiple?.toFixed(2)} of ×{prog.targetMultiple?.toFixed(1)}, {fPct((prog.progress ?? 0) * 100, 0)} of the way in money.</>} <Certain />
      </div>
      <Tiles>
        <Tile l="Band now" v={`${b.index + 1} of ${b.of}`} d={`${bandText(b)} a trade`} />
        <Tile l="Next switch" v={prog.next ? money(prog.next.level) : '—'} d={prog.next ? `${bandRisk(plan.bands[prog.next.band.index], a.currency)} · ${money(prog.next.toGo)} to go` : 'the last band'} />
        <Tile l="Back down at" v={prog.below ? money(prog.below.level) : '—'} d={prog.below ? `below it: ${bandRisk(plan.bands[prog.below.band.index], a.currency)}` : 'the first band'} />
        <Tile l="Since the start" v={<span className={cls(prog.netPnl)}>{fMoney(prog.netPnl, a.currency)}</span>} d={`${plural(prog.decisions, 'decision')} · ${fR(prog.netR, 1)}${isNum(prog.winRate) ? ` · ${fPct(prog.winRate, 0)} won` : ''}`} />
      </Tiles>
      <ChartView config={cfg} height={240} />
      <div className="note" style={{ marginTop: 8 }}>
        The line starts at the start balance and adds each closed trade's net P/L since {fDate(plan.from_time)}; deposits and withdrawals aren't in it, today's balance is ({money(prog.now)}
        {Math.abs(prog.pathEnd - prog.now) >= 1 ? `, the line ends at ${money(prog.pathEnd)}` : ''}). Each trade's planned risk is its band at the balance when it opened, both ways: below a level, the band under it applies again.
      </div>
    </Card>
  );
}

function Odds({ m, plan, prog, a, c }) {
  const money = moneyOf(a.currency);
  // the pace and the decisions sizing uses (since the sizing date on Using it efficiently?, else all)
  const freq = useMemo(() => tradeFrequency(m.sizedDecs), [m.sizedDecs]);
  const [pace, setPace] = useState(null);
  const [weeks, setWeeks] = useState(52);
  const perWeek = pace > 0 ? pace : freq.perWeek;
  // about 3,000 runs: worked out again only when the balance moves by a whole unit, the decisions change, or the inputs change
  const bal = Math.round(prog.now);
  const rsKey = `${m.allRs.length}:${m.allRs.reduce((h, v) => ((h * 31 + Math.round(v * 1000)) | 0), 0)}`;
  const planKey = `${plan.from_time}|${plan.target}|${JSON.stringify(plan.bands)}`;
  const o = useMemo(() => flipOdds(m.allRs, { balance: bal, plan, perWeek, horizonWeeks: weeks, minN: m.settings.minSample }),
    [rsKey, bal, planKey, perWeek, weeks, m.settings.minSample]); // eslint-disable-line react-hooks/exhaustive-deps -- rsKey tracks m.allRs contents
  const cfg = useMemo(() => {
    if (!o?.fan.length) return null;
    const pts = [{ week: 0, p10: o.start, p25: o.start, p50: o.start, p75: o.start, p90: o.start }, ...o.fan];
    const ds = (key, extra) => ({ data: pts.map(x => x[key]), pointRadius: 0, borderWidth: 0, tension: 0.2, ...extra });
    return { type: 'line', data: { labels: pts.map(x => (x.week ? `W${x.week}` : 'Now')), datasets: [
      ds('p10', { label: 'p10', fill: false }), ds('p90', { label: '80% of runs', fill: '-1', backgroundColor: c.gold + '24' }),
      ds('p25', { label: 'p25', fill: false }), ds('p75', { label: '50% of runs', fill: '-1', backgroundColor: c.gold + '44' }),
      ds('p50', { label: 'Median run', borderColor: c.gold, borderWidth: 2 }),
      { label: `Target ${money(o.target)}`, data: pts.map(() => o.target), borderColor: c.pos, borderWidth: 1, pointRadius: 0 },
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, filter: i => !['p10', 'p25'].includes(i.text) } },
        tooltip: { filter: i => !['p10', 'p25'].includes(i.dataset.label), callbacks: { label: k => `${k.dataset.label}: ${money(k.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 10 }, grid: { display: false } }), y: axis(c, { title: `Balance (${a.currency || ''})` }) } } };
  }, [o, c, a.currency]); // eslint-disable-line react-hooks/exhaustive-deps -- money follows a.currency
  const range = r => `${fPct(r[0], 0)}–${fPct(r[1], 0)}`;
  return (
    <Card title="Odds of the flip" sub={`your plan replayed from ${money(prog.now)} with ${plural(m.allRs.length, 'past decision')}`}>
      <div className="controls" style={{ marginBottom: 10 }}>
        <NumField label="Decisions per week" value={+perWeek.toFixed(1)} step={0.5} min={0.5} max={100} width={90} onCommit={setPace} />
        <div className="seg sm">{HORIZONS.map(([w, l]) => <button key={w} className={weeks === w ? 'on' : ''} onClick={() => setWeeks(w)}>{l}</button>)}</div>
        {pace > 0 && <button className="link" onClick={() => setPace(null)}>your pace ({freq.perWeek.toFixed(1)} a week)</button>}
      </div>
      {!o ? <div className="note">Not enough data: the odds need at least 5 closed decisions with R and a known pace.</div> : (
        <>
          {o.insufficient && <div className="note" style={{ color: 'var(--gold)', marginBottom: 8 }}>Not enough data: {o.n} decisions, under the minimum of {m.settings.minSample}. Treat these figures as a rough sketch, not odds.</div>}
          <Tiles>
            <Tile l="Reaches the target" v={fPct(o.reach.pct, 0)} d={`within ${HORIZONS.find(h => h[0] === weeks)?.[1] ?? weeks + ' weeks'} · 90% ${range(o.reach.range)}`} />
            <Tile l="Weeks to the target" v={o.weeksToTarget ? o.weeksToTarget.p50.toFixed(0) : '—'} d={o.weeksToTarget ? `middle half ${o.weeksToTarget.p25.toFixed(0)}–${o.weeksToTarget.p75.toFixed(0)} · ${o.tradesToTarget.p50.toFixed(0)} trades` : 'not reached in the runs'} />
            <Tile l="Runs out" v={fPct(o.ranOut.pct, 0)} d={`can't cover a full stop · 90% ${range(o.ranOut.range)}`} c={o.ranOut.pct > 0 ? 'neg' : ''} />
            <Tile l="Balance at the end" v={money(o.atHorizon.p50)} d={`10–90%: ${money(o.atHorizon.p10)} – ${money(o.atHorizon.p90)}`} />
          </Tiles>
          {cfg && <ChartView config={cfg} height={240} />}
          <div className="note" style={{ marginTop: 8 }}>
            Share of runs that reached each band: {o.bandsReached.map(x => `${bandRisk(plan.bands[x.index], a.currency)}${x.index ? ` from ${money(x.from)}` : ''}: ${fPct(x.pct, 0)}`).join(' · ')}. <Inference />
          </div>
          <div className="note" style={{ marginTop: 6 }}>
            How: {o.runs.toLocaleString()} runs. Each first draws a plausible edge (your decisions resampled), then takes trades one at a time at {perWeek.toFixed(1)} a week, each risking its band's amount at the balance then
            (R includes commission, so a full stop-out loses exactly that). A run stops at the target, after {HORIZONS.find(h => h[0] === weeks)?.[1] ?? `${weeks} weeks`}, or when the balance can't cover one full stop at its band's
            risk (a fixed amount can empty an account; a % can't). The 90% ranges are across plausible edges. Trades are taken one at a time, so several open at once would make the swings bigger. <Inference />
          </div>
        </>
      )}
    </Card>
  );
}
