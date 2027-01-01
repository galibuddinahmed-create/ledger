import React, { useEffect, useState } from 'react';
import { api, accountLabel, fDateTime, fDate, fPct, fMoney, eaStatus, isArchived, plural } from '../lib.js';
import { Card, PageHead, NumField, VerdictBadge } from '../components/ui.jsx';
import TradeArchiver from '../components/TradeArchiver.jsx';
import AiSettings from './AiSettings.jsx';
import { compareVersions, SCANNERS, scannerOn, setScannerOn } from '../../shared/alerts.js';
import { isFlip, bandAt, bandRisk, flipProblem, MAX_PCT } from '../../shared/flip.js';

export default function Settings({ m, reload, toast, now }) {
  const s = m.settings;
  const [tab, setTab] = useState('stats');
  const [info, setInfo] = useState(null);
  const [mt5, setMt5] = useState({ known: false, terminals: [] });
  const scanner = useScanner();
  useEffect(() => {
    api.info().then(setInfo);
    api.mt5Status().then(setMt5);
    return api.on('mt5:status', setMt5);
  }, []);
  const save = async patch => { await api.setSettings(patch); reload(); };

  const status = eaStatus(m.terminals, now);
  const liveCount = status.filter(t => t.connected).length;
  const outdatedN = status.filter(t => t.connected && scanner.bridge && t.ea_version && compareVersions(scanner.bridge, t.ea_version) > 0).length;
  const silentOpen = mt5.terminals.filter(x => x.silent).length;
  const hasMt5Issue = outdatedN > 0 || silentOpen > 0;
  const badge = outdatedN > 0
    ? { cls: 'mid', label: `Bridge v${scanner.bridge} ready` }
    : silentOpen > 0
      ? { cls: 'neg', label: `${silentOpen} terminal not recording` }
      : liveCount > 0
        ? { cls: 'pos', label: `${plural(liveCount, 'account')} connected` }
        : { cls: 'muted', label: 'MT5 standby' };

  const liveAccts = m.accounts.filter(a => !isArchived(a)).length;

  return (
    <>
      <PageHead title="Settings" right={<VerdictBadge cls={badge.cls} label={badge.label} />} />
      <div className="stack">
        {hasMt5Issue && tab !== 'mt5' && (
          <div className="card action-strip">
            <div className="action-item">
              <div>
                {outdatedN > 0 ? <><b>Bridge {scanner.bridge} ready</b> — update &amp; restart MT5 so all connected bridges match.</>
                  : <><b>{plural(silentOpen, 'open MT5 terminal')}</b> not reporting to LedgerBridge.</>}
              </div>
              <button className="btn small" onClick={() => setTab('mt5')}>Open MT5 &amp; Scanners</button>
            </div>
          </div>
        )}

        <div className="tab-bar">
          <button className={'tab-btn' + (tab === 'stats' ? ' on' : '')} onClick={() => setTab('stats')}>Stats &amp; Sizing</button>
          <button className={'tab-btn' + (tab === 'mt5' ? ' on' : '')} onClick={() => setTab('mt5')}>
            <span className={'tdot ' + (hasMt5Issue ? 'off' : liveCount > 0 ? 'on' : '')} />MT5 &amp; Scanners
          </button>
          <button className={'tab-btn' + (tab === 'accounts' ? ' on' : '')} onClick={() => setTab('accounts')}>
            Accounts <span className="tc">{liveAccts}</span>
          </button>
          <button className={'tab-btn' + (tab === 'tags' ? ' on' : '')} onClick={() => setTab('tags')}>Tags &amp; Rules</button>
          <button className={'tab-btn' + (tab === 'ai' ? ' on' : '')} onClick={() => setTab('ai')}>AI</button>
          <button className={'tab-btn' + (tab === 'app' ? ' on' : '')} onClick={() => setTab('app')}>App &amp; Backups</button>
        </div>

        {tab === 'stats' && (
          <Card title="Sizing and statistics">
            <Row t="Max concurrent trades per account (N)" h="Divides the half-Kelly budget into the risk per trade.">
              <NumField value={s.N} min={1} step={1} width={90} suffix="" onCommit={v => save({ N: Math.round(v) })} /></Row>
            <Row t="Test size while the edge is unconfirmed" h="Risk per trade used until the low end of the Kelly range is above zero.">
              <NumField value={s.testSize} min={0.01} step={0.05} width={90} suffix="%" onCommit={v => save({ testSize: v })} /></Row>
            <Row t="Minimum sample for a sliced statistic" h="Slices with fewer trades are greyed out as insufficient data.">
              <NumField value={s.minSample} min={5} step={5} width={90} suffix="trades" onCommit={v => save({ minSample: Math.round(v) })} /></Row>
            <Row t="Recent window K" h="Number of most recent decisions tested in the equity-curve check.">
              <NumField value={s.recentK} min={10} step={5} width={90} suffix="trades" onCommit={v => save({ recentK: Math.round(v) })} /></Row>
            <Row t="Ruin level" h="The fall below today's balance that counts as ruin on the Risk of ruin page, e.g. the room a prop account has left before its maximum loss.">
              <NumField value={s.ruinPct} min={1} max={95} step={1} width={90} suffix="%" onCommit={v => save({ ruinPct: v })} /></Row>
            <Row t="Trade decision grouping window" h="Same instrument and direction on different accounts within this window counts as one decision. Applies to new trades.">
              <NumField value={s.groupWindowMin} min={0} step={1} width={90} suffix="min" onCommit={v => save({ groupWindowMin: v })} /></Row>
            <Row t="Post-exit tracking limit" h="After a manual exit the EA keeps watching price until the original stop or target would have hit, or this limit. Higher-timeframe stops and targets can take days or weeks to be reached.">
              <NumField value={+(s.heldLimitHours / 24).toFixed(2)} min={0.5} max={90} step={1} width={90} suffix="days" onCommit={v => save({ heldLimitHours: Math.round(v * 24) })} /></Row>
          </Card>
        )}

        {tab === 'mt5' && (
          <>
            <MT5 m={m} info={info} now={now} toast={toast} scanner={scanner} mt5={mt5} setMt5={setMt5} />
            <Card title="Scanner alerts" sub="each scanner's alert log, on Rejected trades">
              {SCANNERS.map(sc => {
                const on = scannerOn(sc.id, s);
                return (
                  <Row key={sc.id} t={sc.name} h={<>Finds {sc.what}; shown as “{sc.short}”. Off: Ledger stops reading its alerts, asking why and warning about it, and its alerts from while it’s off stay out of every figure. Earlier ones stay in.{!on && <ScannerOffSince id={sc.id} s={s} />}</>}>
                    <label className="toggle"><input type="checkbox" checked={on} onChange={e => save({ scannerOff: setScannerOn(s, sc.id, e.target.checked) })} />{on ? 'On' : 'Off'}</label></Row>
                );
              })}
              <Row t="Counts as taken from" h="A trade on the alert's pair and direction opened this long before the alert still answers it (you may enter just before a higher timeframe's candle closes).">
                <NumField value={s.alertsBeforeMin} min={0} max={60} step={1} width={90} suffix="min before" onCommit={v => save({ alertsBeforeMin: v })} /></Row>
              <Row t="...to" h="After this, an alert with no trade counts as rejected.">
                <NumField value={s.alertsAfterMin} min={1} max={240} step={5} width={90} suffix="min after" onCommit={v => save({ alertsAfterMin: v })} /></Row>
              <Row t="What-if stop lookback" h="How many candles the what-if stop spans (1 = alert candle only, 2 = alert candle + previous candle). Applies to new alerts only.">
                <NumField value={s.alertsStopBars ?? 2} min={1} max={5} step={1} width={90} suffix="candles" onCommit={v => save({ alertsStopBars: Math.max(1, Math.min(5, Math.round(v))) })} /></Row>
              <Row t="Add spread to what-if stop" h="Adds the instrument's live spread at the entry tick past the swing low (buy) or high (sell). Applies to new alerts only.">
                <label className="toggle"><input type="checkbox" checked={s.alertsStopSpread !== false} onChange={e => save({ alertsStopSpread: e.target.checked })} />{s.alertsStopSpread !== false ? 'On' : 'Off'}</label></Row>
              <Row t="What-if stop buffer" h="Extra points past the swing low (buy) or high (sell), on top of any spread. The MT5 bridge uses it for new alerts.">
                <NumField value={s.alertsStopBuffer} min={0} max={500} step={1} width={90} suffix="points" onCommit={v => save({ alertsStopBuffer: Math.round(v) })} /></Row>
              <Row t="Ask why when an alert isn't taken" h="When an alert's window above passes with no trade, a prompt asks for a reason and a screenshot (a Windows notification if Ledger is in the background).">
                <label className="toggle"><input type="checkbox" checked={s.alertsAsk !== false} onChange={e => save({ alertsAsk: e.target.checked })} />{s.alertsAsk !== false ? 'On' : 'Off'}</label></Row>
              <Row t="Warn when a scanner stops" h="A Windows notification (at most once an hour) when a scanner that is on stops reporting while MT5 is open, or MT5 is still running an older copy of it.">
                <label className="toggle"><input type="checkbox" checked={s.alertsWarn !== false} onChange={e => save({ alertsWarn: e.target.checked })} />{s.alertsWarn !== false ? 'On' : 'Off'}</label></Row>
              <Row t="Economic calendar folder" h="Where SesCompanion writes calendar-ledger.json for news/regime labels (event proximity, CB weeks, holidays). Leave blank for the default Common\Files\SesCompanion folder.">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input key={s.calendarDir || ''} className="input" type="text" style={{ width: 260 }} defaultValue={s.calendarDir || ''} placeholder={info?.calendarDir || 'Common\\Files\\SesCompanion'}
                    onBlur={e => { const v = e.target.value.trim(); if (v !== (s.calendarDir || '')) save({ calendarDir: v }); }}
                    onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }} />
                  {s.calendarDir && <button className="btn ghost small" onClick={() => save({ calendarDir: '' })}>Reset</button>}
                </div>
              </Row>
              <ScannerLink sc={scanner} />
            </Card>
          </>
        )}

        {tab === 'tags' && <TagEditor m={m} reload={reload} />}

        {tab === 'accounts' && <Accounts m={m} reload={reload} save={save} />}

        {tab === 'ai' && <AiSettings m={m} save={save} toast={toast} />}

        {tab === 'app' && (
          <>
            <Card title="App & Backups">
              <Row t="Start with Windows" h="Ledger starts minimised in the system tray so it's always ready to catch trades.">
                <label className="toggle"><input type="checkbox" checked={!!s.startWithWindows} onChange={e => save({ startWithWindows: e.target.checked })} />{s.startWithWindows ? 'On' : 'Off'}</label></Row>
              <Row t="Keep the PC awake while a trade is open" h={<>Stops Windows going to sleep while you have a trade open and MT5 is running, so the bridge keeps recording and a trade copier can close its copies when you close a trade from your phone. The screen still turns off and locks; closing a laptop lid or choosing Sleep still sleeps. <AwakeNow /></>}>
                <label className="toggle"><input type="checkbox" checked={s.keepAwake !== false} onChange={e => save({ keepAwake: e.target.checked })} />{s.keepAwake !== false ? 'On' : 'Off'}</label></Row>
              <Row t="Notifications when Ledger is in the background" h="A Windows notification on each new trade; click it to open the entry prompt.">
                <label className="toggle"><input type="checkbox" checked={!!s.notifyInBackground} onChange={e => save({ notifyInBackground: e.target.checked })} />{s.notifyInBackground ? 'On' : 'Off'}</label></Row>
              <Row t="Theme" h="System follows the Windows light/dark setting.">
                <div className="seg">{[['system', 'System'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) =>
                  <button key={v} className={(s.theme || 'system') === v ? 'on' : ''} onClick={() => save({ theme: v })}>{l}</button>)}</div></Row>
              <Row t="Data folder" h={info ? info.dataDir : '…'}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn ghost small" onClick={() => api.openFolder('data')}>Open</button>
                  <button className="btn ghost small" onClick={async () => { if (confirm('Move the journal to a new folder? Ledger will restart.')) await api.changeDataDir(); }}>Change…</button>
                </div></Row>
              <Row t="Automatic local backups" h={<>A copy of the journal every day, and before a new version of Ledger first opens it, in the data folder’s “backups” folder: the last 14 days and one a month for a year. Screenshots aren’t in them; “Back up now” or Google Drive saves both. <AutoBackupNow /></>}>
                <button className="btn ghost small" onClick={() => api.openFolder('backups')}>Open folder</button></Row>
              <Row t="Log file" h="What Ledger did and any errors, in the data folder’s “logs” folder. Useful when something goes wrong.">
                <button className="btn ghost small" onClick={() => api.openFolder('logs')}>Open folder</button></Row>
              <Row t="Backup" h="Saves the database and every screenshot into one .zip file wherever you choose: another drive, a USB stick or a cloud folder.">
                <button className="btn small" onClick={async () => { const d = await api.backup(); if (d) toast(`Backup saved (${d.size}, ${d.trades} trades): ${d.path}`); }}>Back up now</button></Row>
              <Row t="Restore from a backup" h={<>Replaces the current journal with a backup .zip. Your current journal is saved first as a .zip in the data folder’s “backups” folder, so a restore can be undone. Ledger restarts afterwards.{' '}
                <a className="link" style={{ paddingLeft: 0 }} onClick={async () => { const r = await api.restoreFolder(); if (r?.error) toast(r.error); }}>Restore from a folder (or Drive download)…</a></>}>
                <button className="btn ghost small" onClick={async () => { const r = await api.restore(); if (r?.error) toast(r.error); }}>Restore…</button></Row>
              <Row t="Export trades" h="Every fill as a CSV file, for spreadsheets or other tools.">
                <button className="btn ghost small" onClick={async () => { const f = await api.exportCsv(); if (f) toast('Exported to ' + f); }}>Export CSV</button></Row>
              {info && <div className="note" style={{ marginTop: 8 }}>Ledger {info.version}</div>}
            </Card>
            <GoogleDriveBackup s={s} save={save} toast={toast} />
            <TradeArchiver m={m} toast={toast} />
          </>
        )}
      </div>
    </>
  );
}

// The scanner link (heartbeats both ways) and the bridge version this Ledger installs, kept current by the main process.
function useScanner() {
  const [sc, setSc] = useState({ rows: [], bridge: null });
  useEffect(() => { api.scannerStatus().then(setSc); return api.on('scanner:status', setSc); }, []);
  return sc;
}

function ScannerLink({ sc }) {
  const { rows, on = {} } = sc;
  const unseen = SCANNERS.filter(s => on[s.id] !== false && !rows.some(r => r.scanner === s.id));
  return (
    <div className="note" style={{ marginTop: 8 }}>
      {rows.map(r => (
        <div key={r.scanner + r.server}><span className="conn" style={{ display: 'inline-flex' }}><span className={'dot ' + (r.warn ? 'off' : r.state === 'live' ? 'on' : '')} />{r.server}: {r.text}</span>
          {r.fix && <div className={r.warn ? 'neg' : ''}>{r.fix}</div>}</div>
      ))}
      {unseen.length > 0 && <div>{unseen.map(s => s.name).join(' and ')}: not seen on this PC yet. With {unseen.length > 1 ? 'their' : 'its'} alert log on, alerts arrive here as they are sent.</div>}
    </div>
  );
}

// When a scanner was turned off, under its switch.
function ScannerOffSince({ id, s }) {
  const since = (s.scannerOff?.[id] || []).at(-1)?.[0];
  return since ? <span style={{ color: 'var(--gold)' }}> Off since {fDateTime(since)}.</span> : null;
}

// The newest automatic copy, for the Automatic backups row.
function AutoBackupNow() {
  const [b, setB] = useState(null);
  useEffect(() => { api.backupStatus().then(setB); }, []);
  if (!b) return null;
  if (!b.last) return <span>No copy yet: the first is made a few seconds after Ledger starts.</span>;
  return <span style={{ color: 'var(--gold)' }}>Last copy: {fDateTime(b.last.time)}, {b.count} kept.</span>;
}

const cleanErr = e => String(e?.message || e || 'Failed').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const fmtMb = b => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round((b || 0) / 1e3))} KB`);

// Daily incremental Google Drive backup: uploads verified ledger.db snapshots (14 daily + 12 monthly)
// and only new screenshots into a single Ledger Backups folder using the least-privilege drive.file scope.
function GoogleDriveBackup({ s, save, toast }) {
  const [st, setSt] = useState(null);
  const [showManual, setShowManual] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [showRestore, setShowRestore] = useState(false);
  const [remote, setRemote] = useState(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [remoteErr, setRemoteErr] = useState(null);
  const [pickedSnap, setPickedSnap] = useState('');

  useEffect(() => {
    if (!api.driveStatus) return;
    api.driveStatus().then(setSt);
    return api.on('drive:status', setSt);
  }, []);

  if (!st) return null;

  const importJson = async () => {
    try {
      const next = await api.driveImportCredentials();
      if (next) { setSt(next); toast('Google OAuth credentials saved (encrypted on this PC).'); }
    } catch (e) { toast(cleanErr(e)); }
  };

  const saveManual = async () => {
    try {
      const next = await api.driveSetCredentials({ clientId: clientId.trim(), clientSecret: clientSecret.trim() });
      setSt(next); setClientId(''); setClientSecret(''); setShowManual(false);
      toast('Google OAuth credentials saved (encrypted on this PC).');
    } catch (e) { toast(cleanErr(e)); }
  };

  const connect = async () => {
    try {
      const next = await api.driveConnect();
      setSt(next);
      toast(`Connected to Google Drive${next.email ? ` (${next.email})` : ''}.`);
    } catch (e) { toast(cleanErr(e)); }
  };

  const disconnect = async () => {
    if (!confirm('Disconnect Google Drive? Files already backed up in Google Drive stay untouched.')) return;
    const next = await api.driveDisconnect();
    setSt(next);
    setShowRestore(false);
    setRemote(null);
    toast('Google Drive disconnected.');
  };

  const backupNow = async () => {
    const next = await api.driveBackupNow();
    setSt(next);
    if (next.lastError) toast('Drive backup failed: ' + next.lastError);
    else if (next.lastSummary) {
      const { dbUploaded, screenshotsUploaded, screenshotsTotal } = next.lastSummary;
      toast(`Backed up to Drive: ${dbUploaded ? 'database updated' : 'database up to date'}, ${screenshotsUploaded} new screenshot${screenshotsUploaded === 1 ? '' : 's'} (${screenshotsTotal} total).`);
    }
  };

  const loadRemoteBackups = async () => {
    setLoadingRemote(true);
    setRemoteErr(null);
    try {
      const list = await api.driveListBackups();
      setRemote(list);
      setPickedSnap(prev => (list.history?.some(h => h.id === prev) ? prev : (list.history?.[0]?.id || '')));
    } catch (e) {
      setRemoteErr(cleanErr(e));
    } finally {
      setLoadingRemote(false);
    }
  };

  const toggleRestore = () => {
    const next = !showRestore;
    setShowRestore(next);
    if (next) loadRemoteBackups();
  };

  const runRestore = async (dbFileId = null) => {
    const r = await api.driveRestore({ dbFileId });
    if (r?.error) toast('Drive restore failed: ' + r.error);
  };

  const restoring = st.running && st.progress?.phase === 'restore';
  const badge = restoring ? 'Restoring…'
    : st.running ? 'Backing up…'
      : st.connected ? (st.email ? `Connected · ${st.email}` : 'Connected')
        : st.needsReconnect ? 'Reconnect needed'
          : 'Not connected';

  return (
    <Card title="Google Drive backup" sub={badge}>
      <div className="note" style={{ marginBottom: 10 }}>
        Smart incremental backup into <b>{st.folderName}</b>: uploads a verified daily copy of <code>ledger.db</code> (keeping 14 daily + 12 monthly snapshots in <code>history/</code>) and only <b>new</b> screenshots. Ledger uses the <code>drive.file</code> scope so it can only touch its own backup folder. Credentials stay encrypted on this PC and are never uploaded.
      </div>
      {st.sandboxed && <div className="note warn" style={{ marginBottom: 10 }}>Sandbox mode: automatic Google Drive backups are paused so test data never uploads to your Drive.</div>}
      {st.lastError && <div className="warnbox" style={{ marginBottom: 10 }}>{st.lastError}</div>}

      {!st.connected ? (
        <>
          <Row
            t="1. Google OAuth Desktop credentials"
            h={st.hasCredentials
              ? <>Saved ({st.clientIdHint}). Stored encrypted on this PC.</>
              : 'Import the Desktop app OAuth .json downloaded from Google Cloud Console.'}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn ghost small" onClick={importJson}>{st.hasCredentials ? 'Replace JSON…' : 'Import credentials JSON…'}</button>
              <button className="link" onClick={() => setShowManual(v => !v)}>{showManual ? 'Hide manual' : 'Paste manually'}</button>
            </div>
          </Row>
          {showManual && (
            <div className="set-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input className="input" style={{ flex: 1, minWidth: 220 }} placeholder="Client ID (…apps.googleusercontent.com)" value={clientId} onChange={e => setClientId(e.target.value)} />
                <input className="input" type="password" style={{ flex: 1, minWidth: 180 }} placeholder="Client Secret" value={clientSecret} onChange={e => setClientSecret(e.target.value)} />
                <button className="btn small" disabled={!clientId.trim()} onClick={saveManual}>Save</button>
              </div>
            </div>
          )}
          <Row
            t="2. Sign in to Google Drive"
            h={st.authorizing ? 'Waiting for sign-in in your browser…' : 'Opens Google sign-in in your browser and enables automatic daily backup once linked.'}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              {st.authorizing
                ? <button className="btn ghost small" onClick={() => api.driveCancelConnect()}>Cancel</button>
                : <button className="btn small" disabled={!st.hasCredentials} onClick={connect}>{st.needsReconnect ? 'Reconnect Google Drive' : 'Connect Google Drive'}</button>}
            </div>
          </Row>
          <details style={{ marginTop: 8 }}>
            <summary className="note" style={{ cursor: 'pointer' }}>How to get the free Google OAuth JSON (one-time setup)</summary>
            <ol className="note" style={{ paddingLeft: 18, lineHeight: 1.7, marginTop: 6 }}>
              <li>In Google Cloud Console, create a project and enable the <b>Google Drive API</b>.</li>
              <li>Open <b>OAuth consent screen</b> → choose <b>External</b> → add your Gmail as a test user, then click <b>Publish App</b> (personal use needs no review and prevents Google from expiring your login every 7 days).</li>
              <li>Open <b>Credentials → Create Credentials → OAuth client ID → Desktop app</b>, then click <b>Download JSON</b>.</li>
              <li>Click <b>Import credentials JSON…</b> above, then <b>Connect Google Drive</b>.</li>
            </ol>
          </details>
        </>
      ) : (
        <>
          <Row
            t="Automatic daily backup"
            h="Runs daily at the time below while Ledger is open in the tray. If your PC was asleep at that time, it catches up automatically when it wakes."
          >
            <label className="toggle">
              <input type="checkbox" checked={!!s.driveBackupEnabled} onChange={e => save({ driveBackupEnabled: e.target.checked })} />
              {s.driveBackupEnabled ? 'On' : 'Off'}
            </label>
          </Row>
          <Row t="Daily backup time" h="Local time on this computer (default 23:00, after the trading day).">
            <input className="input" type="time" style={{ width: 120 }} value={s.driveBackupTime || '23:00'}
              onChange={e => e.target.value && save({ driveBackupTime: e.target.value })} />
          </Row>
          <Row
            t="Sync status"
            h={st.running ? (st.progress?.text || (restoring ? 'Restoring from Google Drive…' : 'Backing up…'))
              : st.lastSuccessAt
                ? <>Last backed up {fDateTime(st.lastSuccessAt)}{st.lastSummary ? ` · DB ${fmtMb(st.lastSummary.dbSize)} · ${st.syncedScreenshots} screenshot${st.syncedScreenshots === 1 ? '' : 's'} synced${st.lastSummary.screenshotsUploaded ? ` (+${st.lastSummary.screenshotsUploaded} last run)` : ''}` : ''}.</>
                : 'Not backed up to Google Drive yet. Click “Back up to Drive now” to run the initial sync.'}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn small" disabled={st.running} onClick={backupNow}>{st.running && !restoring ? 'Backing up…' : 'Back up to Drive now'}</button>
              <button className="btn ghost small" disabled={st.running} onClick={toggleRestore}>{showRestore ? 'Hide restore' : 'Restore from Drive…'}</button>
              {st.folderUrl && <button className="btn ghost small" onClick={() => api.driveOpenFolder()}>Open in Drive</button>}
              <button className="btn ghost small" disabled={st.running} onClick={disconnect}>Disconnect</button>
            </div>
          </Row>
          {showRestore && (
            <div className="set-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <b style={{ fontSize: 13 }}>Restore directly from Google Drive</b>
                <button className="link" disabled={loadingRemote || st.running} onClick={loadRemoteBackups}>{loadingRemote ? 'Checking…' : 'Refresh list'}</button>
              </div>
              {remoteErr && <div className="warnbox">{remoteErr}</div>}
              {loadingRemote && !remote && <div className="note">Checking backups in “{st.folderName}”…</div>}
              {!loadingRemote && remote && !remote.exists && (
                <div className="note">No “{st.folderName}” folder found in Google Drive yet. Run a backup first.</div>
              )}
              {remote?.exists && (
                <>
                  {remote.latest ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div className="note">
                        <b>Latest backup</b> (<code>ledger.db</code>) · {fmtMb(remote.latest.size)}
                        {remote.latest.modifiedTime ? ` · ${fDateTime(Date.parse(remote.latest.modifiedTime))}` : ''}
                        {` · ${remote.screenshotsCount} screenshot${remote.screenshotsCount === 1 ? '' : 's'} on Drive`}
                      </div>
                      <button className="btn small" disabled={st.running} onClick={() => runRestore(null)}>
                        {restoring ? 'Restoring…' : 'Restore latest'}
                      </button>
                    </div>
                  ) : (
                    <div className="note">No <code>ledger.db</code> found in “{st.folderName}”.</div>
                  )}
                  {remote.history?.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="note"><b>Earlier snapshot:</b></span>
                        <select className="input" style={{ width: 'auto', minWidth: 210 }} value={pickedSnap} onChange={e => setPickedSnap(e.target.value)}>
                          {remote.history.map(h => (
                            <option key={h.id} value={h.id}>{h.day} ({fmtMb(h.size)})</option>
                          ))}
                        </select>
                      </div>
                      <button className="btn ghost small" disabled={st.running || !pickedSnap} onClick={() => runRestore(pickedSnap)}>
                        {restoring ? 'Restoring…' : 'Restore selected date'}
                      </button>
                    </div>
                  )}
                  <div className="note">
                    Downloads the chosen database and any screenshots missing from this PC, verifies the database, saves a safety copy of your current journal to <code>backups/Before restore ….zip</code>, and asks you to confirm before restarting Ledger.
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// What the keep-awake setting is doing right now.
function AwakeNow() {
  const [a, setA] = useState(null);
  useEffect(() => { api.awakeStatus().then(setA); return api.on('awake:status', setA); }, []);
  return a?.text ? <span style={{ color: a.on ? 'var(--gold)' : undefined }}>Now: {a.text}.</span> : null;
}

const Row = ({ t, h, children }) => (
  <div className="set-row"><div><div className="t">{t}</div>{h && <div className="h">{h}</div>}</div><div>{children}</div></div>
);

const KINDS = [
  { kind: 'confirmation', label: 'Confirmations', single: 'confirmation', hint: 'Click-to-select buttons in the entry prompt. A trade can have several.' },
  { kind: 'setup', label: 'Setups', single: 'setup', hint: 'One per trade, picked in the entry prompt.' },
  { kind: 'rule', label: 'Rules', single: 'rule', hint: 'Your exit checklist. In the exit prompt you flag the ones broken on that trade.' },
  { kind: 'reject', label: 'Reject reasons', single: 'reason', hint: 'Why you didn\'t take a scanner alert, picked on Rejected trades. A reason starting with "Missed" counts as missed, not as a deliberate rejection.' },
];

const Icon = ({ d, size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const UP = <path d="M12 19V5M5 12l7-7 7 7" />;
const DOWN = <path d="M12 5v14M19 12l-7 7-7-7" />;
const ARCHIVE = <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" /></>;
const RESTORE = <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>;

function TagEditor({ m, reload }) {
  const [kind, setKind] = useState('confirmation');
  const [name, setName] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const all = m.tags.filter(t => t.kind === kind);
  const active = all.filter(t => !t.archived), archived = all.filter(t => t.archived);
  const meta = KINDS.find(k => k.kind === kind);

  const move = async (i, d) => {
    const ids = active.map(t => t.id);
    if (i + d < 0 || i + d >= ids.length) return;
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    await api.reorderTags([...ids, ...archived.map(t => t.id)]); reload();
  };
  const rename = async (t, v) => { v = v.trim(); if (v && v !== t.name) { await api.saveTag({ id: t.id, name: v }); reload(); } };
  const setArchived = async (t, a) => { await api.saveTag({ id: t.id, archived: a }); reload(); };
  const add = async () => {
    const v = name.trim();
    if (!v) return;
    if (all.some(t => t.name.toLowerCase() === v.toLowerCase())) { setName(''); return; }
    await api.saveTag({ kind, name: v }); setName(''); reload();
  };

  return (
    <Card title="Tags and rules" sub="used in the entry and exit prompts">
      <div className="seg" style={{ marginBottom: 10 }}>
        {KINDS.map(k => (
          <button key={k.kind} className={kind === k.kind ? 'on' : ''} onClick={() => { setKind(k.kind); setShowArchived(false); setName(''); }}>
            {k.label} · {m.tags.filter(t => t.kind === k.kind && !t.archived).length}
          </button>
        ))}
      </div>
      <div className="tag-hint">{meta.hint} Archived items stay on past trades but no longer appear in the prompts.</div>

      <div className="taglist">
        {active.length === 0 && <div className="note">Nothing here yet. Add the first one below.</div>}
        {active.map((t, i) => (
          <div key={t.id} className="tagrow">
            <span className="tag-n">{i + 1}</span>
            <input key={t.name} defaultValue={t.name} title="Click to rename"
              onBlur={e => rename(t, e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = t.name; e.target.blur(); } }} />
            <div className="tag-actions">
              <button className="icon-btn" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><Icon d={UP} /></button>
              <button className="icon-btn" title="Move down" disabled={i === active.length - 1} onClick={() => move(i, 1)}><Icon d={DOWN} /></button>
              <button className="icon-btn" title="Archive" onClick={() => setArchived(t, true)}><Icon d={ARCHIVE} /></button>
            </div>
          </div>
        ))}
      </div>

      <div className="tag-add">
        <input className="input wide" placeholder={`Add a ${meta.single}…`} value={name}
          onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} />
        <button className="btn small" onClick={add} disabled={!name.trim()}>Add</button>
      </div>

      {archived.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <button className="link" style={{ paddingLeft: 0 }} onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? '▾' : '▸'} Archived ({archived.length})
          </button>
          {showArchived && (
            <div className="taglist" style={{ marginTop: 6 }}>
              {archived.map(t => (
                <div key={t.id} className="tagrow archived">
                  <span className="tag-n" />
                  <span className="tag-name">{t.name}</span>
                  <div className="tag-actions">
                    <button className="btn ghost small" onClick={() => setArchived(t, false)}><Icon d={RESTORE} size={13} /> Restore</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// Accounts in use, each with its planned risk; archived ones folded underneath with Restore. Archiving only takes an
// account out of the lists: its trades stay, and count in the statistics unless the switch below says otherwise.
function Accounts({ m, reload, save }) {
  const [showArchived, setShowArchived] = useState(false);
  const live = m.accounts.filter(a => !isArchived(a)), archived = m.accounts.filter(isArchived);
  const counted = m.settings.archivedInStats !== false;
  const tradesOf = id => (m.allTrades || m.trades).filter(t => t.account_id === id);
  const archive = async a => {
    const ts = tradesOf(a.id), open = ts.filter(t => t.status === 'open').length;
    const msg = [`Archive ${accountLabel(a)}?`,
      `It leaves the account lists and the Account filter. ${ts.length ? `Its ${plural(ts.length, 'trade')} stay in the journal${counted ? ' and still count in your statistics' : ', left out of the statistics'}.` : 'It has no trades.'}`,
      open ? `Ledger still shows ${plural(open, 'open trade')} on it.` : null,
      'Restore it any time under Archived accounts. A new trade on it brings it back by itself.'].filter(Boolean).join('\n\n');
    if (!confirm(msg)) return;
    await api.updateAccount({ id: a.id, active: false }); reload();
  };
  const restore = async a => { await api.updateAccount({ id: a.id, active: true }); reload(); };
  return (
    <Card title="Accounts" sub="registered automatically by the EA or an import · planned risk per trade for each">
      {live.length === 0 && <div className="note">{archived.length ? 'Every account is archived.' : 'No accounts yet.'}</div>}
      {live.map(a => <AccountRow key={a.id} a={a} plans={(m.accountRisk || []).filter(r => r.account_id === a.id)} rec={m.rec} reload={reload} onArchive={() => archive(a)} />)}
      {archived.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <button className="link" style={{ paddingLeft: 0 }} onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? '▾' : '▸'} Archived accounts ({archived.length})
          </button>
          {showArchived && archived.map(a => {
            const ts = tradesOf(a.id), last = Math.max(0, ...ts.map(t => t.close_time || t.open_time || 0));
            return (
              <div key={a.id} className="set-row archived">
                <div>
                  <div className="t">{accountLabel(a)}</div>
                  <div className="h">{a.broker || 'Unknown broker'} · login {a.login}{a.server ? ` · ${a.server}` : ''} · {plural(ts.length, 'trade')}{last ? `, the last on ${fDate(last)}` : ''}</div>
                </div>
                <button className="btn ghost small" onClick={() => restore(a)}><Icon d={RESTORE} size={13} /> Restore</button>
              </div>
            );
          })}
          <Row t="Count archived accounts in the statistics" h={counted
            ? 'On: their trades still count everywhere. Leaving out the accounts that went badly would make your results look better than they were.'
            : 'Off: every page, Ask AI and the Claude connector leave them out. The Accounts page still shows their own history.'}>
            <label className="toggle"><input type="checkbox" checked={counted} onChange={e => save({ archivedInStats: e.target.checked })} />{counted ? 'On' : 'Off'}</label></Row>
        </div>
      )}
    </Card>
  );
}

function AccountRow({ a, plans, rec, reload, onArchive }) {
  return (
    <div className="set-row">
      <div>
        <div className="t">{accountLabel(a)}</div>
        <div className="h">{a.broker || 'Unknown broker'} · login {a.login}{a.server ? ` · ${a.server}` : ''} · {a.currency || '?'} · {a.trade_mode || 'type unknown'} · {a.trade_count} trades</div>
        <RiskPlan a={a} plans={plans} rec={rec} reload={reload} />
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <input className="input" style={{ width: 220, fontFamily: 'var(--sans)' }} placeholder="Display name, e.g. Fusion personal" defaultValue={a.name || ''}
          onBlur={async e => { if (e.target.value !== (a.name || '')) { await api.updateAccount({ id: a.id, name: e.target.value.trim() }); reload(); } }} />
        <button className="btn ghost small" title="For an account you no longer use: it leaves the lists, its trades stay" onClick={onArchive}><Icon d={ARCHIVE} size={13} /> Archive</button>
      </div>
    </div>
  );
}

// One account's planned risk per trade, dated: a % of the balance at entry or a fixed amount (commission included, like R). R is still measured from each trade's stop; the plan is what its risk is
// checked against (entry prompt, open trades, Trade review, Execution's "risk on plan"). A value applies to trades
// opened from its day on; earlier trades keep what they had.
const ymdOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function RiskPlan({ a, plans, rec, reload }) {
  const [val, setVal] = useState('');
  const [unit, setUnit] = useState('pct');
  const [from, setFrom] = useState(() => ymdOf(Date.now()));
  const now = Date.now();
  const ccy = a.currency || 'USD', sign = ccy === 'USD' ? '$' : ccy;   // as fMoney writes it
  const money = v => fMoney(v, ccy).replace('+', '').replace(/\.00$/, '');
  const fPlan = p => (isFlip(p) ? `Flip: ${plural(p.bands.length, 'band')} → ${money(p.target)}` : p.risk_money != null ? money(p.risk_money) : fPct(p.risk_pct, 2));
  const current = [...plans].reverse().find(p => p.from_time <= now);
  const v = Number(val);
  const ok = unit !== 'flip' && v > 0 && (unit === 'money' || v <= 20) && !!from;
  const fromTime = () => new Date(from + 'T00:00:00').getTime();
  const add = async () => {
    if (!ok) return;
    await api.setAccountRisk({ account_id: a.id, from_time: fromTime(), ...(unit === 'money' ? { risk_money: v } : { risk_pct: v }) });
    setVal(''); reload();
  };
  const remove = async p => {
    if (!confirm(`Remove ${fPlan(p)} from ${fDate(p.from_time)}? Trades from that day go back to the value before it.`)) return;
    await api.removeAccountRisk(p.id); reload();
  };
  const band = isFlip(current) && a.balance > 0 ? bandAt(current, a.balance) : null;
  return (
    <div className="risk-plan">
      <div className="h">
        Planned risk per trade: {current ? <b>{fPlan(current)}</b> : <>the recommended {fPct(rec.perTrade, 2)}</>}
        {current?.risk_money != null && a.balance > 0 && <> (about {fPct(current.risk_money / a.balance * 100, 2)} of today's balance)</>}
        {band && <> · at today's balance band {band.index + 1} of {band.of}: {bandRisk(current.bands[band.index], a.currency)}{band.risk_pct != null ? ` = ${money(band.money)}` : ` = ${fPct(band.pct, 2)}`} a trade</>}
        {plans.map(p => (
          <span key={p.id} className="plan-chip" title={p.from_time > now ? 'starts later' : 'trades opened from this day on'}>
            {fPlan(p)} from {fDate(p.from_time)}<button onClick={() => remove(p)} title="Remove">✕</button>
          </span>
        ))}
      </div>
      {isFlip(current) && (
        <div className="flip-bands note">
          {current.bands.map((b, i) => <span key={i}>{i ? ' · ' : ''}{i ? `from ${money(b.from)}` : `under ${money(current.bands[1]?.from ?? Infinity)}`.replace('under ∞', 'any balance')}: {bandRisk(b, a.currency)}</span>)}
          {' '}→ target {money(current.target)}, started at {money(current.start_balance)}. The band follows the balance both ways: below a level, the band under it applies again.
        </div>
      )}
      <div className="risk-set">
        <div className="seg sm" title="A % of the balance at entry, a fixed amount per trade (commission included, like R), or a flip plan: balance bands with their own risk">
          {[['pct', '%'], ['money', sign], ['flip', 'Flip plan']].map(([u, l]) => <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{l}</button>)}
        </div>
        {unit !== 'flip' && <>
          <input className="input" type="number" step={unit === 'pct' ? '0.01' : '1'} min="0.01" max={unit === 'pct' ? '20' : undefined}
            placeholder={unit === 'pct' ? '0.5' : '125'} value={val} style={{ width: 90 }}
            onChange={e => setVal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
          <span className="muted">{unit === 'pct' ? '%' : `${ccy} per trade`} from</span>
        </>}
        {unit === 'flip' && <span className="muted">from</span>}
        <input className="input" type="date" value={from} style={{ width: 150 }} onChange={e => setFrom(e.target.value)} />
        {unit !== 'flip' && <button className="btn ghost small" disabled={!ok} onClick={add}>Set</button>}
      </div>
      {unit === 'flip' && <FlipEditor a={a} sign={sign} money={money} from={from} fromTime={fromTime} reload={reload} done={() => setUnit('pct')} />}
    </div>
  );
}

// A flip plan: balance bands, each with its own risk (a fixed amount or a %), a target, and the balance it starts from.
function FlipEditor({ a, sign, money, from, fromTime, reload, done }) {
  const [rows, setRows] = useState([{ from: '0', amount: '', unit: 'money' }, { from: '', amount: '', unit: 'pct' }]);
  const [start, setStart] = useState(a.balance > 0 ? String(Math.round(a.balance)) : '');
  const [target, setTarget] = useState('');
  const set = (i, patch) => setRows(rs => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const bands = rows.filter((r, i) => i === 0 || r.amount !== '' || (r.from !== '' && r.from !== '0')).map((r, i) => ({ from: i ? Number(r.from) : 0, [r.unit === 'money' ? 'risk_money' : 'risk_pct']: r.amount === '' ? null : Number(r.amount) }));
  const problem = !from ? 'Set the day it starts' : flipProblem({ bands, target: Number(target), start_balance: Number(start) });
  const save = async () => {
    if (problem) return;
    await api.setAccountRisk({ account_id: a.id, from_time: fromTime(), bands, target: Number(target), start_balance: Number(start) });
    reload(); done();
  };
  return (
    <div className="flip-edit">
      <table><tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td className="muted">From</td>
            <td>{i ? <input className="input" type="number" min="1" step="1" value={r.from} placeholder="2000" style={{ width: 100 }} onChange={e => set(i, { from: e.target.value })} /> : <span className="muted">{sign}0</span>}</td>
            <td className="muted">risk</td>
            <td><input className="input" type="number" min="0.01" step={r.unit === 'pct' ? '0.01' : '1'} max={r.unit === 'pct' ? MAX_PCT : undefined}
              value={r.amount} placeholder={r.unit === 'pct' ? '2' : '100'} style={{ width: 90 }} onChange={e => set(i, { amount: e.target.value })} /></td>
            <td><div className="seg sm">{[['money', sign], ['pct', '%']].map(([u, l]) => <button key={u} className={r.unit === u ? 'on' : ''} onClick={() => set(i, { unit: u })}>{l}</button>)}</div></td>
            <td>{i > 0 && <button className="link" onClick={() => setRows(rs => rs.filter((_, k) => k !== i))} title="Remove this band">remove</button>}</td>
          </tr>
        ))}
      </tbody></table>
      <div className="risk-set">
        <button className="btn ghost small" onClick={() => setRows(rs => [...rs, { from: '', amount: '', unit: 'pct' }])}>Add a band</button>
        <span className="muted">start balance</span>
        <input className="input" type="number" min="1" value={start} style={{ width: 110 }} onChange={e => setStart(e.target.value)} />
        <span className="muted">target</span>
        <input className="input" type="number" min="1" value={target} placeholder={start ? String(Number(start) * 10) : ''} style={{ width: 110 }} onChange={e => setTarget(e.target.value)} />
        <button className="btn small" disabled={!!problem} onClick={save}>Set flip plan</button>
      </div>
      <div className="note" style={{ marginTop: 4 }}>
        {problem ? <span style={{ color: 'var(--gold)' }}>{problem}.</span> : <>From {fDate(fromTime())}: {bands.map(b => `from ${money(b.from)}: ${bandRisk(b, a.currency)}`).join(' · ')}, until {money(Number(target))}.</>}
        {' '}Each band's risk is per trade, commission included like R. The band follows the balance at entry both ways; Accounts shows the flip's progress and its odds.
      </div>
    </div>
  );
}

function MT5({ m, info, now, toast, scanner, mt5, setMt5 }) {
  const [terms, setTerms] = useState(null);
  const [events, setEvents] = useState([]);
  const [showLog, setShowLog] = useState(false);
  const refresh = () => { api.eaTerminals().then(setTerms); api.recentEvents().then(setEvents); api.mt5Status().then(setMt5); };
  useEffect(refresh, [m.trades.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const status = eaStatus(m.terminals, now);
  const { bridge } = scanner;
  const outdated = t => bridge && t.ea_version && compareVersions(bridge, t.ea_version) > 0;
  const openRow = t => mt5.terminals.find(x => x.id === t.id);
  const install = async ids => {
    const r = await api.installBridge(ids);
    const ok = r.filter(x => x.ok).length;
    toast(ok ? `Bridge installed in ${ok} terminal${ok > 1 ? 's' : ''}. Now add it as a service in each MT5 (step 2).` : 'Install failed: ' + (r[0]?.error || 'unknown error'));
    refresh();
  };
  return (
    <Card title="MT5 connection" sub="shared Common Files folder · no MT5 settings to change">
      <ol style={{ margin: '0 0 14px', paddingLeft: 20, lineHeight: 1.8, fontSize: 13.5 }}>
        <li>Install the bridge into your terminals below.</li>
        <li>Once in each MT5 terminal: Navigator → <b>Services</b> → right-click → <b>Refresh</b>, then right-click <b>LedgerBridge</b> → <b>Add service</b> → OK.
          It runs in the background with no chart, so closing charts or applying templates can't remove it, and MT5 starts it again by itself every time it opens.</li>
        <li>The terminal shows <span className="pos">recording</span> here within 30 seconds. If you still have the old bridge (TradeJournalBridge) on a chart, remove it from the chart.</li>
      </ol>
      <div className="two">
        <div>
          <div className="subhead">Terminals on this computer</div>
          {terms == null ? <div className="note">Looking…</div> : terms.length === 0 ? <div className="note">No MT5 terminals found in %APPDATA%\MetaQuotes\Terminal.</div> : (
            <>
              <table><thead><tr><th>Terminal</th><th>Bridge</th><th>MT5</th><th /></tr></thead><tbody>{terms.map(t => {
                const o = openRow(t);
                return (
                  <tr key={t.id}><td style={{ whiteSpace: 'normal' }}>{t.name}</td>
                    <td>{t.installed ? <span className="pos">installed</span> : t.legacyEa ? <span className="neg">old chart EA</span> : <span className="muted">not installed</span>}</td>
                    <td>{!mt5.known ? <span className="muted">—</span> : !o ? <span className="muted">closed</span>
                      : o.reporting ? <span className="pos">open · recording</span> : o.silent ? <span className="neg">open · not recording</span> : <span className="muted">open · starting</span>}</td>
                    <td className="num"><button className="btn ghost small" onClick={() => install([t.id])}>{t.installed ? 'Update' : 'Install'}</button></td></tr>
                );
              })}</tbody></table>
              <button className="btn small" style={{ marginTop: 10 }} onClick={() => install(terms.map(t => t.id))}>Install into all</button>
              {mt5.terminals.some(x => x.silent && x.installed) && <div className="note" style={{ marginTop: 8 }}>An open terminal that is not recording: in that MT5, open Navigator → Services and check that LedgerBridge is there and running (right-click → Start).</div>}
            </>
          )}
        </div>
        <div>
          <div className="subhead">Bridge status (by account)</div>
          {status.length === 0 ? <div className="note">No bridge has checked in yet.</div> : (
            <table><tbody>{status.map(t => (
              <tr key={t.id}><td><span className="conn"><span className={'dot ' + (t.connected ? 'on' : 'off')} />{t.account_name || `${(t.broker || '').split(' ')[0]} ${t.login}`}</span></td>
                <td className="muted">{t.connected ? `${t.open_positions ?? 0} open` : 'last seen ' + fDateTime(t.last_seen)}</td>
                <td className={t.connected && outdated(t) ? 'neg' : 'muted'} title={outdated(t) ? `Ledger has bridge ${bridge}` : ''}>v{t.ea_version}{t.connected && outdated(t) ? ` · ${bridge} ready` : ''}</td></tr>
            ))}</tbody></table>
          )}
          {status.some(t => t.connected && outdated(t)) && <div className="note neg" style={{ marginTop: 8 }}>MT5 is still running an older bridge. Click <b>Install into all</b>, then close and reopen each MT5: a service only loads a new version when MT5 starts.</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button className="btn ghost small" onClick={() => api.openFolder('bridge')}>Open bridge folder</button>
            <button className="btn ghost small" onClick={() => api.openEaSource()}>Show bridge source</button>
            <button className="btn ghost small" onClick={() => setShowLog(!showLog)}>{showLog ? 'Hide' : 'Show'} event log</button>
          </div>
        </div>
      </div>
      {info && <div className="note" style={{ marginTop: 12 }}>Bridge folder: {info.bridgeDir}</div>}
      {showLog && (
        <div className="scroll" style={{ marginTop: 12, maxHeight: 260, overflowY: 'auto' }}>
          <table><thead><tr><th>Time</th><th>Event</th><th>File</th><th>Result</th></tr></thead>
            <tbody>{events.map(e => <tr key={e.id}><td>{fDateTime(e.created_at)}</td><td>{e.type}</td><td className="muted">{e.file}</td><td className={e.ok ? 'pos' : 'neg'}>{e.ok ? (e.message || 'ok') : e.message}</td></tr>)}</tbody></table>
        </div>
      )}
    </Card>
  );
}
