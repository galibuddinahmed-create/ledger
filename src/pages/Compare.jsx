import React, { useMemo, useState } from 'react';
import { compareBy, headToHead } from '../../shared/compare.js';
import { sessionTimes, SESSION_HELP } from '../../shared/sessions.js';
import { fR, fPct, fNum, fRange, cls, plural, isNum } from '../lib.js';
import { Card, PageHead, Empty, Slices, ChartView, useColors, Certain, Inference, axis, legend, VerdictBadge, DetailsCard } from '../components/ui.jsx';

const TABS = [['session', 'Sessions'], ['time', 'Time of day'], ['day', 'Day of week']];
const STEPS = [['hour2', '2-hour blocks'], ['hour', 'Hourly']];
const REST = { better: ['better than the rest', 'pos'], worse: ['worse than the rest', 'neg'], same: ['same as the rest', 'muted'] };
const WHAT = { session: 'session', hour2: 'time block', hour: 'hour', day: 'day' };

const fPF = v => (v === Infinity ? '∞' : fNum(v));
const range = (lo, hi, f) => (isNum(lo) && isNum(hi) ? `${f(lo)}…${f(hi)}` : '');

export default function Compare({ m }) {
  const c = useColors();
  const minN = m.settings.minSample;
  const [tab, setTab] = useState('session');
  const [step, setStep] = useState('hour2');
  const [pick, setPick] = useState({});   // head-to-head groups chosen per grouping
  const by = tab === 'time' ? step : tab;
  const cmp = useMemo(() => compareBy(m.decisions, by, { minN }), [m.decisions, by, minN]);
  const used = useMemo(() => cmp.rows.filter(r => r.n > 0), [cmp]);

  // head to head: the two biggest groups unless others were chosen (and still have trades)
  const biggest = [...used].sort((x, y) => y.n - x.n);
  const has = k => used.some(r => r.key === k);
  const aKey = has(pick[by]?.[0]) ? pick[by][0] : biggest[0]?.key;
  const bKey = has(pick[by]?.[1]) ? pick[by][1] : biggest.find(r => r.key !== aKey)?.key;
  const A = used.find(r => r.key === aKey), B = used.find(r => r.key === bKey);
  const h2h = useMemo(() => (A && B ? headToHead(m.decisions, by, A.key, B.key, { minN }) : null), [m.decisions, by, A?.key, B?.key, minN]); // eslint-disable-line react-hooks/exhaustive-deps -- only the two keys matter
  const choose = (i, k) => setPick(p => { const cur = [aKey, bKey]; cur[i] = k; return { ...p, [by]: cur }; });

  const netCfg = useMemo(() => netConfig(used, c), [used, c]);
  const curveCfg = useMemo(() => (A && B ? curvesConfig(A, B, c) : null), [A, B, c]);

  if (m.decisions.length < 2) {
    return (
      <>
        <PageHead title="Compare sessions & times" right={<VerdictBadge cls="muted" label="Insufficient data" tag="certain" />} />
        <Card><Empty>Compare needs closed trades with R.</Empty></Card>
      </>
    );
  }

  const ready = used.filter(r => r.enough);
  const comparable = cmp.rows.filter(r => r.enough && r.vsRest);
  const flagged = comparable.filter(r => r.vsRest !== 'same');
  const bestExp = [...ready].sort((x, y) => y.exp - x.exp)[0];
  const mostTraded = biggest[0];
  const bestNet = [...used].sort((x, y) => y.netR - x.netR)[0];
  const topBadge = !comparable.length
    ? { cls: 'muted', label: `Need ${minN}+ per group` }
    : flagged.length
      ? { cls: 'mid', label: `${plural(flagged.length, 'difference')} found` }
      : { cls: 'pos', label: `Consistent across ${ready.length}` };

  return (
    <>
      <PageHead title="Compare sessions & times" right={<VerdictBadge cls={topBadge.cls} label={topBadge.label} tag="certain" />}>
        Results side by side by session, time of day, or day of week, counted by decision and following the global filter.
      </PageHead>

      <div className="stack">
        <div className="card toolbar-card">
          <div className="controls" style={{ alignItems: 'center' }}>
            <div className="seg">{TABS.map(([v, l]) => <button key={v} className={tab === v ? 'on' : ''} onClick={() => setTab(v)}>{l}</button>)}</div>
            {tab === 'time' && <div className="seg sm">{STEPS.map(([v, l]) => <button key={v} className={step === v ? 'on' : ''} onClick={() => setStep(v)}>{l}</button>)}</div>}
            <span className="note">{plural(cmp.total, 'decision')} · greyed below {minN}</span>
          </div>
          <div className="note" style={{ maxWidth: 460 }}><ClockNote by={by} /></div>
        </div>

        <div className="hero-kpis cols-4">
          <div className="kpi kpi-accent">
            <div className="l">Strongest expectancy</div>
            <div className={'v ' + (bestExp ? cls(bestExp.exp) : 'muted')}>{bestExp ? bestExp.label : `None ≥ ${minN}`}</div>
            <div className="d">{bestExp ? `${fR(bestExp.exp)} (n=${bestExp.n})` : `greyed until ${minN} decisions`}</div>
          </div>
          <div className="kpi">
            <div className="l">Most traded</div>
            <div className="v">{mostTraded ? mostTraded.label : '—'}</div>
            <div className="d">{mostTraded ? `${mostTraded.n} decisions (${fPct(mostTraded.share, 0)})` : ''}</div>
          </div>
          <div className="kpi">
            <div className="l">Highest net R</div>
            <div className={'v ' + (bestNet ? cls(bestNet.netR) : '')}>{bestNet ? fR(bestNet.netR, 1) : '—'}</div>
            <div className="d">{bestNet ? `${bestNet.label} · n=${bestNet.n}` : ''}</div>
          </div>
          <div className="kpi">
            <div className="l">Ready {WHAT[by]}s</div>
            <div className="v">{ready.length} of {used.length}</div>
            <div className="d">{flagged.length ? `${flagged.length} differ from the rest` : `at min sample ${minN}`}</div>
          </div>
        </div>

        <Card title="Breakdown table" sub={`${plural(used.length, WHAT[by])} active`}>
          <div className="scroll">
            <table className="cmp">
              <thead><tr>
                <th>{tab === 'session' ? 'Session' : tab === 'day' ? 'Day' : 'Time'}</th><th className="num">Decisions</th><th className="num">Win rate</th>
                <th className="num">Expectancy · 95% range</th><th className="num">Profit factor</th><th className="num">Net R</th>
                <th className="num">Avg win / loss</th><th className="num">Max DD</th><th>Against the rest</th>
              </tr></thead>
              <tbody>
                {cmp.rows.map(r => (
                  <tr key={r.key} className={r.enough ? '' : 'insuff'}>
                    <td title={tab === 'session' ? SESSION_HELP[r.key] : undefined}>{r.label}</td>
                    {r.n === 0 ? <td colSpan={8} className="muted">no trades</td> : (
                      <>
                        <td className="num">{r.n} <span className="muted">{fPct(r.share, 0)}</span></td>
                        <td className="num">{fPct(r.winRate, 0)} <span className="muted">{range(r.winLo, r.winHi, v => v.toFixed(0))}</span></td>
                        <td className={'num ' + cls(r.exp)}>{fR(r.exp)} <span className="muted">{range(r.expLo, r.expHi, v => fR(v, 1))}</span></td>
                        <td className="num">{fPF(r.pf)}</td>
                        <td className={'num ' + cls(r.netR)}>{fR(r.netR, 1)}</td>
                        <td className="num">{fR(r.avgWin, 1)} / {fR(isNum(r.avgLoss) ? -r.avgLoss : NaN, 1)}</td>
                        <td className="num">{fR(r.maxDD ? -r.maxDD : 0, 1)}</td>
                        <td>{!r.enough ? <span className="muted">not enough data</span> : r.vsRest ? <span className={REST[r.vsRest][1]}>{REST[r.vsRest][0]}</span> : <span className="muted">—</span>}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="two">
          <Card title="Net result" sub={`R per ${WHAT[by]}`}>{used.length ? <ChartView config={netCfg} height={250} /> : <Empty>—</Empty>}</Card>
          <Card title="Expectancy" sub="per decision, 95% range">
            <Slices rows={used.map(r => ({ key: r.key, label: r.label, n: r.n, exp: r.exp, lo: r.expLo, hi: r.expHi }))} minN={minN} label={r => r.label} />
          </Card>
        </div>

        <Card title="Head to head" sub="pick any two">
          {used.length < 2 ? <Empty>Only one {WHAT[by]} has trades in the current filter.</Empty> : (
            <div className="two">
              <div>
                <div className="controls" style={{ marginBottom: 12, alignItems: 'center' }}>
                  <GroupSelect rows={used} value={aKey} onChange={k => choose(0, k)} dot="var(--gold)" />
                  <span className="muted">vs</span>
                  <GroupSelect rows={used} value={bKey} onChange={k => choose(1, k)} dot="var(--blue)" />
                </div>
                <table className="h2h">
                  <thead><tr><th /><th className="num"><Dot c="var(--gold)" />{A.label}</th><th className="num"><Dot c="var(--blue)" />{B.label}</th></tr></thead>
                  <tbody>
                    <Row l="Decisions" a={A.n} b={B.n} />
                    <Row l="Win rate" a={<>{fPct(A.winRate, 0)} <span className="muted">{range(A.winLo, A.winHi, v => v.toFixed(0))}</span></>} b={<>{fPct(B.winRate, 0)} <span className="muted">{range(B.winLo, B.winHi, v => v.toFixed(0))}</span></>} />
                    <Row l="Expectancy" a={<span className={cls(A.exp)}>{fR(A.exp)}</span>} b={<span className={cls(B.exp)}>{fR(B.exp)}</span>} />
                    <Row l="95% range" a={<span className="muted">{fRange(A.expLo, A.expHi)}</span>} b={<span className="muted">{fRange(B.expLo, B.expHi)}</span>} />
                    <Row l="Profit factor" a={fPF(A.pf)} b={fPF(B.pf)} />
                    <Row l="Net R" a={<span className={cls(A.netR)}>{fR(A.netR, 1)}</span>} b={<span className={cls(B.netR)}>{fR(B.netR, 1)}</span>} />
                    <Row l="Average win / loss" a={`${fR(A.avgWin, 1)} / ${fR(isNum(A.avgLoss) ? -A.avgLoss : NaN, 1)}`} b={`${fR(B.avgWin, 1)} / ${fR(isNum(B.avgLoss) ? -B.avgLoss : NaN, 1)}`} />
                    <Row l="Max drawdown" a={fR(A.maxDD ? -A.maxDD : 0, 1)} b={fR(B.maxDD ? -B.maxDD : 0, 1)} />
                    <Row l="Longest losing streak" a={A.lossStreak} b={B.lossStreak} />
                  </tbody>
                </table>
                <div className="implic"><Verdict h={h2h} A={A} B={B} minN={minN} /></div>
              </div>
              <div>
                <div className="subhead">Equity curve of each, decision by decision</div>
                <ChartView config={curveCfg} height={290} />
              </div>
            </div>
          )}
        </Card>

        <DetailsCard
          title="What this says"
          preview={`${flagged.length ? `${flagged.length} differ` : 'No clear gaps'} · ${mostTraded ? `top: ${mostTraded.label}` : ''}`}
        >
          <Explain cmp={cmp} used={used} by={by} minN={minN} />
        </DetailsCard>
      </div>
    </>
  );
}

function ClockNote({ by }) {
  if (by !== 'session') return <>{by === 'day' ? 'Days' : 'Hours'} on your computer's clock by open time.</>;
  const t = sessionTimes();
  return <>Today on your clock: {t.map((x, i) => <React.Fragment key={x.id}>{i ? ' · ' : ''}<span title={SESSION_HELP[x.id]}>{x.label} {x.from}–{x.to}</span></React.Fragment>)}.</>;
}

const Dot = ({ c }) => <span className="key-dot" style={{ background: c }} />;
const Row = ({ l, a, b }) => <tr><td className="muted">{l}</td><td className="num">{a}</td><td className="num">{b}</td></tr>;

function GroupSelect({ rows, value, onChange, dot }) {
  return (
    <span className="gsel"><Dot c={dot} />
      <select className="input" style={{ width: 'auto' }} value={value} onChange={e => onChange(e.target.value)}>
        {rows.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select>
    </span>
  );
}

function Verdict({ h, A, B, minN }) {
  if (!h) return null;
  const diff = <>Difference in expectancy, {A.label} − {B.label}: <b className={cls(h.diff)}>{fR(h.diff)}</b> per decision (95% range {fRange(h.lo, h.hi)}).</>;
  const read = h.verdict === 'insufficient' ? <>Not enough data to call it: each side needs {minN} decisions ({A.label} has {A.n}, {B.label} has {B.n}).</>
    : h.verdict === 'unclear' ? <>The range includes zero, so this sample can't tell them apart yet <Certain />.</>
      : <>{h.verdict === 'a' ? A.label : B.label} is better: the whole range is on its side <Certain />.</>;
  return <>{diff} {read} Picking the best and worst after looking makes a gap look bigger than it is; the <i>Against the rest</i> column above allows for that.</>;
}

function Explain({ cmp, used, by, minN }) {
  const what = WHAT[by], top = [...used].sort((x, y) => y.n - x.n)[0];
  const comparable = cmp.rows.filter(r => r.enough && r.vsRest);
  const flagged = comparable.filter(r => r.vsRest !== 'same');
  const small = used.filter(r => !r.enough).length;
  const items = [];
  items.push(<><b>Sample.</b> {plural(cmp.total, 'decision')} in the current filter, across {plural(used.length, what)}.
    {small ? <> {small === used.length ? 'Every one' : plural(small, what)} {small === 1 ? 'has' : 'have'} fewer than {minN} decisions and {small === 1 ? 'is' : 'are'} greyed: read the ranges, not the single numbers.</> : null} <Certain /></>);
  if (top) items.push(<><b>Where you trade.</b> Most decisions fall in {top.label} ({fPct(top.share, 0)}, {top.n} of {cmp.total}) <Certain />.</>);
  if (used.length < 2) items.push(<><b>Differences.</b> Only one {what} has trades in the current filter, so there is nothing to compare it with <Certain />.</>);
  else if (!comparable.length) items.push(<><b>Differences.</b> No {what} has {minN} decisions yet, so none can be called better or worse than the rest <Certain />.</>);
  else if (flagged.length) items.push(<><b>Differences.</b> {flagged.map((r, i) => <React.Fragment key={r.key}>{i ? (i === flagged.length - 1 ? ' and ' : ', ') : ''}{r.label} ({REST[r.vsRest][0]})</React.Fragment>)}, after allowing for {plural(cmp.tested, what)} compared at once <Certain />. Treat as a lead to inspect in the trades themselves <Inference />.</>);
  else if (comparable.length === 1) items.push(<><b>Differences.</b> {comparable[0].label} does not differ from the rest <Certain />.</>);
  else items.push(<><b>Differences.</b> None of the {plural(comparable.length, what)} with enough trades differs from the rest after multiple-comparison adjustment <Certain />. With {plural(cmp.tested, what)} tested, chance alone makes about {cmp.expectedChance.toFixed(1)} look different.</>);
  return <ul className="explain">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

function netConfig(rows, c) {
  return {
    type: 'bar',
    data: { labels: rows.map(r => (r.label.length > 9 && r.label.includes(' ') ? [r.label.slice(0, r.label.indexOf(' ')), r.label.slice(r.label.indexOf(' ') + 1)] : r.label)), datasets: [{ data: rows.map(r => +r.netR.toFixed(2)), backgroundColor: rows.map(r => (r.netR >= 0 ? c.pos : c.neg)), borderRadius: 4, maxBarThickness: 56 }] },
    options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${fR(ctx.parsed.y, 1)} from ${plural(rows[ctx.dataIndex].n, 'decision')}` } } },
      scales: { x: axis(c, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true } }), y: axis(c, { title: 'Net R' }) } },
  };
}

function curvesConfig(A, B, c) {
  const len = Math.max(A.curve.length, B.curve.length);
  const pad = cur => Array.from({ length: len }, (_, i) => (i < cur.length ? +cur[i].toFixed(2) : null));
  const line = (r, col) => ({ label: r.label, data: pad(r.curve), borderColor: col, backgroundColor: col, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.15 });
  return {
    type: 'line',
    data: { labels: Array.from({ length: len }, (_, i) => i + 1), datasets: [line(A, c.gold), line(B, c.blue)] },
    options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { title: items => `Decision ${items[0].label} of each`, label: ctx => `${ctx.dataset.label}: ${fR(ctx.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Decisions in the group' }), y: axis(c, { title: 'Cumulative R' }) } },
  };
}
