import React, { useEffect, useMemo, useState } from 'react';
import { api, fR, fPct, fPrice, fDate, fDateTime, fDuration, fMoney, cls, accountLabel, shotUrl, isNum, EXIT_LABEL, plural, CONFIDENCE_OPTIONS } from '../lib.js';
import { Card, PageHead, Empty, Chips, ShotDrop, Lightbox } from '../components/ui.jsx';
import { JOURNAL_TIMEFRAMES } from '../../shared/symbols.js';

const PAGE = 50;

export default function Review({ m, reviewId, setReviewId, openEntry, openExit, toast }) {
  const [sort, setSort] = useState({ k: 'open_time', dir: -1 });
  const [show, setShow] = useState('all');
  const [pageN, setPageN] = useState(1);
  const [day, setDay] = useState(null);

  const rows = useMemo(() => {
    let r = m.filtered;
    if (show === 'pending') r = r.filter(t => t.context === 'pending');
    if (show === 'open') r = r.filter(t => t.status === 'open');
    if (show === 'noctx') r = r.filter(t => t.context === 'none');
    if (day) r = r.filter(t => new Date(t.open_time).toDateString() === day);
    const k = sort.k;
    // empty values always last; text compared as text, numbers as numbers; ties newest first
    const cmp = (x, y) => (typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y);
    return [...r].sort((a, b) => {
      const x = a[k] ?? null, y = b[k] ?? null;
      if (x == null || y == null) return x == null && y == null ? b.id - a.id : x == null ? 1 : -1;
      return cmp(x, y) * sort.dir || b.id - a.id;
    });
  }, [m.filtered, sort, show, day]);

  useEffect(() => { if (reviewId == null && rows.length) setReviewId(rows[0].id); }, [reviewId, rows, setReviewId]);
  const th = (k, label, num) => <th className={'sortable' + (num ? ' num' : '')} onClick={() => setSort(s => ({ k, dir: s.k === k ? -s.dir : -1 }))}>{label}{sort.k === k ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</th>;

  return (
    <>
      <PageHead title="Trade review">Every trade with its screenshot, confirmations and notes. Click a row in the log to open it.</PageHead>
      <div className="stack">
        {reviewId != null ? <Detail key={reviewId} id={reviewId} m={m} openEntry={openEntry} openExit={openExit} toast={toast} /> : <Card><Empty>No trades yet.</Empty></Card>}
        <div className="grid2 log-cal">
          <Card title="Trade log" sub={`${rows.length} of ${m.trades.length} fills`}>
            <div className="controls" style={{ marginBottom: 10 }}>
              <div className="seg">
                {[['all', 'All'], ['pending', `Incomplete (${m.filtered.filter(t => t.context === 'pending').length})`], ['open', 'Open'], ['noctx', 'No context']].map(([k, l]) =>
                  <button key={k} className={show === k ? 'on' : ''} onClick={() => { setShow(k); setPageN(1); }}>{l}</button>)}
              </div>
              {day && <button className="link" onClick={() => setDay(null)}>showing {day} · clear</button>}
            </div>
            <div className="scroll">
              <table className="rows-click log">
                <thead><tr>{th('open_time', 'Opened')}{th('symbol_norm', 'Instrument')}<th>Dir</th><th>Account</th>{th('timeframe', 'TF')}<th>Setup</th>{th('exit_type', 'Exit')}{th('r_multiple', 'R', true)}<th></th></tr></thead>
                <tbody>
                  {rows.slice(0, pageN * PAGE).map(t => (
                    <tr key={t.id} className={t.id === reviewId ? 'sel' : ''} onClick={() => setReviewId(t.id)}>
                      <td>{fDateTime(t.open_time)}</td><td>{t.symbol_norm}</td><td><span className={'dir ' + t.direction}>{t.direction}</span></td>
                      <td className="muted trunc">{accountLabel(m.acctById.get(t.account_id))}</td><td>{t.timeframe || '—'}</td>
                      <td className="trunc">{t.setup || <span className="muted">—</span>}</td>
                      <td>{t.status === 'open' ? <span className="flag open">open</span> : EXIT_LABEL[t.exit_type] || '—'}</td>
                      <td className={'num ' + cls(t.r_multiple)}>{fR(t.r_multiple)}</td>
                      <td>{t.context === 'pending' ? <span className="flag" title="Needs confirmations / screenshot">!</span> : t.context === 'none' ? <span className="flag ghost" title="Imported without context">imp</span> : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > pageN * PAGE && <div style={{ textAlign: 'center', marginTop: 10 }}><button className="btn ghost small" onClick={() => setPageN(n => n + 1)}>Show more</button></div>}
          </Card>
          <Calendar trades={m.filtered} day={day} setDay={setDay} />
        </div>
      </div>
    </>
  );
}

function Detail({ id, m, openEntry, openExit, toast }) {
  const [d, setD] = useState(null);
  const [shot, setShot] = useState(0);
  const [zoom, setZoom] = useState(null);
  const [edit, setEdit] = useState(false);
  const t = m.trades.find(x => x.id === id);
  useEffect(() => { api.tradeDetail(id).then(setD); }, [id, t?.updated_at]);
  if (!t) return null;
  const shots = t.screenshots;
  const cur = shots[Math.min(shot, shots.length - 1)];
  const acct = m.acctById.get(t.account_id);
  const rules = m.tags.filter(x => x.kind === 'rule');
  // Target in R, net of commission like every R in the journal: stopR is one stop distance in R.
  const stopR = t.risk_money > 0 && t.risk_total > 0 ? t.risk_money / t.risk_total : 1;
  const plannedR = t.sl_initial && t.tp_initial && t.entry_price ? Math.abs(t.tp_initial - t.entry_price) / Math.abs(t.entry_price - t.sl_initial) * stopR - (1 - stopR) : null;
  const money = v => fMoney(v, t.account_currency).replace('+', '');
  const fStops = v => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) : '—');   // MAE / MFE in stop distances
  const comm = t.risk_total > 0 && t.risk_money > 0 ? t.risk_total - t.risk_money : 0;
  const riskMoney = !t.risk_money ? '' : comm > 0.005
    ? ` · ${money(t.risk_total)} (${money(t.risk_money)} to the stop + ${money(comm)} commission${t.status !== 'closed' ? ', estimated' : ''})`
    : ` · ${money(t.risk_money)}`;

  const addShots = async updater => {
    const files = updater([]);
    for (const f of files) await api.attachShot([t.id], f, t.status === 'closed' ? 'exit' : 'entry');
  };

  const kv = [
    ['Account', `${accountLabel(acct)}${acct?.broker ? ' · ' + acct.broker : ''}`],
    ['Opened', fDateTime(t.open_time)],
    ['Closed', t.close_time ? `${fDateTime(t.close_time)} · held ${fDuration(t.close_time - t.open_time)}` : 'still open'],
    ['Entry', `${fPrice(t.entry_price, t.digits)}${isNum(t.requested_price) ? ` (requested ${fPrice(t.requested_price, t.digits)})` : ''}`],
    ['Exit', t.exit_price ? `${fPrice(t.exit_price, t.digits)} · ${EXIT_LABEL[t.exit_type] || '—'}${t.partials ? ' · partial closes' : ''}` : '—'],
    ['Stop / target', `${fPrice(t.sl_initial, t.digits)} / ${fPrice(t.tp_initial, t.digits)}${plannedR ? ` · planned ${plannedR.toFixed(2)}R` : ''}`],
    ['Result', <span className={cls(t.r_multiple)}>{fR(t.r_multiple)} · {fMoney(t.net_pnl, t.account_currency)}</span>],
    ['Costs', `${fMoney((t.commission || 0) + (t.swap || 0) + (t.fee || 0), t.account_currency)} (comm. ${fMoney(t.commission, t.account_currency)}, swap ${fMoney(t.swap, t.account_currency)})`],
    ['MAE / MFE', isNum(t.mae_r) || isNum(t.mfe_r) ? `${fStops(t.mae_r)} / ${fStops(t.mfe_r)} × stop distance` : '—'],
    ...(t.exit_type === 'manual' ? [['Held to plan', t.held_r != null ? <span className={cls(t.held_r)}>{fR(t.held_r)} ({t.held_status === 'timeout' ? 'time limit' : t.held_status === 'sl' ? 'stop would have hit' : 'target would have hit'})</span> : t.held_status === 'tracking' ? 'EA still tracking…' : 'not available']] : []),
    ['Risk', `${fPct(t.risk_pct, 2)} actual · ${fPct(t.planned_risk_pct, 2)} planned${riskMoney}`],
    ['Slippage', isNum(t.slippage_pips) ? `${t.slippage_pips.toFixed(2)} pips · ${fR(t.slippage_r, 3)}` : '—'],
    ['Spread at entry', isNum(t.spread_points) ? `${t.spread_points} points` : '—'],
  ];

  return (
    <Card>
      <h3>
        <span><span style={{ fontSize: 17 }}>{t.symbol_norm}</span> <span className={'dir ' + t.direction}>{t.direction}</span>
          {d?.siblings?.length > 1 && <span className="tagline">one decision · {plural(d.siblings.length, 'fill')}</span>}</span>
        <span style={{ display: 'flex', gap: 8 }}>
          {t.context === 'pending' && <button className="btn small" onClick={() => openEntry(t.decision_id)}>Add confirmations</button>}
          {t.status === 'closed' && !t.exit_reviewed && <button className="btn small ghost" onClick={() => openExit(t.decision_id)}>Exit review</button>}
          <button className="btn small ghost" onClick={() => setEdit(!edit)}>{edit ? 'Done' : 'Edit'}</button>
        </span>
      </h3>
      <div className="badges">
        {[t.market, t.timeframe, t.setup, fDate(t.open_time), t.source === 'import' ? 'imported' : 'EA', t.confidence != null ? `confidence ${t.confidence}/10` : null, t.fundamental ? 'fundamentals: ' + t.fundamental : null].filter(Boolean).map(b => <span key={b} className="badge">{b}</span>)}
        {t.tag_ids.map(id => <span key={id} className="badge" style={{ color: 'var(--gold)' }}>{m.tagName(id)}</span>)}
      </div>
      <div className="review">
        <div>
          <div className="shot">
            {cur ? <img src={shotUrl(cur.file)} alt="" onClick={() => setZoom(shotUrl(cur.file))} /> : <div className="note" style={{ padding: 40 }}>No screenshot attached</div>}
          </div>
          <div className="thumbs">
            {shots.map((s, i) => (
              <div key={s.id} className={'th' + (s === cur ? ' on' : '')} onClick={() => setShot(i)} title={s.phase}>
                <img src={shotUrl(s.file)} alt="" />
                <button className="x" onClick={e => { e.stopPropagation(); if (confirm('Remove this screenshot from the trade?')) api.removeShot(s.id); }}>✕</button>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 10 }}><ShotDrop files={[]} onChange={addShots} pasteTarget={false} label="Click or drop a screenshot to add it" /></div>
        </div>
        <div>
          <div className="kv">{kv.map(([k, v]) => <React.Fragment key={k}><div className="k">{k}</div><div style={{ overflowWrap: 'anywhere' }}>{v}</div></React.Fragment>)}</div>
          {edit ? <Editor t={t} m={m} toast={toast} /> : (
            <>
              <div className="subhead">Rule checklist</div>
              {t.rules_followed == null ? <div className="note">Not reviewed yet.</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                  {rules.filter(r => !r.archived || t.rule_break_ids.includes(r.id)).map(r => (
                    <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span className={'dot ' + (t.rule_break_ids.includes(r.id) ? 'off' : 'on')} style={{ boxShadow: 'none' }} />{r.name}
                    </div>
                  ))}
                </div>
              )}
              <div className="subhead">Rationale</div>
              <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{t.notes || <span className="muted">—</span>}</div>
              {t.exit_notes && <><div className="subhead">Exit notes</div><div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{t.exit_notes}</div></>}
              {d?.sltp?.length > 1 && (<><div className="subhead">Stop / target changes</div>
                <div className="note">{d.sltp.map(x => <div key={x.id}>{fDateTime(x.time)} · SL {fPrice(x.sl, t.digits)} · TP {fPrice(x.tp, t.digits)}</div>)}</div></>)}
              {d?.siblings?.length > 1 && (<><div className="subhead">Other fills of this decision</div>
                <div className="note">{d.siblings.map(s => <div key={s.id}>{s.account_name || s.account_login}: {s.status === 'open' ? 'open' : fR(s.r_multiple)}</div>)}</div></>)}
            </>
          )}
        </div>
      </div>
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </Card>
  );
}

function Editor({ t, m, toast }) {
  const [setup, setSetup] = useState(t.setup_tag_id);
  const [tags, setTags] = useState(t.tag_ids);
  const [tf, setTf] = useState(t.timeframe);
  const [notes, setNotes] = useState(t.notes || '');
  const [exitNotes, setExitNotes] = useState(t.exit_notes || '');
  const [breaks, setBreaks] = useState(t.rule_break_ids);
  const [reviewed, setReviewed] = useState(t.rules_followed != null);
  const [market, setMarket] = useState(t.market);
  const [fund, setFund] = useState(t.fundamental);
  const [conf, setConf] = useState(t.confidence ?? null);
  // Original stop: editable for imported trades and any trade without one, since R depends on it.
  const stopEditable = t.status === 'closed' && (t.source === 'import' || t.sl_initial == null);
  const [stop, setStop] = useState(t.sl_initial ?? '');
  const opts = kind => m.tags.filter(x => x.kind === kind && (!x.archived || [t.setup_tag_id, ...t.tag_ids, ...t.rule_break_ids].includes(x.id))).map(x => ({ value: x.id, label: x.name + (x.archived ? ' (archived)' : '') }));
  const save = async () => {
    const patch = { setup_tag_id: setup, tag_ids: tags, timeframe: tf, notes, exit_notes: exitNotes, market, fundamental: fund, confidence: conf };
    if (reviewed) patch.rule_break_ids = breaks; else patch.rules_followed = null;
    if (t.context === 'pending' && (tags.length || setup)) patch.context = 'complete';
    if (stopEditable && String(stop).trim() !== String(t.sl_initial ?? '')) patch.sl_initial = String(stop).trim();   // checked in the main process
    try { await api.editTrade(t.id, patch); }
    catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return; }
    toast('Trade updated' + (t.decision_id ? ' (all fills of this decision)' : ''));
  };
  return (
    <div style={{ marginTop: 12 }}>
      <div className="subhead">Confirmations</div><Chips options={opts('confirmation')} value={tags} onChange={setTags} />
      <div className="subhead">Setup</div><Chips options={opts('setup')} value={setup} onChange={setSetup} multi={false} />
      <div className="subhead">Timeframe</div><Chips options={[...JOURNAL_TIMEFRAMES, ...(t.timeframe && !JOURNAL_TIMEFRAMES.includes(t.timeframe) ? [t.timeframe] : [])].map(x => ({ value: x, label: x }))} value={tf} onChange={setTf} multi={false} />
      <div className="subhead">Confidence · 1 = low, 10 = high</div><Chips options={CONFIDENCE_OPTIONS} value={conf} onChange={setConf} multi={false} />
      <div className="subhead">Market</div><Chips options={['FX', 'Indices', 'Metals', 'Energy', 'Commodities', 'Crypto', 'Stocks', 'Other'].map(x => ({ value: x, label: x }))} value={market} onChange={setMarket} multi={false} />
      <div className="subhead">Fundamental alignment</div><Chips multi={false} value={fund} onChange={setFund} options={[{ value: 'aligned', label: 'Aligned' }, { value: 'neutral', label: 'Neutral' }, { value: 'against', label: 'Against' }]} />
      <div className="subhead"><label className="toggle"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />Rules reviewed — flag broken ones</label></div>
      {reviewed && <Chips options={opts('rule')} value={breaks} onChange={setBreaks} negative />}
      {stopEditable && (<>
        <div className="subhead">Original stop (this fill only)</div>
        <input className="input" inputMode="decimal" value={stop} onChange={e => setStop(e.target.value)} placeholder="Stop price when the trade was opened" style={{ maxWidth: 220 }} />
        <div className="note">R is measured from this stop. The MT5 report only has it when the stop was set on the order itself.</div>
      </>)}
      <div className="subhead">Rationale</div><textarea className="input" rows={3} value={notes} onChange={e => setNotes(e.target.value)} />
      <div className="subhead">Exit notes</div><textarea className="input" rows={2} value={exitNotes} onChange={e => setExitNotes(e.target.value)} />
      <div style={{ marginTop: 12 }}><button className="btn" onClick={save}>Save changes</button></div>
    </div>
  );
}

function Calendar({ trades, day, setDay }) {
  // open on the month of the most recent trade
  const [month, setMonth] = useState(() => { const last = Math.max(0, ...trades.map(t => t.open_time || 0)); const d = last ? new Date(last) : new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const byDay = useMemo(() => {
    const g = new Map();
    for (const t of trades) if (t.status === 'closed' && t.r_multiple != null) {
      const k = new Date(t.open_time).toDateString();
      const e = g.get(k) || { r: 0, n: 0 }; e.r += t.r_multiple; e.n++; g.set(k, e);
    }
    return g;
  }, [trades]);
  const y = month.getFullYear(), mo = month.getMonth();
  const first = (new Date(y, mo, 1).getDay() + 6) % 7, days = new Date(y, mo + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => new Date(y, mo, i + 1))];
  let monthR = 0, monthN = 0;
  for (const c of cells) if (c) { const e = byDay.get(c.toDateString()); if (e) { monthR += e.r; monthN += e.n; } }
  return (
    <Card title="Trade calendar" sub="daily net R (fills)">
      <div className="cal-head">
        <button className="icon-btn" onClick={() => setMonth(new Date(y, mo - 1, 1))}>◀</button>
        <span>{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })} · <span className={cls(monthR)}>{fR(monthR, 1)}</span> <span className="muted">({plural(monthN, 'fill')})</span></span>
        <button className="icon-btn" onClick={() => setMonth(new Date(y, mo + 1, 1))}>▶</button>
      </div>
      <div className="cal">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="dow">{d}</div>)}
        {cells.map((c, i) => {
          if (!c) return <div key={i} className="day blank" />;
          const k = c.toDateString(), e = byDay.get(k);
          const bg = e ? (e.r > 0 ? 'var(--pos-dim)' : e.r < 0 ? 'var(--neg-dim)' : undefined) : undefined;
          return (
            <div key={i} className={'day' + (e ? ' has' : '') + (day === k ? ' on' : '')} style={{ background: bg }} onClick={() => e && setDay(day === k ? null : k)} title={e ? `${e.n} fills, ${fR(e.r)}` : ''}>
              <span className="dn">{c.getDate()}</span>{e && <span className={'dr ' + cls(e.r)}>{fR(e.r, 1)}</span>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
