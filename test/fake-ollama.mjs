// Stand-in for Ollama, used by e2e.mjs. Like the real one, it refuses any
// request whose Origin isn't a local address.
import http from 'node:http';
export const log = [];
export const asked = {};
const IDEAS = [
  'Version one. Buses are the one system in my city that everybody depends on and nobody tunes. I want to see how much waiting time a better schedule removes. That is a problem I can measure.',
  'Version two. My grandmother never learnt to drive, so her whole week hangs off a single route. Making that route dependable matters to me.',
  'Version three. Scheduling is a hard puzzle with limited drivers, fixed depots and messy traffic. Constraint solvers fascinate me.',
  'Version four. Cheaper transport keeps students in class. I skipped lectures in first year whenever the last connection was cancelled.',
];
export const control = { models: ['qwen2.5-coder:7b', 'qwen2.5:7b', 'nomic-embed-text:latest'], delay: 4 };
export const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) { log.push({ refused: origin }); res.writeHead(403).end(); return; }
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: control.models.map((name) => ({ name })) }));
  let body = ''; for await (const c of req) body += c;
  body = JSON.parse(body); log.push(body);
  const ask = body.messages.at(-1).content;
  let out;
  if (body.format?.properties.angles) out = JSON.stringify({ angles: /last internship/.test(ask.split('Question:')[1]) ? [] : ['saving commuters time every morning', 'grandmother and her single route', 'scheduling as a constraint puzzle', 'cancelled last connection and missed lectures', 'drivers getting predictable breaks', 'depots sitting empty at noon', 'bus shelters as tiny public rooms', 'timetables as a promise the city makes'] });
  else if (body.format) {
    const r = {};
    for (const [k, s] of Object.entries(body.format.properties)) {
      const q = ask.split(`[${k}]\n`)[1].split('\n\n')[0];
      if (s.type === 'array') r[k] = s.items.enum.filter((o) => /Python|Docker|Systems/.test(o));
      else if (s.enum) r[k] = /Gender/.test(q) ? 'Male' : s.enum.find((o) => /India|Friday|^M$|Computer|Yes/.test(o)) || s.enum[0];
      else if (/phone/i.test(q)) r[k] = '9000000000'; // made up on purpose
      else if (/date/i.test(q)) r[k] = '2027-05-10';
      else r[k] = 'ASK THE PERSON';
    }
    out = JSON.stringify(r);
  } else if (/Question: Describe your last internship/.test(ask)) out = 'NEED: details of an internship';
  else {
    // Like a small model, it says the same thing several times before moving on
    const q = ask.match(/Question: (.*)/)[1]; const i = (asked[q] = (asked[q] ?? -1) + 1);
    if (control.stock) { out = /Do not use the phrase/.test(ask) ? 'Version plain. Timetables are a promise and I like keeping promises.' : 'Version stock. I am passionate about transport and want to make a difference.'; }
    else out = control.stuck ? IDEAS[0] : IDEAS[Math.floor(i / 2) % IDEAS.length];
  }
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
  for (let i = 0; i < out.length; i += 12) { res.write(JSON.stringify({ message: { content: out.slice(i, i + 12) }, done: false }) + '\n'); await new Promise((r) => setTimeout(r, control.delay)); }
  res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
});
