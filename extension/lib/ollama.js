// Talks to Ollama on this computer. Nothing here ever contacts another machine.

export const BASE = 'http://127.0.0.1:11434';
const RULE_ID = 1;

// Ollama refuses requests that say they come from a browser extension, which is
// why other tools ask you to set OLLAMA_ORIGINS. This rule rewrites that one
// header, so it connects without any setup. initiatorDomains limits it to this
// extension: websites still get refused by Ollama, as they should.
export async function allowConnection() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'set', value: BASE }] },
      condition: { urlFilter: `|${BASE}/`, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] },
    }],
  });
}

const isChatModel = (name) => !/embed|bge|minilm|rerank/i.test(name);

// Qwen first. General Qwen before the coder version, because it writes better
// prose; image and maths versions last.
export function rankModels(names) {
  const score = (n) => {
    let s = /qwen|qwq/i.test(n) ? 0 : 100;
    if (/coder/i.test(n)) s += 10;
    if (/vl|math|qwq/i.test(n)) s += 20;
    return s;
  };
  return names.filter(isChatModel).map((n, i) => [n, score(n), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
}

export async function findModels() {
  let res;
  try {
    res = await fetch(`${BASE}/api/tags`, { signal: AbortSignal.timeout(4000) });
  } catch {
    return { state: 'offline', models: [] };
  }
  if (res.status === 403) return { state: 'refused', models: [] };
  if (!res.ok) return { state: 'offline', models: [] };
  const models = rankModels(((await res.json()).models || []).map((m) => m.name));
  return { state: models.some((m) => /qwen|qwq/i.test(m)) ? 'ready' : 'noqwen', models };
}

export const stripThinking = (s) => s.replace(/<think>[\s\S]*?(<\/think>|$)/g, '');

export async function chat({ model, messages, options, format, signal, onText }) {
  const body = { model, messages, stream: true, keep_alive: '15m', options: { num_ctx: 8192, ...options } };
  if (format) body.format = format;
  if (/qwen3|qwq/i.test(model)) body.think = false;

  let res;
  try {
    res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Lost the connection to Ollama. Check that it is still running.');
  }
  if (!res.ok) {
    const detail = await res.json().then((j) => j.error, () => '');
    if (/memory/i.test(detail || '')) throw new Error(`${model} needs more memory than is free. Close some apps or pick a smaller model.`);
    throw new Error(`Ollama returned an error: ${detail || res.status}`);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  const take = (line) => {
    if (!line.trim()) return;
    const part = JSON.parse(line);
    if (part.error) throw new Error(`Ollama returned an error: ${part.error}`);
    if (part.message?.content) {
      text += part.message.content;
      onText?.(stripThinking(text));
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
  return stripThinking(text).trim();
}
