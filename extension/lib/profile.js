// Your details, and the simple lookups that don't need a model at all.
// "Email" should always be your exact email, whatever the temperature is.

export const PROFILE_FIELDS = [
  ['name', 'Full name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['college', 'College'],
  ['degree', 'Degree and branch'],
  ['regno', 'Registration number'],
  ['gradyear', 'Graduation year'],
  ['cgpa', 'CGPA'],
  ['city', 'City'],
  ['state', 'State'],
  ['country', 'Country'],
  ['linkedin', 'LinkedIn'],
  ['github', 'GitHub'],
  ['website', 'Website'],
];

const AUTOCOMPLETE = {
  name: 'name', 'given-name': 'first', 'family-name': 'last', email: 'email', tel: 'phone', 'tel-national': 'phone',
  'address-level2': 'city', 'address-level1': 'state', 'country-name': 'country',
};

// Each pattern must match the whole label, so "Father's name", "Company name"
// and "Referee's email" are never mistaken for yours.
const own = '(?:(?:what(?:\'s| is)|enter|please enter|provide)\\s+)?(?:your\\s+|my\\s+|student\\s+|candidate\\s+|applicant\\s+)?';
const PATTERNS = [
  ['first', 'first\\s*name|given\\s*name|forename'],
  ['last', 'last\\s*name|surname|family\\s*name'],
  ['name', '(?:full\\s*|complete\\s*)?name(?:\\s*\\(?as (?:per|on|in) .{3,40})?'],
  ['email', '(?:college\\s*|personal\\s*|confirm\\s*)?e-?\\s?mail(?:\\s*(?:address|id))?'],
  ['phone', '(?:(?:mobile|phone|contact|whatsapp|cell)(?:\\s*(?:number|no\\.?))?|telephone)'],
  ['college', '(?:college|university|institution|institute|school)(?:\\s*/\\s*(?:college|university|institution|institute))?(?:\\s*name)?|name of (?:the |your )?(?:college|university|institution|institute)'],
  ['degree', '(?:degree|course|programme?)(?:\\s*(?:and|&|/)\\s*(?:branch|major|specialisation|specialization))?'],
  ['regno', '(?:college\\s*|university\\s*)?(?:registration|reg\\.?|roll|enrol?lment)\\s*(?:number|no\\.?|id)|student\\s*id'],
  ['gradyear', '(?:expected\\s*)?(?:graduation|passing(?:\\s*out)?)\\s*year|year of (?:graduation|passing)'],
  ['cgpa', '(?:current\\s*)?(?:c?gpa)(?:\\s*\\(.{1,20}\\))?'],
  ['city', '(?:current\\s*)?city'],
  ['state', 'state'],
  ['country', 'country'],
  ['linkedin', 'linked\\s?in(?:\\s*(?:profile|url|link|id))*'],
  ['github', 'git\\s?hub(?:\\s*(?:profile|url|link|username))*'],
  ['website', '(?:personal\\s*)?(?:website|portfolio)(?:\\s*(?:url|link|website))*'],
].map(([key, p]) => [key, new RegExp(`^${own}(?:${p})$`, 'i')]);

function valueFor(key, profile) {
  const parts = (profile.name || '').trim().split(/\s+/).filter(Boolean);
  if (key === 'first') return parts[0] || '';
  if (key === 'last') return parts.length > 1 ? parts.at(-1) : '';
  return (profile[key] || '').trim();
}

export function keyFor(field) {
  const token = (field.autocomplete || '').toLowerCase().split(/\s+/).at(-1);
  if (AUTOCOMPLETE[token]) return AUTOCOMPLETE[token];
  const label = field.label.replace(/[\s:?.*]+$/, '').trim();
  return PATTERNS.find(([, re]) => re.test(label))?.[0] || null;
}

// Returns { key, value }. value is '' when the question is clearly about a
// saved detail you haven't entered yet.
export function lookUp(field, profile) {
  const key = keyFor(field);
  if (!key) return null;
  let value = valueFor(key, profile);
  if (value && field.options?.length) {
    value = field.options.find((o) => o.toLowerCase() === value.toLowerCase()) || null;
    if (!value) return null; // the model can work out which option is closest
  }
  if (value && field.kind === 'url' && !/^https?:/i.test(value)) value = `https://${value}`;
  if (value && field.kind === 'number') value = (value.match(/-?\d+(\.\d+)?/) || [''])[0];
  return { key, value };
}

export function profileText(profile) {
  const lines = PROFILE_FIELDS.filter(([k]) => profile[k]?.trim()).map(([k, label]) => `${label}: ${profile[k].trim()}`);
  if (profile.about?.trim()) lines.push('', profile.about.trim().slice(0, 7000));
  return lines.join('\n');
}
