import React, { useEffect, useMemo, useState } from 'react';
import { api, fR, fMoney, fDuration, cls, accountLabel, EXIT_LABEL } from '../lib.js';
import { Chips, ShotDrop } from '../components/ui.jsx';

// Exit prompt: optional exit notes and rule-break flags, entered once per decision.
export default function ExitPrompt({ m, decisionId, queued, onClose, toast }) {
  const fills = useMemo(() => m.trades.filter(t => t.decision_id === decisionId), [m.trades, decisionId]);
  const closed = fills.filter(f => f.status === 'closed');
  const first = closed[0] || fills[0];
  const [notes, setNotes] = useState(first?.exit_notes ?? '');
  const [breaks, setBreaks] = useState(first?.rule_break_ids ?? []);
  const [shots, setShots] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  if (!first) return null;
  const rules = m.tags.filter(t => t.kind === 'rule' && !t.archived).map(t => ({ value: t.id, label: t.name }));
  const stillOpen = fills.length - closed.length;

  async function save() {
    if (saving) return;   // a double click or Ctrl+Enter twice must not attach the screenshots twice
    setSaving(true);
    try {
      await api.saveExit({ tradeIds: closed.map(f => f.id), exitNotes: notes.trim(), ruleBreakIds: breaks, screenshots: shots }, true);
      toast(breaks.length ? `Saved: ${breaks.length} rule${breaks.length > 1 ? 's' : ''} flagged as broken` : 'Saved: plan followed');
      onClose();
    } catch (e) {
      toast('Could not save: ' + String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="overlay">
      <div className="modal">
        <h4>{first.symbol_norm} closed <span className={cls(first.r_multiple)} style={{ fontFamily: 'var(--mono)' }}>{fR(first.r_multiple)}</span>
          {queued > 0 && <span className="flag ghost" style={{ marginLeft: 'auto' }}>+{queued} more waiting</span>}</h4>
        <div className="sub2">
          {EXIT_LABEL[first.exit_type] || 'Closed'} · held {fDuration(first.close_time - first.open_time)}
          {first.mfe_r != null ? ` · best point +${first.mfe_r.toFixed(2)}× stop` : ''}{first.mae_r != null ? ` · worst ${first.mae_r.toFixed(2)}× stop` : ''}
          {first.exit_type === 'manual' ? ' · the EA keeps watching to see what holding to plan would have returned' : ''}
        </div>
        <div className="fills">
          {closed.map(f => (
            <div key={f.id}><span>{accountLabel(m.acctById.get(f.account_id))}</span><span className={cls(f.net_pnl)}>{fMoney(f.net_pnl, f.account_currency)} · {fR(f.r_multiple)}</span></div>
          ))}
          {stillOpen > 0 && <div className="muted" style={{ fontSize: 11 }}>{stillOpen} fill{stillOpen > 1 ? 's' : ''} of this idea still open on other accounts.</div>}
        </div>
        <div className="sect"><div className="subhead">Rules broken on this trade (leave empty if you followed the plan)</div>
          {rules.length ? <Chips options={rules} value={breaks} onChange={setBreaks} negative /> : <div className="note">Add your rules in Settings to flag them here.</div>}
        </div>
        <div className="sect"><div className="subhead">Exit notes (optional)</div>
          <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Why you exited, what you'd repeat or change…" /></div>
        <div className="sect"><div className="subhead">Exit screenshot (optional)</div><ShotDrop files={shots} onChange={setShots} /></div>
        <div className="modal-actions">
          <span className="note"><span className="kbd">Ctrl</span> + <span className="kbd">Enter</span> saves</span>
          <div className="right">
            <button className="btn ghost" onClick={onClose}>Skip</button>
            <button className="btn" onClick={save} disabled={saving}>{breaks.length ? 'Save with rule breaks' : 'Plan followed — save'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
