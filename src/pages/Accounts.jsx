import React, { useMemo, useState } from 'react';
import { summarize } from '../../shared/stats.js';
import { api, fR, fPct, fNum, fMoney, fRange, cls, accountLabel, plural, fDateTime, eaStatus } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis } from '../components/ui.jsx';
import { equityConfig } from '../components/charts.js';

// Per-account view: the only place dollar figures appear, since accounts differ in size and currency.
export default function Accounts({ m, now, reload }) {
  const c = useColors();
  const [sel, setSel] = useState(m.accounts[0]?.id ?? null);
  const terms = eaStatus(m.terminals, now);
  const a = m.acctById.get(sel);
  const ts = useMemo(() => m.trades.filter(t => t.account_id === sel && t.status === 'closed').sort((x, y) => (x.close_time ?? 0) - (y.close_time ?? 0)), [m.trades, sel]);
  const rs = useMemo(() => ts.filter(t => t.r_multiple != null).map(t => t.r_multiple), [ts]);
  const s = useMemo(() => summarize(rs, { B: 3000 }), [rs]);
  const net = ts.reduce((x, t) => x + (t.net_pnl || 0), 0);
  const costs = ts.reduce((x, t) => x + (t.commission || 0) + (t.swap || 0) + (t.fee || 0), 0);

  const balCfg = useMemo(() => {
    if (!ts.length) return null;
    const firstBal = ts.find(t => t.balance_at_entry)?.balance_at_entry;
    const start = firstBal ?? 0;
    let b = start;
    const pts = ts.map(t => (b += t.net_pnl || 0));
    return { type: 'line', data: { labels: ts.map(t => new Date(t.close_time).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })), datasets: [
      { data: [...pts], borderColor: c.gold, backgroundColor: c.gold + '22', fill: 'start', pointRadius: 0, borderWidth: 2, tension: 0.15 }] },
      options: { interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: k => fMoney(k.parsed.y, a?.currency).replace('+', '') } } },
        scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false } }), y: axis(c, { title: firstBal ? `Balance (${a?.currency || ''})` : `Net P/L (${a?.currency || ''})` }) } } };
  }, [ts, c, a]);
  const eqCfg = useMemo(() => (rs.length ? equityConfig(rs, c, { label: 'R' }) : null), [rs, c]);

  if (!m.accounts.length) return (<><PageHead title="Accounts" /><Card><Empty>Accounts appear automatically the first time the EA sends a trade, or when you import a history file.</Empty></Card></>);

  return (
    <>
      <PageHead title="Accounts">Dollar results, balance and each account's own R statistics (counted per fill). Every other screen combines all accounts in R.</PageHead>
      <div className="stack">
        <Card>
          <div className="scroll">
            <table className="rows-click">
              <thead><tr><th>Account</th><th>Broker</th><th>Login</th><th>Type</th><th>Ccy</th><th className="num">Balance</th><th className="num">Trades</th><th>EA</th><th>Status</th></tr></thead>
              <tbody>{m.accounts.map(x => {
                const t = terms.find(tm => tm.account_id === x.id);
                return (
                  <tr key={x.id} className={x.id === sel ? 'sel' : ''} onClick={() => setSel(x.id)}>
                    <td>{accountLabel(x)}</td><td className="muted trunc">{x.broker || '—'}</td><td title={x.server || ''}>{x.login}</td>
                    <td>{x.trade_mode || '—'}</td><td>{x.currency || '—'}</td>
                    <td className="num">{x.balance != null ? x.balance.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—'}</td><td className="num">{x.trade_count}</td>
                    <td>{t ? <span className="conn"><span className={'dot ' + (t.connected ? 'on' : 'off')} />{t.connected ? 'connected' : 'last seen ' + fDateTime(t.last_seen)}</span> : <span className="muted">never</span>}</td>
                    <td>{x.active ? 'active' : <span className="muted">inactive</span>}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <div className="note" style={{ marginTop: 10 }}>Rename accounts or mark them inactive in Settings → Accounts.</div>
        </Card>

        {a && (
          <>
            <Tiles big>
              <Tile l="Net P/L" v={fMoney(net, a.currency)} c={cls(net)} d={`${plural(ts.length, 'closed trade')}`} />
              <Tile l="Costs paid" v={fMoney(costs, a.currency)} c="neg" d="commission, swap, fees" />
              <Tile l="Expectancy" v={fR(s.exp)} c={cls(s.exp)} d={`95% range ${fRange(s.expLo, s.expHi)} · n=${s.n}`} />
              <Tile l="Win rate" v={fPct(s.winRate)} d={`95% ${fPct(s.winLo, 0)}–${fPct(s.winHi, 0)}`} />
              <Tile l="Profit factor" v={fNum(s.pf)} c={s.pf >= 1 ? 'pos' : 'neg'} />
              <Tile l="Max drawdown" v={fR(-s.maxDD, 1)} c="neg" d={`current ${fR(-s.curDD, 1)}`} />
            </Tiles>
            <div className="two">
              <Card title={`${accountLabel(a)} balance`} sub={a.currency}>{balCfg ? <ChartView config={balCfg} height={260} /> : <Empty>No closed trades.</Empty>}</Card>
              <Card title="Equity curve in R" sub="this account's fills">{eqCfg ? <ChartView config={eqCfg} height={260} /> : <Empty>No trades with R.</Empty>}</Card>
            </div>
          </>
        )}
      </div>
    </>
  );
}
