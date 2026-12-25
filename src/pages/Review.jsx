import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, fR, fPct, fPrice, fDate, fDateTime, fTime, fDuration, fMoney, cls, accountLabel, shotUrl, isNum, EXIT_LABEL, plural, CONFIDENCE_OPTIONS } from '../lib.js';
import { Card, PageHead, Chips, ShotDrop, Lightbox, VerdictBadge } from '../components/ui.jsx';
import { JOURNAL_TIMEFRAMES } from '../../shared/symbols.js';
import { reviewIdeas, ideasByDay, dayKey, targetR } from '../../shared/decisions.js';
import { coilMatchesForIdeas, coilSummaryByDay, tradeCoilMatch } from '../../shared/coils.js';
import { regimeLabelsForIdeas, buildRegimeIndex, regimeDayInfo, tradeRegimeLabels } from '../../shared/regime.js';
import { useAlertSetups, useAlertContext, SetupTable } from '../components/Alerts.jsx';

const PAGE = 50;
const nice = s => new Date(s + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const short = s => new Date(s + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const sgn = (v, d = 1) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) : '');
const RATINGS = [[1, 'Poor'], [2, 'Below par'], [3, 'OK'], [4, 'Good'], [5, 'Excellent']];
const keyOf = t => t.decision_id ?? `t${t.id}`;
// screenshots of an idea: each account's fill holds its own copy of the same file, so show each file once
const ideaShots = idea => { const seen = new Set(); return idea.fills.flatMap(f => f.screenshots || []).filter(s => !seen.has(s.file) && seen.add(s.file)); };
const ideaR = idea => (idea.status === 'open' ? 'open' : fR(idea.r));

// Trade review & diary: a day view (calendar, that day's trades and its diary) and a trade view (screenshot beside the
// details, previous / next through the list it was opened from). One row per trade idea; account tabs inside a trade.
export default function Review({ m, reviewId, setReviewId, openEntry, openExit, openReview, toast, now }) {
  const ideas = useMemo(() => reviewIdeas(m.filtered), [m.filtered]);
  const archivedIdeas = useMemo(() => reviewIdeas(m.archivedTrades || []), [m.archivedTrades]);
  const days = useMemo(() => ideasByDay(ideas), [ideas]);
  const coilByKey = useMemo(() => coilMatchesForIdeas(ideas, m.coils || [], m.alerts || []), [ideas, m.coils, m.alerts]);
  const coilDays = useMemo(() => coilSummaryByDay(ideas, coilByKey), [ideas, coilByKey]);
  const regimeIdx = useMemo(() => buildRegimeIndex(m.events || [], m.alerts || []), [m.events, m.alerts]);
  const regimeByKey = useMemo(() => regimeLabelsForIdeas(ideas, { events: m.events || [], alerts: m.alerts || [], coverage: m.calendarCoverage }), [ideas, m.events, m.alerts, m.calendarCoverage]);
  const diaryDays = useMemo(() => new Map(m.diary.map(d => [d.date, d])), [m.diary]);
  const allTrades = m.allTrades || m.trades;
  const fillById = useMemo(() => new Map(allTrades.map(t => [t.id, t])), [allTrades]);
  const viewed = reviewId != null ? fillById.get(reviewId) : null;
  // the idea being viewed, even when the filter hides it or its account is archived
  const idea = useMemo(() => {
    if (!viewed) return null;
    const k = keyOf(viewed);
    return ideas.find(i => i.key === k) || reviewIdeas(allTrades.filter(t => keyOf(t) === k))[0];
  }, [viewed, ideas, allTrades]);

  const [day, setDay] = useState(() => (viewed ? dayKey(viewed.open_time) : ideas.length ? ideas[ideas.length - 1].day : dayKey(Date.now())));
  const [mode, setMode] = useState('day');          // 'day' | 'all'
  const [from, setFrom] = useState('day');          // which list the trade view walks
  const [show, setShow] = useState('all');
  const [sort, setSort] = useState({ k: 'open_time', dir: -1 });
  const [pageN, setPageN] = useState(1);

  const allRows = useMemo(() => {
    let r = show === 'archived' ? archivedIdeas : ideas;
    if (show === 'pending') r = r.filter(i => i.incomplete);
    if (show === 'open') r = r.filter(i => i.status === 'open');
    if (show === 'noctx') r = r.filter(i => i.noContext);
    if (show === 'coil') r = r.filter(i => coilByKey.has(i.key));
    if (show === 'pre-event') r = r.filter(i => regimeByKey.get(i.key)?.eventProximity === 'pre-event');
    if (show === 'cb') r = r.filter(i => regimeByKey.get(i.key)?.cbWeek === true);
    if (show === 'burst') r = r.filter(i => regimeByKey.get(i.key)?.alertBurst?.active);
    if (show === 'holiday') r = r.filter(i => regimeByKey.get(i.key)?.holiday === true);
    const k = sort.k;
    // empty values always last; text compared as text, numbers as numbers; ties newest first
    const cmp = (x, y) => (typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y);
    return [...r].sort((a, b) => {
      const x = a[k] ?? null, y = b[k] ?? null;
      if (x == null || y == null) return x == null && y == null ? b.open_time - a.open_time : x == null ? 1 : -1;
      return cmp(x, y) * sort.dir || b.open_time - a.open_time;
    });
  }, [ideas, archivedIdeas, show, sort, coilByKey, regimeByKey]);

  const dayIdeas = days.get(day)?.ideas || [];
  const open = (i, list) => { setFrom(list); setReviewId(i.first.id); };
  const alertSetups = useAlertSetups(m, now);
  const alertCtx = useAlertContext(m);
  const daySetups = useMemo(() => alertSetups.filter(s => s.day === day), [alertSetups, day]);

  if (idea) {
    const list = from === 'all' ? allRows : days.get(idea.day)?.ideas || [];
    const items = list.some(i => i.key === idea.key) ? list : [idea];
    const setupShots = alertSetups
      .filter(s => s.scanner === 'ses' && s.status === 'taken' && s.ideas.some(i => i.key === idea.key))
      .flatMap(s => s.screenshots);
    const ideaCoil = coilByKey.has(idea.key) ? coilByKey.get(idea.key) : tradeCoilMatch(idea, m.coils || [], m.alerts || []);
    const ideaRegime = regimeByKey.has(idea.key) ? regimeByKey.get(idea.key) : tradeRegimeLabels(idea, { index: regimeIdx, coverage: m.calendarCoverage });
    return (
      <Viewer m={m} idea={idea} fill={viewed} list={items} from={from} setupShots={setupShots} coil={ideaCoil} regime={ideaRegime} toast={toast} openEntry={openEntry} openExit={openExit}
        go={(i, t) => setReviewId((t || i.fills.find(f => f.account_id === viewed.account_id) || i.first).id)}
        back={() => { if (from === 'day') { setDay(idea.day); setMode('day'); } setReviewId(null); }} />
    );
  }

  // days with trades or a diary entry, for previous / next day
  const known = [...new Set([...days.keys(), ...diaryDays.keys()])].sort();
  const stepDay = dir => { const i = dir > 0 ? known.find(d => d > day) : [...known].reverse().find(d => d < day); if (i) setDay(i); };
  const th = (k, label, num) => <th className={'sortable' + (num ? ' num' : '')} onClick={() => setSort(s => ({ k, dir: s.k === k ? -s.dir : -1 }))}>{label}{sort.k === k ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</th>;
  const dayInfo = days.get(day);
  const dayCoil = coilDays.get(day);
  const dayRegime = regimeDayInfo(day, m.events || [], m.calendarCoverage, regimeIdx);
  const coilTotal = coilByKey.size;
  const preN = [...regimeByKey.values()].filter(x => x.eventProximity === 'pre-event').length;
  const cbN = [...regimeByKey.values()].filter(x => x.cbWeek === true).length;
  const burstN = [...regimeByKey.values()].filter(x => x.alertBurst?.active).length;
  const holN = [...regimeByKey.values()].filter(x => x.holiday === true).length;
  const incompleteN = ideas.filter(i => i.incomplete).length;
  const dayDiary = diaryDays.get(day);

  return (
    <>
      <PageHead
        title="Trade review & diary"
        right={(
          <div className="head-right">
            {incompleteN > 0 ? (
              <VerdictBadge
                cls="mid"
                label={`${plural(incompleteN, 'incomplete trade')}`}
                title="Click to jump to incomplete trades needing confirmations or screenshots"
                onClick={() => { setMode('all'); setShow('pending'); setPageN(1); }}
              />
            ) : (
              <VerdictBadge cls="pos" label="All reviewed" />
            )}
            <div className="seg">{[['day', 'By day'], ['all', 'All trades']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{l}</button>)}</div>
          </div>
        )}
      />
      {mode === 'day' ? (
        <div className="review-layout">
          <Calendar days={days} coilDays={coilDays} regimeIdx={regimeIdx} events={m.events || []} coverage={m.calendarCoverage} diary={diaryDays} day={day} setDay={d => { setDay(d); setMode('day'); }} />
          <Card className="day-card">
            <div className="day-head">
              <div>
                <div className="day-title">{nice(day)}{dayCoil?.isCoilDay && (
                  <span className="coil-day" title={`Majority of trades on this day (${dayCoil.coilTrades}/${dayCoil.totalTrades}) matched a COIL 3+ cluster${dayCoil.loggedCount ? ` (${dayCoil.loggedCount} logged` : ''}${dayCoil.loggedCount && dayCoil.inferredCount ? ', ' : dayCoil.inferredCount ? ' (' : ''}${dayCoil.inferredCount ? `${dayCoil.inferredCount} inferred` : ''}${(dayCoil.loggedCount || dayCoil.inferredCount) ? ')' : ''}${dayCoil.topLabel ? ` · top ${dayCoil.topLabel}` : ''}`}>
                    COIL day · {dayCoil.coilTrades}/{dayCoil.totalTrades}
                  </span>
                )}{dayRegime.cbWeek && <span className="reg-chip cb" style={{ marginLeft: 6 }} title={`${dayRegime.cbWeekCount} central-bank rate decisions this London week`}>CB week</span>}{dayRegime.holiday && <span className="reg-chip hol" style={{ marginLeft: 6 }} title={dayRegime.holidayName || 'UK/US holiday'}>holiday</span>}</div>
                <div className="note">{dayInfo ? <>{plural(dayInfo.ideas.length, 'trade')}{dayInfo.closed ? <> · <span className={cls(dayInfo.r)}>{fR(dayInfo.r, 1)}</span></> : ''}</> : 'no trades'}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn ghost small" onClick={() => stepDay(-1)} disabled={!known.some(d => d < day)} title="Previous day with trades or notes">◀</button>
                <button className="btn ghost small" onClick={() => stepDay(1)} disabled={!known.some(d => d > day)} title="Next day with trades or notes">▶</button>
                <button className="btn ghost small" onClick={() => setDay(dayKey(Date.now()))}>Today</button>
              </div>
            </div>
            {(dayInfo || daySetups.length > 0 || dayDiary?.rating) && (
              <div className="day-stats">
                <div><span>Result: </span><b className={dayInfo?.closed ? cls(dayInfo.r) : ''}>{dayInfo?.closed ? fR(dayInfo.r, 1) : '—'}</b></div>
                <div><span>Trades: </span><b>{dayIdeas.length}</b></div>
                {dayCoil?.coilTrades > 0 && <div><span>COIL: </span><b>{dayCoil.coilTrades}/{dayCoil.totalTrades}{dayCoil.topBias ? ` (${dayCoil.topBias})` : ''}</b></div>}
                {daySetups.length > 0 && <div><span>Alerts: </span><b>{daySetups.filter(s => s.status === 'taken').length}/{daySetups.length} taken</b></div>}
                {dayDiary?.rating && <div><span>Rating: </span><b>{dayDiary.rating}/5</b></div>}
              </div>
            )}
            {dayIdeas.length === 0 ? <div className="note" style={{ margin: '6px 0 4px' }}>No trades on this day{m.filtered.length !== m.trades.length ? ' with the current filter' : ''}.</div> : (
              <>
                <div className="scroll">
                  <table className="rows-click daytrades">
                    <tbody>{dayIdeas.map(i => <IdeaRow key={i.key} i={i} m={m} coil={coilByKey.get(i.key)} regime={regimeByKey.get(i.key)} onClick={() => open(i, 'day')} />)}</tbody>
                  </table>
                </div>
                <div style={{ marginTop: 10 }}><button className="btn" onClick={() => open(dayIdeas[0], 'day')}>Review {dayIdeas.length === 1 ? 'this trade' : `these ${dayIdeas.length} trades`} ▶</button></div>
              </>
            )}
            {(m.alerts || []).length > 0 && (<>
              <div className="subhead" style={{ marginTop: 22 }}>Scanner alerts{daySetups.length ? ` · ${daySetups.filter(s => s.status === 'taken').length} of ${daySetups.length} taken` : ''}</div>
              <SetupTable setups={daySetups} m={m} ctx={alertCtx} openReview={openReview} day />
            </>)}
            <div className="subhead" style={{ marginTop: 22 }}>Diary</div>
            <DiaryBox key={day} m={m} date={day} toast={toast} />
          </Card>
        </div>
      ) : (
        <Card title="All trades" sub={`${plural(allRows.length, 'trade')} · ${show === 'archived' ? 'archived · excluded from all calculations' : 'one row per idea'}`}>
          <div className="tab-bar" style={{ marginBottom: 12 }}>
            {[['all', 'All'], ['coil', `COIL (${coilTotal})`], ...(preN ? [['pre-event', `Pre-event (${preN})`]] : []), ...(cbN ? [['cb', `CB week (${cbN})`]] : []), ...(burstN ? [['burst', `Burst (${burstN})`]] : []), ...(holN ? [['holiday', `Holiday (${holN})`]] : []), ['pending', `Incomplete (${incompleteN})`], ['open', 'Open'], ['noctx', 'No context'], ...(archivedIdeas.length ? [['archived', `Archived (${archivedIdeas.length})`]] : [])].map(([k, l]) =>
              <button key={k} className={'tab-btn' + (show === k ? ' on' : '')} onClick={() => { setShow(k); setPageN(1); }}>{l}</button>)}
          </div>
          <div className="scroll">
            <table className="rows-click log">
              <thead><tr>{th('open_time', 'Opened')}{th('symbol', 'Instrument')}<th>Dir</th><th>Accounts</th>{th('timeframe', 'TF')}<th>Setup</th>{th('exit_type', 'Exit')}{th('r', 'R', true)}<th></th></tr></thead>
              <tbody>
                {allRows.slice(0, pageN * PAGE).map(i => {
                  const acct = i.accounts > 1 ? `${i.accounts} accounts` : accountLabel(m.acctById.get(i.first.account_id));
                  return (
                    <tr key={i.key} onClick={() => open(i, 'all')}>
                      <td>{fDateTime(i.open_time)}</td><td>{i.symbol}</td><td><span className={'dir ' + i.direction}>{i.direction}</span></td>
                      <td className="muted trunc" title={acct}>{acct}</td><td>{i.timeframe || '—'}</td>
                      <td className="trunc" title={i.setup || ''}>{i.setup || <span className="muted">—</span>}</td>
                      <td>{i.status === 'open' ? <span className="flag open">open</span> : EXIT_LABEL[i.exit_type] || '—'}</td>
                      <td className={'num ' + cls(i.r)}>{i.status === 'open' ? '' : fR(i.r)}</td>
                      <td className="badges-cell"><RowBadges i={i} coil={coilByKey.get(i.key)} regime={regimeByKey.get(i.key)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {allRows.length > pageN * PAGE && <div style={{ textAlign: 'center', marginTop: 10 }}><button className="btn ghost small" onClick={() => setPageN(n => n + 1)}>Show more</button></div>}
        </Card>
      )}
    </>
  );
}

const Flags = ({ i }) => (i.incomplete ? <span className="flag" title="Needs confirmations / screenshot">!</span> : i.noContext ? <span className="flag ghost" title="Imported without context">imp</span> : null);

function CoilBadge({ coil }) {
  if (!coil) return null;
  const inferred = coil.kind === 'inferred';
  const title = inferred
    ? `Inferred COIL (before 2.07): ${coil.count} distinct SES alerts sharing ${coil.ccy}${coil.side} within 30m — ${coil.pairs.join(', ')}`
    : `Logged COIL 3+ alert from SmaEngulfScanner: ${coil.pairs.join(', ')}`;
  return <span className={'coil-chip' + (inferred ? ' inferred' : '')} title={title}>{inferred ? 'COIL~' : 'COIL'} {coil.label}</span>;
}

function RegimeBadges({ regime }) {
  if (!regime) return null;
  const chips = [];
  if (regime.eventProximity === 'pre-event') chips.push(<span key="pre" className="reg-chip event" title={`High-impact event ${Math.round(regime.eventDeltaMin)}m after entry: ${regime.eventName}`}>pre-event</span>);
  else if (regime.eventProximity === 'post-event') chips.push(<span key="post" className="reg-chip" title={`High-impact event ${Math.round(-regime.eventDeltaMin)}m before entry: ${regime.eventName}`}>post-event</span>);
  if (regime.cbWeek === true) chips.push(<span key="cb" className="reg-chip cb" title={`${regime.cbWeekCount} central-bank rate decisions in this London week`}>CB week</span>);
  if (regime.alertBurst?.active) chips.push(<span key="burst" className="reg-chip burst" title={`${regime.alertBurst.recent} SES alerts in prior 60m after ${regime.alertBurst.quiet} in prior 2h`}>burst</span>);
  if (regime.holiday === true) chips.push(<span key="hol" className="reg-chip hol" title={regime.holidayName || 'UK/US market holiday'}>holiday</span>);
  return chips.length ? <>{chips}</> : null;
}

const RowBadges = ({ i, coil, regime }) => (coil || regime?.eventProximity === 'pre-event' || regime?.eventProximity === 'post-event' || regime?.cbWeek || regime?.alertBurst?.active || regime?.holiday || i.incomplete || i.noContext)
  ? <span className="row-badges"><CoilBadge coil={coil} /><RegimeBadges regime={regime} /><Flags i={i} /></span>
  : null;

function IdeaRow({ i, m, coil, regime, onClick }) {
  const shot = ideaShots(i)[0];
  return (
    <tr onClick={onClick}>
      <td className="thumb">{shot ? <img src={shotUrl(shot.file)} alt="" /> : <div className="noshot" title="No screenshot" />}</td>
      <td>{fTime(i.open_time)}</td><td>{i.symbol}</td><td><span className={'dir ' + i.direction}>{i.direction}</span></td>
      <td className="muted trunc">{i.accounts > 1 ? `×${i.accounts} accounts` : accountLabel(m.acctById.get(i.first.account_id))}</td>
      <td className="trunc">{[i.timeframe, i.setup].filter(Boolean).join(' · ') || <span className="muted">—</span>}</td>
      <td className={'num ' + cls(i.r)}>{i.status === 'open' ? <span className="flag open">open</span> : fR(i.r)}</td>
      <td><RowBadges i={i} coil={coil} regime={regime} /></td>
    </tr>
  );
}

// ---------- trade view ----------
function Viewer({ m, idea, fill, list, from, setupShots, coil, regime, go, back, toast, openEntry, openExit }) {
  const idx = list.findIndex(i => i.key === idea.key), n = list.length;
  const top = useRef(null);
  const t = fill;
  const [edit, setEdit] = useState(false);
  useEffect(() => { setEdit(false); }, [t.id]);
  // each trade starts with the screenshot in view (the filter bar scrolls away)
  useEffect(() => { top.current?.scrollIntoView({ block: 'start' }); }, [idea.key]);
  // ← → for previous / next, Esc for back; not while typing, in a prompt or with a screenshot enlarged
  useEffect(() => {
    const k = e => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
      const tag = e.target?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.target?.isContentEditable || document.querySelector('.modal, .lightbox')) return;
      if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); go(list[idx - 1]); }
      else if (e.key === 'ArrowRight' && idx < n - 1) { e.preventDefault(); go(list[idx + 1]); }
      else if (e.key === 'Escape') back();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [idx, n, list, go, back]);

  return (
    <div className="viewer" ref={top}>
      <div className="viewer-bar">
        <button className="btn ghost small" onClick={back} title="Esc">← {from === 'day' ? short(idea.day) : 'All trades'}</button>
        <button className="btn ghost small" onClick={() => go(list[idx - 1])} disabled={idx <= 0} title="Previous trade (←)">◀ Previous</button>
        <span className="vb-title"><b>{idea.symbol}</b> <span className={'dir ' + idea.direction}>{idea.direction}</span> <span className={cls(idea.r)}>{ideaR(idea)}</span>{t.archived ? <span className="flag ghost" title="Archived: excluded from all calculations">archived</span> : null} <span className="muted">· trade {idx + 1} of {n}</span></span>
        <button className="btn ghost small" onClick={() => go(list[idx + 1])} disabled={idx >= n - 1} title="Next trade (→)">Next ▶</button>
        <span style={{ flex: 1 }} />
        {t.context === 'pending' && !t.archived && <button className="btn small" onClick={() => openEntry(t.decision_id)}>Add confirmations</button>}
        {t.status === 'closed' && !t.exit_reviewed && !t.archived && <button className="btn small ghost" onClick={() => openExit(t.decision_id)}>Exit review</button>}
        <button className="btn small ghost" onClick={async () => {
          const next = !t.archived;
          await api.editTrade(t.id, { archived: next });
          toast(next ? 'Trade archived (excluded from all calculations).' : 'Trade restored to active calculations.');
        }}>{t.archived ? 'Unarchive' : 'Archive'}</button>
        <button className="btn small ghost" onClick={() => setEdit(!edit)}>{edit ? 'Done editing' : 'Edit'}</button>
      </div>
      {n > 1 && n <= 60 && (
        <div className="strip">{list.map(i => (
          <button key={i.key} className={'trade-chip' + (i.key === idea.key ? ' on' : '')} onClick={() => go(i)}>
            {from === 'day' ? fTime(i.open_time) : fDate(i.open_time)} {i.symbol} <span className={cls(i.r)}>{i.status === 'open' ? 'open' : sgn(i.r, 1)}</span>
          </button>
        ))}</div>
      )}
      <Detail m={m} idea={idea} t={t} setupShots={setupShots} coil={coil} regime={regime} edit={edit} pick={f => go(idea, f)} toast={toast} />
    </div>
  );
}

// Not remounted per trade, so the day's diary below stays open and keeps its typing while moving through that day.
function Detail({ m, idea, t, setupShots, coil, regime, edit, pick, toast }) {
  const [d, setD] = useState(null);
  const [shot, setShot] = useState(null);
  const [zoom, setZoom] = useState(null);
  useEffect(() => { setShot(null); setZoom(null); }, [idea.key]);
  useEffect(() => { setD(null); }, [t.id]);
  useEffect(() => { let live = true; api.tradeDetail(t.id).then(x => live && setD(x)); return () => { live = false; }; }, [t.id, t.updated_at]);
  const shots = ideaShots(idea);
  const seen = new Set(shots.map(s => s.file));
  for (const s of setupShots) {
    if (seen.has(s.file)) continue;
    seen.add(s.file);
    shots.push({ ...s, shared: true });
  }
  shots.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
  const cur = shots.find(s => s.file === shot) || shots[0];
  const acct = m.acctById.get(t.account_id);
  const rules = m.tags.filter(x => x.kind === 'rule');
  // the target in R follows TP moves; the target at entry is kept beside it once it has moved
  const tR = targetR(t);
  const plannedText = !tR ? '' : tR.removed ? `no target now (was ${tR.first.toFixed(2)}R)`
    : `planned ${tR.now.toFixed(2)}R${tR.moved && isNum(tR.first) ? ` (was ${tR.first.toFixed(2)}R)` : ''}`;
  const near = (a, b) => a == null || b == null || Math.abs(a - b) <= 0.5 * 10 ** -(t.digits ?? 5);
  const slNow = t.sl_current ?? t.sl_initial, tpNow = t.tp_current ?? t.tp_initial;
  const stopsMoved = !near(slNow, t.sl_initial) || !near(tpNow, t.tp_initial) || (!tpNow) !== (!t.tp_initial);
  const money = v => fMoney(v, t.account_currency).replace('+', '');
  const fStops = v => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) : '—');   // MAE / MFE in stop distances
  const comm = t.risk_total > 0 && t.risk_money > 0 ? t.risk_total - t.risk_money : 0;
  const riskMoney = !t.risk_money ? '' : comm > 0.005
    ? ` · ${money(t.risk_total)} (${money(t.risk_money)} to the stop + ${money(comm)} commission${t.status !== 'closed' ? ', estimated' : ''})`
    : ` · ${money(t.risk_money)}`;

  // a screenshot belongs to the whole idea, like one added in the entry prompt: every account's fill gets it
  const addShots = async updater => {
    for (const f of updater([])) await api.attachShot(idea.fills.map(x => x.id), f, t.status === 'closed' ? 'exit' : 'entry');
  };
  const removeShot = s => {
    if (!confirm('Remove this screenshot from the trade?')) return;
    for (const x of idea.fills.flatMap(f => f.screenshots || []).filter(x => x.file === s.file)) api.removeShot(x.id);
  };

  const plan = [
    ['Opened', fDateTime(t.open_time)],
    ['Closed', t.close_time ? fDateTime(t.close_time) : 'still open'],
    ['Entry', `${fPrice(t.entry_price, t.digits)}${isNum(t.requested_price) ? ` (requested ${fPrice(t.requested_price, t.digits)})` : ''}`],
    ['Exit', t.exit_price ? `${fPrice(t.exit_price, t.digits)}${t.partials ? ' · partial closes' : ''}` : '—'],
    ['Stop / target', <>{fPrice(t.sl_initial, t.digits)} / {fPrice(t.tp_initial, t.digits)}
      {stopsMoved && <span className="muted"> · {t.status === 'open' ? 'now' : 'last'} {slNow ? fPrice(slNow, t.digits) : 'none'} / {tpNow ? fPrice(tpNow, t.digits) : 'none'}</span>}</>],
    ['MAE / MFE', isNum(t.mae_r) || isNum(t.mfe_r) ? `${fStops(t.mae_r)} / ${fStops(t.mfe_r)} × stop` : '—'],
    ...(t.exit_type === 'manual' ? [['Held to plan', t.held_r != null ? <span className={cls(t.held_r)}>{fR(t.held_r)} ({t.held_status === 'timeout' ? 'time limit' : t.held_status === 'sl' ? 'stop would have hit' : 'target would have hit'})</span> : t.held_status === 'tracking' ? 'EA still tracking…' : 'not available']] : []),
  ];
  const costs = [
    ['Account', `${accountLabel(acct)}${acct?.broker ? ' · ' + acct.broker : ''}`],
    ['Risk', `${fPct(t.risk_pct, 2)} actual · ${t.planned_risk_money != null ? `${money(t.planned_risk_money)} (${fPct(t.planned_risk_pct, 2)})` : fPct(t.planned_risk_pct, 2)} ${t.planned_risk_source === 'account' ? `planned for this account${t.planned_risk_band ? ` (flip band ${t.planned_risk_band.index + 1} of ${t.planned_risk_band.of}, from ${money(t.planned_risk_band.from)})` : ''}` : 'planned (recommended)'}${riskMoney}`],
    ['Costs', `${fMoney((t.commission || 0) + (t.swap || 0) + (t.fee || 0), t.account_currency)} (comm. ${fMoney(t.commission, t.account_currency)}, swap ${fMoney(t.swap, t.account_currency)}${t.fee ? `, fee ${fMoney(t.fee, t.account_currency)}` : ''})`],
    ['Slippage', isNum(t.slippage_pips) ? `${t.slippage_pips.toFixed(2)} pips · ${fR(t.slippage_r, 3)}` : '—'],
    ['Spread at entry', isNum(t.spread_points) ? `${t.spread_points} points` : '—'],
  ];
  const kv = rows => <div className="kv">{rows.map(([k, v]) => <React.Fragment key={k}><div className="k">{k}</div><div style={{ overflowWrap: 'anywhere' }}>{v}</div></React.Fragment>)}</div>;

  return (
    <div className="viewer-body">
      <div className="shotcol">
        <div className="shot">
          {cur ? <img src={shotUrl(cur.file)} alt="" onClick={() => setZoom(shotUrl(cur.file))} title="Click to enlarge" /> : <div className="note" style={{ padding: 40 }}>No screenshot attached</div>}
        </div>
        <div className="thumbs">
          {shots.map(s => (
            <div key={s.file} className={'th' + (s === cur ? ' on' : '')} onClick={() => setShot(s.file)} title={s.shared ? 'Shared SES setup screenshot' : s.phase}>
              <img src={shotUrl(s.file)} alt="" />
              {s.shared ? <span className="shot-source">SES</span> : <button className="x" onClick={e => { e.stopPropagation(); removeShot(s); }}>✕</button>}
            </div>
          ))}
        </div>
        <div style={{ marginTop: 8 }}><ShotDrop files={[]} onChange={addShots} pasteTarget={false} label="Click or drop a screenshot to add it" /></div>
      </div>

      <div className="card detcol">
        <div className="facts">
          <div><div className="l">Result</div><div className={'v ' + cls(t.r_multiple)}>{t.status === 'open' ? 'open' : fR(t.r_multiple)}</div><div className="s">{fMoney(t.net_pnl, t.account_currency)}</div></div>
          <div><div className="l">Exit</div><div className="v">{t.status === 'open' ? '—' : EXIT_LABEL[t.exit_type] || '—'}</div><div className="s" title="The target in R (net of commission) against the stop at entry">{plannedText}</div></div>
          <div><div className="l">Held</div><div className="v">{t.close_time ? fDuration(t.close_time - t.open_time) : '—'}</div><div className="s">{t.timeframe || ''}</div></div>
        </div>
        {idea.fills.length > 1 && (
          <div className="acct-tabs">{idea.fills.map(f => (
            <button key={f.id} className={f.id === t.id ? 'on' : ''} onClick={() => pick(f)}>
              {accountLabel(m.acctById.get(f.account_id))} <span className={cls(f.r_multiple)}>{f.status === 'open' ? 'open' : fR(f.r_multiple)}</span>
            </button>
          ))}</div>
        )}
        <div className="badges">
          <CoilBadge coil={coil} />
          <RegimeBadges regime={regime} />
          {[t.market, t.timeframe, t.setup, fDate(t.open_time), t.source === 'import' ? 'imported' : 'EA', t.confidence != null ? `confidence ${t.confidence}/10` : null, t.fundamental ? 'fundamentals: ' + t.fundamental : null, regime?.pdhRoomR != null ? `PDH room ${regime.pdhRoomR.toFixed(1)}R` : null, regime?.decisionLatencyMin != null ? `latency ${regime.decisionLatencyMin.toFixed(1)}m` : null, regime?.csmAligned != null ? (regime.csmAligned ? 'CSM aligned' : 'CSM against') : null].filter(Boolean).map((b, i) => <span key={i} className="badge">{b}</span>)}
          {t.tag_ids.map(id => <span key={id} className="badge" style={{ color: 'var(--gold)' }}>{m.tagName(id)}</span>)}
        </div>
        {edit ? <Editor key={t.id} t={t} m={m} toast={toast} /> : (
          <>
            <div className="subhead">Rationale</div>
            <div className="prose">{t.notes || <span className="muted">—</span>}</div>
            {t.exit_notes && <><div className="subhead">Exit notes</div><div className="prose">{t.exit_notes}</div></>}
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
            <div className="subhead">Plan and result</div>{kv(plan)}
            <div className="subhead">Risk and costs</div>{kv(costs)}
            {d?.sltp?.length > 1 && (<><div className="subhead">Stop / target changes</div>
              <div className="note">{d.sltp.map(x => <div key={x.id}>{fDateTime(x.time)} · SL {fPrice(x.sl, t.digits)} · TP {fPrice(x.tp, t.digits)}</div>)}</div></>)}
          </>
        )}
        <details className="daydiary">
          <summary>Diary for {short(idea.day)}{m.diary.find(x => x.date === idea.day)?.rating ? ` · ${m.diary.find(x => x.date === idea.day).rating}/5` : ''}</summary>
          <DiaryBox key={idea.day} m={m} date={idea.day} toast={toast} rows={4} />
        </details>
      </div>
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(null)} />}
    </div>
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
    if (reviewed) patch.rule_break_ids = breaks; else { patch.rules_followed = null; patch.rule_break_ids = []; }
    if (t.context === 'pending' && (tags.length || setup)) patch.context = 'complete';
    const stopChanged = stopEditable && String(stop).trim() !== String(t.sl_initial ?? '');
    if (stopChanged) patch.sl_initial = String(stop).trim();   // checked in the main process
    try { await api.editTrade(t.id, patch, true); }
    catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return; }
    toast('Trade updated' + (t.decision_id ? (stopChanged ? ' (original stop: this fill only)' : ' (all fills of this decision)') : ''));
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

// ---------- diary ----------
// One session review per day. Mounted once per day (keyed by date); notes not yet saved are saved when it closes,
// so moving to another day or opening a trade never loses them.
function DiaryBox({ m, date, toast, rows = 7 }) {
  const entry = m.diary.find(d => d.date === date);
  const [notes, setNotes] = useState(entry?.notes || '');
  const [rating, setRating] = useState(entry?.rating || null);
  const pending = useRef(null);    // { date, rating, notes } typed but not saved
  useEffect(() => { if (!pending.current) { setNotes(entry?.notes || ''); setRating(entry?.rating || null); } }, [entry?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    const p = pending.current;
    if (p) {
      api.saveDiary(p).then(() => toast('Diary saved')).catch(e => toast('Could not save diary: ' + String(e?.message || e)));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (n, r) => { setNotes(n); setRating(r); pending.current = { date, rating: r, notes: n }; };
  const save = async () => {
    const e = pending.current;
    if (!e) return;
    pending.current = null;
    await api.saveDiary(e);
    toast(e.notes.trim() || e.rating ? 'Diary saved' : 'Diary entry cleared');
  };
  const [, force] = useState(0);
  return (
    <div className="diary">
      <div className="note" style={{ marginBottom: 6 }}>How well did I trade the plan this day?</div>
      <div className="chips">{RATINGS.map(([v, l]) => (
        <span key={v} className={'chip' + (rating === v ? ' sel' : '')} onClick={() => change(notes, rating === v ? null : v)}>{v} · {l}</span>
      ))}</div>
      <textarea className="input" rows={rows} value={notes} onChange={e => change(e.target.value, rating)} style={{ marginTop: 10 }}
        placeholder="Market conditions, how I felt, what I did well, what to change tomorrow…" />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
        <button className="btn small" onClick={async () => { await save(); force(x => x + 1); }} disabled={!pending.current}>Save</button>
        <span className="note">{pending.current ? 'unsaved · saved automatically when you leave this day' : entry ? 'saved' : 'no entry yet'}</span>
      </div>
      <div className="note" style={{ marginTop: 6 }}>Included in backups; shared with the AI only if note sharing is on.</div>
    </div>
  );
}

// ---------- calendar ----------
function Calendar({ days, coilDays, regimeIdx, events, coverage, diary, day, setDay }) {
  const monthOf = s => { const d = new Date(s + 'T12:00:00'); return new Date(d.getFullYear(), d.getMonth(), 1); };
  const [month, setMonth] = useState(() => monthOf(day));
  useEffect(() => { setMonth(monthOf(day)); }, [day]);
  const y = month.getFullYear(), mo = month.getMonth();
  const first = (new Date(y, mo, 1).getDay() + 6) % 7, count = new Date(y, mo + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: count }, (_, i) => dayKey(new Date(y, mo, i + 1).getTime()))];
  let monthR = 0, monthN = 0, monthDiary = 0;
  for (const k of cells) {
    const e = k && days.get(k);
    if (e) { monthR += e.r; monthN += e.ideas.length; }
    if (k && diary.get(k)) monthDiary++;
  }
  const today = dayKey(Date.now());
  return (
    <Card className="cal-card">
      <div className="cal-head">
        <button className="icon-btn" onClick={() => setMonth(new Date(y, mo - 1, 1))}>◀</button>
        <span>{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</span>
        <button className="icon-btn" onClick={() => setMonth(new Date(y, mo + 1, 1))}>▶</button>
      </div>
      <div className="cal">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="dow">{d}</div>)}
        {cells.map((k, i) => {
          if (!k) return <div key={i} className="day blank" />;
          const e = days.get(k), note = diary.get(k), cd = coilDays?.get(k), rg = regimeDayInfo(k, events, coverage, regimeIdx);
          const bg = e?.closed ? (e.r > 0 ? 'var(--pos-dim)' : e.r < 0 ? 'var(--neg-dim)' : undefined) : undefined;
          return (
            <div key={k} className={'day has' + (day === k ? ' on' : '') + (k === today ? ' today' : '') + (cd?.isCoilDay ? ' coil-mark' : '') + (rg.cbWeek ? ' cb-mark' : '')} style={{ background: bg }} onClick={() => setDay(k)}
              title={[e ? `${plural(e.ideas.length, 'trade')}${e.closed ? `, ${fR(e.r, 2)}` : ''}` : 'no trades', cd?.isCoilDay ? `COIL day (${cd.coilTrades}/${cd.totalTrades}${cd.topBias ? ` · ${cd.topBias}` : ''})` : '', rg.cbWeek ? `CB week (${rg.cbWeekCount})` : '', rg.holiday ? `Holiday: ${rg.holidayName || 'UK/US'}` : '', note ? `diary${note.rating ? ` ${note.rating}/5` : ''}` : ''].filter(Boolean).join(' · ')}>
              <span className="dn">{Number(k.slice(8))}{note && <span className="ddot" />}{rg.holiday && <span className="hdot" />}</span>
              {e?.closed ? <span className={'dr ' + cls(e.r)}>{sgn(e.r, 1)}</span> : e ? <span className="dr muted">{e.ideas.length}</span> : null}
              {cd?.isCoilDay && <span className="cdot" />}
              {rg.cbWeek && <span className="rdot" />}
            </div>
          );
        })}
      </div>
      <div className="cal-summary">
        <div><div className="k">Month R</div><div className={'v ' + cls(monthR)}>{fR(monthR, 1)}</div></div>
        <div><div className="k">Trades</div><div className="v">{monthN}</div></div>
        <div><div className="k">Diary days</div><div className="v">{monthDiary}</div></div>
      </div>
      <div className="note" style={{ marginTop: 8 }}>
        Net R per idea · <span className="ddot" style={{ position: 'static', display: 'inline-block' }} /> = diary · <span className="cdot" style={{ position: 'static', display: 'inline-block' }} /> = COIL · <span className="rdot" style={{ position: 'static', display: 'inline-block' }} /> = CB week · <span className="hdot" style={{ position: 'static', display: 'inline-block' }} /> = holiday.
      </div>
    </Card>
  );
}
