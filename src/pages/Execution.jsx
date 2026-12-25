import React, { useMemo, useState } from 'react';
import { mean, quantile, bootMeanCI, sum } from '../../shared/stats.js';
import { ideasByAccount, riskOf, stopsToR } from '../../shared/decisions.js';
import { fR, fPct, fRange, cls, accountLabel, plural, isNum, EXIT_LABEL } from '../lib.js';
import { Card, PageHead, Empty, ChartView, useColors, axis, legend, Inference, Certain, VerdictBadge, VerdictBanner, MiniCI, ProgressBar } from '../components/ui.jsx';

const ci = (rs, seed) => (rs.length >= 2 ? bootMeanCI(rs, { B: 2000, seed }) : [NaN, NaN]);

export default function Execution({ m, setPage }) {
  const c = useColors();
  const [scatterTab, setScatterTab] = useState('mfe');
  const minN = m.settings.minSample;
  const T = m.withR; // fills: execution happens per account

  const x = useMemo(() => {
    const wins = T.filter(t => t.r_multiple > 0), losses = T.filter(t => t.r_multiple <= 0);
    const effW = wins.filter(t => t.mfe_r > 0 && stopsToR(t, t.mfe_r) > 0);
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
      scales: { x: axis(c, { type: 'linear', min: 0, title: 'Best profit reached (R)' }), y: axis(c, { title: 'Closed result (R)' }) } } };
  }, [T, c]);

  const heatScatter = useMemo(() => {
    const pts = x.wins.filter(t => t.mae_r != null);
    if (!pts.length) return null;
    const maxY = Math.max(1, ...pts.map(t => t.r_multiple)) * 1.08;
    const datasets = [
      { label: 'Winning trades', data: pts.map(t => ({ x: Math.abs(t.mae_r), y: t.r_multiple })), backgroundColor: c.pos, pointRadius: 3.8 },
    ];
    if (isNum(x.heat90)) {
      datasets.push({
        label: `90% of winners stayed inside ${x.heat90.toFixed(2)}× stop`,
        data: [{ x: x.heat90, y: 0 }, { x: x.heat90, y: maxY }],
        borderColor: c.gold, borderDash: [5, 4], borderWidth: 1.8, pointRadius: 0, showLine: true,
      });
    }
    return {
      type: 'scatter',
      data: { datasets },
      options: {
        plugins: {
          legend: legend(c),
          tooltip: { callbacks: { label: k => `${k.dataset.label}: pulled back −${k.parsed.x.toFixed(2)} stop → closed ${fR(k.parsed.y)}` } },
        },
        scales: {
          x: axis(c, { type: 'linear', min: 0, title: 'Worst pullback before winning (fraction of stop)' }),
          y: axis(c, { min: 0, title: 'Winning result (R)' }),
        },
      },
    };
  }, [x.wins, x.heat90, c]);

  if (!T.length) {
    return (
      <>
        <PageHead title="How is my execution?" right={<VerdictBadge cls="muted" label="Insufficient data" tag="certain" />} />
        <Card><Empty>Execution statistics need closed trades with R. MAE, MFE, slippage and held-to-plan figures come from the EA.</Empty></Card>
      </>
    );
  }

  const fewBreaks = x.brk.length < minN;
  const disciplineCost = x.fol.length && x.brk.length ? (mean(x.fol) - mean(x.brk)) * x.brk.length : NaN;
  const onPlanPct = x.planned.length ? (x.onPlan / x.planned.length) * 100 : NaN;
  const verdictBadge = x.planned.length < minN
    ? { cls: 'muted', label: `Insufficient data (${x.planned.length}/${minN} planned)` }
    : { cls: onPlanPct >= 80 ? 'pos' : onPlanPct >= 60 ? 'mid' : 'neg', label: `${fPct(onPlanPct, 0)} risk on plan` };

  const bannerTone = (x.planned.length >= minN && onPlanPct < 60) || (isNum(disciplineCost) && disciplineCost >= 2)
    ? 'neg'
    : (x.planned.length >= minN && onPlanPct >= 80 && (!isNum(disciplineCost) || disciplineCost <= 0.5))
      ? 'pos'
      : 'mid';
  const bannerTitle = x.planned.length >= minN
    ? `${fPct(onPlanPct, 0)} of trades were sized on plan${x.eff.length ? ` · winners kept ${fPct(x.effMean, 0)} of their best move` : ''}`
    : x.eff.length
      ? `Winners kept ${fPct(x.effMean, 0)} of their best profit on average`
      : `Execution snapshot across ${plural(T.length, 'fill')}`;

  return (
    <>
      <PageHead title="How is my execution?" right={<VerdictBadge cls={verdictBadge.cls} label={verdictBadge.label} tag="certain" />}>
        Are you trading your plan cleanly? Track sizing accuracy, how much profit winners keep, how close winners come to your stop, early exits, and real fill costs across {plural(T.length, 'fill')}.
      </PageHead>

      <div className="stack">
        <VerdictBanner tone={bannerTone} title={bannerTitle} tag="certain">
          {x.gave.length > 0 && <><b>{x.gave.length}</b> trades were up at least +1 stop before turning red (giving back <b>{fR(x.gaveBack, 1)}</b>). </>}
          {isNum(x.heat90) && <>90% of your winners never pulled back closer than <b>{x.heat90.toFixed(2)}× stop</b> before working. </>}
          {x.manualDone.length > 0 && <>Closing early on {plural(x.manualDone.length, 'manual exit')} averaged <b>{fR(x.manualR)}</b> vs <b>{fR(x.heldR)}</b> if held ({x.diffMean >= 0 ? 'added' : 'cost'} <b>{Math.abs(x.diffMean).toFixed(2)}R</b>/trade).</>}
          {x.gave.length === 0 && !isNum(x.heat90) && x.manualDone.length === 0 && <>Detailed heat, best-point, and early-exit metrics appear automatically on trades recorded by the MT5 bridge.</>}
        </VerdictBanner>

        <div className="hero-kpis cols-5">
          <div className="kpi kpi-accent">
            <div className="l">Risk on plan (±10%)</div>
            <div className={'v ' + (x.over ? 'warn' : '')}>{x.planned.length ? fPct(onPlanPct, 0) : '—'}</div>
            <ProgressBar value={x.onPlan} max={x.planned.length || 1} tone={!x.planned.length ? 'muted' : onPlanPct >= 80 ? 'pos' : 'mid'} />
            <div className="d">{plural(x.over, 'trade')} oversized · {x.planned.length} planned</div>
          </div>
          <div className="kpi" title="Share of each winner's peak profit that you actually banked">
            <div className="l">Profit kept (winners)</div>
            <div className="v">{fPct(x.effMean, 0)}</div>
            <div className="d">likely {fPct(x.effCI[0], 0)}–{fPct(x.effCI[1], 0)} · {x.eff.length} wins</div>
          </div>
          <div className="kpi" title="9 out of 10 winning trades never came closer to your stop than this">
            <div className="l">Stop room (90% of wins)</div>
            <div className="v">{isNum(x.heat90) ? '−' + x.heat90.toFixed(2) + ' stop' : '—'}</div>
            <div className="d">90% stayed inside this · {x.heatN} wins</div>
          </div>
          <div className="kpi" title="Losing trades that were at least +1 stop in profit at some point">
            <div className="l">Winners that turned red</div>
            <div className={'v ' + (x.gave.length ? 'neg' : '')}>{x.gave.length}</div>
            <div className="d">{x.losses.length ? (x.gave.length / x.losses.length * 100).toFixed(0) : 0}% of losers · {fR(x.gaveBack, 1)} back</div>
          </div>
          <div className="kpi" title="Difference between closing early manually vs letting your stop/target play out">
            <div className="l">Early exits vs holding</div>
            <div className={'v ' + cls(x.diffMean)}>{fR(x.diffMean)}</div>
            <MiniCI exp={x.diffMean} lo={x.diffCI[0]} hi={x.diffCI[1]} />
            <div className="d">
              {x.manualDone.length} exits{x.manual.length > x.manualDone.length ? ` (+${x.manual.length - x.manualDone.length} tracking)` : ''} · likely {fRange(...x.diffCI)}
            </div>
          </div>
        </div>

        <div className="grid2">
          <Card
            title={scatterTab === 'mfe' ? 'Profit kept vs best point' : 'Stop-loss room on winners'}
            sub={(
              <div className="seg sm">
                <button className={scatterTab === 'mfe' ? 'on' : ''} onClick={() => setScatterTab('mfe')}>Profit kept</button>
                <button className={scatterTab === 'heat' ? 'on' : ''} onClick={() => setScatterTab('heat')}>Winner heat</button>
              </div>
            )}
          >
            {scatterTab === 'mfe'
              ? (scatter ? <ChartView config={scatter} height={360} /> : <Empty>Peak-profit tracking comes from the EA; imported trades don't have it.</Empty>)
              : (heatScatter ? <ChartView config={heatScatter} height={360} /> : <Empty>Winner pullback (MAE) comes from the EA; imported trades don't have it.</Empty>)}
          </Card>
          <div className="stack">
            <Card title="Expectancy by exit type">
              <table><thead><tr><th>Exit</th><th className="num">Fills</th><th className="num">Expectancy</th><th className="num">95% range</th></tr></thead>
                <tbody>{x.exits.map(e => (
                  <tr key={e.k} className={e.n < minN ? 'muted' : ''}><td>{EXIT_LABEL[e.k] || e.k}</td><td className="num">{e.n}</td>
                    <td className={'num ' + cls(e.exp)}>{fR(e.exp)}</td><td className="num muted">{fRange(e.lo, e.hi)}</td></tr>))}</tbody></table>
            </Card>
            <Card title="Rules followed vs broken" sub="from the exit prompt">
              <div className="split-compare">
                <div className="cmp-box pos">
                  <div className="l"><span>Rules followed</span><span>n={x.fol.length}</span></div>
                  <div className={'v ' + cls(mean(x.fol))}>{fR(mean(x.fol))}</div>
                  <MiniCI exp={mean(x.fol)} lo={x.folCI[0]} hi={x.folCI[1]} />
                  <div className="d">95% {fRange(...x.folCI)}</div>
                </div>
                <div className="cmp-box neg">
                  <div className="l"><span>Rule broken</span><span>n={x.brk.length}</span></div>
                  <div className={'v ' + cls(mean(x.brk))}>{fR(mean(x.brk))}</div>
                  <MiniCI exp={mean(x.brk)} lo={x.brkCI[0]} hi={x.brkCI[1]} />
                  <div className="d">{x.brk.length ? `95% ${fRange(...x.brkCI)}` : 'no rule breaks flagged'}</div>
                </div>
              </div>
              <div className="implic" style={{ fontSize: 12.5 }}>
                {isNum(disciplineCost) ? <>Breaking rules {disciplineCost >= 0 ? 'cost' : 'saved'} about <b>{Math.abs(disciplineCost).toFixed(1)}R</b> over this period compared with following them {fewBreaks ? <><Inference /> — {x.brk.length} rule-break trades is below the minimum sample of {minN}.</> : <Certain />}</> : 'Flag rule breaks in the exit prompt to see what they cost.'}
              </div>
            </Card>
          </div>
        </div>

        <Card
          title="Slippage and costs"
          sub={(
            <div className="head-right">
              <span>per account · slippage &gt; 0 = worse fill</span>
              {setPage && <button className="link" style={{ padding: 0 }} onClick={() => setPage('costs')}>Full cost breakdown →</button>}
            </div>
          )}
        >
          <div className="scroll">
            <table>
              <thead><tr><th>Account</th><th className="num">Fills</th><th className="num">Avg slippage</th><th className="num">Slippage (R)</th><th className="num">Avg spread</th><th className="num">Costs / trade</th><th className="num">Total costs</th></tr></thead>
              <tbody>{x.byAcct.map(r => (
                <tr key={r.a.id}><td>{accountLabel(r.a)} <span className="muted">{r.a.broker ? '· ' + r.a.broker.split(' ')[0] : ''}</span></td><td className="num">{r.n}</td>
                  <td className={'num ' + (r.slipPips > 0.1 ? 'neg' : '')}>{isNum(r.slipPips) ? r.slipPips.toFixed(2) + ' pips' : '—'} {r.slipN ? <span className="muted">n={r.slipN}</span> : null}</td>
                  <td className="num">{fR(r.slipR, 3)}</td><td className="num">{isNum(r.spread) ? r.spread.toFixed(0) + ' pts' : '—'}</td>
                  <td className="num">{fR(r.costPer, 3)}</td><td className="num neg">{fR(r.costTotal, 1)}</td></tr>))}</tbody>
            </table>
          </div>
          <div className="note" style={{ marginTop: 10 }}>Costs are commission, swap and fees converted to R with each trade's own risk. Every R figure in Ledger is already net of these costs.</div>
        </Card>
      </div>
    </>
  );
}
