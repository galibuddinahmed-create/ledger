import React, { useMemo } from 'react';
import { analyseOptional, CONF_BAND_LABEL } from '../../shared/patterns.js';
import { fR, fNum, isNum, plural } from '../lib.js';
import { Card, PageHead, Tile, Tiles, Inference, Certain, VerdictBadge, ProgressBar } from '../components/ui.jsx';
import PatternRows from '../components/PatternRows.jsx';

const rangeR = (lo, hi) => (isNum(lo) && isNum(hi) ? `${fR(lo)} to ${fR(hi)}` : '—');

function Physio({ title, short, unit, data, minN }) {
  if (!data.enough) {
    return (
      <Card title={title} sub={`${data.logged} of ${minN} needed`}>
        <ProgressBar value={data.logged} max={minN} tone="muted" label={`${data.logged} logged`} right={`${Math.max(0, minN - data.logged)} more`} />
        <div className="note" style={{ marginTop: 10 }}>
          Not enough data yet. Log {short} under “+ fundamental alignment, HR / HRV” in the entry prompt so nothing is claimed from a handful of readings.
        </div>
      </Card>
    );
  }
  const [c1, c2] = data.cuts, { rho, lo, hi, n } = data.corr;
  const label = r => r.key === 'low' ? `low (≤ ${fNum(c1, 0)} ${unit})` : r.key === 'middle' ? `middle (${fNum(c1, 0)}–${fNum(c2, 0)})` : `high (> ${fNum(c2, 0)} ${unit})`;
  const clear = isNum(lo) && (lo > 0 || hi < 0);
  return (
    <Card title={title} sub={`${n} decisions with a reading`}>
      <Tiles>
        <Tile l="Rank correlation with R" v={fNum(rho)} d={`95% range ${fNum(lo)} to ${fNum(hi)}`} />
        <Tile l="Reading" v={clear ? (rho < 0 ? 'higher → worse results' : 'higher → better results') : 'no clear link'} c={clear ? (rho < 0 ? 'neg' : 'pos') : 'muted'} />
      </Tiles>
      <div className="subhead">Expectancy by thirds of the reading</div>
      <PatternRows family={data.thirds} label={label} />
      <div className="implic">
        {clear ? <>The correlation's range excludes zero <Certain />. Correlation is not cause: stress, fatigue, or market conditions could drive both <Inference />.</>
          : <>The correlation's range includes zero, so these readings show no clear link with results <Certain />.</>}
      </div>
    </Card>
  );
}

// Does the confidence score given at entry predict results? Same reading as fundamentals: no size-up until it does.
function Confidence({ data, minN }) {
  if (!data.enough) {
    return (
      <Card title="Confidence score" sub={`${data.logged} of ${minN} needed`}>
        <ProgressBar value={data.logged} max={minN} tone="muted" label={`${data.logged} scored`} right={`${Math.max(0, minN - data.logged)} more`} />
        <div className="note" style={{ marginTop: 10 }}>
          Not enough data yet. Rate confidence (1–10) in the entry prompt; until {minN}+ decisions are scored, <b>don't size up on high confidence</b>.
        </div>
      </Card>
    );
  }
  const { rho, lo, hi, n } = data.corr;
  return (
    <Card title="Confidence score" sub={`${n} decisions scored`}>
      <Tiles>
        <Tile l="Rank correlation with R" v={fNum(rho)} d={`95% range ${fNum(lo)} to ${fNum(hi)}`} />
        <Tile l="Verdict" v={{ higher: 'higher confidence → better', lower: 'higher confidence → worse', unclear: 'no clear link' }[data.verdict]}
          c={data.verdict === 'higher' ? 'pos' : data.verdict === 'lower' ? 'neg' : 'muted'} />
      </Tiles>
      <div className="subhead">Expectancy by confidence</div>
      <PatternRows family={data.bands} label={r => CONF_BAND_LABEL[r.key]} />
      <div className="implic">
        {data.verdict === 'higher' && <>Higher-confidence trades earn more, and the correlation's whole 95% range is above zero <Certain />. Before sizing up, verify it holds in recent trades and the high band meets min sample <Inference />.</>}
        {data.verdict === 'lower' && <>Higher-confidence trades earn <b>less</b> <Certain />. Confidence may be outpacing setup quality; don't size up on it <Inference />.</>}
        {data.verdict === 'unclear' && <>The correlation's range includes zero, so confidence doesn't predict results yet <Certain />. Sizing up on high confidence isn't supported.</>}
      </div>
    </Card>
  );
}

export default function Optional({ m }) {
  const minN = m.settings.minSample;
  const o = useMemo(() => analyseOptional(m.decisions, { minN }), [m.decisions, minN]);
  const f = o.fundamental, cmp = f.alignedVsOtherTagged, all = f.alignedVsAllOthers;
  const fundReady = f.verdict !== 'insufficient';
  const readyCount = [o.confidence.enough, fundReady, o.hr.enough, o.hrv.enough].filter(Boolean).length;

  return (
    <>
      <PageHead
        title="Confidence, fundamentals, HR and HRV"
        right={<VerdictBadge cls={readyCount === 4 ? 'pos' : readyCount > 0 ? 'mid' : 'muted'} label={`${readyCount} of 4 ready`} tag="certain" />}
      >
        Tests whether pre-trade confidence, fundamental alignment, heart rate, or HRV predict real outcomes before letting any of them influence position size.
      </PageHead>

      <div className="stack">
        <div className="hero-kpis cols-4">
          <div className="kpi">
            <div className="l">Confidence</div>
            <div className={'v ' + (o.confidence.enough ? 'pos' : 'muted')}>{o.confidence.logged}</div>
            <ProgressBar value={o.confidence.logged} max={minN} tone={o.confidence.enough ? 'pos' : 'muted'} />
            <div className="d">{o.confidence.enough ? 'ready for test' : `of ${minN} scored`}</div>
          </div>
          <div className="kpi">
            <div className="l">Fundamentals</div>
            <div className={'v ' + (fundReady ? 'pos' : 'muted')}>{f.tagged}</div>
            <ProgressBar value={Math.min(cmp.nA, cmp.nB)} max={minN} tone={fundReady ? 'pos' : 'muted'} />
            <div className="d">{fundReady ? 'ready for test' : `${cmp.nA} aligned / ${cmp.nB} other (min ${minN})`}</div>
          </div>
          <div className="kpi">
            <div className="l">Heart rate</div>
            <div className={'v ' + (o.hr.enough ? 'pos' : 'muted')}>{o.hr.logged}</div>
            <ProgressBar value={o.hr.logged} max={minN} tone={o.hr.enough ? 'pos' : 'muted'} />
            <div className="d">{o.hr.enough ? 'ready for test' : `of ${minN} readings`}</div>
          </div>
          <div className="kpi">
            <div className="l">HRV</div>
            <div className={'v ' + (o.hrv.enough ? 'pos' : 'muted')}>{o.hrv.logged}</div>
            <ProgressBar value={o.hrv.logged} max={minN} tone={o.hrv.enough ? 'pos' : 'muted'} />
            <div className="d">{o.hrv.enough ? 'ready for test' : `of ${minN} readings`}</div>
          </div>
        </div>

        <Confidence data={o.confidence} minN={minN} />

        <Card title="Fundamental alignment" sub={`${f.tagged} of ${f.contextRich} context-rich decisions tagged`}>
          <Tiles>
            <Tile l="Aligned vs neutral + against" v={fR(cmp.diff)} c={f.verdict === 'higher' ? 'pos' : f.verdict === 'lower' ? 'neg' : ''} d={`95% range ${rangeR(cmp.lo, cmp.hi)} · n ${cmp.nA} vs ${cmp.nB}`} />
            <Tile l="Aligned vs everything else" v={fR(all.diff)} d={`95% range ${rangeR(all.lo, all.hi)} · n ${all.nA} vs ${all.nB}`} />
            <Tile l="Verdict" v={{ higher: 'Aligned earn more', lower: 'Aligned earn less', unclear: 'No difference shown', insufficient: 'Not enough data' }[f.verdict]}
              c={f.verdict === 'higher' ? 'pos' : f.verdict === 'lower' ? 'neg' : 'muted'} d={`needs ${minN}+ in both groups`} />
          </Tiles>
          <div className="subhead">Expectancy by alignment</div>
          <PatternRows family={f.groups} />
          <div className="implic">
            {f.verdict === 'insufficient' && <>Not enough tagged trades yet: {plural(cmp.nA, 'aligned decision')} and {plural(cmp.nB, 'neutral/against decision')} ({minN}+ each needed). Don't raise size on aligned trades until this clears zero.</>}
            {f.verdict === 'unclear' && <>The difference's 95% range includes zero, so aligned trades don't clearly earn more yet <Certain />.</>}
            {f.verdict === 'higher' && <>Aligned trades earn more, and the difference excludes zero <Certain />. Size should still come from aligned trades' own cautious Kelly <Inference />.</>}
            {f.verdict === 'lower' && <>Aligned trades earn less than the others <Certain />. Fundamentals don't support larger size on this sample.</>}
          </div>
        </Card>

        <div className="two">
          <Physio title="Heart rate (HR)" short="heart-rate" unit="bpm" data={o.hr} minN={minN} />
          <Physio title="Heart-rate variability (HRV)" short="HRV" unit="ms" data={o.hrv} minN={minN} />
        </div>
      </div>
    </>
  );
}
