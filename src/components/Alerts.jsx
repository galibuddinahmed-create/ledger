import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { matchAlerts, setupsOf, whatIfStops, stopsToCommR, commissionRatios, typicalTarget, reasonIdsOf, hasMissedReason, takenR, scannerOf } from '../../shared/alerts.js';
import { api, fR, fDate, fDateTime, fTime, cls, isNum, shotUrl } from '../lib.js';
import { Card, Chips, ShotDrop, Lightbox } from './ui.jsx';

// Scanner alerts grouped into setups, matched against every trade (filters don't apply: a filtered-out trade still
// answers its alert). `now` moves "waiting" setups on once their 30 minutes have passed.
export function useAlertSetups(m, now) {
  const { alertsBeforeMin: before, alertsAfterMin: after } = m.settings;
  // non-archived trades answer alerts (including archived accounts' non-archived trades)
  const trades = useMemo(() => (m.allTrades || m.trades).filter(t => !t.archived), [m.allTrades, m.trades]);
  return useMemo(() => setupsOf(matchAlerts(m.alerts || [], trades, { before, after, now })), [m.alerts, trades, before, after, now]);
}

// The target the what-if uses (setting, else Galib's typical one), the commission ratio per symbol, and the reasons.
export function useAlertContext(m) {
  return useMemo(() => {
    const closed = m.trades.filter(t => t.status === 'closed');
    const typical = typicalTarget(closed);
    const reasons = m.tags.filter(t => t.kind === 'reject');
    return { typical, T: m.settings.alertsTarget > 0 ? m.settings.alertsTarget : typical, kOf: commissionRatios(closed), reasons, tagById: new Map(reasons.map(t => [t.id, t])) };
  }, [m.trades, m.tags, m.settings.alertsTarget]);
}

export const setupState = (s, ctx) => (s.status === 'rejected' && hasMissedReason(s, ctx.tagById) ? 'missed' : s.status);
const LABEL = { taken: 'taken', rejected: 'rejected', missed: 'missed', waiting: 'waiting' };
export const StatusChip = ({ s, ctx }) => { const st = setupState(s, ctx); return <span className={'astat ' + st} title={s.overridden ? 'set by hand' : 'automatic'}>{LABEL[st]}{s.overridden ? ' ✎' : ''}</span>; };

const save = (s, patch, manual = false) => manual ? api.updateAlerts(s.ids, patch, true) : api.updateAlerts(s.ids, patch);

export function CaptureInbox({ model }) {
  const [rows, setRows] = useState([]);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(null);
  useEffect(() => {
    if (!api.pendingCaptures) return;
    let active = true;
    api.pendingCaptures().then(
      captures => { if (active) { setRows(captures); setError(''); } },
      () => { if (active) setError('Could not load SES captures.'); },
    );
    return () => { active = false; };
  }, [model, revision]);

  if (!rows.length && !error && !zoom) return null;
  return (
    <Card title="SES capture inbox">
      {error && <div className="note" role="alert">{error} <button className="link" onClick={() => setRevision(n => n + 1)}>Retry</button></div>}
      {rows.map(capture => (
        <CaptureRow key={capture.id} capture={capture} preview={setZoom} resolved={() => {
          setRows(current => current.filter(row => row.id !== capture.id));
          setRevision(n => n + 1);
        }} />
      ))}
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </Card>
  );
}

function CaptureRow({ capture, preview, resolved }) {
  const [choice, setChoice] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const selected = capture.candidates.find(candidate => String(candidate.id) === choice);
  const image = shotUrl(capture.file);
  const label = [capture.symbol, capture.tf, fDateTime(capture.time)].filter(Boolean).join(' · ');
  const resolve = async alertId => {
    setSaving(true);
    setError('');
    try {
      await api.resolveCapture(capture.id, alertId);
      resolved();
    } catch (e) {
      setError(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      setSaving(false);
    }
  };
  return (
    <div className="capture-row">
      <button className="capture-preview" onClick={() => preview(image)} aria-label={`Enlarge capture for ${label}`}>
        <img src={image} alt="" loading="lazy" />
      </button>
      <div>
        <div>{label}</div>
        <div className="capture-actions">
          {capture.candidates.length > 0 ? <>
            <select className="input" value={choice} disabled={saving} aria-label={`Setup for ${label}`} onChange={e => setChoice(e.target.value)}>
              <option value="">Choose a setup…</option>
              {capture.candidates.map(candidate => <option key={candidate.id} value={String(candidate.id)}>{candidate.label}</option>)}
            </select>
            <button className="btn small" disabled={saving || !selected} onClick={() => resolve(selected.id)}>Link</button>
          </> : <span className="note">No matching setups</span>}
          <button className="btn ghost small" disabled={saving} onClick={() => resolve(null)}>Dismiss</button>
        </div>
        {error && <div className="note" role="alert">{error}</div>}
      </div>
    </div>
  );
}

export function ReasonSelect({ s, ctx }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const selected = reasonIdsOf(s);
  const opts = ctx.reasons.filter(r => !r.archived || selected.includes(r.id));

  useEffect(() => {
    if (!open) return;
    const onDown = e => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    const onScroll = e => { if (!popRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  if (s.status !== 'rejected') return null;
  const names = selected.map(id => ctx.tagById.get(id)?.name).filter(Boolean);
  const label = !names.length ? 'reasons…' : names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
  const toggleOpen = e => {
    e.stopPropagation();
    if (open) { setOpen(false); return; }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const popW = 230;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - popW - 8));
      const up = window.innerHeight - rect.bottom < 220 && rect.top > 220;
      setPos(up ? { left, bottom: window.innerHeight - rect.top + 4 } : { left, top: rect.bottom + 4 });
    }
    setOpen(true);
  };
  const toggleId = id => {
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    save(s, { reason_tag_ids: next }, next.length > 0);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={'input reason reason-btn' + (selected.length ? ' has' : '')}
        title={names.length ? names.join(', ') : 'Pick one or more rejection reasons'}
        onClick={toggleOpen}
      >
        <span className="reason-txt">{label}</span>
        <span className="reason-caret">▾</span>
      </button>
      {open && pos && createPortal(
        <div ref={popRef} className="fsel-pop reason-pop" style={pos} onClick={e => e.stopPropagation()}>
          {opts.length === 0 && <div className="note" style={{ padding: 8 }}>Add reasons in Settings → Tags &amp; rules.</div>}
          {opts.map(r => (
            <label key={r.id}>
              <input type="checkbox" checked={selected.includes(r.id)} onChange={() => toggleId(r.id)} />
              <span>{r.name}</span>
            </label>
          ))}
          {selected.length > 0 && <button type="button" className="link" onClick={() => save(s, { reason_tag_ids: [] }, false)}>clear</button>}
        </div>,
        document.body,
      )}
    </>
  );
}

// What the setup would have made with the stop rule, at the target T (R including commission).
export function WhatIf({ s, ctx }) {
  const tr = s.track;
  if (!tr) return <span className="muted" title="The MT5 bridge (2.2 or later) works this out from price history">—</span>;
  if (tr.status === 'invalid') return <span className="muted" title="Price was already past the stop at the first tick">n/a</span>;
  const v = stopsToCommR(whatIfStops(tr, ctx.T), ctx.kOf(s.pair));
  const best = isNum(tr.mfe) ? `best ${tr.mfe.toFixed(2)}× stop${tr.status === 'stop' ? ' before the stop' : ''}` : '';
  if (v == null) return <span className="muted" title={best}>running · {isNum(tr.mfe) ? tr.mfe.toFixed(1) + '×' : ''}</span>;
  return <span title={best}><span className={cls(v)}>{fR(v)}</span> <span className="muted small-note">{isNum(tr.mfe) ? tr.mfe.toFixed(1) + '×' : ''}</span></span>;
}

// Which scanner a setup came from, as a short label (full name on hover).
export const ScannerTag = ({ s }) => { const sc = scannerOf(s.scanner); return <span className={'scn ' + sc.id} title={`${sc.name}: ${sc.what}`}>{sc.short}</span>; };

// One row per setup; a click opens its details: alerts, override, note. showScanner adds a column naming the scanner
// (when more than one is in view).
export function SetupTable({ setups, m, ctx, openReview, day = false, showScanner = false }) {
  const [open, setOpen] = useState(null);
  if (!setups.length) return <div className="note">No scanner alerts{day ? ' on this day' : ''}.</div>;
  const cols = (day ? 7 : 9) + (showScanner ? 1 : 0);
  return (
    <div className="scroll">
      <table className={'rows-click setups' + (day ? ' compact' : '')}>
        <thead><tr><th>{day ? 'Time' : 'Alert'}</th>{showScanner && <th>Scanner</th>}<th>Pair</th>{!day && <th>Side</th>}<th>Timeframes</th>{!day && <th className="num">Sto</th>}<th>Status</th><th>Reasons</th><th className="num" title={`At a target of ${ctx.T}× the stop`}>What-if</th><th>Trade</th></tr></thead>
        <tbody>{setups.map(s => (
          <React.Fragment key={s.key}>
            <tr className={open === s.key ? 'sel' : ''} onClick={() => setOpen(open === s.key ? null : s.key)}>
              <td>{day ? fTime(s.start) : `${fDate(s.start)} ${fTime(s.start)}`}</td>
              {showScanner && <td><ScannerTag s={s} /></td>}
              {day ? <td>{s.pair} <span className={'dir ' + s.dir}>{s.side === 'BUY' ? 'buy' : 'sell'}</span></td> : <>
                <td>{s.pair}</td>
                <td><span className={'dir ' + s.dir}>{s.side === 'BUY' ? 'buy' : 'sell'}</span></td></>}
              <td className="muted">{s.tfs.join(' · ')}</td>
              {!day && <td className="num muted">{isNum(s.first.stoch) ? s.first.stoch.toFixed(0) : ''}</td>}
              <td><StatusChip s={s} ctx={ctx} /></td>
              <td><ReasonSelect s={s} ctx={ctx} /></td>
              <td className="num"><WhatIf s={s} ctx={ctx} /></td>
              <td>{s.ideas.length ? <button className="link" onClick={e => { e.stopPropagation(); openReview(s.ideas[0].first.id); }}>{takenR(s) != null ? fR(takenR(s)) : 'open'} ›</button> : ''}</td>
            </tr>
            {open === s.key && <tr className="setup-more"><td colSpan={cols}><SetupDetails s={s} ctx={ctx} /></td></tr>}
          </React.Fragment>
        ))}</tbody>
      </table>
    </div>
  );
}

function SetupDetails({ s, ctx }) {
  const [note, setNote] = useState(s.note);
  useEffect(() => { setNote(s.note); }, [s.note]);
  const tr = s.track;
  const selected = reasonIdsOf(s);
  const reasonOpts = ctx.reasons.filter(r => !r.archived || selected.includes(r.id)).map(r => ({ value: r.id, label: r.name }));
  return (
    <div className="setup-details">
      <div>
        <div className="subhead">{scannerOf(s.scanner).name} alerts in this setup</div>
        {s.alerts.map(a => (
          <div key={a.alert_id} className="note">
            {fTime(a.alert_utc)} {a.tf} {a.trigger}: close {a.close} (at {a.close_pct?.toFixed(0)}% of its range), SMA {a.sma}, sto {a.stoch}, pivot {a.pp}, CSM {a.csm > 0 ? '+' : ''}{a.csm ?? '?'} FMM {a.fmm > 0 ? '+' : ''}{a.fmm ?? '?'}
          </div>
        ))}
        {tr && <div className="note" style={{ marginTop: 6 }}>What-if from the bridge: entry {tr.entry}, stop {tr.stop}; best move {isNum(tr.mfe) ? tr.mfe.toFixed(2) : '—'}× the stop{tr.status === 'stop' ? ', then stopped' : tr.status === 'timeout' ? ', tracking ended at the time limit' : tr.status === 'tracking' ? ', still tracking' : ''}.</div>}
      </div>
      <div>
        <div className="subhead">Taken or rejected</div>
        <div className="seg">
          {[[null, 'Automatic'], ['taken', 'Taken'], ['rejected', 'Rejected']].map(([v, l]) => {
            const on = v == null ? !s.overridden : s.overridden && s.alerts[0].override === v;
            return <button key={l} className={on ? 'on' : ''} onClick={() => save(s, { override: v }, v != null)}>{l}</button>;
          })}
        </div>
        <div className="note" style={{ marginTop: 6 }}>Automatic says <b>{s.alerts.some(a => a.auto === 'taken') ? 'taken' : s.alerts.some(a => a.auto === 'waiting') ? 'waiting' : 'rejected'}</b>: taken when a trade on {s.pair} {s.dir} opens close to one of its alerts (the window is in Settings → Scanner alerts).</div>
        {s.status === 'rejected' && (
          <>
            <div className="subhead">Reasons</div>
            {reasonOpts.length
              ? <Chips options={reasonOpts} value={selected} onChange={next => save(s, { reason_tag_ids: next }, next.length > 0)} />
              : <div className="note">Add reasons in Settings → Tags &amp; rules.</div>}
          </>
        )}
        <div className="subhead">Note</div>
        <textarea className="input" rows={2} value={note} onChange={e => setNote(e.target.value)} onBlur={() => note !== s.note && save(s, { note })} placeholder="Why, in a few words" />
        <div className="subhead">Screenshots</div>
        <AlertShots s={s} />
      </div>
    </div>
  );
}

// A setup's screenshots: saved at once (no Save button here), kept on its first alert. Paste works only in the prompt,
// so Ctrl+V on a page never lands on whichever setup happens to be open.
function AlertShots({ s }) {
  const [zoom, setZoom] = useState(null);
  const add = upd => { for (const f of upd([])) api.addAlertShot(s.key, f); };
  return (
    <div>
      {s.screenshots.length > 0 && (
        <div className="drop-shots">
          {s.screenshots.map(x => (
            <div className="th" key={x.id}><img src={shotUrl(x.file)} alt="" onClick={() => setZoom(shotUrl(x.file))} style={{ cursor: 'zoom-in' }} />
              <button onClick={() => api.removeAlertShot(x.id)} title="Remove">✕</button></div>
          ))}
        </div>
      )}
      <ShotDrop files={[]} onChange={add} pasteTarget={false} label="Click or drop a chart screenshot" />
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}
