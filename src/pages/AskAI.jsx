import React, { useEffect, useRef, useState, useReducer } from 'react';
import { api } from '../lib.js';
import { Card, PageHead } from '../components/ui.jsx';
import { renderMarkdown } from '../components/markdown.js';

// The conversation lives at module level so it survives switching screens while an answer is running.
const session = { id: newId(), messages: [], busy: false, live: null, subs: new Set() };
function newId() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
const emit = () => session.subs.forEach(f => f());
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  api.on('ai:event', ev => {
    if (ev.conversationId !== session.id || !session.live) return;
    if (ev.type === 'round' && ev.round > 0) session.live.text = '';
    if (ev.type === 'text') session.live.text += ev.delta;
    if (ev.type === 'tool') session.live.tools.push({ name: ev.name, input: ev.input });
    emit();
  });
}

const TOOL_LABEL = {
  get_summary_stats: 'summary stats', list_trades: 'trade list', get_trade: 'trade detail', get_edge_verification: 'edge verification',
  get_variance_check: 'equity-curve check', get_sizing: 'sizing', get_consistency: 'account/market consistency', get_execution: 'execution', get_trade_screenshot: 'screenshot', get_returns: 'returns & compounding',
};
function toolText(t) {
  const f = t.input?.filters || {};
  const parts = Object.entries(f).map(([k, v]) => `${k.replace(/_/g, ' ')} ${Array.isArray(v) ? v.join(', ') : v}`);
  if (t.input?.trade_id) parts.push(`trade ${t.input.trade_id}`);
  return (TOOL_LABEL[t.name] || t.name) + (parts.length ? ` (${parts.join('; ')})` : '');
}

const EXAMPLES = [
  'How has my expectancy on H4 entries changed over the last 100 trades?',
  'Which confirmation tags have enough data to say anything about edge?',
  'Is my current drawdown normal for this edge?',
  'Am I sizing to plan, and what is my recommended risk per trade now?',
  'Do manual exits help or hurt compared with holding to plan?',
];

async function run(kind, text) {
  if (session.busy) return;
  session.busy = true;
  session.messages.push({ role: 'user', text: kind ? (kind === 'weekly' ? 'Weekly review' : 'Monthly review') : text, review: kind });
  session.live = { text: '', tools: [] };
  emit();
  const r = kind ? await api.aiReview(session.id, kind) : await api.aiAsk(session.id, text);
  session.messages.push({ role: 'assistant', text: r.text, error: r.error, tools: session.live.tools, cost: r.cost, model: r.model, servedBy: r.servedBy });
  session.live = null;
  session.busy = false;
  emit();
}

export default function AskAI({ m, setPage }) {
  const [, rerender] = useReducer(x => x + 1, 0);
  const [q, setQ] = useState('');
  const [keys, setKeys] = useState(null);
  const endRef = useRef(null);
  useEffect(() => { listen(); session.subs.add(rerender); return () => session.subs.delete(rerender); }, []);
  useEffect(() => { api.aiKeys().then(setKeys); }, [m.settings.aiProvider]);
  // session lives outside React and re-renders this page through rerender; these values are read at each render
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [session.messages.length, session.live?.text, session.live?.tools.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = m.settings;
  const provider = s.aiProvider === 'openai' ? 'openai' : 'anthropic';
  const model = provider === 'openai' ? s.aiModelOpenAI : s.aiModelAnthropic;
  const hasKey = keys && keys[provider];
  const send = () => { const t = q.trim(); if (!t || session.busy) return; setQ(''); run(null, t); };
  const total = session.messages.reduce((a, x) => a + (x.cost || 0), 0);

  return (
    <>
      <PageHead title="Ask AI" right={
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="badge">{provider === 'openai' ? 'OpenAI' : 'Anthropic'} · {model}</span>
          <button className="btn ghost small" disabled={session.busy || !session.messages.length}
            onClick={() => { api.aiReset(session.id); session.id = newId(); session.messages = []; emit(); }}>New conversation</button>
        </div>}>
        Questions and reviews answered from the journal's own statistics, with sample sizes and confidence ranges. Read-only: the AI can look things up but never changes trades or settings.
      </PageHead>

      {keys && !hasKey ? (
        <Card><div className="empty">
          <b>Add an API key to start.</b><br />
          The panel uses your own {provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key, billed by the provider per use (light personal use is typically a few dollars a month).<br />
          <button className="btn" style={{ marginTop: 14 }} onClick={() => setPage('settings')}>Open Settings → AI analysis</button>
          <div className="note" style={{ marginTop: 14 }}>Prefer your Claude subscription? Turn on the Claude desktop connector in the same place and ask in the Claude app instead.</div>
        </div></Card>
      ) : (
        <div className="stack">
          <Card>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="btn" disabled={session.busy} onClick={() => run('weekly')}>Generate weekly review</button>
              <button className="btn ghost" disabled={session.busy} onClick={() => run('monthly')}>Generate monthly review</button>
              <span className="note" style={{ marginLeft: 'auto' }}>Shared: statistics and trade records{s.aiShareNotes ? ', notes' : ''}{s.aiShareScreenshots && provider === 'anthropic' ? ', screenshots' : ''}</span>
            </div>
          </Card>

          <div className="chat">
            {session.messages.length === 0 && !session.busy && (
              <div className="chat-empty">
                <div className="subhead">Try asking</div>
                <div className="chips">{EXAMPLES.map(e => <span key={e} className="chip" onClick={() => run(null, e)}>{e}</span>)}</div>
              </div>
            )}
            {session.messages.map((msg, i) => msg.role === 'user' ? (
              <div key={i} className="msg user">{msg.text}</div>
            ) : (
              <div key={i} className="msg ai">
                {msg.tools?.length > 0 && <div className="tools-used">Looked up: {msg.tools.map(toolText).join(' · ')}</div>}
                {msg.error ? <div className="warnbox" style={{ marginBottom: 0 }}>{msg.error}</div>
                  : <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.text) }} />}
                <div className="msg-foot">
                  {msg.servedBy ? `answered by ${msg.servedBy} (fallback) · ` : ''}{msg.cost != null ? `≈ $${msg.cost.toFixed(3)}` : ''}
                  {msg.text && <button className="link" onClick={() => navigator.clipboard.writeText(msg.text)}>copy</button>}
                </div>
              </div>
            ))}
            {session.live && (
              <div className="msg ai">
                <div className="tools-used">
                  {session.live.tools.length ? 'Looking up: ' + session.live.tools.map(toolText).join(' · ') : 'Thinking…'}
                  <span className="dots"><i /><i /><i /></span>
                </div>
                {session.live.text && <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(session.live.text) }} />}
              </div>
            )}
            <div ref={endRef} />
          </div>

          <div className="ask-box">
            <textarea className="input" rows={2} value={q} placeholder="Ask about your edge, sizing, execution or equity curve…"
              onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) { e.preventDefault(); send(); } }} />
            <button className="btn" onClick={send} disabled={session.busy || !q.trim()}>Ask</button>
          </div>
          <div className="note">Enter sends · Shift+Enter for a new line{total > 0 ? ` · this conversation ≈ $${total.toFixed(3)}` : ''} · analysis only, no trade signals</div>
        </div>
      )}
    </>
  );
}
