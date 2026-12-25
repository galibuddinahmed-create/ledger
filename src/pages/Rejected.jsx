import React, { useMemo, useState } from 'react';
import { alertStats, SCANNERS } from '../../shared/alerts.js';
import { api, fR, isNum, plural } from '../lib.js';
import { Card, PageHead, Empty, NumField, Inference, Certain, VerdictBadge, MiniCI, ProgressBar, Slices } from '../components/ui.jsx';
import { useAlertSetups, useAlertContext, CaptureInbox, SetupTable, setupState } from '../components/Alerts.jsx';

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
      <PageHead title="Rejected trades" right={<VerdictBadge cls="muted" label="No alerts yet" tag="certain" />} />
      <div className="stack">
        <CaptureInbox model={m} />
        <Card><Empty>
          No scanner alerts yet. Ledger reads the alert logs of SmaEngulfScanner and BandReversalScanner (MT5's shared folder, <code>Common\Files\&lt;scanner&gt;\&lt;server&gt;_alerts.csv</code>) as soon as a line is added.
          Each scanner writes its log when its <i>Alert log</i> input is on, one line per alert it sends. Settings → MT5 &amp; Scanners turns each scanner on or off.
        </Empty></Card>
      </div>
    </>
  );

  const pending = setups.filter(s => s.status !== 'waiting' && !s.track).length;
  const g = x => `n=${x.n} · 95% ${rg(x.range)}`;
  const v = x => (isNum(x.mean) ? <span className={x.mean > 0 ? 'pos' : x.mean < 0 ? 'neg' : ''}>{fR(x.mean)}</span> : '—');
  const taggedN = Math.max(0, st.deliberate - st.unreasoned);
  const badge = st.verdict === 'saving'
    ? { cls: 'pos', label: `Filtering adds ${fR(st.diff)}`, tag: 'certain' }
    : st.verdict === 'costing'
      ? { cls: 'neg', label: `Filtering costs ${fR(-st.diff)}`, tag: 'certain' }
      : st.verdict === 'unclear'
        ? { cls: 'mid', label: 'No clear filter edge', tag: 'certain' }
        : { cls: 'muted', label: `Need ${minN}+ each`, tag: 'certain' };

  const reasonSlices = st.byReason
    .filter(r => r.n > 0)
    .map(r => ({ key: r.tag_id ?? 'none', label: r.name + (r.missed ? ' (missed)' : ''), n: r.n, exp: r.mean, lo: r.range?.[0], hi: r.range?.[1] }));

  return (
    <>
      <PageHead title="Rejected trades" right={<VerdictBadge cls={badge.cls} label={badge.label} tag={badge.tag} />}>
        Every setup from {present.length > 1 ? 'SmaEngulfScanner and BandReversalScanner' : (present[0] || SCANNERS[0]).name}, taken or rejected, measured on an equal {ctx.T}× stop what-if rule.
      </PageHead>

      <div className="stack">
        <CaptureInbox model={m} />
        {st.unreasoned > 0 && show !== 'noreason' && (
          <div className="card action-strip">
            <div className="action-item">
              <div><b>{plural(st.unreasoned, 'rejected setup')}</b> without a reason tag</div>
              <button className="btn small" onClick={() => { setShow('noreason'); setCount(60); }}>Filter untagged</button>
            </div>
          </div>
        )}

        {present.length > 1 && (
          <div className="card toolbar-card">
            <div className="seg">
              {[['all', 'Both scanners'], ...present.map(sc => [sc.id, sc.name])].map(([k, l]) =>
                <button key={k} className={(one ? one.id : 'all') === k ? 'on' : ''} onClick={() => { setWhich(k); setCount(60); }}>{l}</button>)}
            </div>
            <span className="note">{one ? `Finds ${one.what}.` : 'Pick one scanner to judge its rejections on their own.'}</span>
          </div>
        )}

        <div className="hero-kpis cols-5">
          <div className="kpi kpi-accent">
            <div className="l">Taken − rejected</div>
            <div className={'v ' + (isNum(st.diff) ? (st.diff > 0 ? 'pos' : st.diff < 0 ? 'neg' : '') : 'muted')}>{isNum(st.diff) ? fR(st.diff) : '—'}</div>
            <MiniCI exp={st.diff} lo={st.diffRange?.[0]} hi={st.diffRange?.[1]} />
            <div className="d">95% {rg(st.diffRange)} · {ctx.T}× rule</div>
          </div>
          <div className="kpi">
            <div className="l">Taken (what-if)</div>
            <div className={'v ' + (isNum(st.takenWhatIf.mean) ? (st.takenWhatIf.mean > 0 ? 'pos' : 'neg') : '')}>{isNum(st.takenWhatIf.mean) ? fR(st.takenWhatIf.mean) : '—'}</div>
            <MiniCI exp={st.takenWhatIf.mean} lo={st.takenWhatIf.range?.[0]} hi={st.takenWhatIf.range?.[1]} />
            <div className="d">{g(st.takenWhatIf)}</div>
          </div>
          <div className="kpi">
            <div className="l">Rejected (what-if)</div>
            <div className={'v ' + (isNum(st.deliberateWhatIf.mean) ? (st.deliberateWhatIf.mean > 0 ? 'pos' : 'neg') : '')}>{isNum(st.deliberateWhatIf.mean) ? fR(st.deliberateWhatIf.mean) : '—'}</div>
            <MiniCI exp={st.deliberateWhatIf.mean} lo={st.deliberateWhatIf.range?.[0]} hi={st.deliberateWhatIf.range?.[1]} />
            <div className="d">{g(st.deliberateWhatIf)}</div>
          </div>
          <div className="kpi">
            <div className="l">Setups &amp; take rate</div>
            <div className="v">{st.decided ? `${st.takeRate.toFixed(0)}%` : st.setups}</div>
            <div className="d">{st.taken} taken · {st.deliberate} rejected · {st.missed} missed{st.waiting ? ` · ${st.waiting} waiting` : ''}</div>
          </div>
          <div className="kpi">
            <div className="l">Reason tagging</div>
            <div className="v">{st.deliberate ? `${taggedN}/${st.deliberate}` : '—'}</div>
            <ProgressBar value={taggedN} max={st.deliberate || 1} tone={st.unreasoned === 0 ? 'pos' : 'mid'} />
            <div className="d">{st.unreasoned ? `${st.unreasoned} need a reason` : 'all tagged'} · {plural(st.alerts, 'alert')}</div>
          </div>
        </div>

        <Card
          title="Do my rejections save R?"
          sub={(
            <div className="head-right">
              <span>actual vs {ctx.T}× target rule</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="muted">Target ×</span>
                <NumField value={ctx.T} step={0.1} min={0.3} max={20} width={72} onCommit={x => api.setSettings({ alertsTarget: x })} />
                {m.settings.alertsTarget > 0 && <button className="link" onClick={() => api.setSettings({ alertsTarget: null })}>use typical {ctx.typical}×</button>}
              </div>
            </div>
          )}
        >
          <div className="split-compare" style={{ marginBottom: 12 }}>
            <div className="cmp-box pos">
              <div className="l"><span>Taken · actual result</span><span>n={st.takenActual.n}</span></div>
              <div className={'v ' + (isNum(st.takenActual.mean) ? (st.takenActual.mean > 0 ? 'pos' : 'neg') : '')}>{isNum(st.takenActual.mean) ? fR(st.takenActual.mean) : '—'}</div>
              <div className="d">95% {rg(st.takenActual.range)}</div>
            </div>
            <div className="cmp-box mid">
              <div className="l"><span>Missed · by the {ctx.T}× rule</span><span>n={st.missedWhatIf.n}</span></div>
              <div className={'v ' + (isNum(st.missedWhatIf.mean) ? (st.missedWhatIf.mean > 0 ? 'pos' : 'neg') : '')}>{isNum(st.missedWhatIf.mean) ? fR(st.missedWhatIf.mean) : '—'}</div>
              <div className="d">95% {rg(st.missedWhatIf.range)}</div>
            </div>
          </div>
          <div className="implic">
            {st.verdict === 'insufficient' && <>Not enough data yet: {st.takenWhatIf.n} taken and {st.deliberateWhatIf.n} rejected setups have a what-if result (comparison needs {minN} of each <Certain />).</>}
            {st.verdict === 'saving' && <>Setups you took beat the ones you rejected by <b>{fR(st.diff)}</b> per setup on the same rule (95% {rg(st.diffRange)}) <Certain />. Filtering adds R <Inference />.</>}
            {st.verdict === 'costing' && <>Setups you rejected beat the ones you took by <b>{fR(-st.diff)}</b> per setup (95% {rg(st.diffRange.map(x => -x).reverse())}) <Certain />. Filtering costs R <Inference />; inspect the reasons below.</>}
            {st.verdict === 'unclear' && <>No clear difference yet between taken and rejected setups (95% {rg(st.diffRange)}) <Certain />. On this sample, filtering neither adds nor costs R <Inference />.</>}
            {' '}<i>By the rule</i> enters right after the alert, stop {(m.settings.alertsStopBars ?? 2) > 1 ? `${m.settings.alertsStopBars ?? 2}-candle low/high` : 'past the alert candle'}{m.settings.alertsStopSpread !== false ? ' + spread' : ''}{m.settings.alertsStopBuffer > 0 ? ` + ${m.settings.alertsStopBuffer} pts` : ''}, target {ctx.T}× stop, commission included <Inference />.
            {pending > 0 && <> {plural(pending, 'setup')} still waiting for MT5 bridge tracking.</>}
          </div>
        </Card>

        <Card title="By rejection reason" sub={`what-if at ${ctx.T}× stop · greyed below ${minN}`}>
          {st.byReason.length === 0 ? <div className="note">No rejected setups yet.</div> : (
            <div className={reasonSlices.length ? 'two' : undefined}>
              <div className="scroll">
                <table>
                  <thead><tr><th>Reason</th><th className="num">Setups</th><th className="num">By the rule</th><th className="num">95% range</th></tr></thead>
                  <tbody>{st.byReason.map(r => (
                    <tr key={r.tag_id ?? 'none'} className={r.insufficient ? 'muted' : ''}>
                      <td>{r.name}{r.missed ? <span className="muted"> · missed</span> : ''}</td>
                      <td className="num">{r.count}</td>
                      <td className="num">{r.insufficient ? <span title={`${r.n} with a result`}>not enough data</span> : v(r)}</td>
                      <td className="num">{r.insufficient ? '' : rg(r.range)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {reasonSlices.length > 0 && (
                <div>
                  <div className="subhead" style={{ marginTop: 0 }}>Expectancy range by reason</div>
                  <Slices rows={reasonSlices} minN={minN} label={r => r.label} />
                </div>
              )}
            </div>
          )}
          <div className="note" style={{ marginTop: 10 }}>Edit reasons in Settings → Tags &amp; rules. Reasons starting with “Missed” count as missed, not deliberate passes.</div>
        </Card>

        <Card title="Alerts log" sub={`${plural(rows.length, 'setup')}, newest first · click a row to expand or tag`}>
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
