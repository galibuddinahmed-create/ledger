import React, { useEffect, useMemo, useState } from 'react';
import { matchAlerts, setupsOf, whatIfStops, stopsToCommR, commissionRatios, typicalTarget, isMissedReason, takenR, scannerOf } from '../../shared/alerts.js';
import { api, fR, fDate, fDateTime, fTime, cls, isNum, shotUrl } from '../lib.js';
import { Card, ShotDrop, Lightbox } from './ui.jsx';

// Scanner alerts grouped into setups, matched against every trade (filters don't apply: a filtered-out trade still
// answers its alert). `now` moves "waiting" setups on once their 30 minutes have passed.
export function useAlertSetups(m, now) {
  const { alertsBeforeMin: before, alertsAfterMin: after } = m.settings;
  // every trade answers an alert, an archived account's too
  const trades = m.allTrades || m.trades;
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

export const setupState = (s, ctx) => (s.status === 'rejected' && isMissedReason(ctx.tagById.get(s.reason_tag_id)) ? 'missed' : s.status);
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
  if (s.status !== 'rejected') return null;
  return (
    <select className="input reason" value={s.reason_tag_id ?? ''} onClick={e => e.stopPropagation()} onChange={e => save(s, { reason_tag_id: e.target.value ? Number(e.target.value) : null }, !!e.target.value)}>
      <option value="">reason…</option>
      {ctx.reasons.filter(r => !r.archived || r.id === s.reason_tag_id).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
    </select>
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
        <thead><tr><th>{day ? 'Time' : 'Alert'}</th>{showScanner && <th>Scanner</th>}<th>Pair</th>{!day && <th>Side</th>}<th>Timeframes</th>{!day && <th className="num">Sto</th>}<th>Status</th><th>Reason</th><th className="num" title={`At a target of ${ctx.T}× the stop`}>What-if</th><th>Trade</th></tr></thead>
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
  return (
    <div className="setup-details">
      <div>
        <div className="subhead">{scannerOf(s.scanner).name} alerts in this setup</div>
        {s.alerts.map(a => (
          <div key={a.alert_id} className="note">
            {fTime(a.alert_utc)} {a.tf} {a.trigger}: close {a.close} (at {a.close_pct?.toFixed(0)}% of its range), {s.scanner === 'brs'
              ? <>after a close beyond the {a.side === 'SELL' ? 'upper' : 'lower'} band ({a.band}) with the bands {isNum(a.width_x) ? a.width_x.toFixed(1) : '?'}× their usual width, sto {a.stoch}</>
              : <>SMA {a.sma}, sto {a.stoch}, pivot {a.pp}</>}, CSM {a.csm > 0 ? '+' : ''}{a.csm ?? '?'} FMM {a.fmm > 0 ? '+' : ''}{a.fmm ?? '?'}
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
