// Development aids. Each runs only when an environment variable asks for it, never in normal use:
//   LEDGER_SHOTS=<folder>  click through every page and save screenshots of each (captureAllPages)
//   LEDGER_SMOKE=<file>    the screen test behind `npm run test:ui` (smokeTest)
//   LEDGER_AI_FAKE=1       a scripted stand-in for the Claude API (fakeAi)
import fs from 'node:fs';
import path from 'node:path';

const wait = ms => new Promise(r => setTimeout(r, ms));

// LEDGER_SHOTS: every page, scrolled in steps of LEDGER_SHOTS_STEP px (default 880), saved as NN-part.png. LEDGER_EVAL
// runs in the page before its screenshots; LEDGER_SHOTS_LIVE / _CLICKSAVE watch for prompts afterwards.
export async function captureAllPages(win, dir, { quit }) {
  fs.mkdirSync(dir, { recursive: true });
  console.log('[shots] start');
  await wait(2500);
  console.log('[shots] probing renderer');
  const labels = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.nav')].map(b => b.textContent)`);
  for (let i = 0; i < labels.length; i++) {
    console.log('[shots] page', i, labels[i]);
    await win.webContents.executeJavaScript(`document.querySelectorAll('.nav')[${i}].click(); document.querySelector('.main').scrollTop = 0;`);
    await wait(1800);
    if (process.env.LEDGER_EVAL) console.log('[eval]', i, await win.webContents.executeJavaScript(process.env.LEDGER_EVAL).catch(e => e.message));
    const h = await win.webContents.executeJavaScript(`document.querySelector('.main').scrollHeight`);
    for (let y = 0, part = 0, step = Number(process.env.LEDGER_SHOTS_STEP) || 880; y < Math.min(h, 4000); y += step, part++) {
      await win.webContents.executeJavaScript(`document.querySelector('.main').scrollTop = ${y}`);
      await wait(400);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}-${part}.png`), img.toPNG());
    }
  }
  if (process.env.LEDGER_SHOTS_LIVE) {
    await win.webContents.executeJavaScript(`document.querySelectorAll('.nav')[0].click()`);
    for (let k = 0; k < Number(process.env.LEDGER_SHOTS_LIVE); k++) {
      await wait(4000);
      const clickAt = /\d/.test(process.env.LEDGER_SHOTS_CLICKSAVE || '') ? process.env.LEDGER_SHOTS_CLICKSAVE.split(',').map(Number) : [2, 9];
      if (process.env.LEDGER_SHOTS_CLICKSAVE && clickAt.includes(k)) {
        // dev check of the prompt flow: pick the first chip(s) and save
        await win.webContents.executeJavaScript(`(() => { const c = document.querySelectorAll('.modal .chip'); if (c[0]) c[0].click(); if (c[2]) c[2].click(); })()`);
        await wait(300);
        fs.writeFileSync(path.join(dir, `live-${String(k).padStart(2, '0')}-picked.png`), (await win.webContents.capturePage()).toPNG());
        await win.webContents.executeJavaScript(`document.querySelector('.modal .modal-actions .btn:not(.ghost)')?.click()`);
        await wait(800);
      }
      fs.writeFileSync(path.join(dir, `live-${String(k).padStart(2, '0')}.png`), (await win.webContents.capturePage()).toPNG());
    }
  }
  if (process.env.LEDGER_SHOTS_QUIT) quit();
}

// What the screen test reads off a page: the error screen if one is showing, how much text was drawn, and whether
// anything makes the page scroll sideways (and what).
const PAGE_STATE = `(() => {
  const main = document.querySelector('.main'), wrap = document.querySelector('.main .wrap');
  const over = main ? main.scrollWidth - main.clientWidth : -1;
  let widest = null;
  if (over > 1) {
    const edge = main.getBoundingClientRect().right;
    const el = [...main.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > edge + 1).pop();
    widest = el ? (el.className && typeof el.className === 'string' ? el.tagName.toLowerCase() + '.' + el.className.split(' ')[0] : el.tagName.toLowerCase()) : null;
  }
  return { crash: document.querySelector('.crash-msg')?.textContent || null, text: (wrap?.innerText || '').trim().length, overflow: over, widest,
    active: document.querySelector('.nav.active')?.textContent.trim() || null, modal: !!document.querySelector('.modal') };
})()`;

// LEDGER_SMOKE: opens every page at two window sizes (the usual and the smallest Ledger allows), then the entry and
// exit prompts, and writes what each looked like, with any errors the window logged, to <file> as JSON. `prompts`
// gives the prompt messages to send ([{ name, channel, payload }]).
export async function smokeTest(win, file, { quit, prompts = [] }) {
  const errors = [];
  win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) errors.push(String(e.message).slice(0, 400)); });
  const js = code => win.webContents.executeJavaScript(code);
  const results = [];
  try {
    await wait(3000);
    for (const [w, h] of [[1280, 720], [980, 640]]) {
      win.setContentSize(w, h);
      await wait(600);
      const labels = await js(`[...document.querySelectorAll('.nav')].map(b => b.textContent.trim())`);
      for (let i = 0; i < labels.length; i++) {
        errors.length = 0;
        await js(`document.querySelectorAll('.nav')[${i}].click(); document.querySelector('.main').scrollTop = 0;`);
        await wait(1300);
        results.push({ kind: 'page', width: w, name: labels[i], ...(await js(PAGE_STATE)), errors: [...errors] });
      }
    }
    await js(`document.querySelectorAll('.nav')[0].click()`);
    for (const p of prompts) {
      errors.length = 0;
      win.webContents.send(p.channel, p.payload);
      await wait(1500);
      results.push({ kind: 'prompt', width: 980, name: p.name, ...(await js(PAGE_STATE)), errors: [...errors] });
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      await wait(600);
    }
  } catch (e) { results.push({ kind: 'fatal', name: 'screen test', error: e.message }); }
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  quit();
}

// LEDGER_AI_FAKE=1: a scripted stand-in for the Claude API, so the Ask AI panel can be exercised without a key or
// cost. It makes one real journal lookup, then answers.
export function fakeAi() {
  return {
    getKey: () => 'fake-key',
    makeAnthropic: () => ({ beta: { messages: { stream(params) {
      const last = params.messages.at(-1);
      const fromTool = Array.isArray(last.content) && last.content[0]?.type === 'tool_result';
      const stats = fromTool ? JSON.parse(last.content[0].content) : null;
      const msg = fromTool
        ? { stop_reason: 'end_turn', model: params.model, usage: { input_tokens: 4200, output_tokens: 380 }, content: [{ type: 'text', text:
          `### H4 entries
Across **${stats.decisions} decisions** on H4, expectancy is **${stats.expectancy_r}R** (95% range ${stats.expectancy_ci95_r?.join('R to ')}R).

| Measure | Value |
|---|---|
| Win rate | ${stats.win_rate_pct}% (${stats.win_rate_ci95_pct?.join('–')}%) |
| Profit factor | ${stats.profit_factor} |

- The range sits above zero, so the edge on H4 is confirmed at this sample (certain).
- The gap to other timeframes overlaps, so it is no reason to trade H4 only (inference).` }] }
        : { stop_reason: 'tool_use', usage: { input_tokens: 3900, output_tokens: 60 }, content: [{ type: 'tool_use', id: 'fake1', name: 'get_summary_stats', input: { filters: { timeframes: ['H4'] } } }] };
      const handlers = [];
      return { on(ev, fn) { if (ev === 'text') handlers.push(fn); return this; },
        async finalMessage() { await new Promise(r => setTimeout(r, 300)); for (const b of msg.content) if (b.type === 'text') handlers.forEach(h => h(b.text)); return msg; } };
    } } } }),
  };
}
