import React, { useMemo, useState } from 'react';
import { summarize } from '../../shared/stats.js';
import { fR, fPct, fNum, fMoney, fRange, cls, accountLabel, plural, fDateTime, eaStatus, isArchived } from '../lib.js';
import { Card, PageHead, Empty, ChartView, useColors, axis, VerdictBadge, MiniCI } from '../components/ui.jsx';
import { equityConfig, drawdownConfig, verticalFill } from '../components/charts.js';
import FlipCards from '../components/Flip.jsx';

// Per-account view: the only place dollar figures appear, since accounts differ in size and currency.
export default function Accounts({ m, now }) {
  const c = useColors();
  const [pick, setSel] = useState(null);
  const [rMode, setRMode] = useState('eq');
  const [showArchived, setShowArchived] = useState(() => !m.liveAccounts.length);
  const terms = eaStatus(m.terminals, now);
  const rows = showArchived ? [...m.liveAccounts, ...m.archivedAccounts] : m.liveAccounts;
  const sel = rows.some(x => x.id === pick) ? pick : rows[0]?.id ?? null;
  const a = m.acctById.get(sel);
  const all = m.allTrades || m.trades;
  const ts = useMemo(() => all.filter(t => !t.archived && t.account_id === sel && t.status === 'closed').sort((x, y) => (x.close_time ?? 0) - (y.close_time ?? 0)), [all, sel]);
  const leftOut = isArchived(a) && m.settings.archivedInStats === false;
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
      { data: [...pts], borderColor: c.gold, backgroundColor: ctx => verticalFill(ctx.chart, c.gold), fill: 'start', pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.15 }] },
      options: { interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: k => fMoney(k.parsed.y, a?.currency).replace('+', '') } } },
        scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false } }), y: axis(c, { title: firstBal ? `Balance (${a?.currency || ''})` : `Net P/L (${a?.currency || ''})` }) } } };
  }, [ts, c, a]);
  const eqCfg = useMemo(() => (rs.length ? equityConfig(rs, c, { label: 'R' }) : null), [rs, c]);
  const ddCfg = useMemo(() => (rs.length ? drawdownConfig(rs, c) : null), [rs, c]);

  if (!m.accounts.length) {
    return (
      <>
        <PageHead title="Accounts" right={<VerdictBadge cls="muted" label="No accounts" />} />
        <Card><Empty>Accounts appear automatically the first time the EA sends a trade, or when you import a history file.</Empty></Card>
      </>
    );
  }

  const connectedN = terms.filter(t => t.connected).length;

  return (
    <>
      <PageHead
        title="Accounts"
        right={(
          <VerdictBadge
            cls={connectedN > 0 ? 'pos' : 'muted'}
            label={`${plural(m.liveAccounts.length, 'active account')}${connectedN ? ` · ${connectedN} live` : ''}`}
          />
        )}
      >
        Dollar results, balance curves, and each account's own R statistics (counted per fill). Every other screen combines accounts in R.
      </PageHead>

      <div className="stack">
        <Card title="Accounts" sub="click any row to inspect below">
          <div className="scroll">
            <table className="rows-click">
              <thead><tr><th>Account</th><th>Broker</th><th>Login</th><th>Type</th><th>Ccy</th><th className="num">Balance</th><th className="num">Trades</th><th>EA</th><th>Status</th></tr></thead>
              <tbody>{rows.map(x => {
                const t = terms.find(tm => tm.account_id === x.id);
                return (
                  <tr key={x.id} className={(x.id === sel ? 'sel' : '') + (isArchived(x) ? ' archived' : '')} onClick={() => setSel(x.id)}>
                    <td>{accountLabel(x)}</td><td className="muted trunc">{x.broker || '—'}</td><td title={x.server || ''}>{x.login}</td>
                    <td>{x.trade_mode || '—'}</td><td>{x.currency || '—'}</td>
                    <td className="num">{x.balance != null ? x.balance.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—'}</td><td className="num">{x.trade_count}</td>
                    <td>{t ? <span className="conn"><span className={'dot ' + (t.connected ? 'on' : 'off')} />{t.connected ? 'connected' : 'last seen ' + fDateTime(t.last_seen)}</span> : <span className="muted">never</span>}</td>
                    <td>{isArchived(x) ? 'archived' : 'in use'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <div className="note" style={{ marginTop: 10 }}>
            {m.archivedAccounts.length > 0 && <><button className="link" style={{ paddingLeft: 0 }} onClick={() => setShowArchived(!showArchived)}>
              {showArchived ? '▾ Hide' : '▸ Show'} archived accounts ({m.archivedAccounts.length})</button>{' · '}</>}
            Rename or archive accounts in Settings → Accounts.
          </div>
        </Card>

        {a && (
          <>
            {isArchived(a) && <div className="note">{accountLabel(a)} is archived. Its trades {leftOut ? 'are left out of' : 'still count in'} the statistics (Settings → Accounts).</div>}
            <FlipCards m={m} a={a} now={now} c={c} />
            <div className="hero-kpis cols-4">
              <div className="kpi kpi-accent">
                <div className="l">Net P/L · {accountLabel(a)}</div>
                <div className={'v ' + cls(net)}>{fMoney(net, a.currency)}</div>
                <div className="d">{plural(ts.length, 'closed fill')} · costs {fMoney(-costs, a.currency)}</div>
              </div>
              <div className="kpi">
                <div className="l">Expectancy (fills)</div>
                <div className={'v ' + cls(s.exp)}>{fR(s.exp)}</div>
                <MiniCI exp={s.exp} lo={s.expLo} hi={s.expHi} />
                <div className="d">95% {fRange(s.expLo, s.expHi)} · n={s.n}</div>
              </div>
              <div className="kpi">
                <div className="l">Win rate &amp; PF</div>
                <div className="v">{fPct(s.winRate)}</div>
                <div className="d">95% {fPct(s.winLo, 0)}–{fPct(s.winHi, 0)} · PF {fNum(s.pf)}</div>
              </div>
              <div className="kpi">
                <div className="l">Max drawdown (R)</div>
                <div className="v neg">{s.n ? fR(-s.maxDD, 1) : '—'}</div>
                <div className="d">{s.n ? (s.curDD > 0 ? `current ${fR(-s.curDD, 1)}` : 'at equity high') : 'no fills with R'}</div>
              </div>
            </div>

            <div className="two">
              <Card title={`${accountLabel(a)} balance`} sub={a.currency}>{balCfg ? <ChartView config={balCfg} height={260} /> : <Empty>No closed trades.</Empty>}</Card>
              <Card
                title={rMode === 'dd' ? 'Drawdown curve in R' : 'Equity curve in R'}
                sub={(
                  <div className="head-right">
                    <span>{s.n} fills · {rMode === 'dd' ? `max ${fR(-s.maxDD, 1)}` : fR(s.netR, 1)}</span>
                    <div className="seg sm">
                      <button className={rMode === 'eq' ? 'on' : ''} onClick={() => setRMode('eq')}>Cumulative R</button>
                      <button className={rMode === 'dd' ? 'on' : ''} onClick={() => setRMode('dd')}>Drawdown</button>
                    </div>
                  </div>
                )}
              >
                {rMode === 'dd' ? (ddCfg ? <ChartView config={ddCfg} height={260} /> : <Empty>No trades with R.</Empty>)
                  : (eqCfg ? <ChartView config={eqCfg} height={260} /> : <Empty>No trades with R.</Empty>)}
              </Card>
            </div>
          </>
        )}
      </div>
    </>
  );
}
