import React, { useMemo } from 'react';
import { growthPerTrade, medianDD, mean } from '../../shared/stats.js';
import { exposureLegs } from '../../shared/symbols.js';
import { decisionRisk, concurrency } from '../../shared/decisions.js';
import { fR, fPct, fDate, cls, accountLabel, plural, isNum, api } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, ChartView, useColors, axis, legend, NumField, Inference, VerdictBadge, VerdictBanner, ProgressBar, DetailsCard } from '../components/ui.jsx';

export default function Sizing({ m, reload, setPage }) {
  const c = useColors();
  const { N } = m.settings;
  const rec = m.rec;
  const rs = m.allRs;

  const curves = useMemo(() => {
    if (rs.length < 5) return null;
    const maxF = Math.max(rec.kPoint * 1.4, rec.perTrade * 4, 1);
    const fs = Array.from({ length: 30 }, (_, i) => maxF * (i + 1) / 30);
    const g = fs.map(f => ({ x: f, y: (Math.exp(100 * growthPerTrade(rs, f)) - 1) * 100 })).filter(p => isFinite(p.y));
    const d = fs.map(f => ({ x: f, y: medianDD(rs, f) }));
    return { g, d };
  }, [rs, rec.kPoint, rec.perTrade]);

  const chart = (pts, label, yTitle) => {
    const top = Math.max(...pts.map(p => p.y), 1) * 1.05, bottom = Math.min(0, ...pts.map(p => p.y));
    const v = (x, col, lbl, dash) => ({ label: lbl, data: [{ x, y: bottom }, { x, y: top }], borderColor: col, borderWidth: 1.5, borderDash: dash, pointRadius: 0, showLine: true });
    return { type: 'scatter', data: { datasets: [
      { label, data: pts, borderColor: c.text, borderWidth: 2, pointRadius: 0, showLine: true },
      v(rec.perTrade, c.gold, 'Your safe size', [5, 4]),
      ...(rec.kPoint > 0 ? [v(rec.kPoint, c.neg, 'Too risky (full Kelly)', [2, 3])] : []),
    ] }, options: { plugins: { legend: legend(c), tooltip: { callbacks: { label: x => `${x.dataset.label}: risk ${x.parsed.x.toFixed(2)}% → ${x.parsed.y.toFixed(1)}%` } } },
      scales: { x: axis(c, { type: 'linear', title: 'Risk per trade (%)', grid: { display: false } }), y: axis(c, { title: yTitle, min: bottom }) } } };
  };
  const gCfg = useMemo(() => curves && chart(curves.g, 'Expected growth', '% per 100 trades'), [curves, c]); // eslint-disable-line react-hooks/exhaustive-deps -- curves already follows rec
  const dCfg = useMemo(() => curves && chart(curves.d, 'Typical worst dip', '% per 100 trades'), [curves, c]); // eslint-disable-line react-hooks/exhaustive-deps -- curves already follows rec

  const summary = useMemo(() => {
    if (rs.length < 5 || !rec.confirmed) return null;
    const gK = growthPerTrade(rs, rec.kPoint), g1 = growthPerTrade(rs, rec.perTrade), gN = growthPerTrade(rs, rec.halfK);
    return { share1: g1 / gK * 100, shareN: gN / gK * 100, dd1: medianDD(rs, rec.perTrade), ddN: medianDD(rs, rec.halfK) };
  }, [rs, rec]);

  const measured = useMemo(() => {
    const recent = m.trades.filter(t => t.risk_pct != null && t.source === 'ea').slice(-50);
    return recent.length ? { avg: mean(recent.map(t => t.risk_pct)), n: recent.length } : null;
  }, [m.trades]);

  // ---------- live exposure ----------
  const live = useMemo(() => m.accounts.filter(a => a.active).map(a => {
    const open = m.open.filter(t => t.account_id === a.id);
    return { a, open, ideas: new Set(open.map(t => t.decision_id ?? 't' + t.id)).size, risk: open.reduce((s, t) => s + (t.risk_pct || 0), 0) };
  }).filter(x => x.open.length || m.trades.some(t => t.account_id === x.a.id)), [m.accounts, m.open, m.trades]);

  const openDecisions = useMemo(() => {
    const g = new Map();
    for (const t of m.open) { const k = t.decision_id ?? 't' + t.id; if (!g.has(k)) g.set(k, []); g.get(k).push(t); }
    return [...g.values()];
  }, [m.open]);

  const legs = useMemo(() => {
    const map = new Map();
    for (const fills of openDecisions) {
      const t = fills[0];
      const risk = decisionRisk(fills);
      for (const [ccy, sign] of exposureLegs(t.symbol_norm, t.direction)) {
        const key = ccy + (sign > 0 ? '+' : '-');
        if (!map.has(key)) map.set(key, { ccy, sign, items: [], risk: 0 });
        const e = map.get(key); e.items.push(`${t.direction === 'long' ? 'long' : 'short'} ${t.symbol_norm}`); e.risk += risk;
      }
    }
    return [...map.values()].sort((a, b) => b.items.length - a.items.length || b.risk - a.risk);
  }, [openDecisions]);

  // ---------- history ----------
  const hist = useMemo(() => {
    const conc = concurrency(m.trades);
    const days = 90, dayMax = [], labels = [];
    let overDays = 0;
    for (let i = days - 1; i >= 0; i--) {
      const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() - i);
      const d1 = d0.getTime() + 86400000;
      const counts = m.trades.filter(t => t.open_time >= d0.getTime() && t.open_time < d1).map(t => conc.get(t.id)?.count || 0);
      const mx = counts.length ? Math.max(...counts) : 0;
      dayMax.push(mx); labels.push(d0.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }));
      if (mx > N) overDays++;
    }
    let peakCount = 0, peakRisk = 0;
    for (const v of conc.values()) { peakCount = Math.max(peakCount, v.count); peakRisk = Math.max(peakRisk, v.risk); }
    const over = m.trades.filter(t => t.status === 'closed' && t.r_multiple != null && (conc.get(t.id)?.count || 0) > N);
    return { dayMax, labels, overDays, peakCount, peakRisk, overN: over.length, overR: over.length ? mean(over.map(t => t.r_multiple)) : NaN };
  }, [m.trades, N]);
  const histCfg = useMemo(() => ({
    data: { labels: hist.labels, datasets: [
      { type: 'bar', label: 'Most open at once (any account)', data: hist.dayMax, backgroundColor: hist.dayMax.map(v => (v > N ? c.neg : c.pos)), borderRadius: 2 },
      { type: 'line', label: 'N', data: hist.dayMax.map(() => N), borderColor: c.gold, borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0 },
    ] },
    options: { plugins: { legend: { display: false } }, scales: { x: axis(c, { ticks: { maxTicksLimit: 10 }, grid: { display: false } }), y: axis(c, { min: 0, ticks: { stepSize: 1 } }) } },
  }), [hist, N, c]);

  const change = m.prevRec && rs.length ? rec.perTrade - m.prevRec.perTrade : NaN;
  const maxOpenRisk = live.length ? Math.max(0, ...live.map(x => x.risk)) : 0;
  const anyOver = live.some(x => x.ideas > N || x.risk > rec.budget * 1.0001);

  return (
    <>
      <PageHead
        title="Am I using my edge efficiently?"
        right={(
          <VerdictBadge
            cls={rec.confirmed ? 'pos' : 'mid'}
            label={rec.confirmed ? `Recommended ${fPct(rec.perTrade, 2)}/trade` : `Test size ${fPct(rec.perTrade, 2)}/trade`}
            tag="inference"
          />
        )}
      >
        Sizing from the cautious end of the Kelly range: half of cautious Kelly is the total risk budget per account, divided by N, the most trades held at once.
        Recommendations use closed decisions from the start date below, regardless of the global filter.
      </PageHead>

      <div className="stack">
        <div className="card toolbar-card">
          <div className="controls">
            <NumField label="Max concurrent (N)" value={N} min={1} step={1} width={84} onCommit={v => api.setSettings({ N: Math.round(v) }).then(reload)} />
            <NumField label="Test size (%)" value={m.settings.testSize} min={0.01} step={0.05} width={84} onCommit={v => api.setSettings({ testSize: v }).then(reload)} />
            <div className="field">
              <label>Use decisions from</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input className="input" type="date" value={m.settings.sizingFrom || ''} max={new Date().toISOString().slice(0, 10)} style={{ width: 145 }}
                  onChange={e => api.setSettings({ sizingFrom: e.target.value }).then(reload)} />
                {m.settings.sizingFrom && <button className="link" onClick={() => api.setSettings({ sizingFrom: '' }).then(reload)}>all trades</button>}
              </div>
            </div>
          </div>
          <div className="note" style={{ maxWidth: 420 }}>
            {m.sizedFrom != null
              ? <>{plural(rs.length, 'closed decision')} from {fDate(m.sizedFrom)} (of {m.allDecisionCount}).</>
              : <>All {plural(rs.length, 'closed decision')}.</>}
            {m.sizedFrom != null && rs.length < m.settings.minSample && <span className="warn"> Under min sample ({m.settings.minSample}): test size applies.</span>}
          </div>
        </div>

        <VerdictBanner
          tone={anyOver ? 'neg' : rec.confirmed ? 'pos' : 'mid'}
          title={anyOver
            ? `Open exposure is over your ${fPct(rec.budget, 2)} safety budget`
            : rec.confirmed
              ? `Safe risk: ${fPct(rec.perTrade, 2)} per trade (up to ${N} trades open at once)`
              : `Use test size (${fPct(rec.perTrade, 2)} per trade) until your edge is confirmed`}
          tag={rec.confirmed ? 'inference' : 'certain'}
        >
          {rec.confirmed ? (
            <>
              Risking <b>{fPct(rec.perTrade, 2)}</b> per trade keeps your total risk under <b>{fPct(rec.budget, 2)}</b> even with all {N} slots open
              {summary ? <>, capturing about <b>{summary.share1.toFixed(0)}%</b> of maximum growth with about half the rollercoaster (typical worst dip around <b>−{summary.dd1.toFixed(1)}%</b> per 100 trades)</> : ''}.
              {measured && measured.avg > rec.perTrade * 1.1 && <> Your recent trades averaged <b>{fPct(measured.avg, 2)}</b>, which is above this target.</>}
              {' '}<button className="link" style={{ padding: 0 }} onClick={() => setPage('ruin')}>Test exact ruin odds →</button>
            </>
          ) : (
            <>
              Because your edge isn't proven yet across {plural(rs.length, 'decision')}, Ledger uses a small fixed <b>test size of {fPct(rec.perTrade, 2)}</b> per trade to protect your capital while you gather data.
              {' '}<button className="link" style={{ padding: 0 }} onClick={() => setPage('ruin')}>See risk of ruin →</button>
            </>
          )}
        </VerdictBanner>

        <div className="hero-kpis cols-4">
          <div className="kpi kpi-accent">
            <div className="l">Safe risk per trade</div>
            <div className={'v ' + (rec.confirmed ? 'pos' : 'mid')}>{fPct(rec.perTrade, 2)}</div>
            <div className="d">
              {rec.confirmed ? `total budget ÷ ${N} slots` : 'test size (edge unconfirmed)'}
              {isNum(change) ? ` · ${(change >= 0 ? '+' : '−') + Math.abs(change).toFixed(2)} pts vs last mo` : ''}
            </div>
          </div>
          <div className="kpi">
            <div className="l">Max total risk ({N} slots)</div>
            <div className="v">{fPct(rec.budget, 2)}</div>
            <div className="d">
              {rec.confirmed ? `half of cautious limit ${fPct(rec.kLo, 1)}` : `test size × ${N} slots`}
            </div>
          </div>
          <div className="kpi">
            <div className="l">Open right now</div>
            <div className={'v ' + (anyOver ? 'neg' : openDecisions.length ? 'pos' : '')}>{fPct(maxOpenRisk, 2)}</div>
            <ProgressBar value={maxOpenRisk} max={rec.budget || 1} tone={anyOver ? 'neg' : 'pos'} />
            <div className="d">{plural(openDecisions.length, 'open trade')} · peak account vs {fPct(rec.budget, 2)}</div>
          </div>
          <div className="kpi">
            <div className="l">Actual risk taken</div>
            <div className={'v ' + (measured && measured.avg > rec.perTrade * 1.1 ? 'neg' : '')}>{measured ? fPct(measured.avg, 2) : '—'}</div>
            <div className="d">{measured ? `avg of last ${measured.n} EA trades · ${rs.length} sized` : `from EA trades · ${rs.length} sized`}</div>
          </div>
        </div>

        <Card title="Growth vs bumpy ride" sub="how much bigger risk grows your account — and how much deeper the dips get">
          {curves ? (
            <div className="two">
              <div className="card inset"><div className="subhead">Expected growth (per 100 trades)</div><ChartView config={gCfg} height={250} /></div>
              <div className="card inset"><div className="subhead">Typical worst dip (per 100 trades)</div><ChartView config={dCfg} height={250} /></div>
            </div>
          ) : <Empty>Needs at least 5 closed decisions with R.</Empty>}
          {summary && (
            <div className="implic">
              Holding one trade at <b>{fPct(rec.perTrade, 2)}</b> captures about <b>{summary.share1.toFixed(0)}%</b> of full-Kelly growth, with a median max drawdown of about <b>{summary.dd1.toFixed(1)}%</b> per 100 trades.
              With all {N} slots filled ({fPct(rec.halfK, 2)} total), expected growth is <b>{summary.shareN.toFixed(0)}%</b> of full Kelly and median drawdown is <b>{summary.ddN.toFixed(1)}%</b> <Inference />.
              {measured && measured.avg > rec.perTrade * 1.1 ? ' Your measured risk per trade is above the recommendation, so real drawdowns will run deeper than shown.' : ''}
            </div>
          )}
          {curves && <div className="note" style={{ marginTop: 10 }}>See exact chance of ruin and drawdown depths: <button className="link" onClick={() => setPage('ruin')}>Risk of ruin &amp; drawdown →</button></div>}
        </Card>

        <div className="two">
          <Card title="Concurrent exposure by account" sub="live % of each account vs budget">
            {live.length === 0 ? <div className="note">No accounts yet.</div> : (
              <div className="scroll">
                <table>
                  <thead><tr><th>Account</th><th className="num">Open</th><th className="num">Risk</th><th style={{ minWidth: 90 }}>Budget</th><th>Status</th></tr></thead>
                  <tbody>{live.map(({ a, open, ideas, risk }) => {
                    const overN = ideas > N, overB = risk > rec.budget * 1.0001;
                    return (
                      <tr key={a.id}>
                        <td>{accountLabel(a)}</td>
                        <td className={'num ' + (overN ? 'neg' : '')} title={ideas !== open.length ? `${open.length} fills` : undefined}>{ideas}/{N}</td>
                        <td className={'num ' + (overB ? 'neg' : '')}>{fPct(risk, 2)}</td>
                        <td><ProgressBar value={risk} max={rec.budget || 1} tone={overN || overB ? 'neg' : open.length ? 'pos' : 'muted'} /></td>
                        <td>{overN || overB ? <span className="neg">over {overN ? 'N' : 'budget'}</span> : open.length ? <span className="pos">within limits</span> : <span className="muted">flat</span>}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Stacked currency & idea exposure" sub="correlated directional bets open now">
            <div className="subhead" style={{ marginTop: 0 }}>By currency leg</div>
            {legs.length === 0 ? <div className="note">No open positions right now.</div> : (
              <table className="mini">
                <thead><tr><th>Exposure</th><th>From open ideas</th><th className="num">Risk</th></tr></thead>
                <tbody>{legs.map(l => (
                  <tr key={l.ccy + l.sign}>
                    <td>
                      <span className={l.items.length > 1 ? 'warn' : ''}>{l.sign > 0 ? 'long' : 'short'} {l.ccy}</span>
                      {l.items.length > 1 && <span className="flag" style={{ marginLeft: 6 }}>×{l.items.length}</span>}
                    </td>
                    <td style={{ whiteSpace: 'normal' }}>{l.items.join(', ')}</td>
                    <td className="num">{fPct(l.risk, 2)}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
            <div className="subhead">Open decisions (one idea = one exposure)</div>
            {openDecisions.length === 0 ? <div className="note">Nothing open.</div> : (
              <table>
                <thead><tr><th>Idea</th><th>Accounts</th><th className="num">Max risk</th></tr></thead>
                <tbody>{openDecisions.map(f => (
                  <tr key={f[0].id}>
                    <td><span className={'dir ' + f[0].direction}>{f[0].direction}</span> {f[0].symbol_norm}</td>
                    <td style={{ whiteSpace: 'normal' }}>{[...new Set(f.map(x => accountLabel(m.acctById.get(x.account_id))))].join(', ')}</td>
                    <td className="num">{fPct(decisionRisk(f), 2)}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Card>
        </div>

        <Card title="Concurrent exposure history" sub="Kelly assumes independent bets">
          <Tiles>
            <Tile l="Most open at once" v={hist.peakCount} c={hist.peakCount > N ? 'neg' : 'pos'} d="on one account" />
            <Tile l="Peak open risk" v={fPct(hist.peakRisk, 2)} c={hist.peakRisk > rec.budget ? 'neg' : ''} d="sum of actual risk, one account" />
            <Tile l="Days over N (last 90)" v={hist.overDays} c={hist.overDays ? 'neg' : ''} />
            <Tile l="Trades taken over N" v={hist.overN ? fR(hist.overR) : '—'} c={cls(hist.overR)} d={`${plural(hist.overN, 'trade')}, avg R`} />
          </Tiles>
          <div className="subhead">Most trades open at once per day, last 90 days — red where N was exceeded</div>
          <ChartView config={histCfg} height={190} />
        </Card>

        <DetailsCard
          title="Full sizing numbers & how Kelly applies"
          preview={`Cautious Kelly ${fPct(rec.kLo, 1)} · 90% range ${fPct(rec.kLo, 1)}–${fPct(rec.kHi, 1)} · used across Ledger`}
        >
          <Tiles>
            <Tile l="Full Kelly (point)" v={fPct(rec.kPoint, 1)} d={`90% range ${fPct(rec.kLo, 1)}–${fPct(rec.kHi, 1)}`} />
            <Tile l="Cautious Kelly" v={fPct(rec.kLo, 1)} d="low end of 90% range" />
            <Tile l="Recommended / trade" v={fPct(rec.perTrade, 2)} c={rec.confirmed ? 'pos' : 'mid'} d={rec.confirmed ? `half of cautious ÷ ${N}` : 'fixed test size'} />
          </Tiles>
          <div className="note">
            This recommendation powers the sidebar readout, entry prompt warning, planned risk saved on new trades, Returns, Risk of ruin, account flip odds, and Ask AI. Correlated trades held together behave like one larger bet — use the stacked currency table above to avoid unknowingly doubling a bet. <Inference />
          </div>
        </DetailsCard>
      </div>
    </>
  );
}
