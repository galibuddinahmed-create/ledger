import React from 'react';
import { fR, isNum } from '../lib.js';

// One row per slice: solid bar = 95% range, outline = adjusted range (Bonferroni across the family),
// tick = average, vertical line = zero. Verdicts only for slices with enough data.
const VERDICT = { positive: ['edge > 0', 'pos'], negative: ['edge < 0', 'neg'], unclear: ['not distinguishable from 0', 'muted'], insufficient: ['insufficient data', 'muted'] };
const REST = { better: ['better than the rest', 'pos'], worse: ['worse than the rest', 'neg'], same: ['same as the rest', 'muted'] };

export default function PatternRows({ family, label = r => r.label, empty = 'No data in this slice yet.' }) {
  const rows = family.rows;
  if (!rows.length) return <div className="note">{empty}</div>;
  const vals = rows.flatMap(r => [r.lo, r.hi, r.adjLo, r.adjHi, r.exp]).filter(isNum);
  const lim = Math.max(1, ...vals.map(Math.abs)) * 1.05;
  const x = v => ((Math.max(-lim, Math.min(lim, v)) + lim) / (2 * lim)) * 100;
  return (
    <div className="prows">
      <div className="prow head"><div>Slice (n)</div><div>95% range · <span className="adj-key" /> adjusted</div><div className="num">Expectancy</div><div>Verdict</div></div>
      {rows.map(r => {
        const col = !r.enough ? 'var(--muted)' : r.verdict === 'positive' ? 'var(--pos)' : r.verdict === 'negative' ? 'var(--neg)' : 'var(--gold)';
        return (
          <div key={String(r.key)} className={'prow' + (r.enough ? '' : ' insuff')}
            title={`${label(r)}: n=${r.n}, ${fR(r.exp)}; 95% ${fR(r.lo)} to ${fR(r.hi)}${isNum(r.adjLo) ? `; adjusted ${fR(r.adjLo)} to ${fR(r.adjHi)}` : ''}${isNum(r.diff) ? `; vs rest ${fR(r.diff)} (adjusted ${fR(r.dLo)} to ${fR(r.dHi)})` : ''}`}>
            <div className="k">{label(r)} <span>({r.n})</span></div>
            <div className="bar-bg">
              <div className="zero" style={{ left: x(0) + '%' }} />
              {isNum(r.adjLo) && <div className="adj" style={{ left: x(r.adjLo) + '%', width: Math.max(0.5, x(r.adjHi) - x(r.adjLo)) + '%', borderColor: col }} />}
              {isNum(r.lo) && <div className="bar" style={{ left: x(r.lo) + '%', width: Math.max(0.5, x(r.hi) - x(r.lo)) + '%', background: col }} />}
              {isNum(r.exp) && <div className="pt" style={{ left: `calc(${x(r.exp)}% - 1px)` }} />}
            </div>
            <div className={'num ' + (r.enough ? (r.exp > 0 ? 'pos' : 'neg') : '')}>{fR(r.exp)}</div>
            <div className="verdicts">
              <span className={VERDICT[r.verdict][1]}>{VERDICT[r.verdict][0]}</span>
              {r.vsRest && r.vsRest !== 'same' && <span className={'flag-chip ' + REST[r.vsRest][1]}>{REST[r.vsRest][0]}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function FamilySummary({ family, minN }) {
  const { tested, expectedChance, flagged } = family;
  if (!tested) return <div className="note">No slice has {minN}+ decisions yet, so nothing can be tested.</div>;
  return (
    <div className="note">
      {tested} slice{tested === 1 ? '' : 's'} with {minN}+ decisions tested. At plain 95% confidence about <b>{expectedChance.toFixed(1)}</b> of them would look different by chance alone,
      so verdicts use adjusted ranges. <b>{flagged}</b> slice{flagged === 1 ? '' : 's'} still differ{flagged === 1 ? 's' : ''} from the rest after adjustment.
    </div>
  );
}
