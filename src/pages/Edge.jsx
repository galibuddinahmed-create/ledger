import React, { useMemo } from 'react';
import { summarize, slices, rolling, rollingSeries } from '../../shared/stats.js';
import { fR, fPct, fNum, fRange, cls, accountLabel, plural, isNum } from '../lib.js';
import { Tile, Tiles, Card, PageHead, Empty, Slices, ChartView, useColors, Certain, Inference } from '../components/ui.jsx';
import { equityConfig, distConfig, lineVsConfig } from '../components/charts.js';

const VERDICT = {
  confirmed: ['Edge confirmed', 'pos'],
  negative: ['Negative edge', 'neg'],
  unclear: ['Not yet distinguishable from zero', 'mid'],
  none: ['Not enough trades yet', 'muted'],
};

export default function Edge({ m }) {
  const c = useColors();
  const minN = m.settings.minSample;
  const s = useMemo(() => summarize(m.rs), [m.rs]);
  const ctx = useMemo(() => m.decisions.filter(d => d.context === 'complete'), [m.decisions]);
  const noCtx = m.decisions.length - ctx.length;
  const sl = useMemo(() => ({
    setup: slices(ctx, d => d.setup, d => d.r, { minN }),
    tf: slices(ctx, d => d.timeframe, d => d.r, { minN }),
    tag: slices(ctx, d => d.tag_ids, d => d.r, { minN }),
    pair: slices(m.decisions, d => d.symbol, d => d.r, { minN }),
    account: slices(m.decisions.flatMap(d => d.fills.map(f => ({ k: f.account_id, r: f.r_multiple }))), x => x.k, x => x.r, { minN }),
    market: slices(m.decisions, d => d.market, d => d.r, { minN }),
  }), [ctx, m.decisions, minN]);
  const roll = useMemo(() => rolling(m.rs), [m.rs]);
  const rollCfg = useMemo(() => {
    if (m.rs.length < 30) return null;
    const life = []; let acc = 0; m.rs.forEach((r, i) => { acc += r; life.push(acc / (i + 1)); });
    const series = [
      { label: 'Last 30', data: rollingSeries(m.rs, 30), borderColor: c.gold },
      ...(m.rs.length >= 50 ? [{ label: 'Last 50', data: rollingSeries(m.rs, 50), borderColor: c.pos, borderWidth: 1.5 }] : []),
      ...(m.rs.length >= 100 ? [{ label: 'Last 100', data: rollingSeries(m.rs, 100), borderColor: c.text, borderWidth: 1.5 }] : []),
      { label: 'Lifetime', data: life, borderColor: c.muted, borderDash: [5, 4], borderWidth: 1.5 },
    ];
    return lineVsConfig(series, c, { xTitle: 'Trade decisions', yTitle: 'Expectancy (R)' });
  }, [m.rs, c]);
  const eqCfg = useMemo(() => (m.rs.length ? equityConfig(m.rs, c, { times: m.decisions.map(d => d.open_time) }) : null), [m.rs, m.decisions, c]);
  const distCfg = useMemo(() => (m.rs.length ? distConfig(m.rs, c) : null), [m.rs, c]);

  if (m.rs.length < 2) return (<><PageHead title="Do I have an edge?" /><Card><Empty>The edge test needs closed trades with a stop loss (so R can be measured). <b>{m.rs.length}</b> so far.</Empty></Card></>);

  const [vt, vc] = VERDICT[s.verdict];
  const label = { setup: r => r.key, tf: r => r.key, tag: r => m.tagName(r.key), pair: r => r.key, account: r => accountLabel(m.acctById.get(r.key)), market: r => r.key };

  return (
    <>
      <PageHead title="Do I have an edge?">
        Expectancy with its uncertainty, net of costs. An edge is confirmed only when the whole 95% range sits above zero.
        Every slice shows how many trades it rests on; slices under {minN} trades are greyed out.
      </PageHead>
      <div className="stack">
        <Card title="Edge verdict" sub="bootstrap of your own R outcomes, 5,000 resamples">
          <Tiles big>
            <Tile l="Verdict" v={<span className={'verdict ' + vc}>{vt}</span>} />
            <Tile l="Expectancy" v={fR(s.exp)} c={cls(s.exp)} d={`95% range ${fRange(s.expLo, s.expHi)}`} />
            <Tile l="Win rate" v={fPct(s.winRate)} d={`95% range ${fPct(s.winLo, 0)}–${fPct(s.winHi, 0)}`} />
            <Tile l="Sample" v={plural(s.n, 'decision')} d={isFinite(s.needed) ? (s.more > 0 ? `~${s.needed} needed to confirm · ${s.more} more` : `~${s.needed} needed · reached`) : 'no positive average to confirm'} />
          </Tiles>
          <div className="implic">
            {s.verdict === 'confirmed' && <>The whole 95% range for expectancy is above zero, so the data supports a real positive edge <Certain /> at this confidence level. How big it is remains uncertain: plausibly anywhere from <b>{fR(s.expLo)}</b> to <b>{fR(s.expHi)}</b> per trade. Size from the low end, not the middle.</>}
            {s.verdict === 'unclear' && <>The 95% range for expectancy still includes zero, so these {s.n} decisions can't yet separate an edge from luck <Certain />. {isFinite(s.needed) ? <>At the current average and spread, about <b>{s.needed}</b> decisions are needed for the range to clear zero ({s.more} more) <Inference />.</> : null} Until then the journal sizes at the test size.</>}
            {s.verdict === 'negative' && <>The whole 95% range is below zero: on this sample the method loses money after costs <Certain />. Check the execution section before concluding the method itself is at fault <Inference />.</>}
          </div>
        </Card>

        <Card title="Edge ratios" sub="all decisions in the current filter, in R">
          <Tiles>
            <Tile l="Avg win" v={fR(s.avgWin)} c="pos" /><Tile l="Avg loss" v={fR(-s.avgLoss)} c="neg" />
            <Tile l="Payoff ratio" v={`${fNum(s.payoff)} : 1`} /><Tile l="Std dev of R" v={fNum(s.sd)} />
            <Tile l="SQN" v={fNum(s.sqn)} d={s.n > 100 ? `capped at 100 trades · full ${fNum(s.sqnFull)}` : `n = ${s.n}`} />
            <Tile l="Longest win streak" v={s.maxWin} /><Tile l="Longest loss streak" v={s.maxLoss} />
          </Tiles>
        </Card>

        <Card title="Rolling expectancy vs lifetime" sub="spotting edge decay">
          <Tiles>
            {roll.map(r => <Tile key={r.w} l={`Last ${r.w}`} v={r.available ? fR(r.exp) : '—'} c={r.available ? cls(r.exp) : ''} d={r.available ? `95% ${fRange(r.lo, r.hi)}` : `needs ${r.w} decisions`} />)}
            <Tile l="Lifetime" v={fR(s.exp)} c={cls(s.exp)} d={`95% ${fRange(s.expLo, s.expHi)}`} />
          </Tiles>
          {rollCfg ? <div style={{ marginTop: 14 }}><ChartView config={rollCfg} height={230} /></div> : null}
          <div className="implic">A recent window whose range sits entirely below the lifetime figure is a sign of edge decay worth investigating <Inference />. Overlapping ranges are normal variation.</div>
        </Card>

        <Card title="Expectancy by slice" sub={`bar = 95% range · tick = average · line = zero · min sample ${minN}`}>
          <div className="note" style={{ marginBottom: 12 }}>This confirms the method works the same everywhere. It is not a search for new patterns: with many slices, some will look different by chance alone.
            {noCtx > 0 && ` Setup, timeframe and confirmation slices use the ${ctx.length} decisions with context; ${noCtx} imported or incomplete decisions are left out of those.`}</div>
          <div className="two">
            <div><div className="subhead">By setup</div><Slices rows={sl.setup} minN={minN} label={label.setup} /></div>
            <div><div className="subhead">By entry timeframe</div><Slices rows={sl.tf} minN={minN} label={label.tf} /></div>
          </div>
          <div className="subhead">By confirmation tag (a decision counts under every tag it used)</div><Slices rows={sl.tag} minN={minN} label={label.tag} />
          <div className="subhead">By instrument</div><Slices rows={sl.pair} minN={minN} label={label.pair} />
          <div className="two">
            <div><div className="subhead">By account (fills)</div><Slices rows={sl.account} minN={minN} label={label.account} /></div>
            <div><div className="subhead">By market</div><Slices rows={sl.market} minN={minN} label={label.market} /></div>
          </div>
        </Card>

        <div className="grid2">
          <Card title="Equity curve" sub="cumulative R">{eqCfg && <ChartView config={eqCfg} height={280} />}</Card>
          <Card title="R-multiple distribution" sub="decisions per bucket">{distCfg && <ChartView config={distCfg} height={280} />}</Card>
        </div>
      </div>
    </>
  );
}
