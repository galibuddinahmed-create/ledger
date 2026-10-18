import React, { useState } from 'react';
import { api, plural } from '../lib.js';
import { Card, PageHead } from '../components/ui.jsx';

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

  return (
    <>
      <PageHead title="Import history">
        Bring in past trades from any account. Positions are matched by Position ID, so re-importing a file or importing trades the EA already captured never creates duplicates.
        Imported trades are marked <b>no context</b> and kept out of setup and confirmation analysis.
      </PageHead>
      <div className="stack">
        <Card title="Drop a history file">
          <div className={'drop' + (over ? ' over' : '')} style={{ padding: 38, fontSize: 14 }}
            onClick={async () => run(await api.pickImport())}
            onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={e => { e.preventDefault(); setOver(false); run([...e.dataTransfer.files].map(f => api.pathForFile(f))); }}>
            {busy ? 'Importing…' : <>Drop an MT5 report (<b>.html</b> or <b>.xlsx</b>) or a <b>.csv</b> here, or click to choose</>}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label>Broker server time zone (report times are in server time)</label>
            <select className="input wide" value={tz} onChange={e => setTz(e.target.value)} style={{ width: '100%', maxWidth: 640 }}>
              {TZ.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {results.length > 0 && (
            <div style={{ marginTop: 16 }}>
              {results.map((r, i) => (
                <div key={i} className={r.ok ? '' : 'warnbox'} style={{ padding: '8px 0', fontSize: 13, borderBottom: '1px solid var(--line)' }}>
                  <b>{r.file}</b>{' — '}
                  {r.ok ? <>account {r.account || '(from CSV)'}{r.server ? ` on ${r.server}` : ''}: {plural(r.found, 'position')} found, <span className="pos">{r.added} added</span>{r.closed > 0 && <>, <span className="pos">{r.closed} closed</span> that the journal still had open</>}, {r.skipped} already in the journal{r.reimport ? ' (this file was imported before)' : ''}.
                    {r.closed > 0 && <div className="note" style={{ marginTop: 4 }}>The MT5 bridge missed {r.closed === 1 ? 'that close' : 'those closes'}. Check Settings → MT5 connection: every open MT5 terminal should show “recording”. Closes are only recorded live while the LedgerBridge service runs.</div>}
                    {r.noStop > 0 && <div className="note" style={{ marginTop: 4 }}>{plural(r.noStop, 'trade')} had no stop on the opening order, so R can't be measured yet. Add the original stop under Edit in Trade review (filter: No context).</div>}</>
                    : <span className="neg">{r.error}</span>}
                </div>
              ))}
              {results.some(r => r.ok && (r.added || r.closed)) && <button className="btn ghost small" style={{ marginTop: 12 }} onClick={() => setPage('overview')}>See the results</button>}
            </div>
          )}
        </Card>
        <Card title="How to export from MT5">
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8, fontSize: 13.5 }}>
            <li>In MT5, open the <b>Toolbox</b> (Ctrl+T) and the <b>History</b> tab.</li>
            <li>Right-click → <b>Positions</b> view, then choose the period (e.g. <i>All History</i>).</li>
            <li>Right-click → <b>Report</b> → <b>HTML</b> (or <b>Open XML</b> for Excel), and save the file.</li>
            <li>Drop that file above. Repeat for each account.</li>
          </ol>
          <div className="note" style={{ marginTop: 12 }}>
            The report must be in English (MT5 language setting). The initial stop comes from the opening order; when an order had no stop, the final stop is used only if it was still on the losing side of entry.
            Risk is reconstructed from each trade's own P/L, so it's exact while the currency conversion rate was stable during the trade.
          </div>
        </Card>
        <Card title="Other platforms: CSV format">
          <div className="note" style={{ lineHeight: 1.8 }}>
            One row per round-trip trade, with a header row. Required columns:<br />
            <code>account, position_id, symbol, direction, open_time, close_time, entry_price, exit_price, profit</code><br />
            Optional: <code>sl, tp, volume, commission, swap, balance, risk_money, exit_type, broker, currency, timeframe, comment</code><br />
            A <code>timeframe</code> such as H4, or a <code>comment</code> that names one (e.g. "h4"), sets the setup timeframe.<br />
            Times as <code>2026-03-02 10:00:00</code> in the time zone chosen above (UTC when "New York close" is selected). direction: long/short or buy/sell. exit_type: stop/target/manual.
          </div>
        </Card>
      </div>
    </>
  );
}
