import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/db.js';
import { Ingestor } from '../electron/ingest.js';
import { AiService } from '../electron/ai.js';
import { runTool, toolDefs } from '../shared/journal-tools.js';
import { loadJournal } from '../shared/journal-read.js';

const T0 = Date.UTC(2026, 6, 1, 9);
function journalWithTrades(n = 60) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-ai-'));
  const store = new Store(dir);
  const ing = new Ingestor(store);
  for (let i = 0; i < n; i++) {
    const acct = { login: String(100 + (i % 2)), server: 'S', company: 'B', currency: 'USD', balance: 10000 };
    const win = i % 5 < 2;
    const p = { id: String(1000 + i), symbol: i % 3 ? 'EURUSD' : 'XAUUSD', direction: 'long', volume: 1, open_time: T0 + i * 3600000 * 5, entry_price: 1.1,
      sl_initial: 1.099, tp_initial: 1.102, risk_money: 100, balance: 10000, digits: 5, point: 0.00001, timeframe: i % 2 ? 'M5' : 'M15' };
    ing.handle({ type: 'open', account: acct, position: p });
    ing.handle({ type: 'close', account: acct, position: { ...p, close_time: p.open_time + 3600000, exit_price: win ? 1.102 : 1.099,
      gross_profit: win ? 200 : -100, commission: -5, swap: 0, fee: 0, exit_reason: win ? 'tp' : 'sl', mae_price: 1.0995, mfe_price: 1.1015 } });
  }
  store.addScreenshot(1, 'shot.png', 'entry');
  fs.writeFileSync(path.join(dir, 'screenshots', 'shot.png'), Buffer.from([137, 80, 78, 71]));
  return { store, dir };
}

test('journal tools return n and ranges, respect filters and privacy', () => {
  const { store } = journalWithTrades();
  const j = loadJournal(store.db);
  const s = runTool(j, 'get_summary_stats', {});
  assert.equal(s.decisions, 60);
  assert.equal(s.counted_by, 'trade decision');
  assert.equal(s.expectancy_ci95_r.length, 2);
  const m5 = runTool(j, 'get_summary_stats', { filters: { timeframes: ['M5'] } });
  assert.equal(m5.decisions, 30);
  const last = runTool(j, 'get_summary_stats', { filters: { last_n_decisions: 10 } });
  assert.equal(last.decisions, 10);
  const edge = runTool(j, 'get_edge_verification', {});
  assert.ok(edge.by_instrument.every(x => 'n' in x && 'insufficient' in x));
  store.updateTrade(1, { notes: 'secret thesis' });
  const j2 = loadJournal(store.db);
  assert.match(runTool(j2, 'get_trade', { trade_id: 1 }).notes, /not shared/);
  assert.equal(runTool(j2, 'get_trade', { trade_id: 1 }, { shareNotes: true }).notes, 'secret thesis');
  assert.ok(runTool(j2, 'get_trade_screenshot', { trade_id: 1 }).error, 'screenshots blocked unless shared');
  assert.equal(toolDefs().some(t => t.name === 'get_trade_screenshot'), false);
  for (const name of ['get_variance_check', 'get_sizing', 'get_consistency', 'get_execution', 'list_trades', 'get_returns', 'get_risk_of_ruin', 'get_rejected_trades']) {
    const out = runTool(j2, name, {});
    assert.ok(!out.error, name);
    assert.ok(JSON.stringify(out).length < 20000, name + ' stays compact');
  }
});

test('risk of ruin tool: defaults from settings and history, inputs override them, every chance has a range', () => {
  const { store } = journalWithTrades();
  const j = loadJournal(store.db);
  const d = runTool(j, 'get_risk_of_ruin', {});
  assert.equal(d.ruin_level_pct_below_todays_balance, 10, 'the ruin level setting');
  assert.match(d.horizon_source, /history's pace/);
  assert.ok(d.by_depth.length >= 8 && d.by_depth.every(x => x.drawdown_from_a_high.ci90_pct.length === 2 && x.below_todays_balance.ci90_pct.length === 2));
  assert.equal(d.risk_of_ruin.within_horizon.ci90_pct.length, 2);
  const given = runTool(j, 'get_risk_of_ruin', { risk_pct: 2, ruin_pct: 12, horizon_decisions: 80 });
  assert.deepEqual([given.risk_per_trade_pct, given.ruin_level_pct_below_todays_balance, given.horizon_decisions, given.risk_source], [2, 12, 80, 'given']);
  assert.ok(given.by_depth.some(x => x.fall_pct === 12), 'the ruin level gets its own row');
  assert.ok(runTool(j, 'get_risk_of_ruin', { filters: { last_n_decisions: 3 } }).error, 'needs 5 decisions');
});

test('rejected trades tool: setups, taken by the trade that answered them, reasons and notes only when shared', () => {
  const { store } = journalWithTrades(10);
  const at = i => T0 + i * 3600000 * 5;   // the journal's trades: EURUSD / XAUUSD longs every 5 hours
  const line = (id, ms, pair, side) => ({ alert_id: id, server: 'S', alert_utc: ms, pair, symbol: pair, tf: 'M5', side, low: 1, high: 1.1 });
  store.upsertAlerts([line('EURUSD-M5-1', at(1) - 60000, 'EURUSD', 'BUY'), line('EURUSD-M6-1', at(1) + 30000, 'EURUSD', 'BUY'), line('GBPUSD-M5-1', at(2), 'GBPUSD', 'SELL')]);
  const reason = store.listTags().find(t => t.kind === 'reject' && t.name.startsWith("Didn't"));
  store.updateAlerts(['GBPUSD-M5-1'], { reason_tag_id: reason.id, note: 'private thought' });
  store.upsertAlertTrack({ id: 'GBPUSD-M5-1', entry: 1.2, stop: 1.21, mfe: 2.5, last: 1, status: 'stop' });
  const j = loadJournal(store.db);
  const r = runTool(j, 'get_rejected_trades', { target_stops: 2 });
  assert.deepEqual([r.alerts, r.setups, r.taken, r.rejected_deliberately, r.missed], [3, 2, 1, 1, 0], 'two EURUSD alerts are one setup, answered by its trade');
  assert.equal(r.selection_by_the_rule.verdict.startsWith('not enough data'), true);
  const g = r.recent_setups.find(s => s.pair === 'GBPUSD');
  assert.deepEqual([g.status, g.reason, g.best_move_before_stop_stops], ['rejected', "Didn't like the chart", 2.5]);
  assert.ok(g.what_if_r > 1.5 && g.what_if_r < 2, '2 stop distances, commission taken off');
  assert.equal(g.note, undefined, 'notes stay private unless shared');
  assert.equal(runTool(j, 'get_rejected_trades', {}, { shareNotes: true }).recent_setups.find(s => s.pair === 'GBPUSD').note, 'private thought');
  // Multiple rejection reasons on one setup: listed in `reasons`, joined in `reason`, counted under each in `by_reason`
  const reason2 = store.listTags().find(t => t.kind === 'reject' && t.name.startsWith('Spread'));
  store.updateAlerts(['GBPUSD-M5-1'], { reason_tag_ids: [reason.id, reason2.id] });
  const r2 = runTool(loadJournal(store.db), 'get_rejected_trades', { target_stops: 2 });
  assert.equal(r2.rejected_deliberately, 1, 'still one deliberate rejection');
  const g2 = r2.recent_setups.find(s => s.pair === 'GBPUSD');
  assert.deepEqual(g2.reasons, ["Didn't like the chart", 'Spread / news']);
  assert.equal(g2.reason, "Didn't like the chart, Spread / news");
  assert.deepEqual(r2.by_reason.map(x => [x.reason, x.setups]), [["Didn't like the chart", 1], ['Spread / news', 1]]);
});

function fakeAnthropic(script, calls) {
  return () => ({ beta: { messages: { stream(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const msg = script.shift();
    const handlers = [];
    return { on(ev, fn) { if (ev === 'text') handlers.push(fn); return this; },
      async finalMessage() { for (const b of msg.content) if (b.type === 'text') handlers.forEach(h => h(b.text)); return msg; } };
  } } } });
}

test('Claude loop: tools, streaming, fallbacks, append-only history, cost', async () => {
  const { store, dir } = journalWithTrades();
  store.setSettings({ aiShareScreenshots: true });
  const calls = [], events = [];
  const script = [
    { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 'tu1', name: 'get_summary_stats', input: { filters: { timeframes: ['M5'] } } },
      { type: 'tool_use', id: 'tu2', name: 'get_trade_screenshot', input: { trade_id: 1 } }], usage: { input_tokens: 1000, output_tokens: 100 } },
    { stop_reason: 'end_turn', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Expectancy is positive (n=30).' }], usage: { input_tokens: 2000, output_tokens: 200, cache_read_input_tokens: 1000 } },
  ];
  const ai = new AiService({ getJournal: () => loadJournal(store.db), extras: () => ({}), dataDir: () => dir, getKey: () => 'sk-test', makeAnthropic: fakeAnthropic(script, calls) });
  const r = await ai.ask({ conversationId: 'c1', question: 'How is M5?' }, e => events.push(e));
  assert.equal(r.text, 'Expectancy is positive (n=30).');
  assert.equal(r.toolCalls, 2);
  assert.equal(calls[0].model, 'claude-opus-5-5');
  assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01']);
  assert.equal(calls[0].fallbacks, 'default');
  assert.equal(calls[0].output_config.effort, 'medium');
  assert.equal(calls[0].thinking, undefined, 'adaptive thinking is the default on Opus 5.5');
  assert.ok(calls[0].tools.some(t => t.name === 'get_trade_screenshot'));
  const second = calls[1].messages;
  assert.equal(second.length, 3);
  assert.equal(second[1].content[0].type, 'thinking', 'assistant turn kept exactly as returned');
  const results = second[2].content;
  assert.equal(results.length, 2, 'both tool results in one user message');
  assert.equal(JSON.parse(results[0].content).decisions, 30);
  assert.equal(results[1].content[0].type, 'image');
  assert.ok(events.some(e => e.type === 'tool' && e.name === 'get_summary_stats'));
  assert.ok(events.some(e => e.type === 'text'));
  const expected = (1000 * 4 + 100 * 20 + 2000 * 4 + 200 * 20 + 1000 * 0.2) / 1e6;
  assert.ok(Math.abs(r.cost - expected) < 1e-9);
  assert.equal(ai.conversations.get('c1').messages.length, 4);
});

test('Claude loop: cut-off tool call and refusal roll the conversation back', async () => {
  const { store, dir } = journalWithTrades(10);
  const calls = [];
  const script = [
    { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 'x', name: 'get_sizing', input: {} }], usage: {} },
    { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [], usage: {} },
  ];
  const ai = new AiService({ getJournal: () => loadJournal(store.db), extras: () => ({}), dataDir: () => dir, getKey: () => 'k', makeAnthropic: fakeAnthropic(script, calls) });
  const a = await ai.ask({ conversationId: 'c', question: 'q1' });
  assert.match(a.error, /cut off/);
  assert.equal(ai.conversations.get('c').messages.length, 0);
  const b = await ai.ask({ conversationId: 'c', question: 'q2' });
  assert.match(b.error, /declined.*cyber/);
  assert.equal(ai.conversations.get('c').messages.length, 0);
});

test('no key gives a clear message; OpenAI path runs tools via function calling', async () => {
  const { store, dir } = journalWithTrades(10);
  const none = new AiService({ getJournal: () => loadJournal(store.db), extras: () => ({}), dataDir: () => dir, getKey: () => null });
  assert.match((await none.ask({ conversationId: 'x', question: 'hi' })).error, /No Anthropic API key/);

  store.setSettings({ aiProvider: 'openai' });
  const bodies = [];
  const replies = [
    { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_sizing', arguments: '{}' } }] } }] },
    { choices: [{ message: { role: 'assistant', content: 'Risk per trade is 0.25% (test size).' } }] },
  ];
  const fetchImpl = async (url, opts) => { bodies.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => replies.shift() }; };
  const ai = new AiService({ getJournal: () => loadJournal(store.db), extras: () => ({}), dataDir: () => dir, getKey: () => 'sk-oa', fetchImpl });
  const r = await ai.ask({ conversationId: 'o', question: 'Sizing?' });
  assert.equal(r.text, 'Risk per trade is 0.25% (test size).');
  assert.equal(bodies[0].model, 'gpt-5');
  assert.equal(bodies[1].messages.at(-1).role, 'tool');
  assert.ok(!bodies[0].tools.some(t => t.function.name === 'get_trade_screenshot'));
});
