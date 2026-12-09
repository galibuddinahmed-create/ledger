import React, { useMemo, useState } from 'react';
import { analysePatterns } from '../../shared/patterns.js';
import { plural } from '../lib.js';
import { Card, PageHead, Empty, Inference, Certain, VerdictBadge, ProgressBar } from '../components/ui.jsx';
import PatternRows, { FamilySummary } from '../components/PatternRows.jsx';

const TARGET = 300; // "after a few hundred context-rich trades"

export default function Patterns({ m }) {
  const [mode, setMode] = useState('hour2');
  const [famTab, setFamTab] = useState('time');
  const minN = m.settings.minSample;
  const a = useMemo(() => analysePatterns(m.decisions, { minN, tagName: m.tagName, timeMode: mode }), [m.decisions, minN, mode, m.tagName]);

  if (m.decisions.length < 2) {
    return (
      <>
        <PageHead title="Pattern scan" right={<VerdictBadge cls="muted" label="Insufficient data" tag="certain" />} />
        <Card><Empty>The pattern scan needs closed trades with R.</Empty></Card>
      </>
    );
  }

  const families = [a.timeOfDay, a.dayOfWeek, a.confirmationCount, a.confirmationPairs, a.confirmationCombos];
  const tested = families.reduce((s, f) => s + f.tested, 0), flagged = families.reduce((s, f) => s + f.flagged, 0);
  const timeTested = a.timeOfDay.tested + a.dayOfWeek.tested, timeFlagged = a.timeOfDay.flagged + a.dayOfWeek.flagged;
  const confTested = a.confirmationCount.tested + a.confirmationPairs.tested + a.confirmationCombos.tested;
  const confFlagged = a.confirmationCount.flagged + a.confirmationPairs.flagged + a.confirmationCombos.flagged;
  const badge = tested === 0
    ? { cls: 'muted', label: `Need ${minN}+ per slice`, tag: 'certain' }
    : flagged > 0
      ? { cls: 'mid', label: `${plural(flagged, 'lead')} flagged`, tag: 'inference' }
      : { cls: 'pos', label: 'No patterns flagged', tag: 'certain' };

  return (
    <>
      <PageHead title="Pattern scan" right={<VerdictBadge cls={badge.cls} label={badge.label} tag={badge.tag} />}>
        Consistency check across time of day, day of week, and confirmation combinations. Verdicts use Bonferroni-adjusted 95% ranges to guard against false positives.
      </PageHead>

      <div className="stack">
        <div className="hero-kpis cols-4">
          <div className="kpi kpi-accent">
            <div className="l">Context-rich decisions</div>
            <div className="v">{a.contextRich}</div>
            <ProgressBar value={a.contextRich} max={TARGET} tone={a.contextRich >= TARGET ? 'pos' : 'mid'} />
            <div className="d">of {a.decisions} total · target {TARGET}</div>
          </div>
          <div className="kpi">
            <div className="l">Slices tested</div>
            <div className="v">{tested}</div>
            <div className="d">meeting min sample {minN}</div>
          </div>
          <div className="kpi">
            <div className="l">Flagged after adjustment</div>
            <div className={'v ' + (flagged ? 'mid' : 'pos')}>{flagged}</div>
            <div className="d">{flagged ? 'leads to inspect in trades' : 'consistent across slices'}</div>
          </div>
          <div className="kpi">
            <div className="l">Expected by chance</div>
            <div className="v">{(tested * 0.05).toFixed(1)}</div>
            <div className="d">at 95% before adjustment</div>
          </div>
        </div>

        <Card>
          <div className="implic" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
            <b>Multiple comparisons guard:</b> {tested} slices have enough data. Without adjustment, roughly <b>{(tested * 0.05).toFixed(1)}</b> would look different by pure luck.{' '}
            {flagged
              ? <>{plural(flagged, 'slice')} still stand{flagged === 1 ? 's' : ''} out after Bonferroni adjustment — treat as a lead to inspect in Review <Inference />, not a new rule.</>
              : <>None stands out after adjustment <Certain />: results look consistent across these slices.{a.contextRich < TARGET ? ` Full scan matures around ${TARGET} context-rich decisions.` : ''}</>}
          </div>
        </Card>

        <div className="card toolbar-card">
          <div className="tab-bar">
            <button className={'tab-btn' + (famTab === 'time' ? ' on' : '')} onClick={() => setFamTab('time')}>
              Time &amp; Day <span className="tc">{timeTested} tested{timeFlagged ? ` · ${timeFlagged} lead` : ''}</span>
            </button>
            <button className={'tab-btn' + (famTab === 'conf' ? ' on' : '')} onClick={() => setFamTab('conf')}>
              Confirmations <span className="tc">{confTested} tested{confFlagged ? ` · ${confFlagged} lead` : ''}</span>
            </button>
            <button className={'tab-btn' + (famTab === 'all' ? ' on' : '')} onClick={() => setFamTab('all')}>
              All families <span className="tc">{tested}</span>
            </button>
          </div>
          <div className="note">Solid bar: 95% range · outline: family-adjusted range · greyed below {minN}</div>
        </div>

        {(famTab === 'time' || famTab === 'all') && (
          <>
            <Card title="Time of day" sub={mode === 'session' ? "market sessions, each on its own city's clock" : 'your local time'}>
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
          </>
        )}

        {(famTab === 'conf' || famTab === 'all') && (
          <Card title="Confirmations" sub={`context-rich decisions only (${a.contextRich})`}>
            <div className="subhead" style={{ marginTop: 0 }}>Number of confirmations</div>
            <PatternRows family={a.confirmationCount} empty="Add confirmations in the entry prompt to see this." />
            <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationCount} minN={minN} /></div>
            <div className="subhead">Pairs of confirmations used together (a decision counts under every pair it contains)</div>
            <PatternRows family={a.confirmationPairs} empty="No decisions with two or more confirmations yet." />
            <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationPairs} minN={minN} /></div>
            <div className="subhead">Exact combinations</div>
            <PatternRows family={a.confirmationCombos} empty="No context-rich decisions yet." />
            <div style={{ marginTop: 10 }}><FamilySummary family={a.confirmationCombos} minN={minN} /></div>
          </Card>
        )}
      </div>
    </>
  );
}
