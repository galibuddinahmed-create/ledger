import React, { useEffect, useMemo, useState } from 'react';
import { api, fPct, fPrice, fTime, fMoney, accountLabel, CONFIDENCE_OPTIONS } from '../lib.js';
import { Chips, ShotDrop } from '../components/ui.jsx';
import { JOURNAL_TIMEFRAMES, timeframeFromComment } from '../../shared/symbols.js';
import { ideasByAccount } from '../../shared/decisions.js';

// Quick-entry prompt: one prompt per trade decision, covering every account's fill.
// Target: under 15 seconds — click confirmations, paste a screenshot, save.
export default function EntryPrompt({ m, decisionId, queued, onClose, toast }) {
  const fills = useMemo(() => m.trades.filter(t => t.decision_id === decisionId), [m.trades, decisionId]);
  const first = fills[0];
  const [setup, setSetup] = useState(first?.setup_tag_id ?? null);
  const [tags, setTags] = useState(first?.tag_ids ?? []);
  const [tf, setTf] = useState(first?.timeframe ?? null);
  const [note, setNote] = useState(first?.notes ?? '');
  const [shots, setShots] = useState([]);
  const [more, setMore] = useState(false);
  const [fund, setFund] = useState(first?.fundamental ?? null);
  const [conf, setConf] = useState(first?.confidence ?? null);
  const [hr, setHr] = useState(first?.hr ?? '');
  const [hrv, setHrv] = useState(first?.hrv ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const k = e => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  if (!first) return null;

  const { N } = m.settings;
  const rec = m.rec;
  // Exposure warnings, per account: open trades vs N, open risk vs budget, this trade's risk vs per-trade amount.
  const warnings = [];
  // Scaled-in fills of this idea on one account count as one trade, and their risk adds up.
  for (const idea of ideasByAccount(fills)) {
    const f = idea.fills[0];
    const openOnAcct = m.open.filter(t => t.account_id === f.account_id);
    const openIdeas = new Set(openOnAcct.map(t => t.decision_id ?? 't' + t.id)).size;
    const openRisk = openOnAcct.reduce((a, t) => a + (t.risk_pct || 0), 0);
    const name = accountLabel(m.acctById.get(f.account_id));
    if (openIdeas > N) warnings.push(<><b>{name}:</b> {openIdeas} trades open, above your maximum of {N}.</>);
    if (openRisk > rec.budget * 1.0001) warnings.push(<><b>{name}:</b> total open risk {fPct(openRisk, 2)} is above the budget of {fPct(rec.budget, 2)}.</>);
    // against the account's own plan when one is set (Settings → Accounts), else the recommendation
    const own = idea.planned_risk_source === 'account', plan = own ? idea.planned_risk_pct : rec.perTrade;
    const cash = own && idea.planned_risk_money != null, ccy = m.acctById.get(f.account_id)?.currency;
    const amt = v => fMoney(v, ccy).replace('+', '');
    const over = cash ? idea.risk_total != null && idea.risk_total > idea.planned_risk_money * 1.1 : idea.risk_pct != null && plan != null && idea.risk_pct > plan * 1.1;
    if (over) warnings.push(<><b>{name}:</b> this trade risks {cash ? amt(idea.risk_total) : fPct(idea.risk_pct, 2)}{idea.fills.length > 1 ? ` across ${idea.fills.length} fills` : ''}, above {own ? 'your plan for this account of' : 'the recommended'} {cash ? amt(idea.planned_risk_money) : fPct(plan, 2)} per trade{idea.planned_risk_band ? ` (flip band ${idea.planned_risk_band.index + 1} of ${idea.planned_risk_band.of})` : ''}.</>);
    if (idea.fills.some(x => x.sl_initial == null)) warnings.push(<><b>{name}:</b> no stop loss yet, so risk and R can't be measured. Set a stop in MT5.</>);
  }

  const setupOpts = m.tags.filter(t => t.kind === 'setup' && !t.archived).map(t => ({ value: t.id, label: t.name }));
  const confOpts = m.tags.filter(t => t.kind === 'confirmation' && !t.archived).map(t => ({ value: t.id, label: t.name }));
  const tfList = [...new Set([...JOURNAL_TIMEFRAMES, ...(first.timeframe && !JOURNAL_TIMEFRAMES.includes(first.timeframe) ? [first.timeframe] : [])])];
  // where the pre-selected timeframe came from: the order comment (e.g. QuickLot's "h4"), else the open charts
  const tfSource = timeframeFromComment(first.comment) ? ` · from order comment “${first.comment}”`
    : first.timeframe ? ` · EA saw ${first.chart_timeframes?.join(', ') || first.timeframe} open` : '';

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      await api.saveEntry({ tradeIds: fills.map(f => f.id), setupTagId: setup, tagIds: tags, timeframe: tf, notes: note.trim(),
        fundamental: fund, confidence: conf, hr: hr === '' ? null : hr, hrv: hrv === '' ? null : hrv, screenshots: shots }, true);
      toast(`Saved ${first.symbol_norm} to the journal`);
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
        <h4>{first.symbol_norm} <span className={'dir ' + first.direction}>{first.direction === 'long' ? 'Long' : 'Short'}</span>
          {queued > 0 && <span className="flag ghost" style={{ marginLeft: 'auto' }}>+{queued} more waiting</span>}</h4>
        <div className="sub2">
          Opened {fTime(first.open_time)} · entry {fPrice(first.entry_price, first.digits)}
          {first.sl_initial ? ` · stop ${fPrice(first.sl_initial, first.digits)}` : ''}
          {first.tp_initial ? ` · target ${fPrice(first.tp_initial, first.digits)}` : ''} · recommended risk {fPct(rec.perTrade, 2)}{rec.confirmed ? '' : ' (test size)'}
        </div>
        {fills.length > 1 || m.accounts.length > 1 ? (
          <div className="fills">
            {fills.map(f => (
              <div key={f.id}><span>{accountLabel(m.acctById.get(f.account_id))}</span><span>{f.volume} lots · risk {fPct(f.risk_pct, 2)}</span></div>
            ))}
            {fills.length > 1 && <div className="muted" style={{ fontSize: 11 }}>One idea on {fills.length} accounts: everything below applies to every fill.</div>}
          </div>
        ) : null}
        {fills.every(f => f.status === 'closed') && <div className="note" style={{ marginBottom: 12 }}>This trade has already closed ({fills.map(f => (f.r_multiple != null ? (f.r_multiple > 0 ? '+' : '') + f.r_multiple.toFixed(2) + 'R' : '—')).join(', ')}). Add its entry context now; the exit review follows.</div>}
        {warnings.length > 0 && <div className="warnbox">{warnings.map((w, i) => <div key={i}>{w}</div>)}</div>}

        <div className="sect"><div className="subhead">Confirmations</div><Chips options={confOpts} value={tags} onChange={setTags} /></div>
        <div className="sect"><div className="subhead">Setup</div><Chips options={setupOpts} value={setup} onChange={setSetup} multi={false} /></div>
        <div className="sect"><div className="subhead">Setup timeframe{tfSource}</div>
          <Chips options={tfList.map(x => ({ value: x, label: x }))} value={tf} onChange={setTf} multi={false} /></div>
        <div className="sect"><div className="subhead">Confidence · 1 = low, 10 = high</div>
          <Chips options={CONFIDENCE_OPTIONS} value={conf} onChange={setConf} multi={false} /></div>
        <div className="sect"><div className="subhead">Screenshot</div><ShotDrop files={shots} onChange={setShots} /></div>
        <div className="sect"><div className="subhead">Note (optional)</div>
          <textarea className="input" rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Quick thesis: what you're seeing right now…" /></div>
        {more ? (
          <div className="sect">
            <div className="subhead">Fundamental alignment (optional)</div>
            <Chips multi={false} value={fund} onChange={setFund} options={[{ value: 'aligned', label: 'Aligned' }, { value: 'neutral', label: 'Neutral' }, { value: 'against', label: 'Against' }]} />
            <div className="controls" style={{ marginTop: 12, marginBottom: 0 }}>
              <div className="field"><label>HR (bpm)</label><input type="number" value={hr} onChange={e => setHr(e.target.value)} /></div>
              <div className="field"><label>HRV (ms)</label><input type="number" value={hrv} onChange={e => setHrv(e.target.value)} /></div>
            </div>
          </div>
        ) : <button className="link" style={{ paddingLeft: 0 }} onClick={() => setMore(true)}>+ fundamental alignment, HR / HRV</button>}

        <div className="modal-actions">
          <span className="note"><span className="kbd">Ctrl</span> + <span className="kbd">Enter</span> saves</span>
          <div className="right">
            <button className="btn ghost" onClick={onClose} title="The trade stays flagged as incomplete in the log">Later</button>
            <button className="btn" onClick={save} disabled={saving}>Save to journal</button>
          </div>
        </div>
      </div>
    </div>
  );
}
