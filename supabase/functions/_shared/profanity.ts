export const QUICK_CHAT_PRESETS: Record<string, string> = {
  glhf: 'GLHF! \u{1F3AE}',
  nice: 'NICE MOVE! \u{1F44F}',
  gg: 'GG! \u{1F91D}',
  oops: 'OOPS! \u{1F605}',
  whoa: 'WHOA! \u{1F62E}',
  hurry: 'YOUR TURN! \u{23F1}\u{FE0F}',
  wp: 'WELL PLAYED! \u{1F3C6}',
  rematch: 'REMATCH? \u{1F504}',
};

const EXACT_BLOCKED_TERMS = new Set([
  'ass',
  'arse',
  'asshole',
  'arsehole',
  'bastard',
  'bitch',
  'btch',
  'biatch',
  'blowjob',
  'bollocks',
  'bullshit',
  'bullshyt',
  'cock',
  'cocksucker',
  'cunt',
  'dick',
  'dickhead',
  'dildo',
  'dipshit',
  'dumbass',
  'fag',
  'faggot',
  'fck',
  'fuk',
  'fvck',
  'fuck',
  'fucker',
  'fucking',
  'horseshit',
  'jackass',
  'jizz',
  'kys',
  'motherfucker',
  'nigga',
  'nigger',
  'prick',
  'pussy',
  'retard',
  'retarded',
  'shit',
  'shyt',
  'shithead',
  'slut',
  'stfu',
  'twat',
  'wanker',
  'whore',
  // Common Roman-script Hindi abusive terms
  'bc',
  'behenchod',
  'bhenchod',
  'bhosdi',
  'bhosdike',
  'bsdk',
  'chod',
  'chut',
  'chutiya',
  'chutiye',
  'gaandu',
  'gandu',
  'harami',
  'lauda',
  'laude',
  'loda',
  'lodu',
  'madarchod',
  'mc',
  'randi',
  'tbkc',
  'tmkc',
]);

// High-signal unambiguous roots only (avoids Scunthorpe false positives like "scunthorpe", "class", "pass")
const SUBSTRING_BLOCKED_ROOTS = [
  'fuck',
  'fvck',
  'motherf',
  'bullshit',
  'asshole',
  'arsehole',
  'dickhead',
  'cocksuck',
  'nigger',
  'nigga',
  'faggot',
  'madarchod',
  'bhenchod',
  'behenchod',
  'chutiya',
  'chutiye',
  'bhosdi',
  'gaandu',
];

const MASKED_PATTERNS = [
  /\bf[\W_]*[*@#$][\W_]*[ckq]+/i,
  /\bs[\W_]*h[\W_]*[*@#$][\W_]*t\b/i,
  /\bb[\W_]*[*@#$!1][\W_]*t[\W_]*c[\W_]*h\b/i,
  /\bc[\W_]*[*@#$][\W_]*n[\W_]*t\b/i,
  /\ba[\W_]*s[\W_]*s[\W_]*h[\W_]*[o0*][\W_]*l[\W_]*e/i,
];

function applyLeet(str: string): string {
  return str
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[!1|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/[7]/g, 't');
}

function collapseRuns(str: string, maxRepeat: number): string {
  const re = new RegExp(`(.)\\1{${maxRepeat},}`, 'g');
  return str.replace(re, (_, ch: string) => ch.repeat(maxRepeat));
}

function collapseSpacedLetters(str: string): string {
  // Turns "f u c k" or "b.i.t.c.h" into "fuck" / "bitch"
  return str.replace(/\b(?:[a-z][\s._\-*]+){2,}[a-z]\b/g, (seq) =>
    seq.replace(/[^a-z]/g, '')
  );
}

export function containsProfanity(raw: string): boolean {
  const cleaned = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase();

  if (!cleaned.trim()) return false;

  for (const rx of MASKED_PATTERNS) {
    if (rx.test(cleaned)) return true;
  }

  const leet = applyLeet(cleaned);
  const deSpaced = collapseSpacedLetters(leet.replace(/[*]+/g, ''));

  const variants = [leet, deSpaced];
  for (const variant of variants) {
    const tokens = variant.split(/[^a-z]+/).filter(Boolean);
    for (const tok of tokens) {
      const collapsedTwo = collapseRuns(tok, 2);
      const collapsedOne = collapseRuns(tok, 1);
      if (
        EXACT_BLOCKED_TERMS.has(tok) ||
        (collapsedTwo.length >= 3 && EXACT_BLOCKED_TERMS.has(collapsedTwo)) ||
        (collapsedOne.length >= 3 && EXACT_BLOCKED_TERMS.has(collapsedOne))
      ) {
        return true;
      }
    }

    const joined = collapseRuns(variant.replace(/[^a-z]/g, ''), 1);
    const joinedTwo = collapseRuns(variant.replace(/[^a-z]/g, ''), 2);
    for (const root of SUBSTRING_BLOCKED_ROOTS) {
      const rootOne = collapseRuns(root, 1);
      if (joined.includes(rootOne) || joinedTwo.includes(root)) {
        return true;
      }
    }
  }

  return false;
}