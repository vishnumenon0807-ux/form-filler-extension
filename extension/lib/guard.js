// Spots graded quizzes and exams so the extension can stay out of them.
// One weak sign is never enough: a job form can mention "Class 12 marks".

const TEST_URL = /\/mod\/quiz\/|\/quizzes\/\d+|\/quiz\/(attempt|take)|\/exam\/|\/assignment-submission\/|\/(tests|contests)\/[^/]+\/(questions|challenges)|(^|\.)(examly\.io|mettl\.com|proctorio\.com|examsoft\.com|speedexam\.net)\b/i;

const SIGNS = [
  [/\b(attempts? (remaining|left|allowed)|\d+ attempts?\b)/i, 'limited attempts'],
  [/\btime (remaining|left)\b/i, 'a countdown'],
  [/\b(honou?r code|academic integrity|plagiarism policy)\b/i, 'an honour code'],
  [/\bsubmit (the )?(quiz|test|exam|assessment)\b/i, 'a submit quiz button'],
  [/\bproctor(ed|ing)\b/i, 'proctoring'],
  [/\bnegative marking\b/i, 'negative marking'],
  [/\bgraded (quiz|assignment|assessment|test)\b/i, 'a graded quiz'],
  [/\bquestion \d+ (of|\/) \d+\b/i, 'numbered questions'],
];

export function looksLikeTest({ url = '', title = '', text = '' }) {
  const found = [];
  let score = 0;
  let parsed = '';
  try { const u = new URL(url); parsed = u.hostname + u.pathname; } catch { /* about:blank frames */ }
  if (TEST_URL.test(parsed)) { score += 2; found.push('the address of a quiz page'); }
  if (/\b(quiz|exam|midterm|CAT ?[12]|FAT)\b/.test(title) || /\b(quiz|exam)\b/i.test(title)) { score += 1; found.push('a quiz title'); }
  for (const [re, name] of SIGNS) if (re.test(text)) { score += 1; found.push(name); }
  // Google and Microsoft Forms print "1 point" beside every quiz question
  const points = text.split('\n').filter((l) => /^\W*(\d+\s*\/\s*)?\d+\s*(points?|marks?)\W*$/i.test(l.trim())).length;
  if (points >= 2) { score += 2; found.push('points beside each question'); }
  return { test: score >= 2, found };
}
