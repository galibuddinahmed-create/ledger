import React, { useEffect, useMemo, useState } from 'react';
import { reviewIdeas } from '../../shared/decisions.js';
import {
  ARCHIVE_CATEGORIES, ARCHIVE_COOLDOWN_SEC, ARCHIVE_MIN_REASON_LEN,
  archiveConfirmPhrase, extractArchiveNote, validateArchiveRequest,
} from '../../shared/archive-guard.js';
import { api, cls, fDate, fDateTime, fMoney, fR, isNum, plural } from '../lib.js';
import { Card, Chips } from './ui.jsx';

const cleanErr = e => String(e?.message || e || 'Failed').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// High-friction trade archiver tucked inside Settings → App & Backups.
// Collapsed by default so archiving is never an effortless one-click reaction on a bad trade.
export default function TradeArchiver({ m, toast }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState(null);

  const activeIdeas = useMemo(
    () => reviewIdeas((m.allTrades || m.trades).filter(t => !t.archived)).reverse(),
    [m.allTrades, m.trades],
  );
  const archivedIdeas = useMemo(
    () => reviewIdeas(m.archivedTrades || []).reverse(),
    [m.archivedTrades],
  );

  const filteredActive = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? activeIdeas.filter(i => i.symbol.toLowerCase().includes(q)
        || i.day.includes(q)
        || i.direction.includes(q)
        || (i.first?.setup || '').toLowerCase().includes(q))
      : activeIdeas;
    return list.slice(0, 25);
  }, [activeIdeas, query]);

  const unarchive = async idea => {
    if (!confirm(`Restore ${idea.symbol} ${idea.direction} (${idea.day}) to active statistics and equity curve?`)) return;
    try {
      await api.editTrade(idea.first.id, { archived: false });
      toast(`${idea.symbol} (${idea.day}) restored to active calculations.`);
    } catch (e) {
      toast('Could not restore: ' + cleanErr(e));
    }
  };

  return (
    <Card
      title="Archive trades"
      sub={`${archivedIdeas.length} archived · kept out of Trade review to protect journal integrity`}
    >
      {!open ? (
        <div className="row">
          <div>
            <div>Manage archived trades</div>
            <div className="h">
              Archiving hides a trade from every statistic, equity curve, sizing calculation and AI report.
              Only use this for data errors, accidental orders or retired strategies — never losses or mistakes.
            </div>
          </div>
          <button className="btn ghost small" onClick={() => setOpen(true)}>Open archiver…</button>
        </div>
      ) : (
        <>
          <div className="warnbox">
            <b>Protect your equity curve.</b> Removing trades you dislike makes expectancy, win rate, drawdown and
            Kelly risk sizing look better than reality — which leads to over-risking real money. Archiving requires a
            non-performance category, a written audit reason, a {ARCHIVE_COOLDOWN_SEC}-second pause and typed confirmation.
          </div>

          <div className="subhead" style={{ marginTop: 0 }}>Archive an active trade</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
            <input
              className="input"
              type="text"
              style={{ maxWidth: 300 }}
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search pair, date (YYYY-MM-DD), direction…"
            />
            <span className="note">Showing {filteredActive.length} of {plural(activeIdeas.length, 'active trade')}</span>
            <span style={{ flex: 1 }} />
            <button className="btn ghost small" onClick={() => { setOpen(false); setQuery(''); }}>Close</button>
          </div>

          {filteredActive.length === 0 ? (
            <div className="note">No matching active trades.</div>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr><th>Date</th><th>Pair</th><th>Side</th><th className="num">Result</th><th className="num">Fills</th><th /></tr>
                </thead>
                <tbody>
                  {filteredActive.map(i => (
                    <tr key={i.key}>
                      <td>{fDate(i.open_time)}</td>
                      <td><b>{i.symbol}</b></td>
                      <td><span className={'dir ' + i.direction}>{i.direction}</span></td>
                      <td className={'num ' + cls(i.r)}>{i.status === 'open' ? 'open' : isNum(i.r) ? fR(i.r) : '—'}</td>
                      <td className="num muted">{i.fills.length}</td>
                      <td className="num">
                        <button className="btn danger small" onClick={() => setTarget(i)}>Archive…</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="subhead" style={{ marginTop: 18 }}>Archived trades ({archivedIdeas.length})</div>
          {archivedIdeas.length === 0 ? (
            <div className="note">No trades are currently archived.</div>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr><th>Date</th><th>Pair</th><th>Side</th><th className="num">Result</th><th>Audit note</th><th /></tr>
                </thead>
                <tbody>
                  {archivedIdeas.map(i => {
                    const note = extractArchiveNote(i.first?.exit_notes);
                    return (
                      <tr key={i.key}>
                        <td>{fDate(i.open_time)}</td>
                        <td><b>{i.symbol}</b></td>
                        <td><span className={'dir ' + i.direction}>{i.direction}</span></td>
                        <td className={'num ' + cls(i.r)}>{i.status === 'open' ? 'open' : isNum(i.r) ? fR(i.r) : '—'}</td>
                        <td className="muted" style={{ whiteSpace: 'normal', maxWidth: 320 }}>{note || '—'}</td>
                        <td className="num">
                          <button className="btn ghost small" onClick={() => unarchive(i)}>Unarchive</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {target && (
        <ArchiveTradeModal
          idea={target}
          onClose={() => setTarget(null)}
          onDone={() => {
            setTarget(null);
            toast(`${target.symbol} (${target.day}) archived and logged.`);
          }}
          toast={toast}
        />
      )}
    </Card>
  );
}

function ArchiveTradeModal({ idea, onClose, onDone, toast }) {
  const [step, setStep] = useState(1);
  const [category, setCategory] = useState(null);
  const [reason, setReason] = useState('');
  const [ackLoss, setAckLoss] = useState(false);
  const [ackRisk, setAckRisk] = useState(false);
  const [typed, setTyped] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(ARCHIVE_COOLDOWN_SEC);
  const [saving, setSaving] = useState(false);

  const t = idea.first;
  const expectedPhrase = archiveConfirmPhrase({ symbol_norm: idea.symbol, day: idea.day, open_time: idea.open_time });
  const trimmedReason = reason.trim();
  const step1Ready = !!category && trimmedReason.length >= ARCHIVE_MIN_REASON_LEN && ackLoss && ackRisk;
  const isLoss = isNum(idea.r) && idea.r < 0;

  useEffect(() => {
    if (step !== 2) return;
    setSecondsLeft(ARCHIVE_COOLDOWN_SEC);
    const id = setInterval(() => {
      setSecondsLeft(s => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [step]);

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const guard = {
    category,
    reason: trimmedReason,
    acknowledgedLoss: ackLoss,
    acknowledgedRisk: ackRisk,
    confirmPhrase: typed.trim(),
  };
  const check = validateArchiveRequest({ symbol_norm: idea.symbol, day: idea.day, open_time: idea.open_time }, guard);
  const canSubmit = step === 2 && secondsLeft === 0 && check.ok && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await api.editTrade(t.id, { archived: true, archiveGuard: guard });
      onDone();
    } catch (e) {
      toast('Could not archive: ' + cleanErr(e));
      setSaving(false);
    }
  };

  const catOpts = ARCHIVE_CATEGORIES.map(c => ({ value: c.id, label: c.label }));
  const resultText = idea.status === 'open' ? 'open' : isNum(idea.r) ? fR(idea.r) : 'no R';

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="modal">
        <h4>
          Archive {idea.symbol} <span className={'dir ' + idea.direction}>{idea.direction}</span>
          <span className="flag ghost" style={{ marginLeft: 'auto' }}>Step {step} of 2</span>
        </h4>
        <div className="sub2">
          {fDateTime(idea.open_time)} · result <span className={cls(idea.r)}>{resultText}</span>
          {isNum(t.net_pnl) ? ` (${fMoney(t.net_pnl, t.account_currency)})` : ''} · {plural(idea.fills.length, 'fill')}
        </div>

        {isLoss && (
          <div className="dangerbox">
            <b>Losing trade ({fR(idea.r)}).</b> Archiving real losses makes your edge and equity curve look artificially
            stronger than reality and pushes Kelly sizing too high. If this was a valid live trade or a rule-break loss,
            keep it in your record and tag it instead.
          </div>
        )}

        {step === 1 ? (
          <>
            <div className="sect">
              <div className="subhead">1. Why does this trade not belong in your live record?</div>
              <Chips options={catOpts} value={category} onChange={setCategory} multi={false} />
            </div>

            <div className="sect">
              <div className="subhead">
                2. Written audit justification <span className="muted">({trimmedReason.length}/{ARCHIVE_MIN_REASON_LEN} chars min)</span>
              </div>
              <textarea
                className="input"
                rows={3}
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="Explain specifically what happened (permanently appended to the trade's audit note)…"
              />
            </div>

            <div className="sect">
              <div className="subhead">3. Integrity confirmation</div>
              <label className="archive-check">
                <input type="checkbox" checked={ackLoss} onChange={e => setAckLoss(e.target.checked)} />
                <span>I am <b>not</b> archiving this trade because it lost money, broke a rule, or felt bad.</span>
              </label>
              <label className="archive-check">
                <input type="checkbox" checked={ackRisk} onChange={e => setAckRisk(e.target.checked)} />
                <span>I understand hiding real trades corrupts my equity curve, expectancy, drawdown and sizing.</span>
              </label>
            </div>

            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn danger" disabled={!step1Ready} onClick={() => setStep(2)}>
                Continue to final check →
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="warnbox">
              <b>Final pause.</b> All {plural(idea.fills.length, 'fill')} of this trade decision will be excluded from
              Overview, Edge, Sizing, Execution, Normality, Returns, Risk of ruin, Accounts and Ask AI. Your reason will
              be stamped onto the trade permanently.
            </div>

            <div className="sect">
              <div className="subhead">Type this exact confirmation phrase (paste disabled)</div>
              <div className="archive-phrase">{expectedPhrase}</div>
              <input
                className="input"
                type="text"
                autoFocus
                value={typed}
                onChange={e => setTyped(e.target.value)}
                onPaste={e => e.preventDefault()}
                placeholder={expectedPhrase}
              />
            </div>

            <div className="modal-actions">
              <button className="btn ghost" disabled={saving} onClick={() => { setStep(1); setTyped(''); }}>← Back</button>
              <div className="right">
                <button className="btn ghost" disabled={saving} onClick={onClose}>Cancel</button>
                <button className="btn danger" disabled={!canSubmit} onClick={submit}>
                  {saving ? 'Archiving…' : secondsLeft > 0 ? `Wait ${secondsLeft}s…` : 'Archive trade'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
