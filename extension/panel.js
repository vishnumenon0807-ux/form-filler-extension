import { allowConnection, findModels, chat } from './lib/ollama.js';
import { geminiModels, geminiChat, LimitReached, KEY_PAGE } from './lib/gemini.js';
import { forOnline, hide, restore } from './lib/private.js';
import { PROFILE_FIELDS, lookUp } from './lib/profile.js';
import { looksLikeTest } from './lib/guard.js';
import { questionKey, closest, TOO_CLOSE, loadHistory, remember } from './lib/history.js';
import { styleOf, moodFor, writingRequest, cleanWriting, anglesRequest, rankAngles, stockPhrase, factsRequest, checkFact } from './lib/prompts.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};

const BATCH = 6;
const PLAIN = 0.35; // at or below this, answers are meant to be ordinary
const TRIES = 4; // how many times Rewrite looks for something new
let profile = {};
let settings = { temperature: 0.8, autofill: true, fast: true, model: '', geminiKey: '' };
let history = {};    // question -> every answer it has had
let local = { state: 'checking', models: [] };   // Ollama
let online = { state: 'none', models: [] };      // Gemini
let connected = false;
let fellBack = false; // Gemini's limit was reached during this run
let run = null;      // { tabId, page, items }
let stopper = null;  // AbortController while working

// ---- saved things ----

async function load() {
  const saved = await chrome.storage.local.get(['profile', 'settings']);
  profile = saved.profile || {};
  settings = { ...settings, ...saved.settings };
  history = await loadHistory();
}
const saveSettings = () => chrome.storage.local.set({ settings });
const saveProfile = () => chrome.storage.local.set({ profile });

// ---- connection ----

const HELP = {
  offline: () => [el('p', { textContent: 'Ollama isn\'t running on this computer. Open Ollama from the Start menu and this will connect by itself.' })],
  refused: () => [el('p', { textContent: 'Ollama is running but refused the connection. Reload this extension on the chrome://extensions page, then open this panel again.' })],
  noqwen: () => [el('p', {}, 'Ollama is running but has no Qwen model. In PowerShell, run ', el('code', { textContent: 'ollama pull qwen2.5:7b' }), '. This connects when the download finishes.')],
};
const WORDS = { offline: 'Not connected', refused: 'Connection refused', noqwen: 'No Qwen model' };

const GEMINI_WORDS = { badkey: 'Google didn\'t accept this key.', offline: 'Couldn\'t reach Gemini. Check your internet connection.', checking: 'Checking the key' };

async function connect() {
  local = await findModels();
  render();
  setTimeout(connect, local.state === 'ready' ? 15000 : 3000);
}

async function checkGemini() {
  const key = settings.geminiKey.trim();
  if (!key) online = { state: 'none', models: [] };
  else {
    online = { state: 'checking', models: [] };
    render();
    online = await geminiModels(key);
    if (key !== settings.geminiKey.trim()) return; // typed again meanwhile
  }
  render();
}

const picked = () => {
  const [where, ...rest] = ($('model').value || '').split(':');
  return { where, model: rest.join(':') };
};

function render() {
  const choices = [
    ...(local.state === 'ready' ? [['On this computer', local.models.map((m) => [`ollama:${m}`, m.replace(/:latest$/, '')])]] : []),
    ...(online.state === 'ready' ? [['Gemini, online', online.models.map((m) => [`gemini:${m}`, m])]] : []),
  ];
  const values = choices.flatMap(([, list]) => list.map(([v]) => v));
  const saved = settings.model.includes(':') && /^(ollama|gemini):/.test(settings.model) ? settings.model : `ollama:${settings.model}`;
  if (values.join() !== [...$('model').options].map((o) => o.value).join()) {
    const pick = values.includes(saved) ? saved : values[0];
    queueMicrotask(preferFlash);
    $('model').replaceChildren(...choices.map(([label, list]) => el('optgroup', { label }, ...list.map(([value, text]) => el('option', { value, textContent: text, selected: value === pick })))));
  }
  connected = values.length > 0;
  const { where } = picked();
  const state = !connected ? local.state : where === 'gemini' ? 'ready' : local.state;
  $('connection').dataset.state = state;
  $('connectionText').textContent = connected ? 'Connected to' : WORDS[local.state] || 'Looking for Qwen';
  $('help').replaceChildren(...(connected ? [] : HELP[local.state]?.() || []));
  $('help').hidden = connected || !HELP[local.state];
  $('model').hidden = !connected;
  $('onlineNote').hidden = where !== 'gemini';
  $('geminiState').textContent = online.state === 'ready' ? 'Key works. Pick a Gemini model in the list at the top of the panel.' : GEMINI_WORDS[online.state] ?? '';
  $('geminiState').dataset.state = online.state;
  if (!stopper) $('go').disabled = !connected;
}

// One request to whichever model is picked. If Gemini's free limit runs out,
// the rest of the form is written by Qwen, when Qwen is available.
async function ask(request, onText) {
  const { where, model } = picked();
  if (where !== 'gemini' || fellBack) {
    const qwen = where === 'ollama' ? model : local.models[0];
    if (!qwen || local.state !== 'ready') throw new Error('Gemini\'s free limit is used up for now, and Qwen isn\'t running. Start Ollama, or try again later.');
    return chat({ model: qwen, ...request, signal: stopper.signal, onText });
  }
  const safe = (t) => restore(t, profile);
  const send = () => geminiChat({ model, key: settings.geminiKey.trim(), ...request, signal: stopper.signal, onText: onText && ((t) => onText(safe(t))) });
  try {
    return safe(await send());
  } catch (e) {
    if (!(e instanceof LimitReached)) throw e;
    if (!e.daily && e.wait && e.wait <= 40) {
      notice(`Gemini allows only a few requests a minute on the free plan. Waiting ${Math.ceil(e.wait)} seconds.`);
      await new Promise((r) => setTimeout(r, e.wait * 1000 + 500));
      notice('');
      try { return safe(await send()); } catch (again) { if (!(again instanceof LimitReached)) throw again; }
    }
    if (local.state !== 'ready') throw new Error(e.daily ? 'Gemini\'s free limit for today is used up. It resets at about 1:30 pm (12:30 pm from March to November). Start Ollama to keep going with Qwen.' : 'Gemini\'s free limit is used up for now. Wait a minute, or start Ollama to keep going with Qwen.');
    fellBack = true;
    notice(`Gemini's free limit is used up ${e.daily ? 'for today' : 'for now'}, so the rest of this form is being written by ${local.models[0]}.`);
    return chat({ model: local.models[0], ...request, signal: stopper.signal, onText });
  }
}

// Your name, contact details and links stay here when Gemini is picked.
const isOnline = () => picked().where === 'gemini' && !fellBack;
const sentProfile = () => (isOnline() ? forOnline(profile) : profile);
// Fast mode sends less of the page, which Gemini and Qwen read quicker.
const sentPage = () => {
  const page = settings.fast ? { ...run.page, text: run.page.text.slice(0, 2000) } : run.page;
  return isOnline() ? { ...page, text: hide(page.text, profile), title: hide(page.title, profile) } : page;
};
// Ollama answers one request at a time, so only Gemini gets several at once.
const atOnce = () => (settings.fast && isOnline() ? 3 : 1);

async function inParallel(items, n, work) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  });
  const results = await Promise.allSettled(lanes.map((l) => l.catch((e) => { stopper?.abort(); throw e; })));
  const failed = results.find((r) => r.status === 'rejected' && r.reason?.name !== 'AbortError') || results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

// Fast mode with Gemini uses a Flash model, which answers in a second or two.
function preferFlash() {
  const { where, model } = picked();
  if (!settings.fast || where !== 'gemini' || /flash/.test(model)) return;
  const flash = online.models.find((m) => /flash/.test(m) && !/lite/.test(m)) || online.models.find((m) => /flash/.test(m));
  if (!flash) return;
  $('model').value = `gemini:${flash}`;
  settings.model = $('model').value;
  saveSettings();
  render();
}
const sentList = (list) => (isOnline() ? list.map((t) => hide(t, profile)) : list);

// ---- details form ----

function buildDetails() {
  $('detailFields').replaceChildren(...PROFILE_FIELDS.map(([key, label]) => {
    const input = el('input', { value: profile[key] || '', id: `d-${key}`, autocomplete: 'off' });
    input.addEventListener('input', () => { profile[key] = input.value; saveProfile(); });
    return el('label', { className: 'field' }, el('span', { textContent: label }), input);
  }));
  $('about').value = profile.about || '';
  $('geminiKey').value = settings.geminiKey || '';
  $('keyLink').href = KEY_PAGE;
}
$('about').addEventListener('input', () => { profile.about = $('about').value; saveProfile(); });
$('loadFile').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  if (!file) return;
  const text = (await file.text()).trim();
  $('about').value = [$('about').value.trim(), text].filter(Boolean).join('\n\n');
  profile.about = $('about').value;
  saveProfile();
  $('file').value = '';
});
function showDetails(open) {
  $('details').hidden = !open;
  $('work').hidden = open;
  $('footer').hidden = open || !run?.items.length;
  $('openDetails').setAttribute('aria-expanded', open);
  $('openDetails').textContent = open ? 'Back to form' : 'Settings';
}
$('openDetails').addEventListener('click', () => showDetails($('details').hidden));
$('forget').addEventListener('click', async () => {
  history = {};
  await chrome.storage.local.remove('history');
  run?.items.forEach((i) => { i.earlier = []; showVersions(i); });
  $('forget').textContent = 'Earlier answers forgotten';
  setTimeout(() => { $('forget').textContent = 'Forget earlier answers'; }, 2500);
});
$('closeDetails').addEventListener('click', () => showDetails(false));

// ---- controls ----

function showTemperature() {
  $('temperature').value = settings.temperature;
  $('tempNumber').textContent = Number(settings.temperature).toFixed(1);
  const word = moodFor(settings.temperature)[1];
  $('tempWord').textContent = word;
  $('temperature').setAttribute('aria-valuetext', `${settings.temperature}, ${word}`);
}
$('temperature').addEventListener('input', () => { settings.temperature = +$('temperature').value; showTemperature(); saveSettings(); });
$('autofill').addEventListener('change', () => { settings.autofill = $('autofill').checked; saveSettings(); });
$('fast').addEventListener('change', () => { settings.fast = $('fast').checked; saveSettings(); preferFlash(); });
$('model').addEventListener('change', () => { settings.model = $('model').value; fellBack = false; saveSettings(); render(); });
let keyTimer;
$('geminiKey').addEventListener('input', () => {
  settings.geminiKey = $('geminiKey').value.trim();
  saveSettings();
  clearTimeout(keyTimer);
  keyTimer = setTimeout(checkGemini, 600);
});

function notice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}

// ---- talking to the page ----

async function inPage(item, method, ...args) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: run.tabId, frameIds: [item.frameId] },
      func: (m, a) => globalThis.__formFiller?.[m](...a) ?? { ok: false, why: 'gone' },
      args: [method, args],
    });
    return r?.result ?? { ok: false, why: 'gone' };
  } catch {
    return { ok: false, why: 'gone' };
  }
}

async function readPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('Open the page with the form first.');
  const target = { tabId: tab.id, allFrames: true };
  let frames;
  try {
    await chrome.scripting.executeScript({ target, files: ['page.js'] });
    frames = await chrome.scripting.executeScript({ target, func: () => globalThis.__formFiller.scan() });
  } catch {
    throw new Error('Chrome doesn\'t let extensions read this page. That covers its own settings pages, the Web Store and PDFs. Open the form in a normal tab.');
  }
  frames = frames.filter((f) => f.result);
  const top = frames.find((f) => f.result.top)?.result || frames[0]?.result;
  const formFrames = frames.filter((f) => f.result.top || f.result.fields.length);
  return {
    tabId: tab.id,
    page: { url: top?.url || '', title: top?.title || 'This page', text: formFrames.map((f) => f.result.text).join('\n') },
    test: formFrames.map((f) => looksLikeTest(f.result)).find((t) => t.test),
    items: formFrames.flatMap((f) => f.result.fields.map((field) => ({ ...field, frameId: f.frameId }))),
  };
}

// ---- one question in the list ----

const LEFT_WHY = { private: 'Passwords, codes, ID and payment numbers are never filled in', agreement: 'Yours to read and tick', file: 'Choose the file yourself' };
const hasValue = (v) => (Array.isArray(v) ? v.length > 0 : !!String(v ?? '').trim());

function grow(t) { t.style.height = 'auto'; t.style.height = `${Math.max(26, t.scrollHeight)}px`; }

function buildItem(item) {
  const li = el('li');
  const question = el('button', { className: 'question', textContent: item.label, title: 'Show on the page' });
  question.addEventListener('click', () => inPage(item, 'show', item.id));
  const slot = el('div');
  const state = el('span', { className: 'state' });
  const again = el('button', { className: 'quiet', textContent: 'Rewrite', hidden: true });
  again.addEventListener('click', () => rewrite(item));
  const back = el('button', { className: 'quiet', textContent: '‹', ariaLabel: 'Earlier answer', title: 'Earlier answer' });
  const next = el('button', { className: 'quiet', textContent: '›', ariaLabel: 'Later answer', title: 'Later answer' });
  const place = el('span');
  back.addEventListener('click', () => step(item, -1));
  next.addEventListener('click', () => step(item, 1));
  const versions = el('span', { className: 'versions', hidden: true }, back, place, next);
  li.append(question, slot, el('div', { className: 'meta' }, state, el('span', { className: 'actions' }, versions, again)));
  item.key = questionKey(run.page.url, item);
  Object.assign(item, { li, slot, stateEl: state, again, versions, back, next, place, earlier: history[item.key]?.answers || [] });
  return li;
}

function setState(item, name, text) {
  item.state = name;
  item.li.dataset.state = name;
  item.stateEl.textContent = text;
  item.again.hidden = item.style !== 'writing' || name === 'writing' || name === 'waiting';
  item.again.textContent = hasValue(item.answer) ? 'Rewrite' : 'Try again';
  showVersions(item);
  summarise();
}

// "2 of 5" with arrows, to go back to any answer this question has had
function showVersions(item) {
  const at = item.earlier.indexOf(item.answer);
  const total = item.earlier.length;
  item.versions.hidden = item.style !== 'writing' || ['writing', 'waiting'].includes(item.state) || !total || (total === 1 && at === 0);
  item.place.textContent = at >= 0 ? `${at + 1} of ${total}` : `${total} earlier`;
  item.back.disabled = at === 0;
  item.next.disabled = at < 0 || at === total - 1;
}

async function step(item, by) {
  if (stopper) return;
  const at = item.earlier.indexOf(item.answer);
  const answer = item.earlier[at < 0 ? item.earlier.length - 1 : at + by];
  if (answer === undefined) return;
  item.answer = answer;
  item.unsure = item.similar = false;
  showAnswer(item);
  if (settings.autofill) await put(item); else setState(item, 'ready', 'Ready');
}

const keep = (item, answer) => { item.earlier = remember(history, item.key, answer); };

function showAnswer(item) {
  const { kind, options } = item;
  if (kind === 'multi') {
    const boxes = options.map((o) => {
      const box = el('input', { type: 'checkbox', checked: (item.answer || []).includes(o) });
      box.addEventListener('change', () => edited(item, options.filter((_, i) => boxes[i].checked)));
      return box;
    });
    item.slot.replaceChildren(el('div', { className: 'ticks' }, ...options.map((o, i) => el('label', {}, boxes[i], o))));
  } else if (options?.length) {
    const sel = el('select', { className: 'answer', ariaLabel: item.label }, el('option', { value: '', textContent: '' }), ...options.map((o) => el('option', { value: o, textContent: o, selected: o === item.answer })));
    sel.addEventListener('change', () => edited(item, sel.value));
    item.slot.replaceChildren(sel);
  } else {
    let t = item.slot.querySelector('textarea');
    if (!t) {
      t = el('textarea', { className: 'answer', rows: 1, ariaLabel: item.label, spellcheck: true });
      t.addEventListener('input', () => grow(t));
      t.addEventListener('change', () => edited(item, t.value));
      item.slot.replaceChildren(t);
    }
    t.value = item.answer || '';
    grow(t);
  }
}

async function edited(item, value) {
  item.answer = value;
  item.unsure = item.similar = false;
  if (!hasValue(value)) return setState(item, 'need', 'Needs an answer from you');
  if (item.style === 'writing') keep(item, value);
  if (settings.autofill) await put(item); else setState(item, 'ready', 'Ready');
}

const WHY_NOT = { gone: 'This question is no longer on the page. Read the page again.', nomatch: 'The page didn\'t accept this. Fill it in by hand.', blocked: 'Left for you' };

async function put(item) {
  const r = await inPage(item, 'fill', item.id, item.answer);
  item.filled = item.filled || r.ok;
  if (!r.ok) setState(item, 'failed', WHY_NOT[r.why]);
  else if (item.similar) setState(item, 'check', 'On the page, close to an earlier answer');
  else if (item.unsure) setState(item, 'check', 'On the page, check this one');
  else setState(item, 'done', 'On the page');
}

async function settle(item, result) {
  if (result.need) {
    item.answer = item.kind === 'multi' ? [] : '';
    showAnswer(item);
    setState(item, 'need', `Needs you: ${result.need}`);
    return;
  }
  item.answer = result.answer;
  item.unsure = !!result.unsure;
  showAnswer(item);
  if (settings.autofill) await put(item);
  else if (item.similar) setState(item, 'check', 'Ready, close to an earlier answer');
  else setState(item, item.unsure ? 'check' : 'ready', item.unsure ? 'Ready, check this one' : 'Ready');
}

function summarise() {
  if (!run) return;
  const count = (s) => run.items.filter((i) => s.includes(i.state)).length;
  const bits = [];
  const on = count(['done']) + run.items.filter((i) => i.state === 'check' && i.filled).length;
  const ready = count(['ready']) + run.items.filter((i) => i.state === 'check' && !i.filled).length;
  const need = count(['need', 'failed']);
  const kept = count(['kept']);
  const waiting = count(['waiting', 'writing']);
  if (on) bits.push(`${on} on the page`);
  if (ready) bits.push(`${ready} ready`);
  if (waiting) bits.push(`${waiting} to go`);
  if (need) bits.push(`${need} ${need === 1 ? 'needs' : 'need'} you`);
  if (kept) bits.push(`${kept} already filled in`);
  $('summary').textContent = bits.join(', ');
  $('footer').hidden = !$('details').hidden || !!stopper || !(on || ready);
  $('fillAll').hidden = !ready;
  $('undo').hidden = !run.items.some((i) => i.filled);
}

// ---- writing answers ----

const friendly = (e) => e.message || 'Something went wrong. Try again.';

// At the Plain end of the slider this step is skipped, which is also faster.
async function findAngles(item) {
  if (settings.temperature <= PLAIN) return [];
  setState(item, 'writing', 'Looking for an angle');
  const raw = await ask(anglesRequest({ field: item, page: sentPage(), profile: sentProfile(), temperature: settings.temperature, earlier: sentList(item.earlier) }));
  return rankAngles(raw, settings.temperature, item.usedAngles);
}

// Writes an answer and compares it with every earlier one. If it's too close,
// Qwen is shown what it just wrote and asked again, a little more freely.
async function write(item) {
  const before = { answer: item.answer, state: item.state, text: item.stateEl.textContent };
  item.before = hasValue(before.answer) ? before : null;
  const avoid = [...item.earlier];
  let best = null;
  let avoidPhrase = '';
  const started = performance.now();
  const angles = settings.fast ? [] : await findAngles(item);
  setState(item, 'writing', 'Writing');
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const angle = angles[attempt] || '';
    if (attempt) setState(item, 'writing', avoidPhrase ? 'Too ordinary, trying again' : 'Too close to an earlier answer, trying again');
    const temperature = Math.min(2, +(settings.temperature + attempt * 0.25).toFixed(2));
    item.answer = '';
    showAnswer(item);
    const raw = await ask(
      writingRequest({ field: item, page: sentPage(), profile: sentProfile(), temperature, earlier: sentList(avoid), angle, avoidPhrase, fast: settings.fast }),
      (t) => { if (!/^\W*N(E(E(D)?)?)?\b/.test(t) || t.length > 12 && !/^\W*NEED/i.test(t)) { item.answer = t.trimStart(); showAnswer(item); } },
    );
    const result = cleanWriting(raw, item);
    if (result.need) {
      if (best || item.before) break;
      return settle(item, result);
    }
    if (angle) (item.usedAngles ||= []).push(angle);
    const score = closest(result.answer, item.earlier);
    const stock = settings.temperature > PLAIN ? stockPhrase(result.answer) : '';
    // a new answer with a stock phrase still beats a repeat
    if (!best || score < TOO_CLOSE || score < best.score) best = { ...result, score };
    if (score < TOO_CLOSE && (!stock || avoidPhrase)) break; // one extra try for wording
    avoidPhrase = score < TOO_CLOSE ? stock : '';
    if (score >= TOO_CLOSE) avoid.push(result.answer);
  }
  const repeat = !best || best.score >= TOO_CLOSE;
  if (repeat && item.before) {
    putBack(item);
    return notice(`Qwen couldn't come up with a new answer to "${item.label.slice(0, 80)}", so your last one is still there. Raise the temperature and press Rewrite again.`);
  }
  item.before = null;
  item.similar = repeat; // an empty box is worse than a familiar answer
  keep(item, best.answer);
  await settle(item, best);
  if (['done', 'ready', 'check'].includes(item.state)) item.stateEl.textContent += `, ${((performance.now() - started) / 1000).toFixed(1)} s`;
}

// Return to the answer that was there before a rewrite that didn't finish.
function putBack(item) {
  item.answer = item.before?.answer || (item.kind === 'multi' ? [] : '');
  showAnswer(item);
  if (item.before) setState(item, item.before.state, item.before.text);
}

async function decide(batch) {
  batch.forEach((i) => setState(i, 'writing', i.style === 'choice' ? 'Choosing' : 'Looking up'));
  const fields = batch.map((f, i) => ({ ...f, key: `q${i + 1}` }));
  const raw = await ask(factsRequest({ fields, page: sentPage(), profile: sentProfile() }));
  let answers = {};
  try { answers = JSON.parse(raw); } catch { /* cut short: each one is handed back below */ }
  for (const [i, item] of batch.entries()) await settle(item, checkFact(fields[i], answers[fields[i].key], profile));
}

function busy(on) {
  stopper = on ? new AbortController() : null;
  $('go').hidden = on;
  $('stop').hidden = !on;
  $('go').disabled = !connected;
  $('go').textContent = run ? 'Read page again' : 'Read page and write answers';
  summarise();
}

async function guarded(work) {
  busy(true);
  try {
    await work();
  } catch (e) {
    if (e.name !== 'AbortError') notice(friendly(e));
  } finally {
    run?.items.filter((i) => ['waiting', 'writing'].includes(i.state)).forEach((i) => {
      putBack(i);
      if (!hasValue(i.answer)) setState(i, 'need', 'Not written yet');
      i.before = null;
    });
    busy(false);
  }
}

function start() {
  if (stopper) return;
  fellBack = false;
  notice('');
  guarded(readAndAnswer);
}

async function readAndAnswer() {
  const found = await readPage();

  if (found.test) {
    run = null;
    $('results').hidden = true;
    $('footer').hidden = true;
    return notice(`This looks like a graded test (it has ${found.test.found.slice(0, 2).join(' and ')}), so no answers were written. Form Filler is for applications, sign-ups and surveys.`);
  }

  const blocked = found.items.filter((i) => i.blocked);
  run = { ...found, items: found.items.filter((i) => !i.blocked) };
  $('pageTitle').textContent = run.page.title;
  $('list').replaceChildren(...run.items.map(buildItem));
  $('left').replaceChildren(...blocked.map((i) => el('li', {}, i.label, el('span', { textContent: LEFT_WHY[i.blocked] }))));
  $('leftWrap').hidden = !blocked.length;
  $('results').hidden = !found.items.length;
  if (!run.items.length) {
    notice(found.items.length ? 'Everything on this form is something only you should fill in.' : 'No form found on this page. If it opens after a button like Apply, press that first, then read the page again.');
    if (!found.items.length) run = null;
    return;
  }

  const toWrite = [];
  const toDecide = [];
  const quick = [];
  for (const item of run.items) {
    item.style = styleOf(item);
    if (hasValue(item.current)) {
      item.answer = item.current;
      showAnswer(item);
      setState(item, 'kept', 'Already filled in, left as it was');
      continue;
    }
    setState(item, 'waiting', 'Waiting');
    const hit = lookUp(item, profile);
    if (hit?.value) { item.style = 'fact'; quick.push([item, { answer: hit.value }]); }
    else if (hit && !item.options?.length) { item.style = 'fact'; quick.push([item, { need: 'add it to My details' }]); }
    else if (item.style === 'writing') toWrite.push(item);
    else toDecide.push(item);
  }
  for (const [item, result] of quick) await settle(item, result);
  for (const item of toDecide.filter((i) => i.kind === 'combo')) {
    const options = await inPage(item, 'readCombo', item.id);
    if (Array.isArray(options) && options.length) item.options = options;
  }
  const batches = [];
  for (let i = 0; i < toDecide.length; i += BATCH) batches.push(toDecide.slice(i, i + BATCH));
  await inParallel(batches, atOnce(), decide);
  await inParallel(toWrite, atOnce(), write);
}

async function rewrite(item) {
  if (stopper || !connected) return;
  notice('');
  if (hasValue(item.answer)) keep(item, item.answer);
  await guarded(() => write(item));
}

$('go').addEventListener('click', start);
$('stop').addEventListener('click', () => stopper?.abort());
$('fillAll').addEventListener('click', async () => {
  for (const item of run.items) if (hasValue(item.answer) && (item.state === 'ready' || (item.state === 'check' && !item.filled))) await put(item);
});
$('undo').addEventListener('click', async () => {
  let stuck = 0;
  for (const item of run.items.filter((i) => i.filled)) {
    const r = await inPage(item, 'undo', item.id);
    if (!r.ok) { stuck++; continue; }
    item.filled = false;
    setState(item, 'ready', 'Taken off the page');
  }
  if (stuck) notice(`${stuck} ${stuck === 1 ? 'answer' : 'answers'} couldn't be undone. Clear ${stuck === 1 ? 'it' : 'them'} on the page.`);
});

await load();
buildDetails();
checkGemini();
showTemperature();
$('autofill').checked = settings.autofill;
$('fast').checked = settings.fast;
$('go').disabled = true;
await allowConnection();
connect();
