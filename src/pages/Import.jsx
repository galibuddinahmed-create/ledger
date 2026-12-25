import React, { useState } from 'react';
import { api, plural } from '../lib.js';
import { Card, PageHead, VerdictBadge } from '../components/ui.jsx';

const TZ = [
  ['nyclose', 'New York close: GMT+2 winter / GMT+3 summer (most MT5 brokers, incl. Fusion, FundingPips, FundedNext)'],
  ['utc', 'UTC / GMT+0'],
  ['fixed:120', 'Fixed GMT+2'], ['fixed:180', 'Fixed GMT+3'], ['fixed:60', 'Fixed GMT+1'], ['fixed:0', 'Fixed GMT+0'],
];

export default function Import({ setPage }) {
  const [tz, setTz] = useState('nyclose');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [results, setResults] = useState([]);

  const run = async files => {
    if (!files.length) return;
    setBusy(true);
    try { setResults(await api.runImport(files, tz)); } finally { setBusy(false); }
  };

  const hasAdded = results.some(r => r.ok && (r.added || r.closed));
  const hasNoStop = results.some(r => r.ok && r.noStop > 0);

  return (
    <>
      <PageHead title="Import history" right={<VerdictBadge cls="pos" label="Duplicate-safe · matches Position ID" />}>
        Bring in past trades from any account. Re-importing or importing EA-captured trades never creates duplicates; imported trades are kept out of setup and confirmation statistics.
      </PageHead>

      <div className="stack">
        <Card title="Drop a history file" sub="MT5 HTML / Open XML (.xlsx) or CSV">
          <div className={'drop' + (over ? ' over' : '')} style={{ padding: 34, fontSize: 14 }}
            onClick={async () => run(await api.pickImport())}
            onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={e => { e.preventDefault(); setOver(false); run([...e.dataTransfer.files].map(f => api.pathForFile(f))); }}>
            {busy ? 'Importing…' : (
              <div>
                <div>Drop a report file here, or click to browse</div>
                <div className="fmt-pills">
                  <span className="badge">MT5 .html</span>
                  <span className="badge">MT5 .xlsx</span>
                  <span className="badge">Generic .csv</span>
                </div>
              </div>
            )}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label>Broker server time zone (report times are in server time)</label>
            <select className="input wide" value={tz} onChange={e => setTz(e.target.value)} style={{ width: '100%', maxWidth: 640 }}>
              {TZ.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {results.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {results.map((r, i) => (
                <div key={i} className={'imp-result ' + (r.ok ? 'ok' : 'err')}>
                  <b>{r.file}</b>{' — '}
                  {r.ok ? (
                    <>
                      account {r.account || '(from CSV)'}{r.server ? ` on ${r.server}` : ''}: {plural(r.found, 'position')} found,{' '}
                      <span className="pos">{r.added} added</span>
                      {r.closed > 0 && <>, <span className="pos">{r.closed} closed</span> (previously open)</>},{' '}
                      {r.skipped} already in journal{r.reimport ? ' (re-imported file)' : ''}.
                      {r.closed > 0 && <div className="note" style={{ marginTop: 4 }}>The MT5 bridge missed {r.closed === 1 ? 'that close' : 'those closes'}. Check Settings → MT5 &amp; Scanners so every open terminal shows “recording”.</div>}
                      {r.noStop > 0 && <div className="note" style={{ marginTop: 4 }}>{plural(r.noStop, 'trade')} had no opening stop loss, so R needs the original stop added in Trade review (filter: No context).</div>}
                    </>
                  ) : <span className="neg">{r.error}</span>}
                </div>
              ))}
              {(hasAdded || hasNoStop) && (
                <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                  {hasAdded && <button className="btn small" onClick={() => setPage('overview')}>Go to Overview</button>}
                  {hasNoStop && <button className="btn ghost small" onClick={() => setPage('review')}>Add missing stops in Review</button>}
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="two">
          <Card title="How to export from MT5">
            <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8, fontSize: 13.5 }}>
              <li>In MT5, open <b>Toolbox</b> (Ctrl+T) → <b>History</b> tab.</li>
              <li>Right-click → <b>Positions</b> view, then pick period (e.g. <i>All History</i>).</li>
              <li>Right-click → <b>Report</b> → <b>HTML</b> (or <b>Open XML</b> for Excel) and save.</li>
              <li>Drop that file above. Repeat for each account.</li>
            </ol>
            <div className="note" style={{ marginTop: 12 }}>
              Report language must be English. Initial stop comes from the opening order only (if none was set on the order, add it in Trade review). Risk is reconstructed from each trade's own P/L.
            </div>
          </Card>
          <Card title="Other platforms: CSV format">
            <div className="note" style={{ lineHeight: 1.8 }}>
              One row per round-trip trade with header row.<br />
              <b>Required:</b> <code>account, position_id, symbol, direction, open_time, close_time, entry_price, exit_price, profit</code><br />
              <b>Optional:</b> <code>sl, tp, volume, commission, swap, balance, risk_money, exit_type, broker, currency, timeframe, comment</code><br />
              Times format: <code>2026-03-02 10:00:00</code> in the time zone chosen above. <code>direction</code>: long/short or buy/sell. <code>exit_type</code>: stop/target/manual.
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
