// Runs inside the web page (and inside each iframe). It finds the questions,
// describes them to the side panel, and types the answers back in.
// Injected only when you press a button in the panel, never on its own.

(() => {
  if (globalThis.__formFiller) return;

  const TEXT_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', 'search', 'date', 'month', 'week', 'time', 'datetime-local', '']);
  const WEAK_LABEL = /^(your answer|enter your answer|type your answer|answer|single line text|multi ?line text|type here|text|choose|select|select\.{3}|please select|required)\.?$/i;
  const CONTROLS = 'input:not([type=hidden]), textarea, select, [contenteditable=""], [contenteditable=true], [role=radio], [role=checkbox], [role=listbox], [role=combobox], [role=textbox]';

  // Things the extension never fills in. They show up in the panel as "left for you".
  const SECRET = /\b(password|passcode|otp|one[- ]time (code|password)|verification code|captcha|cvv|cvc|card (number|no)|credit card|debit card|expiry date|account (number|no)|ifsc|iban|routing number|upi (id|pin)|aadhaa?r|pan (number|no|card)|passport (number|no)|social security|ssn|driving licen[cs]e|voter id)\b/i;
  const AGREEMENT = /\b(i (hereby )?(agree|accept|consent|confirm|certify|declare|acknowledge|authori[sz]e|understand)|terms (and|&) conditions|terms of (use|service)|privacy policy)\b/i;

  const registry = new Map(); // id -> { field, els, before }
  let counter = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/[\u200b\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
  const tidyLabel = (s) => clean(s).replace(/\s*\*+\s*$/, '').replace(/^\*+\s*/, '').replace(/\s*\((required|optional)\)\s*$/i, '').slice(0, 600);

  function textOf(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) return clean(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.tagName)) return '';
    return clean(node.innerText ?? node.textContent);
  }

  // querySelectorAll that also looks inside shadow roots
  function deepAll(selector, root = document) {
    const found = [...root.querySelectorAll(selector)];
    for (const el of root.querySelectorAll('*')) {
      const shadow = globalThis.chrome?.dom?.openOrClosedShadowRoot ? safeShadow(el) : el.shadowRoot;
      if (shadow) found.push(...deepAll(selector, shadow));
    }
    return found;
  }
  function safeShadow(el) {
    try { return chrome.dom.openOrClosedShadowRoot(el); } catch { return null; }
  }

  function onScreen(el) {
    if (!el?.isConnected) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    return r.right + scrollX > 0 && r.bottom + scrollY > 0;
  }

  // Hidden inputs are often traps for bots, or pages trying to collect extra
  // details. Only fields you can see are ever read or filled.
  function usable(el) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[inert], [aria-hidden=true]')) return false;
    if (el.readOnly && el.getAttribute('role') !== 'combobox') return false;
    if (onScreen(el)) return true;
    const type = (el.type || '').toLowerCase();
    if (type === 'radio' || type === 'checkbox') return [...(el.labels || [])].some(onScreen) || onScreen(el.parentElement);
    if (el.getAttribute('role') === 'combobox') return onScreen(el.parentElement?.parentElement || el.parentElement);
    return false;
  }

  function byIds(el, attr) {
    const root = el.getRootNode();
    return clean((el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)
      .map((id) => textOf(root.getElementById?.(id) || document.getElementById(id))).join(' '));
  }

  // Walk outwards collecting the text that sits just before a field.
  function nearbyText(el, own) {
    let node = el;
    for (let depth = 0; depth < 8 && node && node !== document.body; depth++) {
      const parts = [];
      let sib = node.previousSibling;
      while (sib) {
        if (sib.nodeType === Node.ELEMENT_NODE && (sib.matches(CONTROLS) || sib.querySelector(CONTROLS))) {
          return parts.length ? parts.join(' ') : '';
        }
        const t = textOf(sib);
        if (t) {
          parts.unshift(t);
          const isTitle = sib.nodeType === Node.ELEMENT_NODE && (sib.matches('h1,h2,h3,h4,h5,h6,legend,label,[role=heading]') || sib.querySelector('h1,h2,h3,h4,h5,h6,legend,label,[role=heading]'));
          if (isTitle || parts.length === 2) break;
        }
        sib = sib.previousSibling;
      }
      const joined = parts.join(' ');
      if (joined && !WEAK_LABEL.test(joined)) return joined;
      const parent = node.parentElement;
      if (!parent) break;
      const others = [...parent.querySelectorAll(CONTROLS)].filter((c) => !own.includes(c) && !own.some((o) => o.contains(c) || c.contains(o)));
      if (others.length) return '';
      node = parent;
    }
    return '';
  }

  const humanise = (s) => clean((s || '').replace(/\[\]|\[|\]|[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));

  function labelOf(el, own = [el]) {
    const tries = [
      () => byIds(el, 'aria-labelledby'),
      () => clean([...(el.labels || [])].map((l) => labelWithoutControls(l)).join(' ')),
      () => el.getAttribute('aria-label'),
      () => nearbyText(el, own),
      () => el.getAttribute('placeholder') || el.getAttribute('data-placeholder'),
      () => el.getAttribute('title'),
      () => humanise(el.name || el.id),
    ];
    for (const t of tries) {
      const label = tidyLabel(t());
      if (label && !WEAK_LABEL.test(label)) return label;
    }
    return '';
  }

  function labelWithoutControls(label) {
    if (!label.querySelector('select, textarea')) return textOf(label);
    const copy = label.cloneNode(true);
    copy.querySelectorAll('select, textarea, input').forEach((n) => n.remove());
    return clean(copy.textContent);
  }

  function groupLabel(els) {
    const first = els[0];
    const box = first.closest('[role=radiogroup], [role=group], fieldset');
    if (box) {
      const legend = box.querySelector(':scope > legend');
      const l = tidyLabel(byIds(box, 'aria-labelledby') || box.getAttribute('aria-label') || textOf(legend));
      if (l && !WEAK_LABEL.test(l)) return l;
    }
    const item = first.closest('[role=listitem]');
    const heading = item?.querySelector('[role=heading]');
    if (heading) return tidyLabel(textOf(heading));
    // climb to the smallest element that holds the whole group
    let common = first;
    while (common.parentElement && !els.every((e) => common.contains(e))) common = common.parentElement;
    if (els.length === 1) common = first.labels?.[0]?.contains(first) ? first.labels[0] : first;
    const inside = common !== first ? leadingText(common, els[0]) : '';
    return tidyLabel(inside || nearbyText(common, els) || humanise(first.name));
  }

  // Text inside `box` that comes before the first option.
  function leadingText(box, first) {
    const out = [];
    for (const child of box.childNodes) {
      if (child.contains?.(first) || (first.labels && [...first.labels].includes(child))) break;
      const t = textOf(child);
      if (t) out.push(t);
    }
    return out.slice(-2).join(' ');
  }

  function optionLabel(el) {
    const fromLabel = clean([...(el.labels || [])].map(textOf).join(' '));
    if (fromLabel) return fromLabel;
    const aria = clean(el.getAttribute('aria-label') || byIds(el, 'aria-labelledby') || el.getAttribute('data-value') || el.getAttribute('data-answer-value'));
    if (aria) return aria;
    const own = textOf(el);
    if (own) return own;
    let sib = el.nextSibling;
    while (sib && !textOf(sib) && !(sib.nodeType === 1 && sib.matches(CONTROLS))) sib = sib.nextSibling;
    return textOf(sib) || clean(el.value);
  }

  function sectionOf(el) {
    const legend = el.closest('fieldset')?.querySelector(':scope > legend');
    if (legend) return textOf(legend).slice(0, 120);
    const heads = [...document.querySelectorAll('h1,h2,h3,h4')].filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    return heads.length ? textOf(heads.at(-1)).slice(0, 120) : '';
  }

  const isRequired = (el) => el.required || el.getAttribute('aria-required') === 'true' || !!el.closest('[aria-required=true]');

  function add(list, field, els) {
    const key = els[0];
    for (const [id, entry] of registry) if (entry.els[0] === key) { field.id = id; entry.els = els; entry.field = field; list.push(field); return; }
    field.id = `f${++counter}`;
    registry.set(field.id, { field, els, before: undefined });
    list.push(field);
  }

  function blockReason(label, el, kind) {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/(^| )cc-|one-time-code|password/.test(ac) || SECRET.test(label) || SECRET.test(humanise(el.name || ''))) return 'private';
    if ((kind === 'check' || kind === 'multi') && AGREEMENT.test(label)) return 'agreement';
    return '';
  }

  function scan() {
    const fields = [];
    const done = new Set();

    for (const el of deepAll(CONTROLS + ', input[type=file], input[type=password]')) {
      if (done.has(el)) continue;
      const tag = el.tagName;
      const role = el.getAttribute('role');
      const type = tag === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';

      if (type === 'password' || type === 'file') {
        if (type === 'password' ? usable(el) : true) {
          done.add(el);
          const label = labelOf(el) || (type === 'file' ? 'File upload' : 'Password');
          add(fields, { kind: type, label, blocked: type === 'file' ? 'file' : 'private' }, [el]);
        }
        continue;
      }

      // Radio buttons and checkboxes, real ones or ones built from divs
      const isRadio = type === 'radio' || (role === 'radio' && tag !== 'INPUT');
      const isCheck = type === 'checkbox' || ((role === 'checkbox' || role === 'switch') && tag !== 'INPUT');
      if (isRadio || isCheck) {
        if (!usable(el)) continue;
        const same = isRadio ? '[role=radio], input[type=radio]' : '[role=checkbox], input[type=checkbox]';
        let group;
        if (tag === 'INPUT' && el.name) {
          const root = el.form || el.getRootNode();
          group = [...root.querySelectorAll(`input[type=${type}]`)].filter((o) => o.name === el.name && o.form === el.form);
        } else {
          const box = el.closest(isRadio ? '[role=radiogroup], fieldset, [role=listitem]' : '[role=group], fieldset, [role=list], [role=listitem]');
          group = box ? [...box.querySelectorAll(same)] : [el];
        }
        if (isCheck && group.length === 1) {
          // Checkbox names like skills_1, skills_2 still belong together
          const box = el.closest('[role=group], fieldset');
          if (box) {
            const all = [...box.querySelectorAll(same)];
            if (all.length > 1) group = all;
          }
        }
        group = group.filter((o) => !done.has(o) && usable(o));
        group.forEach((o) => done.add(o));
        if (!group.length) continue;
        const checked = (o) => (o.tagName === 'INPUT' ? o.checked : o.getAttribute('aria-checked') === 'true');
        if (isCheck && group.length === 1) {
          const label = tidyLabel(optionLabel(el)) || groupLabel(group);
          add(fields, { kind: 'check', label, section: sectionOf(el), options: ['Yes', 'No'], current: checked(el) ? 'Yes' : '', required: isRequired(el), blocked: blockReason(label, el, 'check') }, group);
        } else {
          const label = groupLabel(group);
          const options = group.map(optionLabel);
          const current = group.filter(checked).map(optionLabel);
          const kind = isRadio ? 'single' : 'multi';
          add(fields, { kind, label, section: sectionOf(el), options, current: isRadio ? current[0] || '' : current, required: isRequired(el), blocked: blockReason(label, el, kind) }, group);
        }
        continue;
      }

      if (!usable(el)) continue;
      // The "Other: ____" box that belongs to a list of options
      if (el.closest('[role=radiogroup], [role=radio], [role=checkbox]') && tag === 'INPUT') { done.add(el); continue; }
      // Search boxes and wrappers around another control
      if (type === 'search' || el.closest('[role=search]')) continue;
      if (role === 'combobox' && tag !== 'INPUT' && el.querySelector('input:not([type=hidden])')) continue;
      if (role === 'listbox' && deepAll('[role=combobox]').some((c) => c.getAttribute('aria-controls') === el.id && el.id)) continue;

      done.add(el);
      const label = labelOf(el);
      if (!label) continue;
      const base = {
        label, section: sectionOf(el), help: byIds(el, 'aria-describedby').slice(0, 300),
        required: isRequired(el),
      };

      if (tag === 'SELECT') {
        const opts = [...el.options].filter((o) => !o.disabled);
        const real = opts.filter((o) => o.value !== '' && !/^(-+|(please )?(select|choose)\b.*)$/i.test(clean(o.text)));
        const picked = [...el.selectedOptions].filter((o) => real.includes(o) && (el.multiple || o.index > 0)).map((o) => clean(o.text));
        add(fields, { ...base, kind: el.multiple ? 'multi' : 'single', options: real.map((o) => clean(o.text)), current: el.multiple ? picked : picked[0] || '', blocked: blockReason(label, el, '') }, [el]);
      } else if (role === 'listbox') {
        const opts = [...el.querySelectorAll('[role=option]')];
        const names = opts.map((o) => clean(o.getAttribute('data-value') || textOf(o) || o.textContent)).filter((t) => t && !/^(choose|select)$/i.test(t));
        const picked = opts.find((o) => o.getAttribute('aria-selected') === 'true');
        const current = picked ? clean(picked.getAttribute('data-value') ?? picked.textContent) : '';
        if (names.length) add(fields, { ...base, kind: 'single', options: [...new Set(names)], current, blocked: blockReason(label, el, '') }, [el]);
      } else if (role === 'combobox') {
        const current = clean(el.value) || clean(comboShown(el));
        add(fields, { ...base, kind: 'combo', current, blocked: blockReason(label, el, '') }, [el]);
      } else if (tag === 'TEXTAREA' || (tag !== 'INPUT')) {
        const max = el.maxLength > 0 ? el.maxLength : undefined;
        add(fields, { ...base, kind: 'long', maxLength: max, current: tag === 'TEXTAREA' ? el.value : textOf(el), blocked: blockReason(label, el, '') }, [el]);
      } else if (TEXT_TYPES.has(type)) {
        const max = el.maxLength > 0 && el.maxLength < 5000 ? el.maxLength : undefined;
        add(fields, {
          ...base, kind: type || 'text', autocomplete: el.getAttribute('autocomplete') || '', placeholder: el.placeholder || '',
          maxLength: max, min: el.min || undefined, max: el.max || undefined, current: el.value, blocked: blockReason(label, el, ''),
        }, [el]);
      }
    }

    return { url: location.href, title: document.title, top: window === window.top, text: pageText(), fields };
  }

  const comboShown = (el) => {
    const box = el.closest('[class*=control], [class*=select], [class*=combobox]');
    const shown = box?.querySelector('[class*=singleValue], [class*=single-value]');
    return textOf(shown);
  };

  function pageText() {
    const main = document.querySelector('main, [role=main], article') || document.body;
    if (!main) return '';
    const t = (main.innerText || '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    return t.slice(0, 12000);
  }

  // ---- filling ----

  function press(el) {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', at));
    el.focus?.({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.click();
  }

  // Use the browser's own setter so React, Vue and Angular notice the change.
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function typeInto(el, value) {
    el.focus({ preventScroll: true });
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      setValue(el, value);
    } else {
      const sel = getSelection();
      sel.selectAllChildren(el);
      const worked = value ? document.execCommand('insertText', false, value) : document.execCommand('delete');
      if (!worked) {
        el.textContent = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
    }
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    el.blur();
  }

  const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

  async function pickFromListbox(box, wanted) {
    const isOpen = () => box.getAttribute('aria-expanded') === 'true';
    if (box.hasAttribute('aria-expanded') && !isOpen()) { press(box); await sleep(350); }
    const root = box.parentElement || document;
    const all = [...new Set([...box.querySelectorAll('[role=option]'), ...root.querySelectorAll('[role=option]'), ...document.querySelectorAll('[role=option]')])];
    const hits = all.filter((o) => same(o.getAttribute('data-value') || textOf(o) || o.textContent, wanted));
    const hit = hits.filter(onScreen).at(-1) || hits[0];
    if (!hit) return false;
    press(hit);
    await sleep(250);
    return true;
  }

  async function pickFromCombo(el, wanted) {
    const visibleOptions = () => {
      const owned = document.getElementById(el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '');
      const pool = owned ? owned.querySelectorAll('[role=option]') : document.querySelectorAll('[role=option]');
      return [...pool].filter(onScreen);
    };
    press(el);
    await sleep(200);
    const choose = () => {
      const opts = visibleOptions();
      const w = clean(wanted).toLowerCase();
      return opts.find((o) => same(textOf(o), w)) || opts.find((o) => textOf(o).toLowerCase().startsWith(w)) || opts.find((o) => textOf(o).toLowerCase().includes(w));
    };
    let hit = choose();
    if (!hit && el.tagName === 'INPUT') {
      setValue(el, wanted);
      for (let i = 0; i < 12 && !hit; i++) { await sleep(150); hit = choose(); }
    }
    if (hit) { press(hit); await sleep(200); return true; }
    if (el.tagName === 'INPUT') setValue(el, '');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    el.blur();
    return false;
  }

  // Open a dropdown just long enough to read its choices.
  async function readCombo(id) {
    const entry = registry.get(id);
    const el = entry?.els[0];
    if (!el?.isConnected) return [];
    press(el);
    await sleep(250);
    const owned = document.getElementById(el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '');
    const opts = [...(owned || document).querySelectorAll('[role=option]')].filter(onScreen).map(textOf).filter(Boolean);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    el.blur();
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(80);
    return [...new Set(opts)].slice(0, 80);
  }

  function readNow({ field, els }) {
    const el = els[0];
    if (['single', 'multi', 'check'].includes(field.kind)) {
      if (el.tagName === 'SELECT') return [...el.selectedOptions].map((o) => o.index);
      if (el.getAttribute('role') === 'listbox') return null;
      return els.map((o) => (o.tagName === 'INPUT' ? o.checked : o.getAttribute('aria-checked') === 'true'));
    }
    if (field.kind === 'combo') return null;
    return 'value' in el ? el.value : textOf(el);
  }

  async function fill(id, answer) {
    const entry = registry.get(id);
    if (!entry || !entry.els[0].isConnected) return { ok: false, why: 'gone' };
    const { field, els } = entry;
    if (field.blocked) return { ok: false, why: 'blocked' };
    const el = els[0];
    if (entry.before === undefined) entry.before = readNow(entry);
    const scroller = [scrollX, scrollY];
    let ok = true;

    if (field.kind === 'single' || field.kind === 'multi' || field.kind === 'check') {
      const wanted = (Array.isArray(answer) ? answer : [answer]).map(String);
      if (el.tagName === 'SELECT') {
        const hits = [...el.options].filter((o) => wanted.some((w) => same(o.text, w)));
        ok = hits.length > 0;
        if (ok) {
          if (el.multiple) { for (const o of el.options) o.selected = hits.includes(o); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
          else setValue(el, hits[0].value);
        }
      } else if (el.getAttribute('role') === 'listbox') {
        ok = await pickFromListbox(el, wanted[0]);
      } else {
        const isOn = (o) => (o.tagName === 'INPUT' ? o.checked : o.getAttribute('aria-checked') === 'true');
        const click = async (o) => { if (o.tagName === 'INPUT') o.click(); else { press(o); await sleep(40); } };
        if (field.kind === 'check') {
          if (isOn(el) !== same(wanted[0], 'yes')) await click(el);
        } else {
          let hits = 0;
          for (const o of els) {
            const want = wanted.some((w) => same(optionLabel(o), w));
            if (want) hits++;
            if (want !== isOn(o) && (want || field.kind === 'multi')) await click(o);
          }
          ok = hits > 0;
        }
      }
    } else if (field.kind === 'combo') {
      ok = await pickFromCombo(el, String(answer));
    } else {
      typeInto(el, String(answer));
      // date and number boxes silently reject text they can't parse
      if ('value' in el && answer !== '' && el.value === '') ok = false;
    }
    scrollTo(...scroller);
    return ok ? { ok: true } : { ok: false, why: 'nomatch' };
  }

  async function undo(id) {
    const entry = registry.get(id);
    if (!entry || entry.before === undefined || !entry.els[0].isConnected) return { ok: false };
    const { field, els, before } = entry;
    const el = els[0];
    if (before === null) return { ok: false }; // custom dropdowns can't be emptied reliably
    if (['single', 'multi', 'check'].includes(field.kind)) {
      if (el.tagName === 'SELECT') {
        for (const o of el.options) o.selected = before.includes(o.index);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        for (const [i, o] of els.entries()) {
          if (o.tagName !== 'INPUT') {
            const on = o.getAttribute('aria-checked') === 'true';
            if (on !== before[i]) press(o);
            continue;
          }
          if (o.checked === before[i]) continue;
          if (o.type === 'radio' && !before[i]) { o.checked = false; o.dispatchEvent(new Event('change', { bubbles: true })); } else o.click();
        }
      }
    } else typeInto(el, before);
    entry.before = undefined;
    return { ok: true };
  }

  function show(id) {
    const el = registry.get(id)?.els[0];
    if (!el?.isConnected) return false;
    const target = onScreen(el) ? el : el.parentElement;
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target.animate([{ outline: '3px solid #2447b5', outlineOffset: '3px' }, { outline: '3px solid transparent', outlineOffset: '3px' }], { duration: 1400 });
    return true;
  }

  globalThis.__formFiller = { scan, fill, undo, show, readCombo };
})();
