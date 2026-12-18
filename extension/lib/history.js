// Remembers every answer given to each question, so Rewrite never repeats one.
// Kept in this browser only.

const MAX_ANSWERS = 40;    // per question
const MAX_QUESTIONS = 400; // oldest dropped first

const plain = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();

export function questionKey(url, field) {
  let page = '';
  try { const u = new URL(url); page = u.origin + u.pathname; } catch { /* keep it blank */ }
  return [page, plain(field.section || ''), plain(field.label)].join('|');
}

const STOP = new Set('a an the and or but of to in on at for from with by is are was were be been it its this that these those i me my we our you your they them their as so if than then there have has had do does did can could would will not no more most very just about into'.split(' '));

// 0 means nothing in common, 1 means the same answer.
export function similarity(a, b) {
  const x = plain(a), y = plain(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const wx = x.split(' '), wy = y.split(' ');
  const root = (w) => w.replace(/(ies|es|s)$/, '');
  const short = (ws) => ws.filter((w) => !STOP.has(w)).map(root).sort().join(' ');
  if (Math.min(wx.length, wy.length) <= 5) return short(wx) && short(wx) === short(wy) ? 1 : 0;

  const overlap = (p, q) => { let n = 0; for (const t of p) if (q.has(t)) n++; return n / Math.min(p.size, q.size); };
  const triples = (ws) => new Set(ws.slice(2).map((_, i) => ws.slice(i, i + 3).join(' ')));
  const content = (ws) => new Set(ws.filter((w) => !STOP.has(w)).map(root));
  const phrases = overlap(triples(wx), triples(wy));
  const cx = content(wx), cy = content(wy);
  const words = cx.size && cy.size ? overlap(cx, cy) : 0;
  const sameStart = wx.slice(0, 6).join(' ') === wy.slice(0, 6).join(' ') ? 0.5 : 0;
  return Math.max(phrases, words * 0.8, sameStart);
}

export const TOO_CLOSE = 0.5;

export function closest(answer, earlier) {
  return earlier.reduce((m, e) => Math.max(m, similarity(answer, e)), 0);
}

export async function loadHistory() {
  return (await chrome.storage.local.get('history')).history || {};
}

export function remember(history, key, answer) {
  const had = history[key]?.answers || [];
  const answers = had.includes(answer) ? had : [...had, answer].slice(-MAX_ANSWERS);
  history[key] = { answers, used: Date.now() };
  const keys = Object.keys(history);
  if (keys.length > MAX_QUESTIONS) {
    keys.sort((a, b) => history[a].used - history[b].used).slice(0, keys.length - MAX_QUESTIONS).forEach((k) => delete history[k]);
  }
  globalThis.chrome?.storage?.local.set({ history });
  return answers;
}

// What Qwen is shown: recent answers nearly whole, older ones as openings,
// so a long history still fits beside the page and your details.
export function forPrompt(earlier, budget = 3200) {
  const lines = [];
  for (const [i, a] of [...earlier].reverse().entries()) {
    const line = a.replace(/\s+/g, ' ').slice(0, i < 4 ? 450 : 110);
    if (budget - line.length < 0) break;
    budget -= line.length;
    lines.unshift(`- ${line}`);
  }
  return lines.join('\n');
}
