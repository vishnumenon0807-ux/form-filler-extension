// Google's Gemini API, through its OpenAI-style endpoint. Used only when you
// pick a Gemini model in the panel.

export const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const KEY_PAGE = 'https://aistudio.google.com/apikey';

export class LimitReached extends Error {
  constructor(daily, wait) {
    super(daily ? 'daily' : 'minute');
    this.daily = daily;
    this.wait = wait;
  }
}

// Text models only. Flash before Lite before Pro (Pro is usually not free),
// finished versions before previews, then newest first.
export function rankGemini(ids) {
  const skip = /embed|image|imagen|tts|audio|live|veo|aqa|omni|robotics|computer-use|learnlm|native|vision|gemma|nano/i;
  const version = (id) => +(id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] || 0);
  const tier = (id) => (/flash-lite/.test(id) ? 1 : /flash/.test(id) ? 0 : /pro/.test(id) ? 3 : 2);
  const preview = (id) => (/preview|exp|latest/.test(id) ? 1 : 0);
  return ids.map((id) => id.replace(/^models\//, ''))
    .filter((id) => /^gemini/.test(id) && !skip.test(id))
    .sort((a, b) => tier(a) - tier(b) || preview(a) - preview(b) || version(b) - version(a) || a.localeCompare(b));
}

export async function geminiModels(key) {
  let res;
  try {
    res = await fetch(`${GEMINI}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
  } catch {
    return { state: 'offline', models: [] };
  }
  if ([400, 401, 403].includes(res.status)) return { state: 'badkey', models: [] };
  if (!res.ok) return { state: 'offline', models: [] };
  const models = rankGemini(((await res.json()).data || []).map((m) => m.id));
  return { state: models.length ? 'ready' : 'offline', models };
}

// Thinking makes answers slower and uses up the free quota, so it's set as low
// as each model allows. Models differ (some refuse "minimal"), so when one
// refuses a setting the next one up is tried, and what worked is remembered.
const LEVELS = ['none', 'minimal', 'low', 'medium', null]; // null: leave it to Gemini
const works = {};
const firstTry = (model) => (/2\.5-flash/.test(model) ? 'none' : /2\.5-pro/.test(model) ? 'low' : 'minimal');

class ThinkingRefused extends Error {}

export async function geminiChat(args) {
  const { model } = args;
  if (!(model in works)) works[model] = (await globalThis.chrome?.storage?.local.get('thinking'))?.thinking?.[model] ?? firstTry(model);
  for (let i = LEVELS.indexOf(works[model]); i < LEVELS.length; i++) {
    try {
      return await send({ ...args, effort: LEVELS[i] });
    } catch (e) {
      if (!(e instanceof ThinkingRefused) || i === LEVELS.length - 1) throw e;
      works[model] = LEVELS[i + 1];
      const saved = (await globalThis.chrome?.storage?.local.get('thinking'))?.thinking || {};
      globalThis.chrome?.storage?.local.set({ thinking: { ...saved, [model]: works[model] } });
    }
  }
}

async function send({ model, key, messages, options = {}, format, signal, onText, effort }) {
  const body = { model, messages, stream: true, temperature: Math.min(2, options.temperature ?? 1) };
  if (effort) body.reasoning_effort = effort;
  if (options.top_p) body.top_p = options.top_p;
  if (format) body.response_format = { type: 'json_schema', json_schema: { name: 'answers', schema: stripLimits(format) } };

  let res;
  try {
    res = await fetch(`${GEMINI}/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Couldn\'t reach Gemini. Check your internet connection.');
  }
  if (!res.ok) throw await problem(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  const take = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const part = JSON.parse(data);
    if (part.error) throw new Error(`Gemini returned an error: ${part.error.message || part.error}`);
    const piece = part.choices?.[0]?.delta?.content;
    if (piece) {
      text += piece;
      onText?.(text);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(take);
  }
  take(buffer);
  return text.trim();
}

async function problem(res) {
  let raw = await res.text().catch(() => '');
  let detail = raw;
  try {
    const j = JSON.parse(raw);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    detail = e?.message || raw;
    raw = JSON.stringify(j);
  } catch { /* plain text */ }
  if (res.status === 429) {
    const zero = /limit: ?0\b/.test(raw);
    if (zero) return new Error('This Gemini model isn\'t free on your account. Pick a Flash model in the list at the top.');
    const wait = +(raw.match(/retry in ([\d.]+)s/i)?.[1] || raw.match(/"retryDelay":\s*"(\d+)s"/)?.[1] || 0);
    return new LimitReached(/per ?day|PerDay|daily/i.test(raw), wait);
  }
  if (res.status === 400 && /thinking|reasoning/i.test(detail) && /not supported|unsupported|invalid|cannot|can't/i.test(detail)) return new ThinkingRefused(detail);
  if (res.status === 400 && /api key|API_KEY/i.test(detail)) return new Error('Google didn\'t accept your Gemini key. Check it in Settings.');
  if (res.status === 401 || res.status === 403) return new Error('Google didn\'t accept your Gemini key. Check it in Settings.');
  if (res.status === 404) return new Error('That Gemini model is no longer available. Pick another in the list at the top.');
  return new Error(`Gemini returned an error: ${String(detail).slice(0, 200) || res.status}`);
}

// Gemini rejects a few JSON-schema keywords that Ollama accepts.
function stripLimits(schema) {
  if (Array.isArray(schema)) return schema.map(stripLimits);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) if (!['maxItems', 'minItems'].includes(k)) out[k] = stripLimits(v);
  return out;
}
