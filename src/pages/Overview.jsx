import React, { useMemo, useState } from 'react';
import { summarize, slices, riskAdjusted, recentVsExpected } from '../../shared/stats.js';
import { ideasByAccount } from '../../shared/decisions.js';
import { reasonIdsOf } from '../../shared/alerts.js';
import { useAlertSetups } from '../components/Alerts.jsx';
import { fR, fPct, fNum, fRange, cls, fDate, fDateTime, fPrice, fMoney, accountLabel, plural, isNum } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, Slices, ChartView, useColors, Certain, Inference, VerdictBadge, VerdictBanner, BreakEvenBar, MiniCI, DetailsCard } from '../components/ui.jsx';
import { equityConfig, drawdownConfig, distConfig } from '../components/charts.js';

export default function Overview({ m, setPage, openReview, openEntry, now }) {
  const c = useColors();
  const [curveMode, setCurveMode] = useState('eq');
  const minN = m.settings.minSample;

  const s = useMemo(() => summarize(m.rs), [m.rs]);
  const ra = useMemo(() => riskAdjusted(m.rs, {
    firstTime: m.decisions[0]?.open_time,
    lastTime: m.decisions[m.decisions.length - 1]?.open_time,
    times: m.decisions.map(d => d.close_time || d.open_time),
  }), [m.rs, m.decisions]);
  const byAccount = useMemo(() => slices(m.decisions.flatMap(d => d.fills.map(f => ({ k: f.account_id, r: f.r_multiple }))), x => x.k, x => x.r, { minN }), [m.decisions, minN]);
  const byMarket = useMemo(() => slices(m.decisions, d => d.market, d => d.r, { minN }), [m.decisions, minN]);
  const norm = useMemo(() => recentVsExpected(m.rs, m.settings.recentK), [m.rs, m.settings.recentK]);
  const execSummary = useMemo(() => {
    const planned = ideasByAccount(m.withR).filter(i => i.planned_risk_pct > 0 && i.risk_pct > 0);
    const onPlan = planned.filter(i => Math.abs((i.risk_pct - i.planned_risk_pct) / i.planned_risk_pct) <= 0.1).length;
    return { planned: planned.length, onPlan, pct: planned.length ? (100 * onPlan) / planned.length : NaN };
  }, [m.withR]);

  const setups = useAlertSetups(m, now);
  const unreasonedN = useMemo(() => setups.filter(x => x.status === 'rejected' && reasonIdsOf(x).length === 0).length, [setups]);

  const eqCfg = useMemo(() => (m.rs.length ? equityConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const ddCfg = useMemo(() => (m.rs.length ? drawdownConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const distCfg = useMemo(() => (m.rs.length ? distConfig(m.rs, c) : null), [m.rs, c]);
  const recent = useMemo(() => m.decisions.slice(-7).reverse(), [m.decisions]);

  if (!m.trades.length) {
    return (
      <>
        <PageHead title="Welcome to Ledger">Every trade from every account, in one journal, measured in R.</PageHead>
        <Card>
          <Empty>
            <b>No trades yet.</b><br />
            1. Go to <a className="link" onClick={() => setPage('settings')}>Settings → MT5 connection</a> and install the bridge into your MT5 terminals.<br />
            2. In each terminal, Navigator → Services → right-click <b>LedgerBridge</b> → Add service. It then starts by itself with MT5.<br />
            3. Or bring in past trades from <a className="link" onClick={() => setPage('import')}>Import history</a>.
          </Empty>
        </Card>
      </>
    );
  }

  const fillsN = m.withR.length;
  const acctCount = new Set(m.withR.map(t => t.account_id)).size;
  const breakEven = isNum(s.payoff) ? 100 / (1 + s.payoff) : NaN;
  const verdict = s.n < minN
    ? { label: `Insufficient data (${s.n}/${minN})`, cls: 'muted' }
    : s.verdict === 'confirmed'
      ? { label: 'Confirmed edge', cls: 'pos' }
      : s.verdict === 'negative'
        ? { label: 'Negative edge', cls: 'neg' }
        : { label: 'Edge inconclusive', cls: 'mid' };
  const curveCfg = curveMode === 'dd' ? ddCfg : eqCfg;
  const normPulse = !norm
    ? { val: `Needs ${m.settings.recentK + 20}`, sub: `${m.rs.length} of ${m.settings.recentK + 20} decisions`, cls: 'muted' }
    : norm.verdict === 'below'
      ? { val: 'Below normal', sub: `last ${m.settings.recentK} decisions`, cls: 'neg' }
      : norm.verdict === 'above'
        ? { val: 'Above normal', sub: `last ${m.settings.recentK} decisions`, cls: 'mid' }
        : { val: 'Within normal', sub: `last ${m.settings.recentK} decisions`, cls: 'pos' };
  const hasAttention = m.pending.length > 0 || unreasonedN > 0 || m.noR.length > 0;

  const cushion = isNum(breakEven) ? s.winRate - breakEven : NaN;
  const bannerTitle = s.n < minN
    ? `Building your track record (${s.n} of ${minN} trades so far)`
    : s.verdict === 'confirmed'
      ? `Your edge is real — averaging ${fR(s.exp)} per trade`
      : s.verdict === 'negative'
        ? `Losing money after costs (${fR(s.exp)} per trade)`
        : 'Not enough proof yet — results could still be luck';

  return (
    <>
      <PageHead
        title="Overview"
        right={(
          <VerdictBadge
            cls={verdict.cls}
            label={verdict.label}
            tag="certain"
            title={`Sample: ${s.n} trades · Average ${fR(s.exp)} (likely range ${fRange(s.expLo, s.expHi)})`}
          />
        )}
      >
        Your trading performance at a glance, measured in R. One trade idea placed on several accounts counts once.
      </PageHead>

      <div className="stack">
        {hasAttention && (
          <div className="card action-strip">
            {m.pending.length > 0 && (
              <div className="action-item">
                <div>
                  <b>{plural(m.pending.length, 'trade')}</b> waiting for confirmations &amp; screenshot
                </div>
                <button className="btn small" onClick={() => openEntry(m.pending[0].decision_id)}>Complete next</button>
              </div>
            )}
            {unreasonedN > 0 && (
              <div className="action-item">
                <div>
                  <b>{plural(unreasonedN, 'rejected alert')}</b> without a reason tag
                </div>
                <button className="btn ghost small" onClick={() => setPage('rejected')}>Tag alerts</button>
              </div>
            )}
            {m.noR.length > 0 && (
              <div className="action-item">
                <div>
                  <b>{plural(m.noR.length, 'closed trade')}</b> missing stop-loss R
                </div>
                <button className="btn ghost small" onClick={() => openReview(m.noR[m.noR.length - 1].id)}>Review</button>
              </div>
            )}
          </div>
        )}

        {m.open.length > 0 && (
          <Card title={<span className="live-title"><span className="dot on" />Open trades</span>} sub={`${m.open.length} open`}>
            <div className="scroll">
              <table className="rows-click">
                <thead><tr><th>Opened</th><th>Account</th><th>Instrument</th><th>Dir</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Risk</th><th>Context</th></tr></thead>
                <tbody>
                  {m.open.map(t => (
                    <tr key={t.id} onClick={() => openReview(t.id)}>
                      <td>{fDateTime(t.open_time)}</td><td>{accountLabel(m.acctById.get(t.account_id))}</td><td>{t.symbol}</td>
                      <td><span className={'dir ' + t.direction}>{t.direction}</span></td>
                      <td className="num">{fPrice(t.entry_price, t.digits)}</td><td className="num">{fPrice(t.sl_current ?? t.sl_initial, t.digits)}</td>
                      <td className={'num ' + (t.risk_pct > (t.planned_risk_pct || m.rec.perTrade) * 1.1 ? 'neg' : '')} title={`planned ${t.planned_risk_money != null ? fMoney(t.planned_risk_money, t.account_currency).replace('+', '') + ' = ' : ''}${fPct(t.planned_risk_pct || m.rec.perTrade, 2)}${t.planned_risk_source === 'account' ? ' for this account' : ' (recommended)'}${t.planned_risk_band ? ` (flip band ${t.planned_risk_band.index + 1} of ${t.planned_risk_band.of})` : ''}`}>{fPct(t.risk_pct, 2)}</td>
                      <td>{t.context === 'pending' ? <span className="flag" onClick={e => { e.stopPropagation(); openEntry(t.decision_id); }}>add context</span> : <span className="muted">✓</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {s.n > 0 && (
          <VerdictBanner tone={verdict.cls} title={bannerTitle} tag="certain">
            Across <b>{plural(s.n, 'trade')}</b> ({plural(acctCount, 'account')}), you are net <b>{fR(s.netR, 1)}</b>.
            {isNum(cushion) && (
              <> You win <b>{fPct(s.winRate, 0)}</b> of trades — <b>{Math.abs(cushion).toFixed(0)} points {cushion >= 0 ? 'above' : 'below'}</b> the {fPct(breakEven, 0)} break-even rate.</>
            )}
            {' '}You are currently {s.curDD > 0 ? <><b>{fR(-s.curDD, 1)}</b> below your peak</> : <b>at a new equity high</b>}
            {norm ? <>, and your last {m.settings.recentK} trades look <b>{norm.verdict === 'normal' ? 'normal' : norm.verdict === 'above' ? 'unusually hot' : 'below normal'}</b></> : ''}.
          </VerdictBanner>
        )}

        <div className="hero-kpis">
          <div className="kpi kpi-accent" title={`Average R earned per trade across ${s.n} trades`}>
            <div className="l">Avg per trade</div>
            <div className={'v ' + cls(s.exp)}>{fR(s.exp)}</div>
            <MiniCI exp={s.exp} lo={s.expLo} hi={s.expHi} />
            <div className="d">likely {fRange(s.expLo, s.expHi)}</div>
          </div>
          <div className="kpi" title="Total R gained or lost across all filtered trades">
            <div className="l">Total R</div>
            <div className={'v ' + cls(s.netR)}>{fR(s.netR, 1)}</div>
            <div className="d">avg win {fNum(s.payoff)}× avg loss · {plural(fillsN, 'fill')}</div>
          </div>
          <div className="kpi" title={isNum(breakEven) ? `You need to win ${fPct(breakEven, 0)} of trades to break even at your current win/loss size` : 'Share of trades that finished green'}>
            <div className="l">Win rate</div>
            <div className="v">{fPct(s.winRate)}</div>
            <BreakEvenBar winRate={s.winRate} breakEven={breakEven} />
            <div className="d">
              {isNum(breakEven)
                ? <>need {fPct(breakEven, 0)} to break even ({cushion >= 0 ? '+' : '−'}{Math.abs(cushion).toFixed(0)} pts)</>
                : `likely ${fPct(s.winLo, 0)}–${fPct(s.winHi, 0)}`}
            </div>
          </div>
          <div className="kpi" title="Total R won divided by total R lost — above 1.0 means profitable">
            <div className="l">Profit factor</div>
            <div className={'v ' + (isNum(s.pf) ? (s.pf >= 1 ? 'pos' : 'neg') : '')}>{fNum(s.pf)}</div>
            <div className="d">win {fR(s.avgWin)} · loss {fR(-s.avgLoss)}</div>
          </div>
          <div className="kpi" title="Deepest peak-to-trough drop in R so far">
            <div className="l">Worst dip</div>
            <div className="v neg">{s.n ? fR(-s.maxDD, 1) : '—'}</div>
            <div className="d">{s.n ? (s.curDD > 0 ? `now ${fR(-s.curDD, 1)} below peak` : 'at equity high') : 'no trades'}</div>
          </div>
          <div className="kpi" title="Distinct trade ideas counted once even when mirrored across accounts">
            <div className="l">Trades</div>
            <div className="v">{s.n}</div>
            <div className="d">{s.wins}W / {s.losses}L · {plural(acctCount, 'account')}</div>
          </div>
        </div>

        <div className="grid2">
          <Card
            title={curveMode === 'dd' ? 'Drawdown curve' : 'Equity curve'}
            sub={(
              <div className="head-right">
                <span>{s.n ? `${s.n} decisions · ${curveMode === 'dd' ? `max ${fR(-s.maxDD, 1)}` : fR(s.netR, 1)}` : ''}</span>
                <div className="seg sm">
                  <button className={curveMode === 'eq' ? 'on' : ''} onClick={() => setCurveMode('eq')}>Cumulative R</button>
                  <button className={curveMode === 'dd' ? 'on' : ''} onClick={() => setCurveMode('dd')}>Drawdown</button>
                </div>
              </div>
            )}
          >
            {curveCfg ? <ChartView config={curveCfg} height={285} /> : <Empty>No closed trades with R yet.</Empty>}
          </Card>

          <Card
            title="Recent decisions"
            sub={<button className="link" style={{ padding: 0 }} onClick={() => setPage('review')}>Review all →</button>}
          >
            {recent.length === 0 ? <Empty>No closed decisions yet.</Empty> : (
              <div className="recent-list">
                {recent.map(d => (
                  <button key={d.key} className="recent-row" onClick={() => openReview(d.fills[0].id)}>
                    <span className="rr-sym">{d.symbol}</span>
                    <span className={'dir ' + d.direction}>{d.direction}</span>
                    <span className="rr-meta" title={[d.timeframe, d.setup].filter(Boolean).join(' · ')}>
                      {[d.timeframe, d.setup].filter(Boolean).join(' · ') || 'No setup tag'}
                    </span>
                    <span className="rr-date">{fDate(d.open_time)}</span>
                    <span className={'rr-r ' + cls(d.r)}>{fR(d.r)}</span>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="pulse-grid">
          <button className="pulse-card" onClick={() => setPage('edge')}>
            <div className="pc-top"><span className="pc-num">1</span><span className="pc-q">Do I have an edge?</span><Certain /></div>
            <div className={'pc-val ' + verdict.cls}>{verdict.label}</div>
            <div className="pc-sub">Exp {fR(s.exp)} · {plural(s.n, 'decision')}</div>
          </button>
          <button className="pulse-card" onClick={() => setPage('sizing')}>
            <div className="pc-top"><span className="pc-num">2</span><span className="pc-q">Using it efficiently?</span><Inference /></div>
            <div className="pc-val mid">{m.rec.perTrade.toFixed(2)}% / trade</div>
            <div className="pc-sub">{m.rec.confirmed ? 'Recommended' : 'Test size'} · {plural(m.allRs.length, 'decision')}</div>
          </button>
          <button className="pulse-card" onClick={() => setPage('execution')}>
            <div className="pc-top"><span className="pc-num">3</span><span className="pc-q">How is execution?</span><Certain /></div>
            <div className={'pc-val ' + (execSummary.planned >= minN ? (execSummary.pct >= 80 ? 'pos' : 'mid') : 'muted')}>
              {execSummary.planned >= minN ? `${fPct(execSummary.pct, 0)} on plan` : `Need ${minN} planned`}
            </div>
            <div className="pc-sub">{execSummary.planned ? `${execSummary.onPlan}/${execSummary.planned} on plan · ` : ''}{plural(fillsN, 'fill')}</div>
          </button>
          <button className="pulse-card" onClick={() => setPage('normality')}>
            <div className="pc-top"><span className="pc-num">4</span><span className="pc-q">Is curve normal?</span><Certain /></div>
            <div className={'pc-val ' + normPulse.cls}>{normPulse.val}</div>
            <div className="pc-sub">{normPulse.sub}</div>
          </button>
        </div>

        <Card title="R-multiple distribution" sub="decisions per outcome">
          {distCfg ? <ChartView config={distCfg} height={220} /> : <Empty>—</Empty>}
        </Card>

        <Card title="Consistency check" sub={`expectancy with 95% range · greyed below ${minN} trades`}>
          <div className="two">
            <div><div className="subhead">By account (fills)</div><Slices rows={byAccount} minN={minN} label={r => accountLabel(m.acctById.get(r.key))} /></div>
            <div><div className="subhead">By market (decisions)</div><Slices rows={byMarket} minN={minN} /></div>
          </div>
          <div className="implic">
            The same method should perform the same everywhere. A large gap between accounts or markets with overlapping ranges is noise;
            a gap with clearly separated ranges points to execution or broker differences (spread, slippage, commission), not a different edge <Inference />.
            See <a className="link" onClick={() => setPage('execution')}>execution</a> for costs per account.
          </div>
        </Card>

        <DetailsCard
          title="Advanced ratios & plain-English reading"
          preview={`Quality score ${fNum(ra.sqn)}${ra.sqnRating ? ` (${ra.sqnRating})` : ''} · Sharpe ${fNum(ra.sharpe)} · Sortino ${fNum(ra.sortino)}`}
        >
          <div className="subhead" style={{ marginTop: 0 }}>Risk-adjusted returns · in R · 95% bootstrap ranges</div>
          <Tiles>
            <Tile l="Sharpe (per trade)" v={fNum(ra.sharpe)} c={cls(ra.sharpe)} d={`95% ${num2(ra.ranges.sharpe)}`}
              title="Average R per decision divided by the standard deviation of R" />
            <Tile l="Sharpe (annualised)" v={isNum(ra.sharpeAnnual) ? fNum(ra.sharpeAnnual) : '—'} c={cls(ra.sharpeAnnual)}
              d={isNum(ra.sharpeAnnual) ? `95% ${num2(ra.ranges.sharpeAnnual)} · daily R × √252` : 'needs 30+ days and 20+ decisions'}
              title="Standard annualised Sharpe: R summed per trading day, mean ÷ standard deviation of daily R, × √252" />
            <Tile l="Sortino (per trade)" v={fNum(ra.sortino)} c={cls(ra.sortino)} d={`95% ${num2(ra.ranges.sortino)} · downside only`}
              title="Average R divided by the downside deviation (only losing outcomes count as risk)" />
            <Tile l="Sortino (annualised)" v={isNum(ra.sortinoAnnual) ? fNum(ra.sortinoAnnual) : '—'} c={cls(ra.sortinoAnnual)}
              d={isNum(ra.sortinoAnnual) ? `95% ${num2(ra.ranges.sortinoAnnual)} · daily R × √252` : 'needs 30+ days and 20+ decisions'}
              title="Standard annualised Sortino: R summed per trading day, mean ÷ downside deviation of daily R, × √252" />
            <Tile l="Calmar" v={isNum(ra.calmar) ? fNum(ra.calmar) : '—'} c={cls(ra.calmar)}
              d={isNum(ra.calmar) ? `95% ${num2(ra.ranges.calmar)} · ${fR(ra.netRPerYear, 0)}/yr ÷ max DD` : 'needs 3+ months of history'}
              title="R earned per year divided by the maximum drawdown in R" />
            <Tile l="SQN (100-trade)" v={fNum(ra.sqn)} c={cls(ra.sqn)} d={`95% ${num2(ra.ranges.sqn)} · ${ra.sqnRating || '—'}${s.n > 100 ? ` · full ${fNum(ra.sqnFull)}` : ''}`}
              title="Van Tharp's System Quality Number: Sharpe per trade × √min(n, 100)" />
          </Tiles>
          <div className="subhead">What these numbers say</div>
          <Explain s={s} ra={ra} m={m} fillsN={fillsN} />
        </DetailsCard>
      </div>
    </>
  );
}

const num2 = r => (isNum(r?.[0]) && isNum(r?.[1]) ? `${fNum(r[0])} to ${fNum(r[1])}` : 'n/a');

// Plain-language reading of the overview, separating what the data shows from interpretation.
function Explain({ s, ra, m, fillsN }) {
  const minN = m.settings.minSample;
  const breakEven = isNum(s.payoff) ? 100 / (1 + s.payoff) : NaN;
  const items = [];
  items.push(<><b>Sample.</b> {plural(s.n, 'trade decision')} from {plural(fillsN, 'fill')} across {plural(new Set(m.withR.map(t => t.account_id)).size, 'account')}.
    {s.n < minN ? <> That is below your minimum sample of {minN}, so every figure here is very uncertain: read the ranges, not the single numbers.</> : <> Every figure has a range because the true values are uncertain; the narrower the range, the more the data pins it down.</>} <Certain /></>);
  items.push(<><b>Edge.</b> Expectancy is {fR(s.exp)} per decision (95% range {fRange(s.expLo, s.expHi)}).{' '}
    {s.verdict === 'confirmed' ? <>The whole range is above zero, so the method has made money after costs on this sample <Certain />.</>
      : s.verdict === 'negative' ? <>The whole range is below zero: on this sample the method loses after costs <Certain />.</>
        : <>The range still includes zero, so this sample can't yet separate an edge from luck <Certain />.</>}</>);
  if (isNum(s.payoff)) items.push(<><b>How it makes money.</b> You win {fPct(s.winRate, 0)} of decisions and the average winner is {fNum(s.payoff)}× the average loser.
    At that payoff the break-even win rate is {fPct(breakEven, 0)}, so you are {fNum(Math.abs(s.winRate - breakEven), 0)} points {s.winRate >= breakEven ? 'above' : 'below'} it <Certain />.
    Profit factor {fNum(s.pf)}: for every 1R lost, {fNum(s.pf)}R was won.</>);
  if (isNum(ra.sharpe)) items.push(<><b>Consistency.</b> Sharpe {fNum(ra.sharpe)} means each decision returns on average {fNum(ra.sharpe)} times its own variability.
    Sortino ({fNum(ra.sortino)}) counts only losing outcomes as risk <Certain />.
    {isNum(ra.sortino) && ra.sortino > ra.sharpe * 1.3 ? <> It is well above Sharpe, so most of the variability is on the winning side, consistent with stops capping losses <Inference />.</> : null}
    Per-trade values look small next to the annual ratios funds quote, because they describe a single trade.
    {isNum(ra.sharpeAnnual) ? <> The annualised figures use the standard daily method (R summed per trading day over {ra.tradingDays} trading days, scaled by √252): Sharpe {fNum(ra.sharpeAnnual)} (range {num2(ra.ranges.sharpeAnnual)}) and Sortino {fNum(ra.sortinoAnnual)} (range {num2(ra.ranges.sortinoAnnual)}) <Certain />. They are in R, not account %, and assume the current pace and edge continue <Inference />.</>
      : <> Annualised values appear once the history spans 30+ days with 20+ decisions.</>}</>);
  items.push(<><b>Drawdown.</b> The deepest drawdown was {fR(-s.maxDD, 1)}; you are currently {s.curDD > 0 ? `${fR(-s.curDD, 1)} below the peak` : 'at a new equity high'} <Certain />.{' '}
    {isNum(ra.calmar) ? <>At the current pace of {fR(ra.netRPerYear, 0)} a year, a year's earnings cover the worst drawdown {fNum(ra.calmar, 1)} times (Calmar). Whether that drawdown is normal for this edge is tested in <i>Is my curve normal?</i></>
      : <>Calmar (yearly R ÷ max drawdown) needs at least three months of history to annualise honestly.</>}</>);
  if (isNum(ra.sqn)) items.push(<><b>SQN.</b> {fNum(ra.sqn)} on Van Tharp's 100-trade scale, rated <b>{ra.sqnRating}</b> (range {num2(ra.ranges.sqn)}).
    {s.n > 100 ? <> On all {s.n} decisions it is {fNum(ra.sqnFull)}; the 100-trade version is used so systems with different trade counts compare fairly.</> : null}
    {' '}The rating bands are a rule of thumb, not a statistical test <Inference />.</>);
  return <ul className="explain">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}
