import { assertEquals } from 'jsr:@std/assert';
import { containsProfanity, QUICK_CHAT_PRESETS } from './profanity.ts';

const BLOCKED_SAMPLES: Array<[string, string]> = [
  ['exact lowercase', 'fuck'],
  ['exact uppercase with punctuation', 'What the FUCK?'],
  ['spaced letters', 'f u c k'],
  ['spaced letters inside sentence', 'oh f u c k no'],
  ['multi-space separated', 'f   u   c   k'],
  ['dot separated', 'f.u.c.k'],
  ['underscore separated', 'f_u_c_k'],
  ['hyphen separated', 'f-u-c-k'],
  ['asterisk separated', 'f*u*c*k'],
  ['spaced asterisk separated', 'f * u * c * k'],
  ['dot separated bitch', 'b.i.t.c.h'],
  ['spaced asshole', 'a s s h o l e'],
  ['spaced slur nigger', 'n i g g e r'],
  ['leetspeak slur n1gger', 'n1gger'],
  ['leetspeak slur n1gga', 'n1gga'],
  ['slur faggot', 'f@gg0t'],
  ['masked f*ck', 'f*ck'],
  ['masked f@ck', 'f@ck'],
  ['double-asterisk mask f**k', 'f**k'],
  ['masked sh*t', 'sh*t'],
  ['masked b*tch', 'b*tch'],
  ['masked c*nt', 'c*nt'],
  ['leetspeak b1tch', 'b1tch'],
  ['leetspeak a$$h0le', 'a$$h0le'],
  ['leetspeak 5h17', '5h17'],
  ['leetspeak a$$', 'a$$'],
  ['repeated letters fuuuuuuck', 'fuuuuuuck'],
  ['repeated letters biiiitch', 'biiiitch'],
  ['repeated letters asshooole', 'assssshooole'],
  ['zero-width joiners', 'f\u200Bu\u200Bck'],
  ['accented NFKD bypass', 'f\u00FCck'],
  ['substring root motherfucker', 'you are a motherfucker'],
  ['spaced Hindi term', 'b h e n c h o d'],
  ['exact Hindi term', 'chutiya'],
  ['leetspeak Hindi term', 'g@ndu'],
  ['exact Hindi abbreviation', 'bsdk'],
  ['asterisk-split Hindi abbreviation', 'b*s*d*k'],
  ['Hindi term chod', 'chod'],
  ['Hindi term chut', 'chut'],
  ['Hindi abbreviation tmkc', 'tmkc'],
  ['spaced Hindi abbreviation tmkc', 't m k c'],
  ['asterisk-split Hindi abbreviation tbkc', 't*b*k*c'],
];

const ALLOWED_SAMPLES: Array<[string, string]> = [
  ['empty string', ''],
  ['whitespace only', '   '],
  ['standard greeting', 'GLHF! Good game.'],
  ['cross-word false positive: nice minigame', 'nice minigame'],
  ['country false positive: Nigeria', 'I am from Nigeria'],
  ['country false positive: Niger', 'I live in Niger'],
  ['cross-word false positive: has holes', 'this board has holes'],
  ['innocent bc usage', 'I lost bc of lag'],
  ['standalone bc removed', 'bc'],
  ['innocent mc usage', 'mc server later?'],
  ['standalone mc removed', 'mc'],
  ['Scunthorpe false positive: class/passed', 'Nice move! That class tactic passed.'],
  ['Scunthorpe false positive: scunthorpe', 'Scunthorpe defense'],
  ['Scunthorpe false positive: assassin', 'Check that assassin line'],
  ['Scunthorpe false positive: cockpit', 'Cockpit view'],
  ['Scunthorpe false positive: classic', 'Pass the turn, classic opening'],
  ['chess notation', 'Knight to f3, checkmate!'],
  ['time control text', '10|0 blitz rematch?'],
  ['score text', 'GGWP 3-0!'],
  ['username mention', '@reed well played'],
  ['false positive: BBC', 'Did you watch BBC?'],
  ['false positive: chutney', 'mint chutney'],
  ['false positive: parachute', 'open the parachute'],
  ['false positive: psychodrama', 'cool psychodrama'],
  ['false positive: McDonalds', "McDonald's later?"],
];

Deno.test('containsProfanity blocks direct, spaced, masked, leetspeak, unicode, and Hinglish profanity', () => {
  for (const [label, sample] of BLOCKED_SAMPLES) {
    assertEquals(containsProfanity(sample), true, `${label}: ${JSON.stringify(sample)}`);
  }
});

Deno.test('containsProfanity allows clean chat and avoids cross-word, country, and short-term false positives', () => {
  for (const [label, sample] of ALLOWED_SAMPLES) {
    assertEquals(containsProfanity(sample), false, `${label}: ${JSON.stringify(sample)}`);
  }
});

Deno.test('all QUICK_CHAT_PRESETS pass profanity filter', () => {
  for (const [key, value] of Object.entries(QUICK_CHAT_PRESETS)) {
    assertEquals(containsProfanity(value), false, `preset ${key}: ${JSON.stringify(value)}`);
  }
});
