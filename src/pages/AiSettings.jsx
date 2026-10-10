import React, { useEffect, useState } from 'react';
import { api } from '../lib.js';
import { Card } from '../components/ui.jsx';

const Row = ({ t, h, children }) => (
  <div className="set-row"><div><div className="t">{t}</div>{h && <div className="h">{h}</div>}</div><div>{children}</div></div>
);

export default function AiSettings({ m, save, toast }) {
  const s = m.settings;
  const provider = s.aiProvider === 'openai' ? 'openai' : 'anthropic';
  const [keys, setKeys] = useState({});
  const [models, setModels] = useState([]);
  const [keyInput, setKeyInput] = useState('');
  const [conn, setConn] = useState(null);
  const [busy, setBusy] = useState(false);
  const refreshConn = () => api.connectorStatus().then(setConn);
  useEffect(() => { api.aiKeys().then(setKeys); api.aiModels().then(setModels); refreshConn(); }, []);

  const saveKey = async () => {
    const k = keyInput.trim();
    if (!k) return;
    setKeys(await api.aiSetKey(provider, k)); setKeyInput('');
    toast('API key saved (encrypted on this computer)');
  };
  const toggleConnector = async on => {
    setBusy(true);
    const r = await api.setConnector(on);
    setBusy(false);
    refreshConn();
    if (!r.ok) toast(r.error || r.results?.map(x => x.error).join('; ') || 'Could not update the Claude desktop config');
    else toast(on ? 'Connector added. Quit and reopen the Claude desktop app to load it.' : 'Connector removed from Claude desktop.');
  };
  const connOn = !!s.aiConnector && conn?.status?.some(x => x.installed);

  return (
    <Card title="AI analysis" sub="read-only: AI never changes trades or settings">
      <div className="subhead">A · Claude desktop connector (uses your Claude plan, no extra API cost)</div>
      <Row t="Connect Ledger to the Claude desktop app"
        h={<>Adds Ledger as a local connector in Claude desktop, so you can ask in a normal Claude chat, e.g. “How has my expectancy on H4 entries changed over the last 100 trades?”. After switching it on, quit and reopen Claude desktop.
          {conn && (conn.paths.length === 0 ? <><br /><span className="warn">Claude desktop was not found on this computer.</span></> : null)}</>}>
        <label className="toggle"><input type="checkbox" disabled={busy || (conn && conn.paths.length === 0)} checked={connOn} onChange={e => toggleConnector(e.target.checked)} />{connOn ? 'On' : 'Off'}</label>
      </Row>

      <div className="subhead" style={{ marginTop: 20 }}>B · Ask AI panel inside Ledger (your own API key, billed per use by the provider)</div>
      <Row t="Provider" h="ChatGPT's desktop app can't use local connectors, so OpenAI is available here instead.">
        <div className="seg">{[['anthropic', 'Anthropic (Claude)'], ['openai', 'OpenAI (ChatGPT)']].map(([v, l]) =>
          <button key={v} className={provider === v ? 'on' : ''} onClick={() => save({ aiProvider: v })}>{l}</button>)}</div>
      </Row>
      <Row t={`${provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key`}
        h={<>{keys[provider] ? <>Saved, ending in <b>{keys[provider]}</b>. Stored encrypted on this computer and never included in backups.</> : 'No key saved yet.'}{' '}
          Create one at {provider === 'openai' ? <a className="link" href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">platform.openai.com</a>
            : <a className="link" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a>}.</>}>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="input" type="password" style={{ width: 230, fontFamily: 'var(--sans)' }} placeholder={keys[provider] ? 'Replace key…' : 'Paste API key…'}
            value={keyInput} onChange={e => setKeyInput(e.target.value)} onKeyDown={e => e.key === 'Enter' && saveKey()} />
          <button className="btn small" onClick={saveKey} disabled={!keyInput.trim()}>Save</button>
          {keys[provider] && <button className="btn ghost small" onClick={async () => { setKeys(await api.aiSetKey(provider, '')); toast('API key removed'); }}>Remove</button>}
        </div>
      </Row>
      <Row t="Model" h={provider === 'anthropic' ? 'Prices are per million tokens (input / output). A typical question costs a few cents; a review a little more. Each answer shows its estimated cost.' : 'Any chat model your OpenAI account can use.'}>
        {provider === 'anthropic' ? (
          <select className="input" style={{ width: 300, fontFamily: 'var(--sans)' }} value={s.aiModelAnthropic} onChange={e => save({ aiModelAnthropic: e.target.value })}>
            {models.map(x => <option key={x.id} value={x.id}>{x.label} · ${x.price.in} / ${x.price.out}</option>)}
          </select>
        ) : (
          <input className="input" style={{ width: 200 }} defaultValue={s.aiModelOpenAI} onBlur={e => e.target.value.trim() && save({ aiModelOpenAI: e.target.value.trim() })} />
        )}
      </Row>

      <div className="subhead" style={{ marginTop: 20 }}>What is sent to the AI (applies to A and B)</div>
      <Row t="Statistics and trade records" h="Always: computed statistics, and trade records (instrument, times, prices, R, dollar P/L, risk, tags, account names). Sent only when you ask a question.">
        <span className="muted">always</span>
      </Row>
      <Row t="Trade notes and exit notes" h="Your written rationale and exit notes.">
        <label className="toggle"><input type="checkbox" checked={!!s.aiShareNotes} onChange={e => save({ aiShareNotes: e.target.checked })} />{s.aiShareNotes ? 'Shared' : 'Not shared'}</label>
      </Row>
      <Row t="Screenshots" h="Chart screenshots, looked at only when the AI decides it needs one. Claude only (the OpenAI panel never receives images).">
        <label className="toggle"><input type="checkbox" checked={!!s.aiShareScreenshots} onChange={e => save({ aiShareScreenshots: e.target.checked })} />{s.aiShareScreenshots ? 'Shared' : 'Not shared'}</label>
      </Row>
    </Card>
  );
}
