import React, { useMemo } from 'react';
import { mean, quantile, bootMeanCI, sum } from '../../shared/stats.js';
import { ideasByAccount, riskOf, stopsToR } from '../../shared/decisions.js';
import { fR, fPct, fNum, fRange, cls, accountLabel, plural, isNum, EXIT_LABEL } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, Inference, Certain } from '../components/ui.jsx';

const ci = (rs, seed) => (rs.length >= 2 ? bootMeanCI(rs, { B: 2000, seed }) : [NaN, NaN]);

export default function Execution({ m }) {
  const c = useColors();
  const minN = m.settings.minSample;
  const T = m.withR; // fills: execution happens per account

  const x = useMemo(() => {
    const wins = T.filter(t => t.r_multiple > 0), losses = T.filter(t => t.r_multiple <= 0);
    const effW = wins.filter(t => t.mfe_r > 0);
    const eff = effW.map(t => Math.min(1, t.r_multiple / stopsToR(t, t.mfe_r)) * 100);
    const heatW = wins.filter(t => t.mae_r != null).map(t => Math.abs(t.mae_r));
    const gave = losses.filter(t => t.mfe_r != null && t.mfe_r >= 1);
    const manual = T.filter(t => t.exit_type === 'manual');
    const manualDone = manual.filter(t => t.held_r != null);
    const diff = manualDone.map(t => t.r_multiple - t.held_r);
    // risk on plan per idea and account: scaled-in fills add up to the idea's risk
    const planned = ideasByAccount(T).filter(i => i.planned_risk_pct > 0 && i.risk_pct > 0);
    const dev = planned.map(i => (i.risk_pct - i.planned_risk_pct) / i.planned_risk_pct);
    const exits = Object.entries(T.reduce((g, t) => { const k = t.exit_type || 'unknown'; (g[k] = g[k] || []).push(t.r_multiple); return g; }, {}))
      .map(([k, rs], i) => { const [lo, hi] = ci(rs, 300 + i); return { k, n: rs.length, exp: mean(rs), lo, hi }; }).sort((a, b) => b.n - a.n);
    const fol = T.filter(t => t.rules_followed === 1).map(t => t.r_multiple), brk = T.filter(t => t.rules_followed === 0).map(t => t.r_multiple);
    const byAcct = m.accounts.map(a => {
      const ts = T.filter(t => t.account_id === a.id);
      const sl = ts.filter(t => t.slippage_pips != null);
      const costsR = ts.filter(t => riskOf(t) > 0).map(t => ((t.commission || 0) + (t.swap || 0) + (t.fee || 0)) / riskOf(t));
      return { a, n: ts.length, slipN: sl.length, slipPips: mean(sl.map(t => t.slippage_pips)), slipR: mean(sl.filter(t => t.slippage_r != null).map(t => t.slippage_r)),
        costTotal: sum(costsR), costPer: mean(costsR), spread: mean(ts.filter(t => t.spread_points != null).map(t => t.spread_points)) };
    }).filter(r => r.n > 0);
    return {
      wins, losses, eff, effMean: mean(eff), effCI: ci(eff, 101), heat90: quantile(heatW, 0.9), heatN: heatW.length,
      gave, gaveBack: sum(gave.map(t => stopsToR(t, t.mfe_r) - t.r_multiple)),
      manual, manualDone, diff, diffMean: mean(diff), diffCI: ci(diff, 102),
      manualR: mean(manualDone.map(t => t.r_multiple)), heldR: mean(manualDone.map(t => t.held_r)),
      planned, onPlan: dev.filter(d => Math.abs(d) <= 0.1).length, over: dev.filter(d => d > 0.1).length,
      exits, fol, brk, folCI: ci(fol, 103), brkCI: ci(brk, 104), byAcct,
    };
  }, [T, m.accounts]);

  const scatter = useMemo(() => {
    const pts = T.filter(t => t.mfe_r != null);
    if (!pts.length) return null;
    const mx = Math.max(1, ...pts.map(t => stopsToR(t, t.mfe_r)));
    return { type: 'scatter', data: { datasets: [
      { label: 'Winners', data: pts.filter(t => t.r_multiple > 0).map(t => ({ x: stopsToR(t, t.mfe_r), y: t.r_multiple })), backgroundColor: c.pos, pointRadius: 3.5 },
      { label: 'Losers', data: pts.filter(t => t.r_multiple <= 0).map(t => ({ x: stopsToR(t, t.mfe_r), y: t.r_multiple })), backgroundColor: c.neg, pointRadius: 3.5, pointStyle: 'rectRot' },
      { label: 'Perfect exit', data: [{ x: 0, y: 0 }, { x: mx, y: mx }], borderColor: c.muted, borderDash: [4, 4], borderWidth: 1, pointRadius: 0, showLine: true },
    ] }, options: { plugins: { legend: legend(c), tooltip: { callbacks: { label: k => `${k.dataset.label}: best +${k.parsed.x.toFixed(2)}R → closed ${fR(k.parsed.y)}` } } },
      scales: { x: axis(c, { type: 'linear', min: 0, title: 'Best point reached, MFE (R)' }), y: axis(c, { title: 'Result (R)' }) } } };
  }, [T, c]);

  if (!T.length) return (<><PageHead title="How is my execution?" /><Card><Empty>Execution statistics need closed trades with R. MAE, MFE, slippage and held-to-plan figures come from the EA.</Empty></Card></>);

  const fewBreaks = x.brk.length < minN;
  const disciplineCost = x.fol.length && x.brk.length ? (mean(x.fol) - mean(x.brk)) * x.brk.length : NaN;

  return (
    <>
      <PageHead title="How is my execution?">
        Whether trades are executed the way the method intends: how much of each move you capture, how much heat winners take, whether size matches the plan,
        what fills and costs you get, and what breaking rules costs. Counted per fill, since execution happens on each account.
      </PageHead>
      <div className="stack">
        <Card title="Execution quality" sub={`${plural(T.length, 'fill')} with R`}>
          <Tiles>
            <Tile l="Exit efficiency (winners)" v={fPct(x.effMean, 0)} d={`share of best point captured · n=${x.eff.length} · 95% ${fPct(x.effCI[0], 0)}–${fPct(x.effCI[1], 0)}`} />
            <Tile l="Heat taken by winners" v={isNum(x.heat90) ? '−' + x.heat90.toFixed(2) + ' stop' : '—'} d={`in stop distances · 90% of winners stayed above this · n=${x.heatN}`} />
            <Tile l="Losers that were up a full stop first" v={x.gave.length} c={x.gave.length ? 'neg' : ''} d={`${x.losses.length ? (x.gave.length / x.losses.length * 100).toFixed(0) : 0}% of losers · ${fR(x.gaveBack, 1)} given back`} />
            <Tile l="Manual exits vs holding" v={fR(x.diffMean)} c={cls(x.diffMean)} d={`per manual exit · n=${x.manualDone.length}${x.manual.length > x.manualDone.length ? ` (+${x.manual.length - x.manualDone.length} still tracking)` : ''} · 95% ${fRange(...x.diffCI)}`} />
            <Tile l="Risk on plan (±10%)" v={x.planned.length ? fPct(x.onPlan / x.planned.length * 100, 0) : '—'} d={`${plural(x.over, 'trade')} oversized · n=${x.planned.length}`} c={x.over ? 'warn' : ''} />
          </Tiles>
          <div className="implic">
            {x.eff.length > 0 && <>Winners captured on average <b>{fPct(x.effMean, 0)}</b> of their best point <Certain />. </>}
            {x.gave.length > 0 && <><b>{x.gave.length}</b> trades moved a full stop distance in profit and still closed as losses, giving back <b>{fR(x.gaveBack, 1)}</b> of open profit in total. </>}
            {isNum(x.heat90) && <>90% of winners went no further than <b>{x.heat90.toFixed(2)} of the stop distance</b> against you before working; a stop tighter than that would have cut some of them <Inference />. This is information for stop placement, never applied automatically. </>}
            {x.manualDone.length > 0 && <>On {plural(x.manualDone.length, 'manual exit')} you averaged <b>{fR(x.manualR)}</b>; the same trades held to their original stop or target would have averaged <b>{fR(x.heldR)}</b>, so stepping in {x.diffMean >= 0 ? 'added' : 'cost'} about <b>{fR(Math.abs(x.diffMean))}</b> per manual exit{x.manualDone.length < minN ? <> — below the minimum sample, so treat as <Inference /></> : ''}.</>}
          </div>
        </Card>

        <div className="grid2">
          <Card title="Best point reached vs result" sub="the diagonal is a perfect exit">{scatter ? <ChartView config={scatter} height={360} /> : <Empty>MFE comes from the EA; imported trades don't have it.</Empty>}</Card>
          <div className="stack">
            <Card title="Expectancy by exit type">
              <table><thead><tr><th>Exit</th><th className="num">Fills</th><th className="num">Expectancy</th><th className="num">95% range</th></tr></thead>
                <tbody>{x.exits.map(e => (
                  <tr key={e.k} className={e.n < minN ? 'muted' : ''}><td>{EXIT_LABEL[e.k] || e.k}</td><td className="num">{e.n}</td>
                    <td className={'num ' + cls(e.exp)}>{fR(e.exp)}</td><td className="num muted">{fRange(e.lo, e.hi)}</td></tr>))}</tbody></table>
            </Card>
            <Card title="Rules followed vs broken" sub="from the exit prompt">
              <table><thead><tr><th></th><th className="num">Fills</th><th className="num">Expectancy</th><th className="num">95% range</th></tr></thead>
                <tbody>
                  <tr><td>Followed</td><td className="num">{x.fol.length}</td><td className={'num ' + cls(mean(x.fol))}>{fR(mean(x.fol))}</td><td className="num muted">{fRange(...x.folCI)}</td></tr>
                  <tr><td>Broken</td><td className="num">{x.brk.length}</td><td className={'num ' + cls(mean(x.brk))}>{fR(mean(x.brk))}</td><td className="num muted">{fRange(...x.brkCI)}</td></tr>
                </tbody></table>
              <div className="implic" style={{ fontSize: 12.5 }}>
                {isNum(disciplineCost) ? <>Breaking rules cost about <b>{fR(disciplineCost, 1)}</b> over this period compared with following them {fewBreaks ? <><Inference /> — {x.brk.length} rule-break trades is below the minimum sample of {minN}.</> : <Certain />}</> : 'Flag rule breaks in the exit prompt to see what they cost.'}
              </div>
            </Card>
          </div>
        </div>

        <Card title="Slippage and costs" sub="per account and broker · slippage > 0 means a worse fill than requested">
          <div className="scroll">
            <table>
              <thead><tr><th>Account</th><th className="num">Fills</th><th className="num">Avg slippage</th><th className="num">Slippage (R)</th><th className="num">Avg spread at entry</th><th className="num">Costs per trade</th><th className="num">Total costs</th></tr></thead>
              <tbody>{x.byAcct.map(r => (
                <tr key={r.a.id}><td>{accountLabel(r.a)} <span className="muted">{r.a.broker ? '· ' + r.a.broker.split(' ')[0] : ''}</span></td><td className="num">{r.n}</td>
                  <td className={'num ' + (r.slipPips > 0.1 ? 'neg' : '')}>{isNum(r.slipPips) ? r.slipPips.toFixed(2) + ' pips' : '—'} {r.slipN ? <span className="muted">n={r.slipN}</span> : null}</td>
                  <td className="num">{fR(r.slipR, 3)}</td><td className="num">{isNum(r.spread) ? r.spread.toFixed(0) + ' pts' : '—'}</td>
                  <td className="num">{fR(r.costPer, 3)}</td><td className="num neg">{fR(r.costTotal, 1)}</td></tr>))}</tbody>
            </table>
          </div>
          <div className="note" style={{ marginTop: 10 }}>Costs are commission, swap and fees, converted to R with each trade's own risk. Every R figure in Ledger is already net of these costs.</div>
        </Card>
      </div>
    </>
  );
}
