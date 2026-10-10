import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analysePatterns, analyseOptional, scanFamily, spearmanCI, timeKey, dayKey } from '../shared/patterns.js';
import { rng } from '../shared/stats.js';

// 700 decisions with a modest edge; Fridays are planted as clearly worse.
function synth({ planted = true, seed = 3 } = {}) {
  const r = rng(seed), out = [];
  const start = Date.UTC(2026, 0, 5, 10); // a Monday
  for (let i = 0; i < 700; i++) {
    const t = start + Math.floor(i / 5) * 86400000 + (i % 5) * 7200000;
    const friday = new Date(t).getDay() === 5;
    const p = planted && friday ? 0.15 : 0.45;
    const rr = r() < p ? 1.9 : -1;
    const tags = [1, 2, 3].filter(() => r() < 0.5);
    const fundamental = ['aligned', 'neutral', 'against'][i % 3];
    out.push({ key: i, r: rr + (fundamental === 'aligned' ? 0.6 : 0), open_time: t, context: 'complete', tag_ids: tags, fundamental,
      hr: 60 + (rr > 0 ? 0 : 25) + r() * 10, hrv: null });
  }
  return out;
}

test('pattern scan finds a planted day-of-week effect and stays quiet elsewhere', () => {
  const a = analysePatterns(synth(), { minN: 30, tagName: id => 'T' + id });
  const fri = a.dayOfWeek.rows.find(x => x.key === 'Fri');
  assert.equal(fri.vsRest, 'worse');
  assert.ok(fri.dHi < 0);
  const others = a.dayOfWeek.rows.filter(x => x.key !== 'Fri' && (x.vsRest === 'better' || x.vsRest === 'worse'));
  assert.ok(others.length <= 1, 'adjusted intervals keep false alarms rare');
  assert.ok(a.dayOfWeek.rows.every(x => Number.isFinite(x.adjLo) ? x.adjLo <= x.lo && x.adjHi >= x.hi : true), 'adjusted ranges are wider');
});

test('no planted effect: no slice is flagged across families', () => {
  const a = analysePatterns(synth({ planted: false, seed: 8 }), { minN: 30, tagName: id => 'T' + id });
  const flags = ['timeOfDay', 'dayOfWeek', 'confirmationCount', 'confirmationPairs', 'confirmationCombos'].reduce((s, k) => s + a[k].flagged, 0);
  assert.ok(flags <= 1, `expected at most one chance flag, got ${flags}`);
});

test('slices under the minimum sample are insufficient, never verdicts', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ k: i < 10 ? 'small' : 'big', r: 2 }));
  const f = scanFamily(items, x => x.k, x => x.r, { minN: 30 });
  assert.equal(f.rows.find(x => x.key === 'small').verdict, 'insufficient');
  assert.equal(f.tested, 1);
});

test('fundamental alignment and HR analyses', () => {
  const o = analyseOptional(synth({ planted: false }), { minN: 30 });
  assert.equal(o.fundamental.verdict, 'higher');
  assert.ok(o.fundamental.alignedVsOtherTagged.lo > 0);
  assert.ok(o.hr.enough);
  assert.ok(o.hr.corr.hi < 0, 'higher heart rate goes with worse results in the planted data');
  assert.equal(o.hrv.logged, 0);
  assert.equal(o.hrv.enough, false);
  const s = spearmanCI([1, 2, 3], [1, 2, 3]);
  assert.ok(Number.isNaN(s.rho), 'too few points → no correlation claimed');
});

test('time keys', () => {
  assert.equal(timeKey(Date.UTC(2026, 0, 5, 13), 'session'), 'London/NY overlap (12–16 UTC)');
  assert.equal(dayKey(Date.UTC(2026, 0, 9, 12)), 'Fri');
});

test('diary: save, update, clear', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { Store } = await import('../electron/db.js');
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-diary-')));
  store.saveDiary({ date: '2026-10-01', rating: 4, notes: 'clean session' });
  store.saveDiary({ date: '2026-10-01', rating: 2, notes: 'revised' });
  assert.deepEqual(store.listDiary().map(d => [d.date, d.rating, d.notes]), [['2026-10-01', 2, 'revised']]);
  store.saveDiary({ date: '2026-10-01', rating: null, notes: '  ' });
  assert.equal(store.listDiary().length, 0, 'empty entry removes the day');
  assert.throws(() => store.saveDiary({ date: 'bad', notes: 'x' }));
});
