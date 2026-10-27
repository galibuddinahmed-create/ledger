import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { api, buildModel, EMPTY_FILTER, filterActive, eaStatus, accountLabel } from './lib.js';
import { MultiSelect, Toast } from './components/ui.jsx';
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
import Optional from './pages/Optional.jsx';
import Returns from './pages/Returns.jsx';
import Ruin from './pages/Ruin.jsx';
import Rejected from './pages/Rejected.jsx';
import EntryPrompt from './prompts/EntryPrompt.jsx';
import ExitPrompt from './prompts/ExitPrompt.jsx';

const PAGES = [
  { id: 'overview', label: 'Overview', group: 'Journal' },
  { id: 'edge', label: 'Do I have an edge?', num: '1', group: 'The four questions' },
  { id: 'sizing', label: 'Using it efficiently?', num: '2', group: 'The four questions' },
  { id: 'execution', label: 'How is my execution?', num: '3', group: 'The four questions' },
  { id: 'normality', label: 'Is my curve normal?', num: '4', group: 'The four questions' },
  { id: 'returns', label: 'Returns & compounding', group: 'Deeper analysis' },
  { id: 'ruin', label: 'Risk of ruin & drawdown', group: 'Deeper analysis' },
  { id: 'patterns', label: 'Pattern scan', group: 'Deeper analysis' },
  { id: 'optional', label: 'Confidence & fundamentals', group: 'Deeper analysis' },
  { id: 'ask', label: 'Ask AI', group: 'Deeper analysis' },
  { id: 'review', label: 'Trade review & diary', group: 'Trades' },
  { id: 'rejected', label: 'Rejected trades', group: 'Trades' },
  { id: 'accounts', label: 'Accounts', group: 'Trades' },
  { id: 'import', label: 'Import history', group: 'Trades' },
  { id: 'settings', label: 'Settings', group: 'App' },
];
const FILTERED_PAGES = ['overview', 'edge', 'execution', 'normality', 'review', 'patterns', 'optional', 'returns', 'ruin'];

const shortName = n => String(n || '').replace(/\s*(MetaTrader 5|MT5 Terminal|MT5)$/i, '');

// Sidebar line: which MT5 terminals are open and whether each one's bridge is recording.
// Falls back to bridge heartbeats alone when the open terminals could not be listed.
function Mt5Status({ mt5, terms, connected, onClick }) {
  let dot, text;
  if (mt5.known) {
    const open = mt5.terminals, silent = open.filter(t => t.silent), rec = open.filter(t => t.reporting);
    if (silent.length) { dot = 'off'; text = `Bridge off: ${silent.map(t => shortName(t.name)).join(', ')}`; }
    else if (open.length) { dot = 'on'; text = `MT5: ${open.length} open · ${rec.length} recording`; }
    else { dot = ''; text = 'MT5 not open'; }
  } else {
    dot = connected.length ? 'on' : terms.length ? 'off' : '';
    text = terms.length === 0 ? 'No MT5 bridge seen yet' : `MT5: ${connected.length}/${terms.length} connected`;
  }
  return <div className={'conn' + (dot === 'off' ? ' neg' : '')} style={{ cursor: 'pointer' }} title="MT5 connection settings" onClick={onClick}><span className={'dot ' + dot} />{text}</div>;
}

export default function App() {
  const [data, setData] = useState(null);
  const [page, setPage] = useState('overview');
  const [filter, setFilter] = useState(EMPTY_FILTER);
  const [entryQueue, setEntryQueue] = useState([]);   // decision ids awaiting the entry prompt
  const [exitQueue, setExitQueue] = useState([]);     // decision ids awaiting the exit prompt
  const [reviewId, setReviewId] = useState(null);
  const [toast, setToast] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [mt5, setMt5] = useState({ known: false, terminals: [] });   // open MT5 terminals and their bridges
  const [live, setLive] = useState(null);   // bridge status and balances from heartbeats, newer than `data`

  const load = useCallback(async () => { setData(await api.all()); setLive(null); setNow(Date.now()); }, []);
  useEffect(() => {
    load();
    api.mt5Status().then(setMt5);
    const offs = [
      api.on('data:changed', load),
      api.on('status:changed', s => { setLive(s); setNow(Date.now()); }),
      api.on('mt5:status', setMt5),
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
    accounts: model.accounts.map(a => ({ value: a.id, label: accountLabel(a) })),
    markets: [...new Set(model.trades.map(t => t.market).filter(Boolean))].sort().map(m => ({ value: m, label: m })),
    symbols: [...new Set(model.trades.map(t => t.symbol_norm))].sort().map(s => ({ value: s, label: s })),
    setups: model.tags.filter(t => t.kind === 'setup').map(t => ({ value: t.id, label: t.name + (t.archived ? ' (archived)' : '') })),
    tags: model.tags.filter(t => t.kind === 'confirmation').map(t => ({ value: t.id, label: t.name + (t.archived ? ' (archived)' : '') })),
    timeframes: [...new Set([...JOURNAL_TIMEFRAMES, ...model.trades.map(t => t.timeframe).filter(Boolean)])].map(tf => ({ value: tf, label: tf })),
  };
  const set = k => v => setFilter(f => ({ ...f, [k]: v }));
  const props = { m: model, openReview, openEntry, openExit, setPage, toast: setToast, reload: load, now };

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
            </button>
          </React.Fragment>
        ))}
        </nav>
        <div className="side-foot">
          <Mt5Status mt5={mt5} terms={terms} connected={connected} onClick={() => setPage('settings')} />
          <div>{model.decisions.length} decisions · {model.open.length} open</div>
          <div>Risk/trade <span style={{ color: 'var(--gold)' }}>{model.rec.perTrade.toFixed(2)}%</span>{!model.rec.confirmed && ' (test)'}</div>
        </div>
      </aside>

      <main className="main" key={theme}>
        <div className={'wrap' + (page === 'review' ? ' wide' : '')}>
          {FILTERED_PAGES.includes(page) && (
            <div className="filters">
              <span className="lbl">Filter</span>
              <MultiSelect label="Account" options={opts.accounts} value={filter.accounts} onChange={set('accounts')} />
              <MultiSelect label="Market" options={opts.markets} value={filter.markets} onChange={set('markets')} />
              <MultiSelect label="Instrument" options={opts.symbols} value={filter.symbols} onChange={set('symbols')} />
              <MultiSelect label="Setup" options={opts.setups} value={filter.setups} onChange={set('setups')} />
              <MultiSelect label="Confirmation" options={opts.tags} value={filter.tags} onChange={set('tags')} />
              <MultiSelect label="Timeframe" options={opts.timeframes} value={filter.timeframes} onChange={set('timeframes')} />
              <input type="date" value={filter.from} onChange={e => set('from')(e.target.value)} title="From" />
              <span className="muted">–</span>
              <input type="date" value={filter.to} onChange={e => set('to')(e.target.value)} title="To" />
              {filterActive(filter) ? <button className="link" onClick={() => setFilter(EMPTY_FILTER)}>clear all</button>
                : <span className="note" style={{ marginLeft: 'auto' }}>all accounts and markets combined</span>}
            </div>
          )}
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
          {page === 'patterns' && <Patterns {...props} />}
          {page === 'optional' && <Optional {...props} />}
          {page === 'returns' && <Returns {...props} />}
          {page === 'ruin' && <Ruin {...props} />}
          {page === 'rejected' && <Rejected {...props} />}
        </div>
      </main>

      {activeEntry != null && (
        <EntryPrompt key={'e' + activeEntry} m={model} decisionId={activeEntry} queued={entryQueue.length - 1}
          onClose={() => setEntryQueue(q => q.filter(x => x !== activeEntry))} toast={setToast} />
      )}
      {activeExit != null && (
        <ExitPrompt key={'x' + activeExit} m={model} decisionId={activeExit} queued={exitQueue.length - 1}
          onClose={() => setExitQueue(q => q.filter(x => x !== activeExit))} toast={setToast} />
      )}
      {toast && <Toast text={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
