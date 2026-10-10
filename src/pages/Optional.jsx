import React, { useMemo } from 'react';
import { analyseOptional } from '../../shared/patterns.js';
import { fR, fNum, isNum, plural } from '../lib.js';
import { Card, PageHead, Tile, Tiles, Inference, Certain } from '../components/ui.jsx';
import PatternRows from '../components/PatternRows.jsx';

const rangeR = (lo, hi) => (isNum(lo) && isNum(hi) ? `${fR(lo)} to ${fR(hi)}` : '—');

function Physio({ title, short, unit, data, minN }) {
  if (!data.enough) {
    return (
      <Card title={title} sub={`${data.logged} decision${data.logged === 1 ? '' : 's'} logged`}>
        <div className="note">Not enough data: {data.logged} of the {minN} decisions needed have a {short} reading. Log it under “+ fundamental alignment, HR / HRV” in the entry prompt.
          The analysis appears once enough trades carry it, so nothing is claimed from a handful of readings.</div>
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
        {clear ? <>The correlation's range excludes zero <Certain />. A link is not a cause: stress, fatigue or market conditions could drive both <Inference />.</>
          : <>The correlation's range includes zero, so these readings show no clear link with results <Certain />.</>}
      </div>
    </Card>
  );
}

export default function Optional({ m }) {
  const minN = m.settings.minSample;
  const o = useMemo(() => analyseOptional(m.decisions, { minN }), [m.decisions, minN]);
  const f = o.fundamental, cmp = f.alignedVsOtherTagged, all = f.alignedVsAllOthers;

  return (
    <>
      <PageHead title="Fundamentals, HR and HRV">
        Optional analyses. Fundamental alignment shows whether aligned trades really earn more before any bet size is raised on that basis.
        Heart-rate and HRV analyses appear only once enough trades carry a reading.
      </PageHead>
      <div className="stack">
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
            {f.verdict === 'insufficient' && <>Not enough tagged trades yet: {plural(cmp.nA, 'aligned decision')} and {plural(cmp.nB, 'neutral or against decision')} ({minN}+ each needed). Keep tagging fundamental alignment in the entry prompt; <b>don't raise size on aligned trades</b> until this shows a difference.</>}
            {f.verdict === 'unclear' && <>The difference's 95% range includes zero, so the data doesn't show that aligned trades earn more <Certain />. Raising bet size on them isn't supported yet.</>}
            {f.verdict === 'higher' && <>Aligned trades earn more, and the whole 95% range of the difference is above zero <Certain />. Before sizing them up, check it holds in the most recent trades and across accounts; a larger size should still come from the aligned trades' own cautious Kelly, not the average <Inference />.</>}
            {f.verdict === 'lower' && <>Aligned trades earn less than the others <Certain />. Fundamentals don't support a larger size on this sample.</>}
          </div>
        </Card>
        <Physio title="Heart rate (HR)" short="heart-rate" unit="bpm" data={o.hr} minN={minN} />
        <Physio title="Heart-rate variability (HRV)" short="HRV" unit="ms" data={o.hrv} minN={minN} />
      </div>
    </>
  );
}
