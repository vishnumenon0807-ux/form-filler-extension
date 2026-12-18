// What goes to Google when a Gemini model is picked. Your name, contact
// details, ID numbers and links stay on this computer: they're swapped for
// placeholders like [name] before sending, and put back in the answer here.

const KEPT_LOCAL = ['name', 'email', 'phone', 'regno', 'linkedin', 'github', 'website'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Swap your details in any text (page text, earlier answers) for placeholders.
export function hide(text, profile) {
  let t = text || '';
  const swap = (value, tag) => {
    const v = (value || '').trim();
    if (v.length >= 3) t = t.replace(new RegExp(escape(v), 'gi'), tag);
  };
  // whole values first, then each part of your name
  swap(profile.email, '[email]');
  swap(profile.regno, '[registration number]');
  for (const k of ['linkedin', 'github', 'website']) swap((profile[k] || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), `[${k}]`);
  swap(profile.name, '[name]');
  for (const part of (profile.name || '').split(/\s+/)) if (part.length >= 3) t = t.replace(new RegExp(`\\b${escape(part)}\\b`, 'gi'), '[name]');
  return t
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/(https?:\/\/|www\.)\S+|\b(linkedin\.com|github\.com)\/\S+/gi, '[link]')
    .replace(/\+?\d[\d\s()-]{8,}\d/g, '[number]')
    .replace(/\[name\](\s*\[name\])+/g, '[name]');
}

export function forOnline(profile) {
  const safe = { ...profile };
  KEPT_LOCAL.forEach((k) => delete safe[k]);
  safe.about = hide(profile.about, profile);
  if (profile.name) safe.about = `The person's name is written as [name].\n${safe.about}`;
  return safe;
}

const LINK = (v) => (v && !/^https?:/i.test(v) ? `https://${v}` : v || '');

// Put your real details back where Gemini used a placeholder.
export function restore(text, profile) {
  const values = {
    name: profile.name, email: profile.email, 'registration number': profile.regno, phone: profile.phone,
    linkedin: LINK(profile.linkedin), github: LINK(profile.github), website: LINK(profile.website),
  };
  return text.replace(/\[(name|email|registration number|phone|linkedin|github|website)\]/gi, (m, k) => values[k.toLowerCase()]?.trim() || m);
}
