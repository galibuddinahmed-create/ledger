import React, { useMemo, useState } from 'react';
import { compareBy, headToHead, dayHourMatrix } from '../../shared/compare.js';
import { fR, fPct, fNum, fRange, cls, plural, isNum } from '../lib.js';
import { Card, PageHead, Empty, Slices, ChartView, useColors, Certain, axis, legend, VerdictBadge, VerdictBanner } from '../components/ui.jsx';

const TABS = [
  ['hour2', '2-hour blocks'],
  ['hour', 'Hourly'],
  ['day', 'Day of week'],
  ['heatmap', 'Day × Time heatmap'],
];
const REST = {
  better: ['Above average', 'pos'],
  worse: ['Below average', 'neg'],
  same: ['Normal', 'muted'],
};
const WHAT = { hour2: 'time block', hour: 'hour', day: 'day' };

const fPF = v => (v === Infinity ? '∞' : fNum(v));
const range = (lo, hi, f) => (isNum(lo) && isNum(hi) ? `${f(lo)}…${f(hi)}` : '');

export default function Compare({ m }) {
  const c = useColors();
  const minN = m.settings.minSample;
  const [tab, setTab] = useState('hour2');
  const [pick, setPick] = useState({});   // head-to-head groups chosen per grouping

  const by = tab === 'heatmap' ? 'hour2' : tab;
  const cmp = useMemo(() => compareBy(m.decisions, by, { minN }), [m.decisions, by, minN]);
  const used = useMemo(() => cmp.rows.filter(r => r.n > 0), [cmp]);
  const matrix = useMemo(() => dayHourMatrix(m.decisions), [m.decisions]);

  // Head to head: the two busiest windows unless others were picked.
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
        <PageHead title="Best times & days" right={<VerdictBadge cls="muted" label="Not enough data" tag="certain" />} />
        <Card><Empty>Needs closed trades with R.</Empty></Card>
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
    ? { cls: 'muted', label: `Need ${minN}+ per window` }
    : flagged.length
      ? { cls: 'mid', label: `${plural(flagged.length, 'standout')} found` }
      : { cls: 'pos', label: `Steady across ${ready.length}` };

  return (
    <>
      <PageHead title="Best times & days" right={<VerdictBadge cls={topBadge.cls} label={topBadge.label} tag="certain" />}>
        See when your trading works best on your local clock — by 2-hour block, hour, or day of week.
      </PageHead>

      <div className="stack">
        <VerdictBanner
          tone={flagged.length ? 'mid' : comparable.length ? 'pos' : 'muted'}
          title={flagged.length
            ? `${flagged.map(r => r.label).join(', ')} stand${flagged.length === 1 ? 's' : ''} out from the rest`
            : comparable.length
              ? `Your results look steady across your ${WHAT[by]}s`
              : `Still building sample size (need ${minN}+ trades per ${WHAT[by]})`}
          tag={flagged.length ? 'inference' : 'certain'}
        >
          {flagged.length ? (
            <>After adjusting for checking {plural(cmp.tested, WHAT[by])} at once, <b>{flagged.map(r => `${r.label} (${REST[r.vsRest][0].toLowerCase()})`).join(', ')}</b> clearly differs from your other trades. Review those trades before cutting hours.</>
          ) : comparable.length ? (
            <>Most of your trades happen in <b>{mostTraded?.label}</b> ({fPct(mostTraded?.share, 0)}). Small ups and downs between {WHAT[by]}s look like normal luck rather than a clear edge difference.</>
          ) : (
            <>You have {plural(cmp.total, 'decision')} across {plural(used.length, WHAT[by])}. Windows with fewer than {minN} trades are dimmed so random streaks don't mislead you.</>
          )}
        </VerdictBanner>

        <div className="card toolbar-card">
          <div className="tab-bar">
            {TABS.map(([v, l]) => <button key={v} className={'tab-btn' + (tab === v ? ' on' : '')} onClick={() => setTab(v)}>{l}</button>)}
          </div>
          <span className="note">Your local clock (by trade open time) · {plural(cmp.total, 'decision')} · dimmed below {minN}</span>
        </div>

        <div className="hero-kpis cols-4">
          <div className="kpi kpi-accent">
            <div className="l">Strongest window</div>
            <div className={'v ' + (bestExp ? cls(bestExp.exp) : 'muted')}>{bestExp ? bestExp.label : `None ≥ ${minN}`}</div>
            <div className="d">{bestExp ? `avg ${fR(bestExp.exp)}/trade · ${bestExp.n} trades` : `needs ${minN}+ trades`}</div>
          </div>
          <div className="kpi">
            <div className="l">Most active window</div>
            <div className="v">{mostTraded ? mostTraded.label : '—'}</div>
            <div className="d">{mostTraded ? `${mostTraded.n} trades (${fPct(mostTraded.share, 0)} of all)` : ''}</div>
          </div>
          <div className="kpi">
            <div className="l">Most total R</div>
            <div className={'v ' + (bestNet ? cls(bestNet.netR) : '')}>{bestNet ? fR(bestNet.netR, 1) : '—'}</div>
            <div className="d">{bestNet ? `${bestNet.label} · ${bestNet.n} trades` : ''}</div>
          </div>
          <div className="kpi">
            <div className="l">Ready to judge</div>
            <div className="v">{ready.length} of {used.length}</div>
            <div className="d">{flagged.length ? `${flagged.length} stand out` : `at ${minN}+ trades each`}</div>
          </div>
        </div>

        {tab === 'heatmap' ? (
          <DayHourHeatmap matrix={matrix} />
        ) : (
          <>
            <Card title="Breakdown by window" sub={`${plural(used.length, WHAT[by])} active`}>
              <div className="scroll">
                <table className="cmp">
                  <thead>
                    <tr>
                      <th>{tab === 'day' ? 'Day' : 'Local time'}</th>
                      <th className="num">Trades</th>
                      <th className="num">Win rate</th>
                      <th className="num">Avg / trade</th>
                      <th className="num">Profit factor</th>
                      <th className="num">Total R</th>
                      <th className="num">Avg win / loss</th>
                      <th className="num">Worst dip</th>
                      <th>Standing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cmp.rows.map(r => (
                      <tr key={r.key} className={r.enough ? '' : 'insuff'}>
                        <td><b>{r.label}</b></td>
                        {r.n === 0 ? <td colSpan={8} className="muted">no trades</td> : (
                          <>
                            <td className="num">{r.n} <span className="muted">{fPct(r.share, 0)}</span></td>
                            <td className="num">{fPct(r.winRate, 0)} <span className="muted">{range(r.winLo, r.winHi, v => v.toFixed(0))}</span></td>
                            <td className={'num ' + cls(r.exp)}><b>{fR(r.exp)}</b> <span className="muted">{range(r.expLo, r.expHi, v => fR(v, 1))}</span></td>
                            <td className="num">{fPF(r.pf)}</td>
                            <td className={'num ' + cls(r.netR)}>{fR(r.netR, 1)}</td>
                            <td className="num">{fR(r.avgWin, 1)} / {fR(isNum(r.avgLoss) ? -r.avgLoss : NaN, 1)}</td>
                            <td className="num">{fR(r.maxDD ? -r.maxDD : 0, 1)}</td>
                            <td>
                              {!r.enough
                                ? <span className="pill muted">Too few</span>
                                : r.vsRest ? <span className={'pill ' + REST[r.vsRest][1]}>{REST[r.vsRest][0]}</span> : <span className="muted">—</span>}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <div className="two">
              <Card title="Total R earned" sub={`per ${WHAT[by]}`}>{used.length ? <ChartView config={netCfg} height={250} /> : <Empty>—</Empty>}</Card>
              <Card title="Average R per trade" sub="bar = likely 95% range · tick = average">
                <Slices rows={used.map(r => ({ key: r.key, label: r.label, n: r.n, exp: r.exp, lo: r.expLo, hi: r.expHi }))} minN={minN} label={r => r.label} />
              </Card>
            </div>

            <Card title="Compare any two head to head" sub="overlay their results">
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
                        <Row l="Trades" a={A.n} b={B.n} />
                        <Row l="Win rate" a={<>{fPct(A.winRate, 0)} <span className="muted">{range(A.winLo, A.winHi, v => v.toFixed(0))}</span></>} b={<>{fPct(B.winRate, 0)} <span className="muted">{range(B.winLo, B.winHi, v => v.toFixed(0))}</span></>} />
                        <Row l="Avg per trade" a={<span className={cls(A.exp)}><b>{fR(A.exp)}</b></span>} b={<span className={cls(B.exp)}><b>{fR(B.exp)}</b></span>} />
                        <Row l="Likely range" a={<span className="muted">{fRange(A.expLo, A.expHi)}</span>} b={<span className="muted">{fRange(B.expLo, B.expHi)}</span>} />
                        <Row l="Profit factor" a={fPF(A.pf)} b={fPF(B.pf)} />
                        <Row l="Total R" a={<span className={cls(A.netR)}>{fR(A.netR, 1)}</span>} b={<span className={cls(B.netR)}>{fR(B.netR, 1)}</span>} />
                        <Row l="Avg win / loss" a={`${fR(A.avgWin, 1)} / ${fR(isNum(A.avgLoss) ? -A.avgLoss : NaN, 1)}`} b={`${fR(B.avgWin, 1)} / ${fR(isNum(B.avgLoss) ? -B.avgLoss : NaN, 1)}`} />
                        <Row l="Worst dip" a={fR(A.maxDD ? -A.maxDD : 0, 1)} b={fR(B.maxDD ? -B.maxDD : 0, 1)} />
                        <Row l="Worst losing streak" a={A.lossStreak} b={B.lossStreak} />
                      </tbody>
                    </table>
                    <div className="implic"><Verdict h={h2h} A={A} B={B} minN={minN} /></div>
                  </div>
                  <div>
                    <div className="subhead">Equity curve of each, trade by trade</div>
                    <ChartView config={curveCfg} height={290} />
                  </div>
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}

function DayHourHeatmap({ matrix }) {
  const { days, blocks, cells, maxAbsExp } = matrix;
  if (!blocks.length) return <Card><Empty>No trades to map yet.</Empty></Card>;
  const cellBg = cell => {
    if (!cell || !cell.n) return { background: 'transparent' };
    const strength = Math.round(10 + 42 * Math.min(1, Math.abs(cell.exp) / maxAbsExp));
    return { background: `color-mix(in srgb, ${cell.exp >= 0 ? 'var(--pos)' : 'var(--neg)'} ${strength}%, transparent)` };
  };
  return (
    <Card title="Day × Time heatmap" sub="green = positive avg R · red = negative avg R · dimmed under 5 trades">
      <div className="scroll">
        <table className="hm-table">
          <thead>
            <tr>
              <th>Day</th>
              {blocks.map(b => <th key={b}>{b}</th>)}
            </tr>
          </thead>
          <tbody>
            {days.map(day => (
              <tr key={day}>
                <td>{day}</td>
                {blocks.map(block => {
                  const cell = cells[`${day}|${block}`];
                  if (!cell) return <td key={block} className="muted">—</td>;
                  return (
                    <td key={block}>
                      <div
                        className={'hm-cell' + (cell.n < 5 ? ' dim' : '')}
                        style={{ ...cellBg(cell), padding: '6px 4px' }}
                        title={`${day} ${block}: ${plural(cell.n, 'trade')} · avg ${fR(cell.exp)} · total ${fR(cell.netR, 1)} · ${fPct(cell.winRate, 0)} wins`}
                      >
                        <div className={'hm-r ' + cls(cell.exp)}>{fR(cell.exp, 2)}</div>
                        <div className="hm-n">{cell.n} tr</div>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="note" style={{ marginTop: 10 }}>
        Hover any box for full details (trades, win rate, average R, and total R). Dimmed boxes have fewer than 5 trades, so treat them as too small to judge.
      </div>
    </Card>
  );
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
  const diff = <>Gap between {A.label} and {B.label}: <b className={cls(h.diff)}>{fR(h.diff)}</b> per trade (likely range {fRange(h.lo, h.hi)}).</>;
  const read = h.verdict === 'insufficient' ? <>Need at least {minN} trades in each window to be sure ({A.label} has {A.n}, {B.label} has {B.n}).</>
    : h.verdict === 'unclear' ? <>The range crosses zero, so this difference could still be normal luck <Certain />.</>
      : <><b>{h.verdict === 'a' ? A.label : B.label}</b> is clearly ahead on this sample <Certain />.</>;
  return <>{diff} {read}</>;
}

function netConfig(rows, c) {
  return {
    type: 'bar',
    data: {
      labels: rows.map(r => r.label),
      datasets: [{ data: rows.map(r => +r.netR.toFixed(2)), backgroundColor: rows.map(r => (r.netR >= 0 ? c.pos : c.neg)), borderRadius: 4, maxBarThickness: 56 }],
    },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${fR(ctx.parsed.y, 1)} from ${plural(rows[ctx.dataIndex].n, 'trade')}` } } },
      scales: { x: axis(c, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true } }), y: axis(c, { title: 'Total R' }) },
    },
  };
}

function curvesConfig(A, B, c) {
  const len = Math.max(A.curve.length, B.curve.length);
  const pad = cur => Array.from({ length: len }, (_, i) => (i < cur.length ? +cur[i].toFixed(2) : null));
  const line = (r, col) => ({ label: r.label, data: pad(r.curve), borderColor: col, backgroundColor: col, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.15 });
  return {
    type: 'line',
    data: { labels: Array.from({ length: len }, (_, i) => i + 1), datasets: [line(A, c.gold), line(B, c.blue)] },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { title: items => `Trade ${items[0].label} of each`, label: ctx => `${ctx.dataset.label}: ${fR(ctx.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Trades in window' }), y: axis(c, { title: 'Cumulative R' }) },
    },
  };
}
