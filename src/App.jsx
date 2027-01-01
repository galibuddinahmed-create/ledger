import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { api, buildModel, EMPTY_FILTER, filterActive, serializeFilter, restoreSavedFilter, eaStatus, accountLabel, DATE_PRESETS, datePreset, presetOf } from './lib.js';
import { MultiSelect, PickOne, ClockFilter, Toast, ErrorBoundary } from './components/ui.jsx';
import { JOURNAL_TIMEFRAMES } from '../shared/symbols.js';
import Overview from './pages/Overview.jsx';
import Edge from './pages/Edge.jsx';
import Sizing from './pages/Sizing.jsx';
import Execution from './pages/Execution.jsx';
import Normality from './pages/Normality.jsx';
import Review from './pages/Review.jsx';
import Accounts from './pages/Accounts.jsx';
import Import from './pages/Import.jsx';
import Settings from './pages/Settings.jsx';
import AskAI from './pages/AskAI.jsx';
import Patterns from './pages/Patterns.jsx';
import Returns from './pages/Returns.jsx';
import Ruin from './pages/Ruin.jsx';
import Rejected from './pages/Rejected.jsx';
import Compare from './pages/Compare.jsx';
import Costs from './pages/Costs.jsx';
import EntryPrompt from './prompts/EntryPrompt.jsx';
import ExitPrompt from './prompts/ExitPrompt.jsx';
import RejectPrompt from './prompts/RejectPrompt.jsx';
import { useAlertSetups, useAlertContext } from './components/Alerts.jsx';
import { compareVersions, reasonIdsOf } from '../shared/alerts.js';

const PAGES = [
  { id: 'overview', label: 'Overview', group: 'Journal' },
  { id: 'edge', label: 'Do I have an edge?', num: '1', group: 'The four questions' },
  { id: 'sizing', label: 'Using it efficiently?', num: '2', group: 'The four questions' },
  { id: 'execution', label: 'How is my execution?', num: '3', group: 'The four questions' },
  { id: 'normality', label: 'Is my curve normal?', num: '4', group: 'The four questions' },
  { id: 'returns', label: 'Returns & compounding', group: 'Deeper analysis' },
  { id: 'ruin', label: 'Risk of ruin & drawdown', group: 'Deeper analysis' },
  { id: 'compare', label: 'Best times & days', group: 'Deeper analysis' },
  { id: 'costs', label: 'Trading costs', group: 'Deeper analysis' },
  { id: 'patterns', label: 'Pattern scan', group: 'Deeper analysis' },
  { id: 'ask', label: 'Ask AI', group: 'Deeper analysis' },
  { id: 'review', label: 'Trade review & diary', group: 'Trades' },
  { id: 'rejected', label: 'Rejected trades', group: 'Trades' },
  { id: 'accounts', label: 'Accounts', group: 'Trades' },
  { id: 'import', label: 'Import history', group: 'Trades' },
  { id: 'settings', label: 'Settings', group: 'App' },
];
const FILTERED_PAGES = ['overview', 'edge', 'execution', 'normality', 'review', 'compare', 'costs', 'patterns', 'returns', 'ruin'];

const shortName = n => String(n || '').replace(/\s*(MetaTrader 5|MT5 Terminal|MT5)$/i, '');

// Sidebar line: which MT5 terminals are open and whether each one's bridge is recording.
// Falls back to bridge heartbeats alone when the open terminals could not be listed.
// A prompt that hits a bug shows the problem in its own window, with Close, instead of blanking Ledger.
function PromptGuard({ name, onClose, children }) {
  return <ErrorBoundary name={name} onClose={onClose} wrap={box => <div className="overlay"><div className="modal">{box}</div></div>}>{children}</ErrorBoundary>;
}

function Mt5Status({ mt5, terms, connected, bridge, onClick }) {
  let dot, text, title = 'MT5 connection settings';
  // a terminal still running an older bridge than this Ledger installs (the service only reloads when MT5 restarts)
  const old = bridge ? connected.filter(t => t.ea_version && compareVersions(bridge, t.ea_version) > 0) : [];
  if (mt5.known) {
    const open = mt5.terminals, silent = open.filter(t => t.silent), rec = open.filter(t => t.reporting);
    if (silent.length) { dot = 'off'; text = `Bridge off: ${silent.map(t => shortName(t.name)).join(', ')}`; }
    else if (old.length) {
      dot = 'off'; text = `Bridge ${old[0].ea_version} running · ${bridge} ready`;
      title = `MT5 is running bridge ${old[0].ea_version}; Ledger has ${bridge}. Settings → MT5 connection → Install into all, then close and reopen MT5.`;
    }
    else if (open.length) { dot = 'on'; text = `MT5: ${open.length} open · ${rec.length} recording`; }
    else { dot = ''; text = 'MT5 not open'; }
  } else {
    dot = connected.length ? 'on' : terms.length ? 'off' : '';
    text = terms.length === 0 ? 'No MT5 bridge seen yet' : `MT5: ${connected.length}/${terms.length} connected`;
  }
  return <div className={'conn' + (dot === 'off' ? ' neg' : '')} style={{ cursor: 'pointer' }} title={title} onClick={onClick}><span className={'dot ' + dot} />{text}</div>;
}

// Sidebar lines: is each scanner linked (heartbeat), and if not, what to do (hover). One line per scanner, its worst
// server first; hidden for a scanner never seen or turned off.
function ScannerStatus({ scanner, onClick }) {
  const worst = new Map();
  for (const r of scanner.rows) if (!worst.has(r.scanner)) worst.set(r.scanner, r);   // rows come worst first
  return [...worst.values()].map(r => {
    const dot = r.warn ? 'off' : r.state === 'live' ? 'on' : '';
    return <div key={r.scanner} className={'conn' + (r.warn ? ' neg' : '')} style={{ cursor: 'pointer' }} title={r.fix || `${r.title.split(':')[0]}${r.version ? ' ' + r.version : ''} on ${r.server}: its alerts arrive in Rejected trades as they are sent`} onClick={onClick}><span className={'dot ' + dot} />{r.text}</div>;
  });
}

// The gold number beside Rejected trades: setups rejected with no reason yet.
function UnreasonedCount({ m, now }) {
  const setups = useAlertSetups(m, now);
  const n = setups.filter(s => s.status === 'rejected' && reasonIdsOf(s).length === 0).length;
  return n > 0 ? <span className="badge-count" title="Rejected scanner alerts without a reason yet">{n}</span> : null;
}

// The "why didn't you take it?" prompt for the first queued setup that has reached the screen.
function RejectQueue({ m, now, queue, setQueue, toast }) {
  const setups = useAlertSetups(m, now);
  const ctx = useAlertContext(m);
  // a setup given a reason on the page, marked by hand or answered by a late trade no longer needs asking
  const due = queue.map(k => setups.find(x => x.key === k)).filter(x => x && x.status === 'rejected' && reasonIdsOf(x).length === 0 && !x.overridden);
  const s = due[0];
  if (!s) return null;
  return <RejectPrompt key={s.key} s={s} ctx={ctx} after={m.settings.alertsAfterMin} queued={due.length - 1}
    onClose={() => setQueue(q => q.filter(x => x !== s.key))} toast={toast} />;
}

export default function App() {
  const [data, setData] = useState(null);
  const [page, setPage] = useState('overview');
  const [filter, setFilter] = useState(EMPTY_FILTER);
  const filterRef = useRef(EMPTY_FILTER);
  const filterLoadedRef = useRef(false);
  const [entryQueue, setEntryQueue] = useState([]);   // decision ids awaiting the entry prompt
  const [exitQueue, setExitQueue] = useState([]);     // decision ids awaiting the exit prompt
  const [reviewId, setReviewId] = useState(null);
  const [toast, setToast] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [mt5, setMt5] = useState({ known: false, terminals: [] });   // open MT5 terminals and their bridges
  const [live, setLive] = useState(null);   // bridge status and balances from heartbeats, newer than `data`
  const [scanner, setScanner] = useState({ rows: [], bridge: null });   // the scanner link and the bridge version Ledger installs
  const [rejectQueue, setRejectQueue] = useState([]);   // setup keys awaiting the "why not taken?" prompt
  const [filtersOpen, setFiltersOpen] = useState(false);

  const load = useCallback(async () => {
    const d = await api.all();
    const ts = Date.now();
    if (!filterLoadedRef.current) {
      filterLoadedRef.current = true;
      const restored = restoreSavedFilter(d?.settings?.savedFilter, { now: ts, accounts: d?.accounts, tags: d?.tags });
      filterRef.current = restored;
      setFilter(restored);
    }
    setData(d);
    setLive(null);
    setNow(ts);
  }, []);
  const updateFilter = useCallback(updater => {
    const next = typeof updater === 'function' ? updater(filterRef.current) : updater;
    filterRef.current = next;
    setFilter(next);
    void api.setSettings({ savedFilter: serializeFilter(next) });
  }, []);
  useEffect(() => {
    load();
    api.mt5Status().then(setMt5);
    api.scannerStatus().then(setScanner);
    const offs = [
      api.on('data:changed', load),
      api.on('status:changed', s => { setLive(s); setNow(Date.now()); }),
      api.on('mt5:status', setMt5),
      api.on('scanner:status', setScanner),
      api.on('prompt:reject', ({ key }) => setRejectQueue(q => (q.includes(key) ? q : [...q, key]))),
      api.on('navigate', setPage),
      api.on('status:tick', () => setNow(Date.now())),
      api.on('prompt:entry', ({ decisionId }) => setEntryQueue(q => (q.includes(decisionId) ? q : [...q, decisionId]))),
      api.on('prompt:exit', ({ decisionId }) => setExitQueue(q => (q.includes(decisionId) ? q : [...q, decisionId]))),
    ];
    return () => offs.forEach(f => f());
  }, [load]);

  const built = useMemo(() => (data ? buildModel(data, filter) : null), [data, filter]);
  // heartbeats swap in fresh terminal rows and balances without rebuilding the model, so pages keep their statistics
  const model = useMemo(() => (built && live ? { ...built, ...live } : built), [built, live]);
  const theme = data?.settings?.theme || 'system';
  // set before children render so charts read the right colours on their first paint
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const openReview = useCallback(id => { setReviewId(id); setPage('review'); }, []);
  const openEntry = useCallback(decisionId => setEntryQueue(q => (q.includes(decisionId) ? q : [decisionId, ...q])), []);
  const openExit = useCallback(decisionId => setExitQueue(q => (q.includes(decisionId) ? q : [decisionId, ...q])), []);

  if (!model) return <div className="empty" style={{ paddingTop: 120 }}>Opening the journal…</div>;

  // without the list of open terminals, ignore bridges not heard from in two weeks (old logins, retired terminals)
  const terms = eaStatus(model.terminals, now).filter(t => t.last_seen && now - t.last_seen < 14 * 86400000);
  const connected = terms.filter(t => t.connected);
  const opts = {
    // accounts in use, then archived ones that still have trades in the statistics
    accounts: [...model.liveAccounts.map(a => ({ value: a.id, label: accountLabel(a) })),
      ...model.archivedAccounts.filter(a => model.trades.some(t => t.account_id === a.id)).map(a => ({ value: a.id, label: `${accountLabel(a)} (archived)` }))],
    markets: [...new Set(model.trades.map(t => t.market).filter(Boolean))].sort().map(m => ({ value: m, label: m })),
    symbols: [...new Set(model.trades.map(t => t.symbol_norm))].sort().map(s => ({ value: s, label: s })),
    setups: model.tags.filter(t => t.kind === 'setup').map(t => ({ value: t.id, label: t.name + (t.archived ? ' (archived)' : '') })),
    tags: model.tags.filter(t => t.kind === 'confirmation').map(t => ({ value: t.id, label: t.name + (t.archived ? ' (archived)' : '') })),
    timeframes: [...new Set([...JOURNAL_TIMEFRAMES, ...model.trades.map(t => t.timeframe).filter(Boolean)])].map(tf => ({ value: tf, label: tf })),
  };
  const set = k => v => updateFilter(f => ({ ...f, [k]: v }));
  const patch = p => updateFilter(f => ({ ...f, ...p }));
  const props = { m: model, openReview, openEntry, openExit, setPage, toast: setToast, reload: load, now };
  const activePreset = presetOf(filter.from, filter.to, now);
  const quickMode = filter.lastN === 50 ? 'n50' : filter.lastN === 100 ? 'n100'
    : (filter.lastN === 0 && activePreset === 'month') ? 'month'
    : (filter.lastN === 0 && activePreset === '3m') ? '3m'
    : (filter.lastN === 0 && !filter.from && !filter.to) ? 'all' : '';
  const advancedCount = [filter.accounts, filter.markets, filter.symbols, filter.setups, filter.tags, filter.timeframes]
    .filter(a => a.length > 0).length + ((filter.hourFrom !== '' || filter.hourTo !== '') ? 1 : 0)
    + ((filter.from || filter.to) && quickMode !== 'month' && quickMode !== '3m' ? 1 : 0);
  const filterParts = [];
  if (filter.accounts.length) filterParts.push(`${filter.accounts.length} acct`);
  if (filter.markets.length) filterParts.push(filter.markets.join(', '));
  if (filter.symbols.length) filterParts.push(filter.symbols.length === 1 ? filter.symbols[0] : `${filter.symbols.length} symbols`);
  if (filter.setups.length) filterParts.push(`${filter.setups.length} setup`);
  if (filter.tags.length) filterParts.push(`${filter.tags.length} tag`);
  if (filter.timeframes.length) filterParts.push(filter.timeframes.join('/'));
  if (filter.hourFrom !== '' || filter.hourTo !== '') filterParts.push('hours');
  if ((filter.from || filter.to) && quickMode !== 'month' && quickMode !== '3m') filterParts.push(`${filter.from || '…'}–${filter.to || 'now'}`);

  // a prompt waits until the trade data it describes has reached the screen
  const ready = id => model.trades.some(t => t.decision_id === id);
  const activeEntry = entryQueue.find(ready);
  const activeExit = activeEntry == null ? exitQueue.find(id => model.trades.some(t => t.decision_id === id && t.status === 'closed')) : null;

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">Ledger<span>.</span></div>
        <nav className="nav-list">
        {PAGES.map((p, i) => (
          <React.Fragment key={p.id}>
            {(i === 0 || PAGES[i - 1].group !== p.group) && <div className="nav-group">{p.group}</div>}
            <button className={'nav' + (page === p.id ? ' active' : '')} onClick={() => setPage(p.id)}>
              {p.num ? <span className="num">{p.num}</span> : null}{p.label}
              {p.id === 'review' && model.pending.length > 0 && <span className="badge-count" title="Trades waiting for confirmations / screenshot">{model.pending.length}</span>}
              {p.id === 'rejected' && <UnreasonedCount m={model} now={now} />}
            </button>
          </React.Fragment>
        ))}
        </nav>
        <div className="side-foot">
          <Mt5Status mt5={mt5} terms={terms} connected={connected} bridge={scanner.bridge} onClick={() => setPage('settings')} />
          <ScannerStatus scanner={scanner} onClick={() => setPage('rejected')} />
          <div>{model.decisions.length} decisions · {model.open.length} open</div>
          <div>Risk/trade <span style={{ color: 'var(--gold)' }}>{model.rec.perTrade.toFixed(2)}%</span>{!model.rec.confirmed && ' (test)'}</div>
        </div>
      </aside>

      <main className="main" key={theme}>
        <div className={'wrap' + (page === 'review' ? ' wide' : '')}>
          {FILTERED_PAGES.includes(page) && (
            <div className="filters-wrap">
              <div className="filters-bar">
                <div className="seg sm" title="Quick window for trades and decisions">
                  <button className={quickMode === 'all' ? 'on' : ''} onClick={() => patch({ from: '', to: '', lastN: 0, preset: '' })}>All</button>
                  <button className={quickMode === 'month' ? 'on' : ''} onClick={() => patch({ ...datePreset('month', now), lastN: 0, preset: 'month' })}>This month</button>
                  <button className={quickMode === '3m' ? 'on' : ''} onClick={() => patch({ ...datePreset('3m', now), lastN: 0, preset: '3m' })}>3M</button>
                  <button className={quickMode === 'n50' ? 'on' : ''} onClick={() => patch({ from: '', to: '', lastN: 50, preset: '' })}>Last 50</button>
                  <button className={quickMode === 'n100' ? 'on' : ''} onClick={() => patch({ from: '', to: '', lastN: 100, preset: '' })}>Last 100</button>
                </div>
                <button className={'filter-toggle' + (advancedCount > 0 ? ' set' : '') + (filtersOpen ? ' open' : '')} onClick={() => setFiltersOpen(o => !o)}>
                  Filters{advancedCount > 0 ? ` · ${advancedCount}` : ''} {filtersOpen ? '▴' : '▾'}
                </button>
                <div className="filters-meta">
                  {filterActive(filter) ? (
                    <>
                      {filterParts.length > 0 && <span className="note">{filterParts.join(' · ')}</span>}
                      <button className="link" onClick={() => updateFilter(EMPTY_FILTER)}>clear all</button>
                    </>
                  ) : <span className="note">all accounts &amp; markets</span>}
                </div>
              </div>
              {filtersOpen && (
                <div className="filters-drawer">
                  <span className="lbl">Filter</span>
                  <MultiSelect label="Account" options={opts.accounts} value={filter.accounts} onChange={set('accounts')} />
                  <MultiSelect label="Market" options={opts.markets} value={filter.markets} onChange={set('markets')} />
                  <MultiSelect label="Instrument" options={opts.symbols} value={filter.symbols} onChange={set('symbols')} />
                  <MultiSelect label="Setup" options={opts.setups} value={filter.setups} onChange={set('setups')} />
                  <MultiSelect label="Confirmation" options={opts.tags} value={filter.tags} onChange={set('tags')} />
                  <MultiSelect label="Timeframe" options={opts.timeframes} value={filter.timeframes} onChange={set('timeframes')} />
                  <span className="fbreak" />
                  <span className="lbl">When</span>
                  <ClockFilter value={filter} onChange={patch} now={now} />
                  <PickOne label="Dates" options={DATE_PRESETS} value={activePreset} onChange={id => patch({ ...datePreset(id, now), lastN: 0, preset: id })} title="Quick date ranges" />
                  <input type="date" value={filter.from} onChange={e => patch({ from: e.target.value, lastN: 0, preset: '' })} title="From" />
                  <span className="muted">–</span>
                  <input type="date" value={filter.to} onChange={e => patch({ to: e.target.value, lastN: 0, preset: '' })} title="To" />
                </div>
              )}
            </div>
          )}
          <ErrorBoundary key={page} name={PAGES.find(p => p.id === page)?.label}>
          {page === 'overview' && <Overview {...props} />}
          {page === 'edge' && <Edge {...props} />}
          {page === 'sizing' && <Sizing {...props} />}
          {page === 'execution' && <Execution {...props} />}
          {page === 'normality' && <Normality {...props} />}
          {page === 'review' && <Review {...props} reviewId={reviewId} setReviewId={setReviewId} />}
          {page === 'accounts' && <Accounts {...props} />}
          {page === 'import' && <Import {...props} />}
          {page === 'settings' && <Settings {...props} />}
          {page === 'ask' && <AskAI {...props} />}
          {page === 'compare' && <Compare {...props} />}
          {page === 'costs' && <Costs {...props} />}
          {page === 'patterns' && <Patterns {...props} />}
          {page === 'returns' && <Returns {...props} />}
          {page === 'ruin' && <Ruin {...props} />}
          {page === 'rejected' && <Rejected {...props} />}
          </ErrorBoundary>
        </div>
      </main>

      {activeEntry != null && (
        <PromptGuard key={'e' + activeEntry} name="The entry prompt" onClose={() => setEntryQueue(q => q.filter(x => x !== activeEntry))}>
          <EntryPrompt m={model} decisionId={activeEntry} queued={entryQueue.length - 1}
            onClose={() => setEntryQueue(q => q.filter(x => x !== activeEntry))} toast={setToast} />
        </PromptGuard>
      )}
      {activeExit != null && (
        <PromptGuard key={'x' + activeExit} name="The exit prompt" onClose={() => setExitQueue(q => q.filter(x => x !== activeExit))}>
          <ExitPrompt m={model} decisionId={activeExit} queued={exitQueue.length - 1}
            onClose={() => setExitQueue(q => q.filter(x => x !== activeExit))} toast={setToast} />
        </PromptGuard>
      )}
      {activeEntry == null && activeExit == null && rejectQueue.length > 0 && (
        <PromptGuard name="The reject prompt" onClose={() => setRejectQueue([])}>
          <RejectQueue m={model} now={now} queue={rejectQueue} setQueue={setRejectQueue} toast={setToast} />
        </PromptGuard>
      )}
      {toast && <Toast text={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
