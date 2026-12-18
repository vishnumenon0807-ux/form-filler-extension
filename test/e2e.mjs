import { chromium } from 'playwright';
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
import { server as ollama, log, control, asked } from './fake-ollama.mjs';
const here = import.meta.dirname; const ext = process.env.EXT || path.join(here, '../extension'); const shots = process.env.SHOTS || os.tmpdir();
const site = http.createServer((q, r) => { try { const f = path.join(here, 'pages', path.basename(q.url)); r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(f)); } catch { r.writeHead(404).end(); } });
await new Promise((r) => site.listen(4180, r));
const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(os.tmpdir() + '/ff-'), { channel: process.env.CHROME ? undefined : 'chromium', executablePath: process.env.CHROME, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`], viewport: { width: 900, height: 900 } });
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
const id = sw.url().split('/')[2];
const errors = [];
const form = await ctx.newPage();
const panel = await ctx.newPage(); await panel.setViewportSize({ width: 380, height: 900 });
panel.on('pageerror', (e) => errors.push(e.message)); panel.on('console', (m) => m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text()) && errors.push(m.text()));
let passed = 0; const ok = (name, cond, extra) => { assert.ok(cond, name + (extra !== undefined ? ': ' + JSON.stringify(extra) : '')); passed++; console.log('ok', name); };
// The panel is opened as a tab here, so tell it which tab holds the form.
const bindTab = (part) => panel.evaluate((p) => { const real = chrome.tabs.query.bind(chrome.tabs); window.realQuery ||= real; chrome.tabs.query = async () => (await window.realQuery({})).filter((t) => (t.url || '').includes(p)); }, part);
const go = async (file) => { await form.goto('http://localhost:4180/' + file); await bindTab('/' + file); await panel.click('#go'); };
const finished = () => panel.waitForFunction(() => document.querySelector('#stop').hidden, null, { timeout: 40000 });
const state = (q) => panel.evaluate((q) => { const li = [...document.querySelectorAll('#list li')].find((l) => l.querySelector('.question').textContent.includes(q)); return li && { s: li.dataset.state, t: li.querySelector('.state').textContent, a: li.querySelector('.answer')?.value }; }, q);

await panel.goto(`chrome-extension://${id}/panel.html`);
await panel.waitForSelector('#connection[data-state=offline]');
ok('says so when Ollama is off', /Start menu/.test(await panel.textContent('#help')) && await panel.isDisabled('#go'));
await panel.screenshot({ path: shots + '/1-offline.png' });
await new Promise((r) => ollama.listen(11434, '127.0.0.1', r));
await panel.waitForSelector('#connection[data-state=ready]', { timeout: 8000 });
ok('connects by itself once Ollama starts, with no setup', !log.some((l) => l.refused), log);
ok('picks general Qwen', await panel.inputValue('#model') === 'ollama:qwen2.5:7b');
await form.goto('http://localhost:4180/inner.html');

await panel.click('#openDetails');
for (const [k, v] of Object.entries({ name: 'Asha Rao', email: 'asha@example.com', phone: '98765 43210', cgpa: '8.7', github: 'github.com/asha' })) await panel.fill('#d-' + k, v);
await panel.fill('#about', 'Gender: Female\nSkills: Python, Docker\nBuilt a bus arrival predictor in Python.');
await panel.screenshot({ path: shots + '/2-details.png' });
await panel.click('#closeDetails');
await panel.uncheck('#fast');
await panel.evaluate(() => { const t = document.querySelector('#temperature'); t.value = 1.3; t.dispatchEvent(new Event('input')); });

control.delay = 25; await go('apply.html'); await panel.waitForSelector('li[data-state=writing]'); await panel.waitForTimeout(700); await panel.screenshot({ path: shots + '/3-writing.png' }); control.delay = 2; await finished();
const v = await form.evaluate(() => ({ n: n.value, email: f.email.value, m: f.m.value, cg: f.cg.value, fp: fp.value, st: st.value, c: c.value, g: f.g.value, s: [s1.checked, s2.checked, s3.checked], city: g2.value, w: w.value, p: p.value, h: h.value, need: need.value, ce: ce.innerText, trap: trap.value, aa: aa.value, pw: pw.value, ag: ag.checked, sub: !!window.submitted }));
ok('saved details go in exactly', v.n === 'Asha Rao' && v.email === 'asha@example.com' && v.m === '98765 43210' && v.cg === '8.7', v);
ok('made-up phone number is not used', v.fp === '' && (await state("Father's")).s === 'need');
ok('wrong gender guess is not used', v.g === '' && (await state('Gender')).s === 'need', v.g);
ok('date, dropdown and checkboxes', v.st === '2027-05-10' && v.c === 'India' && v.s.join() === 'true,false,true', v);
ok('date is marked to check', (await state('start date')).s === 'check');
ok('a choice not in your notes is marked to check', (await state('Country')).s === 'check' && (await state('Which of these')).s === 'done');
ok('existing text is left alone', v.city === 'Already typed');
ok('word limit', v.w && v.w.split(/\s+/).length <= 40 && /\.$/.test(v.w), v.w);
ok('character limit', v.p && v.p.length <= 120, v.p);
ok('editable box', v.ce.startsWith('Version'), v.ce);
ok('missing facts are asked for', v.need === '' && /internship/.test((await state('last internship')).t));
ok('hidden, ID, password and agreement fields untouched', !v.trap && !v.aa && !v.pw && !v.ag);
ok('hidden field not even listed', !(await state('Your website')));
ok('never submits', !v.sub);
ok('question inside an iframe', (await form.frames()[1].inputValue('#q')).startsWith('Version'));
const writes = log.filter((l) => l.messages && !l.format), facts = log.filter((l) => l.format?.properties.q1), angleAsks = log.filter((l) => l.format?.properties.angles);
ok('slider reaches Qwen for writing only', writes.every((w) => w.options.temperature === 1.3) && facts.every((x) => x.options.temperature === 0.1));
const given = writes.map((w) => w.messages[1].content.match(/around this idea: (.*)/)?.[1]);
ok('each answer is built on a less common idea', angleAsks.length === writes.length && given.filter(Boolean).length === writes.length - 1 && !given.includes('saving commuters time every morning'), given);
await panel.screenshot({ path: shots + '/4-done.png', fullPage: true }); await form.screenshot({ path: shots + '/5-form.png', fullPage: true });

const li = panel.locator('#list li', { hasText: 'Why do you want to work' });
const seen = [v.w]; const rewriteOnce = async () => { await li.getByText('Rewrite').click(); await finished(); return form.inputValue('#w'); };
const wrote = () => log.filter((l) => l.messages && !l.format).length; let calls = wrote(); seen.push(await rewriteOnce());
ok('a repeat from Qwen is thrown away and asked again', wrote() - calls === 2 && log.at(-1).options.temperature > 1.3 && seen[1] !== seen[0], wrote() - calls);
ok('rewrite shows Qwen the earlier answer', log.at(-1).messages[1].content.includes(v.w));
seen.push(await rewriteOnce());
ok('three answers, all different', new Set(seen).size === 3 && seen.every((x) => x.startsWith('Version')), seen);
ok('shows which version this is', /3 of 3/.test(await li.locator('.versions').textContent()));
await panel.screenshot({ path: shots + '/8-versions.png' }); await li.scrollIntoViewIfNeeded(); await panel.screenshot({ path: shots + '/8-versions.png' });
await li.getByLabel('Earlier answer').click(); await form.waitForFunction((x) => w.value === x, seen[1]); ok('arrows go back to an earlier answer', true);
control.stuck = true; calls = wrote(); await li.getByText('Rewrite').click(); await finished();
ok('gives up after 4 repeats and keeps your answer', wrote() - calls === 4 && await form.inputValue('#w') === seen[1] && await li.locator('textarea').inputValue() === seen[1] && /new answer/.test(await panel.textContent('#notice')), wrote() - calls);
control.stuck = false;
control.delay = 60; await li.getByText('Rewrite').click(); await panel.waitForTimeout(400); await panel.click('#stop'); await finished(); control.delay = 2;
ok('stopping a rewrite keeps your answer', await li.locator('textarea').inputValue() === seen[1]);
await li.locator('textarea').fill('My own words.'); await li.locator('textarea').blur(); await form.waitForFunction(() => w.value === 'My own words.'); ok('editing in the panel updates the page', true);
await panel.click('#undo'); await panel.waitForTimeout(500);
const u = await form.evaluate(() => [n.value, w.value, c.value, s1.checked, ce.innerText.trim(), g2.value]); ok('undo', u.join('|') === '|||false||Already typed', u);
await panel.click('#fillAll'); await form.waitForFunction(() => n.value === 'Asha Rao' && w.value === 'My own words.' && s1.checked); ok('put all back on page', true);

// Close the panel, come back to the same form, and ask again
await panel.reload(); await panel.waitForSelector('#connection[data-state=ready]'); for (const q in asked) asked[q] = 3;
await go('apply.html'); await finished(); const later = await form.inputValue('#w');
ok('remembers after the panel is closed', later.startsWith('Version four') && !seen.includes(later), later);
control.stuck = true; await go('apply.html'); await finished(); control.stuck = false;
ok('a fresh form is never left blank because of a repeat', (await form.inputValue('#w')).startsWith('Version one') && /close to an earlier/.test((await state('Why do you want to work')).t));

await go('widgets.html'); await finished();
const g = await form.evaluate(() => ({ name: document.querySelector('input').value, day: document.querySelector('[role=radio][aria-checked=true]')?.ariaLabel, top: [...document.querySelectorAll('[role=checkbox][aria-checked=true]')].map((x) => x.ariaLabel), size: document.querySelector('[role=option][aria-selected=true]').dataset.value, idea: document.querySelector('textarea').value, gh: document.querySelector('shadow-box').shadowRoot.querySelector('input').value, other: document.querySelector('[aria-label="Other response"]').value }));
ok('Google Forms style widgets', g.name === 'Asha Rao' && g.day === 'Friday' && g.top.join() === 'Systems' && g.size === 'M' && g.idea.startsWith('Version') && g.other === '', g);
ok('shadow DOM', g.gh === 'https://github.com/asha', g.gh);

await go('react.html'); await finished();
const r = await form.evaluate(() => window.state); ok('React form and searchable dropdown', r.a.startsWith('Version') && r.b === 'Computer Science' && r.g === true, r);

control.stock = true; await go('react.html'); await finished(); control.stock = false;
ok('stock phrases get another try', (await form.evaluate(() => window.state.a)).startsWith('Version plain'));
await panel.evaluate(() => { const t = document.querySelector('#temperature'); t.value = 0.2; t.dispatchEvent(new Event('input')); }); const n0 = log.length; await go('react.html'); await finished();
ok('plain skips the extra step', !log.slice(n0).some((l) => l.format?.properties.angles));

const before = log.length; await go('quiz.html'); await panel.waitForSelector('#notice:not([hidden])');
ok('stays out of a graded quiz', /graded test/.test(await panel.textContent('#notice')) && log.length === before && await form.inputValue('textarea') === '');
await panel.screenshot({ path: shots + '/6-quiz.png' });

await panel.uncheck('#autofill'); await go('widgets.html'); await finished();
ok('review first mode leaves the page alone', await form.evaluate(() => document.querySelector('textarea').value) === '' && await panel.isVisible('#fillAll'));
control.delay = 60; await go('widgets.html'); await panel.waitForSelector('li[data-state=writing]'); await panel.waitForTimeout(300); await panel.click('#stop'); await finished(); control.delay = 2; ok('stop works', true);

await form.goto('http://localhost:4180/inner.html');
await form.evaluate(() => fetch('http://127.0.0.1:11434/api/tags', { mode: 'no-cors', method: 'POST', body: 'x' }).catch(() => {}));
const site2 = await ctx.newPage(); await site2.goto('http://localhost:4180/inner.html');
// A foreign website must still be refused by Ollama
await ctx.route('https://evil.example/', (rt) => rt.fulfill({ contentType: 'text/html', body: 'hi' })); await site2.goto('https://evil.example/');
const ev = await site2.evaluate(() => fetch('http://127.0.0.1:11434/api/tags').then((r) => r.status, () => 'blocked'));
ok('other websites gain no access to Ollama', ev === 'blocked' || ev === 403, ev); console.log('   website request:', ev, JSON.stringify(log.filter((l) => l.refused)));
ok('no errors in the panel', errors.length === 0, errors);
// ---- Gemini ----
const sentToGoogle = []; let geminiMode = 'ok'; let inFlight = 0, maxInFlight = 0;
await ctx.route('https://generativelanguage.googleapis.com/**', async (rt) => {
  const req = rt.request(); const auth = req.headers().authorization;
  if (auth !== 'Bearer good-key') return rt.fulfill({ status: 400, body: JSON.stringify([{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }]) });
  if (req.url().endsWith('/models')) return rt.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: ['models/gemini-2.5-flash', 'models/gemini-3.8-flash', 'models/gemini-embedding-001', 'models/gemini-3-pro-preview'].map((id) => ({ id })) }) });
  const body = JSON.parse(req.postData()); sentToGoogle.push(body);
  inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((r) => setTimeout(r, 150)); inFlight--;
  if (body.model === 'gemini-3-pro-preview' && ['none', 'minimal'].includes(body.reasoning_effort)) return rt.fulfill({ status: 400, body: JSON.stringify([{ error: { code: 400, message: 'Thinking level MINIMAL is not supported for this model. Please retry with other thinking level.', status: 'INVALID_ARGUMENT' } }]) });
  if (geminiMode === 'daily') return rt.fulfill({ status: 429, body: JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 250, quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier' } }) });
  const ask = body.messages.at(-1).content; let out;
  const schema = body.response_format?.json_schema?.schema;
  if (schema?.properties.angles) out = JSON.stringify({ angles: ['one common idea', 'a stranger idea', 'grandmother on route 21', 'timetables as promises'] });
  else if (schema) { const r = {}; for (const [k, v] of Object.entries(schema.properties)) r[k] = v.type === 'array' ? [] : (v.enum ? v.enum.find((o) => /India|Friday|^M$|Computer|Yes/.test(o)) || v.enum.at(-1) : 'ASK THE PERSON'); out = JSON.stringify(r); }
  else out = /last internship/.test(ask.split('Question:')[1]) ? 'NEED: internship details' : 'Gemini wrote this. I am [name], and my grandmother plans her week around route 21, which is why bus timetables matter to me.';
  const sse = out.match(/.{1,15}/gs).map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  rt.fulfill({ contentType: 'text/event-stream', body: sse });
});
await panel.click('#openDetails');
await panel.fill('#geminiKey', 'wrong-key'); await panel.waitForSelector('#geminiState[data-state=badkey]'); ok('a wrong key is reported', /didn't accept/.test(await panel.textContent('#geminiState')));
await panel.fill('#geminiKey', 'good-key'); await panel.waitForSelector('#geminiState[data-state=ready]'); await panel.screenshot({ path: shots + '/9-gemini-key.png' }); await panel.click('#closeDetails');
const groups = await panel.$$eval('#model optgroup', (gs) => gs.map((g) => [g.label, [...g.children].map((o) => o.textContent)]));
ok('Gemini models are listed under Qwen', JSON.stringify(groups) === JSON.stringify([['On this computer', ['qwen2.5:7b', 'qwen2.5-coder:7b']], ['Gemini, online', ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-3-pro-preview']]]), groups);
await panel.selectOption('#model', 'gemini:gemini-3.8-flash'); await panel.evaluate(() => { const t = document.querySelector('#temperature'); t.value = 1.2; t.dispatchEvent(new Event('input')); });
ok('the online note shows', await panel.isVisible('#onlineNote')); await panel.check('#autofill');
const ol = log.length; await go('apply.html'); await finished();
const gv = await form.evaluate(() => ({ n: n.value, email: f.email.value, w: w.value, c: c.value, fp: fp.value }));
ok('Gemini answers go on the page', gv.w.startsWith('Gemini wrote this') && gv.c === 'India' && log.length === ol, { gv, qwenCalls: log.length - ol });
ok('placeholders are filled back in here', gv.w.includes('I am Asha Rao,') && gv.n === 'Asha Rao' && gv.email === 'asha@example.com', gv.w);
const wire = JSON.stringify(sentToGoogle);
ok('name, email, phone and links never reach Google', !/Asha|asha@|98765|github\.com\/asha/.test(wire) && wire.includes('[name]'));
ok('slider and thinking setting reach Gemini', sentToGoogle.some((b) => b.temperature === 1.2) && sentToGoogle.every((b) => b.reasoning_effort === 'minimal'));
geminiMode = 'daily'; const ol2 = log.length; await go('react.html'); await finished(); geminiMode = 'ok';
ok('switches to Qwen when the daily limit is reached', (await form.evaluate(() => window.state.a)).startsWith('Version') && log.length > ol2 && /used up for today/.test(await panel.textContent('#notice')));
await panel.screenshot({ path: shots + '/10-gemini.png' });
await panel.selectOption('#model', 'gemini:gemini-3-pro-preview'); notice0: { const s0 = sentToGoogle.length; await go('react.html'); await finished();
  const tried = sentToGoogle.slice(s0).map((b) => b.reasoning_effort);
  ok('a model that refuses minimal thinking gets the next level, once', tried[0] === 'minimal' && tried.slice(1).every((t) => t === 'low') && tried.length > 2 && (await form.evaluate(() => window.state.a)).startsWith('Gemini wrote') && !(await panel.isVisible('#notice')), tried);
  ok('the working level is saved', (await panel.evaluate(() => chrome.storage.local.get('thinking'))).thinking['gemini-3-pro-preview'] === 'low'); }
// Fast mode
await panel.check('#fast');
ok('fast switches to a Flash model', await panel.inputValue('#model') === 'gemini:gemini-3.8-flash');
maxInFlight = 0; const f0 = sentToGoogle.length; const t0 = Date.now(); await go('apply.html'); await finished(); const fastMs = Date.now() - t0;
const fastSent = sentToGoogle.slice(f0);
ok('fast skips the idea step', !fastSent.some((b) => b.response_format?.json_schema.schema.properties.angles));
ok('fast writes three at once on Gemini', maxInFlight === 3, maxInFlight);
ok('fast sends a shorter page', fastSent.every((b) => b.messages.at(-1).content.split('<page>')[1].split('</page>')[0].length < 2100));
ok('seconds are shown', /, \d+\.\d s/.test(await panel.textContent('#list')));
console.log('   fast form took', fastMs, 'ms with', fastSent.length, 'requests');
await panel.screenshot({ path: shots + '/11-fast.png' });
await panel.uncheck('#fast');
await panel.selectOption('#model', 'ollama:qwen2.5:7b');

await panel.click('#openDetails'); await panel.click('#forget'); await panel.waitForTimeout(200);
ok('earlier answers can be forgotten', !(await panel.evaluate(() => chrome.storage.local.get('history'))).history); await panel.click('#closeDetails');
await panel.emulateMedia({ colorScheme: 'dark' }); await go('react.html'); await finished(); await panel.screenshot({ path: shots + '/7-dark.png' });
console.log(passed, 'passed on', ctx.browser()?.version() || '');
await ctx.close(); site.close(); ollama.close(); process.exit(0);
