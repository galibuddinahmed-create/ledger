import React, { useMemo, useState } from 'react';
import { costSummary, sharedPairs, sameIdeas, byStopSize, bySymbol, costCurve } from '../../shared/costs.js';
import { fR, fPct, fMoney, fRange, fDate, cls, accountLabel, plural, isNum } from '../lib.js';
import { Card, PageHead, Empty, ChartView, useColors, axis, legend, Certain, Inference, VerdictBadge, DetailsCard } from '../components/ui.jsx';

// Trading costs (1.14.0): what each account pays to trade and how much of the gross result it takes. Money stays per
// account (sizes and currencies differ); R compares accounts like for like. Counted per fill.
const rc = v => fR(isNum(v) ? -v : v, 3);           // a cost per trade shown as what it takes away
const money = (v, ccy) => fMoney(v, ccy);
const pips = v => (isNum(v) ? v.toFixed(v < 2 ? 2 : 1) + ' pips' : '—');
const rAbs = v => fR(isNum(v) ? Math.abs(v) : v, 3).replace('+', '');   // a size in prose, without a sign
const SYMBOLS_SHOWN = 12;

export default function Costs({ m }) {
  const c = useColors();
  const minN = m.settings.minSample;
  const closed = m.closed;

  const accts = useMemo(() => m.accounts.map(a => ({ a, ts: closed.filter(t => t.account_id === a.id) }))
    .map(x => ({ ...x, s: costSummary(x.ts, { seed: 5 + x.a.id }) })).filter(x => x.s.n > 0), [closed, m.accounts]);
  const all = useMemo(() => costSummary(closed, { seed: 3 }), [closed]);
  const ccys = new Set(accts.map(x => x.a.currency || ''));
  const oneCcy = ccys.size === 1 ? [...ccys][0] : null;
  const cols = accts.length > 1 ? [...accts.map(x => ({ key: x.a.id, label: accountLabel(x.a), ccy: x.a.currency, s: x.s })), { key: 'all', label: 'All accounts', ccy: oneCcy, s: all, money: oneCcy != null }]
    : accts.map(x => ({ key: x.a.id, label: accountLabel(x.a), ccy: x.a.currency, s: x.s }));

  // same ideas on two accounts
  const pairs = useMemo(() => sharedPairs(closed), [closed]);
  const [pairKey, setPairKey] = useState(null);
  const pair = pairs.find(p => `${p.a}|${p.b}` === pairKey) || pairs[0];
  const [flip, setFlip] = useState(false);
  const [ia, ib] = pair ? (flip ? [pair.b, pair.a] : [pair.a, pair.b]) : [];
  const h = useMemo(() => (pair ? sameIdeas(closed, ia, ib) : null), [closed, ia, ib, pair]);
  const nameOf = id => accountLabel(m.acctById.get(id));

  // details for one account
  const [detailId, setDetailId] = useState(null);
  const detail = accts.find(x => x.a.id === detailId) || [...accts].sort((x, y) => y.s.n - x.s.n)[0];
  const stops = useMemo(() => (detail ? byStopSize(detail.ts) : []), [detail]);
  const syms = useMemo(() => (detail ? bySymbol(detail.ts) : []), [detail]);
  const [allSyms, setAllSyms] = useState(false);

  const stackCfg = useMemo(() => stackConfig(accts, c), [accts, c]);
  const bitesCfg = useMemo(() => bitesConfig(accts, c), [accts, c]);
  const curveCfg = useMemo(() => (detail ? grossNetConfig(costCurve(detail.ts), detail.a.currency, c) : null), [detail, c]);
  const nameA = nameOf(ia), nameB = nameOf(ib);
  const sameCfg = useMemo(() => (h?.n ? sameCurveConfig(h, nameA, nameB, c) : null), [h, nameA, nameB, c]);

  if (!accts.length) {
    return (
      <>
        <PageHead title="Trading costs" right={<VerdictBadge cls="muted" label="No closed fills" tag="certain" />} />
        <Card><Empty>Trading costs need closed trades. Commission, swap and fees come with every closed trade; the spread at entry comes from the EA.</Empty></Card>
      </>
    );
  }

  const allInR = (all.paidR || 0) + (all.spreadRN ? all.spreadR : 0) + (all.slipRN ? all.slipR : 0);
  const span = cols.length + 1;
  const row = (l, f, { help, k = '', moneyRow = false } = {}) => (
    <tr className={k}>
      <td title={help}>{l}</td>
      {cols.map(col => <td key={col.key} className="num">{moneyRow && col.money === false ? <span className="muted">mixed currencies</span> : f(col.s, col.ccy)}</td>)}
    </tr>
  );
  const sect = l => <tr className="sect"><td colSpan={span}>{l}</td></tr>;

  return (
    <>
      <PageHead
        title="Trading costs"
        right={<VerdictBadge cls={allInR > 0.15 ? 'neg' : 'mid'} label={`All-in ${rc(allInR)} / fill`} tag="certain" />}
      >
        Commission, swap, fees, spread, and slippage per fill, and what share of gross edge they take. Money stays per account; R compares accounts equally.
      </PageHead>

      <div className="stack">
        <div className="hero-kpis cols-4">
          <div className="kpi kpi-accent">
            <div className="l">All-in cost / trade</div>
            <div className="v neg">{rc(allInR)}</div>
            <div className="d">break-even hurdle before costs · n={all.nR || all.n}</div>
          </div>
          <div className="kpi">
            <div className="l">Paid costs / trade</div>
            <div className="v neg">{rc(all.paidR)}</div>
            <div className="d">
              commission, swap &amp; fees
              {all.spreadRN ? ` + spread ${rc(all.spreadR)}` : ''}
            </div>
          </div>
          <div className="kpi">
            <div className="l">Gross → Net expectancy</div>
            <div className={'v ' + cls(all.netR)}>{fR(all.netR, 3)}</div>
            <div className="d">from {fR(all.grossR, 3)} gross · 95% {fRange(all.netLo, all.netHi, v => fR(v, 2))}</div>
          </div>
          <div className="kpi">
            <div className="l">Share of gross taken</div>
            <div className={'v ' + (isNum(all.shareOfGross) ? (all.shareOfGross >= 100 ? 'neg' : all.shareOfGross >= 50 ? 'warn' : '') : 'muted')}>
              {isNum(all.shareOfGross) ? fPct(all.shareOfGross, 0) : '—'}
            </div>
            <div className="d">{isNum(all.shareOfGross) ? `winners paid ${fPct(all.shareOfWinners, 1)}` : 'gross was negative'}</div>
          </div>
        </div>

        <Card title="Accounts side by side" sub={`${plural(all.n, 'closed fill')}`}>
          <div className="scroll">
            <table className="costs">
              <thead><tr><th />{cols.map(col => <th key={col.key} className="num">{col.label}</th>)}</tr></thead>
              <tbody>
                {row('Closed fills', s => s.n)}
                {sect('Money, in each account’s currency')}
                {row('Gross P/L', (s, ccy) => <span className={cls(s.gross)}>{money(s.gross, ccy)}</span>, { moneyRow: true, help: 'What the trades made after the spread and slippage, before commission, swap and fees' })}
                {row('Commission', (s, ccy) => money(-s.commission, ccy), { moneyRow: true })}
                {row('Swap', (s, ccy) => money(-s.swap, ccy), { moneyRow: true, help: 'Overnight financing: positive when the broker paid you' })}
                {row('Fees', (s, ccy) => money(-s.fee, ccy), { moneyRow: true })}
                {row('Paid costs', (s, ccy) => <b className="neg">{money(-s.paid, ccy)}</b>, { moneyRow: true, k: 'strong', help: 'Commission + swap + fees' })}
                {row('Net P/L', (s, ccy) => <b className={cls(s.net)}>{money(s.net, ccy)}</b>, { moneyRow: true, k: 'strong' })}
                {row('Spread paid (estimate)', (s, ccy) => <span className="muted">{s.spreadN ? money(-s.spread, ccy) : '—'}</span>, { moneyRow: true, help: 'The spread when each trade opened, paid once per round trip. Already inside gross P/L, so not an extra charge' })}
                {sect('How much of the gross they take')}
                {row('Paid costs ÷ gross profit', s => (isNum(s.shareOfGross) ? <b className={s.shareOfGross >= 100 ? 'neg' : s.shareOfGross >= 50 ? 'warn' : ''}>{fPct(s.shareOfGross, 0)}</b> : <span className="muted">gross was a loss</span>), { help: 'Share of the gross profit that commission, swap and fees took' })}
                {row('Paid costs ÷ winners’ gross', s => fPct(s.shareOfWinners, 1), { help: 'Of every 100 your winning trades made before costs, how much went on commission, swap and fees' })}
                {sect('Per trade, in R (comparable across accounts)')}
                {row('Gross expectancy', s => <><span className={cls(s.grossR)}>{fR(s.grossR, 3)}</span> <span className="muted">{fRange(s.grossLo, s.grossHi, v => fR(v, 2))}</span></>, { help: 'Average R before commission, swap and fees, with its 95% range' })}
                {row('Commission, swap and fees', s => <span className="neg">{rc(s.paidR)}</span>)}
                {row('Net expectancy', s => <><b className={cls(s.netR)}>{fR(s.netR, 3)}</b> <span className="muted">{fRange(s.netLo, s.netHi, v => fR(v, 2))}</span></>, { k: 'strong' })}
                {row('Spread at entry (estimate)', s => <span className="muted">{s.spreadRN ? rc(s.spreadR) : '—'}</span>, { help: 'Inside gross P/L already' })}
                {row('Entry slippage', s => <span className="muted">{s.slipRN ? rc(s.slipR) : '—'}</span>, { help: 'Fill against the requested price; inside gross P/L already' })}
                {row('All-in cost per trade', s => <b className="neg">{rc(s.paidR + (s.spreadRN ? s.spreadR : 0) + (s.slipRN ? s.slipR : 0))}</b>, { k: 'strong', help: 'Paid costs + spread + slippage: what a trade has to make before costs just to break even' })}
                {sect('Rates')}
                {row('Commission per FX lot', (s, ccy) => (isNum(s.fxCommPerLot) ? money(s.fxCommPerLot, ccy).replace('+', '') : '—'), { help: 'Round trip (in and out) per standard lot, FX only' })}
                {row('Average spread at entry', s => pips(s.spreadPips), { help: 'FX and metals' })}
                {row('Median stop', s => pips(s.stopPips), { help: 'FX and metals: the shorter the stop, the bigger the same costs are in R' })}
              </tbody>
            </table>
          </div>
          <div className="implic">{accts.map(x => <Headline key={x.a.id} a={x.a} s={x.s} />)}</div>
        </Card>

        <div className="two">
          <Card title="All-in cost per trade" sub="R per fill · spread and slippage estimated">{stackCfg ? <ChartView config={stackCfg} height={Math.max(150, 70 + accts.length * 52)} /> : <Empty>—</Empty>}</Card>
          <Card title="Expectancy before and after costs" sub="R per fill">{bitesCfg ? <ChartView config={bitesCfg} height={Math.max(150, 70 + accts.length * 52)} /> : <Empty>—</Empty>}</Card>
        </div>

        <Card title="Same ideas on two accounts" sub="like for like: the very same trades on each account">
          {!h?.n ? <Empty>No idea has closed on two accounts in the current filter. When one idea is placed on two accounts, for example copied from one to the other, this compares what each account made on exactly the same trades.</Empty> : (
            <div className="two">
              <div>
                <div className="controls" style={{ marginBottom: 12, alignItems: 'center' }}>
                  {pairs.length > 1 ? (
                    <select className="input" style={{ width: 'auto' }} value={`${pair.a}|${pair.b}`} onChange={e => { setPairKey(e.target.value); setFlip(false); }}>
                      {pairs.map(p => <option key={`${p.a}|${p.b}`} value={`${p.a}|${p.b}`}>{nameOf(p.a)} and {nameOf(p.b)} · {p.n}</option>)}
                    </select>
                  ) : null}
                  <span><Dot c="var(--gold)" />{nameOf(ia)} <span className="muted">vs</span> <Dot c="var(--blue)" />{nameOf(ib)}</span>
                  <button className="link" onClick={() => setFlip(f => !f)} title="Swap the two accounts">⇄ swap</button>
                  <span className="note">{plural(h.n, 'idea')}{h.n < minN ? ` · below ${minN}` : ''}</span>
                </div>
                <table className="h2h">
                  <thead><tr><th>Per idea</th><th className="num"><Dot c="var(--gold)" />{nameOf(ia)}</th><th className="num"><Dot c="var(--blue)" />{nameOf(ib)}</th><th className="num">Difference</th></tr></thead>
                  <tbody>
                    <H l="Before costs (estimate)" a={fR(h.A.before, 3)} b={fR(h.B.before, 3)} d={h.parts.before} help="Gross + spread + slippage: the result before any cost" />
                    <H l="Spread at entry (estimate)" a={rc(h.A.spread)} b={rc(h.B.spread)} d={h.parts.spread} />
                    <H l="Entry slippage" a={rc(h.A.slip)} b={rc(h.B.slip)} d={h.parts.slip} />
                    <H l="Commission, swap and fees" a={rc(h.A.paid)} b={rc(h.B.paid)} d={h.parts.paid} />
                    <tr className="strong"><td>Net R</td><td className={'num ' + cls(h.A.net)}>{fR(h.A.net, 3)}</td><td className={'num ' + cls(h.B.net)}>{fR(h.B.net, 3)}</td>
                      <td className={'num ' + cls(h.diff)}><b>{fR(h.diff, 3)}</b></td></tr>
                  </tbody>
                </table>
                <div className="note" style={{ marginTop: 8 }}>Difference = {nameOf(ia)} − {nameOf(ib)}: what each line adds to the gap in net R. 95% range {fRange(h.lo, h.hi, v => fR(v, 3))}.</div>
                <div className="implic"><SameVerdict h={h} a={nameOf(ia)} b={nameOf(ib)} minN={minN} /></div>
              </div>
              <div>
                <div className="subhead">Net R on the shared ideas, idea by idea</div>
                <ChartView config={sameCfg} height={300} />
              </div>
            </div>
          )}
        </Card>

        <Card title="Details for one account">
          <div className="controls" style={{ marginBottom: 12, alignItems: 'center' }}>
            {accts.length > 1 && <div className="seg">{accts.map(x => <button key={x.a.id} className={x.a.id === detail.a.id ? 'on' : ''} onClick={() => setDetailId(x.a.id)}>{accountLabel(x.a)}</button>)}</div>}
            <span className="note">{plural(detail.s.n, 'closed fill')} · {detail.a.currency || ''}</span>
          </div>
          <div className="two">
            <div>
              <div className="subhead">Gross vs net, trade by trade · gap = paid costs</div>
              {curveCfg ? <ChartView config={curveCfg} height={280} /> : <Empty>—</Empty>}
            </div>
            <div>
              <div className="subhead">Costs by stop size · FX and metals, per trade</div>
              <div className="scroll">
                <table className="h2h">
                  <thead><tr><th>Stop</th><th className="num">Fills</th><th className="num">Paid</th><th className="num">Spread</th><th className="num">Slippage</th><th className="num">All-in</th></tr></thead>
                  <tbody>{stops.map(b => (
                    <tr key={b.key} className={b.n ? '' : 'muted'} title={b.n ? `median stop ${pips(b.stopPips)}` : undefined}>
                      <td>{b.label}</td><td className="num">{b.n || '—'}</td>
                      {b.n ? <>
                        <td className="num">{rc(b.paidR)}</td><td className="num muted">{rc(b.spreadR)}</td><td className="num muted">{rc(b.slipR)}</td>
                        <td className="num neg">{rc(b.paidR + (isNum(b.spreadR) ? b.spreadR : 0) + (isNum(b.slipR) ? b.slipR : 0))}</td>
                      </> : <td colSpan={4} />}
                    </tr>))}</tbody>
                </table>
              </div>
              <div className="note" style={{ marginTop: 8 }}>Commission per lot is fixed, so tighter stops pay a bigger share of 1R.</div>
            </div>
          </div>
          <div className="subhead">By instrument · most paid first</div>
          <div className="scroll">
            <table className="h2h">
              <thead><tr><th>Instrument</th><th>Market</th><th className="num">Fills</th><th className="num">Lots</th><th className="num">Gross P/L</th><th className="num">Paid costs</th>
                <th className="num">Comm / lot</th><th className="num">Avg spread</th><th className="num">Paid / trade</th><th className="num">Spread / trade</th></tr></thead>
              <tbody>{(allSyms ? syms : syms.slice(0, SYMBOLS_SHOWN)).map(x => (
                <tr key={x.key}>
                  <td>{x.symbol}</td><td className="muted">{x.market}</td><td className="num">{x.n}</td><td className="num">{x.lots.toFixed(2)}</td>
                  <td className={'num ' + cls(x.gross)}>{money(x.gross, detail.a.currency)}</td><td className="num neg">{money(-x.paid, detail.a.currency)}</td>
                  <td className="num">{isNum(x.commPerLot) ? money(x.commPerLot, detail.a.currency).replace('+', '') : '—'}</td><td className="num">{pips(x.spreadPips)}</td>
                  <td className="num">{rc(x.paidR)}</td><td className="num muted">{rc(x.spreadR)}</td>
                </tr>))}</tbody>
            </table>
          </div>
          {syms.length > SYMBOLS_SHOWN && <button className="link" style={{ marginTop: 6 }} onClick={() => setAllSyms(v => !v)}>{allSyms ? 'show fewer' : `show all ${syms.length}`}</button>}
        </Card>

        <DetailsCard
          title="What this says"
          preview={`Paid ${rc(all.paidR)}/fill · spread + stop-size breakdown`}
        >
          <Explain accts={accts} h={h} nameOf={nameOf} ia={ia} ib={ib} detail={detail} stops={stops} minN={minN} />
        </DetailsCard>
      </div>
    </>
  );
}

const Dot = ({ c }) => <span className="key-dot" style={{ background: c }} />;
const H = ({ l, a, b, d, help }) => <tr><td className="muted" title={help}>{l}</td><td className="num">{a}</td><td className="num">{b}</td><td className={'num ' + cls(Math.abs(d) < 0.0005 ? 0 : d)}>{fR(d, 3)}</td></tr>;

// One sentence per account: what the paid costs did to the gross result, in its own money.
function Headline({ a, s }) {
  const ccy = a.currency, name = <b>{accountLabel(a)}</b>;
  const sign = !ccy || ccy === 'USD' ? '$' : ccy + ' ';
  const winners = isNum(s.shareOfWinners) ? <> That is {sign}{s.shareOfWinners.toFixed(2)} of every {sign}100 the winning trades made.</> : null;
  if (s.gross > 0) {
    const turned = s.net < 0;
    return <p>{name}: commission, swap and fees of <b>{money(s.paid, ccy).replace('+', '')}</b> took <b>{fPct(s.shareOfGross, 0)}</b> of the {money(s.gross, ccy).replace('+', '')} gross profit,
      {turned ? <> turning it into a net loss of <b className="neg">{money(s.net, ccy)}</b>.</> : <> leaving <b>{money(s.net, ccy)}</b> net.</>}{winners} <Certain /></p>;
  }
  return <p>{name}: the gross result was already <span className="neg">{money(s.gross, ccy)}</span>; commission, swap and fees of <b>{money(s.paid, ccy).replace('+', '')}</b> made it <b className="neg">{money(s.net, ccy)}</b> net.{winners} <Certain /></p>;
}

function SameVerdict({ h, a, b, minN }) {
  const sign = h.diff >= 0 ? 1 : -1, better = sign > 0 ? a : b, worse = sign > 0 ? b : a;
  const [lo, hi] = sign > 0 ? [h.lo, h.hi] : [-h.hi, -h.lo];
  const sure = lo > 0;
  const p = h.parts, rest = p.before * sign;
  const parts = [['the spread', p.spread], ['entry slippage', p.slip], ['commission, swap and fees', p.paid]]
    .map(([l, v]) => [l, v * sign]).filter(([, v]) => Math.abs(v) >= 0.005).sort((x, y) => y[1] - x[1]);
  return (
    <>
      On the {plural(h.n, 'idea')} both accounts took, <b>{better}</b> made <b>{rAbs(h.diff)}</b> more per idea than {worse} (95% range {fRange(lo, hi, v => fR(v, 3))}).{' '}
      {h.n < minN ? <>Below the minimum sample of {minN}, so treat it as a lead <Inference />. </> : sure ? <Certain /> : <>The range includes zero, so this sample can't tell them apart yet <Certain />. </>}{' '}
      {parts.length ? <>Of that gap, {parts.map(([l, v], i) => <React.Fragment key={l}>{i ? (i === parts.length - 1 ? ' and ' : ', ') : ''}{l} {v >= 0 ? 'explains' : 'works the other way by'} <b>{rAbs(v)}</b></React.Fragment>)}</> : <>Costs explain almost none of the gap</>}
      ; {Math.abs(rest) < 0.005 ? 'nothing else differs much' : <>the {rest >= 0 ? 'remaining' : 'opposite'} {rAbs(rest)} comes from exits, copy timing and each broker's prices</>} <Inference />.
    </>
  );
}

function Explain({ accts, h, nameOf, ia, ib, detail, stops, minN }) {
  const items = [];
  const byCost = [...accts].filter(x => x.s.nR).sort((x, y) => x.s.paidR - y.s.paidR);
  if (byCost.length) {
    items.push(<><b>Paid costs per trade.</b> {byCost.map((x, i) => <React.Fragment key={x.a.id}>{i ? (i === byCost.length - 1 ? ' and ' : ', ') : ''}{accountLabel(x.a)} pays {rAbs(x.s.paidR)}</React.Fragment>)} per trade in commission, swap and fees <Certain />.
      A trade has to make that much before costs just to break even <Inference />.</>);
  }
  const withSpread = accts.filter(x => x.s.spreadRN);
  if (withSpread.length) {
    const top = [...withSpread].sort((x, y) => y.s.spreadR - x.s.spreadR)[0];
    items.push(<><b>The spread.</b> On top of that, the spread at entry costs about {withSpread.map((x, i) => <React.Fragment key={x.a.id}>{i ? (i === withSpread.length - 1 ? ' and ' : ', ') : ''}{rAbs(x.s.spreadR)} on {accountLabel(x.a)}{isNum(x.s.spreadPips) ? ` (${pips(x.s.spreadPips)})` : ''}</React.Fragment>)} per trade.
      It is already inside gross P/L <Inference />.{top.s.spreadR > top.s.paidR ? <> On {accountLabel(top.a)} the spread costs more than commission, swap and fees together <Inference />.</> : null}</>);
  }
  if (h?.n) {
    items.push(<><b>Like for like.</b> Same entries, stops, and exits between {nameOf(ia)} and {nameOf(ib)}: {h.n < minN ? <>with {plural(h.n, 'shared idea')} (minimum {minN}) treat as a lead <Inference />.</> : <>covers {plural(h.n, 'shared idea')} <Certain />.</>}</>);
  }
  const used = stops.filter(b => b.n);
  if (used.length >= 2) {
    const first = used[0], last = used[used.length - 1];
    items.push(<><b>Stop size.</b> On {accountLabel(detail.a)}, stops {first.label} paid {rAbs(first.paidR)} each ({plural(first.n, 'fill')}); stops {last.label} paid {rAbs(last.paidR)} ({plural(last.n, 'fill')}) <Certain />. Shorter stops pay more of 1R <Inference />.</>);
  }
  items.push(<><b>What counts.</b> Every R in Ledger is already net of commission, swap and fees, and gross P/L is after spread.</>);
  return <ul className="explain">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

// ---------- charts ----------
const short = s => (s.length > 14 ? s.slice(0, 13) + '…' : s);

function stackConfig(accts, c) {
  const xs = accts.filter(x => x.s.nR);
  if (!xs.length) return null;
  const ds = (label, f, color) => ({ label, data: xs.map(x => +Math.max(0, f(x.s) || 0).toFixed(4)), backgroundColor: color, borderRadius: 3, maxBarThickness: 30 });
  return {
    type: 'bar',
    data: { labels: xs.map(x => short(accountLabel(x.a))), datasets: [
      ds('Commission, swap, fees', s => s.paidR, c.gold), ds('Spread (est.)', s => s.spreadR, c.blue), ds('Slippage', s => s.slipR, c.muted)] },
    options: { indexAxis: 'y', plugins: { legend: legend(c), tooltip: { callbacks: { label: k => `${k.dataset.label}: ${k.parsed.x.toFixed(3)}R per trade` } } },
      scales: { x: axis(c, { stacked: true, min: 0, title: 'R per trade' }), y: axis(c, { stacked: true, grid: { display: false } }) } },
  };
}

function bitesConfig(accts, c) {
  const xs = accts.filter(x => x.s.nR);
  if (!xs.length) return null;
  const v = f => xs.map(x => +(f(x.s) || 0).toFixed(4));
  const ds = (label, data, color) => ({ label, data, backgroundColor: color, borderRadius: 3, maxBarThickness: 18 });
  return {
    type: 'bar',
    data: { labels: xs.map(x => short(accountLabel(x.a))), datasets: [
      ds('Before costs (est.)', v(s => s.grossR + (s.spreadRN ? s.spreadR : 0) + (s.slipRN ? s.slipR : 0)), c.muted),
      ds('After spread (gross)', v(s => s.grossR), c.blue),
      ds('After all costs (net)', v(s => s.netR), c.gold)] },
    options: { indexAxis: 'y', plugins: { legend: legend(c), tooltip: { callbacks: { label: k => `${k.dataset.label}: ${fR(k.parsed.x, 3)} per trade` } } },
      scales: { x: axis(c, { title: 'Expectancy, R per trade' }), y: axis(c, { grid: { display: false } }) } },
  };
}

function grossNetConfig(pts, ccy, c) {
  if (!pts.length) return null;
  const line = (label, k, color, fill) => ({ label, data: pts.map(p => +p[k].toFixed(2)), borderColor: color, backgroundColor: color + '22', fill, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.15 });
  return {
    type: 'line',
    data: { labels: pts.map(p => fDate(p.time)), datasets: [line('Gross P/L', 'gross', c.blue, false), line('Net P/L', 'net', c.gold, '-1')] },
    options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { label: k => `${k.dataset.label}: ${fMoney(k.parsed.y, ccy)}`, afterBody: items => `Paid costs so far: ${fMoney(-pts[items[0].dataIndex].paid, ccy)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false } }), y: axis(c, { title: `Cumulative (${ccy || ''})` }) } },
  };
}

function sameCurveConfig(h, a, b, c) {
  let ra = 0, rb = 0;
  const A = [], B = [];
  for (const i of h.ideas) { ra += i.A.net; rb += i.B.net; A.push(+ra.toFixed(3)); B.push(+rb.toFixed(3)); }
  const line = (label, data, color) => ({ label, data, borderColor: color, backgroundColor: color, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.15 });
  return {
    type: 'line',
    data: { labels: h.ideas.map((_, i) => i + 1), datasets: [line(a, A, c.gold), line(b, B, c.blue)] },
    options: { interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { title: items => { const i = h.ideas[items[0].dataIndex]; return `${i.symbol} · ${fDate(i.open_time)}`; }, label: k => `${k.dataset.label}: ${fR(k.parsed.y)}` } } },
      scales: { x: axis(c, { ticks: { maxTicksLimit: 8 }, grid: { display: false }, title: 'Shared ideas, oldest first' }), y: axis(c, { title: 'Cumulative net R' }) } },
  };
}
