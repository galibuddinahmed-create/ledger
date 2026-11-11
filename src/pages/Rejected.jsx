import React, { useMemo, useState } from 'react';
import { alertStats, SCANNERS } from '../../shared/alerts.js';
import { api, fR, isNum, plural } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, NumField, Inference, Certain } from '../components/ui.jsx';
import { useAlertSetups, useAlertContext, SetupTable, setupState } from '../components/Alerts.jsx';

const rg = a => (a && isNum(a[0]) && isNum(a[1]) ? `${fR(a[0])} to ${fR(a[1])}` : 'needs 2+');
const SHOW = [['all', 'All'], ['rejected', 'Rejected'], ['missed', 'Missed'], ['taken', 'Taken'], ['waiting', 'Waiting'], ['noreason', 'No reason yet']];

// Rejected trades: every scanner alert (SmaEngulfScanner, BandReversalScanner) as taken or rejected, why, and what the
// rejected ones would have made. With both scanners in the journal, a switch shows one of them or both.
export default function Rejected({ m, now, openReview }) {
  const all = useAlertSetups(m, now);
  const ctx = useAlertContext(m);
  const minN = m.settings.minSample;
  const present = SCANNERS.filter(sc => all.some(s => s.scanner === sc.id));
  const [which, setWhich] = useState('all');
  const one = present.length > 1 ? present.find(sc => sc.id === which) : null;
  const setups = useMemo(() => (one ? all.filter(s => s.scanner === one.id) : all), [all, one]);
  const st = useMemo(() => alertStats(setups, { T: ctx.T, kOf: ctx.kOf, minN, tags: ctx.reasons }), [setups, ctx, minN]);
  const [show, setShow] = useState('all');
  const [count, setCount] = useState(60);
  const pick = s => (show === 'all' ? true : show === 'noreason' ? s.status === 'rejected' && s.reason_tag_id == null : setupState(s, ctx) === show);
  const rows = useMemo(() => [...setups].reverse().filter(pick), [setups, show, ctx]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!(m.alerts || []).length) return (
    <>
      <PageHead title="Rejected trades" />
      <Card><Empty>
        No scanner alerts yet. Ledger reads the alert logs of SmaEngulfScanner and BandReversalScanner (MT5's shared folder, <code>Common\Files\&lt;scanner&gt;\&lt;server&gt;_alerts.csv</code>) as soon as a line is added.
        Each scanner writes its log when its <i>Alert log</i> input is on, one line per alert it sends. Settings → Scanner alerts turns each scanner on or off.
      </Empty></Card>
    </>
  );

  const pending = setups.filter(s => s.status !== 'waiting' && !s.track).length;
  const g = st => `n ${st.n} · 95% ${rg(st.range)}`;
  const v = x => (isNum(x.mean) ? <span className={x.mean > 0 ? 'pos' : x.mean < 0 ? 'neg' : ''}>{fR(x.mean)}</span> : '—');

  return (
    <>
      <PageHead title="Rejected trades">
        Every alert from {present.length > 1 ? 'SmaEngulfScanner and BandReversalScanner' : (present[0] || SCANNERS[0]).name}, taken or not. An alert counts as taken when a trade on the same pair and direction opens close to it; everything else is rejected, and you can say why.
        Alerts of one move on neighbouring timeframes form one setup and count once.
      </PageHead>
      <div className="stack">
        {present.length > 1 && (
          <div className="controls">
            <div className="seg">
              {[['all', 'Both scanners'], ...present.map(sc => [sc.id, sc.name])].map(([k, l]) =>
                <button key={k} className={(one ? one.id : 'all') === k ? 'on' : ''} onClick={() => { setWhich(k); setCount(60); }}>{l}</button>)}
            </div>
            <span className="note">{one ? `Finds ${one.what}.` : 'Two methods: pick one to judge its rejections on their own.'}</span>
          </div>
        )}
        <Tiles>
          <Tile l="Setups" v={st.setups} d={`from ${plural(st.alerts, 'alert')}`} />
          <Tile l="Taken" v={<span className="pos">{st.taken}</span>} d={st.decided ? `${st.takeRate.toFixed(0)}% · 95% ${st.takeRange[0].toFixed(0)}–${st.takeRange[1].toFixed(0)}%` : ''} />
          <Tile l="Rejected" v={st.deliberate} d={`${st.unreasoned} without a reason yet`} />
          <Tile l="Missed" v={st.missed} d="not at the screen" />
          <Tile l="Waiting" v={st.waiting} d="still inside their window" />
        </Tiles>

        <Card title="Do my rejections save R?" sub={`taken vs rejected setups, both by the same rule · target ${ctx.T}× the stop`}>
          <div className="controls" style={{ marginBottom: 8 }}>
            <NumField label="Target (× the stop distance)" value={ctx.T} step={0.1} min={0.3} max={20} width={90} onCommit={x => api.setSettings({ alertsTarget: x })} />
            {m.settings.alertsTarget > 0 && <button className="link" onClick={() => api.setSettings({ alertsTarget: null })}>use your typical {ctx.typical}×</button>}
          </div>
          <Tiles>
            <Tile l="Taken, by the rule" v={v(st.takenWhatIf)} d={g(st.takenWhatIf)} />
            <Tile l="Rejected, by the rule" v={v(st.deliberateWhatIf)} d={g(st.deliberateWhatIf)} />
            <Tile l="Missed, by the rule" v={v(st.missedWhatIf)} d={g(st.missedWhatIf)} />
            <Tile l="Taken, what you made" v={v(st.takenActual)} d={g(st.takenActual)} />
            <Tile l="Taken − rejected" v={isNum(st.diff) ? fR(st.diff) : '—'} d={`95% ${rg(st.diffRange)}`} />
          </Tiles>
          <div className="implic">
            {st.verdict === 'insufficient' && <>Not enough data yet: {st.takenWhatIf.n} taken and {st.deliberateWhatIf.n} rejected setups have a result by the rule, and the comparison needs {minN} of each <Certain />. Until then the figures above are early readings, not a verdict.</>}
            {st.verdict === 'saving' && <>The setups you took did better by the same rule than the ones you rejected, by <b>{fR(st.diff)}</b> a setup (95% {rg(st.diffRange)}) <Certain />. Your filtering is adding R <Inference />.</>}
            {st.verdict === 'costing' && <>The setups you rejected would have done better by the same rule than the ones you took, by <b>{fR(-st.diff)}</b> a setup (95% {rg(st.diffRange.map(x => -x).reverse())}) <Certain />. Your filtering is costing R <Inference />; the reasons below show where.</>}
            {st.verdict === 'unclear' && <>No clear difference yet between the setups you took and the ones you rejected (95% {rg(st.diffRange)} a setup) <Certain />. On this evidence your filtering neither adds nor costs R <Inference />.</>}
            {' '}<i>By the rule</i> means: in at the first price after the alert, stop {m.settings.alertsStopBuffer} points past the alert candle (where you put yours), out at {ctx.T}× the stop or at the stop,
            commission included. It is what the setup would have made without any judgment, so taken and rejected are compared like for like; <i>what you made</i> is your actual result <Inference />.
            {pending > 0 && <> {plural(pending, 'setup')} {pending === 1 ? 'is' : 'are'} still waiting for the MT5 bridge's result{setups.every(s => !s.track) ? ': it needs Ledger\'s bridge 2.2 (Settings → MT5 connection → Install into all, then restart the service in MT5)' : ''}.</>}
          </div>
        </Card>

        <Card title="By reason" sub={`rejected and missed setups, by the rule at ${ctx.T}× · greyed below ${minN}`}>
          {st.byReason.length === 0 ? <div className="note">No rejected setups yet.</div> : (
            <table>
              <thead><tr><th>Reason</th><th className="num">Setups</th><th className="num">By the rule</th><th className="num">95% range</th></tr></thead>
              <tbody>{st.byReason.map(r => (
                <tr key={r.tag_id ?? 'none'} className={r.insufficient ? 'muted' : ''}>
                  <td>{r.name}{r.missed ? <span className="muted"> · counted as missed</span> : ''}</td>
                  <td className="num">{r.count}</td>
                  <td className="num">{r.insufficient ? <span title={`${r.n} with a result`}>not enough data</span> : v(r)}</td>
                  <td className="num">{r.insufficient ? '' : rg(r.range)}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          <div className="note" style={{ marginTop: 8 }}>Reasons are edited in Settings → Reject reasons. One starting with "Missed" counts as missed, not as a deliberate rejection.</div>
        </Card>

        <Card title="Alerts" sub={`${plural(rows.length, 'setup')}, newest first · click a row for its alerts, an override or a note`}>
          <div className="controls" style={{ marginBottom: 10 }}>
            <div className="seg">{SHOW.map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} onClick={() => { setShow(k); setCount(60); }}>{l}</button>)}</div>
          </div>
          <SetupTable setups={rows.slice(0, count)} m={m} ctx={ctx} openReview={openReview} showScanner={!one && present.length > 1} />
          {rows.length > count && <div style={{ textAlign: 'center', marginTop: 10 }}><button className="btn ghost small" onClick={() => setCount(c => c + 60)}>Show more</button></div>}
        </Card>
      </div>
    </>
  );
}
