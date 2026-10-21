import React, { useEffect, useMemo, useState } from 'react';
import { tradeFrequency } from '../../shared/growth.js';
import { maxDDofR } from '../../shared/stats.js';
import { riskOfRuin, ruinByRisk, defaultHorizon } from '../../shared/ruin.js';
import { fR, fPct, isNum, plural, api } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain } from '../components/ui.jsx';

// chances in %: tiny and near-certain values keep their meaning instead of rounding to 0 or 100
const num = v => (!isNum(v) ? '—' : v > 0 && v < 0.1 ? '<0.1' : v < 100 && v > 99.9 ? '>99.9' : v.toFixed(v < 10 ? 1 : 0));
const pc = v => (isNum(v) ? num(v) + '%' : '—');
const rg = a => (a && isNum(a[0]) && isNum(a[1]) ? `${num(a[0])}–${num(a[1])}%` : '—');
const span = w => (!isFinite(w) ? '' : w < 8 ? `${w.toFixed(1)} weeks` : w < 104 ? `${(w * 12 / 52).toFixed(1)} months` : `${(w / 52).toFixed(1)} years`);
const decs = v => (isFinite(v) ? Math.round(v).toLocaleString('en-US') : 'never');

// The simulations take a few tenths of a second: run them after the page has painted, keeping the last result meanwhile.
function useLater(fn, deps) {
  const [out, setOut] = useState(null);
  useEffect(() => { const id = setTimeout(() => setOut(fn()), 20); return () => clearTimeout(id); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return out;
}

export default function Ruin({ m, reload }) {
  const c = useColors();
  const rs = m.rs, rec = m.rec, minN = m.settings.minSample, ruinPct = m.settings.ruinPct;
  // with a date filter, the pace is measured up to the filter's last day, not today
  const until = m.filter?.to ? new Date(m.filter.to + 'T23:59:59').getTime() : null;
  const freq = useMemo(() => tradeFrequency(m.decisions, { until }), [m.decisions, until]);
  const [p, setP] = useState({ riskPct: +rec.perTrade.toFixed(2), horizon: null });
  useEffect(() => { setP(x => ({ ...x, riskPct: +rec.perTrade.toFixed(2) })); }, [rec.perTrade]);   // follow the recommendation, like Returns
  const horizon = p.horizon ?? defaultHorizon(freq.perWeek);
  const weeks = freq.perWeek > 0 ? horizon / freq.perWeek : NaN;

  const res = useLater(() => riskOfRuin(rs, { riskPct: p.riskPct, ruinPct, horizon }), [rs, p.riskPct, ruinPct, horizon]);
  // evenly spaced on a log scale, so small risks and full Kelly both stay readable
  const risks = useMemo(() => {
    const lo = Math.min(0.1, p.riskPct / 3), hi = Math.max(rec.kPoint * 1.5, p.riskPct * 4, 2);
    return Array.from({ length: 30 }, (_, i) => +(lo * (hi / lo) ** (i / 29)).toFixed(4));
  }, [rec.kPoint, p.riskPct]);
  const byRisk = useLater(() => ruinByRisk(rs, { risks, ruinPct, horizon }), [rs, risks, ruinPct, horizon]);

  const riskCfg = useMemo(() => {
    if (!byRisk) return null;
    const v = (x, col, lbl, dash) => ({ label: lbl, data: [{ x, y: 0 }, { x, y: 100 }], borderColor: col, borderWidth: 1.5, borderDash: dash, pointRadius: 0, showLine: true });
    const line = (key, lbl, col, dash) => ({ label: lbl, data: byRisk.map(x => ({ x: x.riskPct, y: x[key] })), borderColor: col, borderWidth: 2, borderDash: dash, pointRadius: 0, showLine: true });
    return { type: 'scatter', data: { datasets: [
      line('within', `Within ${horizon} decisions`, c.text), line('ever', 'Long run (at most)', c.muted, [6, 4]),
      v(p.riskPct, c.gold, 'Chosen risk per trade', [5, 4]),
      ...(Math.abs(p.riskPct - rec.perTrade) > 0.005 ? [v(rec.perTrade, c.pos, 'Recommended', [2, 3])] : []),
      ...(rec.kPoint > 0 ? [v(rec.kPoint, c.neg, 'Full Kelly', [2, 3])] : []),
    ] }, options: { plugins: { legend: legend(c), tooltip: { callbacks: { label: x => `${x.dataset.label}: risk ${x.parsed.x.toFixed(2)}% → ${pc(x.parsed.y)}` } } },
      scales: { x: axis(c, { type: 'logarithmic', title: 'Risk per trade (%, log scale)', grid: { display: false }, min: risks[0], max: risks[risks.length - 1],
        ticks: { callback: v => ([0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].some(t => Math.abs(v - t) < 1e-9) ? v + '%' : '') } }),
      y: axis(c, { title: 'Chance of ruin (%)', min: 0, max: 100 }) } } };
  }, [byRisk, risks, c, p.riskPct, rec, horizon]);

  const curveCfg = useMemo(() => {
    if (!res) return null;
    const cv = res.curve, at = cv.findIndex(x => x.depth >= ruinPct);
    const ds = (data, extra) => ({ data, pointRadius: 0, borderWidth: 0, tension: 0.2, ...extra });
    return { type: 'line', data: { labels: cv.map(x => x.depth + '%'), datasets: [
      ds(cv.map(x => x.lo), { label: 'lo', fill: false }),
      ds(cv.map(x => x.hi), { label: '90% range across plausible edges', fill: '-1', backgroundColor: c.gold + '30' }),
      { label: 'Drawdown from a high', data: cv.map(x => x.fromHigh), borderColor: c.gold, borderWidth: 2, pointRadius: 0, tension: 0.2 },
      { label: "Below today's balance (ruin)", data: cv.map(x => x.belowStart), borderColor: c.neg, borderWidth: 2, tension: 0.2,
        pointRadius: cv.map((_, i) => (i === at ? 4 : 0)), pointBackgroundColor: c.neg },
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, filter: i => i.text !== 'lo' } },
        tooltip: { filter: i => i.dataset.label !== 'lo', callbacks: { title: k => `Falling ${k[0].label} or more`, label: k => `${k.dataset.label}: ${pc(k.parsed.y)}` } } },
      scales: { x: axis(c, { title: 'How far the account falls', grid: { display: false }, ticks: { maxTicksLimit: 12 } }), y: axis(c, { title: 'Chance (%)', min: 0, max: 100 }) } } };
  }, [res, c, ruinPct]);

  if (rs.length < 5) return (<><PageHead title="Risk of ruin & drawdown" /><Card><Empty>Needs at least 5 closed decisions with R ({rs.length} so far).</Empty></Card></>);

  const set = k => v => setP(x => ({ ...x, [k]: v }));
  const few = rs.length < minN;

  return (
    <>
      <PageHead title="Risk of ruin & drawdown">
        How likely the account is to fall a given distance at a fixed risk per trade: below today's balance (ruin) or below its highest point (a drawdown).
        Every simulated run first redraws a plausible edge from your decisions, so the chances include not knowing your edge exactly, not only the luck of the order.
      </PageHead>
      <div className="stack">
        <Card title="Risk of ruin" sub={`chance of falling ${ruinPct}% below today's balance · ${plural(rs.length, 'closed decision')} · 90% ranges across plausible edges`}>
          <div className="controls" style={{ marginBottom: 6 }}>
            <NumField label="Risk per trade (%)" value={p.riskPct} step={0.05} min={0.01} max={50} width={90} onCommit={set('riskPct')} />
            <NumField label="Ruin: fall below today's balance (%)" value={ruinPct} step={1} min={1} max={95} width={90} onCommit={v => api.setSettings({ ruinPct: v }).then(reload)} />
            <NumField label="Horizon (decisions)" value={horizon} step={10} min={10} max={5000} width={90} onCommit={v => set('horizon')(Math.round(v))} />
          </div>
          <div className="note" style={{ marginBottom: 14 }}>
            {isNum(weeks) ? <>{horizon} decisions is about {span(weeks)} at your pace of {freq.perWeek.toFixed(1)} decisions a week. </> : null}
            {p.horizon != null && <button className="link" onClick={() => set('horizon')(null)}>one year at your pace</button>}
            {Math.abs(p.riskPct - rec.perTrade) > 0.005 && <button className="link" onClick={() => set('riskPct')(+rec.perTrade.toFixed(2))}>use the recommended {fPct(rec.perTrade, 2)}</button>}
            {rec.budget > rec.perTrade * 1.01 && Math.abs(p.riskPct - rec.budget) > 0.005 && <button className="link" onClick={() => set('riskPct')(+rec.budget.toFixed(2))} title="Trades held together that move together act like one bigger bet">try the full budget {fPct(rec.budget, 2)} ({m.settings.N} trades at once)</button>}
            {' '}For a prop account, set the ruin level to the room left before its maximum loss.
          </div>
          {!res ? <Empty>Simulating…</Empty> : (
            <>
              <Tiles big>
                <Tile l={`Ruin within ${horizon} decisions`} v={<span className={res.ruin.p >= 5 ? 'neg' : ''}>{pc(res.ruin.p)}</span>} d={`90% range ${rg(res.ruin.range)}`} />
                <Tile l="Ruin in the long run" v={<span className={res.ever.p >= 5 ? 'neg' : ''}>≤ {pc(res.ever.p)}</span>} d={`90% range ${rg(res.ever.range)} · trading this way indefinitely`} />
                <Tile l="Plausible edges that shrink the account" v={pc(res.ever.shrinking)} d={`at ${fPct(p.riskPct, 2)}: for those, ruin is only a matter of time`} />
                <Tile l="Full stop-outs in a row to ruin" v={res.stopOuts} d={`−1R each at ${fPct(p.riskPct, 2)}`} />
              </Tiles>
              <div className="subhead">Chance of falling {ruinPct}% below today's balance, at each risk per trade</div>
              {riskCfg ? <ChartView config={riskCfg} height={260} /> : <Empty>Simulating…</Empty>}
              <div className="implic">
                At {fPct(p.riskPct, 2)} per trade, about <b>{pc(res.ruin.p)}</b> of runs fall {ruinPct}% below today's balance within {horizon} decisions{isNum(weeks) ? ` (about ${span(weeks)})` : ''}, and at most <b>{pc(res.ever.p)}</b> ever would if you traded this way indefinitely <Inference />.
                {' '}It takes <b>{res.stopOuts}</b> full stop-outs in a row to get there <Certain />.
                {res.ever.shrinking > 0.5
                  ? <> {pc(res.ever.shrinking)} of the edges your decisions allow would shrink the account at this risk, and with those ruin comes eventually; that share is most of the long-run figure. More decisions narrow it.</>
                  : <> Almost none of the edges your decisions allow would shrink the account at this risk, so ruin needs an unlucky run early on; once the account is well above today's balance it gets ever less likely.</>}
                {rec.kPoint > 0 && p.riskPct > rec.kPoint && <> This is above full Kelly ({fPct(rec.kPoint, 1)}): more risk now adds drawdown and ruin without adding growth.</>}
                {' '}The chart shows how fast the chance climbs with risk per trade. Trades held at the same time that move together behave like one larger bet, so with several open the real chance is higher than shown <Inference />.
                {!rec.confirmed && ' The edge is not confirmed yet, so many plausible edges are zero or negative; that is why these chances are high and their ranges wide.'}
                {few && <span className="warn"> Fewer than {minN} decisions: read these as rough illustrations, not estimates.</span>}
              </div>
            </>
          )}
        </Card>

        <Card title="Risk of drawdown" sub={`deepest fall from a high within the next ${horizon} decisions at ${fPct(p.riskPct, 2)} per trade`}>
          {!res ? <Empty>Simulating…</Empty> : (
            <>
              <Tiles>
                <Tile l="Typical deepest drawdown" v={pc(res.maxDD.median.value)} d={`median run · 90% range ${rg(res.maxDD.median.range)}`} />
                <Tile l="1 run in 4 falls more than" v={pc(res.maxDD.p75.value)} d={`90% range ${rg(res.maxDD.p75.range)}`} />
                <Tile l="1 run in 20 falls more than" v={<span className="neg">{pc(res.maxDD.p95.value)}</span>} d={`90% range ${rg(res.maxDD.p95.range)}`} />
                <Tile l="1 run in 100 falls more than" v={<span className="neg">{pc(res.maxDD.p99.value)}</span>} d={`90% range ${rg(res.maxDD.p99.range)}`} />
                <Tile l="Your history at this risk" v={pc(res.historyMaxDD)} d={`deepest drawdown of your ${plural(rs.length, 'decision')}, replayed in order`} />
              </Tiles>
              <div className="subhead">Chance of falling at least this far within the next {horizon} decisions</div>
              <ChartView config={curveCfg} height={280} />
              <div className="scroll" style={{ marginTop: 14 }}>
                <table>
                  <thead><tr><th>Fall</th><th className="num">Drawdown from a high</th><th className="num">Below today's balance</th><th className="num">Stop-outs in a row</th><th className="num">Gain to recover</th><th className="num">Decisions to recover</th></tr></thead>
                  <tbody>{res.rows.map(x => (
                    <tr key={x.level} className={x.level === ruinPct ? 'sel' : ''} title={x.level === ruinPct ? 'Your ruin level' : undefined}>
                      <td>{x.level}%{x.level === ruinPct ? ' · ruin' : ''}</td>
                      <td className="num">{pc(x.fromHigh.p)} <span className="muted">{rg(x.fromHigh.range)}</span></td>
                      <td className="num">{pc(x.belowStart.p)} <span className="muted">{rg(x.belowStart.range)}</span></td>
                      <td className="num">{x.stopOuts}</td>
                      <td className="num">+{x.gainToRecover.toFixed(1)}%</td>
                      <td className="num">{decs(x.recoverDecisions)} <span className="muted">{decs(x.recoverRange[0])}–{decs(x.recoverRange[1])}</span></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div className="note" style={{ marginTop: 8 }}>
                Chances: the average over plausible edges, with the 90% range across them (muted). Stop-outs in a row: full −1R losses that make that fall on their own. Gain to recover: what the account must then make to get back.
                Decisions to recover: at your average growth per decision at this risk, with its 90% range; a real recovery can take much longer or shorter.
              </div>
              <div className="implic">
                Over the next {horizon} decisions at {fPct(p.riskPct, 2)}, a typical run's deepest fall is about <b>{pc(res.maxDD.median.value)}</b> and 1 run in 20 falls more than <b>{pc(res.maxDD.p95.value)}</b> <Inference />.
                {' '}Replayed at this risk, your own {plural(rs.length, 'decision')} had a deepest drawdown of <b>{pc(res.historyMaxDD)}</b> <Certain />.
                {' '}Deeper falls need bigger gains to recover: −20% needs +25% and −50% needs +100% <Certain />. Given enough trades every depth in the table eventually happens; the horizon decides how likely it is in a given stretch.
                {' '}Whether a drawdown you are in now is normal for this edge is tested in <i>Is my curve normal?</i>
              </div>
              <div className="note" style={{ marginTop: 10 }}>
                {res.edges} plausible edges × {res.paths} runs each, trades taken one at a time, each risking {fPct(p.riskPct, 2)} of the balance at the time (so the account never reaches zero).
                The long-run figure is Lundberg's upper bound for independent trades. Your actual deepest drawdown so far is {fR(-maxDDofR(rs), 1)} in R.
              </div>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
