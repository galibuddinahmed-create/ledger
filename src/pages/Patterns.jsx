import React, { useMemo, useState } from 'react';
import { analysePatterns } from '../../shared/patterns.js';
import { Card, PageHead, Empty, Inference, Certain } from '../components/ui.jsx';
import PatternRows, { FamilySummary } from '../components/PatternRows.jsx';

const TARGET = 300; // "after a few hundred context-rich trades"

export default function Patterns({ m }) {
  const [mode, setMode] = useState('hour2');
  const minN = m.settings.minSample;
  const a = useMemo(() => analysePatterns(m.decisions, { minN, tagName: m.tagName, timeMode: mode }), [m.decisions, minN, mode, m.tagName]);
  if (m.decisions.length < 2) return (<><PageHead title="Pattern scan" /><Card><Empty>The pattern scan needs closed trades with R.</Empty></Card></>);

  const families = [a.timeOfDay, a.dayOfWeek, a.confirmationCount, a.confirmationPairs, a.confirmationCombos];
  const tested = families.reduce((s, f) => s + f.tested, 0), flagged = families.reduce((s, f) => s + f.flagged, 0);
  const pct = Math.min(100, a.contextRich / TARGET * 100);

  return (
    <>
      <PageHead title="Pattern scan">
        Verification only: does the method behave the same at every time of day, day of week and confirmation combination? This is not a search for new edges.
        Each slice shows n and its 95% range; because many slices are tested at once, verdicts use adjusted (Bonferroni) ranges, and a slice is said to differ from the rest only when the adjusted difference excludes zero.
      </PageHead>
      <div className="stack">
        <Card>
          <div className="set-row" style={{ borderBottom: 'none', padding: 0 }}>
            <div style={{ flex: 1 }}>
              <div className="t">{a.contextRich} context-rich decisions <span className="muted">of {a.decisions} in the current filter</span></div>
              <div className="progress"><div style={{ width: pct + '%' }} /></div>
              <div className="h">{a.contextRich >= TARGET ? 'Enough context-rich trades for the scan to be informative.' : `The scan becomes informative after a few hundred context-rich trades (about ${TARGET}). Until then most slices will show insufficient data, and that is the honest answer.`}</div>
            </div>
          </div>
          <div className="warnbox" style={{ marginTop: 14, marginBottom: 0 }}>
            <b>Multiple comparisons:</b> {tested} slices with enough data are tested on this page. At 95% confidence about <b>{(tested * 0.05).toFixed(1)}</b> would look different by chance even if nothing were going on.
            {' '}{flagged ? <>{flagged} slice{flagged === 1 ? '' : 's'} still stand{flagged === 1 ? 's' : ''} out after adjustment. Treat that as a lead to check in the trades themselves <Inference />, not a new rule.</> : <>None stands out after adjustment <Certain />: the method behaves consistently across these slices.</>}
          </div>
        </Card>

        <Card title="Time of day" sub={mode === 'session' ? 'market sessions, UTC (shift an hour with daylight saving)' : 'your local time'}>
          <div className="seg" style={{ marginBottom: 12 }}>
            {[['hour2', '2-hour blocks'], ['session', 'Sessions'], ['hour', 'Hourly']].map(([v, l]) => <button key={v} className={mode === v ? 'on' : ''} onClick={() => setMode(v)}>{l}</button>)}
          </div>
          <PatternRows family={a.timeOfDay} />
          <div style={{ marginTop: 10 }}><FamilySummary family={a.timeOfDay} minN={minN} /></div>
        </Card>

        <Card title="Day of week" sub="your local time">
          <PatternRows family={a.dayOfWeek} />
          <div style={{ marginTop: 10 }}><FamilySummary family={a.dayOfWeek} minN={minN} /></div>
        </Card>

        <Card title="Confirmations" sub={`context-rich decisions only (${a.contextRich})`}>
          <div className="subhead">Number of confirmations</div>
          <PatternRows family={a.confirmationCount} empty="Add confirmations in the entry prompt to see this." />
          <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationCount} minN={minN} /></div>
          <div className="subhead">Pairs of confirmations used together (a decision counts under every pair it contains)</div>
          <PatternRows family={a.confirmationPairs} empty="No decisions with two or more confirmations yet." />
          <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationPairs} minN={minN} /></div>
          <div className="subhead">Exact combinations</div>
          <PatternRows family={a.confirmationCombos} empty="No context-rich decisions yet." />
          <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationCombos} minN={minN} /></div>
        </Card>
        <div className="note">Solid bar: 95% range. Outline: adjusted range (95% across the whole family). Tick: average. Line: zero. Greyed: fewer than {minN} decisions.</div>
      </div>
    </>
  );
}
