// FXVolIndex-like daily rows for every weekday from `from` to `to` (ms): a slow random walk, the words as the
// indicator writes them (made up; only the format is real)
export function madeUpVolDays(server, from, to, seed = 7) {
  let x = seed, v20 = 6.5, v5 = 6.5;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  const out = [], past = [];
  const YEAR = ['Calmest stretch of the year', 'Calmer than most of the year', 'About average for the year', 'Livelier than most of the year', 'Liveliest stretch of the year'];
  for (let t = from; t <= to; t += 86400000) {
    const d = new Date(t), w = d.getUTCDay();
    if (w === 0 || w === 6) continue;
    v20 = Math.max(3.5, Math.min(12, v20 + (rnd() - 0.5) * 0.35));
    v5 = Math.max(2.5, Math.min(16, v20 * (0.7 + rnd() * 0.65)));
    past.push(v20);
    const win = past.slice(-250), pct = win.length > 1 ? 100 * win.slice(0, -1).filter(v => v < v20).length / (win.length - 1) : 50;
    const ratio = v5 / v20, rising = rnd() < 0.5;
    const week = ratio >= 1 ? `Busier than the month · ${rising ? 'rising' : 'easing'}` : `Quieter than the month · ${rising ? 'picking up' : 'easing'}`;
    const b = pct < 10 ? 0 : pct < 35 ? 1 : pct < 65 ? 2 : pct < 90 ? 3 : 4;
    out.push({ server, day: d.toISOString().slice(0, 10), vol_5d: +v5.toFixed(2), vol_20d: +v20.toFixed(2), ratio: +ratio.toFixed(3), week, year_pct: +pct.toFixed(1), year: YEAR[b], pairs: 28 });
  }
  return out;
}
