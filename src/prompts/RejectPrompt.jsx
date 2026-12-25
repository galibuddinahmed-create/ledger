import React, { useEffect, useState } from 'react';
import { api, fTime, isNum } from '../lib.js';
import { Chips, ShotDrop } from '../components/ui.jsx';
import { WhatIf } from '../components/Alerts.jsx';
import { scannerOf } from '../../shared/alerts.js';

// "Why didn't you take it?": shown when a scanner alert's 30 minutes pass with no trade. A reason, a note and a
// screenshot, saved on the setup (all its alerts); Later leaves it in the sidebar count on Rejected trades.
export default function RejectPrompt({ s, ctx, after, queued, onClose, toast }) {
  const [reason, setReason] = useState(s.reason_tag_id ?? null);
  const [note, setNote] = useState(s.note || '');
  const [shots, setShots] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  async function save() {
    if (saving) return;   // Ctrl+Enter twice must not attach the screenshots twice
    setSaving(true);
    try {
      await api.updateAlerts(s.ids, { reason_tag_id: reason, note: note.trim() }, reason != null);
      for (const f of shots) await api.addAlertShot(s.key, f);
      toast(reason != null ? `Saved: ${ctx.tagById.get(reason)?.name}` : 'Saved without a reason');
      onClose();
    } catch (e) {
      toast('Could not save: ' + String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setSaving(false);
    }
  }
  async function took() {
    if (saving) return;
    setSaving(true);
    try {
      await api.updateAlerts(s.ids, { override: 'taken' }, true);
      toast(`${s.pair} ${s.side} marked as taken`);
      onClose();
    } catch (e) {
      toast('Could not update: ' + String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setSaving(false);
    }
  }

  const reasons = ctx.reasons.filter(r => !r.archived).map(r => ({ value: r.id, label: r.name }));
  const a = s.first;
  return (
    <div className="overlay">
      <div className="modal">
        <h4>{s.pair} <span className={'dir ' + s.dir}>{s.side === 'BUY' ? 'buy' : 'sell'}</span> not taken: why?
          {queued > 0 && <span className="flag ghost" style={{ marginLeft: 'auto' }}>+{queued} more waiting</span>}</h4>
        <div className="sub2">
          {scannerOf(s.scanner).name} alert{s.alerts.length > 1 ? 's' : ''} {s.tfs.join(' · ')} at {fTime(s.start)}{s.alerts.length > 1 ? `–${fTime(s.last)}` : ''}
          {isNum(a.stoch) ? ` · sto ${a.stoch.toFixed(0)}` : ''}{a.trigger ? ` · ${a.trigger}` : ''}
          {' · '}no trade within {after} min · what-if so far <WhatIf s={s} ctx={ctx} />
        </div>
        <div className="sect"><div className="subhead">Reason</div>
          {reasons.length ? <Chips options={reasons} value={reason} onChange={setReason} multi={false} />
            : <div className="note">Add reasons in Settings → Reject reasons.</div>}
        </div>
        <div className="sect"><div className="subhead">Note (optional)</div>
          <textarea className="input" rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="What you saw on the chart…" /></div>
        <div className="sect"><div className="subhead">Screenshot (optional)</div><ShotDrop files={shots} onChange={setShots} /></div>
        <div className="modal-actions">
          <span className="note"><span className="kbd">Ctrl</span> + <span className="kbd">Enter</span> saves · <button className="link" onClick={took}>I took it</button></span>
          <div className="right">
            <button className="btn ghost" onClick={onClose}>Later</button>
            <button className="btn" onClick={save} disabled={saving}>Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}
