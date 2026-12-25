import React, { useEffect, useMemo, useState } from 'react';
import { tradeFrequency } from '../../shared/growth.js';
import { maxDDofR, streaks } from '../../shared/stats.js';
import { riskOfRuin, ruinByRisk, riskTable, defaultHorizon, horizonPresets } from '../../shared/ruin.js';
import { fR, fPct, isNum, plural, api } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, Certain, VerdictBadge, VerdictBanner, DetailsCard } from '../components/ui.jsx';

// Chances in %: tiny and near-certain values keep their meaning instead of rounding to 0 or 100.
const num = v => (!isNum(v) ? '—' : v > 0 && v < 0.1 ? '<0.1' : v < 100 && v > 99.9 ? '>99.9' : v.toFixed(v < 10 ? 1 : 0));
const pc = v => (isNum(v) ? num(v) + '%' : '—');
const rg = a => (a && isNum(a[0]) && isNum(a[1]) ? `${num(a[0])}–${num(a[1])}%` : '—');
const span = w => (!isFinite(w) ? '' : w < 8 ? `${w.toFixed(1)} weeks` : w < 104 ? `${(w * 12 / 52).toFixed(1)} months` : `${(w / 52).toFixed(1)} years`);
const count = v => (isFinite(v) ? Math.round(v).toLocaleString('en-US') : 'never');

// Natural frequency ("about 3 in 100") — much easier to picture than a raw decimal %.
const inN = p => (!isNum(p) ? '' : p >= 99 ? 'almost certain' : p >= 1 ? `about ${Math.round(p)} in 100` : p >= 0.1 ? `about ${Math.round(p * 10)} in 1,000` : 'less than 1 in 1,000');

// Plain-English safety tiers for ruin odds.
const LEVELS = [
  [1, 'Very safe', 'pos'],
  [5, 'Safe', 'pos'],
  [15, 'Moderate risk', 'mid'],
  [30, 'High risk', 'neg'],
  [Infinity, 'Danger', 'neg'],
];
const level = p => LEVELS.find(([t]) => p < t);
const likelihood = p => (p >= 75 ? 'Very likely' : p >= 45 ? 'Likely' : p >= 15 ? 'Possible' : p >= 5 ? 'Unlikely' : p >= 1 ? 'Rare' : 'Almost never');
const barTone = p => (p >= 50 ? 'neg' : p >= 15 ? 'mid' : 'pos');

// Run simulations just after paint so controls feel snappy.
function useLater(fn, deps) {
  const [out, setOut] = useState(null);
  useEffect(() => { const id = setTimeout(() => setOut(fn()), 20); return () => clearTimeout(id); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return out;
}

export default function Ruin({ m, reload }) {
  const c = useColors();
  const rs = m.rs, rec = m.rec, minN = m.settings.minSample, ruinPct = m.settings.ruinPct, N = m.settings.N;
  const until = m.filter?.to ? new Date(m.filter.to + 'T23:59:59.999').getTime() : null;
  const freq = useMemo(() => tradeFrequency(m.decisions, { until }), [m.decisions, until]);
  const presets = useMemo(() => horizonPresets(freq.perWeek), [freq.perWeek]);
  const [p, setP] = useState({ riskPct: +rec.perTrade.toFixed(2), horizon: null });
  useEffect(() => { setP(x => ({ ...x, riskPct: +rec.perTrade.toFixed(2) })); }, [rec.perTrade]);

  const horizon = p.horizon ?? defaultHorizon(freq.perWeek);
  const weeks = freq.perWeek > 0 ? horizon / freq.perWeek : NaN;
  const preset = presets.find(x => x.trades === horizon);
  const when = preset && freq.perWeek > 0 ? `in the next ${preset.label === '1 year' ? 'year' : preset.label}` : `in the next ${horizon} trades`;
  const maxLoss = useMemo(() => streaks(rs).maxLoss, [rs]);

  const res = useLater(() => riskOfRuin(rs, { riskPct: p.riskPct, ruinPct, horizon }), [rs, p.riskPct, ruinPct, horizon]);

  const ladder = useMemo(() => {
    const named = [
      [p.riskPct, 'your choice'],
      [rec.perTrade, rec.confirmed ? 'recommended' : 'test size'],
      ...(rec.budget > rec.perTrade * 1.01 ? [[rec.budget, `all ${N} open at once`]] : []),
      ...(rec.kPoint > 0 && rec.kPoint <= 50 ? [[rec.kPoint, 'full Kelly (too risky)']] : []),
    ];
    const rows = [];
    for (const [v, tag] of [...named, ...[0.25, 0.5, 1, 2, 3].map(v => [v, ''])]) {
      const x = tag === 'your choice' ? v : +v.toFixed(2), same = rows.find(r => Math.abs(r.riskPct - x) < 0.005);
      if (same) { if (tag && !same.tags.includes(tag)) same.tags.push(tag); } else rows.push({ riskPct: x, tags: tag ? [tag] : [] });
    }
    return rows.sort((a, b) => a.riskPct - b.riskPct);
  }, [p.riskPct, rec, N]);

  const table = useLater(() => (res ? riskTable(rs, { risks: ladder.map(x => x.riskPct), ruinPct, horizon, chosen: res }) : null), [res, ladder, rs, ruinPct, horizon]);

  const maxChartRisk = Math.min(10, Math.max(3, Math.ceil(Math.max(p.riskPct * 2, rec.budget * 1.5, rec.kPoint > 0 ? Math.min(rec.kPoint * 1.2, 8) : 3))));
  const risks = useMemo(() => {
    const lo = 0.1;
    return Array.from({ length: 28 }, (_, i) => +(lo + (maxChartRisk - lo) * (i / 27)).toFixed(3));
  }, [maxChartRisk]);
  const byRisk = useLater(() => ruinByRisk(rs, { risks, ruinPct, horizon }), [rs, risks, ruinPct, horizon]);

  // Clean linear-axis "Danger vs Risk Size" chart with color-coded Safe / Caution / Danger bands.
  const riskCfg = useMemo(() => {
    if (!byRisk) return null;
    const x0 = risks[0], x1 = risks[risks.length - 1];
    const vline = (x, col, lbl, dash) => ({ label: lbl, data: [{ x, y: 0 }, { x, y: 100 }], borderColor: col, borderWidth: 1.8, borderDash: dash, pointRadius: 0, showLine: true });
    const hline = (y, col, lbl) => ({ label: lbl, data: [{ x: x0, y }, { x: x1, y }], borderColor: col, borderWidth: 1, borderDash: [3, 4], pointRadius: 0, showLine: true });
    return {
      type: 'scatter',
      data: {
        datasets: [
          hline(5, c.pos + '88', 'Safe (< 5%)'),
          hline(15, c.neg + '88', 'Danger (> 15%)'),
          {
            label: `Chance ${when}`,
            data: byRisk.map(x => ({ x: x.riskPct, y: x.within })),
            borderColor: c.text,
            backgroundColor: c.gold + '22',
            borderWidth: 2.4,
            pointRadius: 0,
            showLine: true,
            fill: 'origin',
          },
          vline(p.riskPct, c.gold, `Your choice (${p.riskPct.toFixed(2)}%)`, [5, 4]),
          ...(Math.abs(p.riskPct - rec.perTrade) > 0.01 ? [vline(rec.perTrade, c.pos, `Recommended (${rec.perTrade.toFixed(2)}%)`, [2, 3])] : []),
        ],
      },
      options: {
        plugins: {
          legend: legend(c),
          tooltip: {
            callbacks: {
              label: x => `${x.dataset.label}: at ${x.parsed.x.toFixed(2)}% risk → ${pc(x.parsed.y)} (${inN(x.parsed.y)})`,
            },
          },
        },
        scales: {
          x: axis(c, { type: 'linear', title: 'Risk per trade (%)', grid: { display: false }, min: 0, max: x1 }),
          y: axis(c, { title: `Chance of hitting −${ruinPct}% (%)`, min: 0, max: 100 }),
        },
      },
    };
  }, [byRisk, risks, c, p.riskPct, rec.perTrade, ruinPct, when]);

  if (rs.length < 5) {
    return (
      <>
        <PageHead title="Risk of ruin & drawdown" right={<VerdictBadge cls="muted" label={`Need 5 (${rs.length}/5)`} tag="inference" />} />
        <Card><Empty>Needs at least 5 closed trades with R ({rs.length} so far).</Empty></Card>
      </>
    );
  }

  const set = k => v => setP(x => ({ ...x, [k]: v }));
  const few = rs.length < minN;
  const lv = res ? level(res.ruin.p) : null;
  const sliderMax = Math.max(5, Math.ceil(p.riskPct));
  const dipRows = res ? res.rows.filter(r => [5, 10, 15, 20, 30, 40, 50, ruinPct].includes(r.level)) : [];
  const recRows = res ? res.rows.filter(r => [10, 20, 30, 40, 50].includes(r.level) || r.level === ruinPct) : [];

  return (
    <>
      <PageHead
        title="Risk of ruin & drawdown"
        right={lv ? <VerdictBadge cls={lv[2]} label={`${lv[1]} · ${pc(res.ruin.p)}`} tag="inference" /> : <VerdictBadge cls="muted" label="Calculating…" tag="inference" />}
      >
        A plain-English look at how bumpy your equity curve could get and how safe your risk size is, based on your {plural(rs.length, 'closed decision')}.
      </PageHead>

      <div className="stack">
        {res && (
          <VerdictBanner tone={lv[2]} title={`${lv[1]} at ${fPct(p.riskPct, 2)} risk per trade`} tag="inference">
            Hitting your <b>−{ruinPct}%</b> limit {when} has a chance of <b>{pc(res.ruin.p)}</b> (<b>{inN(res.ruin.p)}</b>).
            That would take <b>{res.stopOuts} full losses in a row</b> (your worst streak so far is <b>{maxLoss}</b>).
            Expect a normal bumpy dip of about <b>−{pc(res.maxDD.median.value)}</b> along the way, or <b>−{pc(res.maxDD.p95.value)}</b> during a 1-in-20 rough patch.
            {!rec.confirmed && <> Because your edge isn't fully proven yet, weaker possibilities raise these odds.</>}
            {few && <span className="warn"> Fewer than {minN} trades — treat as a rough guide.</span>}
          </VerdictBanner>
        )}

        <div className="card toolbar-card">
          <div className="controls">
            <div className="field">
              <label>Risk per trade ({fPct(p.riskPct, 2)})</label>
              <div className="risk-slider-wrap">
                <input
                  className="risk-slider"
                  type="range"
                  min={0.1}
                  max={sliderMax}
                  step={0.05}
                  value={Math.min(sliderMax, p.riskPct)}
                  onChange={e => set('riskPct')(Number(e.target.value))}
                />
                <NumField value={p.riskPct} step={0.05} min={0.01} max={50} width={76} onCommit={set('riskPct')} />
              </div>
            </div>
            <NumField label="Account limit (−%)" value={ruinPct} step={1} min={1} max={95} width={82} onCommit={v => api.setSettings({ ruinPct: v }).then(reload)} />
            <div className="field">
              <label>Timeframe</label>
              <div className="seg">{presets.map(x => <button key={x.label} className={x.trades === horizon ? 'on' : ''} onClick={() => set('horizon')(x.trades)}>{x.label}</button>)}</div>
            </div>
          </div>
          <div className="note" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>Quick try:</span>
            <button className="link" style={{ padding: 0 }} onClick={() => set('riskPct')(+rec.perTrade.toFixed(2))}>Recommended ({fPct(rec.perTrade, 2)})</button>
            {rec.budget > rec.perTrade * 1.01 && <button className="link" style={{ padding: 0 }} onClick={() => set('riskPct')(+rec.budget.toFixed(2))}>All {N} open ({fPct(rec.budget, 2)})</button>}
            <button className="link" style={{ padding: 0 }} onClick={() => set('riskPct')(1)}>1%</button>
            <button className="link" style={{ padding: 0 }} onClick={() => set('riskPct')(2)}>2%</button>
            <span className="muted">· {horizon} trades{isNum(weeks) ? ` (≈ ${span(weeks)} at ${freq.perWeek.toFixed(1)}/wk)` : ''}</span>
          </div>
        </div>

        {!res ? <Card><Empty>Working out your risk odds…</Empty></Card> : (
          <>
            <div className="hero-kpis cols-4">
              <div className="kpi kpi-accent" title="Chance your balance drops this far below where you start today">
                <div className="l">Chance of hitting −{ruinPct}%</div>
                <div className={'v ' + lv[2]}>{pc(res.ruin.p)}</div>
                <div className="d">{inN(res.ruin.p)} · likely {rg(res.ruin.range)}</div>
              </div>
              <div className="kpi" title="The normal worst peak-to-valley dip you should expect psychologically">
                <div className="l">Typical bumpy dip</div>
                <div className="v">−{pc(res.maxDD.median.value)}</div>
                <div className="d">normal worst dip {when}</div>
              </div>
              <div className="kpi" title="A 1-in-20 rough streak — rare, but realistic over a multi-year career">
                <div className="l">1-in-20 rough streak</div>
                <div className="v neg">−{pc(res.maxDD.p95.value)}+</div>
                <div className="d">bad-luck dip · your real worst: −{pc(res.historyMaxDD)}</div>
              </div>
              <div className="kpi" title="How many full stop-outs in a row it takes to hit your limit">
                <div className="l">Losses in a row to limit</div>
                <div className="v">{res.stopOuts}</div>
                <div className="d">worst streak seen: {maxLoss} · cushion: {Math.max(0, res.stopOuts - maxLoss)}</div>
              </div>
            </div>

            <div className="two">
              <Card title="How fast danger rises if you risk more" sub={`chance of hitting −${ruinPct}% ${when}`}>
                {riskCfg ? <ChartView config={riskCfg} height={265} /> : <Empty>Drawing curve…</Empty>}
                <div className="note" style={{ marginTop: 8 }}>
                  Green line = Safe (under 5%) · Red line = Danger (over 15%). Notice how danger stays flat at low risk, then shoots up quickly once you size too big.
                </div>
              </Card>

              <Card title="How likely is a dip?" sub={`peak-to-valley dips ${when} at ${fPct(p.riskPct, 2)}`}>
                <div className="prob-bars">
                  {dipRows.map(x => {
                    const isLimit = x.level === ruinPct;
                    const prob = x.fromHigh.p;
                    return (
                      <div key={x.level} className={'prob-row' + (isLimit ? ' mark' : '')} title={`Likely range: ${rg(x.fromHigh.range)} · takes ${x.stopOuts} losses in a row`}>
                        <span className="prob-lbl">−{x.level}%{isLimit ? ' ★' : ''}</span>
                        <div className="prob-track">
                          <div className={'prob-fill ' + barTone(prob)} style={{ width: `${Math.max(1.5, Math.min(100, prob))}%` }} />
                        </div>
                        <span className="prob-val">
                          <b>{pc(prob)}</b>
                          <span className="prob-tag">{likelihood(prob)}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="note" style={{ marginTop: 12 }}>
                  ★ = your −{ruinPct}% limit. Even winning traders regularly see −5% to −10% dips — knowing what is normal helps you stay calm when one happens.
                </div>
              </Card>
            </div>
          </>
        )}

        <Card title="Compare risk sizes side by side" sub={`same −${ruinPct}% limit · click any row to test it`}>
          {!table ? <Empty>Working it out…</Empty> : (
            <div className="scroll">
              <table className="rows-click">
                <thead>
                  <tr>
                    <th>Risk per trade</th>
                    <th>Safety</th>
                    <th className="num">Chance of hitting −{ruinPct}%</th>
                    <th className="num">Typical dip</th>
                    <th className="num">1-in-20 rough dip</th>
                    <th className="num">Losses in a row</th>
                  </tr>
                </thead>
                <tbody>
                  {table.map(x => {
                    const tags = ladder.find(l => Math.abs(l.riskPct - x.riskPct) < 0.005)?.tags || [];
                    const [, lbl, tone] = level(x.ruin.p);
                    return (
                      <tr key={x.riskPct} className={Math.abs(x.riskPct - p.riskPct) < 0.005 ? 'sel' : ''} onClick={() => set('riskPct')(x.riskPct)}>
                        <td style={{ whiteSpace: 'normal' }}>
                          <b>{fPct(x.riskPct, 2)}</b>
                          {tags.length ? <div className="muted" style={{ fontSize: 11 }}>{tags.join(' · ')}</div> : null}
                        </td>
                        <td><span className={'pill ' + tone}>{lbl}</span></td>
                        <td className="num"><b>{pc(x.ruin.p)}</b> <span className="muted">({inN(x.ruin.p)})</span></td>
                        <td className="num">−{pc(x.typicalDD.value)}</td>
                        <td className="num">−{pc(x.badDD.value)}</td>
                        <td className="num">{x.stopOuts}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {res && (
          <Card title="How hard is it to bounce back from a dip?" sub="why avoiding big drops matters more than chasing big wins">
            <div className="prob-bars">
              {recRows.map(x => {
                const need = x.gainToRecover;
                const w = Math.min(100, need);
                return (
                  <div key={x.level} className={'prob-row' + (x.level === ruinPct ? ' mark' : '')}>
                    <span className="prob-lbl">−{x.level}% dip</span>
                    <div className="prob-track">
                      <div className={'prob-fill ' + (need >= 50 ? 'neg' : need >= 20 ? 'mid' : 'pos')} style={{ width: `${Math.max(4, w)}%` }} />
                    </div>
                    <span className="prob-val">
                      needs <b>+{need.toFixed(0)}%</b>
                      <span className="prob-tag">~{count(x.recoverDecisions)} trades</span>
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="note" style={{ marginTop: 10 }}>
              A −10% dip only needs +11% to get back to even, but a −50% dip needs a full +100% double just to break even <Certain />.
              Your own {plural(rs.length, 'trade')} replayed in order at {fPct(p.riskPct, 2)} had a worst dip of <b>−{pc(res.historyMaxDD)}</b>.
            </div>
          </Card>
        )}

        <DetailsCard
          title="What these terms mean & long-run odds"
          preview={res ? `Long-run ceiling ≤ ${pc(res.ever.p)} · visual guide` : 'Visual guide'}
        >
          {res && (
            <Tiles>
              <Tile l="Ever hitting limit (no time limit)" v={`≤ ${pc(res.ever.p)}`} d={`likely ${rg(res.ever.range)}`} />
              <Tile l="Worst-case scenarios that shrink" v={pc(res.ever.shrinking)} d={`at ${fPct(p.riskPct, 2)} risk`} />
              <Tile l="Deepest dip seen so far" v={fR(-maxDDofR(rs), 1)} d="in R, actual order" />
            </Tiles>
          )}
          <div className="explain" style={{ marginTop: 12 }}>
            <Diagram ruinPct={ruinPct} />
            <div className="defs">
              <div><b className="neg">Account limit (−{ruinPct}%)</b>: how far below today's balance counts as failing (for a prop firm, set this to your max drawdown limit).</div>
              <div><b className="mid">Drawdown (dip)</b>: how far your account drops from its highest peak so far.</div>
              <div><b>How Ledger tests it</b>: simulates thousands of possible future streaks reshuffled from your real trades — including uncertainty about your true edge <Inference />.</div>
            </div>
          </div>
        </DetailsCard>
      </div>
    </>
  );
}

// Visual diagram showing today's balance, peak equity, a drawdown dip, and the account limit below today.
function Diagram({ ruinPct }) {
  const pts = '20,70 45,62 70,66 95,50 120,44 150,30 170,45 190,58 210,72 230,86 255,70 280,62 305,50 340,40';
  return (
    <svg className="diagram" viewBox="0 0 360 150" role="img" aria-label="Example account line with its highest point, a drawdown and the account limit">
      <line x1="20" y1="70" x2="345" y2="70" stroke="var(--muted)" strokeDasharray="3 3" strokeWidth="1" />
      <text x="24" y="82" fontSize="9" fill="var(--muted)" fontFamily="var(--mono)">today's balance</text>
      <line x1="20" y1="122" x2="345" y2="122" stroke="var(--neg)" strokeWidth="1.5" />
      <text x="24" y="136" fontSize="9" fill="var(--neg)" fontFamily="var(--mono)">limit: {ruinPct}% below today</text>
      <polyline points={pts} fill="none" stroke="var(--text)" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="150" cy="30" r="3.5" fill="var(--gold)" />
      <text x="116" y="20" fontSize="9" fill="var(--gold)" fontFamily="var(--mono)">highest peak</text>
      <line x1="150" y1="30" x2="236" y2="30" stroke="var(--gold)" strokeDasharray="2 3" strokeWidth="1" />
      <line x1="236" y1="31" x2="236" y2="84" stroke="var(--gold)" strokeWidth="1.5" />
      <path d="M232,36 L236,30 L240,36 M232,79 L236,85 L240,79" fill="none" stroke="var(--gold)" strokeWidth="1.5" />
      <text x="231" y="42" fontSize="9" fill="var(--gold)" fontFamily="var(--mono)" textAnchor="end">dip (drawdown)</text>
    </svg>
  );
}
