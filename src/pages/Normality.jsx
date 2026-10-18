import React, { useMemo, useState, useEffect } from 'react';
import { recentVsExpected, orderTests, monteCarlo, quantile } from '../../shared/stats.js';
import { fR, fPct, fNum, isNum, api } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain } from '../components/ui.jsx';
import { McMetrics, McLegend } from '../components/McMetrics.jsx';

const money = n => '$' + Math.round(n).toLocaleString('en-US');

export default function Normality({ m, reload }) {
  const c = useColors();
  const K = m.settings.recentK;
  const rs = m.rs;
  const norm = useMemo(() => recentVsExpected(rs, K), [rs, K]);
  const ord = useMemo(() => orderTests(rs), [rs]);

  const [mc, setMc] = useState({ capital: 100000, riskPct: +m.rec.perTrade.toFixed(2), trades: 100, sims: 1000 });
  const [mcRes, setMcRes] = useState(null);
  const run = p => setMcRes(monteCarlo(rs, p));
  useEffect(() => { setMc(p => ({ ...p, riskPct: +m.rec.perTrade.toFixed(2) })); }, [m.rec.perTrade]);
  useEffect(() => { run({ ...mc, riskPct: +m.rec.perTrade.toFixed(2) }); }, [rs, m.rec.perTrade]); // eslint-disable-line react-hooks/exhaustive-deps

  const fanCfg = useMemo(() => {
    if (!norm) return null;
    const ds = (data, extra) => ({ data, pointRadius: 0, borderWidth: 0, tension: 0.15, ...extra });
    return { type: 'line', data: { labels: norm.actual.map((_, i) => i), datasets: [
      ds(norm.p5, { label: 'p5', fill: false }), ds(norm.p95, { label: '90% range', fill: '-1', backgroundColor: c.gold + '24' }),
      ds(norm.p25, { label: 'p25', fill: false }), ds(norm.p75, { label: '50% range', fill: '-1', backgroundColor: c.gold + '44' }),
      ds(norm.p50, { label: 'Expected (median)', borderColor: c.gold, borderWidth: 1.5, borderDash: [5, 4] }),
      { label: 'Your recent decisions', data: norm.actual, borderColor: c.text, borderWidth: 2.2, pointRadius: 0, tension: 0 },
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, filter: i => !['p5', 'p25'].includes(i.text) } },
        tooltip: { filter: i => !['p5', 'p25'].includes(i.dataset.label), callbacks: { label: k => `${k.dataset.label}: ${fR(k.parsed.y, 1)}` } } },
      scales: { x: axis(c, { title: 'Decisions into the recent window', grid: { display: false } }), y: axis(c, { title: 'Cumulative R' }) } } };
  }, [norm, c]);

  const mcEqCfg = useMemo(() => {
    if (!mcRes) return null;
    const ds = mcRes.samplePaths.map(p => ({ data: p, borderColor: c.muted + '30', borderWidth: 1, pointRadius: 0 }));
    [[mcRes.worst, c.neg, 'Worst'], [mcRes.medianRun, c.gold, 'Median'], [mcRes.best, c.pos, 'Best']].forEach(([r, col, l]) => ds.push({ label: l, data: r.path, borderColor: col, borderWidth: 2, pointRadius: 0 }));
    return { type: 'line', data: { labels: mcRes.best.path.map((_, i) => i), datasets: ds },
      options: { plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Trades' }), y: axis(c, { ticks: { callback: v => '$' + Math.round(v / 1000) + 'k' } }) } } };
  }, [mcRes, c]);

  const mcDistCfg = useMemo(() => {
    if (!mcRes) return null;
    const f = mcRes.finals, bins = 20, mn = Math.min(...f), mx = Math.max(...f), w = (mx - mn) / bins || 1;
    const counts = new Array(bins).fill(0); f.forEach(v => counts[Math.min(bins - 1, Math.floor((v - mn) / w))]++);
    const labels = counts.map((_, i) => '$' + Math.round((mn + (i + 0.5) * w) / 1000) + 'k');
    return { type: 'bar', data: { labels, datasets: [{ data: counts, borderRadius: 3, backgroundColor: counts.map((_, i) => (mn + (i + 0.5) * w >= mcRes.capital ? c.pos : c.neg)) }] },
      options: { plugins: { legend: { display: false } }, scales: { x: axis(c, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } }), y: axis(c, { title: 'Runs' }) } } };
  }, [mcRes, c]);

  if (rs.length < 20) return (<><PageHead title="Is my equity curve normal?" /><Card><Empty>These tests need at least 20 closed decisions with R ({rs.length} so far), and {K + 20} for the recent-window test.</Empty></Card></>);

  const lab = p => (p > 95 ? ['Unusual clustering', 'neg'] : p < 5 ? ['Unusually mild', 'pos'] : ['Normal', 'pos']);
  const recLab = norm ? (norm.verdict === 'below' ? ['Below normal range', 'neg'] : norm.verdict === 'above' ? ['Above normal range', 'mid'] : ['Within normal range', 'pos']) : null;
  const f1 = v => (isFinite(v) ? v.toFixed(1) : '∞'), f2 = v => (isFinite(v) ? v.toFixed(2) : '∞');
  const rows = mcRes ? [
    ['Total return', r => (r.totalRet > 0 ? '+' : '') + r.totalRet.toFixed(1) + '%'], ['Max drawdown', r => '−' + (r.maxDD * 100).toFixed(1) + '%'],
    ['Return ÷ max drawdown', r => f2(r.retDD)], ['Sharpe (per trade)', r => f2(r.sharpe)], ['Sortino (per trade)', r => f2(r.sortino)],
    ['Ulcer index', r => f1(r.ulcer)], ['Stability (R² of log equity)', r => f2(r.stability)],
    ['Longest losing streak', r => r.maxLossRun + ' trades'], ['Longest time underwater', r => r.maxUnder + ' trades'],
  ] : [];

  return (
    <>
      <PageHead title="Is my equity curve normal?">
        Recent results are tested against what earlier trades say should happen, so they can't vouch for themselves. Drawdown depth and losing streaks are tested against thousands of reshuffled versions of your history.
      </PageHead>
      <div className="stack">
        <Card title="Recent results vs expected range" sub="out-of-sample: built only from the decisions before the window">
          <div className="controls" style={{ marginBottom: 14 }}>
            <NumField label="Recent window K (decisions)" value={K} min={10} step={5} width={90} onCommit={v => api.setSettings({ recentK: Math.round(v) }).then(reload)} />
          </div>
          {norm ? (
            <>
              <Tiles>
                <Tile l={`Last ${K} decisions`} v={<span className={'verdict ' + recLab[1]}>{recLab[0]}</span>} d={`${fR(norm.actual[K], 1)} · ${norm.pct.toFixed(0)}th percentile`} />
                <Tile l="Expected median" v={fR(norm.p50[K], 1)} d={`90% range ${fR(norm.p5[K], 1)} to ${fR(norm.p95[K], 1)}`} />
                <Tile l="Built from" v={`${norm.baseN} decisions`} d="2,000 bootstrap paths" />
              </Tiles>
              <div className="subhead">Your last {K} decisions (line) against 2,000 paths built from the decisions before them (bands)</div>
              <ChartView config={fanCfg} height={340} />
              <div className="implic">
                {norm.verdict === 'below' && <>Your last {K} decisions landed at the <b>{norm.pct.toFixed(0)}th percentile</b>, below the expected range: recent performance is unusually poor relative to the prior distribution <Certain />. This warrants investigation for possible edge decay, execution deterioration, or a change in market conditions <Inference />. The execution section is the place to start.</>}
                {norm.verdict === 'above' && <>Your last {K} decisions did better than 95% of what your earlier trades predict <Certain />. Runs this strong usually fade <Inference />, so don't raise size because of them.</>}
                {norm.verdict === 'normal' && <>Your last {K} decisions landed at the <b>{norm.pct.toFixed(0)}th percentile</b> of what your earlier trades predict, inside the normal range <Certain />. A result like this is what the edge produces by chance, so it's no reason to change the method <Inference />.</>}
              </div>
            </>
          ) : <Empty>Needs {K + 20} decisions: {K} in the window and at least 20 before it.</Empty>}
        </Card>

        <Card title="Drawdowns and streaks" sub="your actual history vs 2,000 reshuffled histories">
          {ord && (
            <>
              <Tiles>
                <Tile l="Max drawdown" v={fR(-ord.maxDD, 1)} c={lab(ord.ddPct)[1] === 'neg' ? 'neg' : ''} d={`${lab(ord.ddPct)[0]} · ${ord.ddPct.toFixed(0)}th pct · expected ${ord.dd5.toFixed(1)}–${ord.dd95.toFixed(1)}R`} />
                <Tile l="Current drawdown" v={fR(-ord.curDD, 1)} d={`${ord.curPct.toFixed(0)}th percentile of max drawdowns`} />
                <Tile l="Longest losing streak" v={`${ord.maxLoss} decisions`} c={lab(ord.stPct)[1] === 'neg' ? 'neg' : ''} d={`${lab(ord.stPct)[0]} · ${ord.stPct.toFixed(0)}th pct · expected ${ord.st5.toFixed(0)}–${ord.st95.toFixed(0)}`} />
              </Tiles>
              <div className="implic">
                These tests use the order of trades, not their total, so they're valid on the full history.{' '}
                {ord.ddPct > 95 || ord.stPct > 95
                  ? <>Your {ord.ddPct > 95 && ord.stPct > 95 ? 'max drawdown and longest losing streak are' : ord.ddPct > 95 ? 'max drawdown is' : 'longest losing streak is'} above the 95th percentile: losses are clustering unusually strongly relative to the prior trade distribution <Certain />. This is a warning signal for possible edge decay or execution deterioration, not proof of either <Inference />.</>
                  : <>Both are within the 95th percentile, so losses are not clustering unusually <Certain />. Above it, losses would be clustering unusually strongly relative to the prior trade distribution: a warning signal for possible edge decay or execution deterioration, not proof of either.</>}
              </div>
            </>
          )}
        </Card>

        <Card title="Range of outcomes" sub="Monte Carlo, bootstrapped from all your R outcomes">
          <div className="controls">
            <NumField label="Starting capital ($)" value={mc.capital} step={1000} min={100} width={120} onCommit={v => setMc(p => ({ ...p, capital: v }))} />
            <NumField label="Risk per trade (%)" value={mc.riskPct} step={0.05} min={0.01} width={90} onCommit={v => setMc(p => ({ ...p, riskPct: v }))} />
            <NumField label="Trades per run" value={mc.trades} step={10} min={10} max={2000} width={90} onCommit={v => setMc(p => ({ ...p, trades: Math.round(v) }))} />
            <NumField label="Simulations" value={mc.sims} step={100} min={100} max={5000} width={90} onCommit={v => setMc(p => ({ ...p, sims: Math.round(v) }))} />
            <button className="btn" onClick={() => run(mc)}>Run simulation</button>
          </div>
          {mcRes && (
            <>
              <div className="grid2">
                <div className="card inset"><div className="subhead">40 sample paths, with <span className="pos">best</span>, <span className="mid">median</span> and <span className="neg">worst</span> of {mcRes.sims} runs at {fPct(mcRes.riskPct, 2)}</div><ChartView config={mcEqCfg} height={320} /></div>
                <div className="card inset">
                  <div className="kv" style={{ gridTemplateColumns: '1fr auto', rowGap: 11 }}>
                    <div className="k">Probability of profit</div><div className={mcRes.probProfit >= 50 ? 'pos' : 'neg'}>{fPct(mcRes.probProfit)}</div>
                    <div className="k">Median final capital</div><div>{money(mcRes.median)}</div>
                    <div className="k">5th – 95th percentile</div><div>{money(mcRes.p5)} – {money(mcRes.p95)}</div>
                    <div className="k">Best / worst run</div><div>{money(mcRes.best.final)} / {money(mcRes.worst.final)}</div>
                    <div className="k">Median max drawdown</div><div>{fPct(mcRes.ddMedian * 100)}</div>
                    <div className="k">95th pct max drawdown</div><div>{fPct(mcRes.dd95 * 100)}</div>
                    <div className="k">Worst max drawdown</div><div className="neg">{fPct(mcRes.ddWorst * 100)}</div>
                  </div>
                </div>
              </div>
              <div className="subhead">Final capital distribution</div>
              <ChartView config={mcDistCfg} height={180} />
              <div className="subhead" style={{ marginTop: 24 }}>Each metric across all {mcRes.sims.toLocaleString('en-US')} runs</div>
              <div className="note" style={{ marginBottom: 6 }}>
                Every run reshuffles your {rs.length} closed decisions into {mcRes.trades} trades at {fPct(mcRes.riskPct, 2)} risk per trade. The runs treat
                your past results as the true edge; with {rs.length} decisions that edge is itself uncertain, so real outcomes can spread wider than shown <Inference />.
                {rs.length < m.settings.minSample && <span className="warn"> Fewer than {m.settings.minSample} decisions: read these as rough illustrations, not estimates.</span>}
              </div>
              <McLegend />
              <McMetrics res={mcRes} n={rs.length} />
              <div className="subhead" style={{ marginTop: 22 }}>Five whole runs side by side, ranked by final capital</div>
              <div className="note">Each column is one run, so its numbers belong together. That is why they differ from the per-metric ranges above: the run with the 5th-percentile final capital need not have the 5th-percentile drawdown.</div>
              <div className="scroll" style={{ marginTop: 10 }}>
                <table>
                  <thead><tr><th>Metric</th><th className="num neg">Worst run</th><th className="num">5th pct</th><th className="num mid">Median</th><th className="num">95th pct</th><th className="num pos">Best run</th></tr></thead>
                  <tbody>{rows.map(([l, fn]) => <tr key={l}><td className="muted">{l}</td>{mcRes.cols.map((r, i) => <td key={i} className="num">{fn(r)}</td>)}</tr>)}</tbody>
                </table>
              </div>
              <div className="implic">Same edge, same sizing, different luck: the gap between runs comes only from the order of the trades. Best and worst are single extreme runs that change on every re-run; the 5th–95th percentile columns are the reliable comparison.</div>
              <div className="note" style={{ marginTop: 10 }}>Columns are runs ranked by final capital. Sharpe and Sortino are per trade, not annualised. Simulated one trade at a time.</div>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
