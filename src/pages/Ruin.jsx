import React, { useEffect, useMemo, useState } from 'react';
import { tradeFrequency } from '../../shared/growth.js';
import { maxDDofR, streaks } from '../../shared/stats.js';
import { riskOfRuin, ruinByRisk, riskTable, defaultHorizon, horizonPresets } from '../../shared/ruin.js';
import { fR, fPct, isNum, plural, api } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain } from '../components/ui.jsx';

// chances in %: tiny and near-certain values keep their meaning instead of rounding to 0 or 100
const num = v => (!isNum(v) ? '—' : v > 0 && v < 0.1 ? '<0.1' : v < 100 && v > 99.9 ? '>99.9' : v.toFixed(v < 10 ? 1 : 0));
const pc = v => (isNum(v) ? num(v) + '%' : '—');
const rg = a => (a && isNum(a[0]) && isNum(a[1]) ? `${num(a[0])}–${num(a[1])}%` : '—');
const span = w => (!isFinite(w) ? '' : w < 8 ? `${w.toFixed(1)} weeks` : w < 104 ? `${(w * 12 / 52).toFixed(1)} months` : `${(w / 52).toFixed(1)} years`);
const count = v => (isFinite(v) ? Math.round(v).toLocaleString('en-US') : 'never');
// the same chance as a natural frequency, which is easier to picture than a percentage
const inN = p => (!isNum(p) ? '' : p >= 99 ? 'almost certain' : p >= 1 ? `about ${Math.round(p)} in 100` : p >= 0.1 ? `about ${Math.round(p * 10)} in 1,000` : 'less than 1 in 1,000');
// rule-of-thumb labels for a chance of ruin (conventions for reading the number, not statistical tests)
const LEVELS = [[1, 'Very low', 'pos'], [5, 'Low', 'pos'], [15, 'Moderate', 'mid'], [30, 'High', 'neg'], [Infinity, 'Very high', 'neg']];
const level = p => LEVELS.find(([t]) => p < t);
const Level = ({ p }) => { const [, l, c] = level(p); return <span className={'level ' + c}>{l}</span>; };

// The simulations take a few tenths of a second: run them after the page has painted, keeping the last result meanwhile.
function useLater(fn, deps) {
  const [out, setOut] = useState(null);
  useEffect(() => { const id = setTimeout(() => setOut(fn()), 20); return () => clearTimeout(id); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return out;
}

export default function Ruin({ m, reload }) {
  const c = useColors();
  const rs = m.rs, rec = m.rec, minN = m.settings.minSample, ruinPct = m.settings.ruinPct, N = m.settings.N;
  // with a date filter, the pace is measured up to the filter's last day, not today
  const until = m.filter?.to ? new Date(m.filter.to + 'T23:59:59').getTime() : null;
  const freq = useMemo(() => tradeFrequency(m.decisions, { until }), [m.decisions, until]);
  const presets = useMemo(() => horizonPresets(freq.perWeek), [freq.perWeek]);
  const [p, setP] = useState({ riskPct: +rec.perTrade.toFixed(2), horizon: null });
  useEffect(() => { setP(x => ({ ...x, riskPct: +rec.perTrade.toFixed(2) })); }, [rec.perTrade]);   // follow the recommendation, like Returns
  const [more, setMore] = useState(false);
  const horizon = p.horizon ?? defaultHorizon(freq.perWeek);
  const weeks = freq.perWeek > 0 ? horizon / freq.perWeek : NaN;
  const preset = presets.find(x => x.trades === horizon);
  const when = preset && freq.perWeek > 0 ? `in the next ${preset.label === '1 year' ? 'year' : preset.label}` : `in the next ${horizon} trades`;
  const maxLoss = useMemo(() => streaks(rs).maxLoss, [rs]);

  const res = useLater(() => riskOfRuin(rs, { riskPct: p.riskPct, ruinPct, horizon }), [rs, p.riskPct, ruinPct, horizon]);

  // "What if" rows: a ladder of round values plus the chosen risk, the recommendation, the full budget and full Kelly
  const ladder = useMemo(() => {
    const named = [[p.riskPct, 'your choice'], [rec.perTrade, rec.confirmed ? 'recommended' : 'test size'],
      ...(rec.budget > rec.perTrade * 1.01 ? [[rec.budget, `full budget (${N} at once)`]] : []),
      ...(rec.kPoint > 0 && rec.kPoint <= 50 ? [[rec.kPoint, 'full Kelly']] : [])];
    const rows = [];
    for (const [v, tag] of [...named, ...[0.25, 0.5, 1, 2, 3].map(v => [v, ''])]) {
      // the chosen risk stays exact, so its row is the short answer's own result
      const x = tag === 'your choice' ? v : +v.toFixed(2), same = rows.find(r => Math.abs(r.riskPct - x) < 0.005);
      if (same) { if (tag && !same.tags.includes(tag)) same.tags.push(tag); } else rows.push({ riskPct: x, tags: tag ? [tag] : [] });
    }
    return rows.sort((a, b) => a.riskPct - b.riskPct);
  }, [p.riskPct, rec, N]);
  const table = useLater(() => (res ? riskTable(rs, { risks: ladder.map(x => x.riskPct), ruinPct, horizon, chosen: res }) : null), [res, ladder]);

  // charts in "More detail" only run once it is opened
  const risks = useMemo(() => {
    const lo = Math.min(0.1, p.riskPct / 3), hi = Math.max(rec.kPoint * 1.5, p.riskPct * 4, 2);
    return Array.from({ length: 30 }, (_, i) => +(lo * (hi / lo) ** (i / 29)).toFixed(4));
  }, [rec.kPoint, p.riskPct]);
  const byRisk = useLater(() => (more ? ruinByRisk(rs, { risks, ruinPct, horizon }) : null), [more, rs, risks, ruinPct, horizon]);

  const riskCfg = useMemo(() => {
    if (!byRisk) return null;
    const v = (x, col, lbl, dash) => ({ label: lbl, data: [{ x, y: 0 }, { x, y: 100 }], borderColor: col, borderWidth: 1.5, borderDash: dash, pointRadius: 0, showLine: true });
    const line = (key, lbl, col, dash) => ({ label: lbl, data: byRisk.map(x => ({ x: x.riskPct, y: x[key] })), borderColor: col, borderWidth: 2, borderDash: dash, pointRadius: 0, showLine: true });
    return { type: 'scatter', data: { datasets: [
      line('within', `${when[0].toUpperCase()}${when.slice(1)}`, c.text), line('ever', 'Ever (at most)', c.muted, [6, 4]),
      v(p.riskPct, c.gold, 'Your choice', [5, 4]),
      ...(Math.abs(p.riskPct - rec.perTrade) > 0.005 ? [v(rec.perTrade, c.pos, 'Recommended', [2, 3])] : []),
      ...(rec.kPoint > 0 ? [v(rec.kPoint, c.neg, 'Full Kelly', [2, 3])] : []),
    ] }, options: { plugins: { legend: legend(c), tooltip: { callbacks: { label: x => `${x.dataset.label}: risk ${x.parsed.x.toFixed(2)}% → ${pc(x.parsed.y)}` } } },
      scales: { x: axis(c, { type: 'logarithmic', title: 'Risk per trade (%, log scale)', grid: { display: false }, min: risks[0], max: risks[risks.length - 1],
        ticks: { callback: v => ([0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].some(t => Math.abs(v - t) < 1e-9) ? v + '%' : '') } }),
      y: axis(c, { title: 'Chance of ruin (%)', min: 0, max: 100 }) } } };
  }, [byRisk, risks, c, p.riskPct, rec, when]);

  const curveCfg = useMemo(() => {
    if (!res || !more) return null;
    const cv = res.curve, at = cv.findIndex(x => x.depth >= ruinPct);
    const ds = (data, extra) => ({ data, pointRadius: 0, borderWidth: 0, tension: 0.2, ...extra });
    return { type: 'line', data: { labels: cv.map(x => x.depth + '%'), datasets: [
      ds(cv.map(x => x.lo), { label: 'lo', fill: false }),
      ds(cv.map(x => x.hi), { label: 'Likely range', fill: '-1', backgroundColor: c.gold + '30' }),
      { label: 'Drop from the highest point', data: cv.map(x => x.fromHigh), borderColor: c.gold, borderWidth: 2, pointRadius: 0, tension: 0.2 },
      { label: "Below today's balance (ruin)", data: cv.map(x => x.belowStart), borderColor: c.neg, borderWidth: 2, tension: 0.2,
        pointRadius: cv.map((_, i) => (i === at ? 4 : 0)), pointBackgroundColor: c.neg },
    ] }, options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, filter: i => i.text !== 'lo' } },
        tooltip: { filter: i => i.dataset.label !== 'lo', callbacks: { title: k => `Falling ${k[0].label} or more`, label: k => `${k.dataset.label}: ${pc(k.parsed.y)}` } } },
      scales: { x: axis(c, { title: 'How far the account falls', grid: { display: false }, ticks: { maxTicksLimit: 12 } }), y: axis(c, { title: 'Chance (%)', min: 0, max: 100 }) } } };
  }, [res, more, c, ruinPct]);

  if (rs.length < 5) return (<><PageHead title="Risk of ruin & drawdown" /><Card><Empty>Needs at least 5 closed trades with R ({rs.length} so far).</Empty></Card></>);

  const set = k => v => setP(x => ({ ...x, [k]: v }));
  const few = rs.length < minN;

  return (
    <>
      <PageHead title="Risk of ruin & drawdown">
        How far could your account fall, and how likely is it? Worked out from your {plural(rs.length, 'closed trade')} (a trade placed on several accounts counts once).
      </PageHead>
      <div className="stack">
        <Card title="Your settings">
          <div className="controls" style={{ marginBottom: 8 }}>
            <NumField label="Risk per trade (%)" value={p.riskPct} step={0.05} min={0.01} max={50} width={90} onCommit={set('riskPct')} />
            <NumField label="Ruin line: % below today's balance" value={ruinPct} step={1} min={1} max={95} width={90} onCommit={v => api.setSettings({ ruinPct: v }).then(reload)} />
            <div className="field">
              <label>Look ahead</label>
              <div className="seg">{presets.map(x => <button key={x.label} className={x.trades === horizon ? 'on' : ''} onClick={() => set('horizon')(x.trades)}>{x.label}</button>)}</div>
            </div>
            <NumField label="or trades" value={horizon} step={10} min={10} max={5000} width={80} onCommit={v => set('horizon')(Math.round(v))} />
          </div>
          <div className="note">
            {Math.abs(p.riskPct - rec.perTrade) > 0.005 && <button className="link" onClick={() => set('riskPct')(+rec.perTrade.toFixed(2))}>use the recommended {fPct(rec.perTrade, 2)}</button>}
            {rec.budget > rec.perTrade * 1.01 && Math.abs(p.riskPct - rec.budget) > 0.005 && <button className="link" onClick={() => set('riskPct')(+rec.budget.toFixed(2))} title="Trades held together that move together act like one bigger bet">try {fPct(rec.budget, 2)}: {N} trades open at once</button>}
            {' '}{horizon} trades{isNum(weeks) ? <> is about {span(weeks)} at your pace of {freq.perWeek.toFixed(1)} trades a week</> : null}.
          </div>
        </Card>

        <Card title="What the words mean">
          <div className="explain">
            <Diagram ruinPct={ruinPct} />
            <div className="defs">
              <div><b className="neg">Ruin line</b>: today's balance minus {ruinPct}%. The point you never want to reach. For a prop account, set it to the room left before the account's maximum loss.</div>
              <div><b className="mid">Drawdown</b>: how far the account has dropped from its highest point so far. Every account has them; what matters is how deep they get.</div>
              <div><b>Losing streak</b>: losses in a row. A full loss is −1R (the stop, commission included), which costs {fPct(p.riskPct, 2)} of the account each time.</div>
            </div>
          </div>
        </Card>

        <Card title="The short answer" sub={`${when} (${horizon} trades) at ${fPct(p.riskPct, 2)} per trade`}>
          {!res ? <Empty>Working it out…</Empty> : (
            <>
              <Tiles big>
                <Tile l="Chance of hitting your ruin line" v={<>{pc(res.ruin.p)}<Level p={res.ruin.p} /></>} d={`${inN(res.ruin.p)} · likely between ${rg(res.ruin.range)}`} />
                <Tile l="Typical worst drop from a peak" v={pc(res.maxDD.median.value)} d={`likely ${rg(res.maxDD.median.range)} · 1 time in 20: more than ${pc(res.maxDD.p95.value)}`} />
                <Tile l="Losing trades in a row to reach the ruin line" v={res.stopOuts} d={`your longest losing streak so far: ${maxLoss}`} />
              </Tiles>
              <div className="implic">
                At {fPct(p.riskPct, 2)} per trade, the chance that your account falls {ruinPct}% below today's balance {when} is about <b>{pc(res.ruin.p)}</b> ({inN(res.ruin.p)}) <Inference />.
                {' '}To get there you would need <b>{res.stopOuts}</b> full losses in a row; your longest losing streak so far is {maxLoss} <Certain />.
                {' '}Along the way, a typical stretch like this drops about <b>{pc(res.maxDD.median.value)}</b> from its highest point at some stage, and 1 in 20 drops more than <b>{pc(res.maxDD.p95.value)}</b> <Inference />.
                {' '}"Likely between" is wide because {rs.length} trades only show roughly how good your edge is; more trades narrow it.
                {rec.kPoint > 0 && p.riskPct > rec.kPoint && <> This is above full Kelly ({fPct(rec.kPoint, 1)}): risking more now adds drops without adding growth.</>}
                {!rec.confirmed && ' Your edge is not confirmed yet, so some of the edges your trades allow are zero or negative; that is why these chances are higher.'}
                {few && <span className="warn"> Fewer than {minN} trades: read these as rough illustrations, not estimates.</span>}
              </div>
              <div className="note" style={{ marginTop: 8 }}>The labels (Very low under 1%, Low under 5%, Moderate under 15%, High under 30%, then Very high) are a rule of thumb for reading the chance, not a test.</div>
            </>
          )}
        </Card>

        <Card title="What if I risk more or less?" sub={`same ruin line, ${when} · click a row to use that risk`}>
          {!table ? <Empty>Working it out…</Empty> : (
            <>
              <div className="scroll">
                <table className="rows-click">
                  <thead><tr><th>Risk per trade</th><th className="num">Chance of ruin</th><th className="num">Typical worst drop</th><th className="num">1 time in 20, more than</th><th className="num">Losses in a row to ruin</th></tr></thead>
                  <tbody>{table.map(x => { const tags = ladder.find(l => Math.abs(l.riskPct - x.riskPct) < 0.005)?.tags || []; return (
                    <tr key={x.riskPct} className={Math.abs(x.riskPct - p.riskPct) < 0.005 ? 'sel' : ''} onClick={() => set('riskPct')(x.riskPct)}>
                      <td style={{ whiteSpace: 'normal' }}>{fPct(x.riskPct, 2)}{tags.length ? <div className="muted" style={{ fontSize: 11 }}>{tags.join(' · ')}</div> : null}</td>
                      <td className="num">{pc(x.ruin.p)}<Level p={x.ruin.p} /> <span className="muted">{rg(x.ruin.range)}</span></td>
                      <td className="num">{pc(x.typicalDD.value)}</td>
                      <td className="num">{pc(x.badDD.value)}</td>
                      <td className="num">{x.stopOuts}</td>
                    </tr>
                  ); })}</tbody>
                </table>
              </div>
              <div className="implic">
                Risk per trade is the main lever: the chance of ruin climbs much faster than the risk itself, while the losing streak needed to get there shrinks <Inference />.
                {' '}Trades held at the same time that move together (for example several USD pairs) act like one bigger bet, which is what the full-budget row shows.
                {' '}The muted figures are the likely range of the chance; the drops have one too, shown in the short answer for your chosen risk.
              </div>
            </>
          )}
        </Card>

        <Card title="How deep can drops get?" sub={`drops from the highest point, ${when} at ${fPct(p.riskPct, 2)} per trade`}>
          {!res ? <Empty>Working it out…</Empty> : (
            <>
              <div className="scroll">
                <table>
                  <thead><tr><th>Drop</th><th className="num">Chance it happens</th><th className="num">Losses in a row that cause it</th><th className="num">Gain needed to get back</th><th className="num">Trades to get back</th></tr></thead>
                  <tbody>{res.rows.map(x => (
                    <tr key={x.level} className={x.level === ruinPct ? 'sel' : ''}>
                      <td>{x.level}%{x.level === ruinPct ? <span className="muted"> · same size as your ruin line</span> : null}</td>
                      <td className="num">{pc(x.fromHigh.p)} <span className="muted">{rg(x.fromHigh.range)}</span></td>
                      <td className="num">{x.stopOuts}</td>
                      <td className="num">+{x.gainToRecover.toFixed(1)}%</td>
                      <td className="num">{count(x.recoverDecisions)} <span className="muted">{count(x.recoverRange[0])}–{count(x.recoverRange[1])}</span></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div className="implic">
                Your own {plural(rs.length, 'trade')}, replayed in order at {fPct(p.riskPct, 2)}, had a worst drop of <b>{pc(res.historyMaxDD)}</b> <Certain />.
                {' '}A drop from the peak can happen while the account is still above today's balance, so these chances are higher than the chance of ruin.
                {' '}Deeper drops need much bigger gains to get back: −20% needs +25%, −50% needs +100% <Certain />. "Trades to get back" is at your average result; a real recovery can be quicker or much slower <Inference />.
              </div>
            </>
          )}
        </Card>

        <details className="card more" onToggle={e => setMore(e.currentTarget.open)}>
          <summary>More detail: the long run, charts and how this is worked out</summary>
          {res && more && (
            <div style={{ marginTop: 14 }}>
              <Tiles>
                <Tile l="Ruin ever, trading this way indefinitely" v={`≤ ${pc(res.ever.p)}`} d={`likely ${rg(res.ever.range)}`} />
                <Tile l="Edges your trades allow that shrink the account" v={pc(res.ever.shrinking)} d={`at ${fPct(p.riskPct, 2)}: with those, ruin is only a matter of time`} />
                <Tile l="Your deepest drawdown so far" v={fR(-maxDDofR(rs), 1)} d="in R, from the actual order of your trades" />
              </Tiles>
              <div className="subhead">Chance of ruin at each risk per trade</div>
              {riskCfg ? <ChartView config={riskCfg} height={250} /> : <Empty>Working it out…</Empty>}
              <div className="subhead">Chance of falling at least this far, {when}</div>
              {curveCfg && <ChartView config={curveCfg} height={250} />}
              <div className="note" style={{ marginTop: 10 }}>
                How it's worked out: your edge is only known roughly, so the page draws {res.edges} plausible versions of it from your trades (bootstrap resamples), then simulates {res.paths} runs of {horizon} trades with each, one trade at a time,
                every trade risking {fPct(p.riskPct, 2)} of the balance at that moment (so the account never reaches zero). A chance is the share of all runs; "likely between" is the middle 90% across the plausible edges,
                widened to include the chance itself when a rare event comes from the few weakest edges. "Ever" is Lundberg's upper bound for independent trades. Losses in a row and the gain to get back are plain arithmetic.
              </div>
            </div>
          )}
        </details>
      </div>
    </>
  );
}

// An example account line: today's balance, the highest point, a drawdown from it, and the ruin line below today.
function Diagram({ ruinPct }) {
  const pts = '20,70 45,62 70,66 95,50 120,44 150,30 170,45 190,58 210,72 230,86 255,70 280,62 305,50 340,40';
  return (
    <svg className="diagram" viewBox="0 0 360 150" role="img" aria-label="Example account line with its highest point, a drawdown and the ruin line">
      <line x1="20" y1="70" x2="345" y2="70" stroke="var(--muted)" strokeDasharray="3 3" strokeWidth="1" />
      <text x="24" y="82" fontSize="9" fill="var(--muted)" fontFamily="var(--mono)">today's balance</text>
      <line x1="20" y1="122" x2="345" y2="122" stroke="var(--neg)" strokeWidth="1.5" />
      <text x="24" y="136" fontSize="9" fill="var(--neg)" fontFamily="var(--mono)">ruin line: {ruinPct}% below today</text>
      <polyline points={pts} fill="none" stroke="var(--text)" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="150" cy="30" r="3.5" fill="var(--gold)" />
      <text x="116" y="20" fontSize="9" fill="var(--gold)" fontFamily="var(--mono)">highest point</text>
      <line x1="150" y1="30" x2="236" y2="30" stroke="var(--gold)" strokeDasharray="2 3" strokeWidth="1" />
      <line x1="236" y1="31" x2="236" y2="84" stroke="var(--gold)" strokeWidth="1.5" />
      <path d="M232,36 L236,30 L240,36 M232,79 L236,85 L240,79" fill="none" stroke="var(--gold)" strokeWidth="1.5" />
      <text x="231" y="42" fontSize="9" fill="var(--gold)" fontFamily="var(--mono)" textAnchor="end">drawdown</text>
    </svg>
  );
}
