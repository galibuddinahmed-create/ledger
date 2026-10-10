import React, { useEffect, useMemo, useState } from 'react';
import { api, fR, cls, fTime, accountLabel, plural } from '../lib.js';
import { Card, PageHead } from '../components/ui.jsx';
import { decisionOutcomes } from '../../shared/decisions.js';

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const nice = s => new Date(s + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const RATINGS = [[1, 'Poor'], [2, 'Below par'], [3, 'OK'], [4, 'Good'], [5, 'Excellent']];

// Diary: one session review per day, next to that day's trades.
export default function Diary({ m, openReview, toast }) {
  const [date, setDate] = useState(ymd(new Date()));
  const entry = m.diary.find(d => d.date === date);
  const [notes, setNotes] = useState(entry?.notes || '');
  const [rating, setRating] = useState(entry?.rating || null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setNotes(entry?.notes || ''); setRating(entry?.rating || null); setDirty(false); }, [date, entry?.updated_at]);

  const dayTrades = useMemo(() => m.trades.filter(t => ymd(new Date(t.open_time)) === date).sort((a, b) => a.open_time - b.open_time), [m.trades, date]);
  const dayDecisions = decisionOutcomes(dayTrades.filter(t => t.status === 'closed'));
  const dayR = dayDecisions.reduce((s, d) => s + d.r, 0);
  // days that have trades or an entry, newest first
  const days = useMemo(() => {
    const set = new Map();
    for (const t of m.trades) { const k = ymd(new Date(t.open_time)); set.set(k, (set.get(k) || 0) + 1); }
    for (const d of m.diary) if (!set.has(d.date)) set.set(d.date, 0);
    return [...set.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 120);
  }, [m.trades, m.diary]);

  const save = async () => {
    await api.saveDiary({ date, rating, notes });
    setDirty(false);
    toast(notes.trim() || rating ? 'Diary saved' : 'Diary entry cleared');
  };
  const shift = n => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); setDate(ymd(d)); };

  return (
    <>
      <PageHead title="Diary">Session review notes, one entry per day, alongside that day's trades. Included in backups; shared with the AI only if note sharing is on.</PageHead>
      <div className="grid2 log-cal">
        <div className="stack">
          <Card title={nice(date)} sub={dayTrades.length ? `${plural(dayTrades.length, 'fill')} · ${plural(dayDecisions.length, 'closed decision')} · ${fR(dayR, 1)}` : 'no trades'}>
            <div className="controls" style={{ marginBottom: 12 }}>
              <button className="btn ghost small" onClick={() => shift(-1)}>◀ Previous day</button>
              <input type="date" className="input" style={{ width: 160 }} value={date} onChange={e => e.target.value && setDate(e.target.value)} />
              <button className="btn ghost small" onClick={() => shift(1)}>Next day ▶</button>
              <button className="btn ghost small" onClick={() => setDate(ymd(new Date()))}>Today</button>
            </div>
            <div className="subhead">How well did I trade the plan today?</div>
            <div className="chips">{RATINGS.map(([v, l]) => (
              <span key={v} className={'chip' + (rating === v ? ' sel' : '')} onClick={() => { setRating(rating === v ? null : v); setDirty(true); }}>{v} · {l}</span>
            ))}</div>
            <div className="subhead">Session review</div>
            <textarea className="input" rows={10} value={notes} onChange={e => { setNotes(e.target.value); setDirty(true); }}
              placeholder={'Market conditions, how I felt, what I did well, what to change tomorrow…'} />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12 }}>
              <button className="btn" onClick={save} disabled={!dirty}>Save</button>
              {dirty && <span className="note">unsaved changes</span>}
              {!dirty && entry && <span className="note">saved</span>}
            </div>
          </Card>
          <Card title="That day's trades">
            {dayTrades.length === 0 ? <div className="note">No trades on this day.</div> : (
              <table className="rows-click"><tbody>{dayTrades.map(t => (
                <tr key={t.id} onClick={() => openReview(t.id)}>
                  <td>{fTime(t.open_time)}</td><td>{t.symbol_norm}</td><td><span className={'dir ' + t.direction}>{t.direction}</span></td>
                  <td className="muted trunc">{accountLabel(m.acctById.get(t.account_id))}</td><td>{t.setup || <span className="muted">—</span>}</td>
                  <td className={'num ' + cls(t.r_multiple)}>{t.status === 'open' ? 'open' : fR(t.r_multiple)}</td>
                </tr>))}</tbody></table>
            )}
          </Card>
        </div>
        <Card title="Days" sub={`${m.diary.length} entries`}>
          <div className="daylist">
            {days.map(([d, n]) => {
              const e = m.diary.find(x => x.date === d);
              return (
                <div key={d} className={'dayrow' + (d === date ? ' on' : '')} onClick={() => setDate(d)}>
                  <div><div>{nice(d)}</div><div className="note">{n ? plural(n, 'fill') : 'no trades'}{e?.notes ? ' · ' + e.notes.slice(0, 48) + (e.notes.length > 48 ? '…' : '') : ''}</div></div>
                  <div>{e?.rating ? <span className="flag">{e.rating}/5</span> : e ? <span className="flag ghost">note</span> : null}</div>
                </div>
              );
            })}
            {days.length === 0 && <div className="note">Days with trades or diary entries appear here.</div>}
          </div>
        </Card>
      </div>
    </>
  );
}
