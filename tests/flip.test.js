// Account flipping (1.19): balance bands with their own risk, planned risk per band, the tracker, the odds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normaliseBands, flipProblem, bandAt, flipProgress, flipOdds, flipPlanNow, bandRisk } from '../shared/flip.js';
import { applyAccountRisk, ideasByAccount } from '../shared/decisions.js';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { loadJournal } from '../shared/journal-read.js';
import { runTool } from '../shared/journal-tools.js';

const BANDS = [{ from: 0, risk_money: 100 }, { from: 2000, risk_pct: 4 }, { from: 10000, risk_pct: 2 }];
const PLAN = { account_id: 1, from_time: Date.UTC(2026, 10, 1), start_balance: 1000, target: 20000, bands: BANDS };

test('bands: in order, the first from 0, invalid ones dropped, a level given twice keeps the later one', () => {
  assert.deepEqual(normaliseBands([{ from: 10000, risk_pct: 2 }, { from: 500, risk_money: 100 }, { from: 2000, risk_pct: 4 }]),
    [{ from: 0, risk_money: 100 }, { from: 2000, risk_pct: 4 }, { from: 10000, risk_pct: 2 }], 'sorted, and the lowest band starts at 0');
  assert.deepEqual(normaliseBands([{ from: 0, risk_money: 100 }, { from: 2000, risk_pct: 25 }, { from: 3000, risk_pct: 3, risk_money: 50 }, { from: 4000 }]),
    [{ from: 0, risk_money: 100 }], 'over 20%, both kinds at once, or no risk: dropped');
  assert.deepEqual(normaliseBands([{ from: 0, risk_money: 100 }, { from: 2000, risk_pct: 4 }, { from: 2000, risk_pct: 3 }]).at(-1), { from: 2000, risk_pct: 3 });
  assert.equal(flipProblem({ bands: BANDS, target: 20000, start_balance: 1000 }), null);
  assert.match(flipProblem({ bands: [{ from: 0, risk_money: 100 }, { from: 0, risk_pct: 4 }], target: 2e4, start_balance: 1e3 }), /must start above/);
  assert.match(flipProblem({ bands: BANDS, target: 900, start_balance: 1000 }), /target must be above/);
  assert.match(flipProblem({ bands: [{ from: 0, risk_pct: 30 }], target: 2e4, start_balance: 1e3 }), /between 0 and 20/);
  assert.match(flipProblem({ bands: [], target: 2e4, start_balance: 1e3 }), /at least one band/);
  assert.equal(bandRisk(BANDS[0]), '$100');
  assert.equal(bandRisk(BANDS[1]), '4%');
});

test('the band follows the balance, both ways, at the edges of each band', () => {
  assert.deepEqual([1999.99, 2000, 9999, 10000, 50].map(b => bandAt(PLAN, b).index), [0, 1, 1, 2, 0]);
  const low = bandAt(PLAN, 1500), mid = bandAt(PLAN, 2500), top = bandAt(PLAN, 15000);
  assert.deepEqual([low.money, low.pct.toFixed(2), low.to], [100, '6.67', 2000], 'a fixed $100 is 6.67% of $1,500');
  assert.deepEqual([mid.money, mid.pct, mid.from, mid.to], [100, 4, 2000, 10000], '4% of $2,500');
  assert.deepEqual([top.money, top.to, top.of], [300, null, 3], 'the last band has no next level');
  assert.equal(bandAt(PLAN, NaN), null);
  assert.equal(bandAt({ bands: [] }, 1000), null);
});

test('planned risk: each trade gets the band its balance at entry falls in, a drawdown included', () => {
  const t = (id, bal, h = id) => ({ id, account_id: 1, open_time: PLAN.from_time + h * 3600000, balance_at_entry: bal, planned_risk_pct: 0.5, decision_id: id });
  const trades = applyAccountRisk([t(1, 1500), t(2, 2500), t(3, 1900), t(4, null), { ...t(5, 1500), open_time: PLAN.from_time - 1 }], [PLAN]);
  assert.deepEqual([trades[0].planned_risk_money, trades[0].planned_risk_band], [100, { index: 0, of: 3, from: 0 }], '$100 at $1,500');
  assert.equal(trades[0].planned_risk_pct.toFixed(3), '6.667', 'checked as a % of that balance');
  assert.deepEqual([trades[1].planned_risk_money, trades[1].planned_risk_pct, trades[1].planned_risk_band.index], [null, 4, 1], '4% at $2,500');
  assert.deepEqual([trades[2].planned_risk_money, trades[2].planned_risk_band.index], [100, 0], 'back to $100 after falling to $1,900');
  assert.deepEqual([trades[3].planned_risk_pct, trades[3].planned_risk_band, trades[3].planned_risk_source], [null, null, 'account'], 'no balance at entry: no plan, not flagged');
  assert.deepEqual([trades[4].planned_risk_source, trades[4].planned_risk_pct], ['recommended', 0.5], 'before the plan starts: the recommendation');
  assert.equal(ideasByAccount([trades[1]])[0].planned_risk_band.index, 1, 'carried to the idea for the entry prompt');
  assert.equal(flipPlanNow([PLAN, { account_id: 1, from_time: PLAN.from_time + 1e9, risk_pct: 1 }], 1, PLAN.from_time + 2e9), null, 'a later plain plan ends the flip');
  assert.equal(flipPlanNow([PLAN], 1, PLAN.from_time + 5).target, 20000);
});

test('the journal keeps a flip plan, and a journal from 1.18 gets the columns with its plans kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-flip-'));
  const s = new Store(dir);
  s.setAccountRisk({ account_id: 1, from_time: 100, risk_pct: 0.5 });
  s.close();
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));   // undo 1.19's columns, as a 1.18 journal has none
  db.exec("ALTER TABLE account_risk DROP COLUMN bands; ALTER TABLE account_risk DROP COLUMN target; ALTER TABLE account_risk DROP COLUMN start_balance; UPDATE meta SET value='9' WHERE key='schema';");
  db.close();
  const again = new Store(dir);
  assert.equal(again.get("SELECT value FROM meta WHERE key='schema'").value, '10');
  assert.deepEqual(again.listAccountRisk().map(r => [r.risk_pct, r.bands]), [[0.5, null]], 'the old plan is kept');
  again.setAccountRisk({ account_id: 1, from_time: 200, risk_pct: 9, bands: [{ from: 2000, risk_pct: 4 }, { from: 0, risk_money: 100 }], target: 20000, start_balance: 1000 });
  const flip = again.listAccountRisk().find(r => r.from_time === 200);
  assert.deepEqual([flip.risk_pct, flip.target, flip.start_balance, flip.bands], [null, 20000, 1000, [{ from: 0, risk_money: 100 }, { from: 2000, risk_pct: 4 }]], 'bands sorted and stored; a % given alongside is cleared');
  again.setAccountRisk({ account_id: 1, from_time: 200, risk_money: 50 });
  const plain = again.listAccountRisk().find(r => r.from_time === 200);
  assert.deepEqual([plain.risk_money, plain.bands, plain.target], [50, null, null], 'the same day as a plain plan clears the flip');
  again.close();
});

test('the tracker: start to target, the band now, the next switch and the way back down, results since the start', () => {
  const tr = (id, h, pnl, risk) => ({ id, decision_id: id, account_id: 1, status: 'closed', open_time: PLAN.from_time + h * 3600000, close_time: PLAN.from_time + (h + 1) * 3600000, net_pnl: pnl, risk_total: risk });
  const trades = [tr(1, 1, 200, 100), tr(2, 2, -100, 100), tr(3, 3, 1300, 100), { ...tr(4, -50, 999, 100) }];
  const p = flipProgress({ plan: PLAN, balance: 2450, trades });
  assert.deepEqual(p.path.map(x => x.balance), [1000, 1200, 1100, 2400], 'from the start balance, closed trades since the plan\'s day only');
  assert.deepEqual([p.now, p.pathEnd, p.band.index, p.next.level, p.next.toGo, p.below.level], [2450, 2400, 1, 10000, 7550, 2000]);
  assert.equal(p.below.band.index, 0, 'below $2,000 the $100 band applies again');
  assert.deepEqual([p.decisions, p.netPnl, p.netR, p.wins], [3, 1400, 14, 2]);
  assert.equal(p.multiple.toFixed(2), '2.45');
  assert.equal(p.targetMultiple, 20);
  assert.equal(p.progress.toFixed(4), ((2450 - 1000) / 19000).toFixed(4));
  assert.equal(flipProgress({ plan: PLAN, balance: null, trades }).now, 2400, 'without a balance from the bridge: the path\'s end');
  assert.equal(flipProgress({ plan: { ...PLAN }, balance: 25000, trades: [] }).reached, true);
});

test('the odds: repeatable, a better edge reaches the target more often, fixed amounts can run out and a % can\'t', () => {
  const edge = (wins, n = 100) => Array.from({ length: n }, (_, i) => (i % 10 < wins ? 2 : -1));
  const good = flipOdds(edge(5), { balance: 1000, plan: PLAN, perWeek: 10, horizonWeeks: 52, edges: 60, paths: 20 });
  const again = flipOdds(edge(5), { balance: 1000, plan: PLAN, perWeek: 10, horizonWeeks: 52, edges: 60, paths: 20 });
  assert.deepEqual(good, again, 'seeded: the same answer twice');
  const poor = flipOdds(edge(3), { balance: 1000, plan: PLAN, perWeek: 10, horizonWeeks: 52, edges: 60, paths: 20 });
  assert.ok(good.reach.pct > poor.reach.pct, `${good.reach.pct} > ${poor.reach.pct}`);
  assert.ok(poor.ranOut.pct > 0, 'a $100 band on $1,000 can run out');
  assert.ok(good.reach.range[0] <= good.reach.pct && good.reach.pct <= good.reach.range[1]);
  assert.equal(good.bandsReached[0].pct, 100, 'every run starts in the first band');
  assert.ok(good.weeksToTarget.p25 <= good.weeksToTarget.p50 && good.weeksToTarget.p50 <= good.weeksToTarget.p75);
  const pctOnly = { ...PLAN, bands: [{ from: 0, risk_pct: 5 }] };
  assert.equal(flipOdds(edge(3), { balance: 1000, plan: pctOnly, perWeek: 10, edges: 40, paths: 10 }).ranOut.pct, 0, 'a % of the balance never empties it');
  const done = flipOdds(edge(5), { balance: 25000, plan: PLAN, perWeek: 10 });
  assert.deepEqual([done.reach.pct, done.weeksToTarget.p50], [100, 0], 'already above the target');
  assert.equal(flipOdds(edge(5, 12), { balance: 1000, plan: PLAN, perWeek: 10, edges: 10, paths: 5 }).insufficient, true, 'below the minimum sample: flagged');
  assert.equal(flipOdds(edge(5, 4), { balance: 1000, plan: PLAN, perWeek: 10 }), null, 'too few decisions: none');
  assert.equal(flipOdds(edge(5), { balance: 1000, plan: PLAN, perWeek: 0 }), null, 'no pace: none');
});

test('AI tool: the flip plan, its progress and its odds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-flip-ai-'));
  const s = new Store(dir), ing = new Ingestor(s);
  const acct = { login: '10000001', server: 'S1', company: 'Broker One', currency: 'USD', balance: 1500 };
  const T0 = Date.UTC(2026, 10, 2, 9);
  for (let i = 0; i < 12; i++) {
    const t = T0 + i * 86400000, win = i % 3 === 0;
    ing.handle({ type: 'open', account: acct, position: { id: String(900 + i), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: t, entry_price: 1.1,
      sl_initial: 1.099, risk_money: 100, balance: 1500, digits: 5, point: 0.00001 } });
    ing.handle({ type: 'close', account: acct, position: { id: String(900 + i), symbol: 'EURUSD', direction: 'long', volume: 1, open_time: t, close_time: t + 3600000,
      entry_price: 1.1, exit_price: win ? 1.102 : 1.099, sl_initial: 1.099, risk_money: 100, balance: 1500, digits: 5, point: 0.00001, exit_reason: win ? 'tp' : 'sl',
      gross_profit: win ? 200 : -100, commission: 0, swap: 0, fee: 0 } });
  }
  const id = s.listAccounts()[0].id;
  s.setAccountRisk({ account_id: id, from_time: Date.UTC(2026, 10, 1), bands: BANDS, target: 20000, start_balance: 1000 });
  const j = loadJournal(s.db);
  const out = runTool(j, 'get_account_flip', {});
  assert.equal(out.flips.length, 1);
  const f = out.flips[0];
  assert.deepEqual(f.bands.map(b => b.risk), ['$100', '4%', '2%']);
  assert.deepEqual([f.progress.balance_now, f.progress.band_now.band, f.progress.next_switch.at_balance], [1500, 1, 2000]);
  assert.equal(typeof f.odds.reach_target_pct, 'number');
  assert.equal(f.odds.insufficient, true, '12 decisions are under the minimum of 30');
  assert.match(runTool(j, 'get_trade', { trade_id: j.trades[0].id }).planned_risk_from, /flip plan: band 1 of 3/);
  assert.match(runTool(j, 'get_account_flip', { account: 'nobody' }).note, /No flip plan/);
  s.close();
});
