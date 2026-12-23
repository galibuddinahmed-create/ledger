// Ask AI panel (spec 2.6 B): question answering and weekly/monthly reviews over the journal, using the
// user's own API key. Read-only: the model can only call the journal tools in shared/journal-tools.js.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { toolDefs, runTool, AI_RULES } from '../shared/journal-tools.js';

export const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', price: { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 } },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', price: { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 } },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', price: { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 } },
];
const MAX_TOOL_ROUNDS = 12;

// Local calendar date: the journal's date filters are local days, so a UTC date would be off by one in the
// hours around midnight.
const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function systemPrompt(settings, now = new Date()) {
  return `${AI_RULES}
Minimum sample for a sliced statistic: ${settings.minSample}. Max concurrent trades per account (N): ${settings.N}.
Format answers in Markdown: short paragraphs, bullet lists, and small tables where they help. Mark interpretation with "(inference)".
Today is ${localDate(now)}.`;
}

export function reviewPrompt(kind, now = new Date()) {
  const days = kind === 'monthly' ? 30 : 7;
  const from = localDate(new Date(now.getTime() - days * 86400000)), to = localDate(now);
  return `Write my ${kind} trading review for ${from} to ${to}.
Use the tools with filters from=${from}, to=${to} for this period, and compare with the full history where useful.
Cover, in this order, each as a short section:
1. Results this period (decisions, net R, expectancy with its range) and how they compare with the lifetime edge.
2. Is the equity curve normal? (recent results vs expected range, drawdown).
3. Execution: exits, manual exits vs holding, sizing on plan, rule breaks and what they cost.
4. Sizing: the current recommended risk per trade and any exposure issues.
5. Two or three things to keep doing and two or three to work on, marked as inference.
Say "not enough data" wherever the period's sample is below the minimum.`;
}

const errText = e => {
  if (e instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check it in Settings → AI analysis.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to that model.';
  if (e instanceof Anthropic.NotFoundError) return 'Model not found. Pick another model in Settings → AI analysis.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by Anthropic. Wait a moment and try again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the Anthropic API. Check your internet connection.';
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status ?? ''}: ${e.message}`;
  return e.message || String(e);
};

export class AiService {
  // getJournal(): { trades, accounts, tags, settings }; extras(id); dataDir(); getKey(provider)
  // makeAnthropic(apiKey) can be replaced in tests.
  constructor({ getJournal, extras, dataDir, getKey, makeAnthropic = apiKey => new Anthropic({ apiKey }), fetchImpl = fetch }) {
    Object.assign(this, { getJournal, extras, dataDir, getKey, makeAnthropic, fetchImpl });
    this.conversations = new Map();
  }

  reset(id) { this.conversations.delete(id); }

  // onEvent({ type: 'text' | 'tool' | 'round', ... }) streams progress to the UI.
  async ask({ conversationId, question, effort = 'medium' }, onEvent = () => {}) {
    const settings = this.getJournal().settings;
    const provider = settings.aiProvider === 'openai' ? 'openai' : 'anthropic';
    const model = provider === 'openai' ? settings.aiModelOpenAI || 'gpt-5' : settings.aiModelAnthropic || 'claude-opus-5-5';
    const apiKey = this.getKey(provider);
    if (!apiKey) return { error: `No ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key yet. Add one in Settings → AI analysis.` };
    let conv = this.conversations.get(conversationId);
    if (!conv || conv.provider !== provider || conv.model !== model) {
      conv = { provider, model, messages: [], cost: 0 };
      this.conversations.set(conversationId, conv);
    }
    try {
      const out = provider === 'openai'
        ? await this.askOpenAI(conv, apiKey, question, settings, onEvent)
        : await this.askAnthropic(conv, apiKey, question, settings, effort, onEvent);
      return { ...out, provider, model, conversationCost: conv.cost };
    } catch (e) {
      return { error: provider === 'openai' ? e.message : errText(e) };
    }
  }

  runToolFor(name, input, settings, { images }) {
    const out = runTool(this.getJournal(), name, input, { shareNotes: settings.aiShareNotes, shareScreenshots: settings.aiShareScreenshots && images, extras: this.extras });
    if (out?.screenshot) {
      const file = path.join(this.dataDir(), 'screenshots', path.basename(out.screenshot.file));
      if (!fs.existsSync(file)) return { text: JSON.stringify({ error: 'Screenshot file is missing from the data folder.' }), isError: true };
      const ext = path.extname(file).slice(1).toLowerCase();
      if (ext === 'bmp') return { text: JSON.stringify({ error: 'BMP screenshots cannot be sent to the AI. Re-save the screenshot as PNG or JPG.' }), isError: true };
      const media = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/png';
      return { image: { media, data: fs.readFileSync(file).toString('base64') }, text: `Screenshot (${out.screenshot.phase}) of trade ${out.trade_id}, ${out.symbol}.` };
    }
    return { text: JSON.stringify(out), isError: !!out?.error };
  }

  // ---------- Claude (official Anthropic SDK, manual streaming tool loop) ----------
  async askAnthropic(conv, apiKey, question, settings, effort, onEvent) {
    const client = this.makeAnthropic(apiKey);
    const isHaiku = conv.model.startsWith('claude-haiku');
    const tools = toolDefs({ screenshots: !!settings.aiShareScreenshots });
    const price = ANTHROPIC_MODELS.find(m => m.id === conv.model)?.price;
    // History is append-only: assistant turns are stored exactly as returned (thinking blocks included).
    // If a question fails part-way, the conversation is rolled back to before it, so it stays valid.
    const startLen = conv.messages.length;
    conv.messages.push({ role: 'user', content: question });
    let cost = 0, message, toolCalls = 0, finished = false;
    const rollback = () => { conv.messages.length = startLen; conv.cost += cost; };

    try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      onEvent({ type: 'round', round });
      const params = {
        model: conv.model,
        max_tokens: 32000,
        system: systemPrompt(settings),
        tools,
        messages: conv.messages,
        cache_control: { type: 'ephemeral' },
        // Current Opus/Sonnet: adaptive thinking is on by default; effort sets its depth. Refusal fallbacks opted in.
        ...(isHaiku ? {} : { output_config: { effort }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
      };
      const stream = client.beta.messages.stream(params);
      stream.on('text', delta => onEvent({ type: 'text', delta }));
      message = await stream.finalMessage();
      if (price && message.usage) {
        const u = message.usage;
        cost += ((u.input_tokens || 0) * price.in + (u.output_tokens || 0) * price.out +
          (u.cache_read_input_tokens || 0) * price.cacheRead + (u.cache_creation_input_tokens || 0) * price.cacheWrite) / 1e6;
      }

      if (message.stop_reason === 'refusal') {
        rollback(); // drop the declined question so the conversation can continue
        return { error: `The model declined this request${message.stop_details?.category ? ` (${message.stop_details.category})` : ''}. Try rephrasing it.`, cost };
      }
      if (message.stop_reason === 'pause_turn') { conv.messages.push({ role: 'assistant', content: message.content }); continue; }

      const toolUses = message.content.filter(b => b.type === 'tool_use');
      if (message.stop_reason === 'max_tokens' && toolUses.length) throw new Error('The answer was cut off (output limit). Ask a narrower question.');
      if (message.stop_reason !== 'tool_use' || !toolUses.length) { finished = true; break; }

      conv.messages.push({ role: 'assistant', content: message.content });
      const results = [];
      for (const tu of toolUses) {
        toolCalls++;
        onEvent({ type: 'tool', name: tu.name, input: tu.input });
        const r = this.runToolFor(tu.name, tu.input, settings, { images: true });
        results.push({
          type: 'tool_result', tool_use_id: tu.id, is_error: r.isError || undefined,
          content: r.image ? [{ type: 'image', source: { type: 'base64', media_type: r.image.media, data: r.image.data } }, { type: 'text', text: r.text }] : r.text,
        });
      }
      conv.messages.push({ role: 'user', content: results }); // all results in one message
    }
    } catch (e) { rollback(); throw e; }
    if (!finished) { rollback(); return { error: 'The question needed too many lookups. Try a narrower question.', cost }; }

    conv.messages.push({ role: 'assistant', content: message.content });
    conv.cost += cost;
    const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('\n\n').trim();
    const fellBack = (message.usage?.iterations ?? []).some(x => x.type === 'fallback_message');
    return { text: text || '(no answer text was returned)', cost, toolCalls, servedBy: fellBack ? message.model : null, truncated: message.stop_reason === 'max_tokens' };
  }

  // ---------- OpenAI (chat completions with function calling) ----------
  async askOpenAI(conv, apiKey, question, settings, onEvent) {
    const tools = toolDefs({ screenshots: false }).map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    if (!conv.messages.length) conv.messages.push({ role: 'system', content: systemPrompt(settings) });
    const startLen = conv.messages.length;
    conv.messages.push({ role: 'user', content: question });
    let toolCalls = 0, msg, finished = false;
    try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      onEvent({ type: 'round', round });
      const res = await this.fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: conv.model, messages: conv.messages, tools }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(res.status === 401 ? 'The OpenAI API key was rejected. Check it in Settings → AI analysis.' : `OpenAI API error ${res.status}: ${body?.error?.message || res.statusText}`);
      }
      const choice = body.choices?.[0];
      msg = choice?.message || { role: 'assistant', content: '' };
      conv.messages.push(msg);
      if (!msg.tool_calls?.length) { finished = true; break; }
      for (const tc of msg.tool_calls) {
        toolCalls++;
        let input = {};
        try { input = JSON.parse(tc.function.arguments || '{}'); } catch { /* run with no filters */ }
        onEvent({ type: 'tool', name: tc.function.name, input });
        const r = this.runToolFor(tc.function.name, input, settings, { images: false });
        conv.messages.push({ role: 'tool', tool_call_id: tc.id, content: r.text });
      }
    }
    } catch (e) { conv.messages.length = startLen; throw e; }
    if (!finished) { conv.messages.length = startLen; return { error: 'The question needed too many lookups. Try a narrower question.', cost: null }; }
    if (msg?.content) onEvent({ type: 'text', delta: msg.content });
    return { text: (msg?.content || '(no answer text was returned)').trim(), cost: null, toolCalls };
  }
}
