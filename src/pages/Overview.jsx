import React, { useMemo } from 'react';
import { summarize, slices, riskAdjusted } from '../../shared/stats.js';
import { fR, fPct, fNum, fRange, cls, fDateTime, fPrice, fMoney, accountLabel, plural } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, Slices, ChartView, useColors, Certain, Inference } from '../components/ui.jsx';
import { isNum } from '../lib.js';
import { equityConfig, distConfig } from '../components/charts.js';

export default function Overview({ m, setPage, openReview, openEntry }) {
  const c = useColors();
  const s = useMemo(() => summarize(m.rs), [m.rs]);
  const minN = m.settings.minSample;
  const byAccount = useMemo(() => slices(m.decisions.flatMap(d => d.fills.map(f => ({ k: f.account_id, r: f.r_multiple }))), x => x.k, x => x.r, { minN }), [m.decisions, minN]);
  const byMarket = useMemo(() => slices(m.decisions, d => d.market, d => d.r, { minN }), [m.decisions, minN]);
  const eqCfg = useMemo(() => (m.rs.length ? equityConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const distCfg = useMemo(() => (m.rs.length ? distConfig(m.rs, c) : null), [m.rs, c]);
  const ra = useMemo(() => riskAdjusted(m.rs, { firstTime: m.decisions[0]?.open_time, lastTime: m.decisions[m.decisions.length - 1]?.open_time, times: m.decisions.map(d => d.close_time || d.open_time) }), [m.rs, m.decisions]);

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
  return (
    <>
      <PageHead title="Overview">
        Core statistics across every account and market, counted by trade decision: one idea placed on several accounts counts once.
      </PageHead>
      <div className="stack">
        <Tiles big>
          <Tile l="Trade decisions" v={s.n} d={`${s.wins}W / ${s.losses}L · ${plural(fillsN, 'fill')}`} />
          <Tile l="Win rate" v={fPct(s.winRate)} d={`95% range ${fPct(s.winLo, 0)}–${fPct(s.winHi, 0)}`} />
          <Tile l="Expectancy" v={fR(s.exp)} c={cls(s.exp)} d={`95% range ${fRange(s.expLo, s.expHi)}`} />
          <Tile l="Profit factor" v={fNum(s.pf)} c={s.pf >= 1 ? 'pos' : 'neg'} d={`avg win ${fR(s.avgWin)} · avg loss ${fR(-s.avgLoss)}`} />
          <Tile l="Net result" v={fR(s.netR, 1)} c={cls(s.netR)} d={`payoff ${fNum(s.payoff)} : 1`} />
          <Tile l="Max drawdown" v={fR(-s.maxDD, 1)} c="neg" d={`current ${fR(-s.curDD, 1)}`} />
        </Tiles>

        <Card title="Risk-adjusted returns" sub="in R · per trade, or annualised from daily R · 95% bootstrap ranges">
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
        </Card>

        <Card title="What these numbers say">
          <Explain s={s} ra={ra} m={m} fillsN={fillsN} />
        </Card>

        {(m.pending.length > 0 || m.noR.length > 0) && (
          <Card>
            {m.pending.length > 0 && (
              <div className="set-row">
                <div><div className="t">{plural(m.pending.length, 'trade')} waiting for confirmations and a screenshot</div>
                  <div className="h">Tag-based statistics only use trades with context. Completing them takes a few seconds each.</div></div>
                <button className="btn" onClick={() => openEntry(m.pending[0].decision_id)}>Complete next</button>
              </div>
            )}
            {m.noR.length > 0 && (
              <div className="set-row">
                <div><div className="t">{plural(m.noR.length, 'closed trade')} without a measurable R</div>
                  <div className="h">These had no stop loss at entry (or the import could not recover one), so their risk is unknown. They are left out of every R statistic.</div></div>
                <button className="btn ghost" onClick={() => openReview(m.noR[m.noR.length - 1].id)}>Review</button>
              </div>
            )}
          </Card>
        )}

        <div className="grid2">
          <Card title="Equity curve" sub="cumulative R, by decision">{eqCfg ? <ChartView config={eqCfg} height={280} /> : <Empty>No closed trades with R yet.</Empty>}</Card>
          <Card title="R-multiple distribution" sub="decisions per outcome">{distCfg ? <ChartView config={distCfg} height={280} /> : <Empty>—</Empty>}</Card>
        </div>

        <Card title="Consistency check" sub={`expectancy with 95% range · greyed below ${minN} trades`}>
          <div className="two">
            <div><div className="subhead">By account (fills)</div><Slices rows={byAccount} minN={minN} label={r => accountLabel(m.acctById.get(r.key))} /></div>
            <div><div className="subhead">By market (decisions)</div><Slices rows={byMarket} minN={minN} /></div>
          </div>
          <div className="implic">
            The same method should perform the same everywhere. A large gap between accounts or markets with overlapping ranges is noise;
            a gap with clearly separated ranges points to execution or broker differences (spread, slippage, commission), not a different edge <span className="tagline inf">inference</span>.
            See <a className="link" onClick={() => setPage('execution')}>execution</a> for costs per account.
          </div>
        </Card>

        <Card title="Open trades" sub={`${m.open.length} open`}>
          {m.open.length === 0 ? <div className="note">No open positions.</div> : (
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
          )}
        </Card>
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
