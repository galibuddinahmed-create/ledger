import React, { useMemo, useState } from 'react';
import { summarize, slices, rolling, rollingSeries } from '../../shared/stats.js';
import { coilMatchesForIdeas } from '../../shared/coils.js';
import { regimeLabelsForIdeas } from '../../shared/regime.js';
import { fR, fPct, fNum, fRange, cls, accountLabel, isNum } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, Slices, ChartView, useColors, Inference, VerdictBadge, VerdictBanner, BreakEvenBar, MiniCI, ProgressBar, DetailsCard } from '../components/ui.jsx';
import { equityConfig, drawdownConfig, distConfig, lineVsConfig } from '../components/charts.js';

const VERDICT = {
  confirmed: ['Confirmed edge', 'pos'],
  negative: ['Negative edge', 'neg'],
  unclear: ['Inconclusive', 'mid'],
  none: ['Insufficient data', 'muted'],
};

export default function Edge({ m }) {
  const c = useColors();
  const [sliceTab, setSliceTab] = useState('core');
  const [curveMode, setCurveMode] = useState('eq');
  const minN = m.settings.minSample;
  const s = useMemo(() => summarize(m.rs), [m.rs]);
  const ctx = useMemo(() => m.decisions.filter(d => d.context === 'complete'), [m.decisions]);
  const noCtx = m.decisions.length - ctx.length;
  const sl = useMemo(() => {
    const decs = m.decisions;
    const coils = coilMatchesForIdeas(decs, m.coils || [], m.alerts || []);
    const regs = regimeLabelsForIdeas(decs, { events: m.events || [], alerts: m.alerts || [], coverage: m.calendarCoverage });
    const coilKey = d => {
      const c = coils.get(d.key);
      if (c?.kind === 'logged') return 'COIL (logged)';
      if (c?.kind === 'inferred') return null; // keep inferred separate from logged slice
      return 'Non-COIL';
    };
    const cbKey = d => { const v = regs.get(d.key)?.cbWeek; return v === true ? 'CB week' : v === false ? 'Non-CB week' : 'unknown'; };
    const burstKey = d => (regs.get(d.key)?.alertBurst?.active ? 'Burst' : 'Normal');
    const csmKey = d => { const v = regs.get(d.key)?.csmAligned; return v === true ? 'Aligned' : v === false ? 'Against' : 'unknown'; };
    return {
      setup: slices(ctx, d => d.setup, d => d.r, { minN }),
      tf: slices(ctx, d => d.timeframe, d => d.r, { minN }),
      tag: slices(ctx, d => d.tag_ids, d => d.r, { minN }),
      pair: slices(decs, d => d.symbol, d => d.r, { minN }),
      account: slices(decs.flatMap(d => d.fills.map(f => ({ k: f.account_id, r: f.r_multiple }))), x => x.k, x => x.r, { minN }),
      market: slices(decs, d => d.market, d => d.r, { minN }),
      coil: slices(decs, coilKey, d => d.r, { minN }),
      eventProximity: slices(decs, d => regs.get(d.key)?.eventProximity || 'unknown', d => d.r, { minN }),
      cbWeek: slices(decs, cbKey, d => d.r, { minN }),
      alertBurst: slices(decs, burstKey, d => d.r, { minN }),
      pdhRoom: slices(decs, d => regs.get(d.key)?.pdhRoomBucket || 'unknown', d => d.r, { minN }),
      latency: slices(decs, d => regs.get(d.key)?.decisionLatencyBucket || 'unknown', d => d.r, { minN }),
      alertsToday: slices(decs, d => regs.get(d.key)?.alertsTodayBucket || 'unknown', d => d.r, { minN }),
      csmAligned: slices(decs, csmKey, d => d.r, { minN }),
    };
  }, [ctx, m.decisions, m.coils, m.alerts, m.events, m.calendarCoverage, minN]);
  const roll = useMemo(() => rolling(m.rs), [m.rs]);
  const rollCfg = useMemo(() => {
    if (m.rs.length < 30) return null;
    const life = []; let acc = 0; m.rs.forEach((r, i) => { acc += r; life.push(acc / (i + 1)); });
    const series = [
      { label: 'Last 30', data: rollingSeries(m.rs, 30), borderColor: c.gold },
      ...(m.rs.length >= 50 ? [{ label: 'Last 50', data: rollingSeries(m.rs, 50), borderColor: c.pos, borderWidth: 1.5 }] : []),
      ...(m.rs.length >= 100 ? [{ label: 'Last 100', data: rollingSeries(m.rs, 100), borderColor: c.text, borderWidth: 1.5 }] : []),
      { label: 'Lifetime', data: life, borderColor: c.muted, borderDash: [5, 4], borderWidth: 1.5 },
    ];
    return lineVsConfig(series, c, { xTitle: 'Trade decisions', yTitle: 'Expectancy (R)' });
  }, [m.rs, c]);
  const eqCfg = useMemo(() => (m.rs.length ? equityConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const ddCfg = useMemo(() => (m.rs.length ? drawdownConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const distCfg = useMemo(() => (m.rs.length ? distConfig(m.rs, c) : null), [m.rs, c]);

  if (m.rs.length < 2) {
    return (
      <>
        <PageHead title="Do I have an edge?" right={<VerdictBadge cls="muted" label="Insufficient data" tag="certain" />} />
        <Card><Empty>The edge test needs closed trades with a stop loss (so R can be measured). <b>{m.rs.length}</b> so far.</Empty></Card>
      </>
    );
  }

  const [vt, vc] = s.n < minN ? [`Insufficient data (${s.n}/${minN})`, 'muted'] : VERDICT[s.verdict];
  const label = { setup: r => r.key, tf: r => r.key, tag: r => m.tagName(r.key), pair: r => r.key, account: r => accountLabel(m.acctById.get(r.key)), market: r => r.key };
  const breakEven = isNum(s.payoff) ? 100 / (1 + s.payoff) : NaN;
  const cushion = isNum(breakEven) ? s.winRate - breakEven : NaN;
  const targetSample = isFinite(s.needed) ? Math.max(minN, s.needed) : minN;
  const gaugeLim = Math.max(0.3, Math.abs(s.expLo || 0), Math.abs(s.expHi || 0), Math.abs(s.exp || 0)) * 1.15;
  const gx = v => ((Math.max(-gaugeLim, Math.min(gaugeLim, v)) + gaugeLim) / (2 * gaugeLim)) * 100;
  const gaugeCol = s.expLo > 0 ? 'var(--pos)' : s.expHi < 0 ? 'var(--neg)' : 'var(--gold)';
  const bannerTitle = s.n < minN
    ? `Too early to tell (${s.n} of ${minN} trades so far)`
    : s.verdict === 'confirmed'
      ? `Confirmed positive edge — likely ${fR(s.expLo)} to ${fR(s.expHi)} per trade`
      : s.verdict === 'negative'
        ? `Losing edge on this sample (${fR(s.exp)} per trade)`
        : 'Not confirmed yet — could still be luck';
  const regimeCount = sl.coil.length + sl.eventProximity.length + sl.cbWeek.length + sl.alertBurst.length + sl.pdhRoom.length + sl.latency.length + sl.alertsToday.length + sl.csmAligned.length;
  const sliceTabs = [
    ['core', 'Setup & TF', sl.setup.length + sl.tf.length],
    ['regime', 'Regime & labels', regimeCount],
    ['tags', 'Tags & Pairs', sl.tag.length + sl.pair.length],
    ['context', 'Accounts & Markets', sl.account.length + sl.market.length],
    ['all', 'All slices', sl.setup.length + sl.tf.length + sl.tag.length + sl.pair.length + sl.account.length + sl.market.length + regimeCount],
  ];

  return (
    <>
      <PageHead
        title="Do I have an edge?"
        right={<VerdictBadge cls={vc} label={vt} tag="certain" title={`Sample: ${s.n} trades · Average ${fR(s.exp)} (likely range ${fRange(s.expLo, s.expHi)})`} />}
      >
        Are you making money because of a real edge, or just a lucky streak? An edge is confirmed only when the entire likely range sits above zero; groups under {minN} trades are greyed out.
      </PageHead>

      <div className="stack">
        <VerdictBanner tone={vc} title={bannerTitle} tag="certain">
          {s.verdict === 'confirmed' && <>The whole likely range sits above break-even (0R). Size your trades using the cautious end (<b>{fR(s.expLo)}</b>), not the average (<b>{fR(s.exp)}</b>).</>}
          {s.verdict === 'unclear' && <>Your likely range still crosses zero, so these {s.n} trades cannot yet rule out luck. {isFinite(s.needed) ? <>At your current results, about <b>{s.more} more trades</b> ({s.needed} total) are needed to know for sure.</> : null} Until then, stick to your test risk size.</>}
          {s.verdict === 'negative' && <>The whole likely range sits below zero after costs. Check the <b>Execution</b> page first to see if rule breaks, early exits, or costs are causing the drag.</>}
        </VerdictBanner>

        <div className="hero-kpis cols-5">
          <div className="kpi kpi-accent" title="Average R gained or lost per trade, with the realistic range">
            <div className="l">Avg per trade</div>
            <div className={'v ' + cls(s.exp)}>{fR(s.exp)}</div>
            <MiniCI exp={s.exp} lo={s.expLo} hi={s.expHi} />
            <div className="d">likely {fRange(s.expLo, s.expHi)} · {s.n} trades</div>
          </div>
          <div className="kpi" title="Your actual win rate compared to the break-even line">
            <div className="l">Win rate</div>
            <div className="v">{fPct(s.winRate)}</div>
            <BreakEvenBar winRate={s.winRate} breakEven={breakEven} />
            <div className="d">
              {isNum(breakEven)
                ? <>need {fPct(breakEven, 0)} ({cushion >= 0 ? '+' : '−'}{Math.abs(cushion).toFixed(0)} pts)</>
                : `likely ${fPct(s.winLo, 0)}–${fPct(s.winHi, 0)}`}
            </div>
          </div>
          <div className="kpi" title="How big your average winner is compared to your average loser">
            <div className="l">Avg win vs loss</div>
            <div className="v">{fNum(s.payoff)} : 1</div>
            <div className="d">PF {fNum(s.pf)} · W {fR(s.avgWin)} / L {fR(-s.avgLoss)}</div>
          </div>
          <div className="kpi" title="How many trades you have vs how many are needed to confirm an edge">
            <div className="l">Trades needed</div>
            <div className="v">{s.n}</div>
            <ProgressBar value={s.n} max={targetSample} tone={s.verdict === 'confirmed' ? 'pos' : s.verdict === 'negative' ? 'neg' : 'mid'} />
            <div className="d">
              {isFinite(s.needed)
                ? (s.more > 0 ? `~${s.needed} needed · ${s.more} more` : `~${s.needed} needed · reached`)
                : 'need a positive average first'}
            </div>
          </div>
          <div className="kpi" title="How much individual trade outcomes swing around your average">
            <div className="l">Typical swing</div>
            <div className="v">±{fNum(s.sd)}R</div>
            <div className="d">longest streak {s.maxWin}W / {s.maxLoss}L</div>
          </div>
        </div>

        <Card title="How sure are we about your edge?" sub="likely range vs break-even (0R) · based on 5,000 resamples of your trades">
          <div className="edge-gauge" title={`Likely range: ${fR(s.expLo)} to ${fR(s.expHi)}, average ${fR(s.exp)}`}>
            <div className="eg-zero" style={{ left: gx(0) + '%' }} />
            {isNum(s.expLo) && isNum(s.expHi) && (
              <div className="eg-band" style={{ left: gx(s.expLo) + '%', width: Math.max(2, gx(s.expHi) - gx(s.expLo)) + '%', background: gaugeCol, opacity: 0.78 }} />
            )}
            {isNum(s.exp) && <div className="eg-pt" style={{ left: `calc(${gx(s.exp)}% - 1.5px)` }} />}
          </div>
          <div className="edge-gauge-ticks">
            <span>{fR(-gaugeLim, 2)}</span>
            <span>Break-even (0R)</span>
            <span>{fR(gaugeLim, 2)}</span>
          </div>
          <div className="note" style={{ marginTop: 8 }}>
            The shaded bar shows where your true average per trade likely sits, and the vertical mark is your current average (<b>{fR(s.exp)}</b>).
            {' '}Green = wholly above zero (proven edge); amber = crosses zero (still possible by luck); red = wholly below zero.
          </div>
        </Card>

        <Card title="Is my edge holding steady over time?" sub="recent rolling averages vs lifetime">
          <Tiles>
            {roll.map(r => <Tile key={r.w} l={`Last ${r.w}`} v={r.available ? fR(r.exp) : '—'} c={r.available ? cls(r.exp) : ''} d={r.available ? `95% ${fRange(r.lo, r.hi)}` : `needs ${r.w} decisions`} />)}
            <Tile l="Lifetime" v={fR(s.exp)} c={cls(s.exp)} d={`95% ${fRange(s.expLo, s.expHi)} · n=${s.n}`} />
          </Tiles>
          {rollCfg ? <div style={{ marginTop: 14 }}><ChartView config={rollCfg} height={230} /></div> : null}
          <div className="implic">A recent window whose range sits entirely below the lifetime figure is a sign of edge decay worth investigating <Inference />. Overlapping ranges are normal variation.</div>
        </Card>

        <Card
          title="Where does my edge work best?"
          sub={(
            <div className="tab-bar">
              {sliceTabs.map(([k, lbl, cnt]) => (
                <button key={k} className={'tab-btn' + (sliceTab === k ? ' on' : '')} onClick={() => setSliceTab(k)}>
                  {lbl} <span className="tc">{cnt}</span>
                </button>
              ))}
            </div>
          )}
        >
          <div className="note" style={{ marginBottom: 12 }}>
            Bar = 95% range · tick = average · greyed below {minN}. Confirms the method works evenly across contexts — not a search for new rules.
            {noCtx > 0 && ` Setup, timeframe and confirmation slices use the ${ctx.length} decisions with context (${noCtx} imported/incomplete omitted).`}
          </div>
          {(sliceTab === 'core' || sliceTab === 'all') && (
            <div className="two">
              <div><div className="subhead">By setup</div><Slices rows={sl.setup} minN={minN} label={label.setup} /></div>
              <div><div className="subhead">By entry timeframe</div><Slices rows={sl.tf} minN={minN} label={label.tf} /></div>
            </div>
          )}
          {(sliceTab === 'regime' || sliceTab === 'all') && (
            <>
              <div className="two">
                <div><div className="subhead">By COIL (logged only)</div><Slices rows={sl.coil} minN={minN} label={r => r.key} /></div>
                <div><div className="subhead">By event proximity</div><Slices rows={sl.eventProximity} minN={minN} label={r => r.key} /></div>
              </div>
              <div className="two">
                <div><div className="subhead">By CB week</div><Slices rows={sl.cbWeek} minN={minN} label={r => r.key} /></div>
                <div><div className="subhead">By alert burst</div><Slices rows={sl.alertBurst} minN={minN} label={r => r.key} /></div>
              </div>
              <div className="two">
                <div><div className="subhead">By yesterday H/L room (R)</div><Slices rows={sl.pdhRoom} minN={minN} label={r => r.key} /></div>
                <div><div className="subhead">By decision latency (min)</div><Slices rows={sl.latency} minN={minN} label={r => r.key} /></div>
              </div>
              <div className="two">
                <div><div className="subhead">By SES alerts earlier today</div><Slices rows={sl.alertsToday} minN={minN} label={r => r.key} /></div>
                <div><div className="subhead">By CSM alignment</div><Slices rows={sl.csmAligned} minN={minN} label={r => r.key} /></div>
              </div>
            </>
          )}
          {(sliceTab === 'tags' || sliceTab === 'all') && (
            <>
              <div className="subhead">By confirmation tag (a decision counts under every tag it used)</div><Slices rows={sl.tag} minN={minN} label={label.tag} />
              <div className="subhead">By instrument</div><Slices rows={sl.pair} minN={minN} label={label.pair} />
            </>
          )}
          {(sliceTab === 'context' || sliceTab === 'all') && (
            <div className="two">
              <div><div className="subhead">By account (fills)</div><Slices rows={sl.account} minN={minN} label={label.account} /></div>
              <div><div className="subhead">By market</div><Slices rows={sl.market} minN={minN} label={label.market} /></div>
            </div>
          )}
        </Card>

        <div className="grid2">
          <Card
            title={curveMode === 'dd' ? 'Drawdown curve' : 'Equity curve'}
            sub={(
              <div className="head-right">
                <span>{s.n} decisions · {curveMode === 'dd' ? `max ${fR(-s.maxDD, 1)}` : fR(s.netR, 1)}</span>
                <div className="seg sm">
                  <button className={curveMode === 'eq' ? 'on' : ''} onClick={() => setCurveMode('eq')}>Cumulative R</button>
                  <button className={curveMode === 'dd' ? 'on' : ''} onClick={() => setCurveMode('dd')}>Drawdown</button>
                </div>
              </div>
            )}
          >
            {curveMode === 'dd' ? (ddCfg && <ChartView config={ddCfg} height={270} />) : (eqCfg && <ChartView config={eqCfg} height={270} />)}
          </Card>
          <Card title="R-multiple distribution" sub="decisions per bucket">{distCfg && <ChartView config={distCfg} height={270} />}</Card>
        </div>

        <DetailsCard
          title="Edge ratios & streak detail"
          preview={`Payoff ${fNum(s.payoff)}:1 · PF ${fNum(s.pf)} · SQN ${fNum(s.sqn)} · streaks ${s.maxWin}W/${s.maxLoss}L`}
        >
          <Tiles>
            <Tile l="Avg win" v={fR(s.avgWin)} c="pos" /><Tile l="Avg loss" v={fR(-s.avgLoss)} c="neg" />
            <Tile l="Payoff ratio" v={`${fNum(s.payoff)} : 1`} /><Tile l="Profit factor" v={fNum(s.pf)} c={isNum(s.pf) ? (s.pf >= 1 ? 'pos' : 'neg') : ''} />
            <Tile l="Std dev of R" v={fNum(s.sd)} />
            <Tile l="SQN" v={fNum(s.sqn)} d={s.n > 100 ? `capped at 100 · full ${fNum(s.sqnFull)}` : `n = ${s.n}`} />
            <Tile l="Longest win streak" v={s.maxWin} /><Tile l="Longest loss streak" v={s.maxLoss} />
          </Tiles>
        </DetailsCard>
      </div>
    </>
  );
}
